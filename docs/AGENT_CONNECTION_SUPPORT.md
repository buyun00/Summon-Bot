English | [简体中文](AGENT_CONNECTION_SUPPORT.zh-CN.md)

# Choosing a chat connection and a work engine

Why configure a chat model when a coding CLI is already installed? A Bot receives room messages, reads history and calls room tools. A work engine accepts a scoped job, operates in a workspace and reports progress. Each can use a different account, model and quota.

## Choosing a worker

The Pi runtime uses [purpose-specific model connections](MODEL_CONNECTIONS.md) for chat. The same Bot can select these workers through `open_session`. The repository ships adapters for external engines. Local installation, enablement, authorization and quota determine availability.

| Guide | Engine ID | Entry point |
| --- | --- | --- |
| [Embedded Pi](../bot/README.md) | `pi` | [Independent work session](../bundled-skills/sessions/SKILL.en.md) |
| [Codex](../bundled-engines/codex/guide.en.md) | `codex` | [engine.json](../bundled-engines/codex/engine.json) |
| [Claude Code](../bundled-engines/claude-code/guide.en.md) | `claude-code` | [engine.json](../bundled-engines/claude-code/engine.json) |
| [Antigravity](../bundled-engines/agy/guide.en.md) | `agy` | [engine.json](../bundled-engines/agy/engine.json) |
| [Grok Build](../bundled-engines/grok-build/guide.en.md) | `grok-build` | [engine.json](../bundled-engines/grok-build/engine.json) |
| [OpenCode](../bundled-engines/opencode/guide.en.md) | `opencode` | [engine.json](../bundled-engines/opencode/engine.json) |

## Why a shared protocol still needs individual adapters

With OpenCode Go as a chat connection, Pi sends model requests. With `opencode` as a worker, the host starts `opencode acp`. Diagnose each path separately. For chat, check the connection, model and tool declarations. For a job, check the CLI, sign-in and workspace.

The [ACP bridge](../capabilities/engines/acp-bridge.mjs) exchanges session messages over standard input and output. It collects content from `session/update` and reads the turn outcome from `session/prompt`. Adapters expose differences in resume, cancellation, permissions and mid-run input. Accepting a delegated job establishes no entitlement to use a subscription for continuous group chat.

<details>
<summary>Product and protocol references from the integration research</summary>

These references preserve the sources behind the comparison of CLI launch, account authorization and session protocols. The table above lists the workers available through Summon.

