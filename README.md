# 《可信 Agent 系统工程》随书实验

这是开源书籍《可信 Agent 系统工程》的独立实验仓库，提供可运行代码、故障注入、预期输出和机器可读验收报告。

书籍正文位于：

- [trustworthy-agent-systems-book](https://github.com/dataPro-lgtm/trustworthy-agent-systems-book)

## 当前实验

### Chapter 02：三套状态机

验证六个核心不变量：

1. 人工审批绑定的是结构化计划的确定版本。
2. 过期、撤销、actor 不匹配和 scope 不足的授权会被拒绝。
3. 审批之后若 authority epoch 变化，提交时必须重新授权。
4. 幂等键标识稳定业务意图，请求指纹单独检测“同键异参”。
5. 相同逻辑动作重试不会产生第二次下游副作用。
6. 下游成功、本地提交前崩溃，恢复后仍只产生一次副作用。

运行测试：

```bash
docker compose config
docker compose run --rm chapter02 npm test
```

预期摘要：

```text
tests 12
pass 12
fail 0
```

运行演示：

```bash
docker compose run --rm chapter02 npm run demo
```

预期输出：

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

机器可读结果写入 `reports/chapter-02-latest.json`。

## 目录

```text
labs/
└── chapter-02/
    ├── src/
    └── test/
reports/
├── chapter-02-acceptance.md
└── chapter-02-latest.json
```

## 环境合同

- 默认只要求 Docker 和 Docker Compose v2。
- 基础实验使用 mock provider，不产生模型 API 费用。
- 凭证不得写入仓库。
- destructive lab 必须运行在隔离环境。
- 每个实验必须产生机器可读报告。

## 许可

代码采用 [Apache License 2.0](LICENSE)。
