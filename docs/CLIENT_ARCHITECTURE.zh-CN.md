[English](CLIENT_ARCHITECTURE.md) | 简体中文

# 聊天客户端的模块边界

聊天页面最容易在切换时出错。用户刚发消息就切群，附件导入可能还在进行，上一群的网络响应也可能稍后才到。拆分时把跨组件、跨异步操作的状态留给页面或 Store，让消息行和卡片专心展示。下面按用户动作解释这些边界。

## Web 与桌面端如何保住一次发送

回复的消息和引用的任务都要跟着同一个待发项走。发送队列用 `clientId` 关联乐观显示、网络重试和服务端回执。若由某条消息行各自清空草稿，重绘就可能丢失其中一个引用。切群时还需要区分导航和读取代次，防止迟到的快照覆盖新房间。

[入口](../web/frontend/app.js)装配共享状态和回调。渲染协调输入法、焦点和滚动。群画布也通过宿主操作接入[同一群的输入框](ROOM_CANVAS.zh-CN.md)。

| 模块 | 职责 |
| --- | --- |
| [appearance](../web/frontend/app/appearance.js) · [settings](../web/frontend/app/settings.js) | DOM、主题、界面缩放、服务端偏好与设置弹层 |
| [dom](../web/frontend/app/dom.js) · [state](../web/frontend/app/state.js) | 转义、图标、标签、全局 `state` 与 `ui`、桌面更新事件 |
| [attachments](../web/frontend/app/attachments.js) · [outbox](../web/frontend/app/outbox.js) | 附件草稿、乐观消息、发送队列、回执与工作状态 |
| [modals](../web/frontend/app/modals.js) · [client](../web/frontend/app/client.js) · [scroll](../web/frontend/app/scroll.js) · [render](../web/frontend/app/render.js) | 弹窗、API、滚动锚点、焦点和总渲染 |
| [sync](../web/frontend/app/sync.js) · [room-data](../web/frontend/app/room-data.js) · [session](../web/frontend/app/session.js) | 握手、SSE、房间快照、历史分页、代次与会话缓存 |
| [navigation](../web/frontend/app/navigation.js) · [room-editor](../web/frontend/app/room-editor.js) · [references](../web/frontend/app/references.js) | 切群、新群草稿、成员和文件编辑、引用、拒收后恢复草稿 |
| [dispatch](../web/frontend/app/dispatch.js) · [editor-events](../web/frontend/app/editor-events.js) · [forms](../web/frontend/app/forms.js) | `act`、菜单、事件委托、输入法、附件拖放、表单提交 |
| [avatars](../web/frontend/app/avatars.js) · [profile](../web/frontend/app/profile.js) · [sidebar](../web/frontend/app/sidebar.js) · [webhooks](../web/frontend/webhooks.js) | 图标覆盖、头像、资料、Webhook、已读标记与侧栏 |
| [message-parts](../web/frontend/app/message-parts.js) · [prompt-card](../web/frontend/app/prompt-card.js) · [messages](../web/frontend/app/messages.js) | 富文本、消息引用、交互卡、待答栏、回执、消息行与群草稿预览 |
| [chat](../web/frontend/app/chat.js) · [work-state](../web/frontend/app/work-state.js) · [execution-drawer](../web/frontend/app/execution-drawer.js) · [composer](../web/frontend/app/composer.js) | 聊天布局、工作活动、任务选择与抽屉、计时、滑动和输入框 |
| [room-details](../web/frontend/app/room-details.js) · [avatars](../web/frontend/app/avatars.js) | 详情、头像编辑和 change 事件 |
| [viewport](../web/frontend/app/viewport.js) · [presence](../web/frontend/app/presence.js) | 视口、启动、在线/离线和持久化 |

## Cybercab 样式为什么按顺序加载

引用块先从[基础布局](../web/frontend/group-chat.css)取得结构，再应用主题颜色。输入框的等待效果还取决于焦点、暗色主题、窄屏和减少动态效果偏好。同等优先级下，交换样式表顺序就可能改变显示。调整覆盖关系时从[页面加载顺序](../web/frontend/index.html)查起。

