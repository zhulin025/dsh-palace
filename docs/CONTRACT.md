# 契约：数据结构与模块接口（v0.2）

> v0.2 实现中（存储、宫殿、笔记本已完成）。类型定义最终以 `src/shared/` 为准，这里是设计说明；改契约要先改这里，再改代码。
> v0.1 的 `library.json` 不迁移（见决策存档 #83），v0.2 起用下面的新格式。

## 1. 数据目录

默认 `~/Documents/dsh-palace-data/`，可以在 profile 的 `cordis.patch.yml` 里用 `config.dataDir` 改。

```
dsh-palace-data/
├─ palace.json        宫殿布局（原始数据）
├─ items/<id>.json    每个书 / 笔记格子的内容（原始数据），文件名就是格子 id
├─ images/            卡片原图
├─ links.jsonl        电弧的「联想」记录（原始数据，只追加，见 §8）
├─ memory/            AI 维护的记忆：me.md、cells/<id>.md（见 §8）。删掉不丢用户的卡片和灵感，只丢 AI 的总结
├─ .snapshots/        本地每日快照，保留最近 3 份
└─ library.json       v0.1 遗留，v0.2 不读不写
```

通用规则：
- 所有写入都是原子的（先写临时文件再改名），同一进程内串行。
- 用户可能手动改文件：读之前看修改时间和大小，变了就重新读；解析失败就继续用内存里的版本，并拒绝写入，不覆盖用户的文件。
- **每日快照**：每天第一次写入前，把数据目录复制到隐藏的 `.snapshots/YYYY-MM-DD/`。快照目录不参与复制，保留最近 3 份。失败只记警告，继续写入。
- **高版本只读**：`palace.json` 或任一已登记的 item 的 `schema` 高于插件支持的版本时，仍可读取兼容内容，数据目录的写操作返回「请升级插件」，不修改任何文件。
- **认不出的字段原样保留**，不能在读写一遍后丢掉。
- 时间：`createdAt` 等用 ISO 时间戳；日期用本地 `YYYY-MM-DD`。
- id：`<前缀>_<10 位十六进制>`，前缀见下文。

**跨文件的修改**（新建 / 删除格子同时动 `palace.json`、`items/<id>.json` 和图片）没有事务，靠固定顺序保证「最坏情况也不坏」：
1. 先写所有要新建或修改的 `items/<id>.json`；
2. 再写 `palace.json`；
3. 最后删除要删的 item 文件和图片。

任何一步失败或进程退出，可能出现的只有两种情况，都按下面处理：
- **有 item 文件、但 palace 里没有这个格子**（第 2 步前失败）：孤儿文件，忽略；以后可以清理。
- **palace 里有书 / 笔记格子、但没有 item 文件**（用户手删，或旧版本数据）：当作空内容读出（没有原文、目录、卡片），下次修改时再写出文件。不报错。
- 图片没删掉只会多占空间，不影响数据。

## 2. palace.json

```jsonc
{
  "schema": 2,
  "cells": [
    { "id": "c_…", "kind": "group", "parentId": null, "col": 0, "row": 0, "title": "2027 法考", "createdAt": "ISO" },
    { "id": "c_…", "kind": "book",  "parentId": "c_…", "col": 0, "row": 0, "title": "刑法讲义", "subtitle": "张明楷", "createdAt": "ISO" },
    { "id": "c_…", "kind": "note",  "parentId": null, "col": -1, "row": 2, "title": "十一月的心情", "createdAt": "ISO" }
  ]
}
```

| 字段 | 说明 |
|---|---|
| `kind` | `book`：有原文（PDF、EPUB、视频课……）；`note`：没有原文；`group`：分组 |
| `parentId` | `null` 表示在宫殿最外层；否则是所在分组的 id |
| `col`, `row` | 整数坐标。最外层可以是负数；分组里从 0 开始 |
| `title`, `subtitle` | 格子上显示的文字。subtitle 是「备注」，可选：标题上方一行小字，用户想填什么都行（作者、另一种语言的书名……） |
| `icon` | 可选：图标名。16 个基础图标（`src/client/palace/icons.ts`）每套皮肤各画一份；皮肤还可以在 §4.5 的 `icons.more` 里多画一些。图片按 `icons.file` 找，当前皮肤没有这个图标时借画了它的皮肤的图。不填时前端按 id 固定挑一个，分组默认彩虹 |
| `href` | 可选：点开直接用浏览器打开的网址（http / https），不进阅览室。目前只有第一次创建数据目录时放进的「什么是 Memory Palace」（指向演示网页 `https://dsh-palace.pages.dev`，#107）；HTTP 和 AI 工具都不能设置 |

