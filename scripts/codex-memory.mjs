/** Codex 每日任务的本地入口，不发送网络请求；输入输出均是带证据的 JSON。 */
import { homedir } from 'node:os'
import { join, isAbsolute } from 'node:path'
import { readFileSync } from 'node:fs'
import { PalaceStore } from '../src/core/store.ts'
import { LocalHistory } from '../src/host/mcp/history.ts'
import { ProjectMemory } from '../src/host/mcp/projects.ts'
const dir = process.env.DSH_PALACE_DATA_DIR || join(homedir(), '.local', 'share', 'dsh-palace')
if (!isAbsolute(dir)) throw new Error('数据目录必须是绝对路径')
const history = new LocalHistory(process.env.CODEX_HOME || join(homedir(), '.codex'), dir)
const projects = new ProjectMemory(new PalaceStore(dir), history)
const command = process.argv[2]
if (command === 'export') {
  await projects.sync()
  if (projects.view().error) throw new Error(projects.view().error)
  console.log(JSON.stringify(projects.analysisInput()))
} else if (command === 'apply') {
  if (!process.argv[3]) throw new Error('请提供本地分析 JSON 路径')
  await projects.applyCodex(JSON.parse(readFileSync(process.argv[3], 'utf8')))
  if (projects.view().error) throw new Error(projects.view().error)
  const v = projects.view()
  console.log(JSON.stringify({ projects: v.projects.length, profiles: v.projects.filter(p => p.profile).length, collisions: v.collisions.length, fusionGroups: v.fusionGroups?.length ?? 0 }))
} else throw new Error('用法：node scripts/codex-memory.mjs export | apply <本地分析.json>')
