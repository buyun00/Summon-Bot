[English](AGENT_CONNECTION_SUPPORT.md) | 简体中文

# 聊天连接与工作引擎怎么选

安装了一个能改代码的 CLI，为什么还要配置聊天模型？群里的 Bot 需要持续接收消息、读取历史并调用群工具。工作引擎则接收一项有边界的委托，操作工作区并回报进度。二者可以使用不同账号、不同模型和不同额度。

## 选择派工入口

群聊由 Pi 运行时使用[按用途配置的模型连接](MODEL_CONNECTIONS.zh-CN.md)。同一个 Bot 可以通过 `open_session` 选择下列工作引擎。外部引擎随仓库提供适配器，实际可用性取决于本机安装、启用状态、授权和额度。

| 使用指南 | 引擎 ID | 运行入口 |
| --- | --- | --- |
| [内嵌 Pi](../bot/README.zh-CN.md) | `pi` | [独立工作会话](../bundled-skills/sessions/SKILL.md) |
| [Codex](../bundled-engines/codex/guide.md) | `codex` | [engine.json](../bundled-engines/codex/engine.json) |
| [Claude Code](../bundled-engines/claude-code/guide.md) | `claude-code` | [engine.json](../bundled-engines/claude-code/engine.json) |
| [Antigravity](../bundled-engines/agy/guide.md) | `agy` | [engine.json](../bundled-engines/agy/engine.json) |
| [Grok Build](../bundled-engines/grok-build/guide.md) | `grok-build` | [engine.json](../bundled-engines/grok-build/engine.json) |
| [OpenCode](../bundled-engines/opencode/guide.md) | `opencode` | [engine.json](../bundled-engines/opencode/engine.json) |

## 为什么共用协议仍要保留独立适配器

以 OpenCode 为例。选择 OpenCode Go 作为聊天连接，Pi 发送模型请求。选择 `opencode` 工作引擎，宿主启动 `opencode acp`。两条链路可以分别排查。聊天失败先看连接、模型和工具声明，派工失败先看 CLI、登录状态和工作区。

[ACP 桥](../capabilities/engines/acp-bridge.mjs)通过标准输入输出交换会话消息，从 `session/update` 收集内容，用 `session/prompt` 的结果判断回合结束。各家在恢复、取消、权限请求和运行中追加指令上的行为不同，适配器负责把真实能力交给调度层。一个产品能接受 Agent 委托，也不能据此推断其订阅允许群里所有成员常驻使用。

<details>
<summary>接入调研所用的产品与协议资料</summary>

下列资料保留了当初比较终端启动、账号授权与会话协议的依据。查询 Summon 的派工入口请看上表。

