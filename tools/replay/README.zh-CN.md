[English](README.md)

# Summon Bot 端到端回放

完成功能或修复后，从选测指南查找对应的目标、平台和案例。[按改动选择回放](TEST_SELECTION.zh-CN.md)

在专用的一次性 Linux 运行机上使用 Node 24、锁定的 npm 依赖和 Docker。驱动器用合成用户凭据协商网关协议，订阅事件流，通过群消息 HTTP API 发言，再从群消息、投递、调用、会话和用量 API 读回结果。产品模型 SDK 实际发送 OpenAI Chat Completions 流式请求，ExecRunner 启动脚本 Codex 引擎。Pi 案例使用产品内置的 Pi 运行时。

```sh
npm ci --ignore-scripts
npm run summon:replay -- --list
npm run summon:replay -- --check
npm run summon:replay -- --case report-lookup --mode scripted
npm run summon:replay -- --suite release
npm run summon:replay -- --suite proactive
npm run summon:replay -- --suite background
npm run summon:replay -- --suite all
npm run summon:replay -- --case report-lookup --fault missing-receipt-body
```

开发机可直接列出和检查剧本。执行回放时，启动器从指定的源码目录构建镜像，在容器中分别运行驱动器和低权限网关进程，每例分配短期凭据、独立用户目录、工作区和 SQLite 数据库。镜像只读，临时数据写入 tmpfs，全回放期间只开放回环通信。只有驱动器能读取剧本目录。恢复案例在本例内复用磁盘数据。桌面正式实例和客户端出包沿用各自流程。

## 案例与判定

隔离网关允许声明的 Codex 桥在本例工作区中启动。其他子进程请求会在启动前被记录并拒绝。两种模式都从产品 API 核对模型应答、公开发言的调用、Pi 文件读取和权限错误。

| 案例 | 实际观察 |
| --- | --- |
| report-lookup | Summon 和显式加入的专员各自快读同一条用户消息，只有 Summon 公开回复。Codex 接到一次只读派工，群目录和项目目录均标记为只读，未指定的沙箱参数保持为空。主控从模型请求里与该调用关联的终态回执提取编号，在原群交付一次。 |
| report-reverse | 两个工作区和调用均进入等待，先释放南区，南区交付后才释放北区。重连及重发后两群各有一份正确结果。 |
| report-retry | 等待时和完成后以原 clientId 重发，核对消息和用户调用 ID 相同，引擎仅启动一次。 |
| engine-refusal | 引擎按协议发回失败终态，主控从回执读出拒绝原因并告知群内用户。 |
| permission-denied | Bot 尝试写只读项目，平台拒绝。用户 API 回读原文件，检查是否出现额外工作会话。 |
| report-recovery | 终态回执已经保存并抵达模型时暂扣模型应答，强制终止网关。新网关从同一数据库取回原回执，最终仅交付一次。 |
| pi-lookup | Pi 用产品的 read 工具读取合成工作区文件，从该工具结果提取编号，主控再从真实 Pi 回执提取编号。 |
| engine-input | 引擎请求补充查询范围。用户通过会话 API 作答，只有脚本进程从标准输入收到匹配的问题 ID、回答调用 ID 和正文才返回结果。 |

YAML 中每个任务分别定义用户动作、各成员快读决策、工具或派工、外部应答和公开结果断言。案例可继承，按键合并对象并整体替换数组。步骤依据已观察到的状态释放结果。判定器检查全部案例群中的错投或重复交付，核对归属、权限、来源消息和调用，并等待投递处理及等待项收敛。正文丢失对照在脚本模型收到 HTTP 请求前移除匹配回执的输出，单独运行预期退出 1，定位为 `capture_missing`。

## 主动协助与后台回放

`release` 在原有 8 例和目标换版、案例归档、主群简报之外，还检查单主控重启、共用项目的群归档恢复、专员跨群复用与会话隔离。还会运行工作者分页，以及下列双工作区用例。完整列表见[集合定义](cases/suites.yaml)。`proactive` 包含下表前 7 例。`background` 包含反思、观察、整理 3 例。手动触发 GitHub Actions 时，`selection` 可填集合名或单例名。发布集合另有回执正文丢失的反向对照。

集合 `all` 从案例目录自动选取所有支持脚本模式的用例，各执行一次。CI 另跑回执正文丢失的反向对照，不调用真实模型。

