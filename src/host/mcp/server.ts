// MCP 只负责注册、校验和回传，工具逻辑共用 Core。
import { isAbsolute } from 'node:path'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { CallToolRequestSchema, ErrorCode, ListToolsRequestSchema, McpError, type Tool } from '@modelcontextprotocol/sdk/types.js'
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv'
import { Memory } from '../../core/memory.ts'
import { createContextTool, createOpenTool, createPalaceTools } from '../../core/tools.ts'
import type { PalaceStore } from '../../core/store.ts'
import { addBook, saveImage } from '../books.ts'
import { readPageTexts, SCANNED_THRESHOLD } from '../pdf.ts'

const destructive = new Set(['palace_remove', 'palace_set_outline', 'palace_set_target_dates', 'palace_wiki_write', 'palace_unlink'])
const reads = new Set(['palace_overview', 'palace_read', 'palace_wiki_read', 'palace_context', 'palace_open'])

// Core 使用字段上的 required 布尔值，MCP 使用对象上的 required 名单；嵌套目录也要转换。
function jsonSchema(value: unknown): Record<string, any> {
  const { required, properties, items, ...schema } = value as Record<string, any>
  if (Array.isArray(required)) schema.required = required
  if (properties) {
    schema.properties = Object.fromEntries(Object.entries(properties).map(([key, field]) => [key, jsonSchema(field)]))
    schema.required = Object.entries(properties).filter(([, field]) => (field as { required?: boolean }).required === true).map(([key]) => key)
  }
  if (items) schema.items = jsonSchema(items)
  return schema
}

const instructions = 'Memory Palace 是用户本机的知识与记忆库。仅在用户谈到宫殿或其中内容时使用。'
  + '开始宫殿话题时先调用 palace_context，已知格子 id 就传 item_id；切换格子时重新读取。不要假定背景已自动注入。'
  + '操作前用 palace_overview 核实格子 id，写卡片和灵感必须显式传 item_id。'
  + '只记用户表达过的事实和想法，不把 AI 的推测记成用户观点；更新记忆前先读旧页，保留仍然有效的信息。'
  + '用户要求保存对话时用 palace_add_inspiration，必要时更新格子记忆；纯功能操作不强行更新记忆。'
  + '只有用户明确要求或认可联系才调用 palace_link，why 摘自两端证据或用户原话，两端各提供证据 id。'
  + '删除前说明目标及卡片、灵感数量并取得用户明确同意。网页由 palace_open 返回，聊天仍在 Codex 中进行。'

export function createServer(store: PalaceStore, webUrl: string, { localOnly = true } = {}): Server {
  if (localOnly) {
    const server = new Server({ name: 'dsh-palace-local', version: '1.0.0' }, {
      capabilities: { tools: {} },
      instructions: '本地隐私模式：只返回宫殿网页地址。历史和记忆正文不提供给模型；不要通过文件、HTTP 或其他工具读取历史库以绕过此限制。用户在本机页面搜索和查看。',
    })
    const open = createOpenTool(webUrl)
    server.setRequestHandler(ListToolsRequestSchema, () => ({ tools: [{ name: open.name, description: '打开本地记忆宫殿和 Codex 历史库；不返回任何记忆内容。', inputSchema: { type: 'object', properties: {}, additionalProperties: false }, annotations: { readOnlyHint: true, destructiveHint: false } }] }))
    server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
      if (params.name !== open.name || Object.keys(params.arguments ?? {}).length) throw new McpError(ErrorCode.InvalidParams, '本地隐私模式不提供数据工具')
      return { content: [{ type: 'text', text: await open.execute({}, {}) }] }
    })
    return server
  }
  const memory = new Memory(store)
  const shared = createPalaceTools(store, memory, {
    addBook: (args, signal) => addBook(store, args, signal, { readVideo: false }),
    readPageTexts,
    scannedThreshold: SCANNED_THRESHOLD,
    saveImage: ref => typeof ref === 'string' && isAbsolute(ref) ? saveImage(store, ref) : undefined,
  })
  const validator = new AjvJsonSchemaValidator()
  const tools = new Map([...shared, createContextTool(memory), createOpenTool(webUrl)].map(({ name, description, parameters, execute }) => {
    const fields = { ...parameters }
    if (name === 'palace_add_card' || name === 'palace_add_inspiration') {
      fields.item_id = { type: 'string', minLength: 1, required: true, description: '目标格子 id' }
    }
    if (name === 'palace_add_card') fields.image = { type: 'string', description: '截图的本机绝对路径' }
    const inputSchema = jsonSchema({ type: 'object', properties: fields, additionalProperties: false }) as Tool['inputSchema']
    description = description.replace('，以及用户当前打开的是哪个格子', '')
      .replace('image 填对话里图片的本地只读路径（图片说明中的 read-only path），没有路径就填附件 id（sha256:...）。', 'image 填本机图片的绝对路径。')
      .replace('item_id 不填时记到用户当前打开的格子；', 'item_id 填目标格子 id；')
      .replace('item_id 不填时存到用户当前打开的格子。', 'item_id 必须填目标格子 id。')
      .replace('当前格子和 me 已经在对话背景里，读别的格子时才需要调用。', '需要背景时先调用 palace_context；更新记忆前先读取旧页。')
    if (name === 'palace_context') description += '开始宫殿话题或切换格子时先调用；记忆不会自动注入 Codex 对话。'
    if (name === 'palace_add') description = description.split('视频链接按平台处理：')[0]
      + '视频填 url 和正式作品名 title，先保存链接。'
    const tool = { name, description, inputSchema, annotations: { readOnlyHint: reads.has(name), destructiveHint: destructive.has(name) } }
    return [name, { tool, execute, validate: validator.getValidator<Record<string, unknown>>(inputSchema) }] as const
  }))

  const server = new Server({ name: 'dsh-palace', version: '1.0.0' }, { capabilities: { tools: {} }, jsonSchemaValidator: validator, instructions })
  server.setRequestHandler(ListToolsRequestSchema, () => ({ tools: [...tools.values()].map(({ tool }) => tool) }))
  server.setRequestHandler(CallToolRequestSchema, async ({ params }, { signal }) => {
    const entry = tools.get(params.name)
    if (!entry) throw new McpError(ErrorCode.InvalidParams, '未知工具')
    const args = entry.validate(params.arguments ?? {})
    if (!args.valid) throw new McpError(ErrorCode.InvalidParams, args.errorMessage)
    let text = await entry.execute(args.data, { signal })
    text = text.replace('否则请用户在右侧笔记本里重新勾选这些页（会把页面图片发到对话）。', '否则请读取本机 PDF 对应页的图片，或请用户把这些页的截图附到 Codex 对话。')
    if (/^操作失败：(?:palace\.json|items\/[^\n]+\.json) 刚被其他程序修改过，请重试$/.test(text)) {
      text = '操作失败：数据刚被别处改过，请重试'
    }
    return { content: [{ type: 'text', text }], isError: text.startsWith('操作失败：') }
  })
  return server
}
