# Project Overview

## Data Sources

### MaxCompute Tables

本机可用 `odpscmd` 查表。[项目取数配置](../price-strategy/proya-mmm-v10.1/proya_mmm/config.py)

| 数据      | 项目使用的 MC 表                                                             |
| ------- | ---------------------------------------------------------------------- |
| 订单      | `proya_a.tmp_wxf_mmm_orders_v101_refresh_20261116`                     |
| ERP 主表  | `proya_a.tmp_wxf_mmm_erp_main_v101_refresh_20261116`                   |
| ERP 明细  | `proya_a.tmp_wxf_mmm_erp_detail_v101_refresh_20261116`                 |
| 产品主数据   | `proya_dataworks_dev.tmp_standard_product_data`                        |
| DBAS 投放 | `proya_dataworks.ads_bly_multi_multi_promote_dbas_price_search_s_d`    |
| 自播订单    | `proya_dataworks.dwd_bly_tmall_tmht_bly_tm_daylive_self_calrefund_s_d` |

### Feishu Reference Sheets and Schedules

- **含赠质地表**：《历史机制套组规范命名底表》有两个相关页签。先看「质地」确认套组主品，再对照「质地+含赠」核对含赠品的完整组合。[主品质地页](https://g2bk4e3ep5.feishu.cn/wiki/IG0Dw7RHTivCRXk2XoycXtdfn4c?sheet=xlO0XY) · [质地+含赠页](https://g2bk4e3ep5.feishu.cn/wiki/IG0Dw7RHTivCRXk2XoycXtdfn4c?sheet=LbLPRY)
- **达人专场排期**：《天猫达人直播销售汇总（禁对外）》的「24年_销售汇总」可核对直播日期、成交区间、达人和商品。对应 MC 表为 `proya_a.ods_tmall_influencer_live_sales_2024`，达播排期表为 `proya_a.tmp_wxf_mmm_live`。[飞书销售汇总](https://g2bk4e3ep5.feishu.cn/wiki/Mn2ZwTI8WiYjRAkv60HcclPEn5O)
- **渠道活动排期**： 2025 年和 2026 年两份原表。项目清洗后使用 `proya_a.tmp_wxf_promo_activity_clean_20261109`。[2025 年渠道活动排期记录表](https://g2bk4e3ep5.feishu.cn/wiki/TqZMwxjVsidFURkjQS2cb75Tnfe) · [2026 年渠道活动排期记录表（副本）](https://g2bk4e3ep5.feishu.cn/wiki/X1u8wigvViHLgAkfqHIc47YTnFg)
## To-Do List

- [ ] 整理数据接口标准（pull data 和 data check）。
- [ ] 将现有 feature 与业务对齐。
- [ ] 排查平台节奏在大促期间的预测曲线问题。
- [ ] 排查 5 月退款过多的问题。
- [ ] 将训练数据范围扩大到 2024 年。
- [ ] 将对应的 feature 和活动排期同步对齐到 2024 年。
- [ ] 匹配赠品规则以激活x_gift 特征