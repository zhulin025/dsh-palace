/** 项目整理在本机宿主层完成，Core 只收到通用格子、卡片和电弧。 */
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, statSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, normalize, resolve, extname, sep } from 'node:path'
import { homedir } from 'node:os'
import { firstEmptySlot } from '../../core/ops.ts'
import { Memory } from '../../core/memory.ts'
import { emptyItem, type Cell } from '../../shared/palace.ts'
import type { PalaceStore } from '../../core/store.ts'
import type { FusionGroup, Collision, ProjectEvidence, ProjectProfile, ProjectRecord, ProjectState, ProjectView } from '../../shared/projects.ts'
import type { LocalHistory } from './history.ts'
import { parseCollector } from './collector.ts'
import { localGenerate, localModels } from './local-model.ts'

const hash = (value: string) => createHash('sha256').update(value).digest('hex')
const cellId = (key: string) => 'c_' + hash(key).slice(0, 10)
const stamp = () => new Date().toISOString()
type ManagedCell = Cell & { managedKey?: string }
function save(path: string, data: unknown) {
  const temp = `${path}.${randomUUID()}.tmp`
  try { writeFileSync(temp, JSON.stringify(data), { mode: 0o600 }); renameSync(temp, path) } finally { rmSync(temp, { force: true }) }
}
function text(v: unknown, max = 2000): string { return typeof v === 'string' ? v.trim().slice(0, max) : '' }

/** 语义判断来自本地模型；代码只检查证据属于资料且引用确为原话。 */
export function validateProfile(raw: any, project: ProjectRecord, model: string): ProjectProfile {
  const summary = text(raw?.summary, 300), category = text(raw?.category, 40)
  if (!summary || !category || !Array.isArray(raw.features) || !raw.features.length) throw new Error('项目特点缺少结构或证据')
  const features = raw.features.slice(0, 5).map((f: any) => {
    const description = text(f?.text, 240)
    const evidence = Array.isArray(f?.evidence) ? f.evidence.map((e: any) => {
      const source = project.evidence.find(s => s.id === e?.id), quote = text(e?.quote, 400)
      if (!source || !quote || !source.text.includes(quote)) throw new Error('特点引用与原文不符，未保存')
      return { id: source.id, quote }
    }) : []
    if (!description || !evidence.length) throw new Error('每条特点都需要原文证据')
    return { text: description, evidence }
  })
  return { summary, category, features, model, fingerprint: project.fingerprint, at: stamp() }
}
function sample(project: ProjectRecord): ProjectEvidence[] {
  const input = project.evidence.filter(e => e.role !== 'assistant')
  const ordered = [...input.slice(0, 4), ...input.slice(-16)]
  const seen = new Set<string>(), result: ProjectEvidence[] = []; let budget = 5500
  for (const e of ordered) {
    if (seen.has(e.id) || budget < 80) continue
    seen.add(e.id); const excerpt = e.text.slice(0, Math.min(1000, budget)); budget -= excerpt.length
    result.push({ ...e, text: excerpt })
  }
  return result
}

