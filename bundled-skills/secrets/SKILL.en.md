---
name: secrets
description: Local credential vault and private input, with vault references or named environment variables injected at execution
owner_bot: null
env_slots: []
---

English | [简体中文](SKILL.md)

# Credential vault and private input

Check the available `vault_index` first. It lists up to 24 entries. If the index or the entry is missing, use `find({kind:"vault",query})` to look up fields and `{{vault:<id>.<key>}}` references by name. The reference is enough to use a credential.

## Collect credentials

Always collect passwords, tokens, sensitive URLs or SSH key paths through a private prompt. Use `mode:"secret"` for sensitive fields. Use `mode:"text"` only for information that may appear in the room receipt.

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

To set an environment variable, use `secret_target.kind:"env"` and put `env_name` on the corresponding field in `questions[]`. **Save to vault** is selected by default. Use the returned `vault_item` or placeholders to reference the credential. If an environment-variable receipt contains only `configured_keys`, use the returned variable names.

## Use at execution time

- For `engine:"exec"`, place a vault reference directly in `input.shell`, `input.node`, `input.args` or `input.stdin`. For example, `ssh -i {{vault:aliyun_ecs.key_path}} {{vault:aliyun_ecs.user}}@{{vault:aliyun_ecs.host}} "docker ps"`. The runner substitutes the values before launching the process and masks them in its output.
- To pass configured variables to `engine:"exec"`, supply an array of names in `input.env`, for example `["VAR_NAME"]`. External work engines receive configured host variables through their declared `env_slots`.

Use only credential references in chat, code, `SKILL.md` and shared knowledge. Never read or print the host's `config/vault.json`, `config/runtime.env`, `config/deployment.json` or runtime tokens.
