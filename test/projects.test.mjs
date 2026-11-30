import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, appendFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { parseCollector } from '../src/host/mcp/collector.ts'
import { LocalHistory } from '../src/host/mcp/history.ts'
import { ProjectMemory, validateProfile } from '../src/host/mcp/projects.ts'
import { PalaceStore } from '../src/core/store.ts'
import { Memory } from '../src/core/memory.ts'
import { addCard } from '../src/core/ops.ts'

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'palace-projects-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const home = join(dir, 'codex'), data = join(dir, 'data'), file = join(dir, 'collector.html')
  mkdirSync(join(home, 'sessions'), { recursive: true })
  const collector = [{ id: 'a', title: '纸上花园', desc: '用户可以把阅读记录画成花园。', group: '阅读', path: 'garden/index.html', tags: ['可视化'] }, { id: 'b', title: '声音记事', desc: '用声音记录散步时的发现。', group: '声音', path: 'sound/index.html', tags: ['记录'] }]
  writeFileSync(file, `<script>const PROJECTS = ${JSON.stringify(collector)}; const GROUP_META = [{name:'阅读'},{name:'声音'}]; throw new Error('never execute');</script>`)
  const session = (name, workspace, text, repository) => {
    const path = join(home, 'sessions', name + '.jsonl')
    writeFileSync(path, [ { type: 'session_meta', payload: { id: name, cwd: workspace, git: repository ? { repository_url: repository } : {} } }, { type: 'response_item', timestamp: '2026-11-01', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] } } ].map(r => JSON.stringify(r)+'\n').join(''))
    return path
  }
  const history = new LocalHistory(home, data), store = new PalaceStore(data)
  const driver = { list: async () => ['fixture-local'], generate: async (_model, task, input) => {
    if (input.candidates) return { key: input.candidates[0].key }
    if (input.projects) {
      const [a,b] = input.projects
      return { title: '把声音种成花园', idea: '用声音记录驱动阅读花园中的新植物。', firstStep: '先用一条虚构记录做演示。', risk: '需要验证声音与视觉转换。', evidence: [a,b].map(p=>({project:p.key,id:p.evidence[0].id,quote:p.evidence[0].text.slice(0,12)})) }
    }
    return { summary: '保留日常记录并展示', category: '记录体验', features: [{ text: '希望用新的形式记录日常', evidence: [{id:input.evidence[0].id,quote:input.evidence[0].text.slice(0,12)}] }] }
  }
  }
  const projects = new ProjectMemory(store, history, driver)
  return { dir, file, history, store, session, projects, data, driver }
}

test('静态导入不执行脚本，保留分组，每项目一格；重复同步不重建或清除手写卡片', async t => {
  const { file, store, projects } = setup(t)
  const before = readFileSync(file, 'utf8')
  assert.equal(parseCollector(file).projects.length, 2)
  await projects.importCollector(file)
  assert.equal(projects.view().error, '')
  assert.equal(projects.view().projects.length, 2)
  assert.equal(store.getPalace().cells.filter(c=>c.kind==='note').length, 2)
  assert.equal(store.getPalace().cells.filter(c=>c.kind==='group').length, 2)
  const a=projects.view().projects[0]
  await addCard(store,{id:a.cellId,type:'thought',note:'手写内容'})
  const ids=store.getItem(a.cellId).cards.map(k=>k.id)
  await projects.sync()
  assert.deepEqual(store.getItem(a.cellId).cards.map(k=>k.id),ids)
  assert.equal(readFileSync(file,'utf8'),before)
  writeFileSync(file, '<script>const PROJECTS = fetch("https://example.com");</script>')
  assert.throws(()=>parseCollector(file), /可执行表达式/)
})

test('同仓库不同会话合成一格，同名但不同路径不混合', async t => {
  const {session,projects,store}=setup(t)
  session('one','/example/a','希望导出图表。','https://example.com/repo.git')
  session('two','/example/worktree/a','希望本机保存。','https://example.com/repo.git')
  session('three','/other/b','希望整理音乐。')
  session('four','/different/b','希望整理图片。')
  await projects.sync()
  assert.equal(projects.view().projects.length,3)
  assert.equal(projects.view().projects.find(p=>p.title==='a').sources.length,2)
  assert.equal(store.getPalace().cells.filter(c=>c.kind==='note').length,3)
})

