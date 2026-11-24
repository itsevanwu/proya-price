# 2024–2025 训练与 2026 回测运行记录

专用分支：`codex/formal-2024-2025-backtest-2026`。DSW 和本机使用同一分支，代码、命令、进度快照、模型恢复分片、预测 CSV 和离线 HTML 都在此分支归档。

## 在 DSW 运行

```bash
cd /mnt/workspace/proya-price/code/price-v10.1
bash run_formal.sh start
bash run_formal.sh status
bash run_formal.sh watch
```

默认 Python 为 `/mnt/workspace/price-venv/bin/python`，可用 `PYTHON_BIN` 覆盖。训练在后台运行，关闭网页终端不影响任务；退出 `watch` 只退出监控。`foreground` 可用于前台运行和排错。

默认结果目录：`runs/formal_2024_2025_bt2026_20261124/`。进度每约 10 秒刷新，包含阶段、训练截止日、已完成拟合次数、GPU 使用情况、耗时、最近日志和心跳时间。采样内部步数以 Meridian 实际日志为准，不伪造百分比。

## 本次固定设定

- 全部渠道；2024-01-01 起训练，初始截止 2025-12-31。
- 固定回测覆盖 2026-01-01 至 2026-09-30。
- 滚动回测覆盖 1–2、3–4、5–6、7–8 月；第一折复用固定模型的相同预测，其余三折分别重训至 2、4、6 月末。
- 测试期真实优惠、赠品、排期和投放为已知输入；测试期销量只参与评分。训练统计、基准、分组、缩放仅取训练期，趋势按最后两个训练节点延伸。
- 正式采样：4 链，1000 adapt、1000 burnin、1000 keep，种子 7；A10 / CUDA / float32 / `JAX_DEFAULT_MATMUL_PRECISION=highest`。
- 任一模型最大 R-hat 超过 1.05 或存在已报告发散时停止后续队列，保留模型和诊断。不会自动更换模型设定或削减样本量。

## 产物与恢复

`run_manifest.json` 记录代码提交、所有模型源码及输入文件 SHA256、依赖版本和运行口径；`progress.json` 记录最近状态。每个训练截止日分别保存模型、特征状态、诊断、预测和工作日志。完整恢复文件使用 gzip 压缩，分片不超过 45 MiB；每片附 SHA256。

相同代码和输入下再次 `start` 会跳过已完成的折，或者从已保存模型继续预测；代码或输入变化时拒绝混用旧结果。恢复分片可用 `model.formal_run.checkpoint_load` 读回 `(mmm, training_panel, config)`。

最终 `report.html` 可离线打开；`fixed/` 和 `rolling/` 分开保存逐日、单元逐日、逐月及活动窗口结果，`comparison.json` 对比共同覆盖的 1–8 月。`coverage.csv` 单列未纳入模型单元的真实销量。

开始运行前将源码提交同步到 DSW；运行中在阶段变更时同步进度快照和已完成产物，最后提交完整结果并推送同名分支。服务器缺少 GitHub 凭据时，通过本机 Git bundle / SSH 同步，不向服务器复制 GitHub 凭据。