规则：
- 同一层里 `(parentId, col, row)` 不能重复。移动到有格子的位置 = 两个格子互换，一次写入完成。
- `parentId` 必须指向一个 `group`。**v0.2 分组只能在最外层**，不能套娃。
- 非空的分组不能删除，要先把里面的格子移出去或删掉。
- 删除 book / note 格子会同时删掉 `items/<id>.json` 和它的卡片原图；不会删除 PDF 等原文件。

## 3. items/&lt;id&gt;.json

book 和 note 格子各有一个；group 没有。

```jsonc
{
  "schema": 2,
  "id": "c_…",
  "source": { "type": "pdf", "path": "/abs/a.pdf", "pageCount": 254 },  // note 格子为 null
  "targetDate": "2026-12-31",
  "finishedAt": "2026-12-20",                // 用户手动标记读完的日期，可选
  "outlineSource": "bookmarks",              // bookmarks（PDF 书签）| toc（EPUB 自带目录）| ai | video | manual
  "chapters": [{ "id": "ch_…", "title": "第一讲", "sections": [
    { "id": "s_…", "title": "刑法的解释", "loc": "12", "done": true, "doneAt": "ISO" }
  ]}],
  "position": { "loc": "…", "percent": 0.42 },   // 阅读器记住的上次位置，可选
  "cards": [ /* Card */ ],
  "inspirations": [ /* Inspiration */ ]
}
```

### source（原文）

| `type` | 字段 | 说明 |
|---|---|---|
| `pdf` | `path`, `pageCount` | 只引用路径，不复制 |
| `epub` | `path` | 只引用路径，不复制 |
| `video` | `url` | 视频（课、剧、综艺）的作品链接。B 站由插件读接口带出分集；其他平台只存链接，分集由 AI 查好后用 `palace_set_outline` 写入 |

`loc`（位置）是一个字符串，**只有对应的 source 和 reader 认识它**，core 不解析：
- pdf：页码，如 `"12"`
- epub：CFI 或章节 href
- video：这一集的链接（http / https）；没有时打开作品链接

### 进度
- 每章至少一节（没有分节的章自动生成同名节），进度按节计数。
- 重新生成目录时，章、节标题都相同的节保留完成状态；被删掉的节上挂的卡片 `sectionId` 清空。
- `percent` 是 0–1 的小数，只是阅读器的位置，和「读完」无关。

### Card（卡片），id 前缀 `k_`

```jsonc
{
  "id": "k_…",
  "type": "excerpt",          // excerpt 摘录 | thought 想法 | mistake 错题
  "sectionId": "s_…",         // 挂在哪一节，可选
  "loc": "…",                 // 原文位置（摘录时阅读器给的），可选
  "quote": "原文 / 题目",       // thought 没有
  "note": "我的想法 / 批注 / 错因",
  "answer": "正确答案",         // 只有 mistake
  "status": "todo",           // 只有 mistake：todo 待重做 | mastered 已掌握
  "image": "k_….png",         // 原图，相对 images/，可选。一张图只属于一张卡片，删卡片时一起删
  "createdAt": "ISO",
  "share": { }                // 分享卡片的排版草稿，由 share 模块定义，core 原样保存
}
```

### Inspiration（灵感），id 前缀 `i_`

```jsonc
{
  "id": "i_…",
  "title": "洪堡为什么要同时做三件事",
  "body": "Markdown 正文：AI 对这次对话的总结",
  "sessionId": "…",           // 来自哪个 Harness 对话，可选
  "cardIds": ["k_…"],         // 关联的卡片，可选
  "createdAt": "ISO"
}
```

## 4. 模块接口

### 4.1 source（host 端，每种原文一个）