| Product | References |
| --- | --- |
| Codex | [Work bridge](../bundled-engines/codex/bridge.mjs) · [OpenAI authorization](https://developers.openai.com/siwc/quickstart) · [Pi ChatGPT and Codex login](https://docs.pi.dev/latest/subscriptions#chatgpt-plan) |
| Claude Code (CC) | [Work bridge](../bundled-engines/claude-code/bridge.mjs) · [Anthropic credential rules](https://code.claude.com/docs/en/legal-and-compliance) · [API credits included with plans](https://support.claude.com/en/articles/17154008-monthly-api-credits-for-max-ultra-and-team-plans) |
| Google Antigravity (agy) | [Work bridge](../bundled-engines/agy/bridge.mjs) · [Google FAQ](https://antigravity.google/docs/faq) · [Gemini compatible API](https://ai.google.dev/gemini-api/docs/openai) |
| Grok Build | [Summon chat implementation](../bot/src/agent/connections.mjs) · [Pi subscriptions](https://docs.pi.dev/latest/subscriptions) · [Subscription usage scope](https://docs.grok.com/x-subscription/usage-limits) · [Developer API pricing](https://docs.grok.com/developers/pricing) |
| Pi | [Summon runtime](../bot/README.md) · [Pi model sources](https://pi.dev/) |
| Tencent WorkBuddy | [Cloud task and local assistant API](https://open.workbuddy.cn/en/docs/openapi) · [Tencent model API](https://cloud.tencent.com/document/product/1823/130079) · [Third-party app permissions](https://open.workbuddy.cn/docs/third-party-app) · [WorkBuddy custom models](https://www.codebuddy.cn/docs/workbuddy/From-Beginner-to-Expert-Guide/Function-Description/Model) |
| MiniMax Code | [MiniMax Code commands](https://github.com/MiniMax-AI/minimax-code#readme) · [Plan and metered billing](https://platform.minimax.cn/docs/m-plan/faq) · [Model and tool API](https://platform.minimax.cn/docs/api-reference/text-anthropic-api) |
| Kimi Code | [Kimi ACP](https://moonshotai.github.io/kimi-code/zh/reference/kimi-acp) · [Membership usage scope](https://www.kimi.com/en/help/kimi-code/community-guidelines) · [Platform tool calls](https://platform.kimi.com/docs/guide/use-kimi-api-to-complete-tool-calls) · [Pi Kimi login](https://docs.pi.dev/latest/subscriptions#kimi-code) |
| Tencent CodeBuddy Code | [Tencent ACP](https://cloud.tencent.com/document/product/1831/137021) · [Orca adapter](https://github.com/stablyai/orca/blob/v1.4.283/src/main/codebuddy/codebuddy-acp-launch-spec.ts) · [TokenHub model API](https://cloud.tencent.com/document/product/1823/130079) |
| Qwen Code | [Qwen launch configuration](https://github.com/QwenLM/qwen-code/blob/main/packages/qwen-live/README.md) · [Model Studio tool calling](https://help.aliyun.com/zh/model-studio/qwen-function-calling) · [Coding Plan scope](https://help.aliyun.com/zh/model-studio/coding-plan-faq) · [Token Plan usage rules](https://help.aliyun.com/zh/model-studio/token-plan-permissions-and-usage) |
| Xiaomi MiMo Code | [ACP launch configuration](https://github.com/stablyai/orca/blob/v1.4.283/src/main/mimo/mimo-acp-launch-spec.ts) · [MiMo metered pricing](https://mimo.mi.com/docs/zh-CN/price/pay-as-you-go) · [Team seat rules](https://mimo.mi.com/docs/zh-CN/quick-start/faq/token-plan/Team-Benefits) · [Plan terms](https://mimo.mi.com/docs/zh-CN/tokenplan/Token%20Plan/subscription) |
| OpenCode | [Summon engine manifest](../bundled-engines/opencode/engine.json) · [Chat connection resolution](../bot/src/agent/connections.mjs) · [Console inference API](https://opencode.ai/docs/console/api/inference) · [Go client requirements](https://opencode.ai/docs/console/go/) |
| Hermes Agent | [Official subscription proxy](https://hermes-agent.nousresearch.com/docs/user-guide/features/subscription-proxy) · [Portal billing](https://portal.nousresearch.com/) · [Multi-user account terms ``5.1–5.2](https://portal.nousresearch.com/terms) |
| GitHub Copilot CLI | [Pi login](https://docs.pi.dev/latest/subscriptions#github-copilot) · [Summon connections](../bot/src/agent/connections.mjs) · [GitHub multi-user OAuth](https://docs.github.com/en/copilot/how-tos/copilot-sdk/setup/github-oauth) · [Organization authentication](https://docs.github.com/en/copilot/how-tos/copilot-sdk/auth/authenticate) |
| Cursor Agent | [Cursor team response](https://forum.cursor.com/t/using-cursor-frontier-models-like-composer-2-5-in-external-harnesses-e-g-codex/164676/5) · [Current credential documentation](https://docs.grok.com/build/agents-window/security/api-keys) |
| DeepSeek Harness | [Official ACP entry](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/cli-help.md) · [DSH model credentials](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/user/guide/providers.md) · [Model tool calling](https://api-docs.deepseek.com/guides/tool_calls/) |
| Zhipu ZCode | [Plan FAQ](https://docs.z.ai/devpack/faq) · [General and coding endpoints](https://zcode.z.ai/en/docs/qa) · [Mainland China plan FAQ](https://docs.bigmodel.cn/cn/coding-plan/faq) |
| TRAE CLI | [ACP launch command](https://docs.trae.cn/cli_agent-client-protocol) · [Model configuration](https://docs.trae.cn/enterprise_model-settings-for-trae-enterprise) |
| Qoder CLI International | [International ACP](https://docs.qoder.com/zh/cli/acp) · [Model configuration](https://docs.qoder.com/cli/custom-models) |
| Qoder CLI Mainland China | [Mainland China ACP](https://docs.qoder.cn/cli/acp) · [Mainland China SDK](https://docs.qoder.cn/cli/sdk/quick-start) |
| OpenCode 2 | [Model access](https://opencode.ai/docs/console/models) · [Inference API](https://opencode.ai/docs/console/api/inference) |
| Kilo Code | [Gateway authentication](https://kilo.ai/docs/gateway/authentication) · [Tool calling](https://kilo.ai/docs/gateway/api-reference) |
| Command Code | [Provider API and plan rules](https://commandcode.ai/docs/provider) |
| Mistral Vibe | [API keys](https://docs.mistral.ai/admin/identity-access/api-keys) · [Function calling](https://docs.mistral.ai/inference/conversations/function-calling) · [Plan API allowances](https://docs.mistral.ai/admin/billing-usage/subscriptions) |
| Meta Muse Code | [Meta Model API](https://dev.meta.ai/docs/coding-agents) · [Pi Meta login](https://docs.pi.dev/latest/subscriptions#meta-muse) · [Meta subscription key rules](https://dev.meta.ai/help/subscriptions/subscribe-to-muse-code) |
| Prime Agent | [Prime Inference](https://www.primeintellect.ai/inference) · [Prime Agent](https://github.com/PrimeIntellect-ai/prime-agent) |
| Ante | [Antix setup](https://docs.antigma.ai/antix/quickstart/) · [Ante provider configuration](https://docs.antigma.ai/usage/providers/) |
| OpenClaw | [OpenResponses interface](https://docs.openclaw.ai/gateway/openresponses-http-api) |
| Claude Code Agent Teams | [Agent Teams](https://code.claude.com/docs/en/agent-teams) · [Credential rules](https://code.claude.com/docs/en/legal-and-compliance) |
| OpenClaude | [Project documentation](https://openclaude.gitlawb.com/) |
| Oh My Pi | [Project documentation](https://omp.sh/) |
| Aider | [Model connections](https://aider.chat/docs/llms.html) |
| goose | [Official provider list](https://goose-docs.ai/docs/getting-started/providers/) |
| Charm Crush | [Crush provider documentation](https://github.com/charmbracelet/crush) |
| Autohand Code | [Autohand project](https://github.com/autohandai/code-cli) |
| Cline | [Cline FAQ](https://cline.bot/faq) |
| Continue | [Continue CLI](https://docs.continue.dev/cli/quickstart) |
| Jcode | [Jcode providers](https://github.com/1jehuang/jcode) |
| Amp | [Agent SDK](https://ampcode.com/docs/sdk) · [External API](https://ampcode.com/api/external) |
| Kiro | [Kiro FAQ](https://kiro.dev/faq/) |
| Auggie | [Auggie SDK](https://docs.augmentcode.com/cli/sdk) |
| Codebuff | [Codebuff SDK](https://www.codebuff.com/docs/advanced/sdk) |
| Freebuff | [Freebuff CLI](https://freebuff.com/cli) |
| Factory Droid | [Droid Execute API](https://docs.factory.com/droid-exec/execute-api) · [Droid custom models](https://docs.factory.com/model-independence/byok) |
| Atlassian Rovo Dev | [Atlassian CLI](https://support.atlassian.com/rovo/docs/install-and-run-rovo-dev-cli-on-your-device/) · [Forge LLMs scope](https://developer.atlassian.com/platform/forge/runtime-reference/forge-llms-api/) |
| Devin | [Devin API](https://docs.devin.ai/api-reference/overview) |

</details>
