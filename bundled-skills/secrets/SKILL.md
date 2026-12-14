---
name: secrets
description: 本机加密凭据保险箱（config/vault.enc），经隐私输入窗录入并在执行时通过 api_grants 本机 HTTP 代理、结构化 env 绑定或 {{vault:<id>.<key>}} 句柄安全使用
owner_bot: null
env_slots: []
---

# 凭据保险箱与安全注入（secrets / vault）

先查已有的 `vault_index`。它最多列出 24 项。索引缺失或未找到所需条目时，用 `find({kind:"vault",query})` 按名称查字段、域名白名单与 `{{vault:<id>.<key>}}` 句柄，只需句柄即可使用凭据。

## 收集凭据

密码、API Key、令牌、需保密的地址或 SSH 密钥路径一律通过隐私窗收集。敏感字段用 `mode:"secret"`（平台也会自动对常见敏感字段名强制启用保密模式），仅可出现在群回执里的信息才用 `mode:"text"`。**禁止让用户在群聊里直接发送明文密钥**（群聊入口会自动拦截明文凭据）。

```js
send({message:{
  text:"请在隐私窗填写 API Key。",
  prompt:{
    kind:"secret",
    secret_target:{kind:"vault",vault_name:"OpenAI",vault_category:"token"},
    questions:[{id:"api_key",label:"API Key",field:"api_key",mode:"secret"}]
  }
}})
```

需要同时绑定环境变量名时，使用 `secret_target.kind:"env"`，并在对应的 `questions[]` 字段上填 `env_name`。所有凭据均加密落盘于 `config/vault.enc`（OS 密钥保护）。按回执中的 `vault_item` 句柄或 `configured_keys` 引用凭据。

## 在执行时使用（按安全优先级选择通道）

1. **HTTP / REST API（首选 `api_grants` 本机代理，子进程与外部工作引擎零明文接触）**：
   在 `open_session`（同时支持 `exec` 与 `codex`/`agy`/`claude-code`/`opencode`/ACP 外部工作引擎）传 `api_grants`：
   ```json
   {
     "api_grants": [{
       "alias": "openai",
       "upstream": "https://api.openai.com/v1",
       "vault": "{{vault:openai_prod.api_key}}",
       "auth": "bearer",
       "env_url": "OPENAI_BASE_URL",
       "env_token": "OPENAI_API_KEY"
     }]
   }
   ```
   Gateway 仅在该会话存活期内挂载本机回环代理并注入一次性会话令牌（`SUMMON_API_<ALIAS>_URL` / `SUMMON_API_<ALIAS>_TOKEN` 及可选 `env_url`/`env_token` 别名），请求转发到白名单上游时再替换真实密钥；会话结束自动吊销。支持 `auth`: `"bearer"`（默认）、`"header"`（配 `header_name` / `header_prefix`）、`"basic"`（配 `username`，可填 `{{vault:...}}` 句柄）、`"query"`（配 `query_param`）。

2. **非 HTTP 工具 / SDK / CLI（结构化 `env` 绑定）**：
   在 `open_session`（`exec` 或外部工作引擎）传结构化 `env`，优先把凭据放进环境变量而不是拼进命令行或脚本源码：
   - 对象映射：`env: { "GH_TOKEN": "{{vault:github.token}}", "SSH_HOST": "{{vault:aliyun_ecs.host}}" }`
   - 或已命名环境变量数组：`env: ["GITHUB_TOKEN"]`
   外部工作引擎也会按自身声明的 `env_slots` 自动接收已绑定的环境变量。

3. **一次性 CLI 命令替换（仅限 `exec`）**：
   确有需要时，`engine:"exec"` 的 `input.shell`、`input.node`、`input.args` 或 `input.stdin` 可直接写 `{{vault:<id>.<key>}}`（例如 `ssh -i {{vault:aliyun_ecs.key_path}} {{vault:aliyun_ecs.user}}@{{vault:aliyun_ecs.host}} "docker ps"`），执行器运行前替换真值并在输出流中实时脱敏。

聊天、代码、`SKILL.md` 和共享知识库只写 `{{vault:<id>.<key>}}` 句柄，绝不写明文凭据。禁止读取或打印宿主的 `config/vault.enc`、`config/vault.key*`、`config/deployment.json`、`config/model-credentials.json` 和运行令牌。
