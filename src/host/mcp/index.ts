import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { seedWelcome } from '../../core/ops.ts'
import { PalaceStore } from '../../core/store.ts'
import { createServer } from './server.ts'
import { installMcp } from './install.ts'
import { ProjectMemory } from './projects.ts'
import { LocalHistory } from './history.ts'
import { startWeb } from './web.ts'

async function run() {
  const customDir = process.env.DSH_PALACE_DATA_DIR
  const dir = customDir ?? join(homedir(), '.local', 'share', 'dsh-palace')
  if (!isAbsolute(dir)) throw new Error('DSH_PALACE_DATA_DIR 必须是数据目录的绝对路径')
  const installing = process.argv.includes('--install'), entry = fileURLToPath(import.meta.url)
  if (installing && entry.split(sep).includes('_npx')) {
    throw new Error('npx 缓存里的路径可能失效。请运行 npm install -g dsh-palace && dsh-palace-mcp --install')
  }
  const firstRun = installing && customDir === undefined && !existsSync(join(dir, 'palace.json'))
  const store = new PalaceStore(dir, { create: firstRun })
  if (installing) {
    if (firstRun) await seedWelcome(store)
    const config = join(process.env.CODEX_HOME || join(homedir(), '.codex'), 'config.toml')
    installMcp(config, entry, customDir)
    console.error('Memory Palace 已写入 Codex 配置，请重启桌面端。')
    return
  }
  // 旧欢迎格子和用户格子中的外链在本机移除；不改动卡片正文。
  if (store.getPalace().cells.some(cell => cell.href !== undefined)) {
    await store.mutate(tx => { for (const cell of tx.palace.cells) {
      if (cell.href === 'https://dsh-palace.pages.dev') { cell.title = '使用说明'; cell.subtitle = 'Memory Palace' }
      delete cell.href
    } })
  }
  const history = new LocalHistory(process.env.CODEX_HOME || join(homedir(), '.codex'), dir)
  history.start()
  const projects = new ProjectMemory(store, history)
  projects.start()
  const web = await startWeb(store, 4196, history, projects)
  const server = createServer(store, web.url)
  server.onclose = () => { history.stop(); projects.stop(); web.close() }
  process.stdin.once('end', () => void server.close())
  await server.connect(new StdioServerTransport()).catch(error => { web.close(); throw error })
}

run().catch((error: Error) => {
  console.error('无法启动 Memory Palace MCP，请在本机检查数据目录、数据版本和配置。')
  process.exitCode = 1
})
