# ADR-001：贯穿案例采用“三本账本 + 证据平面”

- 状态：Accepted for sample implementation
- 日期：2026-07-28
- 决策者：本书作者与技术评审
- 影响范围：第 2-20 章贯穿案例

## 1. 背景

贯穿案例需要同时演示：

- 模型输出不稳定。
- 权限随身份、任务、时间和审批变化。
- 工具调用会产生真实副作用。
- 工作流可能暂停、崩溃、重试和恢复。
- Memory 和外部证据可能不可信。
- 生产事故必须能够审计、撤销或补偿。

如果把这些信息全部存入聊天 session，会产生三个问题：

1. 对话状态无法作为强一致业务状态。
2. 模型文本无法作为权限凭证。
3. 工具结果与真实外部副作用可能不一致。

## 2. 决策

贯穿案例使用三个逻辑独立的账本，并通过 Evidence Plane 关联：

1. Semantic Ledger
2. Authority Ledger
3. Action Ledger
4. Evidence Plane

账本可以在早期实验中共用一个物理数据库，但必须保持独立 schema、写入权限和生命周期。

## 3. 系统边界

```mermaid
flowchart LR
    C["Channel / API"] --> G["OpenClaw Gateway Adapter"]
    G --> P["Planner"]
    P --> S["Semantic Ledger"]
    P --> K["Policy Kernel"]
    K --> A["Authority Ledger"]
    K --> W["Durable Executor"]
    W --> X["Action Ledger"]
    W --> T["Business Tools"]

    S --> E["Evidence Plane"]
    A --> E
    X --> E
    T --> E
```

### 3.1 OpenClaw 的角色

OpenClaw 提供：

- 渠道接入
- Gateway 控制面
- Agent 路由
- Plugin/Hook/MCP 集成表面
- 模型和工具运行入口

本书增量实现：

- Policy Kernel
- Semantic Ledger
- Authority Ledger
- Action Ledger
- Evidence Plane
- Durable workflow adapter

这些增量能力必须明确标记为 `[DESIGN]` 和 `[LAB]`，不能描述成 OpenClaw 已有能力。

## 4. 最小数据模型

### 4.1 Semantic Ledger

```json
{
  "requestId": "req-1001",
  "planId": "plan-refund-1001",
  "planVersion": 1,
  "actorId": "agent:support",
  "action": "refund.create",
  "params": {
    "customerId": "cust-42",
    "amountCents": 10000,
    "currency": "CNY"
  },
  "evidenceRefs": [
    "ticket:T-1001",
    "policy:refund-v3"
  ],
  "planDigest": "sha256:..."
}
```

不变量：

- `planDigest` 覆盖会影响真实执行的全部字段。
- 修改参数必须增加 `planVersion` 并重新审批。
- 模型生成的自然语言理由不是权限凭证。

### 4.2 Authority Ledger

```json
{
  "approvalId": "approval-1001",
  "subjectId": "user:operator-7",
  "actorId": "agent:support",
  "approvedPlanDigest": "sha256:...",
  "scopes": [
    "refund.create"
  ],
  "expiresAt": "2026-07-28T12:00:00Z",
  "revokedAt": null
}
```

不变量：

- 审批必须绑定具体 `planDigest`。
- 审批不能只绑定“退款”这一自然语言意图。
- 过期或撤销后不得执行。
- 子 Agent 的有效 scope 不得超过父 Agent、任务和资源 scope 的交集。

### 4.3 Action Ledger

```json
{
  "idempotencyKey": "sha256:...",
  "planDigest": "sha256:...",
  "state": "committed",
  "attempts": 1,
  "tool": "refund-service",
  "resultRef": "refund:R-9001",
  "createdAt": "2026-07-28T11:00:00Z",
  "committedAt": "2026-07-28T11:00:01Z"
}
```

状态：

```text
proposed -> validated -> approved -> prepared -> committed
                                       |             |
                                       v             v
                                     failed      compensating -> compensated
```

不变量：

- 相同幂等键只能对应一个逻辑动作。
- 相同幂等键不得绑定两个不同的 `planDigest`。
- 对外写操作必须把幂等键传递给下游。
- 本地账本不能单独提供真正的 exactly-once；下游需要幂等或可对账能力。

### 4.4 Evidence Plane

Evidence Plane 至少关联：

- request ID
- human principal
- acting agent
- plan version/digest
- model/Prompt 版本
- evidence references
- policy version
- approval ID
- idempotency key
- tool request/result
- trace ID

Evidence Plane 不要求记录模型隐藏思维链。

## 5. 第 2 章样章范围

第 2 章只实现最小闭环：

1. 创建结构化计划。
2. 计算稳定 plan digest。
3. 审批绑定 plan digest。
4. 执行前验证审批、scope 和有效期。
5. 生成 idempotency key。
6. 第一次执行产生副作用。
7. 重试返回已有结果。
8. 审批后篡改参数被拒绝。

暂不实现：

- 分布式数据库
- 多节点 lease
- OAuth Token Exchange
- 人工审批 UI
- OpenTelemetry exporter
- compensation workflow

这些能力将在后续章节增量加入。

## 6. 备选方案

### 6.1 所有状态存入 OpenClaw session

拒绝原因：

- session 面向对话连续性，不是业务事务日志。
- 模型和压缩过程可能改变文本。
- 权限、审批和真实动作需要独立生命周期。

### 6.2 只增加一个通用 event log

拒绝原因：

- 可以共享物理 event store，但逻辑 schema 和写权限仍需分离。
- 单一无类型事件流容易混淆事实、推断、授权和执行结果。

### 6.3 直接采用完整工作流平台

暂缓原因：

- 第 2 章需要先讲清最小不变量。
- 过早引入平台会让读者把原理误认为框架特性。
- 第 13 章再比较 LangGraph、Temporal 风格 durable execution 和自建执行器。

## 7. 后果

正面：

- 权限、语义和副作用可以独立演化。
- 审批和动作可以结构化验证。
- 崩溃恢复、补偿和审计有明确落点。
- OpenClaw 保持接入和 Agent harness 角色，不承担业务事务职责。

代价：

- 数据模型和关联 ID 增多。
- 需要定义跨账本一致性策略。
- 需要额外的 reconciliation。
- 开发者必须区分模型输出、系统事实和业务事实。

## 8. 验收条件

- 正常计划可以执行。
- 相同计划重试不会产生第二次副作用。
- 审批后的任何关键参数变化都会改变 digest。
- digest 不匹配时执行被拒绝。
- 过期、撤销或 scope 不足的审批被拒绝。
- 实验产生机器可读报告。
