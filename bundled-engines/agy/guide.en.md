English | [简体中文](guide.md)

# Antigravity (AGY) work engine

The executable is `agy`. Typical locations are `%LOCALAPPDATA%\agy\bin\agy.exe` and `%LOCALAPPDATA%\Microsoft\WinGet\Links\agy.exe` on Windows, and `~/.local/bin/agy` or `/usr/local/bin/agy` on macOS and Linux.

`bridge.mjs` runs `agy --input-format stream-json --output-format stream-json --dangerously-skip-permissions --disable-slash-commands` over bidirectional NDJSON. It reads the `standard` tier from Settings → Models, combines the model name and reasoning level into the CLI model ID, and falls back to `gemini-4-hydrogen-high`. It streams tool progress, queues `steer` input and resumes with `--conversation`.

`quota.mjs` reads the `cli-status-snapshot.json` snapshot maintained by the local `antigravity-usage-monitor` plugin. It reports each pool's remaining five-hour and weekly allowance and reset times. **AI autofill** in Settings can refresh these tiers from `agy models`.

| Tier | Model and reasoning | Usual work |
| --- | --- | --- |
| `standard` (default) | `gemini-4-hydrogen`, `high` | Investigation, diagnosis, scripts and medium-sized changes |
| `deep` | `gemini-4-neon`, `xhigh` | Multi-file engineering, architecture and difficult root causes |
| `fast` | `gemini-3.8-flash`, `low` | Quick lookups and simple editing |

For read-only investigations, group related checks on the same host into a few scripts. Report the observations and remaining gaps without spending the whole session opening files individually.

## Installation and diagnosis

1. Use `open_session({ engine: "exec", input: { shell: "agy --version; agy models" } })` to check the local installation and its options.
2. Check the bridge end to end with `open_session({ engine: "agy", workspace: "ws-summon-home", work_summary: "Check the Antigravity (AGY) bridge", input: { text: "Reply only OK. Do not modify any files.", tier: "fast" } })`.
3. For `authentication required`, ask the user to run `agy` interactively in a terminal once to sign in.
4. When upstream flags or the `stream-json` protocol change, use `read` and `save_file` with `{ kind: "engine", id: "agy" }` to update `bridge.mjs` and its guide.

[Antigravity headless CLI](https://antigravity.google/docs/cli/headless)
