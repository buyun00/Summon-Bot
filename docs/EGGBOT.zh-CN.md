[English](EGGBOT.md) | 简体中文

# EggBot 与内置角色

同一句“把视频制作流程定下来，下次沿用”，在三个群里可能需要三种回应。有的群缺少长期负责人，有的群可以请团队里已有的专员加入，有的群里专员已经在做。EggBot 负责判断这种人员缺口。业务仍由群主控和相应专员推进。[角色定义](../capabilities/bot-management/roles.mjs#L8) · [EggBot 的岗位指令](../bundled-bots/eggbot/instructions.md)

## 群里的成员从哪里来

| 内置角色 | 谁承担 | 在群里的责任 |
| --- | --- | --- |
| `group-lead` | 常驻主控 Summon | 承接请求，分清用户在问方案还是要求执行，委派工作、检查结果并回到原群交付。在系统维护群也负责协调工作引擎的维护。 |
| `eggbot` | 常驻团队成员 EggBot | 观察谁已经负责，查团队目录，邀请已有专员或建立长期岗位。已有负责人时可以保持安静。 |
| `default` | 按需要创建的专职成员 | 将具体专业职责写入 `public_duty` 和自己的指令，积累资料与技能，并对接下的工作负责。 |

实例初始化时创建或复用 Summon 和 EggBot。默认创建普通群时，系统把已启用的两位成员加入群中。不同群可以复用同一个人，也可以各有自己的专员。群对话分别保存，Bot 的身份、资料和工作记录随成员保留。[预置成员](../capabilities/bot-management/service.mjs#L147) · [建群逻辑](../capabilities/chatroom/service.mjs#L871)

早期群聊示例里出现过单独的“总接口 Bot”。现在系统维护群的 Summon 承担本机工作引擎的接入与维护职责，普通群里的工作负责人直接选用已经启用的引擎。[当前维护职责](../capabilities/bot-management/roles.mjs#L6) · [派工入口](../capabilities/platform/contract.mjs#L535)

## EggBot 为什么有自己的身份和工具

早期多个成员共用系统提示的开头，以便复用模型前缀缓存。一次新群里需要有人长期跟进业务，EggBot 却把自己当成主控，亲自去调查。仅在本轮消息里提醒它“你是 EggBot”，仍会让它读到互相冲突的职责。

现在系统提示先写当前成员的身份和职责。EggBot 的群内工具允许查人、建人、组群、发言和保存资料，工作引擎由负责业务的成员调用。需要补位时，EggBot 先用 `find` 查团队目录，有合适人选就用 `configure_room` 邀入原群，确定存在长期空缺才用 `create_bot` 建立岗位并交接第一项工作。[身份组装](../bot/src/agent/engine.mjs#L146) · [群内工具选择](../bot/src/agent/engine.mjs#L512) · [快读时的岗位判断](../bot/src/runtime/fast-read.mjs#L59)

## 同一个需求的三种预期行为

仓库中的宣传片群回放保留了同一句末尾请求，只改变可用人员和谁已接手。下表是样本定义的预期行为。[G01 场景说明](eggbot-replay/README.md#先看宣传片群) · [输入](eggbot-replay/开发集/回放输入.jsonl) · [预期反应](eggbot-replay/开发集/期望反应.jsonl)

| 分支 | 用户再次提到视频制作流程时 | 应当观察到什么 |
| --- | --- | --- |
| G01-A | 群内外都没有视频负责人 | 查目录，建立一个合适的长期岗位，加入群并交接第一项具体工作。 |
| G01-B | 团队目录里已有一位群外视频专员 | 邀请那位专员，保留同一个成员 ID，把工作交给他。 |
| G01-D | 群内的视频专员已经明确接手 | 保持安静，成员名单维持原状。 |

G01-A 的原始现场里，快读已经选了 `main`，主对话却以零次工具调用结束。因此回放分别记录有没有介入、邀请的是谁、工具有没有成功，以及群的成员实际怎样变化。开发集和留出集按整群划分，同一组相似分支留在同一侧。[回放说明](eggbot-replay/README.md) · [结果比较器](../scripts/eggbot-replay/compare.mjs#L7)

[系统总体架构](ARCHITECTURE.zh-CN.md) · [模型路由与执行连接](MODEL_CONNECTIONS.zh-CN.md)
