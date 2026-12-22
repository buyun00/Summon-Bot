[English](ROOM_CANVAS.md) | 简体中文

# Summon Bot 动态画布与阅读体验修改方案（最终执行版）

> **定稿 · 2026-12-22**　以第一性原理收口：**零新 SQLite 表、零新契约/投影层、零新 HTTP 路由、零新 Bot 工具、零新事件总线**，最大化复用现有群默认工作区、工作区文件接口与消息投递链。

---

## 1. 要解决的 3 件事

1. **日常消息难读**：长分析套在窄气泡里、层次弱、过程与结论混在一起。
2. **群页面被锁死成“聊天流”**：无法按需变成“一句话委托 / 双图对比审稿台 / 数据看板 / 专业小工具”。
3. **换界面不能打乱底层与控制权**：切页、改页面或画布崩溃时，外壳控制权（输入、切回群聊、停止、待决定）与底层 AI 团队（任务、记忆、工作区、文件）保持完整连续。

### 唯一形态：纯粹的「群聊 ↔ 画布」二元切换

- **默认态为「群聊」**：升级后的高可读排版 + 现有待决定坞（[execution-prompts.js](../web/frontend/app/execution-prompts.js)）+ 现有进展与停止条（[work-band.js](../web/frontend/app/work-band.js)）+ 现有右侧详情栏（[room-details.js](../web/frontend/app/room-details.js)）。
- **定制态为「画布」**：当群默认工作区存在 `canvas/` 产物时，顶部栏自动出现 `画布 ↔ 群聊` 切换开关（多画布时下拉切换）。不再四端硬编码第三套通用「内置工作台」；需要通用工作台时直接套用一份开箱即用的内置画布模板即可。在普通协作群中，当任务明显更适合可视交互面板（多图/视频对比审稿、资产筛选、交互原型、看板、参数调试等）时，Bot 随结论顺口提醒并询问用户是否要搭建专属面板，征得同意或用户主动提出后再生成，绝不擅自改界面。
- **双端分工**：PC（Web / Tauri / Lite）运行沙箱化的**单文件自由网页**；手机（iOS / Android）按 **6 类固定原生区块**渲染，不造脚本/表达式渲染引擎，也不下载 PC 网页。
- **内置主群与停用封存群**：内置 Summon 主群保持纯粹日常群聊入口不挂载画布；已停用封存的群自动卸载画布并仅展示只读群聊历史。

---

## 2. 群聊阅读体验升级（与外壳同步改造）

1. **双形态排版（零字数/语言正则判断）**：
   - 日常闲聊、短答、状态确认保留轻量气泡；
   - Bot 在 `send` 中可传可选字段 `presentation: "article"`（或正文包含 Markdown 标题/对比表时），客户端取消大面积气泡底色，切为宽列无框文章流排版，拉开段落呼吸感、克制连续加粗、将引用条轻量化置于正文上方。
2. **轻量订正跳转**：
   - `send` 增加可选字段 `supersedes`（指向被订正的旧消息 ID/`#seq`）与 `correction_note`（一句独立可读的订正摘要）；
   - 客户端在旧消息顶部展示「已有更正」标记、摘要和一键跳转按钮，不动态抽换用户正在读的旧文，不做 UTF-16 偏移量与停留计时自动合入。
3. **Bot 写作约定写入 [system-prompt.mjs](../bot/src/agent/system-prompt.mjs)**：
   - 首段直给结论与用户实际变化，多方案直接给对比表，数字注明估算/实测/目标；影响判断的证据与限制条件留在 `text`，冗长日志、命令清单与底层核查放折叠 `details`。

---

## 3. 画布存储规范（直接复用群默认工作区，零新表）

