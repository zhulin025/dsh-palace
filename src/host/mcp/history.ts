/** Codex 历史只在宿主层读取，绝不进入 Core 的记忆上下文或 MCP 返回值。 */
import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { lstat, readdir } from 'node:fs/promises'
import { basename, join, relative } from 'node:path'

import type { HistoryEntry, HistoryStatus } from '../../shared/history.ts'
interface Session {
  extractionVersion?: number
  schema: 1
  key: string
  sessionId: string
  source: string
  project: string
  workspace?: string
  repository?: string
  title: string
  offset: number
  lines: number
  size: number
  mtime: number
  inode: number
  updatedAt: string
  entries: HistoryEntry[]
}
interface Settings { schema: 1; paused: boolean; excluded: string[] }
const hash = (text: string) => createHash('sha256').update(text).digest('hex')
const safeKey = (key: string) => /^[a-f0-9]{64}$/.test(key)

function save(file: string, value: unknown) {
  const temp = `${file}.${randomUUID()}.tmp`
  try { writeFileSync(temp, JSON.stringify(value), { mode: 0o600, flag: 'wx' }); renameSync(temp, file) }
  finally { rmSync(temp, { force: true }) }
}

/** 不处理指令、工具结果、思维链和图片；保留原文，不猜测用户偏好或事实。 */
export function extractMessage(record: Record<string, any>): { role: 'user' | 'assistant'; text: string } | undefined {
  const p = record.payload
  if (record.type !== 'response_item' || p?.type !== 'message' || !Array.isArray(p.content)) return
  const final = p.phase === 'final_answer' || p.phase === 'final' || (p.phase === undefined && (p.channel === undefined || p.channel === 'final'))
  if (p.role !== 'user' && !(p.role === 'assistant' && final)) return
  let text = p.content.filter((c: any) => ['input_text', 'output_text', 'text'].includes(c?.type) && typeof c.text === 'string').map((c: any) => c.text).join('\n').trim()
  if (p.role === 'user') {
    if (/^# AGENTS\.md instructions\b/.test(text) || text.startsWith('Side conversation boundary.')) return
    text = text.replace(/<(environment_context|INSTRUCTIONS|permissions instructions|system-reminder|skill|in-app-browser-context|recommended_plugins|codex_internal_context|external_codex_apps_open_page|external_codex_apps_selected_page_part_\d+_of_\d+)(?:\s[^>]*)?>[\s\S]*?<\/\1>/g, '').trim()
  }
  if (!text || text.startsWith('<turn_aborted>') || /^# AGENTS\.md instructions\b/.test(text)) return
  return { role: p.role, text }
}

/** 一次扫描不越过符号链接，源文件始终只读。 */
async function filesUnder(dir: string): Promise<string[]> {
  let entries
  try { if ((await lstat(dir)).isSymbolicLink()) return []; entries = await readdir(dir, { withFileTypes: true }) }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error }
  const files: string[] = []
  for (const e of entries) {
    const path = join(dir, e.name)
    if (e.isDirectory()) files.push(...await filesUnder(path))
    else if (e.isFile() && e.name.endsWith('.jsonl')) files.push(path)
  }
  return files
}

/** 大工具输出可能占一整行；分块积累，避免每读 64 KB 就复制整条长记录。 */
async function* completeLines(file: string, start: number, end: number) {
  let parts: Buffer[] = [], length = 0
  for await (const raw of createReadStream(file, { start, end })) {
    const chunk = raw as Buffer
    let begin = 0, newline: number
    while ((newline = chunk.indexOf(10, begin)) !== -1) {
      const part = chunk.subarray(begin, newline)
      parts.push(part); length += part.length
      yield parts.length === 1 ? part : Buffer.concat(parts, length)
      parts = []; length = 0; begin = newline + 1
    }
    if (begin < chunk.length) { const part = chunk.subarray(begin); parts.push(part); length += part.length }
  }
  // 不产出未换行的尾巴：下次扫描从上次完整记录的 offset 重读。
}

export class LocalHistory {
  private readonly dir: string
  private readonly settingsFile: string
  private settings: Settings
  private sessions = new Map<string, Session>()
  private running?: Promise<void>
  private timer?: ReturnType<typeof setInterval>
  private stopped = false
  private lastSync: string | null = null
  private errors = 0
  private skippedLines = 0
  private readonly lockDir: string
  private readonly codexHome: string

  constructor(codexHome: string, dataDir: string) {
    this.codexHome = codexHome
    this.dir = join(dataDir, 'codex-history')
    mkdirSync(this.dir, { recursive: true, mode: 0o700 })
    this.settingsFile = join(this.dir, 'settings.json')
    this.lockDir = join(this.dir, '.sync-lock')
    this.settings = existsSync(this.settingsFile) ? JSON.parse(readFileSync(this.settingsFile, 'utf8')) : { schema: 1, paused: false, excluded: [] }
    if (this.settings.schema !== 1 || !Array.isArray(this.settings.excluded) || typeof this.settings.paused !== 'boolean') throw new Error('历史库设置版本或格式不支持，请升级；没有写入数据')
    // 不支持的数据版本拒绝写入，避免降级程序覆盖它。
    for (const file of requireFiles(this.dir)) {
      const session = JSON.parse(readFileSync(join(this.dir, file), 'utf8')) as Session
      if (session.schema !== 1 || !safeKey(session.key) || !Array.isArray(session.entries)) throw new Error('历史库版本或格式不支持，请升级；没有写入数据')
      if (!this.settings.excluded.includes(session.key)) this.sessions.set(session.key, session)
    }
  }

  start(interval = 86_400_000) {
    if (this.timer) return
    this.stopped = false
    void this.sync()
    this.timer = setInterval(() => void this.sync(), interval)
    this.timer.unref()
  }
  stop() { this.stopped = true; if (this.timer) clearInterval(this.timer); this.timer = undefined }
  status(): HistoryStatus {
    this.readSettings()
    return { sessions: this.sessions.size, entries: [...this.sessions.values()].reduce((n, s) => n + s.entries.length, 0), syncing: !!this.running,
      paused: this.settings.paused, lastSync: this.lastSync, errors: this.errors, skippedLines: this.skippedLines, excluded: this.settings.excluded.length }
  }
  pause(paused: boolean) { this.readSettings(); this.settings.paused = paused; save(this.settingsFile, this.settings) }
  forget(key: string) {
    this.readSettings()
    if (!safeKey(key)) throw new Error('会话编号无效')
    if (!this.settings.excluded.includes(key)) this.settings.excluded.push(key)
    save(this.settingsFile, this.settings)
    this.sessions.delete(key)
    rmSync(join(this.dir, key + '.json'), { force: true })
  }
  restoreExcluded() { this.readSettings(); this.settings.excluded = []; save(this.settingsFile, this.settings) }
  list(query = '', project = '', page = 0) {
    this.readSettings()
    const terms = query.toLocaleLowerCase().trim().split(/\s+/).filter(Boolean)
    const all = [...this.sessions.values()].filter(s => s.entries.length > 0)
    const matches = all.filter(s => (!project || s.project === project) && terms.every(t => `${s.title}\n${s.entries.map(e => e.text).join('\n')}`.toLocaleLowerCase().includes(t)))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    return { total: matches.length, projects: [...new Set(all.map(s => s.project))].sort(), sessions: matches.slice(page * 30, page * 30 + 30).map(s => ({
      key: s.key, title: s.title, project: s.project, updatedAt: s.updatedAt, count: s.entries.length,
      excerpt: (s.entries.find(e => terms.length && terms.every(t => e.text.toLocaleLowerCase().includes(t))) ?? s.entries.find(e => e.role === 'user'))?.text.slice(0, 220) ?? '',
    })) }
  }
  detail(key: string) {
    this.readSettings()
    if (!safeKey(key)) return undefined
    const s = this.sessions.get(key)
    if (!s) return undefined
    return { key: s.key, sessionId: s.sessionId, source: s.source, project: s.project, title: s.title, updatedAt: s.updatedAt, entries: s.entries }
  }
  /** 仅宿主层使用，不能注册为 MCP 工具。 */
  projectSources() {
    this.readSettings()
    return [...this.sessions.values()].map(s => ({ key: s.key, project: s.project, workspace: s.workspace ?? '', repository: s.repository ?? '', source: s.source, entries: s.entries }))
  }
  sync(): Promise<void> {
    if (this.running) return this.running
    try { this.readSettings() } catch { this.errors++; return Promise.resolve() }
    if (this.settings.paused || this.stopped) return Promise.resolve()
    this.running = this.scan().catch(() => { this.errors++ }).finally(() => { this.running = undefined })
    return this.running
  }
  private readSettings() {
    if (!existsSync(this.settingsFile)) return
    const next = JSON.parse(readFileSync(this.settingsFile, 'utf8')) as Settings
    if (next.schema !== 1 || !Array.isArray(next.excluded) || typeof next.paused !== 'boolean') throw new Error('不支持的历史设置')
    this.settings = next
    for (const key of next.excluded) this.sessions.delete(key)
  }
  private async scan() {
    // Codex 可同时启动多个 MCP，只有持锁进程写索引；死进程留下的锁可恢复。
    try { mkdirSync(this.lockDir, { mode: 0o700 }) }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      let owner: number
      try { owner = Number(readFileSync(join(this.lockDir, 'pid'), 'utf8')) } catch { return }
      if (!Number.isSafeInteger(owner) || owner <= 0) return
      try { process.kill(owner, 0); return } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ESRCH') return }
      rmSync(this.lockDir, { recursive: true, force: true })
      try { mkdirSync(this.lockDir, { mode: 0o700 }) } catch { return }
    }
    writeFileSync(join(this.lockDir, 'pid'), String(process.pid), { mode: 0o600 })
    try {
      this.readSettings()
      // 另一进程可能更新了索引；持锁后重新读，避免旧 offset 覆盖新内容。
      for (const name of requireFiles(this.dir)) {
        const s = JSON.parse(readFileSync(join(this.dir, name), 'utf8')) as Session
        if (s.schema !== 1 || !safeKey(s.key) || !Array.isArray(s.entries)) throw new Error('不支持的历史格式')
        if (!this.settings.excluded.includes(s.key)) this.sessions.set(s.key, s)
      }
      await this.scanFiles()
    } finally { rmSync(this.lockDir, { recursive: true, force: true }) }
  }
  private async scanFiles() {
    this.errors = 0; this.skippedLines = 0
    const files = [...await filesUnder(join(this.codexHome, 'sessions')), ...await filesUnder(join(this.codexHome, 'archived_sessions'))]
    // 同一文件移到归档目录后使用相同 key，不重复导入。
    for (const file of files) {
      if (this.settings.paused || this.stopped) break
      const key = hash(basename(file))
      if (this.settings.excluded.includes(key)) continue
      try { await this.read(file, key) } catch { this.errors++ }
    }
    this.lastSync = new Date().toISOString()
  }
  private async read(file: string, key: string) {
    const stat = await lstat(file)
    if (!stat.isFile() || stat.isSymbolicLink()) return
    const old = this.sessions.get(key)
    const source = relative(this.codexHome, file)
    if (old?.extractionVersion === 3 && old?.workspace !== undefined && old.repository !== undefined && old?.size === stat.size && old.mtime === stat.mtimeMs) {
      if (old.source !== source) { old.source = source; save(join(this.dir, key + '.json'), old) }
      return
    }
    // 追加从上个完整换行继续；截断、替换或等长改写则重新构建这一份摘录。
    const append = old && old.extractionVersion === 3 && old.workspace !== undefined && old.repository !== undefined && stat.ino === old.inode && stat.size > old.size
    const s: Session = append ? { ...old, entries: [...old.entries], source } : {
      schema: 1, extractionVersion: 3, key, sessionId: '', source, project: '未分类项目', workspace: '', repository: '', title: '未命名会话', offset: 0, lines: 0,
      size: 0, mtime: 0, inode: stat.ino, updatedAt: '', entries: [],
    }
    const seen = new Set(s.entries.map(e => e.id))
    let cursor = s.offset
    // 固定本轮文件末尾；尚未换行的记录留到下轮，防止正在写入的 JSON 被吃掉。
    if (stat.size > s.offset) {
      for await (const bytes of completeLines(file, s.offset, stat.size - 1)) {
        if (this.settings.paused || this.stopped || this.settings.excluded.includes(key)) return
        cursor += bytes.length + 1; s.lines++
        let r
        try { r = JSON.parse(bytes.toString('utf8')) } catch { this.skippedLines++; continue }
        if (!r || typeof r !== 'object' || Array.isArray(r)) { this.skippedLines++; continue }
        if (r.type === 'session_meta') {
          if (typeof r.payload?.id === 'string') s.sessionId = r.payload.id
          if (typeof r.payload?.git?.repository_url === 'string') s.repository = hash(r.payload.git.repository_url.replace(/\.git$/, ''))
          if (typeof r.payload?.cwd === 'string') { s.workspace = r.payload.cwd; s.project = basename(r.payload.cwd) || '未分类项目' }
        }
        const message = extractMessage(r)
        if (!message) continue
        const at = typeof r.timestamp === 'string' ? r.timestamp : ''
        const id = hash(`${message.role}\n${at}\n${message.text}`)
        if (seen.has(id)) continue
        seen.add(id)
        s.entries.push({ id, ...message, at, line: s.lines })
        if (s.title === '未命名会话' && message.role === 'user') s.title = message.text.replace(/\s+/g, ' ').slice(0, 90)
        if (at > s.updatedAt) s.updatedAt = at
      }
    }
    this.readSettings()
    s.offset = cursor; s.size = stat.size; s.mtime = stat.mtimeMs; s.inode = stat.ino
    if (this.settings.excluded.includes(key) || this.stopped || this.settings.paused) return
    save(join(this.dir, key + '.json'), s)
    this.sessions.set(key, s)
  }
}

// 同步启动只读本地索引文件，不接触 Codex 的鉴权、数据库或配置。
function requireFiles(dir: string): string[] { return readdirSync(dir).filter(name => /^[a-f0-9]{64}\.json$/.test(name)) }
