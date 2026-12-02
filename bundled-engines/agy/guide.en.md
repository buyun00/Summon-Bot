English | [简体中文](guide.md)

# Antigravity (AGY) work engine

The executable is `agy`. Typical locations are `%LOCALAPPDATA%\agy\bin\agy.exe` and `%LOCALAPPDATA%\Microsoft\WinGet\Links\agy.exe` on Windows, and `~/.local/bin/agy` or `/usr/local/bin/agy` on macOS and Linux.

`bridge.mjs` drives `agy --input-format stream-json --output-format stream-json --dangerously-skip-permissions --disable-slash-commands` over bidirectional NDJSON, streams tool progress and resumes with `--conversation`. During a run, `steer` interrupts the current turn by default and continues with the new instructions. Pass `interrupt:false` to queue the input.

Use the AGY entry's current `tiers` in `work_engines` to choose `standard` (default), `deep` or `fast`. The bridge builds CLI arguments from the dispatched model and reasoning level. If no model was supplied, it uses `SUMMON_AGY_DEFAULT_MODEL`, then `gemini-4-hydrogen-high` if that variable is unset. Tiers can be changed in Settings → Models. `agy models` lists the locally visible catalog. A catalog marked `source:"preset"` contains presets.

`quota.mjs` reads `cli-status-snapshot.json` from the local `antigravity-usage-monitor` plugin. Report the five-hour and weekly balances and reset times from the last snapshot, checking `checkedAt` and `stale` when present. Without official snapshot data there is no quota to report.

For read-only diagnosis, group related checks on the same host into a few scripts. Report what you observed and what still needs checking.

## Installation and diagnosis

1. Use `open_session({ engine: "exec", access: "read", work_summary: "检查 AGY 版本和模型目录", input: { shell: "agy --version; agy models" } })` to inspect the local CLI version and the models it can list.
2. Use `open_session({ engine: "agy", workspace: "ws-summon-home", access: "read", work_summary: "验证 AGY 桥接连通性", input: { text: "只回复 OK，不修改任何文件。", tier: "fast" } })` to check the bridge. An actual `OK` response confirms this run can perform inference.
3. For `authentication required`, ask the user to run `agy` interactively in a terminal and sign in.
4. If upstream flags or the `stream-json` protocol change, use `read` to inspect `bridge.mjs` for engine `agy`. A room specialist reports the engine ID and the failing command or protocol symptom to the platform maintenance lead or the user for bridge and guide maintenance.

[Antigravity headless CLI](https://antigravity.google/docs/cli/headless)
