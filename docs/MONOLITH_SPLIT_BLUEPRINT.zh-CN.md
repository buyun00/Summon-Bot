[English](MONOLITH_SPLIT_BLUEPRINT.md) | 简体中文

# 四个聊天源码文件的零行为变更拆分蓝图

行号取自 `34f2d45`（0.8.5，build 237）。各表按原文件顺序列出当时的职责，链接指向当前实现。表后的耦合分析和拆分顺序保留原设计，文中未链接的行号、状态名和建议文件名均按当时的方案理解。步骤按用户影响风险从低到高排列，箭头从调用方指向依赖。

## [T6-01] Web 聊天、渲染和房间同步

[web/frontend/app.js](../web/frontend/app.js)

### 原始行号与当前模块

下表保留设计基线的行号，链接指向已拆分的代码。现在由 [入口](../web/frontend/app.js) 装配模块，连接[共享回调](../web/frontend/app/commands.js)，再安装监听并启动同步。[分发器](../web/frontend/app/dispatch.js) 按动作名查找处理函数。网页和 Relay 共用[静态资源清单](../web/backend/frontend-assets.mjs)。下方的耦合分析和拆分顺序保留原方案，便于回查。

| 基线行号 | 当前模块 | 职责 |
| --- | --- | --- |
| 1–497 | [appearance](../web/frontend/app/appearance.js) · [settings](../web/frontend/app/settings.js) | DOM、主题、界面缩放、服务端偏好与设置弹层 |
| 498–598 | [dom](../web/frontend/app/dom.js) · [state](../web/frontend/app/state.js) | 转义、图标、标签、全局 `state` 与 `ui`、桌面更新事件 |
| 599–875 | [attachments](../web/frontend/app/attachments.js) · [outbox](../web/frontend/app/outbox.js) | 附件草稿、乐观消息、发送队列、回执与工作状态 |
| 876–1231 | [modals](../web/frontend/app/modals.js) · [client](../web/frontend/app/client.js) · [scroll](../web/frontend/app/scroll.js) · [render](../web/frontend/app/render.js) | 弹窗、API、滚动锚点、焦点和总渲染 |
| 1232–1603 | [sync](../web/frontend/app/sync.js) · [room-data](../web/frontend/app/room-data.js) · [session](../web/frontend/app/session.js) | 握手、SSE、房间快照、历史分页、代次与会话缓存 |
| 1604–2461 | [navigation](../web/frontend/app/navigation.js) · [room-editor](../web/frontend/app/room-editor.js) · [references](../web/frontend/app/references.js) | 切群、新群草稿、成员和文件编辑、引用、拒收后恢复草稿 |
| 2462–3484 | [dispatch](../web/frontend/app/dispatch.js) · [editor-events](../web/frontend/app/editor-events.js) · [forms](../web/frontend/app/forms.js) | `act`、菜单、事件委托、输入法、附件拖放、表单提交 |
| 3485–4320 | [avatars](../web/frontend/app/avatars.js) · [profile](../web/frontend/app/profile.js) · [sidebar](../web/frontend/app/sidebar.js) · [webhooks](../web/frontend/webhooks.js) | 图标覆盖、头像、资料、Webhook、已读标记与侧栏 |
| 4321–5194 | [message-parts](../web/frontend/app/message-parts.js) · [prompt-card](../web/frontend/app/prompt-card.js) · [messages](../web/frontend/app/messages.js) | 富文本、消息引用、交互卡、待答栏、回执、消息行与群草稿预览 |
| 5195–6034 | [chat](../web/frontend/app/chat.js) · [work-state](../web/frontend/app/work-state.js) · [execution-drawer](../web/frontend/app/execution-drawer.js) · [composer](../web/frontend/app/composer.js) | 聊天布局、工作活动、任务选择与抽屉、计时、滑动和输入框 |
| 6035–6372 | [room-details](../web/frontend/app/room-details.js) · [avatars](../web/frontend/app/avatars.js) | 详情、头像编辑和 change 事件 |
| 6373–6548 | [viewport](../web/frontend/app/viewport.js) · [presence](../web/frontend/app/presence.js) | 视口、启动、在线/离线和持久化 |

### 共享状态与不能硬拆的调用

