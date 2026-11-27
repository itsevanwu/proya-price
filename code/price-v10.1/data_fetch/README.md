# 从 MaxCompute 导出模型数据

在 `code/price-v10.1` 下运行，使用 Python 3.12 或更新版本。现有 Linux 环境可以在同一个输出目录安全刷新一批 CSV。

```bash
python -m pip install -r data_fetch/requirements.txt
python -m data_fetch --start 2026-07-07 --end 2026-07-29 --out ./input/data_agg_test
python -m model.run_pipeline --source agg --data-dir ./input/data_agg_test --checks-only --out ./input/out_checks_test
```

在环境中设置 `ODPS_ACCESS_ID`、`ODPS_ACCESS_KEY`、`ODPS_PROJECT` 和 `ODPS_ENDPOINT`。只生成 SQL 时可以离线运行，无需凭据或 PyODPS。

**日常配置**在同目录的 `config.toml`。直接运行 `python -m data_fetch` 使用这份文件，也可通过 `--config 其他文件.toml` 指定自己的配置。命令行日期优先，含首尾两天。订单宽表按支付日筛选，ERP 明细的支付月分区随查询区间切换，投放表的快照日期单独设置。

默认按支付日提取 2024-01-01 至 2026-09-30 的数据，包含滚动回测的测试期。订单使用 `proya_dataworks_dev.dwd_bly_multi_order_sku_product_s_1126`。ERP 用 2026-11-26 的原始主表和明细快照按新订单 `oid` 重建，保留同店同主单的其他 ERP 子单。平台费分摊基数在快照内按同店同主单预先计算，按月或拆小查询块时使用同一基数。对应的 SQL 在 [ERP 关联快照](rebuild_erp_20261127.sql)。DBAS 使用 `ds='20261116'` 并按实际投放日期筛选。

```bash
python -m data_fetch
python -m model.run_pipeline --source agg --checks-only
```

取数结果写入 `input/data_agg_1126/`，首次本地检查前先完成取数。检查结果默认写入 `input/out_checks_1126/`，其中 `feature_coverage_by_year.csv` 按年统计进入模型的销量、优惠、控制和广告变量。对应日期的爆发日变量只在其所属年份统计。全店订单断日见 `data_checks.csv`。周末全量排查可使用独立的批次目录，见[数据异常排查计划](../../../doc/数据异常排查计划.html)。

```bash
python -m data_fetch --only gift_mapping --out ./input/data_raw
python -m data_fetch --only sku_day,checks --render-only
```

CSV 保留列名、赠品口径版本和实际查询块 `_chunk`。同目录的 `manifest.json` 记录日期、筛选条件、源表、渠道列和导出结果。使用控制台手动执行 SQL 时，将结果按预览目录结构保存为 CSV，并复制该清单。建议每次预览使用独立目录。

新版 `order_quantity_version=2` 以支付日和去重子单 `oid` 为准。宽表 `product_codes` 按完整组合区分主赠，每个主品位置计一件。宽表只写一个主品码的多份订单也计一件。状态 `refund_status=5` 在支付日整笔扣回，毛件减退款件等于净件。

规范价和极限价的金额分别取订单 `total_amount` 和 `share_amount`，在子单内按主品零售价权重分摊。每个价格阶段分别统计有效样本，缺失实付的子单保留销量。ERP 提供达播商品链接和按主单分摊的平台费。ERP 数量、预售和退款进入历史口径对账。

`source_day.csv` 是逐支付日的宽表子单数；数据检查 `order_source_by_day.csv` 展开完整日期，标明来源缺失、仅有非主品、全部退款及正常净成交。`quantity_bridge.csv` 按月、大单品列出旧净件数、计件变化、恢复预售、切换退款及新净件数。需在不同目录保存不同口径。如需复算已清理的历史批次，提交 `2654d96` 保留了三个汇总目录及各自的 `manifest.json`，可导出到独立目录后通过 `--data-dir` 读取。

默认取数保留淘宝／天猫的货架、自播、李佳琦和二梯队达播。专场排期按 ERP 商品链接和支付日匹配，各段成交区间含首尾两天，`&` 分隔的空档留空。清单记录 `live_source` 和 `live_date_basis`，`live.csv` 中的 `live_date` 是展开后的成交日，`live_window_issues.csv` 可回查异常片段及已修正的年份笔误。模型读取本批汇总清单后启用达播渠道及其特征。

完整拉取全部成功后才发布。对已有数据使用 `--only` 时，保留同口径的其他结果；不同日期或口径请另选输出目录。结果达到上限时自动缩短日期区间，单天或维表仍达到上限时会提示具体结果名。旧命令 `python -m model.fetch_mc` 继续可用。