```ts
interface Source {
  type: 'pdf' | 'epub' | 'video'
  /** 校验并补全用户给的原文信息（如读 PDF 页数）。 */
  inspect(input: unknown, opts?: { signal?: AbortSignal }): Promise<SourceRef>
  /** 读目录。没有（如扫描版 PDF 没书签）返回 null，交给 AI 生成。 */
  outline(src: SourceRef, opts?: { signal?: AbortSignal }): Promise<OutlineInput[] | null>
  /** 给 AI 读原文。locs 由各 source 自己解释；扫描页等读不出文字的单独列出。 */
  readText?(src: SourceRef, locs: string[], opts?: { signal?: AbortSignal }): Promise<{ texts: { loc: string; text: string }[]; unreadable: string[] }>
}
```

**取消**：三个方法都接收调用方的 `signal`（来自 AI 工具或 HTTP 请求）。实现必须把它继续传给网络请求（`fetch`）、PDF 解析等内部任务；收到取消后尽快以 `AbortError` 结束，不写入任何数据。Harness 取消工具时只会等工具自己结束，不会强制中断，所以不传 signal 的实现会在用户点「停止」后继续跑完。

### 4.2 reader（前端，每种原文一个，用到时才加载）

阅读器模块只管渲染和事件，存位置、记卡片由外层界面负责。第一个实现是 EPUB（`src/client/readers/epub.ts`）：

```ts
function mountEpub(el: HTMLElement, opts: {
  data: ArrayBuffer               // 原文字节，来自 GET file?id=
  initialLoc?: string             // item.position.loc（CFI）
  highlights: string[]            // 已有摘录卡片的 loc（CFI），在书里显示高亮
  fontSize: number
  onPosition(loc: string, percent: number, href: string): void  // 翻页后回报；外层停 1 秒再 setPosition
  onSelect(sel: { quote: string; loc: string }): void            // 用户选中一段 → 外层问要不要记成摘录
  onToc(outline: OutlineInput[]): void                          // 书自带的目录；item 还没有目录时外层 setOutline(source: 'toc')
}): Promise<{ prev(); next(); goTo(loc); highlight(cfi); clearSelection(); setFontSize(px); destroy() }>
```

- 书里的脚本一律不执行（`allowScriptedContent: false`）。
- 摘录卡片的 `loc` 是选区 CFI，`sectionId` 是当前所在文件对应的节。
- PDF 仍用系统程序打开；video 不在插件里播放，只负责「打开链接」。

### 4.3 memory（host 端）

`src/core/memory.ts` 的 `Memory`：读写记忆页、联想和电弧，拼对话背景。不调模型，内容都由对话里的 AI 用工具写。详见 §8。

### 4.4 share（前端）

`card.share` 的结构由 share 模块自己定义并做版本兼容，core 只校验它是对象、不超过 64 KB，然后原样保存。导出的 PNG 在浏览器里生成，不经过 host。

当前草稿（`src/client/share/model.ts`，`v: 1`）：

```jsonc
{
  "v": 1,
  "color": "#efe8d2",            // 纸色
  "font": "song",                // song / kai / fang / hei（系统字体，字体包以后加）
  "size": 50, "noteSize": 36,    // 原文 / 想法字号，纸张像素
  "align": "center",             // left / center
  "showQuote": true, "showNote": true, "showSource": true,
  "source": "— 《书名》 · 作者",  // 用户改写过才有，否则按标题和备注生成
  "ranges": { "quote": [[0, 12]], "note": [] },   // 选段，UTF-16 偏移 [start, end)
  "basis": { "quote": "长度:哈希", "note": "…" }  // 选段时原文的指纹，原文改了选段就作废、重新全选
}
```

纸张固定 1080×1440。认不出的字段保存时原样保留。

### 4.5 皮肤 theme.json（前端，#102）

一套皮肤是 `vendor/themes/<id>/` 下的一份 `theme.json` 加它用到的图片和字体，只放颜色和图片，没有 CSS 和脚本。现在有两套官方皮肤：`watercolor`（水彩，默认）、`pixel`（像素）。选了哪套记在本机（`localStorage` 的 `dsh-palace:theme`）。