共享状态在 578–593。回复动作写 `ui.draftReplies[roomId]`，任务锚点写 `draftTaskByRoom`（2742–2761）。`submitRoomMessage` 先把两个 ID 放入同一个带 `clientId` 的待发项，再清草稿（3463–3479）。重试先向原群查询该 ID 的回执（813–829）。`clientSessionSnapshot` 持久化消息回复。任务锚点仅在内存中（1509–1516）。这四处共同决定一次发送及切群后的恢复结果。

`render` 协调会话持久化、输入法组合态、焦点与滚动（1166–1208）。`loadCurrent` 用 `navigationSeq`、每群 `roomReadSeq` 及历史代次拦截迟到的响应（1383–1410、1471–1506）。把这些写入或副作用交给单个视图会打断输入、让旧群覆盖新群或重发消息。

### 模块边界与拆分顺序

1. **低**　`chat-rich-text.js` 承接 `esc` 及 `richText → linkifyPlain → safeHref`（498、4321–4366），保留现有转义和 HTML。基础图标及其后续 `Object.assign(icons, …)` 覆盖共用一张表，并按 498、3486 的先后顺序生效。
2. **中**　`settings-view.js`、`sidebar-view.js`、`chat-timeline.js` 接受入口给出的当前数据，生成原 HTML 和 `data-action`。点击仍由 `act` 分派，画布读取 `canvasOverviewContext`（195、1158、2462、4193、5085）。
3. **中高**　`chat-composer.js → 现有发送动作 → room-outbox.js → api`。输入框和待答栏取同一房间快照中的任务、工作状态及引用。队列、查回执、提交和拒收恢复归同一个 outbox。取消单个引用后的焦点沿用现有动作（2443、4704、5940–6025）。
4. **高**　`room-sync.js → api + SummonCache` 承接握手、SSE、请求序号、快照与恢复。入口持有唯一的 `state/ui`、事件监听和渲染回调，按 `restoreCachedState → refresh` 启动（1251、6441–6453、6529–6535）。浏览器的 `defer` 脚本须按依赖先后装载，`clients.js` 位于入口后。新增脚本须在本机 Web 和 Hub 的静态表同时登记 URL、文件与 MIME，缺一处会在相应入口返回 404。

