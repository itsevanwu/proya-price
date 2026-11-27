-- MaxCompute，只读。问题：模型收到的订单宽表直接来源覆盖了哪些 ERP 成交子单？
-- 按 ERP 支付月统计；分母为符合下列条件的 ERP 子单。业务上应入宽表的范围请由表负责人确认。
-- 三段可分别运行。ds 是 ERP 全量快照日，pay_time 才是支付时间。
-- 为复现历史统计固定 ds=20261121。若该分区已过期，先 SHOW PARTITIONS，再将各处 ds 换成同一可用全量快照，记录新分区。

-- ① 查一笔双抗精华订单，同时展示主单号、子单号、商品和规格。wide_oid_rows 按平台子单号回查。
WITH erp_example AS (
    SELECT tid, oid, pay_time, shop_no, platform_name, goods_id, spec_id, spec_no, goods_name,
           num, share_amount, refund_num, refund_amount, trade_status
    FROM proya_dataworks.dwd_multi_multi_erp_ys_orders_s_d
    WHERE ds = '20261121' AND shop_no = '1' AND oid = '3836395623223702647'
    ORDER BY sync_modified DESC, id DESC
    LIMIT 1
), wide_example AS (
    SELECT oid, COUNT(*) AS wide_oid_rows
    FROM proya_dataworks_dev.tmp_zx_1016_01
    WHERE oid = '3836395623223702647'
    GROUP BY oid
)
SELECT e.*, COALESCE(w.wide_oid_rows, 0) AS wide_oid_rows
FROM erp_example e LEFT JOIN wide_example w ON e.oid = w.oid;

-- ② 2024、2025 年逐月全量对比。双方先按子单号去重；直接来源全表查找，不用同日、平台或规格作附加关联条件。
-- 结果：erp_n 合格 ERP 子单数；matched_n / unmatched_n 命中 / 未命中子单数；unmatched_pct 未命中百分比。
-- 每月另附一笔命中与一笔未命中的 OID，供到生产底表或历史映射中追查。
WITH erp_versions AS (
    SELECT oid, pay_time, goods_id, brand, platform_name, trade_status, num, share_amount, refund_num, refund_amount,
           ROW_NUMBER() OVER (PARTITION BY shop_no, oid ORDER BY sync_modified DESC, id DESC) AS rn
    FROM proya_dataworks.dwd_multi_multi_erp_ys_orders_s_d
    WHERE ds = '20261121' AND shop_no = '1' AND oid IS NOT NULL AND TRIM(oid) <> ''
), wallet AS (
    SELECT DISTINCT goods_id
    FROM proya_dataworks.dim_multi_tmall_gwj_s
    WHERE brand = '珀莱雅'
), eligible AS (
    SELECT e.oid, SUBSTR(e.pay_time, 1, 7) AS pay_month
    FROM erp_versions e
    LEFT JOIN wallet w ON e.goods_id = w.goods_id
    WHERE e.rn = 1 AND e.brand = '珀莱雅' AND e.platform_name IN ('淘宝', '天猫')
      AND SUBSTR(e.pay_time, 1, 10) BETWEEN '2024-01-01' AND '2025-12-31'
      AND e.trade_status NOT IN (20, 80) AND CAST(e.num AS DOUBLE) > 0
      AND CAST(e.share_amount AS DOUBLE) > 0 AND COALESCE(CAST(e.refund_amount AS DOUBLE), 0) = 0
      AND COALESCE(e.refund_num, 0) = 0 AND w.goods_id IS NULL
), wide_ids AS (
    SELECT DISTINCT oid FROM proya_dataworks_dev.tmp_zx_1016_01 WHERE oid IS NOT NULL
)
SELECT e.pay_month, COUNT(*) AS erp_n, COUNT(w.oid) AS matched_n,
       COUNT(*) - COUNT(w.oid) AS unmatched_n,
       ROUND(100.0 * (COUNT(*) - COUNT(w.oid)) / COUNT(*), 2) AS unmatched_pct,
       MIN(CASE WHEN w.oid IS NOT NULL THEN e.oid END) AS example_matched_oid,
       MIN(CASE WHEN w.oid IS NULL THEN e.oid END) AS example_unmatched_oid
FROM eligible e
LEFT JOIN wide_ids w ON e.oid = w.oid
GROUP BY e.pay_month
ORDER BY e.pay_month
LIMIT 24;

-- ③ 同一天、同一商品链接、同一商家规格编码，对比不同平台规格 ID 的命中情况。
-- 范围限定到双抗精华实物商品。用 OID 对账，最后才按规格分组。
WITH versions AS (
    SELECT oid, pay_time, brand, platform_name, goods_id, spec_no, spec_id, trade_status,
           num, share_amount, refund_num, refund_amount,
           ROW_NUMBER() OVER (PARTITION BY shop_no, oid ORDER BY sync_modified DESC, id DESC) AS rn
    FROM proya_dataworks.dwd_multi_multi_erp_ys_orders_s_d
    WHERE ds = '20261121' AND shop_no = '1' AND oid IS NOT NULL AND TRIM(oid) <> ''
), example_orders AS (
    SELECT oid, goods_id, spec_no, spec_id FROM versions
    WHERE rn = 1 AND brand = '珀莱雅' AND platform_name IN ('淘宝', '天猫')
      AND SUBSTR(pay_time, 1, 10) = '2024-07-20'
      AND goods_id = '613869112484' AND spec_no = 'PLYSKJH330'
      AND trade_status NOT IN (20, 80) AND CAST(num AS DOUBLE) > 0 AND CAST(share_amount AS DOUBLE) > 0
      AND COALESCE(CAST(refund_amount AS DOUBLE), 0) = 0 AND COALESCE(refund_num, 0) = 0
), wide_ids AS (
    SELECT DISTINCT oid FROM proya_dataworks_dev.tmp_zx_1016_01 WHERE oid IS NOT NULL
)
SELECT e.goods_id, e.spec_no, e.spec_id, COUNT(*) AS erp_n, COUNT(w.oid) AS matched_n,
       COUNT(*) - COUNT(w.oid) AS unmatched_n, MIN(e.oid) AS example_oid
FROM example_orders e LEFT JOIN wide_ids w ON e.oid = w.oid
GROUP BY e.goods_id, e.spec_no, e.spec_id
ORDER BY e.spec_id LIMIT 100;
