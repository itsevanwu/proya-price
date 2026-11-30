"""在 MaxCompute 上完成订单级预处理的 SQL（MaxCompute / Hive 语法）。

和 preprocess.py 的 pandas 逻辑一一对应：
  淘系订单按 oid 去重，按宽表 refund_status 判断退款，按订单 share_amount 计算实付。
  ERP 补商品链接、平台费及对账信息。 自播 / 达播 / 货架标签 → product_codes 拆件 →
  主品/赠品 → 按零售价权重分摊金额、赠品成本、佣金、平台费 → 单品×日汇总（含两阶段峰值）。

所有查询只读，结果都是汇总表，按日期切块后每块远小于 1 万行。
写法上刻意避开反斜杠转义（正则只用字符类），以免不同引擎对字符串转义理解不同。
本模块的 SQL 已在 DuckDB 上（经 sqlglot 从 Hive 语法转写）与 pandas 版本逐项核对过；
MaxCompute 上首次运行建议先跑一个月。

输出（name → 粒度）：
  sku_day        单品×日：件数、金额、成本、平台费、峰值分位数、分渠道件数和实付
  sku_attr       单品：系列、类目、净实付、净件数（按块汇总，本地再合并）
  goods_map      链接 goods_id × 单品：主品件数（本地算占比）
  expense_day    日×大单品：按 channel2 分列的花费
  checks         一行：数据检查用的各种计数
  channel_counts 渠道 × 订单数
  platform_counts / refund_status_counts / coupons：小表
  products / promotions：原表直接取（行数少）
  live / live_window_issues：按日展开的达播排期 / 成交区间核对清单
"""
from __future__ import annotations

from datetime import date, timedelta

from promo.data.fetch.config import Config

NUM_RE = "^-?[0-9]+([.][0-9]+)?([eE]-?[0-9]+)?$"
ORDER_QUANTITY_VERSION = 2


def N(expr: str) -> str:
    """字符串/数值 → DOUBLE；脏值（#N/A、/、空）→ NULL。"""
    return f"(CASE WHEN CAST({expr} AS STRING) RLIKE '{NUM_RE}' THEN CAST({expr} AS DOUBLE) END)"


def S(expr: str) -> str:
    """空字符串和常见脏值 → NULL。"""
    return (f"(CASE WHEN TRIM(CAST({expr} AS STRING)) IN ('', '#N/A', '#REF!', '#DIV/0!', '/', '无', 'nan', 'NULL', 'null') "
            f"THEN NULL ELSE TRIM(CAST({expr} AS STRING)) END)")


def _in(vals) -> str:
    """把列表写成 SQL 的 IN 列表，单引号转义。"""
    return ", ".join("'" + str(v).replace("'", "''") + "'" for v in vals)


def _where(cfg: Config, table: str, *conds: str) -> str:
    """拼 WHERE：配置里该表的筛选条件 + 传入的条件。"""
    extra = cfg.where.get(table, "")
    cs = [c for c in (extra, *conds) if c]
    return ("WHERE " + " AND ".join(f"({c})" for c in cs)) if cs else ""


def _has(cfg: Config, name: str) -> bool:
    """配置里是否提供了这张（可选）表。"""
    return bool(cfg.tables.get(name))


_LIVE_TOKEN = r"(([0-9]{4})[./])?([0-9]{1,2})[./]([0-9]{1,2})"
_LIVE_DATE = f"^{_LIVE_TOKEN}$"


def _live_date_iso(token: str, fallback_year: str) -> str:
    """把“2026.1.7”或“1.7”这样的日期片段转成 YYYY-MM-DD 的 SQL 表达式；缺年份时用参照年份。"""
    year = f"COALESCE(NULLIF(REGEXP_EXTRACT({token}, '{_LIVE_DATE}', 2), ''), {fallback_year})"
    month = f"LPAD(REGEXP_EXTRACT({token}, '{_LIVE_DATE}', 3), 2, '0')"
    day = f"LPAD(REGEXP_EXTRACT({token}, '{_LIVE_DATE}', 4), 2, '0')"
    return f"CONCAT({year}, '-', {month}, '-', {day})"


