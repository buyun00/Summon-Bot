[English](BUGS.md) | 简体中文

# 已知问题与待修清单

记录实测与源码排查中确认的真实缺陷与体验缺口，用于后续集中修复。修复完成后从本清单移除对应条目。

## 2026-12-15 · 张力系统、本地历史扫描与用户画像实测

### 1. L4 外部订阅与 L5 常驻自主授权缺少运行时业务接线

- **现象**：
  - [`pollDueSubscriptions`](../capabilities/platform/attention-scheduler.mjs#L197-L236) 已实现 `model_catalog` / `account_availability` 零 Token 轮询，但生产启动与 Bot 工具均未调用 `upsertSubscription`，运行时始终 `checked: 0`；
  - `Mandates` 网关接口与前端确认/暂停/撤销卡片已就绪，但 Bot 无工具起草授权卡，且 [`prepareAutonomousExperiment`](../capabilities/platform/attention-scheduler.mjs#L433-L488) 目前无生产调用方，反思机会到隔离自主实验尚未闭环。
- **修复方向**：启动时按需注册默认 `model_catalog` / `account_availability` 订阅；补齐 Bot 起草 Mandate 卡片的工具入口，并打通反思候选匹配生效 Mandate 后拉起隔离实验的调度链路。