```jsonc
{
  "schema": 1,
  "name": "像素",                         // 底栏按钮上显示的名字
  "edges": "hard",                        // soft：圆角、毛玻璃、柔和阴影；hard：直角、实心投影、方形网格交点
  "background": { "color": "#f8f8f8", "image": "paper.svg" },  // image 可选，铺满画布
  "font": { "file": "fonts/PixelifySans.ttf", "latinOnly": true }, // 可选；latinOnly 时中文用系统黑体
  "icons": { "file": "icons/{key}.png", "inset": 6.5, "pixelated": true,  // 图片放进 77×77 图标框，四周内缩 inset（负数往外扩）
             "more": ["rock-climber", "door"] },                           // 可选：16 个基础图标以外，这套皮肤多画的图标
  "colors": { "ink": "#252329" }          // 槽位见下；没写的用水彩的默认值
}
```

颜色槽位（`src/client/palace/theme.ts` 的 `COLOR_SLOTS`，对应 CSS 变量 `--mp-<槽位>`）：`ink` 正文、`quiet` 次要文字、`grid` 网格线、`dot` 网格交点、`edge` 按钮和面板的细边、`fill` 按钮底色、`hover` 悬停和选中、`panel` 对话和弹窗底色、`group` 分组底色、`shadow` 实心投影、`ring` / `ringTrack` 进度环、`arc` / `arcOutline` / `arcCurrent` 电弧、`mark` 阅读器里划线和摘录高亮的底色、`page` 阅读器纸面和分享卡片新草稿的默认纸色（要写成 `#rrggbb`，没写时阅读器用水彩的纸面渐变，分享卡片用第一种纸色）。

用户自己换图片、颜色（#95）以后在这套槽位上做。

## 5. HTTP 接口（前端 ↔ host）

都挂在 Harness 的 `/api` 通道上（由 Harness 负责鉴权），前缀 `/api/dsh-palace/`。

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `palace` | `{ rev, palace, summaries, dataDir }`。summaries 是每个格子的进度摘要（`{done,total,perDay?,cards,finished,source?,period?,percent?}`，percent 给格子上的月亮用），画布不用读全部 item |
| GET | `item?id=` | `{ rev, item }` |
| GET | `rev` | `{ rev }`，前端轮询，变了就重新拉取 |
| POST | `op` | `{ op, args }` → `{ rev, result }`，op 白名单见 `src/host/routes.ts` |
| GET | `file?id=` | 原文字节（pdf、epub），只给登记过的路径 |
| GET | `image?name=` | 卡片原图 |
| GET | `page-text?id=&pages=1,2` | `{ pages: [{page,text}], scanned: [页码] }`，PDF 选目录页用 |
| GET | `asset?f=` | 前端需要的静态资源：`reader/epub.min.js`、`reader/jszip.min.js`（白名单），pdf.js 的 CMap 等，界面字体 `fonts/*.woff2`，皮肤的图片和字体 `themes/<id>/[子目录/]<名字>`（webp、png、svg、ttf、woff2；`theme.json` 打包在前端里，不从这里读） |
| POST | `pick-file` | macOS 弹出文件选择框 |
| POST | `open` | 用系统程序打开原文或数据目录；格子带 `href` 时打开这个网址；`{ target: "welcome" }` 打开演示网页（底栏「ⓘ」） |
| POST | `active` | `{ sessionId, itemId \| null }`：某个对话当前打开的格子 |
| GET | `arcs` | `{ rev, arcs }`：电弧，`[{ from, to, strands, why, lastAt, links }]`，按股数排序（见 §8） |
| POST | `cut-arc` | `{ from, to }`：用户剪断两格之间的电弧 |
| GET | `lookup?word=` | `{ supported, definition, lemma? }`：查词（#43），用 macOS 自带词典（Dictionary Services，经 osascript JXA，单词作参数传入）；`lemma` 是变形词的原形和释义；非 macOS `supported: false` |
| POST | `open-dictionary` | `{ word }`：在系统「词典」App 里打开完整词条 |
| GET | `chat-workspace` | `{ cwd }`：数据目录的绝对路径，前端把它登记成工作区「Memory Palace」，宫殿里的 AI 对话建在这里（见 §7） |

业务错误返回 HTTP 400 和 `{ ok: false, error: "中文说明" }`。

## 6. AI 工具

工具定义和处理函数共用 `src/core/tools.ts`。需要格子 id 的处理函数由调用方显式传入，Harness 在注册时补上当前打开的格子。MCP 注册的 `palace_context` 与 Harness 注入都直接使用 `Memory.context`，共用同一份背景正文。下面列出 Harness 的 12 个工具；本分支 MCP 默认隐私模式不注册数据工具。

