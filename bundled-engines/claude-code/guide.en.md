English | [简体中文](guide.md)

# Claude Code work engine

Use the official, unmodified local `claude` CLI. Do not extract OAuth tokens or impersonate client headers to access private endpoints. `bridge.mjs` runs `claude --print --output-format stream-json --verbose`. It resumes multi-turn work with `--resume <session_id>`. Authentication uses the official CLI subscription login or `ANTHROPIC_API_KEY` in the host's secure store.

## Installation and diagnosis

1. Use `open_session({ engine: "exec", input: { shell: "claude --version" } })` and `claude --help` to check the local installation and its options.
2. Check the bridge end to end with `open_session({ engine: "claude-code", workspace: "ws-summon-home", work_summary: "Check the Claude Code bridge", input: { text: "Reply only OK. Do not modify any files." } })`.
3. If the CLI is signed out, ask the user to sign in with `claude` in a terminal or supply `ANTHROPIC_API_KEY` through a private input prompt.
4. If upstream options or the `stream-json` structure change, update `engines/claude-code/bridge.mjs` and its guide.
