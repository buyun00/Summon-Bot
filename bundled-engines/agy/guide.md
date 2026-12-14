# Antigravity (AGY) 工作引擎维护指南

- 命令名：`agy`（Windows 下常见路径为 `%LOCALAPPDATA%\agy\bin\agy.exe` 或 `%LOCALAPPDATA%\Microsoft\WinGet\Links\agy.exe`；macOS/Linux 常见 `~/.local/bin/agy` 或 `/usr/local/bin/agy`）。

`bridge.mjs` 通过双向 NDJSON 驱动 `agy --input-format stream-json --output-format stream-json --dangerously-skip-permissions --disable-slash-commands`，实时上报工具进度，用 `--conversation` 续接。运行中普通 `steer` 会排队在当前轮结束后追加执行；若当前轮跑偏需立刻中断并原地改道，须传 `interrupt:true`。

按 `work_engines` 中 AGY 当前的 `tiers` 选 `standard`（默认）、`deep` 或 `fast`。桥接按派单的模型和思考深度生成 CLI 参数。未传模型时先取 `SUMMON_AGY_DEFAULT_MODEL`，也未设置时才用 `gemini-4-hydrogen-high`。可在「设置 → 模型」调整档位。`agy models` 提供本机可列出的目录，标为 `source:"preset"` 的目录是预设值。

`quota.mjs` 读取本机 `antigravity-usage-monitor` 同步的 `cli-status-snapshot.json`。按上次快照中的五小时和每周剩余额度、重置时间作答，查看 `checkedAt` 和 `stale`（如有）。没有官方快照数据时没有额度可报。

只读排障可把同一台机器上的相关检查合并为少量脚本，报告观察结果和仍待核实之处。

## 安装与排障

1. 用 `open_session({ engine: "exec", access: "read", work_summary: "检查 AGY 版本和模型目录", input: { shell: "agy --version; agy models" } })` 查看本机 CLI 版本和可列出的模型。
2. 用 `open_session({ engine: "agy", workspace: "ws-summon-home", access: "read", work_summary: "验证 AGY 桥接连通性", input: { text: "只回复 OK，不修改任何文件。", tier: "fast" } })` 检查桥接，以实际返回 `OK` 确认本次推理可用。
3. 若报 `authentication required`，请用户在终端交互运行 `agy` 完成登录。
4. 若上游参数或 `stream-json` 协议变化，可用 `read` 查看引擎 `agy` 的 `bridge.mjs`。群专员将引擎 ID、失败的命令或协议现象交给平台维护主控或用户，由其维护桥接与指南。

[Antigravity 无界面 CLI 文档](https://antigravity.google/docs/cli/headless)