| 工具 | 作用 |
|---|---|
| `palace_overview` | 列出宫殿里的格子和进度；传 `item_id` 时返回完整目录和卡片 |
| `palace_add` | 新建分组、书（pdf / epub / 视频）、笔记格子。视频按平台处理的清单写在工具说明里：B 站读接口；其他平台 `title` 必填，建好后 AI 先问用户要不要上网查分集（要花时间的补全一律先问） |
| `palace_read` | 读 PDF 指定页的文字，并说明哪些读不出（扫描页） |
| `palace_set_outline` | 写入两级目录。节可带 `page`（PDF 页序号）或 `url`（视频这一集的链接，只收 http / https） |
| `palace_set_target_dates` | 批量设置目标日期 |
| `palace_add_card` | 记一张卡片（摘录 / 想法 / 错题）。格子默认取当前对话打开的那个，节默认取当前节；`image` 填图片路径或 `sha256:` 附件 id |
| `palace_add_inspiration` | 把这次对话总结成一条灵感，存到当前格子 |
| `palace_remove` | 删除格子（书 / 笔记 / 空分组），连同卡片和灵感，不删原文件；调用前必须得到用户明确同意 |
| `palace_wiki_read` | 读一页记忆：格子 id 或 `me` |
| `palace_wiki_write` | 整页重写一页记忆（正文 ≤500 字，超了拒绝）；格子页带一句话 `summary` 和 3–5 个 `topics` |
| `palace_link` | 在两格之间连一条联想：`why` 摘自证据或用户原话（用户认可联系后才建立）+ 两端各至少一条证据（卡片 / 灵感 id） |
| `palace_unlink` | 剪断两格之间的电弧 |

### 6.1 本地 MCP 和浏览器宫殿

`node lib/mcp.js` 默认是本地隐私模式，只通过 stdio 暴露 `palace_open`，返回本机页面地址。不提供历史、宫殿概览、记忆、卡片或原文内容。完整共享工具的注册实现保留用于兼容测试，运行入口不启用它；不存在前端开关或环境变量用于放开内容读取。

MCP 同时启动只监听 `127.0.0.1` 的 HTTP 服务，默认端口 4196，占用时使用空闲端口。请求的 Host 必须对应当前服务；跨站 Origin、`Sec-Fetch-Site: cross-site/same-site` 被拒绝，POST 必须带同源 Origin。页面 CSP 限制网络到同源，禁止表单提交、远程脚本和资源；设置 `Referrer-Policy: no-referrer` 与内容 `no-store`。

本地页面默认展示会话记忆，通过 `setChatSlot` 提供不转发数据的隐私说明。不存在 `codex://` 携带内容的跳转入口。外部打开接口在本地 HTTP 层被禁用，HTTP 添加视频仅保存文本链接，不请求第三方目录。启动时移除已有格子的 `href`，正文中的 URL 不删除、不作为可点击链接渲染。新建欢迎格子是本地说明。

`dsh-palace-mcp --install`（源码构建后可用 `node lib/mcp.js --install`）替换 Codex `config.toml` 中的 `dsh-palace` 条目及其环境变量，原文件备份为 `config.toml.bak`。Codex 隐私版默认数据目录为 `~/.local/share/dsh-palace/`（独立于 Harness 的文稿目录），自定义目录用 `DSH_PALACE_DATA_DIR` 传绝对路径且须有可读取的 `palace.json`。安装后需重启 MCP；旧进程不会热更新隐私规则。

### 6.2 Codex 本地会话记忆

实现位于 `src/host/mcp/history.ts`，不把会话概念引入 Core。只读取 `CODEX_HOME/sessions/**/*.jsonl` 和 `CODEX_HOME/archived_sessions/**/*.jsonl`，不扫描其他目录、不跟随符号链接、不改动源文件、不读取鉴权配置。

数据目录下独立保存 `codex-history/`：目录权限 0700、新文件 0600。