| 案例 | 判定依据 |
| --- | --- |
| `goal-revisions` | 同值更新保持阶段锁，改范围换锁，旧卡、无版本提交和普通恢复被拒，两端并发只批准一次。 |
| `case-memory` | 归档能追溯用户原话、纠正和终版约束。交付本身不证明用户满意，邻群查不到该案例。 |
| `worker-pages` | 首轮和续接都核对显式指定的只读沙箱参数、全部 18 条原话的顺序、首条来源和第 6 条更正正文。工作会话用自己的凭据分页读取第 3 条消息和第 13 份文件的正文标记。显式携带旧版本的续接被拒绝。 |
| `mandate-lifecycle` | 草案未授权，确认和恢复拒绝旧版本。重启后仍不能复活已撤销的授权。 |
| `return-digest` | 输入时让行，两群成果只汇成一张主群卡。发送后仍待展示，展示重报幂等，旧版上报不能消掉新版。此处由脚本模拟客户端上报。 |
| `reflection-cycle` | 真实用户消息序号支撑更正，缺来源的指令降级。关闭时零反思，影子模式只记判断，重启复扫去重。正式模式区分同群两条建议的稍后、拒绝、采纳与重复采纳，逐次核对反思与用量记录。 |
| `constraint-reset` | 清空约束及重复清空只换版一次。完成时任务与归档都应为空，原始请求仍可追溯。 |
| `observer-routing` | 只有目标任务收到群观察器从引擎进展读出的编号，作用域按群会话和用量核对。 |
| `dreamer-routing` | 跨过历史水位后，整理请求只含本群历史前缀，能用群短编号关联，知识文件可回读。 |

`workspace-docs` 检查多项目挂载顺序、只读项目复制到群文档、反向写入被拒、卸载后文档索引及正文读取。`write-dispatch` 与 `report-lookup` 都检查项目工作目录、群目录、挂载权限和真实回执。只有可写派工会把群目录加入 `extra_dirs`，只读派工不得附加任何可写目录。

启动与绑模型时，框架只对符合产品探测协议的四格色图做本地应答。它们记录为 `fixture.vision`，不计作真实视觉能力、业务问答或付费调用。普通主对话仍必须命中脚本。群观察、群整理、主动快读与反思各自匹配请求结构。阶段放行消歧默认拒绝，需正向放行时由专门剧本提供证据。

主动发现与反思共用模型连接。回放按请求类型分别检查发现批次及证据目录、反思问题及类型，并按各自用途核对用量记录。

群修订与归档、工作案例归档、约束清空、工作者分页、群整理与反思等脚本回放在写入模拟历史前通过 `controls.pauseChatBots()` 暂停本例的聊天 Bot，避免无人应答时的群主兜底改变历史。消息、任务、引擎和后台处理仍通过产品路径运行。

只有声明 `modes: [scripted]` 和 `drive_idle: true` 的 procedure 能用 `finalizeIdleRoom(alias)` 与 `scanAttention(deltaMs)`。前者让产品整理当前空闲群的已存消息，后者推进调度检查时间并等待当次反思完成。数据库、宿主时钟和系统定时器照常运行。七天静默、到期承诺和前台抢占仍有独立的验证条件。

## 自定义业务剧本

成员、消息或交互卡等场景可在 YAML 中声明 `kind: procedure`、`procedure: <名称>` 和 `rooms`。一次性容器只在驱动进程加载 `tools/replay/procedures/<名称>.mjs`，每个案例独立加载。模块导出 `async execute(run, controls)`。通过 `run.rooms[别名].id/roomWorkspaceId/workspaceId/path` 和 `run.bots.lead` 取现场真实值。`run.api.get(path)`、`post(path, body)`、`request(path, method, body)` 返回成功应答；`controls.http(method, path, body?)` 返回含 status、body 和 headers 对象的结果，可核对预期错误。路径从 `/api` 后写起。

每例至少用一次 `controls.expect(label, condition, evidence?)` 核对业务结果，报告保留断言和证据。`controls.until(label, asyncProbe)` 支持在事件唤醒后读回产品状态，`controls.reconnect()` 重连用户流，`controls.restart()` 用相同数据库重启网关。用量和外部进程约束在所有剧本上生效。

可选的 `scriptModel(run, {bot, purpose, request, signal})` 接收真实 SDK 请求。可返回 `{text}`、`protocol.mjs` 的 `tool(name, args, request)`、`{httpStatus, body}` 或 `{frames: [{delta, finish_reason?, usage?}], end: 'done' | 'eof' | 'disconnect'}`。返回 undefined 时，未指定的快读会逐条静默，后台用途得到脚本应答，未编排的主对话报错。外部引擎可用 `scriptEngine(run, {start, input, startCall, worker, signal})` 根据实际协议输入返回事件数组。

YAML 可通过 `bots: {curator: {name, public_duty, instructions}}` 建立专员，再以 `rooms.<别名>.members: [lead, curator]` 指定成员。脚本从 `run.bots.curator` 读取实际 ID，可用 `--bot curator` 选择该专员。省略 members 时只加入用户和 Summon。自动创建的可写群工作区使用 `roomWorkspaceId`，通过 `attached_workspaces` 挂载的项目保留 `workspaceId` 和读写权限。用 `modes: [live-bot]` 约束只能实评的剧本。前提不足时调用 `controls.incomplete(reason)`，退出码为 2。

