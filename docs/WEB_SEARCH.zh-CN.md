# Summon Bot 联网搜索系统设计与实现

**本方案的核心改造已按以下设计落地到代码仓。** 第 3 节记录了 2026-12-21 的聊天接口实测与对接依据。方案细化[工作引擎调度与联网搜索开发约定](DEVELOPMENT.zh-CN.md#engine-dispatch)。范围仅限公开网页和 X 原帖检索，群历史、记忆、文件及知识库检索沿用各自入口。

**目标是让最适合完成任务的模型或工作引擎直接取得证据。** Summon 提供当前可用的能力、上下文、授权和派工入口。工作引擎启动次数不作为优化指标。平台无需预测自己的搜索能否答对，也不建设独立的抓取、索引、排序或深度研究服务。

**工作引擎默认可以承接联网任务。** 已启用、获授权的引擎直接参与派工。无需预先枚举搜索工具、运行联网探针或积累成功记录。引擎没有上报搜索事件时也可派工。只有明确的禁用、权限边界或实际执行失败才影响相应渠道的当前可用性。默认可派工不等于本次已联网，回答仍需核对来源。

## 1. 用户应看到的行为

| 用户需求与可用条件 | 处理方式 |
| --- | --- |
| “广州这个周末有什么花展？”当前聊天 API 或订阅有原生搜索 | 当前模型直接查，并给出来源与适用日期。 |
| 同一个问题，当前模型无法联网，新装的工作引擎还没有搜索记录 | 主对话直接启动或续接引擎。问题再短也无需先试基础搜索。 |
| “结合我们的源码，详细调查 AgentSearch 对 Summon 有什么帮助。” | 即使聊天模型能搜，也可直接把完整问题、相关工作区和交付要求交给工作引擎。 |
| 模型只找到往年的公告，无法确认今年的开放日期 | 带上已有来源和缺口交给工作引擎。不要把工具调用成功当作问题已解决。 |
| 新用户尚未配置工作引擎，聊天模型也不能联网 | 用基础搜索查公开资料、回答初始问题、找到工作引擎的官方安装和配置说明。接入引擎后按新能力重新选择。 |

这些情形互相独立。禁止固定执行“基础搜索 → Pi → 工作引擎”，也不要求用户先说“用 Codex”。任务复杂度和证据是否充分由 AI 判断。程序只提供结构化能力与约束，不用关键词、字数、步骤数或失败次数分流。

## 2. 模块改动与实现位置

| 原有局限 | 已落地的实现 |
| --- | --- |
| 原搜索服务按旧协议白名单筛选并遍历其他已配置账号，无候选时直接返回 `search_unavailable`。 | [搜索服务](../capabilities/services/web-search.mjs)与[协议适配器](../capabilities/services/web-search-protocols.mjs)默认严格绑定本轮实际使用的聊天连接和模型；停止自动遍历其他账号，不可用时返回具体原因及可用工作引擎/显式连接选项。 |
| 原能力档案以粗粒度协议推断初始状态，[工作台](../bot/src/context/room-work-facts.mjs)混列全机连接。 | [能力连接档案](../capabilities/engines/capability-connections.mjs)按「连接、端点、协议、模型、工具」统一记录 API 与订阅的能力、调用模式、当前可用性与依据，区分当前模型、其他账号与默认可联网的工作引擎，保留未知状态。 |
| 原解析在核对证据前就写入支持状态，并用文本长度判断是否降级。 | [证据采集器](../capabilities/services/search-evidence.mjs#L18)分开记录服务端工具执行事件、结构化引用与正文纯文本网址，去掉文本长度判断；未观测到真实执行事件时绝不标为支持。 |
| 原[主对话与 Pi 提示](../bot/src/agent/system-prompt.mjs)倾向少启工作引擎，[工具执行入口](../capabilities/platform/tool-execution.mjs#L336)未透传本轮绑定模型。 | 移除少启动引擎与固定试错倾向；[模型流](../bot/src/agent/model-stream.mjs)与[本轮工具](../bot/src/agent/turn-tools.mjs)按同一份搜索视图动态决定随请求声明或独立 `web_search`；主对话负责派工，搜索函数只返回检索结果与状态。 |
| [工作引擎搜索脚本](../capabilities/services/summon-native-search.mjs)经[本机网关](../capabilities/gateway/index.mjs#L422)调用同一个搜索服务。 | 工作引擎优先自主使用自身工具；宿主 `/api/internal/native-search` 入口标记 `internalEngineCall: true`，仅提供显式宿主原生搜索并禁止触发引擎派工或基础兜底递归。 |

## 3. 聊天 API 与订阅按协议查表，按需确认

厂商工具名、请求参数、响应字段和官方出处统一维护在[内置联网搜索工具速查](../bundled-skills/settings/references/web-search.md)。该文件随设置技能分发，按需读取。接入时先匹配官方入口和已知声明。没有明确证据的组合保留未知，等真实任务需要时再确认。工作引擎不经过这套探测流程。

### 2026-12-21 聊天接口实测

**Codex 订阅可直接调用原生网页搜索。** 主对话和 Pi 所用的 `gpt-6.3-astra`、该连接默认的 `gpt-6.1-terra` 都返回了服务端搜索完成事件。DeepSeek 直连也有明确执行记录。OpenCode Go 仍待确认。[协议适配器](../capabilities/services/web-search-protocols.mjs)已接入 Codex 订阅、DeepSeek 直连及速查表中的主流官方协议，OpenCode Go 继续保持未知（不假定支持）。

本次使用 Summon Bot 0.9.8（311）随附的 Pi SDK 和已有聊天授权，在 `onPayload` 中为单次请求加入工具声明，通过 SSE 观察服务端事件。公开问题要求从 Python 官网查询 3.14 系列最新稳定版并给出来源。未启动工作引擎，未调用独立搜索服务。混合请求只额外声明了一个名为 `read` 的普通函数，未执行本地读取。结果用于判断原生工具是否执行，不评价答案准确率或搜索覆盖面。

| 聊天入口与模型 | 请求条件 | 实际返回 |
| --- | --- | --- |
| Codex 订阅 · `gpt-6.3-astra` | `openai-codex-responses`，仅 `{"tools":[{"type":"web_search"}]}` | HTTP 200。`search` 和 `find_in_page` 均完成，有 Python 官网下载页地址。本次未见 `url_citation`。 |
| Codex 订阅 · `gpt-6.1-terra` | 同上 | HTTP 200。`search` 和 `open_page` 均完成，收到指向 Python 官网发布页的 `url_citation`。 |
| Codex 订阅 · `gpt-6.3-astra` | 在普通函数旁追加 `{"type":"web_search","external_web_access":true}` | HTTP 200。收到 `response.web_search_call.completed`、动作 `search` 和 `response.output_text.annotation.added` 中的 URL 引用。该参数获接受，无法据此断定每个页面都实时回源。 |
| DeepSeek 直连 · `deepseek-flash` | `openai-completions`，关闭思考，仅 `{"tools":[{"type":"deepseek_web_search"}]}` | HTTP 200。`choices[].delta.server_tool_calls` 有已完成的搜索及来源，`usage.server_tool_use.tool_search` 为 2。 |
| DeepSeek 直连 · `deepseek-flash` | 同时声明普通函数和 `deepseek_web_search` | `thinking.type=disabled` 返回 HTTP 400，明确要求混用时开启思考。设为 `enabled` 后返回 HTTP 200，有已完成的 `deep_search`、`url_citation` 和 3 次搜索用量。 |
| OpenCode Go · `deepseek-v4.1-flash` | `openai-completions`，分三次独立尝试 `tools[].type=deepseek_web_search`、`tools[].type=web_search`、顶层 `web_search_options: {}` | 均为 HTTP 200。前两次回复 `NO_SEARCH`，第三次正文带网址。三次均未见服务端搜索事件、搜索用量或结构化引用。保持未知，不能推断网关永久不支持，也不能据此判断 OpenCode 工作引擎。 |

**对接时保留两种证据。** 在[聊天请求与流事件回调](../bot/src/agent/provider-events.mjs#L5-L18)及[独立原生搜索](../capabilities/services/search-native.mjs#L288)中，均通过[证据采集器](../capabilities/services/search-evidence.mjs#L18)按协议分开提取工具执行记录与回答引用。Codex 从 `response.web_search_call.*`、`response.output_item.done`（`item.type=web_search_call`）和 `response.output_text.annotation.added` 读取状态、动作与引用；DeepSeek 读取流式 `delta.server_tool_calls`、`delta.annotations` 与 `usage.server_tool_use`。没有引用时仍可确认执行过，正文有网址也不能单独证明执行过。

**混用范围与安全降级。** 聊天请求内声明原生搜索时保留派工、停止等全部已有工具，同时在本轮省略同名自定义 `web_search` 函数以避免冲突；若服务端在输出开始前以 400/422 明确拒绝混用，自动记录混用限制并原地重试一次（剥离随请求注入的原生搜索），下一轮无缝回退到同一连接的独立 `web_search`。DeepSeek 关闭思考（或未显式开启思考）且存在普通工具时，直接走同一连接的独立搜索，不擅自改变思考设置。

### 能力记录与派工

在[模型接入与订阅授权](../capabilities/models/service.mjs)时自动读取当前协议和服务端工具声明。按**连接、实际接口地址、协议、实际模型、工具**分别记录能力、调用方式、依据和更新时间。网页搜索与 X 原帖搜索分别判断。混用限制按思考模式和工具组合记录。Codex 工作引擎与同账号的 `openai-codex-responses` 聊天连接分别判断。

| 获得的信号 | 如何处理 |
| --- | --- |
| 服务端对当前模型明确声明支持，或返回可验证的原生工具执行事件 | 记录支持及调用方式。即使这次没有命中，仍可确认工具执行过。 |
| 只知道聊天或视觉可用，缺少搜索声明，或仅收到生成文本 | 保持未知。接入时优先做无额外费用的能力发现。需要真实请求才能确认时，在授权范围内结合实际查询确认，不阻塞聊天或工作引擎。 |
| 协议明确拒绝当前工具或该模型明确不支持 | 仅对当前组合记录不支持。适配器尚未实现某协议时，单独说明本机缺少调用方式。 |
| 鉴权失效、额度耗尽、限流、超时或网络错误 | 记录当前不可用原因，保留已知能力。恢复后重新使用，避免一次错误永久关闭搜索。 |

连接地址、账号授权、协议或模型变化时，作废受影响的旧记录并重新发现能力。撤销授权或删除凭据后立即停止使用，忽略旧请求迟到的结果。

**维护分工。** 账号可用状态、限流和单次失败只记入本机能力档案。发现厂商工具改名、版本变更或返回结构不符时，按需复查官方文档，修订内置速查的对应行和核对日期。无需启动时扫描所有供应商，也不把个人连接数据写进随包文档。

让[工具声明](../capabilities/platform/contract-management.mjs)、[本轮工具](../bot/src/agent/turn-tools.mjs)、[工作台上下文](../bot/src/context/room-work-facts.mjs#L203)和[能力查询](../capabilities/platform/resource-capabilities.mjs#L162)读取同一份状态，并按本轮绑定动态更新工具列表或调用说明。

- 协议支持在聊天请求内使用原生搜索时，直接声明相应工具。需要独立请求时，通过现有 `web_search` 入口调用同一连接和模型。
- 当前模型没有可用的原生搜索时，列出可派工的工作引擎。不能用搜索工具名或历史命中记录过滤引擎。其他账号的能力不得标成当前模型的能力。
- 两者都不可用时，才向主对话说明基础搜索的用途和限制。没有实际可用的入口时，如实说明无法联网。

## 4. 调度与证据回传

- **主对话负责升级。** 遇到复杂调查、当前模型不能联网、搜索失败或证据不足，在已有授权内直接派给合适的工作引擎。可沿用同一任务的会话时用 `send_input`，否则用 `open_session`。纯调研按只读范围交付原问题、必要上下文、已有来源和待核实项。已有引擎在处理同一问题时，不平行重复搜索。
- **Pi 按需隔离上下文。** Pi 遇到能力缺口就带证据交回主对话，保留 `pi_nesting_forbidden`。辅助模型和内部工作对话沿用各自的工具权限，搜索不扩大授权。
- **尊重用户选择。** 禁止联网、停止、指定连接或引擎、[搜索路由](../capabilities/models/routing.mjs)的禁用项和预算持续有效。指定渠道失败时报告具体原因，只有授权了替代渠道才切换。`prefer` 表示偏好，不授予跨账号消费权限。
- **保留证据。** 结果说明实际渠道、执行状态、来源链接、标题、可得日期、相关摘录与未核实项。普通网页命中不能充当 X 原帖。只有文字、无结果、来源过期或互相矛盾时如实说明。保留完整工具输出，超出上下文时给出完整可读入口。没有足够证据时明确回答哪些问题仍无法确认。

## 5. 基础搜索的最小范围

启用基础搜索需要同时满足三个条件。

1. 用户允许联网。
2. 当前聊天模型没有可用的原生搜索。
3. 没有可派工的工作引擎，或已授权的引擎均明确无法联网。缺少搜索记录不能触发兜底。

复用宿主的网页搜索入口，只向服务提供必要的公开查询词，按需读取公开页面。无需用户配置额外搜索密钥，无需 Summon 自建搜索服务或集中转发用户查询。不得发送群聊原文、工作区文件、凭据、内网地址或带签名的私有链接。

[基础公开网页搜索兜底](../capabilities/services/web-search-fallback.mjs)已采用单一免 Key 入口 [Parallel MCP](https://docs.parallel.ai/integrations/mcp/programmatic-use)（`https://mcp.parallel.ai/mcp`，Streamable HTTP JSON-RPC 2.0，支持 `web_search` 与按需公开页 `web_fetch`），不做多源聚合，并对查询词做凭据脱敏、对链接拦截本机/内网地址及带签名/令牌参数。服务限流或不可达时直接说明限制，不轮换账号、不隐式付费，也不把兜底扩展成深度调查。如需显式禁用兜底，可通过 `searchRouting.web_search.disable_fallback: true` 关闭。

## 6. 落地状态

1. 已统一[能力档案](../capabilities/engines/capability-connections.mjs)、[当前模型绑定](../capabilities/services/search-surface.mjs#L110)与[工具/工作台状态](../bot/src/agent/turn-tools.mjs)，修正了搜索执行事件与结构化引用的判定，并在[模型目录](../capabilities/models/directory.mjs)接入了服务端工具元数据发现与变更作废。
2. 已更新[主对话和 Pi 提示](../bot/src/agent/system-prompt.mjs)、[会话/设置技能](../bundled-skills/sessions/SKILL.md)、[快读与只读研究路由](../bot/src/runtime/fast-read.mjs)及 Codex/Claude Code 桥接的搜索事件上报。
3. 已补齐严格满足三条件时触发的[免 Key 基础公开网页搜索兜底](../capabilities/services/web-search-fallback.mjs)，并保留用户指定、搜索路由禁用和停止控制的最高优先级。