| 模块 | 职责 |
| --- | --- |
| [cybercab](../web/frontend/cybercab.css) | 浅色变量、`html.dark` 覆盖、头像和字标 |
| [cybercab](../web/frontend/cybercab.css) | 侧栏、浮动顶栏 |
| [messages](../web/frontend/cybercab/messages.css) | 消息流、引用、回执和卡片 |
| [composer](../web/frontend/cybercab/composer.css) · [activity](../web/frontend/cybercab/activity.css) · [work-panel](../web/frontend/cybercab/work-panel.css) | 输入框、提及、等待辉光、工作带和抽屉 |
| [activity](../web/frontend/cybercab/activity.css) · [profile-webhooks](../web/frontend/cybercab/profile-webhooks.css) · [goals](../web/frontend/cybercab/goals.css) · [editor](../web/frontend/cybercab/editor.css) | 任务步骤及输入控件，包括头像裁剪和 Webhook |
| [panels](../web/frontend/cybercab/panels.css) · [media](../web/frontend/cybercab/media.css) | 详情栏、管理页、模型页、用量页、弹窗与桌面覆盖 |
| [folders](../web/frontend/cybercab/folders.css) | 置顶栏、目录、紧凑菜单与消息时间 |
| [responsive](../web/frontend/cybercab/responsive.css) | 聊天列宽、收起侧栏、820px 断点及模型与用量页覆盖 |
| [prompts](../web/frontend/cybercab/prompts.css) | 交互卡和待执行输入 |
| [group-draft](../web/frontend/cybercab/group-draft.css) | 新建群草稿 |
| [settings](../web/frontend/cybercab/settings.css) | 设置外壳、更新和模型内嵌页 |
| [canvas](../web/frontend/cybercab/canvas.css) · [inspector](../web/frontend/cybercab/inspector.css) | 画布、节点、检查器和局部媒体查询 |
| [inspector](../web/frontend/cybercab/inspector.css) · [pending-reply](../web/frontend/cybercab/pending-reply.css) | 消息明细、任务交接、抽屉页脚、待答栏、徽标与定位高亮 |

## Android 的状态为什么留在屏幕层

Compose 可以随时重组列表行。聊天页持有列表状态和附件选择入口，草稿按群保存在 Store。工作面板和输入区共享任务选择，任务变化时一起更新。滚动还需结合用户是否在底部、发送动作与输入区高度，避免新消息抢走用户正在看的历史。

| 模块 | 职责 |
| --- | --- |
| [ChatScreen](../android/app/src/main/java/org/lin0/relay/ChatScreen.kt) · [ChatActivity](../android/app/src/main/java/org/lin0/relay/ChatActivity.kt) · [ChatWork](../android/app/src/main/java/org/lin0/relay/ChatWork.kt) | 导入、活动类型和格式化 |
| [ChatScreen](../android/app/src/main/java/org/lin0/relay/ChatScreen.kt) · [ChatTimeline](../android/app/src/main/java/org/lin0/relay/ChatTimeline.kt) · [ChatDraft](../android/app/src/main/java/org/lin0/relay/ChatDraft.kt) · [ChatDock](../android/app/src/main/java/org/lin0/relay/ChatDock.kt) | 房间投影、任务选择、草稿、待答、附件选择器和滚动副作用 |
| [ChatTimeline](../android/app/src/main/java/org/lin0/relay/ChatTimeline.kt) · [ChatMessage](../android/app/src/main/java/org/lin0/relay/ChatMessage.kt) · [ChatScreen](../android/app/src/main/java/org/lin0/relay/ChatScreen.kt) | `LazyColumn` 消息行和顶栏 |
| [ChatScreen](../android/app/src/main/java/org/lin0/relay/ChatScreen.kt) · [ChatDock](../android/app/src/main/java/org/lin0/relay/ChatDock.kt) | 底部遮罩、回到底部按钮和实测输入区高度 |
| [ChatActivity](../android/app/src/main/java/org/lin0/relay/ChatActivity.kt) · [ChatWorkDrawer](../android/app/src/main/java/org/lin0/relay/ChatWorkDrawer.kt) · [ChatWork](../android/app/src/main/java/org/lin0/relay/ChatWork.kt) | 任务计划和执行抽屉 |
| [ChatActivity](../android/app/src/main/java/org/lin0/relay/ChatActivity.kt) · [ChatWork](../android/app/src/main/java/org/lin0/relay/ChatWork.kt) | 活动轮播、任务分页和工作带 |
| [ChatActivity](../android/app/src/main/java/org/lin0/relay/ChatActivity.kt) · [ChatDock](../android/app/src/main/java/org/lin0/relay/ChatDock.kt) · [ChatMedia](../android/app/src/main/java/org/lin0/relay/ChatMedia.kt) | 中断与待答栏、附件、草稿标记和只读态 |
| [ChatComposer](../android/app/src/main/java/org/lin0/relay/ChatComposer.kt) · [ChatDraft](../android/app/src/main/java/org/lin0/relay/ChatDraft.kt) | 行内回复与任务引用、等待辉光、取消与发送 |
| [ChatScreen](../android/app/src/main/java/org/lin0/relay/ChatScreen.kt) | 详情、引用与停止确认弹层 |
| [ChatDock](../android/app/src/main/java/org/lin0/relay/ChatDock.kt) · [ChatText](../android/app/src/main/java/org/lin0/relay/ChatText.kt) | 草稿标记、段落、链接与代码块 |
| [ChatMessage](../android/app/src/main/java/org/lin0/relay/ChatMessage.kt) · [ChatMedia](../android/app/src/main/java/org/lin0/relay/ChatMedia.kt) | 消息行和附件 |
| [ChatPrompt](../android/app/src/main/java/org/lin0/relay/ChatPrompt.kt) | 消息提示卡和执行请求卡 |
| [ChatComposer](../android/app/src/main/java/org/lin0/relay/ChatComposer.kt) | 等待边框绘制 |

