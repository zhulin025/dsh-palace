import assert from 'node:assert/strict'
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { LocalHistory, extractMessage } from '../src/host/mcp/history.ts'
import { PalaceStore } from '../src/core/store.ts'
import { startWeb } from '../src/host/mcp/web.ts'
import { createServer } from '../src/host/mcp/server.ts'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'

const message = (role, text, phase, at = '2026-11-01T00:00:00Z') => ({ type: 'response_item', timestamp: at, payload: { type: 'message', role, phase, content: [{ type: role === 'user' ? 'input_text' : 'output_text', text }] } })
const line = record => JSON.stringify(record) + '\n'
function setup(t) {
  const root = mkdtempSync(join(tmpdir(), 'palace-history-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const home = join(root, 'codex'), data = join(root, 'data')
  mkdirSync(join(home, 'sessions'), { recursive: true })
  const file = join(home, 'sessions', 'rollout-fixture.jsonl')
  const records = [
    { type: 'session_meta', payload: { id: 'fixture', cwd: '/example/demo-project' } },
    message('developer', 'PRIVATE_SYSTEM'), message('user', '# AGENTS.md instructions for /example\nPRIVATE_INSTRUCTIONS'),
    message('user', '<environment_context>PRIVATE_ENV</environment_context>'),
    { type: 'response_item', payload: { type: 'function_call_output', output: 'PRIVATE_TOOL' } },
    { type: 'response_item', payload: { type: 'reasoning', content: 'PRIVATE_REASONING' } },
    message('assistant', 'PRIVATE_PROGRESS', 'commentary'),
    message('user', '请保留本地备份。'), message('assistant', '已安排本地备份。', 'final_answer'),
  ]
  const original = records.map(line).join('')
  writeFileSync(file, original)
  const history = new LocalHistory(home, data)
  t.after(() => history.stop())
  return { root, home, data, file, original, history }
}

test('只摘录用户与最终答复，不读指令、工具、推理；保留行号与项目，不修改源日志', async t => {
  const { history, file, original, data } = setup(t)
  await history.sync()
  assert.equal(history.status().entries, 2)
  const [summary] = history.list().sessions
  assert.equal(summary.project, 'demo-project')
  const detail = history.detail(summary.key)
  assert.equal(detail.entries[0].line, 8)
  assert.equal(detail.entries[1].role, 'assistant')
  assert.equal(readFileSync(file, 'utf8'), original)
  const imported = readFileSync(join(data, 'codex-history', summary.key + '.json'), 'utf8')
  assert.doesNotMatch(imported, /PRIVATE_/)
  assert.equal(history.list('本地 备份').total, 1)
  assert.equal(history.list('不存在').total, 0)
  assert.equal(history.detail('../../etc/passwd'), undefined)
  assert.equal(extractMessage(message('user', '<environment_context>secret</environment_context>\n真实问题')).text, '真实问题')
})

test('增量续读支持未完成 JSON、重复扫描、重启、归档移动和截断重建', async t => {
  const { history, home, data, file } = setup(t)
  await history.sync()
  const next = line(message('user', '新增需求', undefined, '2026-11-02T00:00:00Z'))
  appendFileSync(file, next.slice(0, -3)); await history.sync()
  assert.equal(history.status().entries, 2)
  appendFileSync(file, next.slice(-3)); await history.sync(); await history.sync()
  assert.equal(history.status().entries, 3)
  const restarted = new LocalHistory(home, data)
  await restarted.sync(); assert.equal(restarted.status().entries, 3)
  mkdirSync(join(home, 'archived_sessions'))
  const archived = join(home, 'archived_sessions', 'rollout-fixture.jsonl')
  renameSync(file, archived); await restarted.sync()
  assert.equal(restarted.status().sessions, 1)
  assert.match(restarted.detail(restarted.list().sessions[0].key).source, /archived_sessions/)
  writeFileSync(archived, line(message('user', '重写后的内容')))
  await restarted.sync(); assert.equal(restarted.status().entries, 1)
  assert.equal(restarted.list('新增需求').total, 0)
})

test('暂停和移除跨重启生效；恢复需显式操作；不跟随源目录符号链接', async t => {
  const { history, home, data, root } = setup(t)
  const elsewhere = join(root, 'secret.jsonl')
  writeFileSync(elsewhere, line(message('user', '不应导入')))
  symlinkSync(elsewhere, join(home, 'sessions', 'external.jsonl'))
  history.pause(true); await history.sync(); assert.equal(history.status().entries, 0)
  history.pause(false); await history.sync(); assert.equal(history.status().entries, 2)
  const key = history.list().sessions[0].key
  history.forget(key); await history.sync(); assert.equal(history.status().entries, 0)
  assert.ok(!readdirSync(join(data, 'codex-history')).includes(key + '.json'))
  const next = new LocalHistory(home, data); await next.sync(); assert.equal(next.status().entries, 0)
  next.restoreExcluded(); await next.sync(); assert.equal(next.status().entries, 2)
})

test('并发导入不重复，损坏行跳过，更高 schema 不写入', async t => {
  const { history, file, data, home } = setup(t)
  appendFileSync(file, '{broken}\n')
  await Promise.all([history.sync(), history.sync()])
  assert.equal(history.status().entries, 2)
  assert.equal(history.status().skippedLines, 1)
  const key = history.list().sessions[0].key
  const p = join(data, 'codex-history', key + '.json')
  const content = JSON.parse(readFileSync(p, 'utf8')); content.schema = 9
  const before = JSON.stringify(content); writeFileSync(p, before)
  assert.throws(() => new LocalHistory(home, data), /版本或格式/)
  assert.equal(readFileSync(p, 'utf8'), before)
})

test('隐私 MCP 只返回本机地址；历史 HTTP 同源读取，禁止跨站和外部打开', async t => {
  const { history, data } = setup(t)
  await history.sync()
  const web = await startWeb(new PalaceStore(data), 0, history)
  t.after(web.close)
  const response = await fetch(web.url)
  assert.match(response.headers.get('content-security-policy'), /connect-src 'self'/)
  assert.match(response.headers.get('content-security-policy'), /form-action 'none'/)
  assert.equal(response.headers.get('referrer-policy'), 'no-referrer')
  assert.equal(response.headers.get('cache-control'), 'no-store')
  const listUrl = web.url + 'api/dsh-palace/history-list'
  assert.equal((await (await fetch(listUrl)).json()).total, 1)
  assert.equal((await fetch(listUrl, { headers: { origin: 'https://example.com' } })).status, 403)
  assert.equal((await fetch(listUrl, { headers: { 'sec-fetch-site': 'same-site' } })).status, 403)
  assert.equal((await fetch(web.url + 'api/dsh-palace/history-control', { method: 'POST', body: JSON.stringify({ action: 'pause' }) })).status, 403)
  assert.equal((await fetch(web.url + 'api/dsh-palace/open', { method: 'POST', headers: { origin: new URL(web.url).origin }, body: JSON.stringify({ target: 'welcome' }) })).status, 403)
  const server = createServer(new PalaceStore(data), web.url)
  const client = new Client({ name: 'privacy-test', version: '1' })
  const [a, b] = InMemoryTransport.createLinkedPair()
  t.after(async () => { await client.close(); await server.close() })
  await server.connect(b); await client.connect(a)
  assert.deepEqual((await client.listTools()).tools.map(t => t.name), ['palace_open'])
  assert.equal((await client.callTool({ name: 'palace_open', arguments: {} })).content[0].text, web.url)
  await assert.rejects(client.callTool({ name: 'palace_context', arguments: {} }), /不提供数据工具/)
  assert.doesNotMatch(client.getInstructions(), /请保留本地备份/)
})


test('跨流分块的 UTF-8 长文本、无效 JSON 值和非 final channel 不影响后续记录', async t => {
  const { history, file } = setup(t)
  const long = '长文本。'.repeat(20000)
  appendFileSync(file, 'null\n' + line(message('user', long)))
  const analysis = message('assistant', '不保存的过程'); analysis.payload.channel = 'analysis'
  appendFileSync(file, line(analysis))
  await history.sync()
  const detail = history.detail(history.list().sessions[0].key)
  assert.equal(detail.entries.length, 3)
  assert.equal(detail.entries[2].text, long)
  assert.equal(history.status().skippedLines, 1)
  await history.sync()
  assert.equal(history.status().entries, 3)
})

test('宿主推荐清单、技能和旁支边界不是用户项目资料', () => {
  const record=text=>({type:'response_item',payload:{type:'message',role:'user',content:[{type:'input_text',text}]}})
  for (const text of ['<recommended_plugins>metadata</recommended_plugins>', '<skill><name>example</name>instructions</skill>', '<codex_internal_context source="user_goal">context</codex_internal_context>', 'Side conversation boundary. inherited context', '<INSTRUCTIONS>rules</INSTRUCTIONS>\n# AGENTS.md instructions']) assert.equal(extractMessage(record(text)),undefined)
  assert.equal(extractMessage(record('<in-app-browser-context source="ambient-ui-state">metadata</in-app-browser-context>\n请整理项目')).text,'请整理项目')
})