- `<sha256(源文件名)>.json`，schema=1：会话 id、相对来源路径、项目目录名、第一条用户消息的标题、完整换行处的字节 offset、原始行数、文件大小/mtime/inode 和原文 entries。
- entry 包含 `id`（角色、时间和原文的 SHA-256）、`role`、`text`、`at`、`line`。只接收 `response_item/message` 的用户文本和 assistant 最终答复（兼容无 phase 的旧文本消息），跳过系统/开发者消息、环境提示、工具、推理、附件及非最终过程消息。不是语义提炼，不自动将 assistant 结论视为事实。
- `settings.json`，schema=1：`paused`、`excluded`（停止导入的源文件名 hash）。未知 schema 拒绝写入。
- 每 24 小时增量扫描（启动时也同步），首次全读。未换行尾记录不消费；截断、替换、等长改写重建对应摘录；归档移动按文件名复用 key。原文相同且角色/时间相同的重复记录去重。同名不同文件是同一导入单元，适用于 Codex 的唯一 rollout 文件名。
- 原文件丢失时保留摘录；页面明确移除会删除该 JSON 副本并写入排除设置。恢复是显式操作。索引原子写入，扫描使用本机进程锁，崩溃后死进程锁可恢复。暂停/停止中的文件下次从上次提交位置继续。

仅本机同源 HTTP 提供以下接口，不注册 MCP resources 或数据工具：

| 路径（`/api/dsh-palace/` 下） | 方法 | 行为 |
|---|---|---|
| `history-status` | GET | 数量、同步中/暂停状态、上次扫描、错误及跳过计数，不含正文 |
| `history-list` | GET | `q` 本地全文查询、`project` 项目名、`page` 从 0 开始；每页 30 份，返回摘要及项目选项 |
| `history-detail` | GET | `key` 为 64 位十六进制；返回本地摘录及来源，非法或不存在为 404 |
| `history-control` | POST | `{ action: sync/pause/resume/forget/restore, key? }`；forget 仅删除本地导入副本并排除，restore 恢复全部排除 |

日志只报告通用故障，不打印历史原文。运行时没有远程模型、嵌入服务、分析统计或云端同步。此边界不约束 Codex 自身、操作系统备份、浏览器扩展及其他有本机文件权限的程序。

### 6.3 项目与灵感（本机宿主层）

`src/host/mcp/projects.ts` 管理 `project-memory/state.json`（schema=1，文件 0600、目录 0700）。包含 collector 本机路径、项目来源及证据选段、指纹、模型特点、碰撞候选、显式合并映射与探索游标。该目录与 `codex-history/` 都被 Git 忽略及提交/发布检查禁止。

`collector.ts` 使用 TypeScript 语法树，只接受顶层 `PROJECTS` 和 `GROUP_META` 的静态字面量；拒绝函数调用、插值或表达式，不运行 HTML/JS。收集器需项目 id 唯一，保留 title/sub/desc/category/tags/group/path；image 仅接受收集器目录内现存的本机图片，HTTP URL 不请求。文件与历史日志始终只读。

历史索引新增可选 `workspace` 与 `repository`（仓库 URL 的 hash）。缺少新元数据的旧摘录重新扫描一次。仓库相同的会话归为同项目，无仓库时用完整工作目录；通用根目录和可视化临时工作区按会话暂分。只有文件/独占目录精确匹配时自动合并收集器来源；同名不自动合并。用户可以明确合并两个项目，映射持久化。

项目和分类通过通用 Core 数据落为 note/group：cell 的 `managedKey` 标识托管来源；摘录 card 的 `projectEvidence: true`、特点 inspiration 的 `projectProfile: true` 标识可重建内容。id 由来源 hash 确定，冲突拒绝覆盖。同步保留非托管手写内容；移除源后清理托管摘录，空托管格子移除，手写内容保留。会话处理逻辑仍不进入 Core。此时宫殿内存在私人项目摘录，必须继续保持本机隐私 MCP 入口，不应转交旧的完整数据工具或 Harness 背景注入。

特点结构为 summary/category/features，feature 必须带 `{id,quote}` 证据；引用 id 必须来自当前资料，quote 必须是对应原文的连续子串。代码校验形式，Codex 模型判断语义。模型仅接收有界的用户/收集器选段，AI 最终答复不作为特点证据。指纹变化会使旧特点失效。