def _live_window_ctes(cfg: Config) -> list[str]:
    """达人专场排期的“成交区间”文本 → 逐段起止日期，并标出格式或日期有问题的片段。
    原文形如“2025.10.21-10.24&10.31-11.11”，用 & 分段，段内用 - 表示起止。"""
    source = cfg.live_source_key
    # 针对原表已知的一行年份笔误，保留原文及修正标记以便回查。
    known_typo = ("TRIM(product_id) = '998270791065' AND TRIM(live_date) = '2026/1/7' "
                  "AND TRIM(transaction_dates) = '2016.1.7-2026.2.11'")
    first_explicit_year = r"([0-9]{4})[./][0-9]{1,2}[./][0-9]{1,2}"
    first_year = f"COALESCE(NULLIF(REGEXP_EXTRACT(first_token, '{_LIVE_DATE}', 2), ''), reference_year)"
    # 日期中的 M/D 保留，只把完整区间后、M.D 前的斜杠当作分隔。
    slash_separator = r"/(?=[0-9]{1,2}[.][0-9]{1,2}(?:[-&]|$))"
    # 末尾附一个标记再分段，把原文结尾的空段也留给核对清单。
    return [f"""live_source_rows AS (
  SELECT {S('product_id')} AS goods_id, {S('influencer')} AS influencer,
         TRIM(live_date) AS broadcast_date, transaction_dates,
         CASE WHEN {known_typo} THEN 1 ELSE 0 END AS corrected_year,
         CASE WHEN {known_typo} THEN '2026.1.7-2026.2.11' ELSE TRIM(transaction_dates) END AS dates
  FROM {cfg.tables[source]} {_where(cfg, source)}
)""", f"""live_windows AS (
  SELECT *, COALESCE(NULLIF(REGEXP_EXTRACT(dates, '{first_explicit_year}', 1), ''),
                     NULLIF(REGEXP_EXTRACT(broadcast_date, '^([0-9]{{4}})[./-]', 1), '')) AS reference_year,
         REGEXP_REPLACE(REPLACE(REGEXP_REPLACE(COALESCE(dates, ''), '[ 　]', ''), '＆', '&'),
                        '{slash_separator}', '&') AS segments
  FROM live_source_rows
)""", """live_parts AS (
  SELECT *, REGEXP_REPLACE(segment_with_end, '#$', '') AS segment
  FROM live_windows LATERAL VIEW EXPLODE(SPLIT(CONCAT(segments, '#'), '&')) s AS segment_with_end
)""", """live_segments AS (
  SELECT *, SPLIT_PART(segment, '-', 1) AS first_token,
         COALESCE(NULLIF(SPLIT_PART(segment, '-', 2), ''), segment) AS last_token
  FROM live_parts
)""", f"""live_intervals AS (
  SELECT *, {_live_date_iso('first_token', 'reference_year')} AS first_date,
         {_live_date_iso('last_token', first_year)} AS last_date
  FROM live_segments
)""", f"""live_checked AS (
  SELECT *, CASE
    WHEN goods_id IS NULL OR goods_id NOT RLIKE '^[0-9]+$' THEN '商品ID无效'
    WHEN influencer IS NULL THEN '达人缺失'
    WHEN segment NOT RLIKE '^{_LIVE_TOKEN}(-{_LIVE_TOKEN})?$' THEN '成交区间格式无效'
    WHEN first_date IS NULL OR last_date IS NULL
      OR NOT ISDATE(first_date, 'yyyy-mm-dd') OR NOT ISDATE(last_date, 'yyyy-mm-dd') THEN '成交日期无效'
    WHEN first_date > last_date THEN '结束日早于开始日'
  END AS issue
  FROM live_intervals
)"""]


def _live_ctes(cfg: Config, start: str, end: str) -> list[str]:
    """达播日维表 lv（商品链接 × 日 → 达人）。按成交区间时把每段展开到日；同一链接同一天李佳琦优先。"""
    source = cfg.live_source_key
    if cfg.live_date_basis == "transaction_dates":
        first, last = date.fromisoformat(start), date.fromisoformat(end)
        days = ",".join(str(first + timedelta(days=i)) for i in range((last - first).days + 1))
        return _live_window_ctes(cfg) + [f"""lv AS (
  SELECT goods_id, live_date,
         CASE WHEN MAX(CASE WHEN influencer = '李佳琦' THEN 1 ELSE 0 END) = 1
              THEN '李佳琦' ELSE '二梯队达播' END AS expert_name
  FROM live_checked LATERAL VIEW EXPLODE(SPLIT('{days}', ',')) d AS live_date
  WHERE issue IS NULL AND live_date BETWEEN first_date AND last_date
  GROUP BY goods_id, live_date
)"""]
    day = "SUBSTR(CAST(live_date AS STRING), 1, 10)"
    return [f"""lv AS (
  SELECT {S('goods_id')} AS goods_id, {day} AS live_date, MAX({S('expert_name')}) AS expert_name
  FROM {cfg.tables[source]} {_where(cfg, source, f"{day} BETWEEN '{start}' AND '{end}'")}
  GROUP BY {S('goods_id')}, {day}
)"""]


