import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { Memory } from '../src/core/memory.ts'
import { addCard, addCell, moveCell } from '../src/core/ops.ts'
import { PalaceStore } from '../src/core/store.ts'
import { installMcp } from '../src/host/mcp/install.ts'
import { createServer } from '../src/host/mcp/server.ts'
import { startWeb } from '../src/host/mcp/web.ts'
import { createRoutes } from '../src/host/routes.ts'

function temp(t) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-mcp-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('MCP 暴露完整工具，和 Harness 交替写入后都能读到结果', async (t) => {
  const dir = temp(t)
  const harness = new PalaceStore(dir)
  const note = await addCell(harness, { kind: 'note', title: '甲' })
  const url = 'http://127.0.0.1:4196/'
  const server = createServer(new PalaceStore(dir, { create: false }), url, { localOnly: false })
  const client = new Client({ name: 'test', version: '1.0.0' })
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair()
  t.after(async () => { await client.close(); await server.close() })
  await server.connect(serverSide)
  await client.connect(clientSide)
  const { tools } = await client.listTools()
  assert.deepEqual(tools.map(tool => tool.name).sort(),
    ['palace_add', 'palace_add_card', 'palace_add_inspiration', 'palace_context', 'palace_link', 'palace_open', 'palace_overview', 'palace_read', 'palace_remove', 'palace_set_outline', 'palace_set_target_dates', 'palace_unlink', 'palace_wiki_read', 'palace_wiki_write'])
  for (const { name, description } of tools) {
    assert.doesNotMatch(description, /当前打开|sha256|附件 id/, name)
    if (name === 'palace_add') assert.doesNotMatch(description, /B 站/)
  }
  assert.match(client.getInstructions(), /先调用 palace_context/)
  for (const tool of tools) {
    assert.equal(tool.annotations.readOnlyHint, ['palace_context', 'palace_open', 'palace_overview', 'palace_read', 'palace_wiki_read'].includes(tool.name))
  }
  assert.equal(tools.find(t => t.name === 'palace_remove').annotations.destructiveHint, true)
  const call = (name, args) => client.callTool({ name, arguments: args })
  assert.equal((await call('palace_open', {})).content[0].text, url)
  assert.equal((await call('palace_add', { kind: 'note', title: '乙' })).isError, false)
  const route = createRoutes(harness, new Map()).find(r => r.path.endsWith('/palace'))
  const { palace } = await (await route.fetch(new Request('http://localhost' + route.path))).json()
  assert.deepEqual(palace.cells.map(c => c.title), ['甲', '乙'])
  await addCard(harness, { id: note.id, type: 'thought', note: 'Harness 第一张' })
  assert.equal((await call('palace_add_card', { item_id: note.id, type: 'thought', note: 'MCP 第二张' })).isError, false)
  await addCard(harness, { id: note.id, type: 'thought', note: 'Harness 第三张' })
  assert.match((await call('palace_overview', { item_id: note.id })).content[0].text, /Harness 第一张[\s\S]*MCP 第二张[\s\S]*Harness 第三张/)
  const context = await call('palace_context', { item_id: note.id })
  assert.equal(context.content[0].text, new Memory(harness).context({ itemId: note.id }))
  await assert.rejects(call('palace_add_card', { type: 'thought', note: '无格子' }), /item_id/)
  await assert.rejects(call('palace_add_inspiration', { title: '无格子', body: '正文' }), /item_id/)
  await assert.rejects(call('palace_set_outline', { item_id: note.id, chapters: [{ sections: [] }] }), /title/)
  await assert.rejects(call('palace_set_outline', { item_id: note.id, chapters: [{ title: '章', sections: [{}] }] }), /title/)
  await assert.rejects(call('palace_set_target_dates', { items: [{ item_id: note.id }] }), /target_date/)
  assert.equal((await call('palace_add', { kind: 'book', title: '课程', url: 'https://example.com/course' })).isError, false)
  const book = harness.getPalace().cells.find(c => c.title === '课程')
  assert.equal((await call('palace_set_outline', { item_id: book.id, chapters: [{ title: '第一章', sections: [{ title: '第一节', url: 'https://example.com/1' }] }] })).isError, false)
  assert.equal(harness.getItem(book.id).chapters[0].sections[0].loc, 'https://example.com/1')
  assert.equal((await call('palace_set_target_dates', { items: [{ item_id: book.id, target_date: '2099-01-01' }] })).isError, false)
  assert.equal(harness.getItem(book.id).targetDate, '2099-01-01')
  assert.equal((await call('palace_add_inspiration', { item_id: note.id, title: '想法', body: '我想循序渐进。' })).isError, false)
  assert.equal(harness.getItem(note.id).inspirations[0].body, '我想循序渐进。')
  assert.equal((await call('palace_wiki_write', { target: note.id, body: '最近在整理学习方法。', summary: '学习方法', topics: ['学习', '实践', '进度'] })).isError, false)
  assert.match((await call('palace_context', { item_id: note.id })).content[0].text, /整理学习方法/)
  assert.equal((await call('palace_add_card', { item_id: book.id, type: 'thought', note: '循序渐进' })).isError, false)
  const evidence = [harness.getItem(note.id).inspirations[0].id, harness.getItem(book.id).cards[0].id]
  assert.equal((await call('palace_link', { from: note.id, to: book.id, why: '循序渐进', evidence: evidence.slice(0, 1), user_asked: true })).isError, true)
  assert.equal((await call('palace_link', { from: note.id, to: book.id, why: '循序渐进', evidence, user_asked: true })).isError, false)
  assert.equal(new Memory(harness).arcs().length, 1)
  assert.equal((await call('palace_unlink', { from: note.id, to: book.id })).isError, false)
  assert.equal(new Memory(harness).arcs().length, 0)
  assert.equal((await call('palace_remove', { item_id: book.id })).isError, false)
  assert.ok(!harness.getPalace().cells.some(c => c.id === book.id))
})

