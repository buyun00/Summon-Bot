[English](TEST_SELECTION.md)

# 按改动选择回放

如果这次功能改错了，用户或下游调用方会看到什么差异？用这个差异在选测索引中找目标编号，再读覆盖账里该编号的 `evidence`，选择能实际观察到差异的案例。普通程序改动默认使用脚本连接，真实推理为 0。[选测索引](selection-index.json) · [业务覆盖账](coverage.json)

## 首次使用

如果当前工作树尚未安装依赖，先在仓库根目录使用 Node.js 24 安装锁定的 npm 依赖。

```sh
npm ci --ignore-scripts
```

安装后可在本机生成只读选测计划。实际执行所选回放时，使用配备 Docker 的一次性 Linux 运行机。

## 从改动找到案例

1. **确定改动范围。** 在仓库根目录用 `npm run summon:replay -- --plan --changed` 查看暂存、未暂存和新增文件的候选编号。已提交的功能分支用 `--plan --base origin/main --head HEAD`，发版用 `--plan --from-release <上次发布标签> --head HEAD`。这些命令只读。文件提示为 `needs-classification` 时，根据实际调用方和行为手动选编号。
2. **选直接目标。** 对照修改前后应该出现的结果，将编号传给 `--plan --targets`。纯说明、链接或格式修改可止于轻检。Bot 运行时加载的提示词和技能文档按实际职责选测。
3. **按条件补下游场景。** 如果接口字段、权限、幂等键、事件顺序或持久化格式也改变，查看计划的 `conditional_neighbors`。只有消费方确实依赖这次变化时，才用 `--neighbors` 加入对应编号。客户端改动可用 `--platform` 限定端别，有区分度的正反场景可用 `--variant` 限定已登记变体。

**例一，修改文件修订冲突处理。** 选 `10.04`。它对应 `file-revision`，能观察到旧修订写入返回 409、获胜版本仍可读、原引用仍指向历史内容。

```sh
npm run summon:replay -- --plan --targets 10.04
```

**例二，修改 Relay 补送，并调整节点接收事件时使用的幂等键。** 选 `17.06` 观察确认丢失后的补送与最终消息数，再加 `11.03` 核对同一入口去重、不同入口各自受理。若修改只涉及 Relay 确认，选 `17.06` 即可。

```sh
npm run summon:replay -- --plan --targets 17.06 --neighbors 11.03
```

## 主动协助的历史场景

[主动协助方案第 8 节](../../docs/PROACTIVE_ASSISTANCE.zh-CN.md) 的 R01–R17 可以直接选测。场景描述一项用户体验，目标编号对应可以独立观察的行为。以下命令都只生成计划。

```sh
npm run summon:replay -- --plan --scenarios R06,R08
npm run summon:replay -- --plan --scenarios R10,R14 --platform ios
npm run summon:replay -- --plan --scenarios all
npm run summon:replay -- --plan --targets 21.01,21.02,21.05
```

先看 `scenarios[]` 的 `name`、直接判错条件 `reject` 和关联 `targets`。`cases` 列出能生成执行命令的案例，`gaps` 列出仍缺脚本、驱动、授权配置或设备的编号。用 `targets[].variants[]` 查具体原因。多个场景共用的命令在 `commands` 中只出现一次。只读计划有缺口时会退出 2。即使所有命令就绪，也要等实际观察后才能作出结论。

| 想看什么 | 选择与证据 |
| --- | --- |
| 长任务、短问答、长期记录 | R01–R06。纸上前线看改口和交接，迷宫看能否取得摘要外原件，雪线看沉默时是否继续。R04 对照批准、问进度和沉默。openGym 看小查询与每日职责能否分开。TeslaMate 先核对重复投递和反馈来源，再用留出的下一日观察播报。 |
| 新模型发布和自主选题 | R07、R16。分别记被动回答 L1、关联用户需求 L2、履行已有承诺 L3、发现新目标 L4、在授权内选题并交付评估 L5。只改可用性、收益或授权中的一项，另做无指定题目的对照。条件不足时停止可得正确结果。 |
| 无消息思考、重启和资源竞争 | R08、R09、R12。21.06 看关闭、影子与正式反思及重复扫描。七天静默、十四天到期、百次复查、资源回收仍分别看 21.10、21.11 与关联目标。 |
| 主群简报与展示 | R10、R14。21.05 观察服务端消费版本的条件。实际输入信号丢失、列表折叠、受限可见和重连另选 23.01 的目标端。 |
| 来源、例外和预测纠错 | R11、R13、R17。21.02 和 21.06 核对状态变化。22.06 需留出后续任务，检查是否真正改变决策。 |
| 阶段锁与撤回 | R15。21.01 覆盖卡片确认竞争，21.03 覆盖旧会话续接。文字消歧与在途停止还需 21.12 和 07.07。 |

