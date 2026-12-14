[English](SECURITY_ARCHITECTURE.md) | 简体中文

# Summon Bot 安全与凭据架构设计

本文档从第一性原理定义 Summon Bot 的凭据管理、脱敏边界与受控消费架构，作为全平台唯一事实规范。

---

## 1. 第一性原理与威胁边界

Summon Bot 是运行在用户个人宿主机上的多 Agent 运行时，系统内部存在四个不同的信任域：

1. **宿主机主人（User）**：所有凭据、文件与操作系统身份的唯一所有者。
2. **宿主机可信核（TCB：Gateway / `SecretService` / `SecretBroker` / `ExecRunner`）**：唯一允许接触凭据明文真值的本地进程边界。
3. **AI 认知面与持久化层（第三方 LLM API、Bot transcript、群聊消息、记忆/知识库、推送预览）**：数据会离开本机或长期留存，绝不能出现凭据明文。
4. **本地子进程与外部工作引擎（`exec`、`codex`、`agy`、`claude-code`、`opencode` 等）**：在个人设备上与 Gateway 同属当前 OS 用户权限，且外部工作引擎会将终端输出回传其云端模型。

### 核心目标与诚实边界

- **目标 1（明文不出核）**：凭据真值不进入 LLM 上下文、聊天记录、记忆/知识库、日志、推送或 Git；AI 持有的符号句柄（`{{vault:<id>.<key>}}`）在跨轮历史与工具调用中无损流通。
- **目标 2（按构造隔离，而非事后擦洗）**：不再把凭据塞进全局 `process.env` 后靠黑名单正则清洗，也不逼迫 AI 把明文拼进源码与 `argv`；凭据优先通过**结构化环境变量绑定**或**宿主机本地出站代理（HTTP Secret Broker）**按次最小授予。
- **目标 3（存储与展示名实相符）**：磁盘上不再以明文 `vault.json` / `runtime.env` 冒充“加密存储”；Gateway 启动时将加密库解密驻留进程内存以支撑实时脱敏与注入，用户侧列表接口默认遮罩、仅在显式查看时按单字段向客户端返回明文。
- **诚实边界声明**：在单用户个人电脑上，运行于同一 OS 账户下的非沙箱子进程（`exec` / `codex` / `agy`）在物理上无法靠应用层路径黑名单彻底防住磁盘访问。因此平台不依赖“路径黑名单幻觉”，而是通过 **OS 级主密钥加密落盘 + 本地出站代理让子进程不碰明文 + 唯一认知面脱敏守门员** 把真实可防的边界做到位。

---

## 2. 三大核心支柱

### 支柱一：单一加密凭据库（One Encrypted Vault, Zero `process.env` Pollution）

1. **单一事实源 `config/vault.enc`**：
   - 使用 `AES-256-GCM`（附加认证数据 `summon-vault-v2`）加密落盘，原子临时文件重命名写入。
   - 32 字节随机主密钥由宿主 OS 原生安全机制保护（[vault-crypto.mjs](../capabilities/services/vault-crypto.mjs)）：
     - **Windows**：通过当前用户 DPAPI（`ProtectedData::Protect(..., CurrentUser)`）封装至 `config/vault.key.dpapi`，仅 Gateway 启动时解封一次驻留内存；仅首次初始化且 DPAPI 不可用时回退 `config/vault.key`（`0o600`）并如实上报。
     - **macOS**：通过系统 `/usr/bin/security` 存入当前登录钥匙串（`service: org.lin0.summon.vault`，按 `dataRoot` 隔离 account，不带 `-U` 防止覆盖）；仅首次初始化且无交互钥匙串环境时回退 `0o600` 密钥文件。
     - **已有库防损约束**：只要 `config/vault.enc` 已存在，任何主密钥读取失败都会中止解锁，绝不自动新建或覆盖主密钥。
     - **Linux / 其他**：`config/vault.key`（`0o600`）。
   - 向前端如实返回 `{ protection: { backend, label } }`，杜绝 UI 虚假宣称。