test('本地特点必须有真实引用，碰撞在用户认可前不连线；接受后两端证据有效', async t => {
  const {file,projects,store}=setup(t)
  await projects.importCollector(file); await projects.analyze('fixture-local')
  assert.equal(projects.view().error,'')
  assert.ok(projects.view().projects.every(p=>p.profile))
  const a=projects.view().projects[0]
  assert.throws(()=>validateProfile({summary:'说明',category:'分类',features:[{text:'想法',evidence:[{id:a.evidence[0].id,quote:'杜撰原话'}]}]},a,'fixture-local'),/原文不符/)
  await projects.collide('fixture-local')
  assert.equal(projects.view().error,'')
  const candidate=projects.view().collisions[0]
  assert.ok(candidate)
  assert.equal(new Memory(store).arcs().length,0)
  await projects.decide(candidate.id,true)
  assert.equal(projects.view().collisions[0].status,'accepted')
  assert.equal(new Memory(store).arcs().length,1)
  assert.ok(candidate.evidence[0].quote.startsWith(new Memory(store).arcs()[0].why))
})

test('来源更新使旧建议失效；排除会话后从项目格子撤下托管摘录', async t => {
  const {session,projects,history,store,file}=setup(t)
  const path=session('session','/example/session','我想把记录放在本机。')
  await projects.importCollector(file); await projects.analyze('fixture-local'); await projects.collide('fixture-local')
  const p=projects.view().projects.find(p=>p.title==='session')
  assert.ok(p)
  const key=history.projectSources()[0].key
  history.forget(key); await projects.sync()
  assert.ok(!projects.view().projects.some(x=>x.key===p.key))
  assert.equal(store.getItem(p.cellId).cards.length,0)
  assert.equal(readFileSync(path,'utf8').includes('我想把记录放在本机'),true)
})

test('用户明确合并后只留一个格子，重扫仍合并且保留手写内容', async t => {
  const {file,projects,store}=setup(t)
  await projects.importCollector(file)
  const [a,b]=projects.view().projects
  await addCard(store,{id:a.cellId,type:'thought',note:'需要保留的手写备注'})
  await projects.merge(a.key,b.key)
  assert.equal(projects.view().error,'')
  assert.equal(projects.view().projects.length,1)
  assert.equal(store.getPalace().cells.filter(c=>c.kind==='note').length,1)
  assert.ok(store.getItem(b.cellId).cards.some(k=>k.note==='需要保留的手写备注'))
  await projects.sync()
  assert.equal(projects.view().projects.length,1)
  assert.equal(projects.view().projects[0].evidence.length,2)
})

test('Codex 批次验证指纹和原话，候选显示但不自动认可，重放不重复', async t => {
  const {file,projects,store}=setup(t)
  await projects.importCollector(file)
  const [a,b]=projects.view().projects
  const profile=p=>({key:p.key,fingerprint:p.fingerprint,summary:'从原文提炼的项目目标',category:'记录',features:[{text:'记录与展示',evidence:[{id:p.evidence[0].id,quote:p.evidence[0].text.slice(0,10)}]}]})
  const c={from:a.key,to:b.key,fingerprints:[a.fingerprint,b.fingerprint],title:'组合实验',idea:'把两种记录结合',firstStep:'先用一条记录验证',risk:'映射尚需验证',strength:'medium',reason:'两种记录形式互补',evidence:[a,b].map(p=>({project:p.key,id:p.evidence[0].id,quote:p.evidence[0].text.slice(0,10)}))}
  const input={schema:1,profiles:[profile(a),profile(b)],collisions:[c]}
  await projects.applyCodex({...input,collisions:[{...c,evidence:[{...c.evidence[0],quote:'凭空编造'},c.evidence[1]]}]})
  assert.ok(projects.view().error)
  assert.equal(projects.view().projects.filter(p=>p.profile).length,0)
  await projects.applyCodex(input); await projects.applyCodex(input)
  assert.equal(projects.view().error,'')
  assert.equal(projects.view().projects.filter(p=>p.profile?.model==='Codex').length,2)
  assert.equal(projects.view().collisions.length,1)
  assert.equal(new Memory(store).arcs().length,0)
  await projects.decide(projects.view().collisions[0].id,false)
  await projects.applyCodex(input)
  assert.equal(projects.view().collisions[0].status,'dismissed')
  await projects.applyCodex({...input,profiles:[{...profile(a),fingerprint:'outdated'}]})
  assert.ok(projects.view().error)
})

