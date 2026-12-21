# 聊天连接的官方联网搜索工具速查

核对日期为 2026-12-21。下表以厂商公开资料为基础，标有“实测”的条目另有授权聊天请求的结果。实测结论只适用于列出的入口、协议、模型和参数组合。是否已接入 Summon 搜索路由、其他账号是否开通，需分别确认。

**工作引擎默认可以承接联网任务。** 主对话可以直接启动或续接已启用、获授权的合适引擎，无需先查这张表、枚举引擎工具或试搜。引擎自行选用搜索、网页读取或其他工具。用户禁网、当前会话受限和明确失败仍须尊重。默认可派工只影响任务选择，回答时须依据实际返回的来源，缓存命中不能证明刚刚访问过原网页。

## 查表方法

1. 确认本轮实际使用的**服务商、接入地址、订阅或 API、协议、模型**。先查订阅和网关的特殊约定，再查对应协议。经中转站使用同名模型时，以上游入口实际公开的能力为准。
2. 表中的 JSON 是合并到请求体的字段片段。省略常规鉴权、模型和用户输入。多个协议是独立选项。服务端工具由厂商执行，通常由模型生成搜索词。自定义函数则需调用方提供参数表并实际执行。不能仅靠一个叫 `web_search` 的函数获得联网能力。
3. 厂商支持与自定义工具共存时，在同一请求里保留已有工具。厂商规定互斥时，用同一连接的独立搜索请求，或直接交给工作引擎。不得为了开搜索移除主对话的派工、停止或其他工具。
4. 聊天连接无法搜索、证据不足或任务需要深入调查时，主对话直接交给工作引擎。仅当两者都不可用且允许联网时，才使用 Summon 基础搜索帮助初次问答和配置引擎。下列独立付费接口均不作为默认兜底。

## 一、订阅、编程套餐与网关