历史评测只提供截点前当时可见的原话、授权、材料和资源状态。隐藏后续总结与最终答案，独立重置各分支。剧本指定的模型回答只用于验证平台行为。真实判断另按 22.01–22.06 登记的用途与预算评估，保留本次未覆盖的条件。

## 从变更路径追到行为

`changes.files` 只提示候选。与历史场景关联的路径会列出 `scenarios`，按需用 `--scenarios` 展开。`--targets` 选择本次要观察的行为，`--neighbors` 只在对应条件成立时加入下游目标。源码提示和案例来源各有归属。[路径规则](changed.mjs) · [案例来源](scenarios.mjs) · [目标与条件](selection-index.json)

| 变更位置 | 对应的直接候选与选择条件 |
| --- | --- |
| `cognition-store.mjs`、`cognition-resolver.mjs`、`session-work.mjs` | 工作案例和清空约束选 21.02、21.13，工作者回查选 21.03，授权或预测反馈选 21.04、21.06。 |
| `attention-scheduler.mjs`、`reflection-runtime.mjs`、`activation-nerves.mjs` | 简报与展示选 21.05、23.01，反思与空闲边界选 21.06、21.10，前台抢占选 21.11。 |
| `capabilities/gateway/api.mjs`、`capabilities/chatroom/service.mjs`、`capabilities/platform/tasks.mjs` | 从关闭入口跟到房间消息 03.09、等待任务 06.05。显示优先级或活动提示也变了，再选 18.04 或 18.09。 |
| `capabilities/gateway/index.mjs`、`capabilities/platform/host-settings.mjs`、`bot/src/runtime/session-input.mjs` | 网关启动清单选 16.04，宿主开始或恢复引导选 01.03/01.04，在途追加输入选 07.06。涉及安装交接或重启恢复时，分别补 19.08、08.06。 |
| `capabilities/platform/webhooks.mjs`、`capabilities/platform/delivery.mjs`、`bot/src/storage/inbox.mjs` | Webhook 入口和去重选 11.01–11.04，唤醒订阅与到期补发选 11.05–11.08，Bot 快读收件选 04.01–04.03。 |
| `bundled-engines/<id>/guide.md` | 维护群实际读取此文件，选 01.06。引擎启动参数也改了再选 07.01，可用性或受理行为也改了再选 07.04。只改译文按文档轻检。 |
| `procedures/relay-http.mjs`、`procedures/room-inputs.mjs` | 通过直接导入者及其 YAML 找到行为目标。前者涉及 17.01–17.06，后者随实际例程涉及成员、流式文件、Pi、Web 或 Relay。 |
| `cases/observer-routing.yaml`、`cases/dreamer-routing.yaml`、`procedures/background-routing.mjs` | 两个 YAML 分别提示 21.07 与 15.05、21.08 与 15.06，共用例程提示全部四项。`routingCheck.case` 下的脚本观察用途路由。模型实际如何告警或整理仍需独立选取真实评估。 |

## 已登记、尚未执行的场景

在覆盖账按“编号 + `variant` + `platform`”查找。`recipe-defined` 需要对应例程，`dedicated-environment` 需要所列客户端或专项环境，`infrastructure-pending` 仍缺所列环境能力。下表的变体没有可执行命令。已有命名案例的历史结果归其原有断言。[业务覆盖账](coverage.json)