2. **废除 `runtime.env` 双写与 `process.env` 全局污染**：
   - `SecretService` 启动与写入时**不把用户凭据写入 Gateway 自身的 `process.env`**，也不再落盘明文 `config/runtime.env` 或 `config/vault.json`。聊天模型的历史 `apiKeyEnv` 配置改由 `SecretService.resolveEnvValue` 兼容解析。
   - 升级首启时自动将既有 `config/vault.json` 与 `config/runtime.env` 一次性迁移入 `config/vault.enc`：任一旧文件读取/解析异常时保留源文件不删除，仅在加密落盘、回读解密并逐条确认全部 ID 与 `env_name` 迁入完整后才移除对应旧文件。
   - `GET /api/secrets/env` 与 `DELETE /api/secrets/env/:name` 直接基于 Vault 中带 `env_name` 的字段工作。
3. **最小暴露用户 API（禁止全库吐明文）**：
   - `GET /api/vault`：返回 `{ protection, items }`。对 `secret !== false` 的字段只返回 `has_value: true, masked: true, value: null`，不返回明文；非密字段（如主机名、用户名、链接）直接返回 `value`。
   - `POST /api/vault/:id/reveal`：用户态独占接口（Bot 不可调用），按 `{ key }` 揭盲单个字段，或省略 `key` 揭盲单条目的全部字段用于编辑。
   - `POST /api/vault`：支持 `keep_existing: true`（或更新既有字段时省略 `value`）保留原加密值，允许用户修改名称/备注/代理域名白名单而无需先揭盲密钥。
   - `manage_settings(action: "delete_env_key")`：仅允许宿主机用户触发，禁止 Bot 在对话中静默删除用户已保存凭据。

### 支柱二：通道化凭据消费（Channel-Based Consumption）

彻底告别“把密钥拼进 PowerShell/JS 源码与进程 `argv`”，`exec` 与所有外部工作引擎（`codex` / `agy` / `claude-code` / `opencode` / ACP）共享统一的两种消费通道：

#### 通道 A：结构化环境变量绑定（`env`）
适用于 CLI、SSH、数据库驱动、本地 SDK 等必须读取进程环境变量的场景。

- `open_session` 支持在顶层 `env`（适用于所有引擎）及 `exec` 的 `input.env` 声明最小白名单绑定：
  - `["VAR_NAME"]`：按 Vault `env_name`（其次宿主 OS 环境）绑定同名变量；
  - `{ OPENAI_API_KEY: "{{vault:openai_summon_bot.api_key}}" }`：直接将任意 Vault 字段句柄绑定到本次子进程的目标环境变量名；
  - `{ KEY: { vault: "item.field" } }` 或 `{ KEY: "EXISTING_ENV_NAME" }`。
- `ExecRunner` 在干净基线环境上仅注入显式声明的变量，且明文只存在于该子进程环境字典，不进 `argv`、不进源码、不进 `call.args` 与 transcript。
- 外部工作引擎的 `engine.json` `env_slots` 同样从 `SecretService` 解析而非依赖污染过的 Gateway `process.env`。

#### 通道 B：宿主机本地出站凭据代理（HTTP Secret Broker）
适用于 OpenAI、GitHub、Webhook、云厂商等 HTTP/HTTPS API——**子进程与外部工作引擎全程零接触明文密钥**。

- 挂载于 Gateway 现有回环监听端口的内部路径 `/api/internal/broker/:grantId/*`（`web/backend/server.mjs` 与 `relay-connector.mjs` 已阻断 `/api/internal/*`，仅本机子进程可达，零额外端口）。
- `open_session` 顶层支持 `api_grants`（同时兼容 `exec` 与所有外部工作引擎）：
  ```json
  {
    "OPENAI": {
      "vault": "{{vault:openai_summon_bot.api_key}}",
      "upstream": "https://api.openai.com/v1",
      "auth": "bearer",
      "env_url": "OPENAI_BASE_URL",
      "env_token": "OPENAI_API_KEY"
    }
  }
  ```
  - `auth` 支持：`bearer`（默认，`Authorization: Bearer <secret>`）、`header`（自定义 `header_name` + 可选 `header_prefix`）、`basic`（`username` 或 `{{vault:...}}` + 密码）、`query`（指定 `query_param`）。
  - 可选 `env_url` / `env_token` 允许直接映射到现有 SDK/脚本默认读取的标准环境变量（如 `OPENAI_BASE_URL` / `OPENAI_API_KEY`），同时始终注入 `SUMMON_API_<NAME>_URL` 与 `SUMMON_API_<NAME>_TOKEN`。