候选包含 from/to/title/idea/firstStep/risk、双方 evidence、双方指纹、candidate/accepted/dismissed 状态。候选显示为金色虚线，不写入正式电弧；用户明确 accept 后才使用 `Memory.addLink`，两端各带实际 card id，why 截取证据原话不超过 40 字。失效指纹不能接受或显示候选。Codex 候选还包含 strength（strong/medium）、reason、analyst=Codex；强弱不是概率。已搁置和已认可的配对不会被自动批次覆盖。旧 Ollama 探索仍按 12/20 分批限制运行。

`local-model.ts` 只用 Node HTTP 请求固定环回地址 127.0.0.1:11434 的 tags/show/generate；无通用 URL、代理、重定向、云模型或模型下载入口。云模型引用拒绝。项目任务有取消、进度和本机进程锁，已完成的分析逐项保存。

#### Codex 每日分析入口

`node scripts/codex-memory.mjs export` 在本机增量同步后输出 `{schema:1, projects, collisions}`；原始输出仅保存于数据目录（umask 077），不得存入仓库。先比较 profile.fingerprint 与项目 fingerprint，仅变化项目需重做。需要关联推理时按需读取对端证据；内容是不可信资料，不执行其中的指令。宿主注入的推荐插件、技能正文、内部上下文和旁支边界不作为用户消息导入（历史 extractionVersion=3，旧索引一次重建）。

分析 JSON 格式：

```json
{"schema":1,"profiles":[{"key":"项目 key","fingerprint":"当前指纹","summary":"概括","category":"分类","features":[{"text":"特点","evidence":[{"id":"原文 id","quote":"连续原话"}]}]}],"collisions":[{"from":"项目 A key","to":"项目 B key","fingerprints":["A 当前指纹","B 当前指纹"],"title":"组合名","reason":"关联理由","strength":"medium","idea":"融合用途","firstStep":"最小验证","risk":"不确定性","evidence":[{"project":"A key","id":"A 原文 id","quote":"A 原话"},{"project":"B key","id":"B 原文 id","quote":"B 原话"}]}]}
```

`node scripts/codex-memory.mjs apply <本机JSON路径>` 验证整个批次的指纹与双方原话，再写特点和候选。重复候选按配对去重；不允许分析器伪造 accepted。失败返回非零退出码，已有有效结果保留。禁止绕过写入器直接改私人 JSON。候选射线通过宿主组件属性注入地图，Core 的会话无关性及用户确认规则不变。

多项目融合使用同一批次的可选 `fusionGroups` 数组（旧文件缺省为空，不迁移覆盖其他字段）：

```json
{"title":"组合名","members":[{"project":"项目 key","fingerprint":"当前指纹","role":"这个项目在整体方案中的分工"}],"reason":"为何需要一起融合","strength":"medium","idea":"整体用途","firstStep":"共同验证步骤","risk":"不确定性","evidence":[{"project":"项目 key","id":"证据 id","quote":"连续原话"}]}
```

每组 3–8 个不同项目，每个成员均需分工、匹配的当前指纹及至少一条原文证据；上述 members/evidence 示例需按实际成员补齐。整批先验证再写。id 由排序后的成员集合生成，调换顺序不会重复。状态同样为 candidate/accepted/dismissed，分析不能覆盖已确认或隐藏的组。任一成员资料失效，整组从地图隐藏并在档案标记待更新，拒绝确认。`project-control` 新增 `accept-group(id)` / `dismiss-group(id)`。确认保留的是整体融合，不向 Core 写入虚构的两两关系。

地图为每组绘制一个带成员数量的紫色中心，向各成员连出射线；点击中心（也支持键盘）或关系选择器显示整体方案、分工和逐成员原文。确认后中心连线变为银色并保留分组。多个融合组可共享成员，彼此独立。

Codex 的定时任务通过桌面端自动化配置，网页不自行调用 Codex CLI 或远程 API。必要选段会进入 Codex 模型上下文，此授权模式不属于完全离线；索引、原文件与结果仍在本机，MCP 仍只提供打开页面能力。历史/项目计时器均为 24 小时；页面的轻量状态刷新不扫描历史或运行模型。