test('多项目融合逐成员核验证据、指纹和分工；顺序无关去重，不伪造两两电弧', async t => {
  const {file,projects,store,session}=setup(t)
  session('third','/example/third','我希望把笔记做成可以浏览的地图。')
  await projects.importCollector(file)
  const members=projects.view().projects
  const group={title:'三种记录融为地图',members:members.map(p=>({project:p.key,fingerprint:p.fingerprint,role:'提供一种记录入口'})),reason:'共同形成回顾流程',idea:'把多种记录放进地图',firstStep:'先选三条记录',risk:'展示方式待验证',strength:'medium',evidence:members.map(p=>({project:p.key,id:p.evidence[0].id,quote:p.evidence[0].text.slice(0,10)}))}
  const apply=g=>projects.applyCodex({schema:1,profiles:[],collisions:[],fusionGroups:[g]})
  await apply({...group,evidence:group.evidence.slice(1)})
  assert.ok(projects.view().error); assert.equal(projects.view().fusionGroups?.length??0,0)
  await apply({...group,members:[group.members[0],group.members[0],group.members[2]]})
  assert.ok(projects.view().error)
  await apply({...group,members:group.members.map((m,i)=>({...m,fingerprint:i?'stale':m.fingerprint}))})
  assert.ok(projects.view().error)
  await apply(group); assert.equal(projects.view().error,'')
  await apply({...group,members:[...group.members].reverse()})
  assert.equal(projects.view().fusionGroups.length,1)
  const id=projects.view().fusionGroups[0].id
  await projects.decideFusion(id,true)
  assert.equal(projects.view().fusionGroups[0].status,'accepted')
  assert.equal(new Memory(store).arcs().length,0)
  await apply(group); assert.equal(projects.view().fusionGroups[0].status,'accepted')
})

test('四项目融合被隐藏后重放仍隐藏，任一成员改变后不能确认', async t => {
  const {file,projects,session}=setup(t)
  session('three','/example/three','我需要离线文字搜索。'); const fourth=session('four','/example/four','我需要本地截图。')
  await projects.importCollector(file)
  const p=projects.view().projects
  const group={title:'四方融合',members:p.map(x=>({project:x.key,fingerprint:x.fingerprint,role:'提供输入'})),reason:'资料互补',idea:'共同检索',firstStep:'一次演示',risk:'效果待验证',strength:'strong',evidence:p.map(x=>({project:x.key,id:x.evidence[0].id,quote:x.evidence[0].text.slice(0,8)}))}
  await projects.applyCodex({schema:1,profiles:[],collisions:[],fusionGroups:[group]})
  const id=projects.view().fusionGroups[0].id
  appendFileSync(fourth,JSON.stringify({type:'response_item',payload:{type:'message',role:'user',content:[{type:'input_text',text:'需求已改为图像标注。'}]}})+'\n'); await projects.sync()
  await projects.decideFusion(id,true); assert.ok(projects.view().error)
  await projects.decideFusion(id,false); assert.equal(projects.view().fusionGroups[0].status,'dismissed')
  group.members=group.members.map(m=>({...m,fingerprint:projects.view().projects.find(p=>p.key===m.project).fingerprint}))
  await projects.applyCodex({schema:1,profiles:[],collisions:[],fusionGroups:[group]})
  assert.equal(projects.view().error,''); assert.equal(projects.view().fusionGroups[0].status,'dismissed')
})