每个群本来就有专属默认工作区 `ws-room-<roomId>`（`$SUMMON_ROOM_WORKSPACE`，见 [project-workspaces.mjs](../capabilities/platform/project-workspaces.mjs#L7)），且已有全链路鉴权读写接口（[file-routes.mjs](../capabilities/gateway/file-routes.mjs#L48-L78)：`GET /api/workspaces/:id?directory=...`、`GET /api/workspaces/:id/file?path=...`、`POST /api/files`，天然打通本机、Tauri、Lite 与 Relay 远端节点，并自带路径穿越防护和明文密钥拦截）。

画布直接约定为该工作区下的固定目录，**严禁写入 `attached_workspaces` 污染用户代码仓**：

```text
$SUMMON_ROOM_WORKSPACE/canvas/
  ├── index.html             # PC 当前生效画布（单文件自包含 HTML；多画布时可用 <name>.html）
  ├── mobile.json            # 手机当前生效原生区块声明（可选）
  ├── data/                  # 画布持久化数据（如 annotations.json、params.json；画布仅可写此目录）
  └── .history/              # 覆盖前自动留档的历史快照（如 index.20261222-1540.html，供一键回滚）
```

- **本端首页偏好与视图状态**：存在本机 `localStorage`（Web/Tauri，按 `node + roomId` 隔离）或 `UserDefaults` / `DataStore`（iOS/Android），默认有画布且用户设为首页时直接进画布；**绝不修改 `room_presentation`**（并同步解除 [ChatView.swift](../ios/Summon/Views/ChatView.swift#L93-L94) 与 [ChatScreen.kt](../android/app/src/main/java/org/lin0/relay/ChatScreen.kt#L105-L106) 中 `isCompanion` 隐藏任务区的旧耦合）。
- **AI 与工作引擎零学习成本**：Summon 与 `codex` / `agy` / `pi` 直接用现有的 `read` / `save_file` 或常规文件编辑读写 `canvas/` 与 `canvas/data/*.json`，无需新增任何数据库表或平台工具。

---

## 4. PC 沙箱网页宿主与 `window.SummonCanvas`（5 个直通方法）

### 4.1 单文件装载与强隔离

- **交付物统一为单文件自包含 HTML**：轻量页面由 AI 直接产出；React / Canvas / WebGL / Spine 等重型工具由工作引擎用 `esbuild` / `vite-plugin-singlefile` 打成单个 `index.html`，大体积图片、视频、Spine 图集与数据文件不塞进 HTML，运行时按需读取。
- **沙箱与 CSP**：宿主经已鉴权的 `GET /api/workspaces/ws-room-<roomId>/file?path=canvas/index.html` 拉取文本，注入平台内置 SDK 后写入 `<iframe sandbox="allow-scripts" referrerpolicy="no-referrer" srcdoc="...">`：
  - 不开放 `allow-same-origin`，不暴露 `window.parent`、Cookie、网关 Token 与 Tauri IPC；
  - CSP 限定：`default-src 'none'; script-src 'unsafe-inline' 'wasm-unsafe-eval' blob:; style-src 'unsafe-inline' blob:; img-src data: blob:; media-src blob:; font-src data: blob:; connect-src 'none'; form-action 'none'`。
- **零刷新闪烁与同群保活**：同一群内在 `画布` 与 `群聊` 间切换时，对已挂载 iframe 做 **`display: none` 隐藏保活**（保留 WebGL/视频/缩放态）；切群、切节点、崩溃或用户点击重载时才销毁。

### 4.2 平台注入 SDK：`window.SummonCanvas`

宿主装配 `srcdoc` 时自动注入冻结对象 `window.SummonCanvas`，通过本次挂载唯一的 `MessageChannel` 与外壳通信（作用域严格锁死在当前群）：

| 方法 | 作用与底层复用 |
| --- | --- |
| `getRoomState()` | 返回前端内存里已有的当前群实时状态：`{ room, members, tasks, workState, openPrompts, recentMessages, files, workspaces, theme }` |
| `listFiles(ws, dir?)` / `readFile(ws, path)` | 只读列出或拉取本群 `room` / `attached` 工作区文件与群附件；`readFile` 通过 Transferable `ArrayBuffer`/`Blob` 递入 iframe（供 `URL.createObjectURL` 渲染图片、视频、Spine 图集等），彻底规避 `Origin: null` 鉴权与 Relay 401 问题 |
| `readData(name)` / `writeData(name, json)` | 读写 `$SUMMON_ROOM_WORKSPACE/canvas/data/<name>`（严格限制文件名白名单，复用 `POST /api/files` 走明文密钥检测；绝不可写 `index.html` 或 `attached_workspaces`） |
| `sendToBot({ text, targetBot?, quiet? })` | 经现有 `POST /api/rooms/:id/messages` 发起定向委托（默认 `directed: true`，指向当前任务负责人或群主 Summon；涉及门禁批准/停止等高影响操作交由外壳原生弹窗确认） |
| `onRoomChange(listener)` | 当现有 `/api/stream` 推送本群 `message` / `room` / `execution` 事件或深浅主题变化时回调，并检查 `canvas/index.html` 是否更新提示或无感刷新 |

---

## 5. 外壳兜底、定向投递与崩溃自救

### 5.1 永不让渡的外壳控制权

- **先挂外壳再挂内容（左画布 + 右侧可拖宽/可收起对话栏）**：[chat.js](../web/frontend/app/chat.js) 将顶栏、画布舞台与右侧完整群聊栏（消息流 + 待决定坞 + 进展停止条 + 输入框）解耦。切入「画布」时默认采用“左画布 + 右群聊”分屏（窄窗口自动柔和收起左群列表，与右侧群详情面板互斥），支持拖动中线调宽；一键收起右栏即切为 100% 沉浸画布并在右下角保留轻量「展开对话 / 改页面」悬浮胶囊（带未读与待决定角标），消除画布态发消息不可见的割裂。
- **输入框「改页面」模式**：点击外壳「改页面」按钮后，输入栏切换为「调整当前画布」状态（带退出按钮），提交时通过现有发消息接口附带 `directed: true, quiet: true, mentions: [summonBotId]` 与当前画布路径/选中上下文，直接交由本群 Summon 主对话处理（简单改由主对话直写 `index.html`，重活派给工作引擎）。
- **定向投递（10 行改造现有消息链）**：
  - 给 `send` / `POST /api/rooms/:id/messages` 增加可选字段 `directed: boolean` 与 `quiet: boolean`；
  - 在 [wakeup-rules.mjs](../capabilities/platform/wakeup-rules.mjs#L175-L178) 的 `room_base` 分支中：当 `event.directed === true && event.mentions?.length` 时，**仅唤醒 `mentions` 中的目标 Bot**（不再唤醒其他 `mode: 'all'` 成员，彻底避免画布按钮或改页面惊动全群）；
  - `quiet: true` 的消息在群聊时间线默认收起进轻量“页面操作记录”，不冲散正文对话。
  - 在 [tool-messages.mjs](../capabilities/platform/tool-messages.mjs#L16) 的 `#findRecentDuplicateReply` 中，携带 `presentation` / `supersedes` / `directed` 时跳过等值防抖。

### 5.2 故障恢复与防崩溃死循环

1. **加载失败 / 空文件 / 超时（8 秒含加载未收到 SDK `ready`）/ 运行期未捕获异常**：外壳立即销毁 iframe、释放通道，原位切回「群聊」并在顶栏弹出恢复条（提供「重试」「回滚上一版」「改页面」），运行中的任务不受影响。
2. **进群即崩兜底**：挂载画布前在 `localStorage` 写 `{ roomId, file, state: 'mounting' }`，握手成功改为 `'ready'`，正常离页清除；若下次打开仍读到 `'mounting'`，自动跳过画布直接进「群聊」。群列表右键/长按菜单常驻「仅用群聊打开」。
3. **一键回滚**：写入覆盖 `canvas/index.html` 前留档至 `canvas/.history/`，外壳「恢复上一版」直接把最近快照写回 `index.html` 并重载，不动任何业务数据。

---

## 6. 手机端 `mobile.json`（6 类固定原生区块，桌面定稿后同步）

iOS（SwiftUI）与 Android（Compose）不执行网页包，也不写通用表达式/状态机引擎。群工作区存在 `canvas/mobile.json` 时，经现有 `/api/workspaces/ws-room-<roomId>/file?path=canvas/mobile.json` 读取并渲染以下 6 类固定原生区块（支持顶层 `tabs` 一层分组）：

```json
{
  "title": "奖励弹窗审稿",
  "blocks": [
    { "type": "markdown", "title": "结论", "text": "仅调整示例文案，发奖规则不变。" },
    { "type": "compare", "left": { "ws": "room", "path": "artifacts/v3.png", "label": "V3 原稿" },
                         "right": { "ws": "room", "path": "artifacts/v5.png", "label": "V5 预览" } },
    { "type": "annotations", "data": "annotations.json" },
    { "type": "actions", "items": [{ "label": "按批注返修", "prompt": "请按 canvas/data/annotations.json 中的批注另出一稿。", "targetBot": "auto" }] }
  ]
}
```

| 区块 `type` | 原生渲染能力 |
| --- | --- |
| `markdown` | 标题、正文、要点与可点击引用链接（直接传 `text` 或指定工作区 `.md` 路径） |
| `table` | 结构化对比表（窄屏自动横向滚动或卡片化） |
| `media` | 单图/画廊/附件预览（直接读取工作区路径或群文件 ID） |
| `compare` | 双图/双版本原生滑动或切换对比 |
| `annotations` | 读取并追加 `canvas/data/<file>.json` 中的文字批注（复写走现有 `POST /api/files`） |
| `actions` | 具名按钮 + 可选轻量文本框，点击走 `directed: true` 发送给负责 Bot，或直连现有任务停止/决策卡 |

无 `mobile.json`、JSON 解析失败或遇到未支持区块时，安全忽略或直接展示「群聊」，保留所有群文件、待决定与任务进展。

---

## 7. 代码改动清单与两阶段交付

### 改动点总览

| 模块 | 改动位置 | 内容 |
| --- | --- | --- |
| 消息与定向投递（后端，约 100 行） | [contract-rooms.mjs](../capabilities/platform/contract-rooms.mjs)、[message-data.mjs](../capabilities/chatroom/message-data.mjs)、[message-send.mjs](../capabilities/chatroom/message-send.mjs)、[tool-messages.mjs](../capabilities/platform/tool-messages.mjs)、[wakeup-rules.mjs](../capabilities/platform/wakeup-rules.mjs) | `send` 增加 `presentation`、`supersedes`、`correction_note`、`directed`、`quiet`；`room_base` 5 行定向过滤 |
| Bot 引导（提示词） | [system-prompt.mjs](../bot/src/agent/system-prompt.mjs) | 补充高可读写作约定，以及 `$SUMMON_ROOM_WORKSPACE/canvas/` 目录与 `window.SummonCanvas` 5 个方法说明 |
| PC 外壳、阅读与沙箱（Web / Tauri / Lite） | [chat.js](../web/frontend/app/chat.js)、[messages.js](../web/frontend/app/messages.js)、[composer.js](../web/frontend/app/composer.js)、[frontend-assets.mjs](../web/backend/frontend-assets.mjs)。画布模块包括[sandbox-host.js](../web/frontend/app/room-canvas/sandbox-host.js)、[catalog.js](../web/frontend/app/room-canvas/catalog.js)、[canvas-state.js](../web/frontend/app/room-canvas/canvas-state.js)、[canvas-files.js](../web/frontend/app/room-canvas/canvas-files.js)、[canvas-mount.js](../web/frontend/app/room-canvas/canvas-mount.js)、[canvas-rpc.js](../web/frontend/app/room-canvas/canvas-rpc.js)、[sdk.js](../web/frontend/app/room-canvas/sdk.js)、[workbench-template.js](../web/frontend/app/room-canvas/workbench-template.js)及对应样式 | 文章流排版与订正跳转；外壳与 `画布 ↔ 群聊` 切换（同群保活）；「改页面」输入态；`srcdoc` 沙箱与 `window.SummonCanvas`；崩溃哨兵与 `.history/` 一键回滚；内置 1 份开箱可套用的工作台模板 |
| 手机原生（iOS / Android） | [ChatView.swift](../ios/Summon/Views/ChatView.swift)、[ChatMessageContent.swift](../ios/Summon/Views/ChatMessageContent.swift)、[ChatScreen.kt](../android/app/src/main/java/org/lin0/relay/ChatScreen.kt)、[ChatMessage.kt](../android/app/src/main/java/org/lin0/relay/ChatMessage.kt) | 同步文章流排版与订正标记；解除 `isCompanion` 屏蔽任务区；支持加载 `canvas/mobile.json` 渲染 6 类原生区块 |

### 交付顺序（遵循 [AGENTS.md](../AGENTS.md)）

1. **阶段 1（后端 + Web / Tauri 桌面端闭环，用 `release:web` 实时验证）**：
   - 上线文章流阅读排版、订正跳转与 Bot 写作约定；
   - 上线 `directed / quiet` 定向消息、外壳 `画布 ↔ 群聊` 切换、「改页面」模式、`sandbox-host.js` + `window.SummonCanvas`、崩溃兜底与 `.history/` 回滚，附带 1 份内置通用工作台模板；
   - 在真实群聊实测：日常阅读、AI 一句话生成对比审稿台、批注保存、点击返修只唤醒负责 Bot、切回群聊保活状态、Relay/Lite 远程看图、故意写坏 HTML 自动退回群聊。
2. **阶段 2（桌面定稿后同步 iOS / Android 原生）**：
   - 同步群聊文章流排版、解除 `isCompanion` 屏蔽与 `canvas/mobile.json` 6 类原生区块渲染，统一升版走 GitHub Actions 发布。
