/** 一个融合中心连接所有成员，表达整体组合，不把三方关系拆成三条独立判断。 */
import type { Cell } from '../../shared/palace.ts'
import { project, type Matrix } from './projection.ts'
export interface FusionRay { id: string; title: string; cells: string[]; accepted: boolean; strong: boolean }
interface Props {
  groups: FusionRay[]; cells: Cell[]; focused?: string; onSelect?: (id: string) => void
  amount: number; m: Matrix; cam: { x: number; y: number; scale: number }; size: { w: number; h: number }; B: number
  worldCell: (c: Cell) => { col: number; row: number }
}
export function FusionRays({ groups, cells, focused, onSelect, amount, m, cam, size, B, worldCell }: Props) {
  const points = new Map(cells.filter(c => c.kind !== 'group').map(c => {
    const w = worldCell(c), p = project(m, cam.x + (w.col * B + B - 43) * cam.scale, cam.y + (w.row * B + 42) * cam.scale, size.w, size.h)
    return [c.id, { x: p.x, y: p.y - 35 * amount * cam.scale }] as const
  }))
  if (amount < .01) return null
  return <svg className="mp-fusions" width={size.w} height={size.h} style={{ opacity: amount }} aria-label="多项目融合连线">
    {groups.map((g, index) => {
      const members = g.cells.map(id => points.get(id))
      if (members.some(p => !p)) return null
      const ps = members.filter((p): p is { x: number; y: number } => !!p)
      const hub = { x: ps.reduce((s, p) => s + p.x, 0) / ps.length + (index % 3 - 1) * 24, y: ps.reduce((s, p) => s + p.y, 0) / ps.length - 65 - (index % 3) * 24 }
      return <g key={g.id} className={`mp-fusion ${g.accepted ? 'is-accepted' : ''} ${focused === g.id ? 'is-focused' : ''}`} opacity={focused && focused !== g.id ? .18 : .9}>
        {ps.map((p, i) => <path key={g.cells[i]} className="mp-fusion-spoke" strokeWidth={g.strong ? 2.4 : 1.6} d={`M${p.x},${p.y} Q${p.x},${hub.y} ${hub.x},${hub.y}`} />)}
        <g className="mp-fusion-hub" role="button" tabIndex={0} aria-label={`${g.title} · ${ps.length} 个项目融合`} onPointerDown={e => e.stopPropagation()} onClick={e => { e.stopPropagation(); onSelect?.(g.id) }} onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); onSelect?.(g.id) } }}>
          <circle cx={hub.x} cy={hub.y} r={18} /><text x={hub.x} y={hub.y + 5} textAnchor="middle">{ps.length}</text>
          <text className="mp-fusion-label" x={hub.x} y={hub.y - 27} textAnchor="middle">{g.title.length > 16 ? g.title.slice(0, 16) + '…' : g.title}</text>
        </g>
      </g>
    })}
  </svg>
}