def base_ctes(cfg: Config, start: str, end: str) -> str:
    """单品明细（it3）之前的全部 CTE。start / end：支付日期 'YYYY-MM-DD'（含两端）。"""
    t, pc = cfg.tables, cfg.rules
    rng = f"SUBSTR(CAST(pay_time AS STRING), 1, 10) BETWEEN '{start}' AND '{end}'"
    ctes = []
    # 订单：平台、日期；淘宝重复 oid 只保留一行（金额相同）
    ctes.append(f"""o0 AS (
  SELECT CAST(oid AS STRING) AS oid, SUBSTR(CAST(pay_time AS STRING), 1, 10) AS pay_date,
         {S('product_codes')} AS product_codes,
         {N('total_amount')} AS total_amount, {N('share_amount')} AS share_amount,
         {N('tot_comsn_amt')} AS tot_comsn_amt, {S('talent_id')} AS talent_id, {S('talent_nm')} AS talent_nm,
         {N('refund_status')} AS refund_status, tm_promotion_desc,
         ROW_NUMBER() OVER (PARTITION BY CAST(oid AS STRING) ORDER BY CAST(pay_time AS STRING)) AS rn
  FROM {t['orders']} {_where(cfg, 'orders', f"platform_name IN ({_in(cfg.platforms)})", rng)}
)""")
    ctes.append("o1 AS (SELECT * FROM o0 WHERE rn = 1)")
    if _has(cfg, "erp_detail"):
        shop_col = ", CAST(shop_no AS STRING) AS shop_no" if cfg.erp_scoped_snapshot else ""
        shop_group = ", shop_no" if cfg.erp_scoped_snapshot else ""
        share_col = ", tid_share" if cfg.erp_scoped_snapshot else ""
        erp_f = [rng]
        ctes.append(f"""d0 AS (
  SELECT CAST(oid AS STRING) AS oid, CAST(tid AS STRING) AS tid{shop_col}{share_col}, {S('goods_id')} AS goods_id,
         {N('num')} AS qty, {N('share_amount')} AS erp_share, {N('refund_amount')} AS refund_amount,
         {N('refund_num')} AS refund_num, {N('trade_status')} AS trade_status,
         ROW_NUMBER() OVER (PARTITION BY CAST(oid AS STRING) ORDER BY CAST(tid AS STRING)) AS rn
  FROM {t['erp_detail']} {_where(cfg, 'erp_detail', *erp_f)}
)""")
        ctes.append("d1 AS (SELECT * FROM d0 WHERE rn = 1)")
        if cfg.erp_scoped_snapshot:
            parent_share, share_join = "d.tid_share", ""
        else:
            ctes.append("tidsum AS (SELECT tid, SUM(erp_share) AS tid_share FROM d1 GROUP BY tid)")
            parent_share, share_join = "ts.tid_share", " LEFT JOIN tidsum ts ON d.tid = ts.tid"
        if _has(cfg, "erp_main"):
            ctes.append(f"""m1 AS (
  SELECT CAST(tid AS STRING) AS tid{shop_col}, MAX({N('pay_status')}) AS pay_status, MAX({N('platform_cost')}) AS platform_cost
  FROM {t['erp_main']} {_where(cfg, 'erp_main')} GROUP BY CAST(tid AS STRING){shop_group}
)""")
            mjoin = "LEFT JOIN m1 m ON d.tid = m.tid"
            if cfg.erp_scoped_snapshot:
                mjoin += " AND d.shop_no = m.shop_no"
            mcols = "m.pay_status, m.platform_cost"
        else:
            mjoin, mcols = "", "CAST(NULL AS DOUBLE) AS pay_status, CAST(NULL AS DOUBLE) AS platform_cost"
        ctes.append(f"""o2 AS (
  SELECT o.*, d.tid, d.goods_id, d.qty, d.erp_share, d.refund_amount, d.refund_num, d.trade_status, {mcols},
         {parent_share} AS tid_share, CASE WHEN d.tid IS NOT NULL THEN 1 ELSE 0 END AS has_erp
  FROM o1 o LEFT JOIN d1 d ON o.oid = d.oid {mjoin}{share_join}
)""")
    else:
        ctes.append("""o2 AS (
  SELECT o.*, CAST(NULL AS STRING) AS tid, CAST(NULL AS STRING) AS goods_id, CAST(NULL AS DOUBLE) AS qty,
         CAST(NULL AS DOUBLE) AS erp_share, CAST(NULL AS DOUBLE) AS refund_amount, CAST(NULL AS DOUBLE) AS refund_num,
         CAST(NULL AS DOUBLE) AS trade_status, CAST(NULL AS DOUBLE) AS pay_status, CAST(NULL AS DOUBLE) AS platform_cost,
         CAST(NULL AS DOUBLE) AS tid_share, 0 AS has_erp
  FROM o1 o
)""")
    # 预售未付尾款；收入口径
    ctes.append("""o3 AS (
  SELECT o2.*,
         CASE WHEN trade_status = 20 OR (trade_status = 80 AND pay_status = 1) THEN 1 ELSE 0 END AS presale_unpaid,
         share_amount AS paid_src,
         CASE WHEN refund_status = 5 THEN 1.0 ELSE 0.0 END AS status5
  FROM o2
)""")
    pf = "0.0"
    if cfg.rules.platform_funded_keywords:
        parts = [f"COALESCE({N(f'REGEXP_EXTRACT(tm_promotion_desc, ' + chr(39) + k + '[^|:]*:省([0-9.]+)元' + chr(39) + ', 1)')}, 0)"
                 for k in cfg.rules.platform_funded_keywords]
        pf = " + ".join(parts)
    use_pfee = "CASE WHEN tid_share > 0 THEN platform_cost * erp_share / tid_share END" if cfg.rules.use_erp_platform_cost \
        else "CAST(NULL AS DOUBLE)"
    ctes.append(f"""o4 AS (
  SELECT o3.*,
         CASE WHEN has_erp = 1 THEN LEAST(GREATEST(COALESCE(
                CASE WHEN COALESCE(erp_share, paid_src) > 0 THEN refund_amount / COALESCE(erp_share, paid_src) END,
                CASE WHEN qty > 0 THEN refund_num / qty END,
                status5), 0.0), 1.0)
              ELSE status5 END AS erp_refund_frac,
         {use_pfee} AS pfee_o,
         CASE WHEN (talent_id IS NOT NULL OR talent_nm IS NOT NULL) AND tot_comsn_amt IS NULL
              THEN {cfg.rules.default_commission_rate} * paid_src ELSE COALESCE(tot_comsn_amt, 0.0) END AS commission,
         CASE WHEN (talent_id IS NOT NULL OR talent_nm IS NOT NULL) AND tot_comsn_amt IS NULL THEN 1 ELSE 0 END AS comm_imputed,
         {pf} AS platform_funded
  FROM o3
)""")
    # 渠道标签：自播 > 达播 > 货架
    joins, chan = [], "'货架'"
    if _has(cfg, cfg.live_source_key) and _has(cfg, "erp_detail"):
        ctes.extend(_live_ctes(cfg, start, end))
        joins.append("LEFT JOIN lv ON o.goods_id = lv.goods_id AND o.pay_date = lv.live_date")
        chan = "COALESCE(lv.expert_name, '货架')"
    if _has(cfg, "self_live"):
        ctes.append(f"""sl AS (SELECT DISTINCT CAST(sub_order AS STRING) AS sub_order FROM {t['self_live']} {_where(cfg, 'self_live')})""")
        joins.append("LEFT JOIN sl ON o.oid = sl.sub_order")
        chan = f"CASE WHEN sl.sub_order IS NOT NULL THEN '自播' ELSE {chan} END"
    ctes.append(f"""o5 AS (
  SELECT o.*, {chan} AS channel, 1.0 - o.status5 AS keep, 1 AS k,
         CASE WHEN qty >= 1 AND qty = FLOOR(qty) THEN 1 ELSE 0 END AS has_purchase_qty,
         CASE WHEN qty >= 1 AND qty = FLOOR(qty) THEN qty ELSE 1.0 END AS erp_qty
  FROM o4 o {' '.join(joins)}
)""")
    # 产品主数据：编码去后缀、去重（未删除、有成本优先）、主品/赠品
    code_norm = "REGEXP_REPLACE(TRIM(CAST(product_code AS STRING)), '[-_][0-9]+$', '')"
    del_flag = "CASE WHEN LOWER(COALESCE(CAST(deleted AS STRING), 'false')) = 'true' THEN 1 ELSE 0 END"
    ctes.append(f"""p0 AS (
  SELECT {code_norm} AS code_norm, {N('retail_price')} AS retail_price, {N('product_cost')} AS product_cost,
         {S('product_type')} AS product_type, {S(pc.sku_key)} AS sku, {S('series')} AS series,
         {S('third_category')} AS third_category,
         ROW_NUMBER() OVER (PARTITION BY {code_norm}
                            ORDER BY {del_flag} ASC, CASE WHEN {N('product_cost')} IS NULL THEN 1 ELSE 0 END ASC) AS rn
  FROM {t['products']} {_where(cfg, 'products', f"brand IS NULL OR brand = '{cfg.brand}'" if cfg.brand else '')}
)""")
    ctes.append(f"""p1 AS (
  SELECT code_norm, retail_price, product_cost, sku, series, third_category,
         CASE WHEN product_type IN ({_in(pc.gift_types)}) OR SUBSTR(code_norm, 1, 2) IN ({_in(pc.gift_code_prefixes)}) THEN 'gift'
              WHEN product_type IN ({_in(pc.main_types)}) OR retail_price > 0 THEN 'main' ELSE 'unknown' END AS prole
  FROM p0 WHERE rn = 1
)""")
    # 先匹配完整主赠组合，每个主品编码位置计一件。
    ctes.append(f"""rules_distinct AS (
  SELECT DISTINCT TRIM(final_code_combination) AS combination,
         {S('main_product_code')} AS main_codes, {S('gift_product_code')} AS gift_codes
  FROM {t['gift_mapping']} {_where(cfg, 'gift_mapping', 'final_code_combination IS NOT NULL')}
)""")
    ctes.append("""rules AS (
  SELECT combination, MAX(main_codes) AS main_codes, MAX(gift_codes) AS gift_codes
  FROM rules_distinct GROUP BY combination HAVING COUNT(1) = 1
)""")
    ctes.append("""order_roles AS (
  SELECT o.oid, CASE WHEN r.combination IS NULL THEN o.product_codes ELSE r.main_codes END AS codes,
         CASE WHEN r.combination IS NOT NULL THEN 'main' END AS mapped_role
  FROM o1 o LEFT JOIN rules r ON o.product_codes = r.combination
  UNION ALL
  SELECT o.oid, r.gift_codes AS codes, 'gift' AS mapped_role
  FROM o1 o JOIN rules r ON o.product_codes = r.combination WHERE r.gift_codes IS NOT NULL
)""")
    ctes.append("""it0 AS (
  SELECT o.oid, o.mapped_role, REGEXP_REPLACE(TRIM(code), '[-_][0-9]+$', '') AS code_norm
  FROM order_roles o LATERAL VIEW EXPLODE(SPLIT(REGEXP_REPLACE(o.codes, '[|]', ','), ',')) e AS code
  WHERE o.codes IS NOT NULL
)""")
    ctes.append("""it1 AS (
  SELECT i.oid, i.code_norm, i.mapped_role, p.prole AS old_role, COALESCE(i.mapped_role, p.prole, 'unmatched') AS prole, p.retail_price, p.product_cost,
         p.sku, p.series, p.third_category
  FROM it0 i LEFT JOIN p1 p ON i.code_norm = p.code_norm
)""")
    ctes.append("gift AS (SELECT oid, SUM(COALESCE(product_cost, 0.0)) AS gift_cost_order FROM it1 WHERE prole = 'gift' GROUP BY oid)")
    ctes.append("""mainw AS (
  SELECT oid, AVG(retail_price) AS avg_rp, COUNT(1) AS n_main,
         MAX(CASE WHEN mapped_role IS NOT NULL THEN 1 ELSE 0 END) AS has_gift_mapping
  FROM it1 WHERE prole = 'main' GROUP BY oid
)""")
    ctes.append("""it2 AS (
  SELECT i.oid, i.code_norm, i.retail_price, i.product_cost, i.sku, i.series, i.third_category,
         COALESCE(i.retail_price, mw.avg_rp, 1.0) AS w_raw, 1 AS k
  FROM it1 i JOIN mainw mw ON i.oid = mw.oid WHERE i.prole = 'main'
)""")
    ctes.append("wsum AS (SELECT oid, SUM(w_raw) AS ws, COUNT(1) AS n_main FROM it2 GROUP BY oid)")
    ctes.append("""cr AS (
  SELECT 1 AS k, PERCENTILE_APPROX(product_cost / retail_price, 0.5) AS cost_rate
  FROM it2 WHERE product_cost IS NOT NULL AND retail_price > 0
)""")
    ctes.append("""it3a AS (
  SELECT i.oid, i.code_norm, o.pay_date, o.keep, o.channel, o.goods_id, i.sku, i.series, i.third_category,
         i.retail_price, i.product_cost, CASE WHEN ws.ws > 0 THEN i.w_raw / ws.ws ELSE 1.0 / ws.n_main END AS w,
         o.total_amount, o.paid_src,
         o.commission, o.platform_funded, o.pfee_o, COALESCE(g.gift_cost_order, 0.0) AS gift_cost_order,
         cr.cost_rate
  FROM it2 i JOIN wsum ws ON i.oid = ws.oid JOIN o5 o ON i.oid = o.oid
  LEFT JOIN gift g ON i.oid = g.oid JOIN cr ON i.k = cr.k
)""")
    ctes.append("""it3 AS (
  SELECT oid, code_norm, pay_date, keep, channel, goods_id, sku, series, third_category, w,
         total_amount * w AS sales, paid_src * w AS paid, commission * w AS comm, platform_funded * w AS pfund,
         gift_cost_order * w AS gift_cost, pfee_o * w AS pfee,
         COALESCE(product_cost, retail_price * cost_rate) AS cogs,
         COALESCE(retail_price, total_amount * w) AS retail
  FROM it3a
)""")
    return "WITH " + ",\n".join(ctes)