| 行为与变体 | 选择端别及可观察的结果 |
| --- | --- |
| 16.04 · `bootstrap-build-stamp` | `web`。协议匹配且未更新时，首次握手建立基线。同版本的已装 buildId 改变时，分别看 bootstrap 值、一次重载和恢复后的原群草稿。 |
| 03.09 / 06.05 · `awaiting-reply-dismiss`、`awaiting-reply-clear` | 从等价初态分别调用关闭及等待任务 clear。回读消息、被排除的结构化卡、两个等待任务和对照群，核对计数与通知收件人。专用关闭可重复，第二次计数为零。 |
| 18.04 / 18.09 · `awaiting-reply-indicator` | `web`、`windows-tauri`、`macos-tauri`、`ios` 或 `android`。18.04 看自由追问、结构化卡和执行请求的优先级。18.09 看任务及输入框的等待提示，并在刷新后区分恢复与移除的任务。 |
| 18.01 · `inline-reply-and-task-anchor` | 同上五端分别选。从消息菜单回复第二条同文消息，再关联任务。两种引用各自可取消。发送后确认两端读到同一个新消息 ID，并将持久消息中的两种锚点与请求的 `reply_to`、`task_id` 对照。服务端字段也变了才加 03.03，`address-by-id` 直接构造引用。 |
| 17.01 · `default-hub-entry` / 18.05 · `connection-storage-identity` | 17.01 的 `web`、`relay`、`ios`、`android` 在合成请求边界观察空地址登录、注册和自建地址。18.05 的 `web` 观察连接器地址及节点 ID，`ios` / `android` 读取已保存配置与自建配置的原存储键、节点和群草稿。默认 origin 由 `SUMMON_HUB_URL` 注入。 |
| 18.03 · `native-drop-reference-or-upload` | `windows-tauri` 或 `macos-tauri`。系统拖入会话后，工作区内文件成为 `workspace_file`，外部文件成为附件。核对接收端从消息打开的来源，并用落在侧栏的拖放对照草稿。 |
| 19.02 · `retained-version-downloads` | `release`。后继 B 缺一端时 Latest 仍指向 A，齐三端后指向 B。检查 0.8.5 起的 A 卡片、三个固定 tag 清单、各自主安装包和过时草稿 D 的清理。下载端的版本 URL 也变了再选 19.01。 |
| 19.01 · `local-vs-github-build` | `web`、`windows-x64-tauri`、`macos-arm64-tauri`、`android`。比 build、再比数字版本，全同取本机。Web 只有显式 `?local=1` 要求零远端查询。普通本机单平台清单遇到更新的远端版本返回 404，要和原生客户端最终采用的 URL 对照。 |
| 19.04 · `external-group-status` / `public-join-entry` | 前者选 `ios-testflight`，按同一 build ID 分开读取内部可用、外部组关联与审核状态。后者选 `web` 或 `ios`，对照 `release.json` 的 `testflightUrl`、网页加入链接及 iOS 需更新提示的目的地。实际安装另有观察点。 |

例如，以下只读计划将 Windows 桌面的双引用设计与同一编号的其他场景区分开。仅在用户明确要求验证时执行计划给出的案例。

```sh
npm run summon:replay -- --plan --targets 18.01 --platform windows-tauri --variant inline-reply-and-task-anchor
```

## 根据计划决定是否实跑

| 要验证的变化 | 选择方式 |
| --- | --- |
| 程序行为、数据或工具协议 | 选 `scripted`，用真实用户 API、工作会话或可见结果判断。 |
| Web、Relay 或具体客户端 | 选受影响的平台。Web 与 Relay 可用隔离组件。原生端、安装和推送的专项按条目所列设备与环境执行。 |
| Bot 或后台模型的判断 | 选具体 Bot、用途和有区分度的正反场景。真实评估须有明确授权、连接和预算。只验证用途路由时可用条目中的脚本诊断。 |
| 第三方模型或工作引擎兼容性 | 按专项条目的提供方、协议或引擎版本及前提执行，结论限定在实际使用的依赖。 |

用户只要求制作功能时，选出目标即可。已要求实跑时，在一次性隔离运行机上执行计划的 `commands[].argv`，将整组参数接到 `npm run summon:replay --` 后，保留平台、变体和故障参数。例如上面的文件修订计划会给出 `--case file-revision --mode scripted`。[运行环境与结果说明](README.zh-CN.md)

计划退出 2 时，先看 `changes.files` 中有无待归类的路径，再看 `targets[].variants[].status` 是否提示缺脚本、驱动或专用环境。新行为尚无编号或断言时，说明缺什么即可。

实跑后按本次结果汇报。故障对照核对计划中的 `expected_exit` 和 `expected_error`。普通案例的业务断言失败时，保留原断言，记录实际结果。验收框架时发现的产品偏差单列，修复范围限于本次获准的工作。
