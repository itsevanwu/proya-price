-- 以独立 ERP 快照为对照，用完整平台子单号回查订单宽表直接来源与模型快照。
-- 按 ERP 支付日出数，便于按月汇总或复核单日。ref_amount_only_* 用于对照此前仅限制退款金额的统计。
WITH erp_versions AS (
    SELECT oid, pay_time, brand, platform_name, goods_id, trade_status,
           num, share_amount, refund_amount, refund_num,
           ROW_NUMBER() OVER (PARTITION BY shop_no, oid ORDER BY sync_modified DESC, id DESC) AS version_no
    FROM proya_dataworks.dwd_multi_multi_erp_ys_orders_s_d
    WHERE ds = '20261121' AND shop_no = '1' AND oid IS NOT NULL AND TRIM(oid) <> ''
), erp AS (
    SELECT oid, SUBSTR(pay_time, 1, 10) AS paid_date, goods_id,
           CASE WHEN COALESCE(refund_num, 0) = 0 THEN 1 ELSE 0 END AS no_refund_units
    FROM erp_versions
    WHERE version_no = 1 AND brand = '珀莱雅' AND platform_name IN ('淘宝', '天猫')
      AND SUBSTR(pay_time, 1, 10) BETWEEN '2024-01-01' AND '2024-08-31'
      AND trade_status NOT IN (20, 80) AND CAST(num AS DOUBLE) > 0
      AND CAST(share_amount AS DOUBLE) > 0 AND COALESCE(CAST(refund_amount AS DOUBLE), 0) = 0
), wallet AS (
    SELECT DISTINCT goods_id FROM proya_dataworks.dim_multi_tmall_gwj_s WHERE brand = '珀莱雅'
), order_refs AS (
    SELECT oid, 1 AS src, 0 AS snap FROM proya_dataworks_dev.tmp_zx_1016_01
    UNION ALL
    SELECT oid, 0 AS src, 1 AS snap FROM proya_a.tmp_wxf_mmm_orders_v101_refresh_20261116
    WHERE pm BETWEEN '2024-01' AND '2026-09'
), order_ids AS (
    SELECT oid, MAX(src) AS src, MAX(snap) AS snap FROM order_refs GROUP BY oid
), checked AS (
    SELECT e.paid_date, e.no_refund_units,
           COALESCE(o.src, 0) AS src, COALESCE(o.snap, 0) AS snap
    FROM erp e
    LEFT JOIN order_ids o ON e.oid = o.oid
    LEFT JOIN wallet w ON e.goods_id = w.goods_id
    WHERE w.goods_id IS NULL
)
SELECT paid_date, SUM(no_refund_units) AS erp_n,
       SUM(no_refund_units * (1 - src)) AS missing_source,
       SUM(no_refund_units * (1 - snap)) AS missing_snapshot,
       SUM(no_refund_units * (1 - src) * (1 - snap)) AS missing_both,
       SUM(no_refund_units * src * snap) AS present_both,
       COUNT(*) AS ref_amount_only_n, SUM(1 - src) AS ref_amount_only_missing
FROM checked
GROUP BY paid_date
ORDER BY paid_date
LIMIT 244;