def _chan_where(cfg: Config) -> str:
    """建模渠道过滤（v9：默认只保留货架、自播）。渠道分布、数据检查不过滤。"""
    keep = cfg.model_channels
    return f" WHERE channel IN ({_in(list(keep))})" if keep else ""


def q_sku_day(cfg: Config, start: str, end: str) -> str:
    """核心结果：单品 × 支付日 的毛件、退款件、净件、各项金额和成本、分渠道件数与实付，
    以及两阶段价格比的线性 10% 分位（规范到手价、极限到手价）。"""
    q = cfg.rules.peak_quantile
    chans = list(cfg.channel_cols.items())
    known = _in([c for c, _ in chans])
    ch_cols = []
    for c, suf in chans:
        ch_cols.append(f"SUM(CASE WHEN channel = '{c}' THEN keep ELSE 0.0 END) AS units_{suf}")
        ch_cols.append(f"SUM(CASE WHEN channel = '{c}' THEN paid * keep ELSE 0.0 END) AS paid_{suf}")
    ch_cols.append(f"SUM(CASE WHEN channel NOT IN ({known}) THEN keep ELSE 0.0 END) AS units_other")
    ch_cols.append(f"SUM(CASE WHEN channel NOT IN ({known}) THEN paid * keep ELSE 0.0 END) AS paid_other")
    # 取线性分位数的相邻两件。近似分位数会随 ERP 连接引起的执行顺序改变。
    def percentile(stage):
        pos, rank, value = f"pos{stage}", f"rank{stage}", f"ratio{stage}"
        fraction = f"({pos} - FLOOR({pos}))"
        return (f"SUM(CASE WHEN {rank} = FLOOR({pos}) THEN {value} * (1 - {fraction}) "
                f"WHEN {rank} = CEIL({pos}) THEN {value} * {fraction} END)")

    return base_ctes(cfg, start, end) + f""",
priced AS (
  SELECT it3.*, CASE WHEN retail > 0 THEN sales / retail END AS ratio1,
         CASE WHEN retail > 0 THEN paid / retail END AS ratio2 FROM it3{_chan_where(cfg)}
),
ranked AS (
  SELECT priced.*,
         ROW_NUMBER() OVER (PARTITION BY sku, pay_date ORDER BY ratio1 ASC NULLS LAST) AS rank1,
         ROW_NUMBER() OVER (PARTITION BY sku, pay_date ORDER BY ratio2 ASC NULLS LAST) AS rank2,
         1 + (COUNT(ratio1) OVER (PARTITION BY sku, pay_date) - 1) * {q} AS pos1,
         1 + (COUNT(ratio2) OVER (PARTITION BY sku, pay_date) - 1) * {q} AS pos2
  FROM priced
)
SELECT 1 AS gift_mapping_version, {ORDER_QUANTITY_VERSION} AS order_quantity_version, sku, pay_date AS dt,
       SUM(keep) AS units, COUNT(1) AS units_gross, SUM(1 - keep) AS refund_units,
       SUM(w) AS orders_gross, SUM(w * (1.0 - keep)) AS refund_orders,
       SUM(retail * keep) AS retail, SUM(sales * keep) AS sales, SUM(paid * keep) AS paid, SUM(comm * keep) AS comm,
       SUM(pfund * keep) AS pfund, SUM(gift_cost * keep) AS gift_cost, SUM(cogs * keep) AS cogs,
       SUM(COALESCE(pfee, 0.0) * keep) AS pfee,
       SUM(CASE WHEN pfee IS NOT NULL THEN paid * keep ELSE 0.0 END) AS pfee_base,
       {percentile(1)} AS peak1,
       {percentile(2)} AS peak2,
       COUNT(CASE WHEN retail > 0 AND sales IS NOT NULL THEN 1 END) AS n_peak1,
       COUNT(CASE WHEN retail > 0 AND paid IS NOT NULL THEN 1 END) AS n_peak2,
       SUM(CASE WHEN sales IS NOT NULL THEN retail * keep END) AS retail_sales_valid,
       SUM(CASE WHEN paid IS NOT NULL THEN retail * keep END) AS retail_paid_valid,
       {(','+chr(10)+'       ').join(ch_cols)}
FROM ranked GROUP BY sku, pay_date"""


