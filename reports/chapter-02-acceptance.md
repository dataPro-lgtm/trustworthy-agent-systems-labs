# 第 2 章实验验收报告

- 日期：2026-07-28
- 状态：PASS
- 仓库：`trustworthy-agent-systems-labs`
- Docker：27.5.1
- Docker Compose：v2.32.4-desktop.1
- 容器镜像：`node:24-alpine`
- 主机 Node.js：v24.7.0，仅用于语法复核，不是读者运行前置条件

## 1. 验收目标

验证“三套状态机”最小闭环：

1. 结构化计划可以绑定人工审批。
2. 已批准计划可以提交。
3. 相同逻辑动作重试不会产生第二次副作用。
4. 审批后修改执行参数会被拒绝。
5. 过期、撤销、actor 不匹配和 scope 不足会被拒绝。

## 2. 执行命令

```bash
docker compose config
docker compose run --rm chapter02 npm test
docker compose run --rm chapter02 npm run demo
node --check labs/chapter-02/src/trust-engine.mjs
node --check labs/chapter-02/src/demo.mjs
node --check labs/chapter-02/test/trust-engine.test.mjs
git diff --check
```

## 3. 单元测试结果

```text
tests 8
suites 0
pass 8
fail 0
cancelled 0
skipped 0
todo 0
```

已通过：

- plan digest 不受对象 key 顺序影响。
- 正常执行进入 committed。
- 重试返回原结果且下游 effect 数量保持 1。
- 审批后金额篡改返回 `PLAN_DIGEST_MISMATCH`。
- 过期审批返回 `APPROVAL_EXPIRED`。
- 撤销审批返回 `APPROVAL_REVOKED`。
- acting agent 不匹配返回 `ACTOR_MISMATCH`。
- scope 不足返回 `SCOPE_DENIED`。

## 4. 演示结果

```text
[PASS] first execution state=committed deduplicated=false
[PASS] retry state=committed deduplicated=true
[PASS] downstream effect count=1
[PASS] tampered plan rejected code=PLAN_DIGEST_MISMATCH
[REPORT] passed=true
```

观测值：

```text
planDigest=sha256:ad853cace8ef4798cbb35703d4874a34a317e0b8ad28e36322930b038fec8a37
idempotencyKey=sha256:0759fac8da49458451fe4af061974de329ec435d99489be85e124a8483c11efd
refundId=refund-1
downstreamEffectCount=1
tamperErrorCode=PLAN_DIGEST_MISMATCH
```

机器可读报告：

- `reports/chapter-02-latest.json`
- `passed=true`

## 5. 首次运行发现并修正的问题

第一次在中文工作区目录执行 Compose 时出现：

```text
project name must not be empty
```

根因：

Compose 无法从目录名推导合法 project name。

修正：

在 `compose.yaml` 固定：

```yaml
name: trustworthy-agent-systems-labs
```

修正后 Compose 配置、测试和演示均通过。

## 6. 未验证项

本报告不证明：

- 多进程并发安全。
- 数据库事务和唯一约束。
- 崩溃后 reconciliation。
- 完整 compensation workflow。
- 真实 OAuth/Agent workload identity。
- OpenClaw 运行时集成。
- 分布式 trace 和 Evidence Plane。

因此，第 2 章实验是对核心不变量的最小验证，不是完整生产部署验收。
