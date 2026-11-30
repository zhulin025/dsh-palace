import { useState } from 'react'
import shareCss from './share/share.css?raw'
import historyCss from './history.css?raw'
import { mountStandalone, PalaceStage } from './standalone.tsx'
import { ProjectStudio } from './ProjectStudio.tsx'
import { LocalHistory } from './LocalHistory.tsx'

// 包括用户正文中的链接都不导航；历史用纯文本显示，不解释 Markdown 或 HTML。
document.addEventListener('click', event => {
  const a = (event.target as Element | null)?.closest?.('a[href]')
  if (a) event.preventDefault()
}, true)

function LocalApp() {
  const [tab, setTab] = useState<'projects' | 'history' | 'palace' | 'help'>('projects')
  const [focus, setFocus] = useState<string>()
  return <div className="local-app">
    <nav className="local-nav" aria-label="本地记忆导航"><strong>Memory Palace</strong>
      <button aria-pressed={tab === 'projects'} onClick={() => setTab('projects')}>项目与灵感</button>
      <button aria-pressed={tab === 'history'} onClick={() => setTab('history')}>会话记忆</button>
      <button aria-pressed={tab === 'palace'} onClick={() => { setFocus(undefined); setTab('palace') }}>宫殿画布</button>
      <button aria-pressed={tab === 'help'} onClick={() => setTab('help')}>使用说明</button>
      <span>无云端同步 · 无远程模型</span>
    </nav>
    <div className="local-stage">
      {tab === 'projects' ? <ProjectStudio onOpen={id => { setFocus(id); setTab('palace') }} /> : tab === 'history' ? <LocalHistory /> : tab === 'palace' ? <PalaceStage initialItemId={focus} onHelp={() => setTab('help')} /> : <article className="local-help">
        <h1>你的对话，留在你的电脑里。</h1>
        <p>会话记忆会自动读取 Codex 本机日志，按项目和会话整理用户消息及最终答复，每 30 秒检查新增内容。可以搜索原文，查看来源行号，暂停同步，或移除某份会话的摘录。</p>
        <p>会话记忆保留原文摘录；项目与灵感可调用已安装的本地模型提炼特点、提出组合建议，每条都带原文依据。系统提示、工具输出、推理过程和附件不导入。AI 答复单独标识，不会自动当成用户偏好或已核实事实。</p>
        <p>收集器项目和 Codex 项目会各占宫殿一格，按来源分类或本地模型建议分组。原始历史库仍独立保存。历史库不会注入 Codex 对话，也不提供给 MCP 数据工具。MCP 仅能返回本地页面地址。</p>
        <p>本页的内容不上传、不联网总结、不打开外部链接。服务运行期间持续同步；退出服务后停止，下次启动接着导入。移除摘录不会改动 Codex 原日志。</p>
        <p>隐私边界针对本程序：Codex 自己与模型服务的通信、操作系统备份、浏览器扩展和其他本机程序由各自配置控制。</p>
      </article>}
    </div>
  </div>
}
mountStandalone(<LocalApp />, () => <div className="mp-chat-intro"><p>本地隐私模式</p><p>记忆内容不发送给 Codex 或远程模型。请在「会话记忆」里搜索和查看；画布中的卡片可在本机编辑。</p></div>, { extraCss: shareCss + '\n' + historyCss })