def q_code_day(cfg: Config, start: str, end: str) -> str:
    """产品编码（10 码）× 日 的成交件数和成交额（不扣退款：退款不改变成交价），用于按"每个编码的最高成交价"定常态日。"""
    return base_ctes(cfg, start, end) + f"""
SELECT 1 AS gift_mapping_version, {ORDER_QUANTITY_VERSION} AS order_quantity_version,
       code_norm AS code, sku, pay_date AS dt, COUNT(1) AS n, COUNT(paid) AS n_paid, SUM(paid) AS paid, SUM(sales) AS sales
FROM it3{_chan_where(cfg)} GROUP BY code_norm, sku, pay_date"""


def q_sku_attr(cfg: Config, start: str, end: str) -> str:
    """单品属性：系列、三级类目、净实付、净件数。"""
    return base_ctes(cfg, start, end) + f"""
SELECT 1 AS gift_mapping_version, {ORDER_QUANTITY_VERSION} AS order_quantity_version,
       sku, MAX(series) AS series, MAX(third_category) AS third_category,
       SUM(paid * keep) AS paid_total, SUM(keep) AS units_total
FROM it3{_chan_where(cfg)} GROUP BY sku"""


def q_goods_map(cfg: Config, start: str, end: str) -> str:
    """商品链接 × 单品 的主品件数，用来把达播排期的链接对应到单品。"""
    return base_ctes(cfg, start, end) + f"""
SELECT 1 AS gift_mapping_version, {ORDER_QUANTITY_VERSION} AS order_quantity_version, goods_id, sku,
       COUNT(1) AS n FROM it3 WHERE goods_id IS NOT NULL GROUP BY goods_id, sku"""


