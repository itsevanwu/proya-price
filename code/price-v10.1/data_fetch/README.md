# 从 MaxCompute 导出模型数据

在 `code/price-v10.1` 下运行，使用 Python 3.12 或更新版本。现有 Linux 环境可以在同一个输出目录安全刷新一批 CSV。

```bash
python -m pip install -r data_fetch/requirements.txt
python -m data_fetch --start 2026-07-07 --end 2026-07-29 --out ./data_agg_live
python -m model.run_pipeline --source agg --data-dir ./data_agg_live --checks-only --out ./out_checks
```

在环境中设置 `ODPS_ACCESS_ID`、`ODPS_ACCESS_KEY`、`ODPS_PROJECT` 和 `ODPS_ENDPOINT`。只生成 SQL 时可以离线运行，无需凭据或 PyODPS。

**日常配置**在同目录的 `config.toml`。直接运行 `python -m data_fetch` 使用这份文件，也可通过 `--config 其他文件.toml` 指定自己的配置。命令行日期优先，含首尾两天。订单和 ERP 明细的支付月分区会跟随日期切换，投放表的快照日期单独设置。默认订单源是既有历史快照，拉取新日期前应确认源表覆盖范围。

默认训练取数按支付日覆盖 2024-01-01 至 2025-12-31。订单和 ERP 使用 20261116 版快照，DBAS 使用 `ds='20261116'` 并按实际投放日期筛选。两年汇总及特征覆盖检查可以一起跑：

```bash
python -m data_fetch --out ./data_agg_2024_2025_erp_qty
python -m model.run_pipeline --source agg --data-dir ./data_agg_2024_2025_erp_qty --checks-only --out ./out_checks_2024_2025_erp_qty
```

检查结果中的 `feature_coverage_by_year.csv` 按年统计进入模型的销量、优惠、控制和广告变量。对应日期的爆发日变量只在其所属年份统计。检查全店订单断日见 `data_checks.csv`。

```bash
python -m data_fetch --only gift_mapping --out ./data_raw
python -m data_fetch --only sku_day,checks --render-only --out ./sql_preview
```

CSV 保留列名、赠品口径版本和实际查询块 `_chunk`。同目录的 `manifest.json` 记录日期、筛选条件、源表、渠道列和导出结果。使用控制台手动执行 SQL 时，将结果按预览目录结构保存为 CSV，并复制该清单。建议每次预览使用独立目录。

订单按 `oid` 关联 ERP 明细，并按完整商品码组合拆出一份里的主品和赠品。主品件数、零售价合计和主品成本按有效的 ERP `num` 展开。子单金额、单量和退款按子单计算一次，赠品成本沿用现有机制分摊。份数缺失或无效时按 1 份计算，并写入质量检查。

新订单汇总和清单中的 `order_quantity_version=1` 表示按购买份数计件。从旧数据切换时，请使用新目录完整取数，或整批刷新。读取旧数据时，数据检查会标明计件口径。

默认取数保留淘宝／天猫的货架、自播、李佳琦和二梯队达播。专场排期按 ERP 商品链接和支付日匹配，各段成交区间含首尾两天，`&` 分隔的空档留空。清单记录 `live_source` 和 `live_date_basis`，`live.csv` 中的 `live_date` 是展开后的成交日，`live_window_issues.csv` 可回查异常片段及已修正的年份笔误。模型读取本批汇总清单后启用达播渠道及其特征。

完整拉取全部成功后才发布。对已有数据使用 `--only` 时，保留同口径的其他结果；不同日期或口径请另选输出目录。结果达到上限时自动缩短日期区间，单天或维表仍达到上限时会提示具体结果名。旧命令 `python -m model.fetch_mc` 继续可用。
