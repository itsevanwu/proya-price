-- 截至 2026-09-30 的模型批次。两个 ERP 原表使用同一天的独立全量快照。
-- 用新宽表的淘系 oid 圈定 ERP 主单，再保留同店同主单的兄弟子单，供平台费分摊。
CREATE TABLE IF NOT EXISTS proya_a.tmp_wxf_mmm_erp_detail_v101_refresh_20261127 (
    oid STRING, tid STRING, goods_id STRING, num STRING, share_amount STRING,
    refund_amount STRING, refund_num BIGINT, trade_status BIGINT, pay_time STRING, shop_no STRING,
    tid_share DOUBLE
) PARTITIONED BY (pm STRING COMMENT '支付月 yyyy-MM');

WITH orders AS (
    SELECT oid, MIN(pay_time) AS pay_time
    FROM proya_dataworks_dev.dwd_bly_multi_order_sku_product_s_1126
    WHERE platform_name IN ('淘宝', '天猫') AND oid IS NOT NULL AND TRIM(oid) <> ''
      AND SUBSTR(pay_time, 1, 10) BETWEEN '2024-01-01' AND '2026-09-30'
    GROUP BY oid
), erp_versions AS (
    SELECT oid, CASE WHEN LOWER(TRIM(tid)) NOT IN ('', '0', 'null', 'nan', '-') THEN TRIM(tid) END AS tid,
           goods_id, num, share_amount, refund_amount, refund_num, trade_status, pay_time, shop_no,
           sync_modified, id,
           ROW_NUMBER() OVER (PARTITION BY shop_no, oid ORDER BY sync_modified DESC, id DESC) AS rn
    FROM proya_dataworks.dwd_multi_multi_erp_ys_orders_s_d
    WHERE ds = '20261126' AND platform_name IN ('淘宝', '天猫')
      AND oid IS NOT NULL AND TRIM(oid) <> '' AND shop_no IS NOT NULL
), erp AS (
    SELECT * FROM erp_versions WHERE rn = 1
), related AS (
    SELECT e.*, o.pay_time AS order_pay_time,
           MAX(CASE WHEN o.oid IS NOT NULL THEN 1 ELSE 0 END) OVER (
               PARTITION BY e.shop_no, COALESCE(CONCAT('T:', e.tid), CONCAT('O:', e.oid))
           ) AS parent_in_scope
    FROM erp e LEFT JOIN orders o ON e.oid = o.oid
), scope AS (
    SELECT oid, tid, goods_id, num, share_amount, refund_amount, refund_num, trade_status,
           COALESCE(order_pay_time, pay_time) AS pay_time, shop_no,
           ROW_NUMBER() OVER (
               PARTITION BY oid
               ORDER BY CASE WHEN SUBSTR(order_pay_time, 1, 10) = SUBSTR(pay_time, 1, 10) THEN 0
                             WHEN order_pay_time IS NOT NULL THEN 1 ELSE 2 END,
                        sync_modified DESC, id DESC, shop_no
           ) AS oid_rn
    FROM related
    WHERE parent_in_scope = 1
)
INSERT OVERWRITE TABLE proya_a.tmp_wxf_mmm_erp_detail_v101_refresh_20261127 PARTITION (pm)
SELECT oid, tid, goods_id, num, share_amount, refund_amount, refund_num, trade_status, pay_time, shop_no,
       SUM(CASE WHEN share_amount RLIKE '^-?[0-9]+([.][0-9]+)?([eE]-?[0-9]+)?$'
                THEN CAST(share_amount AS DOUBLE) END) OVER (
           PARTITION BY shop_no, COALESCE(CONCAT('T:', tid), CONCAT('O:', oid))
       ) AS tid_share,
       SUBSTR(pay_time, 1, 7) AS pm
FROM scope
WHERE oid_rn = 1 AND SUBSTR(pay_time, 1, 10) BETWEEN '2024-01-01' AND '2026-09-30';

CREATE TABLE IF NOT EXISTS proya_a.tmp_wxf_mmm_erp_main_v101_refresh_20261127 (
    tid STRING, pay_status BIGINT, platform_cost STRING, shop_no STRING
);

WITH parents AS (
    SELECT DISTINCT shop_no, tid
    FROM proya_a.tmp_wxf_mmm_erp_detail_v101_refresh_20261127
    WHERE pm BETWEEN '2024-01' AND '2026-09' AND tid IS NOT NULL
), main_versions AS (
    SELECT p.tid, t.pay_status, t.platform_cost, t.shop_no,
           ROW_NUMBER() OVER (PARTITION BY t.shop_no, p.tid ORDER BY t.sync_modified DESC, t.id DESC) AS rn
    FROM proya_dataworks.dwd_multi_multi_erp_ys_trade_s_d t
    JOIN parents p ON t.shop_no = p.shop_no AND TRIM(t.tid) = p.tid
    WHERE t.ds = '20261126'
)
INSERT OVERWRITE TABLE proya_a.tmp_wxf_mmm_erp_main_v101_refresh_20261127
SELECT tid, pay_status, platform_cost, shop_no FROM main_versions WHERE rn = 1;