def q_channel_counts(cfg: Config, start: str, end: str) -> str:
    """各渠道的去重子单数。"""
    return base_ctes(cfg, start, end) + f"""
SELECT {ORDER_QUANTITY_VERSION} AS order_quantity_version, channel, COUNT(1) AS n FROM o5 GROUP BY channel"""


def q_checks(cfg: Config, start: str, end: str) -> str:
    """一行数据检查计数：原始行数、去重、ERP 匹配、预售、退款、未匹配件数、自播匹配等。"""
    t = cfg.tables
    rng = f"SUBSTR(CAST(pay_time AS STRING), 1, 10) BETWEEN '{start}' AND '{end}'"
    sl = ""
    if _has(cfg, "self_live"):
        sl = f""",
slc AS (
  SELECT COUNT(1) AS self_live_suborders, SUM(CASE WHEN o.oid IS NOT NULL THEN 1 ELSE 0 END) AS self_live_matched, 1 AS k
  FROM (SELECT DISTINCT CAST(sub_order AS STRING) AS sub_order FROM {t['self_live']} {_where(cfg, 'self_live', rng)}) s
  LEFT JOIN o1 o ON s.sub_order = o.oid
)"""
    return base_ctes(cfg, start, end) + f""",
raw AS (SELECT COUNT(1) AS orders_raw, 1 AS k FROM {t['orders']} {_where(cfg, 'orders', rng)}),
plat AS (SELECT COUNT(1) AS orders_platform, 1 AS k FROM o0),
dd AS (SELECT COUNT(1) AS orders_dedup, 1 AS k FROM o1),
e AS (
  SELECT 1 AS k, SUM(has_erp) AS erp_matched, SUM(CASE WHEN pay_status IS NOT NULL THEN 1 ELSE 0 END) AS erp_main_matched,
         SUM(presale_unpaid) AS presale_unpaid_orders,
         SUM(CASE WHEN presale_unpaid = 1 THEN COALESCE(erp_share, share_amount, 0.0) ELSE 0.0 END) AS presale_unpaid_amount,
         SUM(CASE WHEN has_erp = 1 AND erp_share IS NOT NULL AND share_amount IS NOT NULL THEN 1 ELSE 0 END) AS share_both,
         SUM(CASE WHEN has_erp = 1 AND erp_share IS NOT NULL AND share_amount IS NOT NULL
                   AND ABS(erp_share - share_amount) < 0.01 THEN 1 ELSE 0 END) AS share_equal,
         SUM(CASE WHEN has_erp = 1 AND erp_share IS NOT NULL AND share_amount IS NOT NULL
                  THEN erp_share - share_amount ELSE 0.0 END) AS share_diff_amount
  FROM o3
),
r AS (
  SELECT 1 AS k, COUNT(1) AS orders_kept, SUM(status5) AS order_refunds, COUNT(1) - COUNT(paid_src) AS missing_order_paid,
         SUM(CASE WHEN has_erp = 1 AND erp_refund_frac >= 0.999 THEN 1 ELSE 0 END) AS refund_full_orders,
         SUM(CASE WHEN has_erp = 1 AND erp_refund_frac > 0.001 AND erp_refund_frac < 0.999 THEN 1 ELSE 0 END) AS refund_partial_orders,
         SUM(CASE WHEN has_erp = 1 AND status5 = 1 AND erp_refund_frac <= 0.001 THEN 1 ELSE 0 END) AS refund_status5_but_erp_no_refund,
         SUM(CASE WHEN has_erp = 1 AND status5 = 0 AND erp_refund_frac > 0.001 THEN 1 ELSE 0 END) AS erp_refund_but_status_not5,
         SUM(comm_imputed) AS commission_imputed_orders,
         SUM(pfee_base_flag) AS orders_with_pfee
  FROM (SELECT o4.*, CASE WHEN pfee_o IS NOT NULL THEN 1 ELSE 0 END AS pfee_base_flag FROM o4) x
),
itc AS (
  SELECT 1 AS k, COUNT(1) AS items_total, SUM(CASE WHEN old_role IS NULL THEN 1 ELSE 0 END) AS items_unmatched,
         COUNT(DISTINCT CASE WHEN mapped_role IS NOT NULL THEN oid END) AS gift_mapped_orders,
         SUM(CASE WHEN mapped_role = 'gift' AND old_role = 'main' THEN 1 ELSE 0 END) AS main_to_gift,
         SUM(CASE WHEN prole = 'gift' AND product_cost IS NULL THEN 1 ELSE 0 END) AS gift_cost_missing,
         SUM(CASE WHEN prole = 'main' AND product_cost IS NULL THEN 1 ELSE 0 END) AS items_cost_missing
  FROM it1
),
nm AS (
  SELECT 1 AS k, COUNT(1) AS orders_with_main,
         SUM(o.has_purchase_qty) AS orders_with_purchase_qty,
         SUM(CASE WHEN o.erp_qty > 1 THEN 1 ELSE 0 END) AS multi_pack_orders,
         SUM(CASE WHEN o.erp_qty > 1 AND mw.has_gift_mapping = 0
                   AND o.product_codes RLIKE '[|,]' THEN 1 ELSE 0 END) AS multi_pack_unmapped_combos
  FROM mainw mw JOIN o5 o ON mw.oid = o.oid
){sl}
SELECT 1 AS gift_mapping_version, {ORDER_QUANTITY_VERSION} AS order_quantity_version,
       raw.orders_raw, plat.orders_platform, plat.orders_platform - dd.orders_dedup AS dup_oid_rows, dd.orders_dedup,
       e.erp_matched, e.erp_main_matched, e.presale_unpaid_orders, e.presale_unpaid_amount,
       e.share_both, e.share_equal, e.share_diff_amount,
       r.orders_kept, r.order_refunds, r.missing_order_paid, r.refund_full_orders, r.refund_partial_orders, r.refund_status5_but_erp_no_refund,
       r.erp_refund_but_status_not5, r.commission_imputed_orders,
       itc.items_total, itc.items_unmatched, itc.items_cost_missing,
       itc.gift_mapped_orders, r.orders_kept - itc.gift_mapped_orders AS gift_fallback_orders, itc.main_to_gift, itc.gift_cost_missing,
       nm.orders_with_main, nm.orders_with_purchase_qty, nm.multi_pack_orders, nm.multi_pack_unmapped_combos
       {', slc.self_live_suborders, slc.self_live_matched' if sl else ''}
FROM raw JOIN plat ON raw.k = plat.k JOIN dd ON raw.k = dd.k JOIN e ON raw.k = e.k JOIN r ON raw.k = r.k
JOIN itc ON raw.k = itc.k JOIN nm ON raw.k = nm.k{' JOIN slc ON raw.k = slc.k' if sl else ''}"""


