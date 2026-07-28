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
6. authority epoch 改变后，旧审批在提交时被拒绝。
7. 下游成功、本地提交前崩溃后，可以用同一幂等键恢复。
8. 同一 operation ID 的不同请求指纹会被识别为冲突。
9. 调用方没有提供提交时权限上下文时 fail closed。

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
tests 12
suites 0
pass 12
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
- authority epoch 改变返回 `AUTHORITY_STALE`。
- 缺少提交时 authority context 返回 `AUTHORITY_CONTEXT_REQUIRED`。
- 下游成功、本地提交前故障被注入并安全恢复，下游 effect 数量不增加。
- 同 operation ID 换参数并重新审批仍返回 `IDEMPOTENCY_CONFLICT`。

## 4. 演示结果

```text
[PASS] first execution state=committed deduplicated=false
[PASS] retry state=committed deduplicated=true
[PASS] downstream effect count=1
[PASS] injected crash observed code=SIMULATED_CRASH_AFTER_TOOL_SUCCESS
[PASS] crash recovery state=committed toolDeduplicated=true
[PASS] tampered plan rejected code=PLAN_DIGEST_MISMATCH
[PASS] stale authority rejected code=AUTHORITY_STALE
[REPORT] passed=true
```

观测值：

```text
planDigest=sha256:43bb59da20bb8bffbd57ac7bae700c6d962df0abf926ab61799e6ef3fddc5f49
idempotencyKey=sha256:157c7cd685ef4132b3d85f09197d017620f26b98b4078feb3614bc99064fa304
refundId=refund-1
downstreamEffectCount=2
tamperErrorCode=PLAN_DIGEST_MISMATCH
crashErrorCode=SIMULATED_CRASH_AFTER_TOOL_SUCCESS
staleAuthorityErrorCode=AUTHORITY_STALE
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
- 无下游幂等支持时的业务键 reconciliation。
- 完整 compensation workflow。
- 真实 OAuth/Agent workload identity。
- OpenClaw 运行时集成。
- 分布式 trace 和 Evidence Plane。

因此，第 2 章实验是对核心不变量的最小验证，不是完整生产部署验收。