- **安全保证**：
  1. 子进程拿到的是本会话一次性随机令牌（`summon_grant_<hex>`），绝非真实 Key；
  2. 会话结束（正常退出、超时、强停或 Gateway 关闭）时立即吊销 Grant；
  3. 代理严格限定目标上游为 `upstream`（强制 HTTPS 或本机 loopback；禁用自动跟随跨主机 3xx 重定向以防凭据泄向第三方主机）；
  4. 若 Vault 条目配置了 `http_policy.allowed_hosts`（如 `["api.openai.com"]`），代理强制校验 `upstream` 主机名命中白名单才允许签发 Grant；
  5. 转发请求时剥离客户端的假令牌头，由 Gateway 注入真实凭据头，流式透传请求体与响应体（支持大文件上传、图片生成与流式响应）。

#### 源码内联占位符的降级与兼容
- `exec` 的 `stdin` 属于带外通道，继续安全解析 `{{vault:...}}`。
- `exec` 的 `shell` / `node` / `args` 为兼容非密字段（如 `ssh {{vault:ecs.user}}@{{vault:ecs.host}}`）保留占位符解析，但所有工具说明与系统提示词均明确引导：**密钥类字段优先使用 `api_grants`（HTTP API）或 `env`（CLI/SDK），严禁在源码中手动拼接密钥赋值**。

### 支柱三：唯一认知面边界守门员（Unified Redaction Kernel）

在 [capabilities/shared/redaction.mjs](../capabilities/shared/redaction.mjs) 收口全平台唯一的脱敏与明文检测内核，删除分散在 7 个模块中的复制正则。

1. **统一脱敏管线（Handle-Safe Pipeline）**：
   - **Step 1（先冻结已有合法句柄）**：先把输入中原有的 `{{vault:<id>.<key>}}` 替换为不可碰撞哨兵 `\x00SVH<n>\x00`，保证后续任何反向映射、正则和键名规则都不会误伤或嵌套改写占位符（根治 `BUG-LT-12`）。
   - **Step 2（反向句柄映射并即时冻结）**：若本次执行带有 `placeholderMap`，将非冻结区段中精确命中的真值还原为 `{{vault:<id>.<key>}}` 并立即置为冻结哨兵，防止后续项重复替换。
   - **Step 3（精确真值注册表清洗）**：接入全局唯一实时注册表——`SecretService.secrets()` + `mtime` 缓存读取的宿主机凭据文件（`deployment.json`、`model-credentials.json`、`relay.json`、`apns.json`）+ 本次运行的临时秘密（如 `nativeSearchToken`、Broker 令牌）。
   - **Step 4（高置信格式兜底）**：清洗已知服务商前缀（`sk-`/`xai-`/`ghp_`/`gho_`/`ghu_`/`github_pat_`/`AIza`/`AKIA`/`xox*-`/`whk_`/`summon_grant_`）、JWT、PEM 私钥块、以及 `Bearer/Basic` / 敏感赋值语句中的**真实字面量**（自动放行变量引用 `$k` / `$env:X` / `process.env.X` 与短占位词，不再破坏正常代码）。
   - **Step 5（解冻还原句柄）**：将全部哨兵还原为原始 `{{vault:...}}`。
2. **结构化对象脱敏（`redactValue`）**：
   - 命中敏感键名（`api_key`、`token`、`password`、`secret`、`authorization` 等）时，若其值是纯 `{{vault:...}}` 句柄、已脱敏标记或环境变量引用，**保持原样不盲杀**；仅在值为真实字面量时脱敏。
3. **流式滑窗脱敏器（`createStreamRedactor`）**：
   - 接入 `ExecRunner` 的 `stdout` / `stderr` 管道，维护安全滑窗留尾缓冲（按行提交或保留最高 2048 字节尾窗，PEM 私钥块缓冲至 8KB，60ms 空闲自动冲刷、流结束强制冲刷），防止正常 OS pipe 分片切开凭据导致泄露。
   - `ExecRunner` 所有出口（`stdout.log`、`stderr.log`、`events.jsonl`、`pushStep`、`emitProgress`、`onObserverSignal`、`onWorkEvent`/`room-work`、`finalResult`）统一携带 `live.secrets` 与 `live.placeholderMap`；且外部工作引擎（`summon-jsonl`）的 `steer` / `reply` / `next` 均禁止展开句柄为明文。
