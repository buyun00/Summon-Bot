[English](EGGBOT.md) | 简体中文

# 内置角色与团队管理（Summon 统筹接管原 EggBot 职责）

同一句“把视频制作流程定下来，下次沿用”，在三个群里可能需要三种回应。有的群缺少长期负责人，有的群可以请团队里已有的专员加入，有的群里专员已经在做。早期版本把找人、建岗位交给了独立的 EggBot；现在这些团队管理职责已统一由正在与用户交谈的 **Summon（SuperBot，`group-lead`）** 通过可并行的 `team_management` 工作对话直接承接，不再向新群自动注入第二个统筹成员。[角色定义](../capabilities/bot-management/roles.mjs) · [成员服务](../capabilities/bot-management/service.mjs) · [群生命周期](../capabilities/chatroom/room-lifecycle.mjs)

## 群里的成员从哪里来

| 内置角色 | 谁承担 | 在群里的责任 |
| --- | --- | --- |
| `group-lead` | 常驻主控 Summon（SuperBot） | 与用户直接沟通、区分讨论与执行授权、统筹多目标与交付；同时在独立可恢复的 `team_management` 工作对话中查团队目录、复用已有专员或建立长期岗位、维护专员技能/脚本与全局经验，并在系统维护群负责本机工作引擎维护。 |
| `default` | 按需要创建的专职成员 | 将稳定专业能力写入 `public_duty` 与个人指令，积累个人经验与技能，对承接的工作负责；拥有独立关注登记（`register_watch`）与绕过提案者直接提出异议（`object_decision`）的权利。 |
| `eggbot`（历史保留） | 存量实例中的既有 EggBot 记录 | 新安装与新建群不再自动创建或注入独立 EggBot；已有实例保留其历史消息原作者身份与归档记录，避免破坏既有对话轨迹，团队反思与建议卡片统一转由 Summon 承接。 |

不同群可以复用同一位专员，也可以各有自己的专员。群对话分别保存，Bot 的长期身份与资料随成员保留，跨项目复用时不会把旧项目的仓库路径或数值规则自动带进新项目。[预置成员与四层隔离](../capabilities/bot-management/service.mjs) · [建群逻辑](../capabilities/chatroom/room-lifecycle.mjs)

## 四层信息隔离与专员跨项目复用

为防止跨项目复用专员时互相污染，成员上下文严格分为四层：

1. **长期专业身份**：岗位职责、核心方法论与用户明确写下的长期红线，随成员保留。
2. **个人经验**：成员在 `skills/` 与 `.local/memory/` 中沉淀的个人技能与通用经验；Summon 作为统筹者可直接交接写入专员的 `skills/`、`scripts/` 与 `.local/memory/`。
3. **项目绑定资料与规矩**：项目代码路径、产品规则、项目活规矩板（`memory/rooms/<shortKey>.md`）与 `knowledge/projects/<slug>/` 绑定到项目与群；当旧专员指令中夹带其他项目的路径或单仓排他条款时，运行时自动隔离标记，不再跨群误套。
4. **临时关注点与独立关注项**：Summon 可通过 `manage_field(action:"set_temporary_focus")` 为群内成员下发带独立版本号的临时关注点，随 `state_diff` 增量送达并在事项结束时显式清除，不影响该专员在其他群的工作；专员可通过 `register_watch` 保留自己关注的信号，召集人不能清除专员自登记的关注项或关闭其独立异议通道。[身份组装](../bot/src/agent/system-prompt.mjs) · [动态关注与异议入口](../capabilities/platform/field-actions.mjs)

## 同一个需求的三种预期行为

同一句关于“把视频制作流程定下来”的请求，在可用人员和是否已有负责人不同时，预期行为分成三种情况：

| 分支 | 用户再次提到视频制作流程时 | 应当观察到什么 |
| --- | --- | --- |
| G01-A | 群内外都没有视频负责人 | Summon 查团队目录，建立一个合适的长期岗位，邀入原群并交接第一项具体工作。 |
| G01-B | 团队目录里已有一位群外视频专员 | Summon 邀请那位专员入群，保留同一个成员 ID（自动隔离旧项目专属路径），交接工作。 |
| G01-D | 群内的视频专员已经明确接手 | 不重复建岗或重复邀请，成员名单维持原状，仅在发现方案分歧或方向风险时提出独立判断。 |

[系统总体架构](ARCHITECTURE.zh-CN.md) · [模型路由与执行连接](MODEL_CONNECTIONS.zh-CN.md)
