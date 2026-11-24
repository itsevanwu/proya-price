# 从 MaxCompute 导出模型数据

在 `code/price-v10.1` 下运行，使用 Python 3.12 或更新版本。现有 Linux 环境可以在同一个输出目录安全刷新一批 CSV。

```bash
python -m pip install -r data_fetch/requirements.txt
python -m data_fetch --start 2026-07-07 --end 2026-07-29 --out ./data_agg_live
python -m model.run_pipeline --source agg --data-dir ./data_agg_live --checks-only --out ./out_checks
```

在环境中设置 `ODPS_ACCESS_ID`、`ODPS_ACCESS_KEY`、`ODPS_PROJECT` 和 `ODPS_ENDPOINT`。只生成 SQL 时可以离线运行，无需凭据或 PyODPS。

**日常配置**在同目录的 `config.toml`。直接运行 `python -m data_fetch` 使用这份文件，也可通过 `--config 其他文件.toml` 指定自己的配置。命令行日期优先，含首尾两天。订单和 ERP 明细的支付月分区会跟随日期切换，投放表的快照日期单独设置。默认订单源是既有历史快照，拉取新日期前应确认源表覆盖范围。

```bash
python -m data_fetch --only gift_mapping --out ./data_raw
python -m data_fetch --only sku_day,checks --render-only --out ./sql_preview
```

CSV 保留列名、赠品口径版本和实际查询块 `_chunk`。同目录的 `manifest.json` 记录日期、筛选条件、源表、渠道列和导出结果。使用控制台手动执行 SQL 时，将结果按预览目录结构保存为 CSV，并复制该清单。建议每次预览使用独立目录。

默认取数保留淘宝／天猫的货架、自播、李佳琦和二梯队达播。专场排期按 ERP 商品链接和支付日匹配，各段成交区间含首尾两天，`&` 分隔的空档留空。清单记录 `live_source` 和 `live_date_basis`，`live.csv` 中的 `live_date` 是展开后的成交日，`live_window_issues.csv` 可回查异常片段及已修正的年份笔误。模型读取本批汇总清单后启用达播渠道及其特征。

完整拉取全部成功后才发布。对已有数据使用 `--only` 时，保留同口径的其他结果；不同日期或口径请另选输出目录。结果达到上限时自动缩短日期区间，单天或维表仍达到上限时会提示具体结果名。旧命令 `python -m model.fetch_mc` 继续可用。
