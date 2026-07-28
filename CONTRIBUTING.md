# 贡献指南

## 实验完成定义

每个实验必须提供：

1. 明确的不变量或待证伪主张。
2. 正常路径测试。
3. 至少一个相关故障路径测试。
4. Docker Compose 运行命令。
5. 预期输出。
6. 排障顺序。
7. 机器可读验收报告。
8. 未验证边界。

## 本地验证

```bash
docker compose config
docker compose run --rm chapter02 npm test
docker compose run --rm chapter02 npm run demo
```

提交前确认 `reports/chapter-02-latest.json` 中：

```json
{
  "passed": true
}
```

不要提交 `.lab-data`、凭证、真实客户数据或生产系统导出。