## iOS 怎样保留视图身份和附件归属

SwiftUI 的时间线、工作抽屉和待答栏共享 `ChatView` 的状态。把它们拆到扩展文件中仍能保持输入焦点和滚动位置。照片导入可能跨越一次切群，异步操作需要保留原房间标识并核对连接，才能把结果写回正确的草稿。

| 模块 | 职责 |
| --- | --- |
| [ChatView](../ios/Summon/Views/ChatView.swift) · [ChatConversationData](../ios/Summon/Views/ChatConversationData.swift) · [ChatView+Activity](../ios/Summon/Views/ChatView+Activity.swift) · [ChatView+PromptDock](../ios/Summon/Views/ChatView+PromptDock.swift) · [ChatView+Timeline](../ios/Summon/Views/ChatView+Timeline.swift) | 页面环境和状态，活动、待答与交接投影 |
| [ChatView+Timeline](../ios/Summon/Views/ChatView+Timeline.swift) | 行分组、稳定 ID、滚动与定位 |
| [ChatView](../ios/Summon/Views/ChatView.swift) | 页面外壳、工具栏、导入器、弹层和房间生命周期 |
| [ChatWorkProjection](../ios/Summon/Views/ChatWorkProjection.swift) · [ChatView+WorkDrawer](../ios/Summon/Views/ChatView+WorkDrawer.swift) | 任务排序、步骤与计划抽屉 |
| [ChatView+Activity](../ios/Summon/Views/ChatView+Activity.swift) · [ChatWorkProjection](../ios/Summon/Views/ChatWorkProjection.swift) · [ChatView+WorkDrawer](../ios/Summon/Views/ChatView+WorkDrawer.swift) | 任务摘要、分页与执行抽屉 |
| [ChatView+PromptDock](../ios/Summon/Views/ChatView+PromptDock.swift) | 待答栏 |
| [ChatView](../ios/Summon/Views/ChatView.swift) · [ChatComposerLayout](../ios/Summon/Views/ChatComposerLayout.swift) · [ChatMedia](../ios/Summon/Views/ChatMedia.swift) | 输入框、双引用、草稿控件、发送和文件/照片暂存 |
| [SummonMotion](../ios/Summon/Components/SummonMotion.swift) · [ChatMessageRow](../ios/Summon/Views/ChatMessageRow.swift) | 按钮样式、可折叠交接、消息行和上下文菜单 |
| [ChatMessageContent](../ios/Summon/Views/ChatMessageContent.swift) · [ChatMessageRow](../ios/Summon/Views/ChatMessageRow.swift) | 段落、主线程缓存、发送进度和代码块 |
| [ChatMedia](../ios/Summon/Views/ChatMedia.swift) | 附件预览与分享 |
| [ChatPromptCard](../ios/Summon/Views/ChatPromptCard.swift) | 消息提示卡 |
| [ChatView+PromptDock](../ios/Summon/Views/ChatView+PromptDock.swift) | 执行请求卡 |
| [ChatView](../ios/Summon/Views/ChatView.swift) | 等待辉光及减少动态效果 |

[系统架构](ARCHITECTURE.zh-CN.md) · [Web](../web/README.md) · [Android](../android/README.md) · [iOS](../ios/README.md)
