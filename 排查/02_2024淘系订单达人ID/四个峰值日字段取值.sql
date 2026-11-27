-- 每个峰值日按原始记录行数展示最常见的 5 组 ID / 昵称，不导出子单号。
WITH counts AS (
    SELECT SUBSTR(pay_time, 1, 10) AS dt,
           COALESCE(talent_id, '<SQL NULL>') AS id_value,
           COALESCE(talent_nm, '<SQL NULL>') AS name_value,
           COUNT(*) AS raw_rows
    FROM proya_a.tmp_wxf_mmm_orders_v101_refresh_20261116
    WHERE platform_name IN ('天猫', '淘宝')
      AND pm IN ('2024-03', '2024-05', '2024-10')
      AND SUBSTR(pay_time, 1, 10) IN ('2024-03-04', '2024-05-20', '2024-10-21', '2024-10-31')
    GROUP BY SUBSTR(pay_time, 1, 10), talent_id, talent_nm
), ranked AS (
    SELECT counts.*, ROW_NUMBER() OVER (PARTITION BY dt ORDER BY raw_rows DESC, id_value, name_value) AS rn
    FROM counts
)
SELECT dt, id_value, name_value, raw_rows
FROM ranked
WHERE rn <= 5
ORDER BY dt, rn
LIMIT 20;
