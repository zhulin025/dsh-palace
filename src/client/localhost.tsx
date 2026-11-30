import { useState } from 'react'
import shareCss from './share/share.css?raw'
import historyCss from './history.css?raw'
import { mountStandalone } from './standalone.tsx'
import { ProjectMap } from './ProjectMap.tsx'
import { ProjectStudio } from './ProjectStudio.tsx'
import { LocalHistory } from './LocalHistory.tsx'

// 包括用户正文中的链接都不导航；历史用纯文本显示，不解释 Markdown 或 HTML。
document.addEventListener('click', event => {
  const a = (event.target as Element | null)?.closest?.('a[href]')
  if (a) event.preventDefault()
}, true)

function LocalApp() {
  const [tab, setTab] = useState<'projects' | 'history' | 'palace' | 'help'>('palace')
  const [focus, setFocus] = useState<string>()
  return <div className="local-app">
    <nav className="local-nav" aria-label="本地记忆导航"><strong>Memory Palace</strong>
      <button aria-pressed={tab === 'projects'} onClick={() => setTab('projects')}>项目与灵感</button>
      <button aria-pressed={tab === 'history'} onClick={() => setTab('history')}>会话记忆</button>
      <button aria-pressed={tab === 'palace'} onClick={() => { setFocus(undefined); setTab('palace') }}>宫殿画布</button>
      <button aria-pressed={tab === 'help'} onClick={() => setTab('help')}>使用说明</button>
      <span>本机存储 · Codex 每日分析</span>
    </nav>
    <div className="local-stage">
      {tab === 'projects' ? <ProjectStudio onOpen={id => { setFocus(id); setTab('palace') }} /> : tab === 'history' ? <LocalHistory /> : tab === 'palace' ? <ProjectMap initialItemId={focus} onHelp={() => setTab('help')} /> : <article className="local-help">
        <h1>资料本机保存，由 Codex 整理。</h1>
        <p>会话记忆会自动读取 Codex 本机日志，按项目和会话整理用户消息及最终答复，每天检查新增内容，也可手动更新。可以搜索原文，查看来源行号，暂停同步，或移除某份会话的摘录。</p>
        <p>会话记忆保留原文摘录；项目与灵感由 Codex 任务提炼特点、提出组合建议，每条都带原文依据。系统提示、工具输出、推理过程和附件不导入。AI 答复单独标识，不会自动当成用户偏好或已核实事实。</p>
        <p>收集器项目和 Codex 项目会各占宫殿一格，按来源分类或 Codex 建议分组。原始历史库仍独立保存。每日任务仅读取必要片段进入 Codex 模型上下文，不提供通用 MCP 数据读取工具。MCP 仅能返回本地页面地址。</p>
        <p>网页不自行调用外部模型或打开外链。Codex 每日任务负责分析，需要桌面端可运行任务；模型服务按 Codex 配置处理选取的上下文。后台扫描每天一次，退出服务后停止，下次启动接着导入。移除摘录不会改动 Codex 原日志。</p>
        <p>隐私边界针对本程序：Codex 自己与模型服务的通信、操作系统备份、浏览器扩展和其他本机程序由各自配置控制。</p>
      </article>}
    </div>
  </div>
}
mountStandalone(<LocalApp />, () => <div className="mp-chat-intro"><p>Codex 每日记忆</p><p>在 Codex 对话中要求更新特点与关联；每日任务会读取必要片段交给 Codex 模型分析。网页本身不连接模型服务。</p></div>, { extraCss: shareCss + '\n' + historyCss })