相关入口 · [入口脚本](../web/frontend/index.html#L75) · [Web](../web/backend/server.mjs#L169) · [Relay](../relay/src/server.mjs#L340)

## [T6-02] Cybercab 样式的层叠顺序

[web/frontend/cybercab.css](../web/frontend/cybercab.css)

### 原始行号与当前模块

[样式表加载顺序](../web/frontend/index.html#L31-L56)决定同优先级规则的覆盖关系。`cybercab.css` 保留主题、侧栏和浮动顶栏。后续样式按原有层叠顺序加载，末段依次是[诊断弹窗](../web/frontend/cybercab/diagnostics.css)、[Hub](../web/frontend/cybercab/hub.css)、[工作面板](../web/frontend/cybercab/work-panel.css)、[速度标志](../web/frontend/cybercab/inference-speed.css)、[加速建议](../web/frontend/cybercab/speed-advice.css)、[输入框控件](../web/frontend/cybercab/speed-composer.css)和[群画布](../web/frontend/cybercab/room-canvas.css)，之后才加载独立的 [hub.css](../web/frontend/hub.css)。

| 基线行号 | 当前模块 | 职责 |
| --- | --- | --- |
| 1–227 | [cybercab](../web/frontend/cybercab.css) | 浅色变量、`html.dark` 覆盖、头像和字标 |
| 228–457 | [cybercab](../web/frontend/cybercab.css) | 侧栏、浮动顶栏 |
| 458–741 | [messages](../web/frontend/cybercab/messages.css) | 消息流、引用、回执和卡片 |
| 742–1300 | [composer](../web/frontend/cybercab/composer.css) · [activity](../web/frontend/cybercab/activity.css) · [work-panel](../web/frontend/cybercab/work-panel.css) | 输入框、提及、等待辉光、工作带和抽屉 |
| 1301–1724 | [activity](../web/frontend/cybercab/activity.css) · [profile-webhooks](../web/frontend/cybercab/profile-webhooks.css) · [goals](../web/frontend/cybercab/goals.css) · [editor](../web/frontend/cybercab/editor.css) | 任务步骤及输入控件，1429–1501 穿插头像裁剪和 Webhook |
| 1725–2094 | [panels](../web/frontend/cybercab/panels.css) · [media](../web/frontend/cybercab/media.css) | 详情栏、管理页、模型页、用量页、弹窗与桌面覆盖 |
| 2095–2273 | [folders](../web/frontend/cybercab/folders.css) | 置顶栏、目录、紧凑菜单与消息时间 |
| 2274–2493 | [responsive](../web/frontend/cybercab/responsive.css) | 聊天列宽、收起侧栏、820px 断点及模型与用量页覆盖 |
| 2494–2779 | [prompts](../web/frontend/cybercab/prompts.css) | 交互卡和待执行输入 |
| 2780–3005 | [group-draft](../web/frontend/cybercab/group-draft.css) | 新建群草稿 |
| 3006–3476 | [settings](../web/frontend/cybercab/settings.css) | 设置外壳、更新和模型内嵌页 |
| 3477–4134 | [canvas](../web/frontend/cybercab/canvas.css) · [inspector](../web/frontend/cybercab/inspector.css) | 画布、节点、检查器和局部媒体查询 |
| 4135–4426 | [inspector](../web/frontend/cybercab/inspector.css) · [pending-reply](../web/frontend/cybercab/pending-reply.css) | 消息明细、任务交接、抽屉页脚、待答栏、徽标与定位高亮 |

### 共享状态与不能硬拆的调用

`.reply-quote` 先从 `group-chat.css` 的 197–199 行取得结构，再由 Cybercab 的 511–530 行染色。`.composer-wrap` 在 743–748 定义基础间距，2289 附近用 `--chat-lane` 与 `--chat-edge` 覆盖。移动后一旦改变相同优先级规则的先后，窄屏两侧间距就会变化。

JS 同时给外壳与内层写 `is-awaiting-reply`，并给内层写 `has-context`（`app.js` 6019–6024）。`@property --reply-glow-angle`、关键帧、暗色及焦点伪元素、减少动态效果规则（816–967）和 640px 引用布局（1081–1085）共同决定同一个输入区。引用与焦点同时出现时，后段覆盖必须仍然生效。

### 模块边界与拆分顺序

1. **低**　`cybercab-canvas.css` 取连续的 3477–4134，包括 4120 的检查器断点。在原位置使用主题变量和 `canvas-overview.js` 输出的 `cv-*` 类。4135 起的消息明细归尾段。
2. **中**　提示卡（2494–2779）、群草稿（2780–3005）、设置（3006–3476）各占一个连续位置。按表给主题、侧栏、消息、详情、菜单及尾段各留原位。方向为各视图样式 → 主题变量。菜单覆盖（2139–2149）和窄屏覆盖（2368–2382）继续在各自的位置生效。
3. **高**　输入框与工作栏（742–1724）按原顺序保留交错的规则，列宽与响应式覆盖（2274–2493）留在后方。浏览器按 `typography.css → Cybercab 各段（原行号升序）→ hub.css` 装载。拆出某段的先后由风险决定，`<link>` 的先后由层叠决定。两个服务的样式登记均须与 HTML 的实际路径相符。

相关入口 · [引用布局](../web/frontend/group-chat.css#L198-L200) · [输入区状态](../web/frontend/app/composer.js#L373-L380) · [画布节点](../web/frontend/canvas-overview/nodes.js#L18) · [样式顺序](../web/frontend/index.html#L31-L56) · [样式清单](../web/backend/frontend-assets.mjs#L28-L38)

## [T6-03] Android 聊天页的 Compose 生命周期

[android/app/src/main/java/org/lin0/relay/ChatScreen.kt](../android/app/src/main/java/org/lin0/relay/ChatScreen.kt)

### 原始行号与当前模块

[页面入口](../android/app/src/main/java/org/lin0/relay/ChatScreen.kt#L111)持有房间界面状态和列表状态，调用时间线、草稿和底部输入区。基线中的任务分页在当前版本对应工作状态栏和执行抽屉。Hub 的问答和建议单独由 [ChatHub](../android/app/src/main/java/org/lin0/relay/ChatHub.kt) 绘制。

| 基线行号 | 当前模块 | 职责 |
| --- | --- | --- |
| 1–176 | [ChatScreen](../android/app/src/main/java/org/lin0/relay/ChatScreen.kt) · [ChatActivity](../android/app/src/main/java/org/lin0/relay/ChatActivity.kt) · [ChatWork](../android/app/src/main/java/org/lin0/relay/ChatWork.kt) | 导入、活动类型和格式化 |
| 177–395 | [ChatScreen](../android/app/src/main/java/org/lin0/relay/ChatScreen.kt) · [ChatTimeline](../android/app/src/main/java/org/lin0/relay/ChatTimeline.kt) · [ChatDraft](../android/app/src/main/java/org/lin0/relay/ChatDraft.kt) · [ChatDock](../android/app/src/main/java/org/lin0/relay/ChatDock.kt) | 房间投影、任务选择、草稿、待答、附件选择器和滚动副作用 |
| 396–554 | [ChatTimeline](../android/app/src/main/java/org/lin0/relay/ChatTimeline.kt) · [ChatMessage](../android/app/src/main/java/org/lin0/relay/ChatMessage.kt) · [ChatScreen](../android/app/src/main/java/org/lin0/relay/ChatScreen.kt) | `LazyColumn` 消息行和顶栏 |
| 555–618 | [ChatScreen](../android/app/src/main/java/org/lin0/relay/ChatScreen.kt) · [ChatDock](../android/app/src/main/java/org/lin0/relay/ChatDock.kt) | 底部遮罩、回到底部按钮和实测输入区高度 |
| 619–1180 | [ChatActivity](../android/app/src/main/java/org/lin0/relay/ChatActivity.kt) · [ChatWorkDrawer](../android/app/src/main/java/org/lin0/relay/ChatWorkDrawer.kt) · [ChatWork](../android/app/src/main/java/org/lin0/relay/ChatWork.kt) | 任务计划和执行抽屉 |
| 1181–1421 | [ChatActivity](../android/app/src/main/java/org/lin0/relay/ChatActivity.kt) · [ChatWork](../android/app/src/main/java/org/lin0/relay/ChatWork.kt) | 活动轮播、任务分页和工作带 |
| 1422–1618 | [ChatActivity](../android/app/src/main/java/org/lin0/relay/ChatActivity.kt) · [ChatDock](../android/app/src/main/java/org/lin0/relay/ChatDock.kt) · [ChatMedia](../android/app/src/main/java/org/lin0/relay/ChatMedia.kt) | 中断与待答栏、附件、草稿标记和只读态 |
| 1619–1813 | [ChatComposer](../android/app/src/main/java/org/lin0/relay/ChatComposer.kt) · [ChatDraft](../android/app/src/main/java/org/lin0/relay/ChatDraft.kt) | 行内回复与任务引用、等待辉光、取消与发送 |
| 1814–1868 | [ChatScreen](../android/app/src/main/java/org/lin0/relay/ChatScreen.kt) | 详情、引用与停止确认弹层 |
| 1869–2036 | [ChatDock](../android/app/src/main/java/org/lin0/relay/ChatDock.kt) · [ChatText](../android/app/src/main/java/org/lin0/relay/ChatText.kt) | 草稿标记、段落、链接与代码块 |
| 2037–2431 | [ChatMessage](../android/app/src/main/java/org/lin0/relay/ChatMessage.kt) · [ChatMedia](../android/app/src/main/java/org/lin0/relay/ChatMedia.kt) | 消息行和附件 |
| 2432–2827 | [ChatPrompt](../android/app/src/main/java/org/lin0/relay/ChatPrompt.kt) | 消息提示卡和执行请求卡 |
| 2828–2888 | [ChatComposer](../android/app/src/main/java/org/lin0/relay/ChatComposer.kt) | 等待边框绘制 |

### 共享状态与不能硬拆的调用

`MainActivity.kt` 的 178 行进入 `ChatScreen`。217–224 只保留一个 `selectedTaskId` 和从它派生的 `selectedTask`，任务移除时修正选择。1199–1218 的两个 `LaunchedEffect` 将该 ID 与 `HorizontalPager` 双向同步。`39de4c8` 已修过重复的 `selectedTask` 声明。分页、抽屉和输入框复制一份选择，就可能显示任务 B、操作任务 A。

房间草稿归 `SummonStore` 并按 `roomID` 取用。发送递增 `sentRevision`（1794–1796），`nearBottom`、列表状态及房间/消息副作用（370–395）决定滚动。`stableListID`（455）与 `onSizeChanged`（593）分别锚定行和底部留白。`MessagePromptCard` 在待答栏（1536）和历史行（2265）各有一个实例，局部选择用消息或请求身份记忆（2451–2453、2692–2694）。若由开合的抽屉拥有这些副作用，翻看历史时可能被拉回底部。

### 模块边界与拆分顺序

1. **低**　`ChatMessageContent.kt` 收段落、链接和代码块，`ChatReplyGlow.kt` 收边框绘制，直接沿用原来的输入和主题。只将真正跨文件调用的入口设为 `internal`，内部解析类型仍归正文组件。
2. **中**　`ChatMessageRow.kt → 正文、附件、ChatPromptCards.kt`。待答栏也调用同一套提示卡，保留两个调用点的 Compose 身份。执行卡继续将原 `request_id` 与控制版本交给 Store（2039、2687，`Store.kt` 1105）。
3. **中高**　`ChatWorkPanel.kt` 接收当前选择及选择、停止、引用回调。`ChatComposer.kt` 接收同一个选择、房间草稿、等待状态和选附件/发送回调。两者共享屏幕提供的数据。`reply_to` 和 `task_id` 由 Store 生成（`Store.kt` 1041–1056、1170–1172）。
4. **高**　`ChatScreen → 时间线、工作面板、输入框`。导航签名、进入/退出房间、活动结果 launcher、列表状态、底部高度和发送触发的滚动都归屏幕。时间线接受原 `LazyListState` 和底部间距。父组合的副作用保持原 key 和生命周期。

相关入口 · [页面导航](../android/app/src/main/java/org/lin0/relay/MainActivity.kt#L179) · [草稿与引用](../android/app/src/main/java/org/lin0/relay/StoreOutbox.kt#L13-L36) · [发送消息](../android/app/src/main/java/org/lin0/relay/StoreOutbox.kt#L38) · [执行请求回复](../android/app/src/main/java/org/lin0/relay/StoreOutbox.kt#L117-L126) · [引用编码](../android/app/src/main/java/org/lin0/relay/StoreOutbox.kt#L183-L185)

## [T6-04] iOS 聊天页的视图身份与 Store

[ios/Summon/Views/ChatView.swift](../ios/Summon/Views/ChatView.swift)

### 原始行号与当前模块

[ChatView](../ios/Summon/Views/ChatView.swift) 持有页面状态、输入焦点和文件暂存流程。时间线、活动、工作抽屉和待答栏由同一视图的扩展实现。基线中的任务分页在当前版本对应工作状态栏和执行抽屉。Hub 问答和建议见 [ChatHubRows](../ios/Summon/Views/ChatHubRows.swift)。

| 基线行号 | 当前模块 | 职责 |
| --- | --- | --- |
| 1–218 | [ChatView](../ios/Summon/Views/ChatView.swift) · [ChatConversationData](../ios/Summon/Views/ChatConversationData.swift) · [ChatView+Activity](../ios/Summon/Views/ChatView+Activity.swift) · [ChatView+PromptDock](../ios/Summon/Views/ChatView+PromptDock.swift) · [ChatView+Timeline](../ios/Summon/Views/ChatView+Timeline.swift) | 页面环境和状态，活动、待答与交接投影 |
| 219–360 | [ChatView+Timeline](../ios/Summon/Views/ChatView+Timeline.swift) | 行分组、稳定 ID、滚动与定位 |
| 361–441 | [ChatView](../ios/Summon/Views/ChatView.swift) | 页面外壳、工具栏、导入器、弹层和房间生命周期 |
| 442–791 | [ChatWorkProjection](../ios/Summon/Views/ChatWorkProjection.swift) · [ChatView+WorkDrawer](../ios/Summon/Views/ChatView+WorkDrawer.swift) | 任务排序、步骤与计划抽屉 |
| 792–1088 | [ChatView+Activity](../ios/Summon/Views/ChatView+Activity.swift) · [ChatWorkProjection](../ios/Summon/Views/ChatWorkProjection.swift) · [ChatView+WorkDrawer](../ios/Summon/Views/ChatView+WorkDrawer.swift) | 任务摘要、分页与执行抽屉 |
| 1089–1139 | [ChatView+PromptDock](../ios/Summon/Views/ChatView+PromptDock.swift) | 待答栏 |
| 1140–1539 | [ChatView](../ios/Summon/Views/ChatView.swift) · [ChatComposerLayout](../ios/Summon/Views/ChatComposerLayout.swift) · [ChatMedia](../ios/Summon/Views/ChatMedia.swift) | 输入框、双引用、草稿控件、发送和文件/照片暂存 |
| 1540–1851 | [SummonMotion](../ios/Summon/Components/SummonMotion.swift) · [ChatMessageRow](../ios/Summon/Views/ChatMessageRow.swift) | 按钮样式、可折叠交接、消息行和上下文菜单 |
| 1852–2045 | [ChatMessageContent](../ios/Summon/Views/ChatMessageContent.swift) · [ChatMessageRow](../ios/Summon/Views/ChatMessageRow.swift) | 段落、主线程缓存、发送进度和代码块 |
| 2046–2092 | [ChatMedia](../ios/Summon/Views/ChatMedia.swift) | 附件预览与分享 |
| 2093–2339 | [ChatPromptCard](../ios/Summon/Views/ChatPromptCard.swift) | 消息提示卡 |
| 2340–2446 | [ChatView+PromptDock](../ios/Summon/Views/ChatView+PromptDock.swift) | 执行请求卡 |
| 2447–2495 | [ChatView](../ios/Summon/Views/ChatView.swift) | 等待辉光及减少动态效果 |

### 共享状态与不能硬拆的调用

`ConversationListView.swift` 的 507 行进入 `ChatView`。页面从环境取得 `SummonStore`，`draftText` 绑定房间草稿。`@FocusState composing`、`nearBottom`、`userScrolling`、`sentRevision` 和 `selectedTaskID` 由页面拥有。回复动作同时写消息 ID 并聚焦输入框（248–254）。滚动代理观察发送修订、焦点和最后一条消息身份（290–315）。任务分页通过 `Binding` 写回同一选择（927–939）。复制其中任何一份状态都可能让用户回复后跳错位置或给错误的任务补充。

文件与照片暂存在 `await` 后核对连接设置并用捕获的房间 ID 提交（1502–1536）。`MessageContentCache` 的共享缓存运行在 `@MainActor`（1910–1932）。把暂存交给会被销毁的局部视图，或按当前房间重新取目标，都可能将附件添加到另一份草稿。

### 模块边界与拆分顺序

1. **低**　`ChatMessageContent.swift` 收 `MessageSegment`、`MessageContentCache`、`MessageContentView` 和 `CodeBlockCard`。保留缓存的 actor、容量和解析规则。`AwaitingReplyGlowOverlay` 作为叶视图，接受原配色与 `reduceMotion` 并保留现有绘制时钟（1852、2474–2492）。
2. **中**　`ChatMessageRow.swift → 正文、附件、提示卡、交接展示`。`ChatPromptCards.swift` 同时供待答栏和历史行调用（1126、1767–1770）。保留 `stableListID` 及各视图自己的选项、下载和出错状态。`AttachmentRow` 现有模块可见性保留，只暴露跨文件实际使用的初始化入口（1598、2046）。
3. **中高**　`ChatTaskPanel.swift` 接收同一所选任务的 `Binding` 和既有动作。`ChatComposer.swift` 接收草稿和焦点绑定、选择文件及发送闭包。用子视图所需输入划定边界，页面仍拥有其 `private` 状态。草稿持久化和 `reply_to`、`task_id` 的编码归 Store（1327–1335，`SummonStore.swift` 1062–1077、1195–1196）。
4. **高**　`ChatView → 时间线、任务面板、输入框`。`ScrollViewReader` 与原观测器共存，`.safeAreaInset`、`.task(id: roomID)`、`onDisappear`、文件导入器和弹层继续挂在同一页面（361–441）。`Summon` 已由 Xcode 同步源目录纳入 target（`project.pbxproj` 24–32、77–79）。

相关入口 · [页面导航](../ios/Summon/Views/ConversationListView.swift#L104-L109) · [草稿与引用](../ios/Summon/Store/SummonStore.swift#L661-L680) · [发送消息](../ios/Summon/Store/SummonStore+Outbox.swift#L24) · [引用编码](../ios/Summon/Store/SummonStore+Outbox.swift#L110-L111) · [同步源目录](../ios/Summon.xcodeproj/project.pbxproj#L24-L32) · [目标成员](../ios/Summon.xcodeproj/project.pbxproj#L77-L79)