def q_source_day(cfg: Config, start: str, end: str) -> str:
    """逐支付日的宽表子单数，用来发现源数据断日。"""
    day = "SUBSTR(CAST(pay_time AS STRING), 1, 10)"
    filters = _where(cfg, 'orders', f"platform_name IN ({_in(cfg.platforms)})", f"{day} BETWEEN '{start}' AND '{end}'")
    return f"""SELECT {day} AS dt, COUNT(DISTINCT oid) AS source_orders
FROM {cfg.tables['orders']} {filters} GROUP BY {day}"""


def q_quantity_bridge(cfg: Config, start: str, end: str) -> str:
    """净件差异按顺序拆解，依次替换计件、预售和退款规则。"""
    return base_ctes(cfg, start, end) + f"""
SELECT {ORDER_QUANTITY_VERSION} AS order_quantity_version, i.sku, SUBSTR(o.pay_date, 1, 7) AS month,
       SUM(CASE WHEN presale_unpaid = 0 THEN erp_qty * (1 - erp_refund_frac) ELSE 0 END) AS old_units,
       SUM(CASE WHEN presale_unpaid = 0 THEN (1 - erp_qty) * (1 - erp_refund_frac) ELSE 0 END) AS quantity_delta,
       SUM(presale_unpaid * (1 - erp_refund_frac)) AS presale_delta,
       SUM(erp_refund_frac - status5) AS refund_delta,
       SUM(keep) AS new_units
FROM it1 i JOIN o5 o ON i.oid = o.oid
WHERE i.prole = 'main'{(" AND channel IN (" + _in(cfg.model_channels) + ")") if cfg.model_channels else ""}
GROUP BY i.sku, SUBSTR(o.pay_date, 1, 7)"""


def q_platform_counts(cfg: Config, start: str, end: str) -> str:
    """各平台的订单行数，用来核对淘宝 / 天猫的取值。"""
    rng = f"SUBSTR(CAST(pay_time AS STRING), 1, 10) BETWEEN '{start}' AND '{end}'"
    return f"""SELECT platform_name, COUNT(1) AS n FROM {cfg.tables['orders']} {_where(cfg, 'orders', rng)} GROUP BY platform_name"""


def q_refund_status_counts(cfg: Config, start: str, end: str) -> str:
    """退款状态的分布。"""
    rng = f"SUBSTR(CAST(pay_time AS STRING), 1, 10) BETWEEN '{start}' AND '{end}'"
    return (f"SELECT CAST(refund_status AS STRING) AS refund_status, COUNT(1) AS n FROM {cfg.tables['orders']} "
            f"{_where(cfg, 'orders', f'platform_name IN ({_in(cfg.platforms)})', rng)} GROUP BY CAST(refund_status AS STRING)")


