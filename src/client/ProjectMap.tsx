import { useEffect, useState } from 'react'
import { PalaceStage } from './standalone.tsx'
import { projectControl, projectView } from './api.ts'
import { currentFusion, type ProjectView } from '../shared/projects.ts'

/** 候选在地图上可见，但不写入 Core 的已确认电弧。 */
export function ProjectMap({ initialItemId, onHelp }: { initialItemId?: string; onHelp: () => void }) {
  const [view, setView] = useState<ProjectView>(), [selected, setSelected] = useState(''), [error, setError] = useState('')
  useEffect(() => {
    let alive = true
    const load = () => projectView().then(v => { if (alive) setView(v) }).catch(() => { if (alive) setError('暂时无法读取关联') })
    void load(); const timer = setInterval(load, 15_000)
    return () => { alive = false; clearInterval(timer) }
  }, [])
  const current = view?.collisions.filter(c => c.status !== 'dismissed' && view.projects.some(p => p.key === c.from && p.fingerprint === c.fingerprints[0]) && view.projects.some(p => p.key === c.to && p.fingerprint === c.fingerprints[1])) ?? []
  const relations = [...current].sort((a, b) => Number(b.strength === 'strong') - Number(a.strength === 'strong'))
  const groups = (view?.fusionGroups ?? []).filter(g => g.status !== 'dismissed' && currentFusion(g, view?.projects ?? []))
  const fusion = groups.find(g => g.id === selected)
  const detail = relations.find(c => c.id === selected)
  const project = (key: string) => view?.projects.find(p => p.key === key)
  const arcs = relations.filter(c => c.status === 'candidate').map(c => ({ from: project(c.from)!.cellId, to: project(c.to)!.cellId, strands: 1, why: c.evidence[0]?.quote ?? '', lastAt: c.at, suggestionId: c.id, strength: c.strength }))
  const act = async (action: string, id: string) => {
    try { const v = await projectControl(action, { id }); setView(v); setError(v.error) } catch { setError('保存失败，请重试') }
  }
  return <div className="project-map"><PalaceStage defaultIso initialItemId={initialItemId} onHelp={onHelp} suggestedArcs={arcs} fusionRays={groups.map(g => ({ id: g.id, title: g.title, cells: g.members.map(m => project(m.project)!.cellId), accepted: g.status === 'accepted', strong: g.strength === 'strong' }))} focusedArc={selected} onArcSelect={setSelected} />
    {!initialItemId && <aside className="map-relations" aria-label="地图关联建议"><h2>项目关联 · {relations.length} 对 / {groups.length} 组</h2><p>金色虚线：Codex 建议 · 银色电弧：已确认</p><p>紫色融合中心：多个项目共同组成方案，数字表示成员数。确认后变为银色，仍保留整体分组。</p><p>粗线表示依据较强，不是统计概率。点击射线或下列关系查看依据。</p>
      {error && <p role="alert">{error}</p>}
      {!relations.length && !groups.length && <p>暂无有证据的关联。每日整理后会出现在这里。</p>}
      <select aria-label="选择项目关联" value={selected} onChange={e => setSelected(e.target.value)}><option value="">选择关联或融合组</option>{groups.map(g => <option key={g.id} value={g.id}>【{g.members.length} 项目融合】{g.title}</option>)}{relations.map(c => <option key={c.id} value={c.id}>{project(c.from)?.title} × {project(c.to)?.title}</option>)}</select>
      {fusion && <article aria-label="多项目融合方案"><h3>{fusion.title}</h3><p>{fusion.members.length} 个项目 · {fusion.status === 'accepted' ? '已确认整体融合' : 'Codex 建议 · 待核实'}</p><p>{fusion.reason}</p><h4>一起能做什么</h4><p>{fusion.idea}</p><h4>各项目分工与依据</h4><div className="relation-sources">{fusion.members.map(member => <section key={member.project}><strong>{project(member.project)?.title}</strong><p>{member.role}</p><div className="source-ray" />{fusion.evidence.filter(e => e.project === member.project).map(e => <blockquote key={e.id}>{e.quote}<small>{project(e.project)?.evidence.find(s => s.id === e.id)?.source}</small></blockquote>)}</section>)}</div><h4>共同验证的第一步</h4><p>{fusion.firstStep}</p><p>不确定性：{fusion.risk}</p>{fusion.status === 'candidate' && <div><button disabled={view?.busy} onClick={() => void act('accept-group', fusion.id)}>认可这个融合组</button><button disabled={view?.busy} onClick={() => void act('dismiss-group', fusion.id)}>隐藏这个融合组</button></div>}</article>}
      {detail && <article><h3>{detail.title}</h3><p>{detail.strength === 'strong' ? '较强关联' : '探索性关联'} · {detail.status === 'accepted' ? '已确认' : '待核实'}</p><p>{detail.reason || detail.idea}</p><h4>融合建议</h4><p>{detail.idea}</p><h4>最小验证</h4><p>{detail.firstStep}</p><p>不确定性：{detail.risk}</p>
        <div className="relation-sources" aria-label="关联项目与会话依据">{[detail.from, detail.to].map(key => <section key={key}><strong>{project(key)?.title}</strong><div className="source-ray" />{detail.evidence.filter(e => e.project === key).map(e => <blockquote key={e.id}>{e.quote}<small>{project(key)?.evidence.find(s => s.id === e.id)?.source}</small></blockquote>)}</section>)}</div>
        {detail.status === 'candidate' && <div><button disabled={view?.busy} onClick={() => void act('accept', detail.id)}>认可并保留电弧</button><button disabled={view?.busy} onClick={() => void act('dismiss', detail.id)}>隐藏这条建议</button></div>}
      </article>}
    </aside>}
  </div>
}
