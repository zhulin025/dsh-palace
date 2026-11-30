import { useEffect, useRef, useState } from 'react'
import { historyControl, historyDetail, historyList, historyStatus } from './api.ts'
import type { HistoryDetail, HistoryList, HistoryStatus } from '../shared/history.ts'

const date = (value: string | null) => value ? new Date(value).toLocaleString() : '尚未同步'

export function LocalHistory() {
  const [status, setStatus] = useState<HistoryStatus>()
  const [list, setList] = useState<HistoryList>({ total: 0, sessions: [], projects: [] })
  const [detail, setDetail] = useState<HistoryDetail>()
  const [query, setQuery] = useState(''), [project, setProject] = useState(''), [page, setPage] = useState(0)
  const [error, setError] = useState(''), [version, setVersion] = useState(0)
  const [confirmForget, setConfirmForget] = useState(false), [visible, setVisible] = useState(40)
  const selected = useRef(0)
  useEffect(() => {
    let alive = true
    const poll = () => historyStatus().then(value => { if (alive) setStatus(value) }).catch(() => { if (alive) setError('本地服务暂时不可用，请检查是否仍在运行。') })
    void poll(); const timer = setInterval(poll, 3000)
    return () => { alive = false; clearInterval(timer) }
  }, [])
  useEffect(() => {
    let alive = true
    const timer = setTimeout(() => { void historyList(query, project, page).then(value => { if (alive) setList(value) }).catch(() => { if (alive) setError('无法读取本地索引。') }) }, 180)
    return () => { alive = false; clearTimeout(timer) }
  }, [query, project, page, status?.lastSync, version])
  useEffect(() => {
    if (!detail) return
    let alive = true
    const key = detail.key
    void historyDetail(key).then(value => { if (alive) setDetail(current => current?.key === key ? value : current) }).catch(() => {})
    return () => { alive = false }
  }, [detail?.key, status?.lastSync])
  const control = async (action: 'sync' | 'pause' | 'resume' | 'restore' | 'forget', key?: string) => {
    try { setError(''); setStatus(await historyControl(action, key)); setVersion(v => v + 1); return true }
    catch { setError('操作未完成，请稍后重试。'); return false }
  }
  const open = async (key: string) => {
    const request = ++selected.current
    setDetail(undefined); setConfirmForget(false); setVisible(40)
    try { const next = await historyDetail(key); if (request === selected.current) setDetail(next) }
    catch { if (request === selected.current) setError('无法读取这份本地摘录。') }
  }
  return <main className="local-history">
    <header className="history-heading">
      <div><p className="history-eyebrow">CODEX · 仅保存在这台电脑</p><h1>从对话里，找回思路。</h1>
        <p>自动收集本机的用户消息与最终答复。保留原话和来源，不把 AI 答复当成你的事实；每日 Codex 分析会读取必要片段。</p></div>
      <span className="history-badge">本地隐私模式</span>
    </header>
    <section className="history-status" aria-label="同步状态">
      <strong>{status?.sessions ?? 0} 份会话</strong><span>{status?.entries ?? 0} 条摘录</span>
      <span role="status">{status?.paused ? '已暂停自动同步' : status?.syncing ? '正在本机导入…' : '每天检查新增内容'}</span>
      <button disabled={!status || status.syncing || status.paused} onClick={() => void control('sync')}>立即同步</button>
      <button disabled={!status} onClick={() => void control(status?.paused ? 'resume' : 'pause')}>{status?.paused ? '恢复同步' : '暂停同步'}</button>
    </section>
    <p className="history-meta">上次检查：{date(status?.lastSync ?? null)} · 来源：Codex 本地 sessions / archived_sessions · 不读取工具输出、系统提示、推理和附件</p>
    {!!status?.errors && <p role="alert">{status.errors} 份文件未能读取，其他内容已保留；下次同步会重试。</p>}
    {!!status?.skippedLines && <p role="alert">本轮跳过 {status.skippedLines} 条损坏记录；原日志未修改。</p>}
    {error && <p className="history-error" role="alert">{error}</p>}
    <div className="history-filters">
      <input aria-label="搜索本地记忆" placeholder="搜索你说过的话、解决过的问题…" value={query} onChange={e => { setQuery(e.target.value); setPage(0) }} />
      <select aria-label="按项目筛选" value={project} onChange={e => { setProject(e.target.value); setPage(0) }}><option value="">所有项目</option>{list.projects.map(p => <option key={p}>{p}</option>)}</select>
    </div>
    <div className="history-columns">
      <section className="history-results" aria-label="历史会话">
        <p className="history-meta">找到 {list.total} 份会话</p>
        {list.sessions.map(s => <button key={s.key} className={`history-card ${detail?.key === s.key ? 'selected' : ''}`} onClick={() => void open(s.key)}>
          <span className="history-meta">{s.project} · {date(s.updatedAt)}</span><h2>{s.title}</h2><p>{s.excerpt}</p><span className="history-meta">{s.count} 条原文摘录 →</span>
        </button>)}
        {!list.sessions.length && <p className="history-empty">{status?.syncing ? '正在建立本地索引，摘录会逐步出现。' : query || project ? '没有找到匹配内容。' : '还没有可显示的对话。首次导入需要一点时间。'}</p>}
        <div className="history-pagination"><button disabled={!page} onClick={() => setPage(p => p - 1)}>上一页</button><span>{page + 1}</span><button disabled={(page + 1) * 30 >= list.total} onClick={() => setPage(p => p + 1)}>下一页</button></div>
      </section>
      <section className="history-detail" aria-label="会话摘录">
        {!detail ? <div className="history-empty"><h2>选择一份对话</h2><p>这里展示有来源的原文摘录。完整摘录在本机页面显示，链接以纯文本呈现。</p><p>项目特点与关联由 Codex 每日任务更新，可在宫殿地图中查看。</p></div> : <>
          <h2>{detail.title}</h2><p className="history-meta">{detail.project} · 会话 {detail.sessionId || '未记录编号'}</p>
          <p className="history-source">来源：{detail.source}</p>
          <details><summary>移除此会话的本地摘录</summary><p>仅删除本地历史库的副本，并停止重新导入这一份会话。不会删除 Codex 原日志。</p>
            {!confirmForget ? <button onClick={() => setConfirmForget(true)}>移除…</button> : <button onClick={() => { void control('forget', detail.key).then(ok => { if (ok) { ++selected.current; setDetail(undefined) } }) }}>确认移除并停止导入</button>}
          </details>
          {detail.entries.slice(0, visible).map(entry => <article className={`history-entry ${entry.role}`} key={entry.id}>
            <div className="history-meta"><strong>{entry.role === 'user' ? '你说' : 'AI 最终答复 · 未核实'}</strong><span>{date(entry.at)} · 原日志第 {entry.line} 行</span></div>
            <pre>{entry.text}</pre>
          </article>)}
          {detail.entries.length > visible && <button onClick={() => setVisible(n => n + 40)}>继续显示后 40 条</button>}
        </>}
      </section>
    </div>
    {!!status?.excluded && <details className="history-excluded"><summary>{status.excluded} 份会话已停止导入</summary><p>恢复后会从本机原日志重新收集这些会话。</p><button onClick={() => void control('restore')}>恢复全部已移除会话的导入</button></details>}
  </main>
}