### 真实 Web、Hub 和节点

在 procedure YAML 声明 `components: [web, hub]`，仅需 Web 时写 `[web]`。这些组件以独立低权限进程在一次性容器内启动，使用回环 URL 和合成凭据。每个声明的组件必须实际启动。用 `await controls.startHub()` 取得 `{url, invite}`，用 `await controls.startWeb()` 取得 `{url, accessToken, api, rooms, bots}`，在 Web 自身的公开 HTTP API 上登录或配对。返回的 api 是该节点的网关客户端，可用于读回原始业务效果。

`stopWeb()` 和后续 `startWeb()` 保持同一端口和节点身份，停机后可传 `{rotateToken:true}` 轮换合成 Web 令牌。`startWeb({node:'peer'})` 创建独立网关、工作区、数据库和 Web 连接，`stopWeb('peer')` 令该节点从 Hub 掉线。调用 `dropNextHookAck('peer')` 后，节点下一次成功消费事件时，它准备发回的确认会在 WebSocket 发送前丢失并断线。日志记录真实 deliveryId，尚未命中时案例为未完成。`startWeb({gameExports:[{id,room,title}]})` 可发布该房间合成工作区的有效游戏目录；支持在 YAML 中声明嵌套素材路径。

## 单 Bot 真实模型

用 `SUMMON_REPLAY_CONNECTIONS` 指向私有 JSON 配置文件，每个顶层键代表可选的连接 ID。例如 `evaluation` 可配置为 `{"baseUrl":"https://provider.example/v1","model":"chosen-model","apiKeyEnv":"REPLAY_EVAL_KEY"}`，密钥在启动器环境中提供。选择支持 OpenAI Chat Completions 的 HTTPS 地址，显式指定调用次数、token 和时间预算。

```sh
npm run summon:replay -- --case report-lookup --mode live-bot --bot lead --purposes fast_read,conversation --connection evaluation --max-calls 8 --max-tokens 80000 --timeout 120
```

产品 SDK 使用所选连接，通过独立的 TCP 转发进程与指定供应商建立 TLS 连接。未选中的用途仍走脚本连接。每次供应商 HTTP 请求发送前，驱动器核对用量账本里的 Bot、用途、连接和剩余预算。报告列出 API 可见的请求状态、用量、工具调用及公开发言。指定用途缺少成功的供应商应答时，结果为未完成。token 按已报告用量计数，已发出的并发请求可能稍后计入。金额硬上限由供应商侧独立配额控制。恢复案例在真实主控模式下暂扣供应商连接，待平台已保存终态且下一次真实请求进入账本后再重启。

后台实评通过 `--bot global` 每次选一个用途。`task_observer` 与 `room_dream` 共用产品观察器配置，框架按实际主体分离另外一路。`reflection` 使用独立绑定。放行前必须匹配主体、用途、连接、运行、会话、群和唯一待处理账本记录。缺失记录会阻止真实请求。仅声明脚本模式的案例不能切换到实评。

## 按改动选择目标

`npm run summon:replay -- --plan --targets 06.03,08.03 --neighbors 08.02` 输出只读计划。目标编号来自 `selection-index.json`。相邻编号必须属于直接目标所在领域的一级条件，调用方根据实际改动选择；报告列出选择理由。可用 `--platform android`、`--variant <名称>` 限定变体。用 `--plan --changed` 查看暂存、工作区和未跟踪路径，PR 用 `--plan --base <基准> --head <候选>`，发版用 `--plan --from-release <旧版> --head <候选>`。改名的旧新路径都会参与。路径仅提供候选，普通说明文档可只做轻检。

脚本作者在 `coverage.json` 中以目标编号为键登记变体数组。可执行条目包含 `case`、`evidence`，可附 `mode`、`variant`、`platform`、`subject` 和 `purposes`。专项条目可写 `prerequisites` 和 `instructions`。计划输出去重的 `commands[].argv` 和各目标的前提、缺口。真实判断须显式指定模式、主体、用途、连接和预算才产生运行参数。计划本身只读，零次真实推理。所请求的目标存在缺口时退出 2；可用的其他条目仍会列出。实际执行时，启动器逐例核对报告，容器在写出报告前崩溃会退出 2。

单例执行也会核对平台和已登记变体。若单独选择负变体，命令还须带上该变体登记的故障参数；原有 `--case report-lookup --fault missing-receipt-body` 可直接使用。结果中的 `requested` 记录选择，`components`、`platform`、`variant` 和 `applied_fault` 列出实际启动与生效情况。

### 业务覆盖账与独立实跑

