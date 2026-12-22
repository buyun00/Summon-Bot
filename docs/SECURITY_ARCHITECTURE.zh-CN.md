[English](SECURITY_ARCHITECTURE.md) | 简体中文

# 凭据怎样从保管库交给一次任务

同一个凭据可能在今天的脚本和下个月的工作中反复使用。把真值写进命令，历史、错误回执和复制出来的脚本都可能留下副本。Summon 让模型引用 `{{vault:<id>.<key>}}`，到执行时再由主机按用途提供凭据。

## 1. 哪些组件能看到真值

用户通过私密输入窗口提交凭据。[SecretService](../capabilities/services/secrets.mjs) 管理保管库，网关在内存中处理解密后的值。聊天记录、模型输入、长期记忆和推送预览应只保留句柄或脱敏结果。

**同一系统账号下的进程需要信任。** 环境变量绑定会让目标子进程读到明文。外部引擎可能把终端输出发送给其模型提供商。脱敏可以减少意外泄露，但不能把任意本机程序变成隔离环境。支持配置上游地址的 HTTP 客户端优先使用代理。

## 2. 存储、查看与编辑

1. **单一事实源 `config/vault.enc`**：
   - 使用 `AES-256-GCM`（附加认证数据 `summon-vault-v2`）加密落盘，原子临时文件重命名写入。
   - 32 字节随机主密钥由宿主 OS 原生安全机制保护（[vault-crypto.mjs](../capabilities/services/vault-crypto.mjs)）：
     - **Windows**：通过当前用户 DPAPI（`ProtectedData::Protect(..., CurrentUser)`）封装至 `config/vault.key.dpapi`，仅 Gateway 启动时解封一次驻留内存；仅首次初始化且 DPAPI 不可用时回退 `config/vault.key`（`0o600`）并如实上报。
     - **macOS**：通过系统 `/usr/bin/security` 存入当前登录钥匙串（`service: org.lin0.summon.vault`，按 `dataRoot` 隔离 account，不带 `-U` 防止覆盖）；仅首次初始化且无交互钥匙串环境时回退 `0o600` 密钥文件。
     - **已有库防损约束**：只要 `config/vault.enc` 已存在，任何主密钥读取失败都会中止解锁，绝不自动新建或覆盖主密钥。
     - **Linux / 其他**：`config/vault.key`（`0o600`）。
   - 向前端如实返回 `{ protection: { backend, label } }`，杜绝 UI 虚假宣称。
2. **环境变量按需解析**
   - `SecretService` 从保管库取值，避免把用户保存的凭据全局写入网关的 `process.env`。
   - `GET /api/secrets/env` 与 `DELETE /api/secrets/env/:name` 直接基于 Vault 中带 `env_name` 的字段工作。
3. **最小暴露用户 API（禁止全库吐明文）**：
   - `GET /api/vault`：返回 `{ protection, items }`。对 `secret !== false` 的字段只返回 `has_value: true, masked: true, value: null`，不返回明文；非密字段（如主机名、用户名、链接）直接返回 `value`。
   - `POST /api/vault/:id/reveal`：用户态独占接口（Bot 不可调用），按 `{ key }` 揭盲单个字段，或省略 `key` 揭盲单条目的全部字段用于编辑。
   - `POST /api/vault`：支持 `keep_existing: true`（或更新既有字段时省略 `value`）保留原加密值，允许用户修改名称/备注/代理域名白名单而无需先揭盲密钥。
   - `manage_settings(action: "delete_env_key")`：仅允许宿主机用户触发，禁止 Bot 在对话中静默删除用户已保存凭据。

## 3. 为什么提供两种授权方式

只接受环境变量的命令行工具需要拿到值。能指定 API 地址的客户端可以只拿到会话令牌，真实密钥由本机代理在出站时注入。两种方式都应避免把真值拼进源码或命令行参数。

### 命令行工具与 SDK

- `open_session` 支持在顶层 `env`（适用于所有引擎）及 `exec` 的 `input.env` 声明最小白名单绑定：
  - `["VAR_NAME"]`：按 Vault `env_name`（其次宿主 OS 环境）绑定同名变量；
  - `{ OPENAI_API_KEY: "{{vault:openai_summon_bot.api_key}}" }`：直接将任意 Vault 字段句柄绑定到本次子进程的目标环境变量名；
  - `{ KEY: { vault: "item.field" } }` 或 `{ KEY: "EXISTING_ENV_NAME" }`。
- `ExecRunner` 在干净基线环境上仅注入显式声明的变量，且明文只存在于该子进程环境字典，不进 `argv`、不进源码、不进 `call.args` 与 transcript。
- 外部工作引擎的 `engine.json` `env_slots` 同样从 `SecretService` 解析而非依赖污染过的 Gateway `process.env`。

### HTTP 出站代理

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

## 4. 为什么日志还需要单独脱敏

外部工具报错时可能把请求头或环境变量原样打印出来，同一个值还可能横跨两段输出。[统一脱敏模块](../capabilities/shared/redaction.mjs)先保护已有句柄，再把已知值映射回句柄或遮罩，最后处理可识别的密钥格式。这样重放历史时仍可使用原引用，也能减少重复替换破坏句柄的情况。

结构化对象由 `redactValue` 处理，进程输出由 `createStreamRedactor` 缓冲分片。群消息和共享文件在写入入口另有检查。排障时先看授权范围、上游主机和脱敏错误，避免把密钥粘贴到群聊。

[私密输入与凭据使用](../bundled-skills/secrets/SKILL.md) · [代理](../capabilities/services/secret-broker.mjs) · [客户端访问认证](WEB_AUTH.zh-CN.md)