| 连接与官方依据 | 工具名、参数与适用边界 |
| --- | --- |
| [ChatGPT 与 Codex](https://help.openai.com/en/articles/11369540-using-codex-with-your-chatgpt-plan) · [开放应用的 ChatGPT 授权推理](https://developers.openai.com/siwc/token-sharing-open-source/models-and-inference) | **订阅聊天实测可用。** `openai-codex-responses` 的 `gpt-6.3-astra`、`gpt-6.1-terra` 均可直接传 `{"tools":[{"type":"web_search"}]}`，无需另写 `name`、`parameters` 或启动工作引擎。检查 `response.web_search_call.completed` 和搜索项的 `action.type`，另查 `url_citation`。`gpt-6.3-astra` 还可将 `{"type":"web_search","external_web_access":true}` 与一个普通函数一起声明。公开 `/v1/responses` 授权入口和工作引擎的能力独立判断。 |
| [Grok 订阅](https://docs.grok.com/x-subscription/overview) · [网页搜索](https://docs.grok.com/developers/tools/web-search) · [X 搜索](https://docs.grok.com/developers/tools/x-search) | Summon 现有 Grok 订阅桥采用 Responses 格式。候选分别是 `{"type":"web_search"}` 和 `{"type":"x_search"}`。分别核对订阅入口是否实际执行，不继承 xAI API 或 Grok Build 的成功记录。 |
| [Claude 付费计划与 API](https://support.claude.com/en/articles/9876003-why-is-claude-api-usage-billed-separately-from-my-paid-claude-plan) · [Claude Code 工具](https://code.claude.com/docs/en/tools-reference) | Claude Code 的 `WebSearch`、`WebFetch` 由引擎自行使用。Claude 聊天订阅、Claude Code 的登录和开发者 API 权限分别判断。只有 Messages API 连接套用下方版本化定义。 |
| [Google AI Pro](https://support.google.com/googleone/answer/14534406) · [Gemini API](https://ai.google.dev/gemini-api/docs/billing) | 按实际授权的开发者项目和接口查下方 Gemini 行。不能从 Gemini 应用的搜索体验或订阅等级推断 API 工具权限和额度。 |
| [Perplexity 订阅与 API Platform](https://www.perplexity.ai/help-center/en/articles/11187416-which-perplexity-subscription-plan-is-right-for-you) | 区分 Pro、Max 等产品订阅与 API Platform。只有具备对应接口授权的连接才使用下方 Agent API 或 Search API。 |
| [阿里云百炼 Token Plan](https://help.aliyun.com/zh/model-studio/token-plan-faq) · [Harness 权益](https://help.aliyun.com/zh/model-studio/token-plan-harness-tool) | 适用套餐的 Responses 模型内置搜索按套餐规则触发。Harness 的同名工具走独立的 AgentStudio 权益和凭据。不要把套餐专用推理凭据拿去调用另一个服务。 |
| [火山方舟 Agent Plan、Coding Plan](https://docs.volcengine.com/docs/ark/web-search?lang=zh) | 先看套餐、模型、客户端和已开通的搜索组件。可用时按下方豆包协议选取一个定义。不能由有套餐推断已启用所有组件。 |
| [Kimi Code](https://www.kimi.com/code/docs/kimi-code-cli/reference/tools.html) | CLI 的 `WebSearch` 接收 `query: string`，取决于宿主提供的搜索实现。Kimi 开放平台 Responses 用另一种声明。 |
| [智谱 GLM Coding Plan](https://docs.bigmodel.cn/cn/coding-plan/mcp/search-mcp-server) · [Z.AI Coding Plan](https://docs.z.ai/devpack/mcp/search-mcp-server) | 套餐 MCP 工具 `webSearchPrime`。国内端点为 `https://open.bigmodel.cn/api/mcp/web_search_prime/mcp`，国际端点为 `https://api.z.ai/api/mcp/web_search_prime/mcp`。实际参数名、类型和必填项以各自 `tools/list` 的 `inputSchema` 为准。结果可含标题、链接和摘要。 |
| [MiniMax 国内 M Plan](https://platform.minimaxi.com/docs/guides/token-plan-mcp-guide) · [海外 Token Plan](https://platform.minimax.io/docs/token-plan/mcp-guide) · [官方 MCP 实现](https://github.com/MiniMax-AI/MiniMax-Coding-Plan-MCP/blob/main/minimax_mcp/server.py) | MCP 工具 `web_search` 必填 `query: string`。官方实现把它映射为 `POST /v1/coding_plan/search` 的 `{"q":"搜索词"}`，结果见 `organic`。不要把这个字段混入聊天请求。 |
| [OpenCode Go](https://opencode.ai/docs/console/go/) · [OpenCode Console 搜索](https://opencode.ai/docs/console/websearch/) | **Go 聊天实测未确认。** `deepseek-v4.1-flash` 的 Chat Completions 分别传工具类型 `deepseek_web_search`、`web_search` 或顶层 `web_search_options: {}`，均返回 HTTP 200，均未见原生搜索记录或结构化引用。不能沿用 DeepSeek 直连的结论。OpenCode 工作引擎单独判断。Console 搜索是独立的 `POST https://opencode.ai/console/api/websearch`，请求 `{"query":"搜索词"}`，返回 `results[].url/title/content`，需要相应工作区权限和额度。 |
| [OpenRouter 服务端搜索](https://openrouter.ai/docs/guides/features/server-tools/web-search) | Chat Completions 和 Responses 支持 `{"tools":[{"type":"openrouter:web_search"}]}`。可在该工具的 `parameters` 内设 `engine`、`max_results`、`max_total_results`、`search_context_size` 和域名过滤。看 `usage.server_tool_use_details.web_search_requests` 与具体来源。默认引擎可能使用第三方检索。 |
| [小米 MiMo Code 官方变更说明](https://github.com/XiaomiMiMo/MiMo-Code/blob/main/docs/compose/spec/remove-xiaomi-websearch.md) | MiMo Code 自身的工具实现曾调整。此次未确认可通用于 MiMo 直连和 Token Plan 的厂商请求定义。保留待确认，不能把客户端工具名或第三方示例当作协议。 |

## 二、国内模型 API

### DeepSeek

[官方联网工具](https://api-docs.deepseek.com/zh-cn/guides/web_tools/)当前指明使用 `deepseek-flash`。仅搜索时传第一个工具，读指定网址可独立使用 `deepseek_read_url`。不要按品牌把能力扩展到所有模型、网关和历史版本。

| 协议 | 请求片段 | 应观察的字段 |
| --- | --- | --- |
| Chat Completions | `{"tools":[{"type":"deepseek_web_search"},{"type":"deepseek_read_url"}]}` | `choices[].message.server_tool_calls[].calls[]` 的 `type`、`action`、`status`、`sources` 及消息的 `annotations`。 |
| Responses | `{"tools":[{"type":"deepseek_web_search"},{"type":"deepseek_read_url"}]}` | `output[].type=web_search_call`、`kind`、`action` 和引用。区分检索和打开页面。 |
| Messages | `{"tools":[{"type":"deepseek_web_search","name":"deepseek_web_search"}]}` | `server_tool_use`、`web_search_tool_result`、`citations`。读链接工具同样让 `name` 与 `type` 同名。 |

不要用 `tool_choice` 强制指定这两个工具。Chat Completions 使用这些工具时不能同时传 `web_search_options`。程序主动检索另见[独立搜索与抓取接口](https://api-docs.deepseek.com/zh-cn/guides/search/)。

**直连 Chat Completions 实测可用。** `deepseek-flash` 关闭思考时可单独声明 `{"tools":[{"type":"deepseek_web_search"}]}`。同一请求再声明普通 `function` 会收到 HTTP 400，服务端要求开启思考。使用 `{"thinking":{"type":"enabled"}}` 后，两类工具可以共同声明并完成搜索。流式响应看 `choices[].delta.server_tool_calls`、`delta.annotations` 和 `usage.server_tool_use.tool_search`。保留用户选择的思考模式。关闭思考且需保留普通工具时，可用同一连接单独搜索或直接派给工作引擎。

### 千问与豆包

| 入口与官方依据 | 请求片段与常用参数 | 返回证据及限制 |
| --- | --- | --- |
| [百炼 Chat Completions](https://help.aliyun.com/zh/model-studio/web-search) | `{"enable_search":true,"search_options":{"search_strategy":"max","enable_source":true},"include_tool_usage":true}`。可按模型使用 `forced_search`、`enable_citation`、`freshness`、`assigned_site_list`。 | 查来源和 `usage.x_tools.search.count`。部分计数仅表示意图判定。原生 DashScope 把配置放在 `parameters`，结果见 `search_info.search_results`。 |
| [百炼 Responses 与 Messages](https://help.aliyun.com/zh/model-studio/web-search) | Responses 用 `{"tools":[{"type":"web_search"}]}`。Messages 用 `{"tools":[{"type":"web_search_20250305","name":"web_search"}]}`。不要混用上行的 `search_options`。 | 分别检查 `web_search_call.action.sources`、`web_search_tool_result.content`。模型、地域和协议分别匹配。 |
| [火山方舟豆包搜索 Custom 版](https://docs.volcengine.com/docs/ark/web-search?lang=zh) | Responses 用 `{"tools":[{"type":"web_search","sources":["doubao"]}]}`。Chat 用顶层 `{"web_search_options":{}}`。Messages 用 `{"tools":[{"type":"web_search_20250305","name":"web_search"}]}`。 | 先开通组件。Responses 的 `doubao` 来源独占。Chat 同时传自定义 `tools` 会使搜索不生效，宜独立请求。查看 `web_search_call`、`usage.tool_usage.web_search` 或对应协议的引文和结果块。 |

### Kimi、智谱、腾讯与百度

| 入口与官方依据 | 请求片段与常用参数 | 返回证据及限制 |
| --- | --- | --- |
| [Kimi 国内 Responses](https://platform.kimi.com/docs/api/responses) · [国际 Responses](https://platform.kimi.ai/docs/api/responses) | `POST /v1/responses`，`{"tools":[{"type":"web_search"}],"include":["web_search_call.action.sources"]}`。 | 看 `output` 中的 `web_search_call`、状态和 `action.sources`。不能照搬到 Chat Completions。 |
| [Kimi 独立搜索](https://platform.kimi.ai/docs/guide/best-practices-for-web-search) | `POST /v1/tools/search` 或 `/v1/tools/search_pro`，`{"text_query":"搜索词","limit":5}`。Basic 可设 `include_content`。 | [Basic](https://platform.kimi.ai/docs/api/tools-search) 返回 `search_results`。Pro 返回与问题相关的原文片段。按独立服务授权。 |
| [智谱 Web Search in Chat](https://docs.bigmodel.cn/cn/guide/tools/web-search) · [国际 Z.AI](https://docs.z.ai/guides/tools/web-search) | 国内官方 SDK 示例的工具项为 `{"type":"web_search","web_search":{"enable":"True","search_result":"True","search_engine":"search_pro"}}`。国际示例的引擎为 `search-prime`。可按支持情况设 `count`、`search_domain_filter`、`search_recency_filter`。 | 开启返回来源后查看 `web_search[]` 的 `title`、`link`、`content`。独立检索接口另用 `search_query`，返回 `search_result`。SDK 示例中的字符串不能代替对目标接口参数类型的核对。 |
| [腾讯混元云 API](https://cloud.tencent.com/document/api/1729/105701) | `ChatCompletions` 操作的请求体可加 `{"EnableEnhancement":true,"SearchInfo":true,"Citation":true}`，另有 `ForceSearchEnhancement`。 | 命中后查 `SearchInfo` 和引文。该组字段不适用于 `hunyuan-lite`，也不能直接用于下方 TokenHub 接口。 |
| [腾讯云 TokenHub](https://cloud.tencent.com/document/product/1823/132358) | Chat Completions 顶层 `{"web_search_options":{"enable":true,"search_source":"standard"}}`，`search_source` 也可选 `lite`。 | 适用于已开通该插件的自建模型，查 `choices[].message.search_results`。原厂直供和平台插件分开处理。 |
| [百度千帆智能搜索生成](https://cloud.baidu.com/doc/qianfan-api/s/Hmwbl4s7p) | `POST /v2/ai_search/chat/completions`，提供 `messages` 和适用的 `model`，`search_source` 可选 `baidu_search_v1`、`baidu_search_v2`，按需配置 `resource_type_filter`。 | 核对生成回答和 `references[]`。这是专门的搜索生成入口，与下方只返回检索结果的接口分开。 |
| [百度千帆独立网页搜索](https://cloud.baidu.com/doc/qianfan-api/s/Jmwbl4qxs) | `POST /v2/ai_search/web_search`，`{"messages":[{"role":"user","content":"搜索词"}],"search_source":"baidu_search_v2","resource_type_filter":[{"type":"web","top_k":5}]}`。 | 看 `references[]` 的 `title`、`url`。该接口由调用方发起，不能把这些字段直接塞进任意文心聊天请求。 |

## 三、海外模型 API

| 入口与官方依据 | 请求片段与常用参数 | 返回证据及限制 |
| --- | --- | --- |
| [OpenAI Responses](https://developers.openai.com/api/docs/guides/tools-web-search) | `{"tools":[{"type":"web_search"}],"include":["web_search_call.action.sources"]}`。工具可设 `filters.allowed_domains`、`user_location`、`external_web_access`。 | 检查 `web_search_call` 的状态及 `action.type`，区分 `search`、`open_page` 和 `find_in_page`。来源见 `action.sources` 和消息的 `url_citation`。显式设置 `external_web_access:false` 只用缓存。 |
| [OpenAI Chat Completions](https://developers.openai.com/api/docs/guides/tools-web-search) | 支持搜索的专用模型使用顶层 `{"web_search_options":{}}`，例如官方列出的 `gpt-5-search-api`。 | 检查消息 `annotations` 中的 URL 引用。不要给所有兼容 Chat 接口的模型注入该字段，或为搜索静默更换用户模型。 |
| [Azure OpenAI Responses](https://learn.microsoft.com/en-us/azure/foundry/openai/how-to/web-search) | 在已授权资源的 `/openai/v1/responses` 上用部署名和 `{"tools":[{"type":"web_search"}]}`。 | 检查 `output` 内的 `web_search_call` 和带来源的 `message`。按资源和部署分别记录。 |
| [Anthropic Messages](https://platform.claude.com/docs/en/agents-and-tools/tool-use/web-search-tool) | 基础声明 `{"tools":[{"type":"web_search_20250305","name":"web_search"}]}`。可选 `max_uses`、`user_location`，`allowed_domains` 与 `blocked_domains` 二选一。新版本 `web_search_20260209`、`web_search_20260318` 有额外能力和模型要求。 | 先看[模型元数据](https://platform.claude.com/docs/en/api/models/list)的 `capabilities.server_tools.web_search.supported`。实际结果看 `server_tool_use`、`web_search_tool_result` 和文本引用。HTTP 200 也可能包含 `web_search_tool_result_error`。 |
| [xAI 网页](https://docs.grok.com/developers/tools/web-search) · [X 原帖](https://docs.grok.com/developers/tools/x-search) | Responses 的 `tools[]` 按需选 `{"type":"web_search"}` 或 `{"type":"x_search"}`。网页使用 `allowed_domains` 或 `excluded_domains`。X 使用 `allowed_x_handles` 或 `excluded_x_handles`，可设 `from_date`、`to_date`，格式为 `YYYY-MM-DD`。 | 参考[工具用量](https://docs.grok.com/developers/tools/tool-usage-details)区分尝试与实际执行，核对来源 URL。要核实原帖时检查具体帖子链接，普通网页引用不能替代。 |
| [Gemini Interactions](https://ai.google.dev/gemini-api/docs/google-search) | `POST /v1beta/interactions`，按当前 API 修订版发送 `{"tools":[{"type":"google_search"}]}`。 | 查 `google_search_call`、`google_search_result` 和文本 `annotations`。 |
| [Google Cloud GenerateContent](https://cloud.google.com/vertex-ai/generative-ai/docs/grounding/grounding-with-google-search) | REST 请求 `{"tools":[{"googleSearch":{}}]}`。不要把 SDK 的属性名直接当作 REST 字段。 | 查 `candidates[].groundingMetadata` 的 `webSearchQueries`、`groundingChunks`、`groundingSupports`。按对应模型的混合工具限制和展示要求处理。 |
| [Perplexity Agent API](https://docs.perplexity.ai/docs/agent-api/tools/web-search) | [请求入口](https://docs.perplexity.ai/docs/agent-api/quickstart)为 `POST /v1/agent`，`{"tools":[{"type":"web_search"}]}`。工具可选 `search_type`、`max_results`、`filters.search_domain_filter`。 | 查看 `output` 中 `type=search_results` 的 `results[]`。独立 [Search API](https://docs.perplexity.ai/docs/search/quickstart) 使用 `POST /search` 和 `{"query":"搜索词"}`。 |
| [Mistral Conversations / Agents](https://docs.mistral.ai/studio/agents/agent-tools/websearch) | `POST /v1/conversations` 或 Agent 配置中用 `{"tools":[{"type":"web_search"}]}`。另有 `web_search_premium`，不自动升档。 | 查 `outputs[]` 的 `tool.execution`、工具名和消息中的 `tool_reference`。这两种内置工具不适用于普通 `/v1/chat/completions`。 |

## 四、按需确认与更新

**接入时查表。** 读取现有连接配置、服务端模型元数据或已授权 MCP 的 [`tools/list`](https://modelcontextprotocol.io/specification/latest/server/tools)。MCP 以当前服务返回的 `name`、`description`、`inputSchema` 为准，按分页读取，工具列表变化时刷新。普通 [OpenAI 模型列表](https://developers.openai.com/api/reference/resources/models/methods/list)只给出基础信息。没有工具字段时保留未知，不根据兼容协议、模型名或聊天成功推断支持。无需批量发送搜索请求。

**真实需求出现时确认。** 只在现有授权内使用与本轮连接匹配的声明。任务已适合交给工作引擎时直接派发，无需等探测。不要遍历工具名试错，不为收集样本额外消费额度。只有工具调用、成功结果与引用等结构化记录才能分别说明工具被调用、执行完成和取得来源。零命中仍可能证明工具可用。模型没有选择调用、只输出文字或写了网址均不能证明调用过。

**临时情况留在本机。** 按连接、端点、授权、协议、模型和工具版本记录声明、最近执行结果、时间和可用性。限流、欠费、鉴权失败及超时只改变当前可用性。工具版本或参数被拒绝时只影响该组合。换模型、网关、账号或授权后重新判断。禁止把本机密钥、私有地址、原始查询和群聊内容写进本表。

**协议变化才回写本表。** 出现新的正式入口、结构化响应变化或稳定的协议冲突时，查对应厂商官方资料，更新受影响的行、适用范围、最小请求片段、成功与错误证据、来源及核对日期。未能核实的条目标为待确认。发布时更新仓库中的这份参考文件，安装目录的副本可能在升级时被覆盖。单次用户请求不直接改写公共文档。
