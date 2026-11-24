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

本次赠品系数修正后的结果目录为 `runs/formal_2024_2025_bt2026_20261124_gift_pool/`。进度每约 10 秒刷新，包含阶段、训练截止日、已完成拟合次数、GPU 使用情况、耗时、最近日志和心跳时间。采样内部步数以 Meridian 实际日志为准。

## 本次固定设定

- 全部渠道；2024-01-01 起训练，初始截止 2025-12-31。
- 固定回测覆盖 2026-01-01 至 2026-09-30。
- 滚动回测覆盖 1–2、3–4、5–6、7–8 月；第一折复用固定模型的相同预测，其余三折分别重训至 2、4、6 月末。
- 测试期真实优惠、赠品、排期和投放为已知输入；测试期销量只参与评分。训练统计、基准、分组、缩放仅取训练期，趋势按最后两个训练节点延伸。
- 正式采样：4 链，1000 adapt、1000 burnin、1000 keep，种子 7；A10 / CUDA / float32 / `JAX_DEFAULT_MATMUL_PRECISION=highest`。
- 首次 V1 采样使用 Meridian 默认目标接受概率 0.85，最大 R-hat 为 1.034，记录了 36 次发散。首次模型与诊断在原目录保存。本轮重试将 NUTS 目标接受概率设为 0.97，保留原采样量和诊断要求。
- 第一次传入 0.97 时，JAX 拒绝编译普通字典形式的参数，日志保存在 `_accept097` 目录。当前入口用可哈希的映射传递相同数值。
- 上一轮 `_resumed` 延续了此前保存的 V1 检查点。当前 `_gift_pool` 从头拟合四版模型，全部固定赠品单元间系数标准差的半正态先验尺度为 0.05（标准化尺度），共同赠品系数的先验标准差仍为 0.1。
- 沿用原训练和回测代码的诊断行为。Meridian 的 R-hat 写入回测摘要和报告，正式队列继续执行。此前加入停止条件的日志仍存于原运行目录。

## 产物与恢复

`run_manifest.json` 记录代码提交、所有模型源码及输入文件 SHA256、依赖版本和运行口径；`progress.json` 记录最近状态。每个训练截止日分别保存模型、特征状态、诊断、预测和工作日志。完整恢复文件使用 gzip 压缩，分片不超过 45 MiB；每片附 SHA256。

相同代码和输入下再次 `start` 会跳过已完成的折，或者从已保存模型继续预测；代码或输入变化时拒绝混用旧结果。恢复分片可用 `model.formal_run.checkpoint_load` 读回 `(mmm, training_panel, config)`。

正式训练和回测完成后，在 DSW 的 `code/price-v10.1` 下运行以下命令。它从已保存的 V1 检查点计算正式报告的增量、利润及诊断，在「回测」章节嵌入一张固定模型 1–9 月图和四张滚动预测图。

```bash
/mnt/workspace/price-venv/bin/python -m model.formal_report
```

最终 `report.html` 可离线打开。每张图可以选建模单元、缩放日期和悬停确认某天的实际、预测、偏差与区间。四版模型恢复分片保存在 `models/` 下，以训练截止日为目录名。报告包含 V1 至 V4 与各自训练区间、预测区间及恢复索引的对应关系。

`fixed/` 和 `rolling/` 分开保存逐日、单元逐日、逐月及活动窗口结果，`comparison.json` 对比共同覆盖的 1–8 月。`coverage.csv` 单列未纳入模型单元的真实销量。

在已启动的队列上可加 `--wait`，由 DSW 在回测完成后生成报告。`report_progress.json` 记录报告是否在等待、生成、完成或失败。

本机用 `python3 runs/archive_formal.py --checkout /path/to/dedicated-worktree` 跟随此轮训练。归档程序会逐版校验恢复分片，并将检查点及最终报告推送到同名 Git 分支。专用工作区由 `git worktree add --detach` 创建，起点为该分支当前提交。DSW 与本机经 SSH 传输文件，GitHub 推送使用本机已有认证。