| 产品 | 资料 |
| --- | --- |
| Codex | [工作桥接](../bundled-engines/codex/bridge.mjs) · [OpenAI 授权说明](https://developers.openai.com/siwc/quickstart) · [Pi 的 ChatGPT 和 Codex 登录](https://docs.pi.dev/latest/subscriptions#chatgpt-plan) |
| Claude Code（CC） | [工作桥接](../bundled-engines/claude-code/bridge.mjs) · [Anthropic 凭据规则](https://code.claude.com/docs/en/legal-and-compliance) · [套餐附带的 API 额度](https://support.claude.com/en/articles/17154008-monthly-api-credits-for-max-ultra-and-team-plans) |
| Google Antigravity（agy） | [工作桥接](../bundled-engines/agy/bridge.mjs) · [Google FAQ](https://antigravity.google/docs/faq) · [Gemini 兼容接口](https://ai.google.dev/gemini-api/docs/openai) |
| Grok Build | [Summon 聊天实现](../bot/src/agent/connections.mjs) · [Pi 订阅说明](https://docs.pi.dev/latest/subscriptions) · [订阅用量范围](https://docs.grok.com/x-subscription/usage-limits) · [开发者 API 计费](https://docs.grok.com/developers/pricing) |
| Pi | [Summon 运行时](../bot/README.zh-CN.md) · [Pi 的模型来源](https://pi.dev/) |
| 腾讯 WorkBuddy | [云端任务与本地助理 API](https://open.workbuddy.cn/en/docs/openapi) · [腾讯模型 API](https://cloud.tencent.com/document/product/1823/130079) · [第三方应用权限](https://open.workbuddy.cn/docs/third-party-app) · [WorkBuddy 自定义模型](https://www.codebuddy.cn/docs/workbuddy/From-Beginner-to-Expert-Guide/Function-Description/Model) |
| MiniMax Code | [MiniMax Code 官方命令](https://github.com/MiniMax-AI/minimax-code#readme) · [套餐与按量规则](https://platform.minimax.cn/docs/m-plan/faq) · [模型与工具接口](https://platform.minimax.cn/docs/api-reference/text-anthropic-api) |
| Kimi Code | [Kimi ACP](https://moonshotai.github.io/kimi-code/zh/reference/kimi-acp) · [会员使用范围](https://www.kimi.com/en/help/kimi-code/community-guidelines) · [开放平台工具调用](https://platform.kimi.com/docs/guide/use-kimi-api-to-complete-tool-calls) · [Pi 的 Kimi 登录](https://docs.pi.dev/latest/subscriptions#kimi-code) |
| 腾讯 CodeBuddy Code | [腾讯 ACP 文档](https://cloud.tencent.com/document/product/1831/137021) · [Orca 适配](https://github.com/stablyai/orca/blob/v1.4.283/src/main/codebuddy/codebuddy-acp-launch-spec.ts) · [TokenHub 模型 API](https://cloud.tencent.com/document/product/1823/130079) |
| 通义 Qwen Code | [Qwen 官方启动配置](https://github.com/QwenLM/qwen-code/blob/main/packages/qwen-live/README.md) · [百炼工具调用](https://help.aliyun.com/zh/model-studio/qwen-function-calling) · [Coding Plan 范围](https://help.aliyun.com/zh/model-studio/coding-plan-faq) · [Token Plan 使用规范](https://help.aliyun.com/zh/model-studio/token-plan-permissions-and-usage) |
| 小米 MiMo Code | [ACP 启动配置](https://github.com/stablyai/orca/blob/v1.4.283/src/main/mimo/mimo-acp-launch-spec.ts) · [MiMo 按量计费](https://mimo.mi.com/docs/zh-CN/price/pay-as-you-go) · [团队席位规则](https://mimo.mi.com/docs/zh-CN/quick-start/faq/token-plan/Team-Benefits) · [套餐适用范围](https://mimo.mi.com/docs/zh-CN/tokenplan/Token%20Plan/subscription) |
| OpenCode | [Summon 引擎清单](../bundled-engines/opencode/engine.json) · [聊天连接解析](../bot/src/agent/connections.mjs) · [Console 推理 API](https://opencode.ai/docs/console/api/inference) · [Go 客户端要求](https://opencode.ai/docs/console/go/) |
| Hermes Agent | [官方订阅代理](https://hermes-agent.nousresearch.com/docs/user-guide/features/subscription-proxy) · [Portal 计费](https://portal.nousresearch.com/) · [多人账户条款 `5.1–5.2](https://portal.nousresearch.com/terms) |
| GitHub Copilot CLI | [Pi 登录说明](https://docs.pi.dev/latest/subscriptions#github-copilot) · [Summon 连接实现](../bot/src/agent/connections.mjs) · [GitHub 多用户授权](https://docs.github.com/en/copilot/how-tos/copilot-sdk/setup/github-oauth) · [组织认证](https://docs.github.com/en/copilot/how-tos/copilot-sdk/auth/authenticate) |
| Cursor Agent | [Cursor 团队答复](https://forum.cursor.com/t/using-cursor-frontier-models-like-composer-2-5-in-external-harnesses-e-g-codex/164676/5) · [当前凭据说明](https://docs.grok.com/build/agents-window/security/api-keys) |
| DeepSeek Harness | [官方 ACP 入口](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/cli-help.md) · [DSH 模型凭据](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/user/guide/providers.md) · [模型工具调用](https://api-docs.deepseek.com/guides/tool_calls/) |
| 智谱 ZCode | [套餐 FAQ](https://docs.z.ai/devpack/faq) · [通用与编码端点](https://zcode.z.ai/en/docs/qa) · [智谱国区套餐 FAQ](https://docs.bigmodel.cn/cn/coding-plan/faq) |
| TRAE CLI | [ACP 启动命令](https://docs.trae.cn/cli_agent-client-protocol) · [模型配置](https://docs.trae.cn/enterprise_model-settings-for-trae-enterprise) |
| Qoder CLI 国际版 | [国际版 ACP](https://docs.qoder.com/zh/cli/acp) · [模型配置](https://docs.qoder.com/cli/custom-models) |
| Qoder CLI 中国版 | [国区 ACP](https://docs.qoder.cn/cli/acp) · [国区 SDK](https://docs.qoder.cn/cli/sdk/quick-start) |
| OpenCode 2 | [模型入口](https://opencode.ai/docs/console/models) · [推理 API](https://opencode.ai/docs/console/api/inference) |
| Kilo Code | [Gateway 认证](https://kilo.ai/docs/gateway/authentication) · [工具调用](https://kilo.ai/docs/gateway/api-reference) |
| Command Code | [Provider API 与套餐规则](https://commandcode.ai/docs/provider) |
| Mistral Vibe | [API Key](https://docs.mistral.ai/admin/identity-access/api-keys) · [函数调用](https://docs.mistral.ai/inference/conversations/function-calling) · [各套餐的 API 额度](https://docs.mistral.ai/admin/billing-usage/subscriptions) |
| Meta Muse Code | [Meta Model API](https://dev.meta.ai/docs/coding-agents) · [Pi 的 Meta 登录](https://docs.pi.dev/latest/subscriptions#meta-muse) · [Meta 的订阅 Key 规则](https://dev.meta.ai/help/subscriptions/subscribe-to-muse-code) |
| Prime Agent | [Prime Inference](https://www.primeintellect.ai/inference) · [Prime Agent](https://github.com/PrimeIntellect-ai/prime-agent) |
| Ante | [Antix 接入](https://docs.antigma.ai/antix/quickstart/) · [Ante 模型配置](https://docs.antigma.ai/usage/providers/) |
| OpenClaw | [OpenResponses 接口](https://docs.openclaw.ai/gateway/openresponses-http-api) |
| Claude Code Agent Teams | [Agent Teams](https://code.claude.com/docs/en/agent-teams) · [凭据规则](https://code.claude.com/docs/en/legal-and-compliance) |
| OpenClaude | [项目说明](https://openclaude.gitlawb.com/) |
| Oh My Pi | [项目说明](https://omp.sh/) |
| Aider | [模型连接](https://aider.chat/docs/llms.html) |
| goose | [官方提供方列表](https://goose-docs.ai/docs/getting-started/providers/) |
| Charm Crush | [Crush 提供方说明](https://github.com/charmbracelet/crush) |
| Autohand Code | [Autohand 项目](https://github.com/autohandai/code-cli) |
| Cline | [Cline FAQ](https://cline.bot/faq) |
| Continue | [Continue CLI](https://docs.continue.dev/cli/quickstart) |
| Jcode | [Jcode 模型来源](https://github.com/1jehuang/jcode) |
| Amp | [Agent SDK](https://ampcode.com/docs/sdk) · [外部 API](https://ampcode.com/api/external) |
| Kiro | [Kiro FAQ](https://kiro.dev/faq/) |
| Auggie | [Auggie SDK](https://docs.augmentcode.com/cli/sdk) |
| Codebuff | [Codebuff SDK](https://www.codebuff.com/docs/advanced/sdk) |
| Freebuff | [Freebuff CLI](https://freebuff.com/cli) |
| Factory Droid | [Droid Execute API](https://docs.factory.com/droid-exec/execute-api) · [Droid 自备模型](https://docs.factory.com/model-independence/byok) |
| Atlassian Rovo Dev | [Atlassian CLI](https://support.atlassian.com/rovo/docs/install-and-run-rovo-dev-cli-on-your-device/) · [Forge LLMs 使用范围](https://developer.atlassian.com/platform/forge/runtime-reference/forge-llms-api/) |
| Devin | [Devin API](https://docs.devin.ai/api-reference/overview) |

</details>