export class ProjectMemory {
  private readonly dir: string
  private readonly file: string
  private state: ProjectState
  private job?: Promise<void>
  private abort?: AbortController
  private timer?: ReturnType<typeof setInterval>
  private phase = ''
  private error = ''
  private completed = 0
  private total = 0
  private models: string[] = []
  private readonly store: PalaceStore
  private readonly history: LocalHistory
  private readonly driver: { list: typeof localModels; generate: typeof localGenerate }
  constructor(store: PalaceStore, history: LocalHistory, driver = { list: localModels, generate: localGenerate }) {
    this.driver = driver
    this.store = store; this.history = history
    this.dir = join(store.dir, 'project-memory'); mkdirSync(this.dir, { recursive: true, mode: 0o700 })
    this.file = join(this.dir, 'state.json')
    this.state = this.read()
  }
  private read(): ProjectState {
    if (!existsSync(this.file)) return { schema: 1, groups: [], projects: [], collisions: [], model: '', updatedAt: '' }
    const state = JSON.parse(readFileSync(this.file, 'utf8')) as ProjectState
    if (state.schema !== 1 || !Array.isArray(state.projects) || !Array.isArray(state.collisions)) throw new Error('项目库版本不支持，请升级')
    return state
  }
  private persist() { this.state.updatedAt = stamp(); save(this.file, this.state) }
  view(): ProjectView {
    if (!this.job) this.state = this.read()
    return { ...this.state, busy: !!this.job, phase: this.phase, error: this.error, completed: this.completed, total: this.total, models: this.models }
  }
  start() { void this.sync(); this.timer = setInterval(() => { if (!this.job) void this.sync() }, 86_400_000); this.timer.unref() }
  cancel() { this.abort?.abort() }
  stop() { if (this.timer) clearInterval(this.timer); this.abort?.abort() }
  cover(key: string) { const p = this.read().projects.find(p => p.key === key); return p?.cover }
  async refreshModels() { this.models = await this.driver.list(); return this.models }
  private run(phase: string, task: () => Promise<void>): Promise<void> {
    if (this.job) return this.job
    this.job = (async () => {
      const lock = join(this.dir, '.lock')
      try { mkdirSync(lock) } catch {
        try { const pid = Number(readFileSync(join(lock, 'pid'), 'utf8')); process.kill(pid, 0); this.error = '另一进程正在整理，请稍后重试'; return }
        catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ESRCH') { this.error = '本地整理锁正在使用'; return } }
        rmSync(lock, { recursive: true, force: true }); mkdirSync(lock)
      }
      writeFileSync(join(lock, 'pid'), String(process.pid), { mode: 0o600 })
      this.abort = new AbortController(); this.phase = phase; this.error = ''; this.completed = 0; this.total = 0
      try { this.state = this.read(); await task() }
      catch { this.error = this.abort.signal.aborted ? '已停止，已完成的结果保留' : '本地整理未完成：请检查模型、来源或重试；没有调用远程服务' }
      finally { rmSync(lock, { recursive: true, force: true }); this.phase = ''; this.abort = undefined }
    })().finally(() => { this.job = undefined })
    return this.job
  }
  async importCollector(file: string) {
    if (!isAbsolute(file) || !file.endsWith('.html')) throw new Error('请提供本机 HTML 文件的绝对路径')
    // 先完整验证，再修改设置；网页脚本不会执行。
    parseCollector(file)
    await this.run('导入灵感收集器', async () => { this.state.collector = file; this.persist(); await this.collect() })
  }
  sync() { return this.run('整理项目格子', () => this.collect()) }
  private async collect() {
    await this.history.sync()
    const old = new Map(this.state.projects.map(p => [p.key, p]))
    const byKey = new Map<string, ProjectRecord>(), paths = new Map<string, string>(), directories = new Map<string, string[]>()
    const put = (key: string, title: string, category: string) => {
      let p = byKey.get(key)
      if (!p) { p = { key, cellId: cellId(key), title, category, sources: [], evidence: [], totalEvidence: 0, fingerprint: '' }; byKey.set(key, p) }
      return p
    }
    let groups: string[] = []
    if (this.state.collector) {
      const collector = parseCollector(this.state.collector); groups = collector.groups
      for (const item of collector.projects) {
        const key = hash('collector:' + resolve(this.state.collector) + ':' + item.id)
        const p = put(key, item.title, item.group || item.category || '未分类灵感')
        const body = [item.sub, item.desc, item.category && `原分类：${item.category}`, item.tags.length ? `原标签：${item.tags.join('、')}` : ''].filter(Boolean).join('\n')
        if (item.image && !/^[a-z]+:/i.test(item.image)) {
          const cover = resolve(dirname(this.state.collector), item.image)
          if (cover.startsWith(dirname(this.state.collector) + sep) && /\.(?:png|jpe?g|webp|gif)$/i.test(cover) && existsSync(cover) && statSync(cover).isFile()) p.cover = cover
        }
        p.sources.push('灵感收集器')
        p.evidence.push({ id: hash('collector:' + item.id + ':' + body).slice(0, 16), text: body || item.title, source: '灵感收集器 / ' + item.id, role: 'collector' })
        if (item.path) paths.set(normalize(resolve(dirname(this.state.collector), item.path)), key)
        if (item.path) {
          const dir = dirname(resolve(dirname(this.state.collector), item.path))
          directories.set(dir, [...new Set([...(directories.get(dir) ?? []), key])])
        }
      }
    }
    for (const session of this.history.projectSources()) {
      if (!session.entries.length) continue
      const workspace = normalize(session.workspace)
      const generic = !session.workspace || [homedir(), join(homedir(), 'Downloads'), join(homedir(), 'Desktop'), '/', '/tmp'].includes(workspace) || /[/\\](?:visualizations|sessions)[/\\]/.test(workspace)
      const matched = !generic && (paths.get(workspace) ?? (directories.get(workspace)?.length === 1 ? directories.get(workspace)![0] : undefined))
      const key = matched || hash(session.repository ? 'repository:' + session.repository : generic ? 'session-project:' + session.key : 'workspace:' + workspace)
      const title = generic ? (session.entries.find(e => e.role === 'user')?.text.replace(/\s+/g, ' ').slice(0, 60) || session.project) : session.project
      const p = put(key, title, old.get(key)?.profile?.category || 'Codex · 待整理')
      p.sources.push(session.source)
      for (const e of session.entries) p.evidence.push({ id: hash(session.key + ':' + e.id).slice(0, 16), text: e.text, source: `${session.source}:${e.line}`, role: e.role })
    }
    for (const [from, to] of Object.entries(this.state.merges ?? {})) {
      const a = byKey.get(from), b = byKey.get(to)
      if (a && b && from !== to) { b.sources.push(...a.sources); b.evidence.push(...a.evidence); byKey.delete(from) }
    }
    const projects = [...byKey.values()]
    for (const p of projects) {
      p.evidence = [...new Map(p.evidence.map(e => [e.id, e])).values()]
      p.totalEvidence = p.evidence.length
      p.fingerprint = hash(p.evidence.map(e => e.id).sort().join(':'))
      const previous = old.get(p.key)?.profile
      p.profile = previous?.fingerprint === p.fingerprint ? previous : undefined
      if (p.profile?.fingerprint === p.fingerprint && !p.sources.includes('灵感收集器')) p.category = p.profile.category
      // 全量原文在历史库；格子中保留有界的证据选段，注明可回溯来源。
      p.evidence = sample(p)
    }
    if (JSON.stringify(projects.map(p => [p.key, p.fingerprint, p.category, p.title, p.cover])) === JSON.stringify(this.state.projects.map(p => [p.key, p.fingerprint, p.category, p.title, p.cover]))) return
    this.state.groups = [...new Set([...groups, ...projects.map(p => p.category)])]
    this.state.projects = projects
    await this.writeCells()
    this.persist()
  }
  private async writeCells() {
    const projects = this.state.projects
    await this.store.mutate(tx => {
      const cells = tx.palace.cells as ManagedCell[]
      const ensure = (key: string, kind: 'group' | 'note', title: string, parentId: string | null): ManagedCell => {
        const id = cellId(key), existing = cells.find(c => c.id === id)
        if (existing && existing.managedKey !== key) throw new Error('项目编号冲突，未覆盖格子')
        if (existing) return existing
        const cell: ManagedCell = { id, kind, title, parentId, ...firstEmptySlot(tx.palace, parentId), createdAt: stamp(), managedKey: key }
        cells.push(cell); if (kind !== 'group') tx.createItem(emptyItem(id, null))
        return cell
      }
      for (const p of projects) {
        const group = ensure('project-group:' + p.category, 'group', p.category, null)
        const cell = ensure(p.key, 'note', p.title, group.id)
        if (cell.parentId !== group.id) { cell.parentId = group.id; Object.assign(cell, firstEmptySlot({ ...tx.palace, cells: cells.filter(c => c.id !== cell.id) }, group.id)) }
        cell.title = p.title; cell.subtitle = p.profile?.fingerprint === p.fingerprint ? p.profile.summary.slice(0, 60) : `${p.sources.length} 个来源 · 待提炼`
        const item = tx.item(cell.id)
        item.cards = item.cards.filter(k => !(k as any).projectEvidence)
        for (const e of p.evidence) {
          const id = 'k_' + hash(p.key + ':' + e.id).slice(0, 10); e.cardId = id
          item.cards.push({ id, type: 'excerpt', quote: e.text, note: `来源：${e.source}（原文选段）`, createdAt: stamp(), projectEvidence: true } as any)
        }
        item.inspirations = item.inspirations.filter(i => !(i as any).projectProfile)
        if (p.profile?.fingerprint === p.fingerprint) item.inspirations.push({ id: 'i_' + hash(p.key + ':profile').slice(0, 10), title: '项目特点 · 模型整理（待核实）', body: p.profile.summary + '\n\n' + p.profile.features.map(f => `- ${f.text}\n${f.evidence.map(e => `  原话：${e.quote}`).join('\n')}`).join('\n'), createdAt: p.profile.at, projectProfile: true } as any)
      }
      // 来源被移除时清除托管摘录，但保留格子和手写内容。
      const live = new Set(projects.map(p => p.key))
      for (const c of cells) if (c.kind === 'note' && c.managedKey && !live.has(c.managedKey)) {
        const item = tx.item(c.id); item.cards = item.cards.filter(k => !(k as any).projectEvidence); item.inspirations = item.inspirations.filter(i => !(i as any).projectProfile)
        c.subtitle = '来源已移除'
        if (!item.cards.length && !item.inspirations.length) { tx.deleteItem(c.id); c.managedKey = 'removed-project' }
      }
      tx.palace.cells = cells.filter(c => c.managedKey !== 'removed-project' && !(c.kind === 'group' && c.managedKey?.startsWith('project-group:') && !cells.some(child => child.parentId === c.id)))
    })
  }
  merge(from: string, to: string) {
    return this.run('合并项目来源', async () => {
      const source = this.state.projects.find(p => p.key === from), target = this.state.projects.find(p => p.key === to)
      if (!source || !target || source === target) throw new Error('请选择两个不同的项目')
      await this.store.mutate(tx => {
        const a = tx.item(source.cellId), b = tx.item(target.cellId)
        const cards = a.cards.filter(k => !(k as any).projectEvidence), inspirations = a.inspirations.filter(i => !(i as any).projectProfile)
        b.cards.push(...cards.filter(k => !b.cards.some(x => x.id === k.id)))
        b.inspirations.push(...inspirations.filter(i => !b.inspirations.some(x => x.id === i.id)))
        a.cards = a.cards.filter(k => (k as any).projectEvidence); a.inspirations = a.inspirations.filter(i => (i as any).projectProfile)
      })
      this.state.merges ??= {}
      for (const key of Object.keys(this.state.merges)) if (this.state.merges[key] === from) this.state.merges[key] = to
      this.state.merges[from] = to; this.persist(); await this.collect()
    })
  }
  /** Codex 显式读取有界材料；本程序不连接远程模型。 */
  analysisInput() {
    const state = this.view()
    return { schema: 1, fusionGroups: state.fusionGroups ?? [], projects: state.projects.map(p => ({ key: p.key, title: p.title, fingerprint: p.fingerprint, category: p.category,
      profile: p.profile, evidence: p.evidence })), collisions: state.collisions.map(c => ({ id: c.id, from: c.from, to: c.to, fingerprints: c.fingerprints, status: c.status })) }
  }
  /** 整批先验证指纹和原话，再写入；模型不能把候选标记为用户认可。 */
  applyCodex(input: any) {
    return this.run('保存 Codex 分析', async () => {
      if (input?.schema !== 1 || !Array.isArray(input.profiles) || !Array.isArray(input.collisions)) throw new Error('分析格式错误')
      const profiles = input.profiles.map((entry: any) => {
        const project = this.state.projects.find(p => p.key === entry.key)
        if (!project || entry.fingerprint !== project.fingerprint) throw new Error('资料已变化')
        return { project, profile: validateProfile(entry, project, 'Codex') }
      })
      const collisions: Collision[] = input.collisions.map((entry: any) => {
        const a = this.state.projects.find(p => p.key === entry.from), b = this.state.projects.find(p => p.key === entry.to)
        if (!a || !b || a === b || entry.fingerprints?.[0] !== a.fingerprint || entry.fingerprints?.[1] !== b.fingerprint) throw new Error('关联资料已变化')
        if (!['strong', 'medium'].includes(entry.strength) || !text(entry.reason) || !text(entry.title) || !text(entry.idea) || !text(entry.firstStep) || !text(entry.risk)) throw new Error('关联信息不完整')
        const evidence = (Array.isArray(entry.evidence) ? entry.evidence : []).map((e: any) => {
          const p = [a, b].find(p => p.key === e.project), source = p?.evidence.find(s => s.id === e.id), quote = text(e.quote, 400)
          if (!source || !quote || !source.text.includes(quote)) throw new Error('关联原话不符')
          return { project: p!.key, id: source.id, quote }
        })
        if (![a, b].every(p => evidence.some((e: any) => e.project === p.key))) throw new Error('需要双方依据')
        return { id: hash([a.key, b.key].sort().join(':')), from: a.key, to: b.key, title: text(entry.title, 100), idea: text(entry.idea), firstStep: text(entry.firstStep), risk: text(entry.risk),
          strength: entry.strength, reason: text(entry.reason), analyst: 'Codex', evidence, fingerprints: [a.fingerprint, b.fingerprint], status: 'candidate', at: stamp() }
      })
      if (input.fusionGroups !== undefined && !Array.isArray(input.fusionGroups)) throw new Error('融合组格式错误')
      const fusionGroups: FusionGroup[] = (input.fusionGroups ?? []).map((entry: any) => {
        if (!Array.isArray(entry.members) || entry.members.length < 3 || entry.members.length > 8 || new Set(entry.members.map((m: any) => m.project)).size !== entry.members.length) throw new Error('融合组需要 3 至 8 个不同项目')
        const members = entry.members.map((m: any) => {
          const p = this.state.projects.find(p => p.key === m.project)
          if (!p || p.fingerprint !== m.fingerprint || !text(m.role, 300)) throw new Error('成员资料已变化或缺少分工')
          return { project: p.key, fingerprint: p.fingerprint, role: text(m.role, 300) }
        })
        if (!['strong', 'medium'].includes(entry.strength) || !['title', 'reason', 'idea', 'firstStep', 'risk'].every(k => text(entry[k]))) throw new Error('融合方案不完整')
        const evidence = (Array.isArray(entry.evidence) ? entry.evidence : []).map((e: any) => {
          const p = this.state.projects.find(p => p.key === e.project && members.some((m: any) => m.project === p.key))
          const source = p?.evidence.find(s => s.id === e.id), quote = text(e.quote, 400)
          if (!source || !quote || !source.text.includes(quote)) throw new Error('融合组证据无效')
          return { project: p!.key, id: source.id, quote }
        })
        if (!members.every((m: any) => evidence.some((e: any) => e.project === m.project))) throw new Error('每个成员都需要原话依据')
        return { id: 'fusion_' + hash(members.map((m: any) => m.project).sort().join(':')), title: text(entry.title, 100), members,
          reason: text(entry.reason), idea: text(entry.idea), firstStep: text(entry.firstStep), risk: text(entry.risk), strength: entry.strength, evidence, status: 'candidate', at: stamp() }
      })
      for (const { project, profile } of profiles) { project.profile = profile; if (!project.sources.includes('灵感收集器')) project.category = profile.category }
      for (const c of collisions) {
        const old = this.state.collisions.find(x => x.id === c.id)
        // 用户已否定或认可的关系不被自动分析覆盖。
        if (old && old.status !== 'candidate') continue
        this.state.collisions = [...this.state.collisions.filter(x => x.id !== c.id), c]
      }
      this.state.fusionGroups ??= []
      for (const group of fusionGroups) {
        const old = this.state.fusionGroups.find(g => g.id === group.id)
        if (old && old.status !== 'candidate') continue
        this.state.fusionGroups = [...this.state.fusionGroups.filter(g => g.id !== group.id), group]
      }
      this.state.groups = [...new Set(this.state.projects.map(p => p.category))]
      this.state.model = 'Codex'; await this.writeCells(); this.persist()
    })
  }
  decideFusion(id: string, accept: boolean) {
    return this.run('保存多项目融合选择', async () => {
      const group = this.state.fusionGroups?.find(g => g.id === id)
      if (!group || group.status !== 'candidate') throw new Error('融合组不存在或已处理')
      if (accept && !group.members.every(m => this.state.projects.some(p => p.key === m.project && p.fingerprint === m.fingerprint))) throw new Error('成员资料已变化，请重新分析')
      // 认可的是整体组合，不推断任意两个成员之间也有独立联系。
      group.status = accept ? 'accepted' : 'dismissed'; this.persist()
    })
  }
  analyze(model: string) {
    return this.run('提炼项目特点', async () => {
      if (!(await this.driver.list()).includes(model)) throw new Error('本地模型未安装')
      this.state.model = model; await this.collect()
      const todo = this.state.projects.filter(p => p.profile?.fingerprint !== p.fingerprint || p.profile?.model !== model)
      this.total = todo.length
      for (const project of todo) {
        if (this.abort?.signal.aborted) break
        const raw = await this.driver.generate(model, '为这个项目整理特点。返回 {summary:一句话概括,category:从已有分类中选最合适的或提出简短新分类,features:[{text:特点或限制,evidence:[{id:资料编号,quote:对应资料中的连续原话}]}]}。特点最多3条。每条必须有可核对原话。仅把资料描述为目标/需求或有证据的能力，不假定已完成。', { title: project.title, categories: this.state.groups, evidence: project.evidence }, this.abort?.signal)
        project.profile = validateProfile(raw, project, model)
        if (!project.sources.includes('灵感收集器')) project.category = project.profile.category
        this.state.groups = [...new Set([...this.state.groups, project.category])]
        await this.writeCells(); this.persist(); this.completed++
      }
    })
  }
  collide(model: string) {
    return this.run('寻找灵感碰撞', async () => {
      if (!(await this.driver.list()).includes(model)) throw new Error('本地模型未安装')
      const projects = this.state.projects.filter(p => p.profile?.fingerprint === p.fingerprint)
      if (projects.length < 2) throw new Error('先提炼至少两个项目')
      // 分批为每个项目找互补对象，避免把全部原文塞入模型，也避免只比较同类。
      this.total = Math.min(projects.length, 12)
      const start = this.state.collisionCursor ?? 0
      for (let i = 0; i < this.total; i++) {
        if (this.abort?.signal.aborted) break
        const a = projects[(start + i) % projects.length], others = projects.filter(b => b.key !== a.key && !this.state.collisions.some(c => c.id === hash([a.key, b.key].sort().join(':')) && c.status !== 'candidate'))
        this.state.collisionCursor = start + i + 1
        const options = others.map(b => ({ key: b.key, title: b.title, category: b.category, summary: b.profile!.summary.slice(0, 120) })).sort((x, y) => hash(a.key + x.key + start).localeCompare(hash(a.key + y.key + start))).slice(0, 20)
        const choice = await this.driver.generate(model, '从候选项目中挑一个与主项目互补、组合后有具体用途的项目。不要仅因名称相似就连接。返回 {key:候选项目编号}；没有合理对象时返回 {key:""}。', { main: { title: a.title, profile: a.profile }, candidates: options }, this.abort?.signal)
        const b = others.find(b => b.key === choice.key)
        if (!b) { this.completed++; continue }
        const id = hash([a.key, b.key].sort().join(':'))
        if (this.state.collisions.some(c => c.id === id && (c.status !== 'candidate' || c.fingerprints.includes(a.fingerprint) && c.fingerprints.includes(b.fingerprint)))) { this.completed++; continue }
        const raw = await this.driver.generate(model, '提出一个可实施的项目融合实验。返回 {title,idea:组合后解决什么问题及双方分别提供什么,firstStep:最小验证步骤,risk:关键不确定性,evidence:[{project:项目编号,id:证据编号,quote:证据中连续原话}]}。两端各至少一条原话，不能杜撰现有能力。只提出建议，不声称用户已认可。', { projects: [a, b].map(p => ({ key: p.key, title: p.title, profile: p.profile, evidence: p.evidence })) }, this.abort?.signal)
        const evidence = Array.isArray(raw.evidence) ? raw.evidence.map((e: any) => {
          const p = [a, b].find(p => p.key === e.project), source = p?.evidence.find(s => s.id === e.id), quote = text(e.quote, 400)
          if (!source || !quote || !source.text.includes(quote)) throw new Error('碰撞建议证据无效')
          return { project: p!.key, id: source.id, quote }
        }) : []
        if (![a, b].every(p => evidence.some((e: any) => e.project === p.key)) || !text(raw.idea) || !text(raw.firstStep)) throw new Error('碰撞建议不完整')
        const c: Collision = { id, from: a.key, to: b.key, title: text(raw.title, 100), idea: text(raw.idea), firstStep: text(raw.firstStep), risk: text(raw.risk), evidence, fingerprints: [a.fingerprint, b.fingerprint], status: 'candidate', at: stamp() }
        this.state.collisions = [...this.state.collisions.filter(x => x.id !== id), c]; this.persist(); this.completed++
      }
      this.persist()
    })
  }
  decide(id: string, accept: boolean) {
    return this.run('保存碰撞选择', async () => {
      const c = this.state.collisions.find(c => c.id === id)
      if (!c || c.status !== 'candidate') throw new Error('候选不存在或已处理')
      if (!accept) { c.status = 'dismissed'; this.persist(); return }
      const a = this.state.projects.find(p => p.key === c.from), b = this.state.projects.find(p => p.key === c.to)
      if (!a || !b || a.fingerprint !== c.fingerprints[0] || b.fingerprint !== c.fingerprints[1]) throw new Error('资料已变化，请重新生成')
      const ids = c.evidence.map(e => [a, b].find(p => p.key === e.project)?.evidence.find(s => s.id === e.id)?.cardId).filter((id): id is string => !!id)
      const why = Array.from(c.evidence[0].quote).slice(0, 40).join('')
      const link = new Memory(this.store).addLink({ from: a.cellId, to: b.cellId, why, evidence: ids, userAsked: true })
      c.status = 'accepted'; c.linkId = link.id; this.persist()
    })
  }
}