4. **全平台唯一接线**：
   - `BotRuntime`（`BotEngine` / `ModelProvider` / `RoomDreamer`）与 `Gateway` / `ExecRunner` / `PushService` 共享同一 `RedactionKernel` 实例。
   - `connections.mjs` (`modelError`)、`calls.mjs` (`sanitizeDetails`)、`room-dreamer.mjs` (`hasSecret`)、`memory/store.mjs` (`assertNoSecrets`)、`attention-field.mjs` (`scrubSignalText`)、`local-history-scanner.mjs` (`redactText`)、`webhooks.mjs`（入站 `payload` 脱敏、预览脱敏与 Bot 侧创建/轮换仅返回句柄）全部收口调用 `redaction.mjs`。
5. **入口防误泄兜底**：
   - **`prompt(kind: "secret")` 强制敏感兜底**：服务端与前端对敏感字段名/标签强制锁定 `mode: "secret"`，防止 Bot 漏标导致用户填的密钥以明文回写群聊。
   - **`save_file`（`knowledge` / `room` / `bot`）明文阻断**：禁止将真值密钥或高置信明文私钥/Key 写入共享知识、群文件或 Bot 技能/脚本（`{{vault:...}}` 句柄正常放行）。
   - **聊天入口防手误粘贴**：用户向群聊发送消息时若命中已注册 Vault/宿主真值密钥或高置信 API Key/PEM 私钥，拦截提交并提示改用隐私输入窗；Bot 发送消息前自动过统一脱敏核清洗。

---

## 3. 涉及模块与跨端范围

| 层级 | 文件 | 职责变更 |
| --- | --- | --- |
| 加密底层 | `capabilities/services/vault-crypto.mjs` | 新增：OS 主密钥封装（DPAPI / Keychain / 0600 file）+ AES-256-GCM 加密 `vault.enc` |
| 统一脱敏核 | `capabilities/shared/redaction.mjs` | 新增：句柄冻结、唯一注册表、格式脱敏、对象脱敏、明文检测、流式滑窗 |
| 凭据代理 | `capabilities/services/secret-broker.mjs` | 新增：会话级 HTTP 出站凭据代理、域名白名单校验、自动吊销 |
| 凭据服务 | `capabilities/services/secrets.mjs` | 重构：加密 `vault.enc` 单一事实源、零 `process.env` 污染、单字段 `reveal`、`http_policy` |
| 执行引擎 | `capabilities/services/exec-runner.mjs`、`capabilities/platform/executions.mjs`、`capabilities/platform/contract.mjs` | 结构化 `env`（支持 `{{vault:...}}`）+ `api_grants` 贯通 `exec` 与工作引擎 + 流式脱敏全链路统一 |
| 网关与运行时 | `capabilities/gateway/index.mjs`、`api.mjs`、`bot/src/runtime/bot.mjs`、`config.mjs`、`room-dreamer.mjs`、`bot/src/agent/connections.mjs` | 共享单一 `RedactionKernel`、挂载 `/api/internal/broker/:grantId/*` 与 `/api/vault/:id/reveal` |
| 散落脱敏收口 | `calls.mjs`、`memory/store.mjs`、`attention-field.mjs`、`local-history-scanner.mjs`、`webhooks.mjs`、`room-work.mjs` | 删除 7 套复制正则，统一调用 `redaction.mjs` |
| 入口防误泄 | `capabilities/chatroom/service.mjs`、`tool-execution.mjs`、`host-settings.mjs`、`scripts/installation/system.mjs` | 秘密窗强兜底、`save_file`/聊天拦截、`delete_env_key` 仅限用户、废除 `runtime.env` 注入 |
| 四端 UI 与文档 | `web/frontend/secret-input.js`、`ios/`、`android/`、`bundled-skills/secrets/`、`system-prompt.mjs` | 按需单字段 `reveal`、诚实加密徽章、`keep_existing` 编辑、`allowed_hosts` 配置、技能文档同步 |
