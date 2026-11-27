-- 淘宝双抗精华 30ml 基本款，按平台子单号核对。
SELECT oid, pay_time, goods_name, spec_name, spec_no, goods_id, spec_id,
       num, share_amount, refund_num, refund_amount, trade_status
FROM proya_dataworks.dwd_multi_multi_erp_ys_orders_s_d
WHERE ds = '20261121' AND shop_no = '1'
  AND oid = '3836395623223702647'
ORDER BY sync_modified DESC, id DESC
LIMIT 1;

-- 对订单宽表直接来源查全表，对两张项目快照查覆盖期全部支付月，不限制业务日期或渠道。
SELECT '订单宽表直接来源' AS source_name, COUNT(*) AS hit_rows
FROM proya_dataworks_dev.tmp_zx_1016_01
WHERE oid = '3836395623223702647'
UNION ALL
SELECT '模型订单宽表快照', COUNT(*)
FROM proya_a.tmp_wxf_mmm_orders_v101_refresh_20261116
WHERE pm BETWEEN '2024-01' AND '2026-09'
  AND oid = '3836395623223702647'
UNION ALL
SELECT '项目裁剪后的ERP明细', COUNT(*)
FROM proya_a.tmp_wxf_mmm_erp_detail_v101_refresh_20261116
WHERE pm BETWEEN '2024-01' AND '2026-09'
  AND oid = '3836395623223702647';
