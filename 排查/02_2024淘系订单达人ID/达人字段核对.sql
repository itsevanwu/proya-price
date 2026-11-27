-- 按支付日、平台和子订单号去重。重复行中任一行有有效值，即视为该子单有值。
WITH normalized AS (
    SELECT SUBSTR(pay_time, 1, 10) AS dt, platform_name, oid,
           LOWER(TRIM(talent_id)) AS tid, LOWER(TRIM(talent_nm)) AS nick
    FROM proya_a.tmp_wxf_mmm_orders_v101_refresh_20261116
    WHERE pm BETWEEN '2024-01' AND '2024-12'
      AND SUBSTR(pay_time, 1, 10) BETWEEN '2024-01-01' AND '2024-12-31'
      AND platform_name IN ('天猫', '淘宝') AND oid IS NOT NULL
), orders AS (
    SELECT dt, platform_name, oid,
           MAX(CASE WHEN tid IS NOT NULL AND tid NOT IN ('', '0', '-', 'null', 'none', 'nan', '未知') THEN 1 ELSE 0 END) AS has_id,
           MAX(CASE WHEN nick IS NOT NULL AND nick NOT IN ('', '0', '-', 'null', 'none', 'nan', '未知') THEN 1 ELSE 0 END) AS has_name
    FROM normalized
    GROUP BY dt, platform_name, oid
)
SELECT dt, platform_name, COUNT(*) AS orders_n, SUM(has_id) AS with_id,
       SUM(has_name) AS with_name, SUM(has_id * has_name) AS with_both
FROM orders
GROUP BY dt, platform_name
ORDER BY dt, platform_name
LIMIT 1000;
