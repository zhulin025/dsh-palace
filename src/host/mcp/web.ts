import { once } from 'node:events'
import { createReadStream, existsSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { ProjectMemory } from './projects.ts'
import type { LocalHistory } from './history.ts'
import type { PalaceStore } from '../../core/store.ts'
import { createRoutes } from '../routes.ts'

const HOST = '127.0.0.1'
const page = '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Memory Palace</title><div id="app"></div><script src="/palace-web.js" defer></script></html>'

export async function startWeb(store: PalaceStore, port = 4196, history?: LocalHistory, projects?: ProjectMemory) {
  const routes = new Map(createRoutes(store, new Map()).map(route => [route.path, route]))
  const server = createServer(async (req, res) => {
    const host = req.headers.host, port = req.socket.localPort, origin = `http://${host}`
    // 校验主机名；浏览器同源的 Origin 才能调用有副作用的接口。
    if ((host !== `${HOST}:${port}` && host !== `localhost:${port}`) ||
        (req.method !== 'GET' && req.headers.origin !== origin)) { res.writeHead(403).end(); return }
    res.setHeader('cache-control', 'no-store')
    res.setHeader('referrer-policy', 'no-referrer')
    res.setHeader('content-security-policy', "default-src 'self'; connect-src 'self'; img-src 'self' data: blob:; font-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self' blob: 'wasm-unsafe-eval'; worker-src 'self' blob:; frame-src 'self' blob:; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'")
    res.setHeader('x-content-type-options', 'nosniff')
    res.setHeader('x-frame-options', 'DENY')
    res.setHeader('cross-origin-resource-policy', 'same-origin')
    try {
      const url = new URL(req.url ?? '/', origin)
      if (url.origin !== origin) { res.writeHead(403).end(); return }
      const { pathname } = url
      const from = req.headers.origin, site = req.headers['sec-fetch-site']
      if ((from !== undefined && from !== origin) || site === 'cross-site' || site === 'same-site') { res.writeHead(403).end(); return }
      if (req.method === 'GET' && pathname === '/api/dsh-palace/project-cover') {
        const file = projects?.cover(url.searchParams.get('key') ?? '')
        if (!file || !/\.(png|jpe?g|webp|gif)$/i.test(file)) { res.writeHead(404).end(); return }
        const type = file.split('.').pop()!.toLowerCase().replace('jpg', 'jpeg')
        res.setHeader('content-type', `image/${type}`)
        await pipeline(createReadStream(file), res); return
      }
      if (pathname === '/api/dsh-palace/projects' || pathname === '/api/dsh-palace/project-control') {
        const json = (value: unknown, status = 200) => res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' }).end(JSON.stringify(value))
        if (!projects) { json({ ok: false, error: '项目整理未启动' }, 404); return }
        if (req.method === 'GET' && pathname.endsWith('/projects')) { json(projects.view()); return }
        if (req.method === 'POST' && pathname.endsWith('/project-control')) {
          let body = ''; for await (const chunk of req) { body += chunk; if (body.length > 8192) { json({ ok: false, error: '请求过大' }, 413); return } }
          const input = JSON.parse(body)
          if (input.action === 'models') await projects.refreshModels()
          else if (input.action === 'stop') projects.cancel()
          else {
            if (projects.view().busy) { json({ ok: false, error: '正在整理，请等待或停止当前任务' }, 409); return }
            if (input.action === 'import' && typeof input.path === 'string') await projects.importCollector(input.path)
            else if (input.action === 'sync') void projects.sync()
            else if (input.action === 'analyze' && typeof input.model === 'string') void projects.analyze(input.model)
            else if (input.action === 'collide' && typeof input.model === 'string') void projects.collide(input.model)
            else if (input.action === 'merge' && typeof input.from === 'string' && typeof input.to === 'string') await projects.merge(input.from, input.to)
            else if (input.action === 'accept-group' && typeof input.id === 'string') await projects.decideFusion(input.id, true)
            else if (input.action === 'dismiss-group' && typeof input.id === 'string') await projects.decideFusion(input.id, false)
            else if (input.action === 'accept' && typeof input.id === 'string') await projects.decide(input.id, true)
            else if (input.action === 'dismiss' && typeof input.id === 'string') await projects.decide(input.id, false)
            else { json({ ok: false, error: '未知操作' }, 400); return }
          }
          json(projects.view()); return
        }
        json({ ok: false, error: '方法不支持' }, 405); return
      }
      // 本地历史只通过同源页面读取，绝不注册成 MCP 工具。
      if (pathname.startsWith('/api/dsh-palace/history')) {
        if (!history) { res.writeHead(404).end(); return }
        const json = (value: unknown, status = 200) => res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' }).end(JSON.stringify(value))
        if (req.method === 'GET' && pathname.endsWith('/history-status')) { json(history.status()); return }
        if (req.method === 'GET' && pathname.endsWith('/history-list')) {
          const page = Math.max(0, Math.min(100000, Number(url.searchParams.get('page')) || 0))
          json(history.list((url.searchParams.get('q') ?? '').slice(0, 500), url.searchParams.get('project') ?? '', Math.floor(page))); return
        }
        if (req.method === 'GET' && pathname.endsWith('/history-detail')) {
          const detail = history.detail(url.searchParams.get('key') ?? '')
          json(detail ?? { ok: false, error: '会话不存在' }, detail ? 200 : 404); return
        }
        if (req.method === 'POST' && pathname.endsWith('/history-control')) {
          let body = ''; for await (const chunk of req) { body += chunk; if (body.length > 4096) { json({ ok: false, error: '请求过大' }, 413); return } }
          const input = JSON.parse(body)
          if (input.action === 'pause') history.pause(true)
          else if (input.action === 'resume') { history.pause(false); void history.sync() }
          else if (input.action === 'sync') void history.sync()
          else if (input.action === 'forget' && typeof input.key === 'string') { history.forget(input.key); if (projects) await projects.sync() }
          else if (input.action === 'restore') { history.restoreExcluded(); void history.sync() }
          else { json({ ok: false, error: '未知操作' }, 400); return }
          json(history.status()); return
        }
        res.writeHead(405).end(); return
      }
      // 宿主打开文件可能拉起浏览器；隐私版统一禁止外部程序入口。
      if (pathname === '/api/dsh-palace/open' || pathname === '/api/dsh-palace/open-dictionary') {
        res.writeHead(403, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: false, error: '本地隐私模式不打开外部链接或程序' })); return
      }
      if (req.method === 'GET' && pathname === '/favicon.ico') { res.writeHead(204).end(); return }
      if (req.method === 'GET' && pathname === '/') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(page)
        return
      }
      if (req.method === 'GET' && pathname === '/palace-web.js') {
        res.setHeader('content-type', 'text/javascript; charset=utf-8')
        const built = new URL('./palace-web.js', import.meta.url)
        await pipeline(createReadStream(existsSync(built) ? built : new URL('../../../lib/palace-web.js', import.meta.url)), res)
        return
      }
      const route = routes.get(pathname)
      if (route === undefined) { res.writeHead(404).end(); return }
      if ((req.method !== 'GET' && req.method !== 'POST') || !route.methods.includes(req.method)) {
        res.writeHead(405, { allow: route.methods.join(', ') }).end()
        return
      }
      const abort = new AbortController()
      res.once('close', () => abort.abort())
      const body = req.method === 'POST' ? Readable.toWeb(req) as unknown as ReadableStream : undefined
      const init = { method: req.method, headers: req.headers as HeadersInit, body, duplex: 'half', signal: abort.signal }
      const response = await route.fetch(new Request(url, init))
      res.writeHead(response.status, Object.fromEntries(response.headers))
      if (response.body === null) res.end()
      else await pipeline(Readable.from(response.body as unknown as AsyncIterable<Uint8Array>), res)
    } catch (error) {
      if (res.destroyed) return
      console.error('[dsh-palace:localhost] 本地请求失败')
      if (res.headersSent) res.destroy()
      else res.writeHead(500).end('宫殿网页请求失败')
    }
  })

  const listen = (p: number) => { server.listen(p, HOST); return once(server, 'listening') }
  try { await listen(port) } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw error
    await listen(0)
  }
  server.unref()
  const { address, port: boundPort } = server.address() as AddressInfo
  return {
    url: `http://${address}:${boundPort}/`,
    close: () => { server.close(); server.closeAllConnections() },
  }
}
