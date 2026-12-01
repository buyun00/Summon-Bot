---
name: secrets
description: 本机凭据保险箱（vault.json + runtime.env），经隐私输入窗录入并在执行时通过 {{vault:<id>.<key>}} 替代符或环境变量名透明注入
owner_bot: null
env_slots: []
---

# 凭据保险箱与安全注入（secrets / vault）

## 怎么用
- **查询已有保险箱目录**：上下文已注入 `vault_index`，也可调 `find({ kind: "vault", query? })` 查看已保存的条目、字段及 `{{vault:<id>.<key>}}` 替代符（**明文永不进上下文**）。
- **收集新凭据（账号、密码、链接地址、Token、SSH 密钥路径等）**：绝不让用户在群聊发送明文；统一调用 `send` 携带 `prompt: { kind: "secret", title: "...", secret_target: { kind: "vault", vault_name: "条目名", vault_category: "server|account|token|url" }, questions: [{ id, label, mode: "text"|"secret", field: "key" }] }`（若需同时写环境变量也可配 `env_name` 或 `kind: "env"`）。隐私输入窗默认勾选「保存到保险箱」，提交后平台会回传可用的 `{{vault:<id>.<key>}}` 替代符。
- **在命令/脚本中使用**：
  1. **替代符直替（推荐）**：在 `open_session(engine: "exec")` 的 `shell`、`node`、`args` 或 `stdin` 中直接写 `{{vault:<id>.<key>}}`（例如 `ssh -i {{vault:aliyun_ecs.key_path}} {{vault:aliyun_ecs.user}}@{{vault:aliyun_ecs.host}} "docker ps"`），执行器拉起进程前自动替换为真值，并在返回输出前自动脱敏回替代符；
  2. **环境变量注入**：若字段绑有 `env_name`，也可在 `open_session` 的 `input.env` 传变量名数组（如 `["VAR_NAME"]`）。

## 当前边界
- 严禁把密码、Token、私钥正文写入聊天记录、代码文件、`SKILL.md` 或知识库；知识库中记录服务器或服务接入方式时应写 `{{vault:<id>.<key>}}` 替代符。
- 严禁读取或打印本机受保护目录中的 `config/vault.json`、`config/runtime.env`、`config/deployment.json` 及运行令牌。