180 个编号包括 117 项程序行为、28 项真实判断、32 项组件和 3 项第三方专项。用 `--plan --scenarios R06,R08` 或 `--plan --scenarios all` 按历史场景展开计划。[历史场景选测](TEST_SELECTION.zh-CN.md#主动协助的历史场景)

每个变体写明操作与可观察的通过依据，有脚本时另列案例名。根据改动选编号并生成只读计划。仅在用户明确要求验证时，才在一次性运行机上执行计划中选定的命令。[业务覆盖账](coverage.json)

| `readiness` | 从哪里继续 |
| --- | --- |
| `script-written` | 用 `case` 执行，按 `evidence` 对照产物。 |
| `recipe-defined` | 已列出现场和判据，仍需将动作接入剧本。 |
| `infrastructure-pending` | `prerequisites` 列出该变体所缺的驱动或观察条件。 |
| `evaluation-designed` | 正反现场、所选 Bot、用途与评判依据已登记。真实评估另需该用途的连接及预算。 |
| `dedicated-environment` | 按指定客户端、设备、发行环境或供应商的前提执行专项步骤。 |

下表按当前目录的目标编号统计。56 个编号有直接脚本断言，多个编号可复用同一案例。新增条目只记准备情况。历史结果仅适用于当时的提交。截至脚本提交 `35150d7`，独立验收按批运行。44 个有直接可执行断言的编号中，43 项达到判据，03.05 保留产品失败。各变体的 `lastRun` 指向实际送验的提交。

| 目标类型 | 有可执行断言 | 已设计，待接入脚本 | 需补驱动 | 需实评判断 | 需专项环境 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 程序行为（117） | 45 | 60 | 12 | 0 | 0 |
| 角色或后台判断（28） | 0 | 0 | 0 | 28 | 0 |
| 真实组件（32） | 11 | 0 | 2 | 0 | 19 |
| 第三方（3） | 0 | 0 | 0 | 0 | 3 |

`lastRun` 记录独立验收使用的提交、结论和实跑链接。`behavior-failed` 保留首个业务断言的实际失败。例如，03.05 在地点卡与时段卡同时待答时返回了 200，待答数从两张降成一张。框架按原判据报错，验收记录保留了复现条件。[03.05 独立实跑](https://github.com/buyun00/Summon-Bot/actions/runs/46805247771)

核对后台用途路由时，单独执行 `--case observer-routing --mode scripted` 或 `--case dreamer-routing --mode scripted`。更新后的脚本对应 21.07、21.08。旧版实跑记录在 15.05 和 15.06 的 `routingCheck.lastRun`。真实任务进展与真实群历史分别触发各自的脚本连接，角色判断质量仍需单独实评。[两种后台用途的实跑](https://github.com/buyun00/Summon-Bot/actions/runs/46807638694)

05.04 的顺序与交错对照在各工具的首帧给出完整名称及调用 ID，续帧传递参数。05.05 的断流发生在参数尚未完整时，原运行实际挂起，回执、写调用与文件数均为零。通过用户重试入口恢复原运行后，只留下一个完整写调用和一个第一版文件。[顺序与交错对照](https://github.com/buyun00/Summon-Bot/actions/runs/46808300411) · [断流与重试](https://github.com/buyun00/Summon-Bot/actions/runs/46808910500)

## 退出码和 CI

`metrics` 单列视觉预检、建立用量基线前的脚本请求、引擎启动和 procedure 断言次数。`by_purpose` 按实际用途统计基线后的脚本请求、真实 HTTP 放行、用量行数和成功次数。主动快读 `pulse_glance` 与普通快读 `fast_read` 共用连接，分别计数。`reported_tokens` 只累加账本已报值，没有数值时为 null。`usage_write_failures` 记录网关是否报告过用量写入失败。脚本返回的 token 仅用于检查计量流程。失败时保留首错，能读取账本时另取当时用量。

退出 0 表示选中至少一例且必经阶段全部通过。退出 1 表示业务失败。退出 2 表示结论不完整、剧本错误、用途未覆盖或运行环境故障。批量出现 1 和 2 时返回 1。每例输出一行 JSON，含首个失败条件、末次观测、相对时间和真实对象 ID。单独重跑案例即可沿用户消息、供应商工具调用、引擎调用、会话、回执和群交付定位。

GitHub Actions 的 **End-to-end replay** 在 `main` 收到运行时代码、内置资源、回放工具或 `release.json` 变更时，自动执行 `selection: release`（确定性集合加正文丢失对照，真实模型调用为 0）；同时也支持手动 `workflow_dispatch` 选例以及通过 `workflow_call` 在调用方同一提交上复用。所有分支推送和 PR 还会在 **Source and docs checks** 中并行运行源码文档检查与独立的 Node 契约测试任务。后者检查回放定义并运行 `tools/contracts/*.test.mjs`，包含 SuperBot 多目标分发、提案授权、临时关注、派工去重和目标版本送达确认。
