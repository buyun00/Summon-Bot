English | [简体中文](guide.md)

# Grok Build work engine

The official `grok` CLI supports `--prompt-file`, `--output-format streaming-json`, `--no-auto-update` and `--resume`. The bridge writes the task to a temporary prompt file, starts the CLI, reads its JSON event stream and removes the temporary file on completion. It prefers the local CLI login and also supports `XAI_API_KEY` in the host's secure store.

## Installation and diagnosis

1. Use `open_session({ engine: "exec", input: { shell: "grok --version" } })` and `grok --help` to check the local installation and its options.
2. Check the bridge end to end with `open_session({ engine: "grok-build", workspace: "ws-summon-home", work_summary: "Check the Grok Build bridge", input: { text: "Reply only OK. Do not modify any files." } })`.
3. If the CLI is signed out and requires `XAI_API_KEY`, collect it in a private prompt with `kind: "secret"`, `secret_target: { kind: "env" }` and `env_name: "XAI_API_KEY"`.
4. If upstream flags or JSON events change, update `engines/grok-build/bridge.mjs` and its guide.