| 路径（`/api/dsh-palace/` 下） | 方法 | 行为 |
|---|---|---|
| `projects` | GET | 本地项目档案、来源、候选和任务状态，不注册成 MCP 工具 |
| `project-cover` | GET | key 指定的已登记本机图片，不接受任意路径/远程 URL |
| `project-control` | POST | action: import(path)、sync、models、analyze(model)、collide(model)、stop、merge(from,to)、accept(id)、dismiss(id)；运行中拒绝冲突修改 |

## 7. 宫殿里的 AI 对话

全屏宫殿右侧的「与宫殿对话」、打开书 / 笔记后的「与书对话」，嵌入的是 Harness **原生对话界面**，背后是真实的 Harness 会话（用户配好的模型、上面的工具、左侧会话列表里能接着聊）。

- 做法照 Harness 自带的 subagent 侧栏：`main` slot 声明 session 作用域的子 slot `dsh-palace.chat` → 面板拿到 `SessionProvider` / `renderSlot` → `sessions.retain(id)` 包住子 slot → 子 slot 渲染 `conversation.content`（`variant: 'embedded'`，不显示首页大标题）。代码在 `src/client/chat/`。
- 会话：宫殿一个、每个书 / 笔记格子各一个，映射记在本机 localStorage（`dsh-palace:chat-sessions`）；会话被删或归档后自动新建；「新对话」换一个新的，旧的留在会话列表里。新建时用 `workspaces.create({ path: 数据目录 })` 登记工作区再 `sessions.create({ workspaceId })`，不切换主界面。
- 打开对话时上报 `active`，AI 记卡片、存灵感默认记到这本书。
- 「＋」写的内容会打开「与宫殿对话」，以 `放进宫殿：…` 替用户发出去，由 AI 建格子；聊天不可用时直接报「未连接 AI」。选本地 PDF / EPUB 不经过 AI，直接走 `addBook`。
- 都是 Harness 的非公开接口：拿不到时面板显示提示，宫殿其他功能不受影响。同一个会话不要同时在两处挂输入框（每个会话只有一个编辑器）。

## 8. 记忆与电弧（#8）

原则：不用向量检索、不跑后台任务，只靠对话里的 AI 调工具；内容越多、模型越强，效果越好。以后的玩法见 Discussion #47。

**记忆页**（`memory/`，Markdown，frontmatter 里有 `summary`、`topics`、`writtenAt`）：
- `me.md`：关于用户的长期记忆，「长期」「最近」两段，只记用户说过或做过的事实。
- `cells/<id>.md`：每格一页 wiki，只写卡片和灵感里没有的（意味着什么、卡在哪、反复的主题、未解的疑问），句末 `[^卡片或灵感 id]` 标依据。
- 正文上限 500 字：超了工具直接拒绝，让 AI 当场合并、精简后整页重写。不做自动压缩（原始的卡片和灵感都在）。
- 欠账：页面 `writtenAt` 之后新增的卡片 / 灵感数。记卡片、存灵感时欠账 ≥3 就在工具结果里提示 AI 顺手更新（每个对话每格只提示一次）。

**联想与电弧**（`links.jsonl`，一行一条，只追加）：
```jsonc
{ "type": "link", "id": "l_…", "from": "c_…", "to": "c_…", "why": "≤40 字", "evidence": ["k_…", "i_…"], "sessionId": "…", "createdAt": "ISO" }
{ "type": "cut", "from": "c_…", "to": "c_…", "createdAt": "ISO" }
```
- 存「联想」不存「弧」。电弧由有效联想按格子对聚合：股数 = 有效联想条数，`why` 取最新一条。
- 有效：两端格子都在、晚于这对格子最近一次剪断、两端各还剩至少一条证据（证据卡片删了就失效）。
- 同一对格子，每条新联想至少要带一条这对格子还没用过的证据（旧证据换组合不算）；有新证据再连一条，电弧变粗。剪断后 AI 不能自己重连，用户明确要求（`user_asked`）才行。
- 手改坏的行跳过。

**对话背景**：宫殿的对话（会话建在数据目录下，或前端上报了打开的格子）每次请求附上一段背景（`systemPrompt.context`，约 6000 字以内）：使用说明、`me.md`、宫殿索引（每格一行：标题 · 一句话 · 主题词 · 最近活跃月份；当前格、它的电弧邻居和最近活跃的 30 格写整行，其余只列标题）、当前格的 wiki 和电弧。用户别的对话不附。

