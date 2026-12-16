[简体中文](BUGS.zh-CN.md) | English

# Known Issues and Bug Backlog

Confirmed defects and experience gaps found during live runs and source inspection. Remove entries once fixed.

## 2026-12-15 · Tension System, Local History Scan, and User Portrait Live Run

### 1. L4 External Subscriptions and L5 Mandates Lack Production Wiring

- **Observed**:
  - [`pollDueSubscriptions`](../capabilities/platform/attention-scheduler.mjs#L197-L236) implements zero-token polling for `model_catalog` and `account_availability`, but neither startup nor any Bot tool registers subscriptions via `upsertSubscription`, so live runs always report `checked: 0`.
  - Gateway endpoints and client UI cards exist for `Mandates`, but Bots have no tool to draft a mandate card and [`prepareAutonomousExperiment`](../capabilities/platform/attention-scheduler.mjs#L433-L488) has no production caller linking reflection opportunities to isolated experiment execution.
- **Fix direction**: Register default `model_catalog` / `account_availability` subscriptions where enabled; add a Bot tool path for drafting mandate cards and connect reflection opportunities to `prepareAutonomousExperiment` under active mandates.