def q_coupons(cfg: Config, start: str, end: str) -> str:
    """把优惠描述拆成“券名：省 X 元”，按券名汇总次数和金额，用来判断哪些券由平台出资。"""
    rng = f"SUBSTR(CAST(pay_time AS STRING), 1, 10) BETWEEN '{start}' AND '{end}'"
    return f"""WITH c0 AS (
  SELECT part FROM {cfg.tables['orders']}
  LATERAL VIEW EXPLODE(SPLIT(REGEXP_REPLACE(tm_promotion_desc, '[|]', '~'), '~')) e AS part
  {_where(cfg, 'orders', f"platform_name IN ({_in(cfg.platforms)})", rng, 'tm_promotion_desc IS NOT NULL')}
),
c1 AS (
  SELECT REGEXP_REPLACE(REGEXP_EXTRACT(part, '^([^:]+):省', 1), '[0-9]{{4}}年|[0-9]+月', '') AS coupon,
         {N("REGEXP_EXTRACT(part, ':省([0-9.]+)元', 1)")} AS saved
  FROM c0
)
SELECT coupon, COUNT(1) AS cnt, SUM(saved) AS saved FROM c1 WHERE coupon IS NOT NULL AND saved IS NOT NULL GROUP BY coupon"""


def q_expense_day(cfg: Config, start: str, end: str) -> str:
    """投放花费：日 × 大单品名，按渠道（货架 / 自播 / 李佳琦 / 二梯队达播）分列。"""
    dt = "SUBSTR(CAST(date_time AS STRING), 1, 10)"
    kw = " OR ".join(f"channel1 LIKE '%{k}%'" for k in cfg.ad_channel_keywords)
    known = _in(list(cfg.channel_cols))
    cols = [f"SUM(CASE WHEN channel2 = '{c}' THEN {N('spend')} ELSE 0.0 END) AS spend_{s}" for c, s in cfg.channel_cols.items()]
    cols.append(f"SUM(CASE WHEN channel2 NOT IN ({known}) OR channel2 IS NULL THEN {N('spend')} ELSE 0.0 END) AS spend_other")
    return f"""SELECT {dt} AS dt, big_product_name, {(', ').join(cols)}
FROM {cfg.tables['expense']} {_where(cfg, 'expense', kw, f"{dt} BETWEEN '{start}' AND '{end}'")}
GROUP BY {dt}, big_product_name"""


def q_gift_mapping(cfg: Config, start: str, end: str) -> str:
    """主赠映射表原样取回：完整编码组合 → 主品编码、赠品编码。"""
    return (f"SELECT final_code_combination, main_product_code, gift_product_code "
            f"FROM {cfg.tables['gift_mapping']} {_where(cfg, 'gift_mapping')}")


def q_products(cfg: Config, start: str, end: str) -> str:
    """产品主数据原样取回（只取本品牌）。"""
    return (f"SELECT product_code, product_name, third_category, single_name, product_grading, product_cost, retail_price, "
            f"deleted, brand, series, product_type, product_echelon, single_name_summary FROM {cfg.tables['products']} "
            f"{_where(cfg, 'products', f"brand IS NULL OR brand = '{cfg.brand}'" if cfg.brand else '')}")


def q_promotions(cfg: Config, start: str, end: str) -> str:
    """清洗后的活动排期原样取回。"""
    return f"SELECT * FROM {cfg.tables['promotions']} {_where(cfg, 'promotions')}"


def q_live(cfg: Config, start: str, end: str) -> str:
    """按日展开的达播排期：日期、商品链接、达人。"""
    if cfg.live_date_basis == "transaction_dates":
        return "WITH " + ",\n".join(_live_ctes(cfg, start, end)) + "\nSELECT live_date, goods_id, expert_name FROM lv"
    dates = f"SUBSTR(CAST(live_date AS STRING), 1, 10) BETWEEN '{start}' AND '{end}'"
    return f"SELECT live_date, goods_id, expert_name FROM {cfg.tables['live']} {_where(cfg, 'live', dates)}"


def q_live_window_issues(cfg: Config, start: str, end: str) -> str:
    """成交区间解析有问题或做过修正的片段清单，供人工核对。"""
    return "WITH " + ",\n".join(_live_window_ctes(cfg)) + """
SELECT DISTINCT goods_id, influencer, broadcast_date, transaction_dates, segment,
       first_date, last_date, COALESCE(issue, '已修正已知年份笔误') AS issue
FROM live_checked WHERE issue IS NOT NULL OR corrected_year = 1"""


# name → (查询函数, 是否按日期切块, 是否必需)
QUERIES = {
    "sku_day": (q_sku_day, True, True),
    "sku_attr": (q_sku_attr, True, True),
    "code_day": (q_code_day, True, True),
    "goods_map": (q_goods_map, True, False),
    "channel_counts": (q_channel_counts, True, True),
    "checks": (q_checks, True, True),
    "source_day": (q_source_day, True, True),
    "quantity_bridge": (q_quantity_bridge, True, False),
    "expense_day": (q_expense_day, True, True),
    "platform_counts": (q_platform_counts, True, True),
    "refund_status_counts": (q_refund_status_counts, True, True),
    "coupons": (q_coupons, True, True),
    "gift_mapping": (q_gift_mapping, False, True),
    "products": (q_products, False, True),
    "promotions": (q_promotions, False, True),
    "live": (q_live, True, False),
    "live_window_issues": (q_live_window_issues, False, False),
}


def available(cfg: Config) -> list[str]:
    """按配置里实际提供了哪些可选表，列出本次能执行的查询。"""
    out = []
    for name in QUERIES:
        if name in ("goods_map", "quantity_bridge") and not _has(cfg, "erp_detail"):
            continue
        if name == "live" and not _has(cfg, cfg.live_source_key):
            continue
        if name == "live_window_issues" and cfg.live_date_basis != "transaction_dates":
            continue
        out.append(name)
    return out