test('安装备份原配置，移除旧宫殿段并在末尾写入新段', (t) => {
  const config = join(temp(t), 'config.toml')
  const prefix = 'model = "test"\r\n\r\n'
  const other = '[mcp_servers.other]\r\ncommand = "other"\r\n'
  const suffix = '[features]\r\nexample = true'
  const before = prefix + '[mcp_servers."dsh-palace"]\r\nenabled = false\r\nargs = [\r\n  "old",\r\n]\r\n'
    + other + '[mcp_servers.dsh-palace.env]\r\nKEEP = "yes"\r\n' + suffix
  writeFileSync(config, before)
  installMcp(config, '/new mcp.js', '/data dir')
  const after = prefix + other + suffix + '\r\n' + [
    '[mcp_servers.dsh-palace]', `command = ${JSON.stringify(process.execPath)}`, 'args = ["/new mcp.js"]',
    '', '[mcp_servers.dsh-palace.env]', 'DSH_PALACE_DATA_DIR = "/data dir"', '',
  ].join('\r\n')
  assert.equal(readFileSync(config, 'utf8'), after)
  assert.equal(readFileSync(config + '.bak', 'utf8'), before)
  installMcp(config, '/new mcp.js', '/data dir')
  assert.equal(readFileSync(config, 'utf8'), after)
  assert.equal(readFileSync(config + '.bak', 'utf8'), before)

  const complex = prefix + 'mcp_servers = { dsh-palace = { command = "old" } }\r\n'
  writeFileSync(config, complex)
  assert.throws(() => installMcp(config, '/new mcp.js'), /手动设置/)
  assert.equal(readFileSync(config, 'utf8'), complex)
  assert.equal(readFileSync(config + '.bak', 'utf8'), before)
})

test('安装命令可以从空配置写出一份 stdio 条目', (t) => {
  const config = join(temp(t), 'config.toml')
  installMcp(config, '/mcp.js')
  assert.equal(readFileSync(config, 'utf8'), `[mcp_servers.dsh-palace]
command = ${JSON.stringify(process.execPath)}
args = ["/mcp.js"]
`)
})

test('宫殿网页只绑定 127.0.0.1，避开占用端口并共享格子和 rev', async (t) => {
  const harness = new PalaceStore(temp(t))
  const cell = await addCell(harness, { kind: 'note', title: '网页格子' })
  const store = new PalaceStore(harness.dir, { create: false })
  const occupied = await startWeb(store, 0)
  t.after(occupied.close)
  const web = await startWeb(store, Number(new URL(occupied.url).port))
  t.after(web.close)
  assert.equal(new URL(web.url).hostname, '127.0.0.1')
  assert.notEqual(web.url, occupied.url)
  assert.match(await (await fetch(web.url)).text(), /palace-web\.js/)
  const api = web.url + 'api/dsh-palace/'
  const origin = new URL(web.url).origin
  const move = headers => new Promise((resolve, reject) => {
    const req = request(api + 'op', { method: 'POST', headers: { 'content-type': 'application/json', ...headers } },
      res => { res.resume(); resolve(res.statusCode) })
    req.once('error', reject)
    req.end(JSON.stringify({ op: 'moveCell', args: { id: cell.id, col: 3, row: 4 } }))
  })
  const path = join(harness.dir, 'palace.json')
  const before = readFileSync(path)
  assert.equal(await move({ origin: 'http://example.test' }), 403)
  assert.equal(await move({ host: 'example.test', origin }), 403)
  assert.equal(await move({}), 403)
  assert.deepEqual(readFileSync(path), before)
  assert.equal(await move({ origin }), 200)
  assert.equal(harness.getPalace().cells[0].col, 3)
  const { rev } = await (await fetch(api + 'rev')).json()
  await moveCell(harness, { id: cell.id, col: 5, row: 6 })
  assert.ok((await (await fetch(api + 'rev')).json()).rev > rev)
  assert.equal((await (await fetch(api + 'palace')).json()).palace.cells[0].col, 5)
})
