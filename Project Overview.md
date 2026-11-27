# Project Overview

## Data Sources

### MaxCompute Tables

MC（MaxCompute / ODPS）默认项目为 `proya_a`。用本机 `odpscmd` 查询，按业务用途查找 [MC 查询技能内的用表清单](/home/wuxuefeng/.codex/skills/proya-mc-query/SKILL.md#项目用表)。[项目取数配置](code/price-v10.1/data_fetch/config.toml)

| 数据      | 项目使用的 MC 表                                                             |
| ------- | ---------------------------------------------------------------------- |
| 订单      | `proya_a.tmp_wxf_mmm_orders_v101_refresh_20261116`                     |
| ERP 主表  | `proya_a.tmp_wxf_mmm_erp_main_v101_refresh_20261116`                   |
| ERP 明细  | `proya_a.tmp_wxf_mmm_erp_detail_v101_refresh_20261116`                 |
| 产品主数据   | `proya_dataworks_dev.tmp_standard_product_data`                        |
| DBAS 投放 | `proya_dataworks.ads_bly_multi_multi_promote_dbas_price_search_s_d`    |
| 自播订单    | `proya_dataworks.dwd_bly_tmall_tmht_bly_tm_daylive_self_calrefund_s_d` |
| 含赠套组编码及质地 | `proya_a.ods_feishu_mechanism_texture_gift` |
| 达人专场排期（成交区间） | `proya_a.ods_tmall_influencer_live_sales_2024` |
| 达播挂播日维表 | `proya_a.tmp_wxf_mmm_live` |
| 渠道活动排期（清洗后） | `proya_a.tmp_wxf_promo_activity_clean_2024_2026` |

订单汇总版本 2 使用宽表的主品编码位置计件，按支付日整笔扣除退款状态 5 的子单。规范到手价与极限到手价分别由订单 `total_amount`、`share_amount` 分摊计算。ERP 提供商品链接、平台费和历史口径对账。[取数说明](code/price-v10.1/data_fetch/README.md)

### Feishu Reference Sheets and Schedules

- **含赠质地表**：《历史机制套组规范命名底表》有两个相关页签。先看「质地」确认套组主品，再对照「质地+含赠」核对含赠品的完整组合。该页签已于 2026-11-22 导入 MC，共 4,007 条，保留 7 个原字段；`source_row` 对应飞书行号，`final_code_combination` 是完整编码组合。[主品质地页](https://g2bk4e3ep5.feishu.cn/wiki/IG0Dw7RHTivCRXk2XoycXtdfn4c?sheet=xlO0XY) · [质地+含赠页](https://g2bk4e3ep5.feishu.cn/wiki/IG0Dw7RHTivCRXk2XoycXtdfn4c?sheet=LbLPRY)
- **达人专场排期**：《天猫达人直播销售汇总（禁对外）》的「24年_销售汇总」包含 2024–2026 年的成交区间、达人和商品。达播模型按订单的 ERP 商品链接和支付日匹配成交区间，跨段之间的空白日期保留。[飞书销售汇总](https://g2bk4e3ep5.feishu.cn/wiki/Mn2ZwTI8WiYjRAkv60HcclPEn5O)
- **渠道活动排期**：2024 年三渠道新增 144 条，2025–2026 年沿用原表 750 条。当前模型读取天猫店铺的可用活动，平台节点用于大促控制变量。2024 年的 `calendar_tier` 是每日汇总档位，`source_cell` 可回查原格，`clean_action='待核'` 可查出待确认记录。[2024 年活动节奏概览](https://g2bk4e3ep5.feishu.cn/wiki/R7BCwiJKXiw12dkr144cAS6knxc?sheet=0gOZNR) · [2025 年渠道活动排期记录表](https://g2bk4e3ep5.feishu.cn/wiki/TqZMwxjVsidFURkjQS2cb75Tnfe) · [2026 年渠道活动排期记录表（副本）](https://g2bk4e3ep5.feishu.cn/wiki/X1u8wigvViHLgAkfqHIc47YTnFg)
## To-Do List

- [ ] 整理数据接口标准（pull data 和 data check）。
- [x] 将现有 feature 与业务对齐。
- [ ] 排查平台节奏在大促期间的预测曲线问题。两阶段排查，25年训练结果排查，24+25 全面排查
- [x] 排查 5 月退款过多的问题。
- [x] 将训练数据范围扩大到 2024 年。
- [x] 将对应的 feature 和活动排期同步对齐到 2024 年。
- [x] 匹配赠品规则以激活x_gift 特征
