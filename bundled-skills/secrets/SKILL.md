---
name: secrets
description: 本机凭据保险箱（vault.json + runtime.env），经隐私输入窗录入并在执行时通过 {{vault:<id>.<key>}} 替代符或环境变量名透明注入
owner_bot: null
env_slots: []
---

# 凭据保险箱与安全注入（secrets / vault）

先查已有的 `vault_index`。它最多列出 24 项。索引缺失或未找到所需条目时，用 `find({kind:"vault",query})` 按名称查字段与 `{{vault:<id>.<key>}}` 引用，只需引用即可使用凭据。

## 收集凭据

密码、令牌、需保密的地址或 SSH 密钥路径一律通过隐私窗收集。敏感字段用 `mode:"secret"`，仅可出现在群回执里的信息才用 `mode:"text"`。

```js
send({message:{
  text:"请在隐私窗填写服务器密码。",
  prompt:{
    kind:"secret",
    secret_target:{kind:"vault",vault_name:"服务器",vault_category:"server"},
    questions:[{id:"password",label:"密码",field:"password",mode:"secret"}]
  }
}})
```

需要设置环境变量时，使用 `secret_target.kind:"env"`，并在对应的 `questions[]` 字段上填 `env_name`。隐私窗默认勾选「保存到保险箱」。按回执中的 `vault_item` 或实际返回的占位符引用凭据。若环境变量回执只有 `configured_keys`，则按返回的变量名使用。

## 在执行时使用

- `engine:"exec"` 的 `input.shell`、`input.node`、`input.args` 或 `input.stdin` 可直接写保险箱引用，例如 `ssh -i {{vault:aliyun_ecs.key_path}} {{vault:aliyun_ecs.user}}@{{vault:aliyun_ecs.host}} "docker ps"`。执行器启动进程前替换真值，返回输出时脱敏。
- 要将已配置的变量传给 `engine:"exec"`，在 `input.env` 传变量名数组，例如 `["VAR_NAME"]`。外部工作引擎通过自身声明的 `env_slots` 接收宿主已配置的变量。

聊天、代码、`SKILL.md` 和共享知识库只写凭据引用。禁止读取或打印宿主的 `config/vault.json`、`config/runtime.env`、`config/deployment.json` 和运行令牌。
