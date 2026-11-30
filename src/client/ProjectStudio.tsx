import { useEffect, useState } from 'react'
import { apiUrl, projectControl, projectView } from './api.ts'
import { currentFusion, type ProjectView } from '../shared/projects.ts'

export function ProjectStudio({ onOpen }: { onOpen: (cellId: string) => void }) {
  const [view, setView] = useState<ProjectView>(), [error, setError] = useState(''), [path, setPath] = useState('')
  const [query, setQuery] = useState(''), [category, setCategory] = useState(''), [selected, setSelected] = useState<string>(), [mode, setMode] = useState<'projects' | 'collisions'>('projects')
  const [mergeTarget, setMergeTarget] = useState('')
  const [confirm, setConfirm] = useState<string>()
  useEffect(() => {
    let alive = true
    const load = () => projectView().then(data => { if (alive) setView(data) }).catch(() => { if (alive) setError('本地项目服务暂时不可用') })
    void load()
    const timer = setInterval(load, 15_000); return () => { alive = false; clearInterval(timer) }
  }, [])
  const act = async (action: string, args: Record<string, string> = {}) => {
    try { setError(''); const data = await projectControl(action, args); setView(data); return !data.error }
    catch { setError('操作未完成，请检查本地服务和文件路径'); return false }
  }
  const projects = (view?.projects ?? []).filter(p => (!category || p.category === category) && `${p.title} ${p.profile?.summary ?? ''}`.toLocaleLowerCase().includes(query.toLocaleLowerCase()))
  const detail = view?.projects.find(p => p.key === selected)
  const name = (key: string) => view?.projects.find(p => p.key === key)?.title ?? '来源已移除'
  const categories = [...new Set(view?.projects.map(p => p.category))]
  return <main className="local-history project-studio">
    <header className="history-heading"><div><p className="history-eyebrow">PROJECTS · 本地灵感工作室</p><h1>让做过的项目，再长出新的想法。</h1><p>一项目一格，原话作依据。先发现可能性，再决定要不要连起来。</p></div><span className="history-badge">本机存储 · Codex 分析</span></header>
    <section className="studio-controls">
      <details><summary>导入或更新灵感收集器</summary><p>只读取 HTML 中的静态项目数据，不运行脚本、不加载图片或外链。重复导入会更新原格子。</p><div className="history-filters"><input aria-label="收集器 HTML 路径" placeholder="本机 inspiration_collector.html 的完整路径" value={path} onChange={e => setPath(e.target.value)} /><button disabled={!path || view?.busy} onClick={() => void act('import', { path })}>导入到宫殿</button></div>{view?.collector && <p>已连接一个本地收集器文件，源文件保持只读。</p>}</details>
      <div className="history-status"><strong>{view?.projects.length ?? 0} 个项目</strong><span>{categories.length} 类</span><button disabled={view?.busy} onClick={() => void act('sync')}>更新项目格子</button>
        <span>每日由 Codex 更新分析</span>
      </div>
      <p className="history-meta">无需安装本地模型。Codex 每日读取必要的项目原文，更新特点和关联；这些片段会进入 Codex 模型上下文。原始资料和分析结果保存在本机。即时更新可在 Codex 对话中提出。</p>
      {view?.busy && <p role="status">{view.phase} · {view.completed} / {view.total || '…'} <button onClick={() => void act('stop')}>停止整理</button></p>}
      {(error || view?.error) && <p role="alert" className="history-error">{error || view?.error}</p>}
    </section>
    <div className="studio-tabs"><button aria-pressed={mode === 'projects'} onClick={() => setMode('projects')}>项目档案</button><button aria-pressed={mode === 'collisions'} onClick={() => setMode('collisions')}>灵感碰撞 · {(view?.collisions.filter(c => c.status === 'candidate').length ?? 0) + (view?.fusionGroups?.filter(g => g.status === 'candidate').length ?? 0)}</button></div>
    {mode === 'projects' ? <>
      <div className="history-filters"><input aria-label="搜索项目" placeholder="找一个项目或特点…" value={query} onChange={e => setQuery(e.target.value)} /><select aria-label="项目分类" value={category} onChange={e => setCategory(e.target.value)}><option value="">全部分类</option>{categories.map(c => <option key={c}>{c}</option>)}</select></div>
      <div className="history-columns"><section aria-label="项目列表">{projects.map(p => <button key={p.key} className={`history-card ${selected === p.key ? 'selected' : ''}`} onClick={() => setSelected(p.key)}><>{p.cover && <img className="project-cover" src={apiUrl('project-cover', { key: p.key })} alt="本地项目预览" loading="lazy" />}</><span className="history-meta">{p.category} · {p.sources.length} 个来源</span><h2>{p.title}</h2><p>{p.profile?.fingerprint === p.fingerprint ? p.profile.summary : p.evidence[0]?.text || '等待提炼特点'}</p><span className="history-meta">{p.profile?.fingerprint === p.fingerprint ? '已有模型分析 · 待核实' : '原文已归档 · 等待提炼'} →</span></button>)}{!projects.length && <p className="history-empty">正在从本机会话整理项目；也可以导入灵感收集器。</p>}</section>
      <section className="history-detail" aria-label="项目档案">{!detail ? <div className="history-empty"><h2>从一个项目开始</h2><p>查看它想解决什么问题、可复用的特点，以及每条判断的原文依据。</p></div> : <><p className="history-eyebrow">{detail.category}</p><h2>{detail.title}</h2><button onClick={() => onOpen(detail.cellId)}>在宫殿中查看这个格子</button>
        {detail.profile?.fingerprint === detail.fingerprint ? <><h3>项目特点 · 模型判断</h3><p>{detail.profile.summary}</p>{detail.profile.features.map((f, i) => <article className="studio-feature" key={i}><strong>{f.text}</strong>{f.evidence.map(e => <blockquote key={e.id}>{e.quote}<small>{detail.evidence.find(s => s.id === e.id)?.source}</small></blockquote>)}</article>)}<p className="history-meta">模型：{detail.profile.model} · 结论需核实，不代表已实现能力</p></> : <p className="history-meta">{detail.profile ? '来源已有更新，需要重新提炼。' : '还没有模型分析，下面是可核对的原文。'}</p>}
        <details><summary>这是同一个项目？合并到另一格</summary><p>仅在确认两者是同一个项目时合并。保留目标格子的标题、分类和所有来源，手写卡片随之合并；旧特点需重新提炼，旧连线需重新确认。</p><select aria-label="合并目标项目" value={mergeTarget} onChange={e => setMergeTarget(e.target.value)}><option value="">选择保留的项目</option>{view?.projects.filter(p => p.key !== detail.key).map(p => <option key={p.key} value={p.key}>{p.title}</option>)}</select><button disabled={!mergeTarget || view?.busy || mergeTarget === detail.key} onClick={() => void act('merge', { from: detail.key, to: mergeTarget }).then(ok => { if (ok) { setSelected(mergeTarget); setMergeTarget('') } })}>确认是同一项目并合并</button></details>
        <details><summary>原文证据与来源（选取 {detail.evidence.length} / {detail.totalEvidence} 条）</summary><p>为分析控制上下文，只选首尾部分用户原话；完整会话仍在会话记忆中。</p>{detail.evidence.map(e => <article key={e.id} className="history-entry"><span className="history-meta">{e.source} · {e.role === 'collector' ? '收集器' : '用户原话'}</span><pre>{e.text}</pre></article>)}</details>
      </>}</section></div>
    </> : <section className="collision-grid" aria-label="灵感碰撞候选"><p className="history-meta">按原文依据寻找互补用途；关联强弱是模型判断，不是统计概率。建议会显示为宫殿地图上的金色射线。</p>
      {!view?.collisions.length && !view?.fusionGroups?.length && <div className="history-empty"><h2>让两个项目碰一碰</h2><p>Codex 每日整理新增资料并寻找互补用途。发现的关联先显示为金色候选射线，认可后保留为电弧。</p></div>}
      {view?.fusionGroups?.map(g => <article key={g.id} className="collision-card"><p className="history-eyebrow">{g.members.length} 个项目共同融合</p><h2>{g.title}</h2><p>{g.reason}</p><p>{g.idea}</p>{g.members.map(m => <p key={m.project}><strong>{name(m.project)}</strong>：{m.role}</p>)}<h3>共同验证的第一步</h3><p>{g.firstStep}</p><p>不确定性：{g.risk}</p><details><summary>所有成员的原文依据</summary>{g.evidence.map((e, i) => <blockquote key={i}>{e.quote}<small>{name(e.project)}</small></blockquote>)}</details>{!currentFusion(g, view.projects) ? <p className="history-error">成员资料已变化，需要重新分析。</p> : g.status === 'candidate' ? <div><button disabled={view.busy} onClick={() => void act('accept-group', { id: g.id })}>认可这个融合组</button><button disabled={view.busy} onClick={() => void act('dismiss-group', { id: g.id })}>隐藏这个融合组</button></div> : <p>{g.status === 'accepted' ? '已确认整体融合' : '已隐藏，不自动重新推荐'}</p>}</article>)}
      {view?.collisions.map(c => { const stale = !view.projects.some(p => p.key === c.from && p.fingerprint === c.fingerprints[0]) || !view.projects.some(p => p.key === c.to && p.fingerprint === c.fingerprints[1]); return <article key={c.id} className="collision-card"><p className="history-eyebrow">{name(c.from)} × {name(c.to)}</p><h2>{c.title}</h2><p>{c.idea}</p><h3>先做一个小实验</h3><p>{c.firstStep}</p><h3>需要验证</h3><p>{c.risk || '仍需用户验证实际可行性。'}</p><details><summary>两端的原文依据</summary>{c.evidence.map((e, i) => <blockquote key={i}>{e.quote}<small>{name(e.project)}</small></blockquote>)}</details>
        {stale ? <p className="history-error">来源已变化或移除，请重新生成建议。</p> : c.status === 'candidate' ? <div className="collision-actions">{confirm === c.id ? <><span>确认认可这条联系，并在宫殿连线？</span><button disabled={view.busy} onClick={() => void act('accept', { id: c.id }).then(ok => { if (ok) setConfirm(undefined) })}>确认连线</button><button onClick={() => setConfirm(undefined)}>取消</button></> : <button disabled={view.busy} onClick={() => setConfirm(c.id)}>认可这个联系</button>}<button disabled={view.busy} onClick={() => void act('dismiss', { id: c.id })}>暂不采用</button></div> : <p className="history-meta">{c.status === 'accepted' ? '你已认可 · 已在宫殿连线' : '已搁置，不自动重新推荐'}</p>}
      </article>})}
    </section>}
  </main>
}
