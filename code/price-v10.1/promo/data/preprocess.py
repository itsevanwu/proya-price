"""订单 → 单品×日面板；活动排期 / 达播排期 → 活动×单品×日；长尾分层。

关键处理
1. 只保留淘宝/天猫订单；淘宝重复 oid 只算一次，优惠描述合并。
2. 实付取订单 share_amount，退款状态 5 整笔扣回。ERP 提供链接和平台费，以及旧口径对账。
3. 订单渠道标签：自播（oid 在 self live 的 sub_order 中）> 达播（goods_id + 支付日匹配达播排期）> 货架。
4. product_codes 按 | 拆出订单商品（重复位置逐件计数），关联主数据。
5. 完整组合命中机制表时按主赠两栏拆件；未命中时按 product_type（正装/套装 → 主品；赠品/小样/中样/物料 → 赠品）或 70 开头编码。
6. 主品件数、零售价合计和主品成本按主品编码位置计算。订单金额和赠品成本按零售价权重分摊一次。
"""
from __future__ import annotations

import re

import numpy as np
import pandas as pd

from promo.config import Config
from promo.data.io_loaders import GIFT_FIELDS, PROMO_SCOPE_COL
from promo.model.promo_math import live_period

_SAVE_RE = re.compile(r"([^|:]+):省([\d.]+)元")


def _norm_code(s: pd.Series) -> pd.Series:
    """产品编码去掉“-1”“_2”这类后缀，订单和主数据用同一种写法才能关联。"""
    return s.astype("string").str.strip().str.replace(r"[-_]\d+$", "", regex=True)


def clean_products(products: pd.DataFrame, cfg: Config) -> pd.DataFrame:
    """产品主数据清洗：只留本品牌；同一编码多行时未删除、有成本的优先；按类型和编码前缀区分主品与赠品。"""
    p = products.copy()
    if "brand" in p and cfg.scope.brand:
        p = p[(p["brand"].isna()) | (p["brand"] == cfg.scope.brand)]
    p["deleted_flag"] = p["deleted"].fillna("false").str.lower().eq("true")
    p["code_norm"] = _norm_code(p["product_code"])
    # 同一编码多行时：未删除优先、有成本优先
    p = (p.assign(_has_cost=p["product_cost"].notna())
           .sort_values(["deleted_flag", "_has_cost"], ascending=[True, False])
           .drop_duplicates("code_norm"))
    pc = cfg.product
    t = p["product_type"].fillna("")
    is_gift = (t.isin(pc.gift_types) | p["code_norm"].str.startswith(pc.gift_code_prefixes).fillna(False)).astype(bool)
    is_main = (t.isin(pc.main_types) | (~is_gift & p["retail_price"].gt(0).fillna(False))).astype(bool)
    p["role"] = np.where(is_gift, "gift", np.where(is_main, "main", "unknown"))
    return p.drop(columns="_has_cost")


def _filter_erp(df: pd.DataFrame, cfg: Config) -> pd.DataFrame:
    """ERP 表只保留本平台、本品牌的行（字段存在且有值时才筛）。"""
    d = df
    if "platform_name" in d and d["platform_name"].notna().any():
        d = d[d["platform_name"].isna() | d["platform_name"].isin(cfg.scope.erp_platforms)]
    if "brand" in d and d["brand"].notna().any() and cfg.scope.erp_brand:
        d = d[d["brand"].isna() | (d["brand"] == cfg.scope.erp_brand)]
    return d


def merge_erp(o: pd.DataFrame, erp_d: pd.DataFrame | None, erp_m: pd.DataFrame | None,
              cfg: Config, log: dict) -> pd.DataFrame:
    """使用订单实付和退款状态；ERP 提供链接、平台费及独立对账。"""
    o = o.copy()
    status5 = o["refund_status"].fillna(0).astype(int).eq(5)
    o["has_erp"] = False
    o["pfee"] = np.nan
    o["paid_src"] = o["share_amount"]
    o["refund_frac"] = status5.astype(float)
    log["order_refunds"] = int(status5.sum())
    log["missing_order_paid"] = int(o["paid_src"].isna().sum())
    if erp_d is None:
        log["erp_detail"] = "无"
        o["goods_id"] = pd.NA
        o["num"] = np.nan
        return o
    d = _filter_erp(erp_d, cfg)
    log["erp_detail_dup_oid"] = int(d.duplicated("oid").sum())
    d = d.sort_values("tid", kind="stable").drop_duplicates("oid")
    cols = ["oid", "tid", "goods_id", "num", "refund_amount", "refund_num", "trade_status", "share_amount"]
    o = o.merge(d[cols].rename(columns={"share_amount": "erp_share"}), on="oid", how="left", validate="many_to_one")
    o["has_erp"] = o["tid"].notna()
    log["erp_match_rate"] = round(float(o["has_erp"].mean()), 4)

    # ERP Main：pay_status 按 tid 取 max；platform_cost 按 tid 内子单应收占比分摊
    if erp_m is not None:
        m = _filter_erp(erp_m, cfg)
        mm = m.groupby("tid").agg(pay_status=("pay_status", "max"), platform_cost=("platform_cost", "max"))
        o = o.merge(mm, left_on="tid", right_index=True, how="left")
        tid_sum = d.groupby("tid")["share_amount"].sum()
        denom = o["tid"].map(tid_sum)
        share = o["erp_share"].div(denom.where(denom > 0))
        if cfg.cost.use_erp_platform_cost:
            o["pfee"] = o["platform_cost"] * share
        log["erp_main_match_rate"] = round(float(o["pay_status"].notna().mean()), 4)
    else:
        o["pay_status"] = pd.NA
        log["erp_main"] = "无"

    # 对账 ERP 预售和退款标记。
    ts = o["trade_status"]
    ps = o["pay_status"]
    unpaid = (ts == 20).fillna(False) | ((ts == 80) & (ps == 1)).fillna(False)
    unpaid = unpaid.astype(bool)
    log["presale_unpaid_orders"] = int(unpaid.sum())
    log["presale_unpaid_amount"] = round(float(o.loc[unpaid, "erp_share"].fillna(o.loc[unpaid, "share_amount"]).sum()), 2)
    status5 = o["refund_frac"].eq(1)
    e_ok = o["has_erp"] & o["erp_share"].notna()
    both = e_ok & o["share_amount"].notna()
    diff = (o.loc[both, "erp_share"] - o.loc[both, "share_amount"]).abs()
    log["erp_vs_order_share_equal_share"] = round(float((diff < 0.01).mean()), 4) if both.any() else None
    log["erp_vs_order_share_diff_amount"] = round(float((o.loc[both, "erp_share"] - o.loc[both, "share_amount"]).sum()), 2)
    # 退款比例 = refund_amount / share_amount（ERP）；应收为 0 时按件数；无 ERP 的行退回 refund_status
    base = o["erp_share"].fillna(o["paid_src"])
    frac = o["refund_amount"].div(base.where(base > 0))
    by_num = o["refund_num"].div(o["num"].where(o["num"] > 0))
    frac = frac.fillna(by_num)
    frac = frac.where(o["has_erp"], status5.astype(float)).fillna(status5.astype(float))
    erp_frac = frac.clip(0, 1)
    e = o["has_erp"]
    log["refund_full_orders"] = int((e & (erp_frac >= 0.999)).sum())
    log["refund_partial_orders"] = int((e & (erp_frac > 0.001) & (erp_frac < 0.999)).sum())
    log["refund_status5_but_erp_no_refund"] = int((e & status5 & (erp_frac <= 0.001)).sum())
    log["erp_refund_but_status_not5"] = int((e & ~status5 & (erp_frac > 0.001)).sum())
    return o


def tag_channel(o: pd.DataFrame, self_live: pd.DataFrame | None, live: pd.DataFrame | None,
                cfg: Config, log: dict) -> pd.DataFrame:
    """给订单打渠道标签，优先级 自播 > 达播 > 货架：
    自播 = 子单号出现在自播订单表；达播 = 商品链接在支付日落在某位达人的排期内。"""
    o = o.copy()
    tags = {"货架": pd.Series(True, index=o.index)}
    o["live_expert"] = pd.NA
    if live is not None and o["goods_id"].notna().any():
        lv = _dedup_live(live)
        key = lv.set_index(["goods_id", "live_date"])["expert_name"]
        k = pd.MultiIndex.from_arrays([o["goods_id"], o["pay_date"]])
        o["live_expert"] = key.reindex(k).to_numpy()
        tags["达播"] = o["live_expert"].notna()
    if self_live is not None:
        so = set(self_live["sub_order"].dropna())
        tags["自播"] = o["oid"].isin(so)
        log["self_live_suborder_matched"] = round(len(so & set(o["oid"])) / max(len(so), 1), 4)
    o["channel"] = "货架"
    for c in reversed(cfg.feature.channel_priority):
        if c in tags:
            hit = tags[c]
            o.loc[hit, "channel"] = o.loc[hit, "live_expert"] if c == "达播" else c
    log["channel_mix_orders"] = o["channel"].value_counts().to_dict()
    return o


def _dedup_live(live: pd.DataFrame) -> pd.DataFrame:
    """达播排期去重：同一链接同一天只留一条。"""
    lv = live.dropna(subset=["live_date", "goods_id", "expert_name"]).copy()
    lv["live_date"] = pd.to_datetime(lv["live_date"].str[:10], errors="coerce")
    # 同一商品同一天取 max（按渠道 SQL 口径）
    return lv.groupby(["goods_id", "live_date"], as_index=False)["expert_name"].max()


def split_items(orders: pd.DataFrame, mapping: pd.DataFrame | None) -> pd.DataFrame:
    """先按完整组合区分角色，再拆件；同一个码可以同时出现在主品和赠品栏。"""
    if mapping is None:  # 合成订单使用生成器自带的商品分类
        parts = orders.assign(codes=orders["product_codes"], mapped_role=None)
    else:
        fields = list(GIFT_FIELDS)
        rules = mapping[fields].dropna(subset=[fields[0]]).drop_duplicates()
        # 同一组合有多种主赠定义时回退旧规则，与 SQL 一致。
        rules = rules[~rules[fields[0]].duplicated(keep=False)]
        joined = orders.merge(rules, left_on="product_codes", right_on=fields[0], how="left",
                              validate="many_to_one")
        hit = joined[fields[0]].notna()

        def group_rows(mask, column, role):
            rows = joined.loc[mask]
            return rows[orders.columns].assign(codes=rows[column], mapped_role=role)

        parts = pd.concat([
            group_rows(~hit, "product_codes", None),
            group_rows(hit & joined["main_product_code"].notna(), "main_product_code", "main"),
            group_rows(hit & joined["gift_product_code"].notna(), "gift_product_code", "gift"),
        ], ignore_index=True)
    return parts.assign(code=parts["codes"].str.split(r"[|,]", regex=True)).explode("code").drop(columns="codes")


def order_items(tables: dict, products: pd.DataFrame, cfg: Config, log: dict) -> pd.DataFrame:
    """每个主品编码位置一行，以 purchase_qty 记录件数。分摊金额为该行所有件的合计，未扣退款。"""
    o = tables["orders"].copy()
    log["orders_raw"] = len(o)
    o = o[o["platform_name"].isin(cfg.scope.platforms)]
    log["orders_platform"] = len(o)
    o["pay_date"] = pd.to_datetime(o["pay_time"].str[:10], errors="coerce")
    o = o[(o["pay_date"] >= cfg.scope.start) & (o["pay_date"] <= cfg.scope.end)]
    # 淘宝重复 oid：金额、编码相同，优惠描述不同 → 只算一次，描述合并
    dmask = o.duplicated("oid", keep=False)
    log["dup_oid_rows"] = int(o.duplicated("oid").sum())
    if dmask.any():
        desc = (o[dmask].groupby("oid")["tm_promotion_desc"]
                .agg(lambda s: "|".join(dict.fromkeys("|".join(s.dropna()).split("|"))) if s.notna().any() else pd.NA))
        o = o.drop_duplicates("oid")
        o.loc[o["oid"].isin(desc.index), "tm_promotion_desc"] = o["oid"].map(desc)

    o = merge_erp(o, tables.get("erp_detail"), tables.get("erp_main"), cfg, log)
    o = tag_channel(o, tables.get("self_live"), tables.get("live"), cfg, log)
    o["keep"] = 1.0 - o["refund_frac"]
    erp_qty = o["num"]
    has_purchase_qty = (erp_qty.ge(1) & erp_qty.mod(1).eq(0)).fillna(False)
    o["purchase_qty"] = 1  # 每个主品编码位置计一件。

    # 平台出资部分（按券名关键词）
    kws = cfg.cost.platform_funded_keywords
    if kws:
        def pf(s):
            if pd.isna(s):
                return 0.0
            return sum(float(v) for n, v in _SAVE_RE.findall(s) if any(k in n for k in kws))
        o["platform_funded"] = o["tm_promotion_desc"].map(pf)
    else:
        o["platform_funded"] = 0.0
    # 佣金：有达人但佣金为空 → 默认佣金率
    has_talent = o["talent_id"].notna() | o["talent_nm"].notna()
    o["commission"] = o["tot_comsn_amt"]
    o["commission_imputed"] = has_talent & o["commission"].isna()
    o.loc[o["commission_imputed"], "commission"] = cfg.cost.default_commission_rate * o.loc[o["commission_imputed"], "paid_src"]
    o["commission"] = o["commission"].fillna(0.0)
    log["commission_imputed_orders"] = int(o["commission_imputed"].sum())

    # 拆件
    it = split_items(o[["oid", "pay_date", "keep", "channel", "goods_id", "product_codes", "purchase_qty"]],
                     tables.get("gift_mapping"))
    it["code_norm"] = _norm_code(it["code"])
    it = it.merge(products[["code_norm", "role", "retail_price", "product_cost", cfg.product.sku_key,
                            "series", "third_category"]], on="code_norm", how="left")
    log["items_unmatched"] = int(it["role"].isna().sum())
    log["gift_mapped_orders"] = it.loc[it["mapped_role"].notna(), "oid"].nunique()
    log["gift_fallback_orders"] = len(o) - log["gift_mapped_orders"]
    log["main_to_gift"] = int((it["mapped_role"].eq("gift") & it["role"].eq("main")).sum())
    it["role"] = it["mapped_role"].combine_first(it["role"]).fillna("unmatched")
    log["items_total"] = len(it)
    log["gift_cost_missing"] = int((it["role"].eq("gift") & it["product_cost"].isna()).sum())

    # 赠品按现有机制分摊，ERP 购买份数仅用于质量检查。
    gift = it[it["role"] == "gift"].groupby("oid")["product_cost"].sum(min_count=1).fillna(0).rename("gift_cost_order")
    main = it[it["role"] == "main"].copy()
    main_orders = main.drop_duplicates("oid")
    multi_pack = main_orders["oid"].isin(o.loc[has_purchase_qty & erp_qty.gt(1), "oid"])
    unmapped_combo = main_orders["mapped_role"].isna() & main_orders["product_codes"].str.contains(r"[|,]", na=False)
    log.update(order_quantity_basis="订单宽表主品编码位置",
               orders_with_main=len(main_orders),
               orders_with_purchase_qty=int((has_purchase_qty & o["oid"].isin(main_orders["oid"])).sum()),
               multi_pack_orders=int(multi_pack.sum()),
               multi_pack_unmapped_combos=int((multi_pack & unmapped_combo).sum()))
    # 权重：零售价；缺失时用订单内主品零售价均值，仍缺则等权
    avg = main.groupby("oid")["retail_price"].transform("mean")
    main["w"] = main["retail_price"].fillna(avg).fillna(1.0)
    weights = main.groupby("oid")["w"]
    total_weight = weights.transform("sum")
    main["w"] = main["w"].div(total_weight.where(total_weight > 0)).fillna(1 / weights.transform("size"))
    no_main = set(o["oid"]) - set(main["oid"])
    log["orders_without_main_item"] = len(no_main)

    main = main.merge(o[["oid", "total_amount", "paid_src", "commission", "platform_funded", "pfee"]], on="oid")
    main = main.merge(gift, left_on="oid", right_index=True, how="left")
    main["gift_cost_order"] = main["gift_cost_order"].fillna(0)
    for src, dst in [("total_amount", "sales"), ("paid_src", "paid"), ("commission", "comm"),
                     ("platform_funded", "pfund"), ("gift_cost_order", "gift_cost")]:
        main[dst] = main[src] * main["w"]
    main["pfee"] = main["pfee"] * main["w"]  # 保留 NaN：没有 ERP Main 的订单按配置费率
    main["order_frac"] = main["w"]  # 订单数按权重分摊，便于按单计履约成本
    log["items_cost_missing"] = int(main["product_cost"].isna().sum())
    # 成本缺失：按零售价的中位成本率补
    rate = (main["product_cost"] / main["retail_price"]).median()
    main["cogs"] = main["product_cost"].fillna(main["retail_price"] * rate)
    main["retail"] = main["retail_price"].fillna(main["sales"])
    return main


MONEY_COLS = ["retail", "sales", "paid", "comm", "pfund", "gift_cost", "cogs"]


def daily_sku_panel(items: pd.DataFrame, cfg: Config) -> tuple[pd.DataFrame, pd.DataFrame]:
    """净值 = 按 keep（1 − 退款比例）加权。pfee 只在有 ERP Main 的订单上有值，另记其对应的实付 pfee_base。"""
    key = cfg.product.sku_key
    it = items.copy()
    k = it["keep"]
    for c in MONEY_COLS:
        it[c] = it[c] * k
    it["units"] = it["purchase_qty"] * k
    it["units_gross"] = it["purchase_qty"]
    it["refund_units"] = it["units_gross"] - it["units"]
    it["retail_sales_valid"] = it["retail"].where(it["sales"].notna())
    it["retail_paid_valid"] = it["retail"].where(it["paid"].notna())
    it["refund_orders"] = it["order_frac"] * (1 - k)
    it["orders_gross"] = it["order_frac"]
    has_fee = it["pfee"].notna()
    it["pfee_base"] = np.where(has_fee, it["paid"], 0.0)
    it["pfee"] = (it["pfee"] * k).fillna(0.0)
    cols = ["units", "units_gross", "refund_units", "retail_sales_valid", "retail_paid_valid", "orders_gross", "refund_orders", *MONEY_COLS, "pfee", "pfee_base"]
    df = it.groupby([key, "pay_date"])[cols].sum().reset_index().rename(columns={key: "sku", "pay_date": "date"})
    ch = (it.groupby([key, "pay_date", "channel"])[["units", "paid"]].sum().reset_index()
            .rename(columns={key: "sku", "pay_date": "date"}))
    return df, ch


def sku_attributes(items: pd.DataFrame, cfg: Config) -> pd.DataFrame:
    """单品属性：系列和类目取众数，净实付和净件数求和。"""
    key = cfg.product.sku_key
    it = items.assign(paid_net=items["paid"] * items["keep"], units_net=items["purchase_qty"] * items["keep"])
    g = it.groupby(key)
    attr = pd.DataFrame({
        "series": g["series"].agg(lambda s: s.mode().iat[0] if s.notna().any() else "未知"),
        "third_category": g["third_category"].agg(lambda s: s.mode().iat[0] if s.notna().any() else "未知"),
        "paid_total": g["paid_net"].sum(),
        "units_total": g["units_net"].sum(),
    }).reset_index().rename(columns={key: "sku"})
    return attr


def tiering(attr: pd.DataFrame, n_days: int, cfg: Config) -> pd.DataFrame:
    """头部 / 长尾分层：按净成交额从高到低累计到 head_cum_share 的单品各自一个建模单元，
    其余按系列合并为“长尾-系列名”；合并后日均件数仍过小的并入“长尾-其他”。"""
    pc = cfg.product
    a = attr.sort_values("paid_total", ascending=False).reset_index(drop=True)
    a["cum_share"] = a["paid_total"].cumsum() / a["paid_total"].sum()
    head = (a["cum_share"].shift(fill_value=0) < pc.head_cum_share) & (a.index < pc.head_max)
    a["unit"] = np.where(head, a["sku"], "长尾-" + a[pc.tail_group_by].astype(str))
    small = (a.groupby("unit")["units_total"].transform("sum") / n_days < pc.tail_min_units_per_day).to_numpy()
    a.loc[(~head).to_numpy() & small, "unit"] = "长尾-其他"
    a["tier"] = np.where(head, "head", "tail")
    return a


def series_tokens(text, fc) -> list[str]:
    """排期“系列线”拆成关键词，并去掉“系列”这类后缀：“红宝石系列、双抗系列” → ["红宝石", "双抗"]。

    主数据的系列名是“赋能鲜颜（红宝石）”，排期写的是“红宝石系列”，带着后缀匹配不上。
    """
    out = []
    for t in re.split(r"[、,，/;；\s]+", str(text)):
        for suffix in fc.series_suffixes:
            if t.endswith(suffix) and len(t) > len(suffix):
                t = t[:-len(suffix)]
                break
        if t:
            out.append(t)
    return out


def platform_nodes_decision(p: pd.DataFrame, cfg: Config) -> tuple[bool, str]:
    """平台节点行是否并入大促变量，返回（是否并入，写进数据检查的说明）。

    "auto"：建模范围内每个自然年都有平台节点行才并入。只有部分年份整理了平台节点时，
    并入会让大促变量在这些年份多覆盖很多天，而模型在其他年份学到的系数并不对应这些日子。
    """
    mode = cfg.feature.platform_nodes_as_events
    nodes = p[p["platform_node"]]
    if mode is True or mode is False:
        return bool(mode), "按配置并入" if mode else "按配置不并入"
    if not len(nodes):
        return False, "排期表没有平台节点行"
    start, end = pd.Timestamp(cfg.scope.start), pd.Timestamp(cfg.scope.end)
    years = set(range(start.year, end.year + 1))
    covered = set()
    for _, r in nodes.iterrows():
        if pd.notna(r["start"]) and pd.notna(r["end"]) and r["start"] <= end and r["end"] >= start:
            covered |= set(range(max(r["start"].year, start.year), min(r["end"].year, end.year) + 1))
    missing = sorted(years - covered)
    if missing:
        return False, f"未并入：{'、'.join(map(str, missing))} 年没有平台节点行，各年口径不一致"
    return True, "并入：建模范围内每年都有平台节点行"


def promo_activities(promos: pd.DataFrame, sku_attr: pd.DataFrame, cfg: Config, log: dict):
    """活动排期 → (活动, sku, date) 明细。"""
    p = promos.copy()
    log["promo_rows_raw"] = len(p)
    scope = p[PROMO_SCOPE_COL].fillna("")
    channel_match = scope.str.contains("|".join(cfg.scope.promo_channel_keywords))
    action = p.get("clean_action", pd.Series("", index=p.index)).fillna("").str.strip()
    source_channel = p.get("source_channel", pd.Series("", index=p.index)).fillna("").str.strip()
    p["calendar_2024"] = source_channel.ne("")
    p["platform_node"] = action.eq("大促标记")
    p["product_scope"] = p.get("product_scope", pd.Series("", index=p.index)).fillna("").str.strip()
    legacy_or_kept = action.eq("") | (action.eq("保留") & scope.str.contains("天猫旗舰店", regex=False))
    allowed = (
        ~p["calendar_2024"] & (legacy_or_kept | p["platform_node"])
        | source_channel.eq("天猫店铺") & action.eq("保留") & p["product_scope"].isin(["all", "sku", "series"])
    )
    p = p[channel_match & allowed & ~p["状态"].fillna("").str.contains("取消")].copy()
    log["promo_rows_taobao"] = len(p)
    p["start"] = pd.to_datetime(p["开始日期"], errors="coerce")
    p["end"] = pd.to_datetime(p["结束日期"], errors="coerce")
    p = p.dropna(subset=["start", "end"])
    in_window = (p["start"] <= pd.Timestamp(cfg.scope.end)) & (p["end"] >= pd.Timestamp(cfg.scope.start))
    p = p[(p["start"] <= p["end"]) & (~p["calendar_2024"] | in_window)].copy()
    p["act_id"] = p["序号"].fillna(pd.Series(range(len(p)), index=p.index).astype(str))
    p["act_name"] = p["活动名称"].fillna(p["优惠规则"].fillna("") + " " + p["开始日期"])
    if "activity_name_clean" in p:
        use_clean_name = p["calendar_2024"] & p["activity_name_clean"].fillna("").ne("")
        p.loc[use_clean_name, "act_name"] = p.loc[use_clean_name, "activity_name_clean"]
    event_name = p["act_name"].apply(lambda s: any(k in s for k in cfg.feature.event_keywords))
    calendar_event = p.get("is_big_promo", pd.Series("", index=p.index)).astype("string").eq("1").fillna(False)
    p["is_event"] = (event_name | (p["calendar_2024"] & calendar_event)) & p["系列线"].isna()
    # 平台节点是否并入大促变量：各年口径必须一致，否则同一个变量在训练期和测试期含义不同
    use_nodes, why = platform_nodes_decision(p, cfg)
    log["platform_nodes_as_events"] = why
    if use_nodes:
        p["is_event"] |= p["platform_node"]
    # 活动 → 单品。先处理点名了系列或单品的行，再处理写“其他”的行（= 同档期没被点名的单品）
    fc = cfg.feature
    matched, others = {}, []
    for i, r in p.loc[~p["platform_node"]].iterrows():
        if r["product_scope"] in {"sku", "series"}:
            match_column = "sku" if r["product_scope"] == "sku" else "series"
            skus = sku_attr.loc[sku_attr[match_column].eq(r["系列线"]), "sku"].tolist()
        elif pd.isna(r["系列线"]) or not str(r["系列线"]).strip():
            skus = sku_attr["sku"].tolist()
        else:
            toks = series_tokens(r["系列线"], fc)
            if any(t in fc.series_other_tokens for t in toks):
                others.append(i)
                continue
            names = [n for t in toks for n in fc.series_alias.get(t, [t])]
            m = sku_attr["sku"].astype(str).apply(lambda s: any(t in s for t in names)) | \
                sku_attr["series"].astype(str).apply(lambda s: any(t in s for t in names))
            skus = sku_attr.loc[m, "sku"].tolist()
        matched[i] = skus
    for i in others:
        r = p.loc[i]
        siblings = [j for j in matched if j != i and p.loc[j, "start"] == r["start"] and p.loc[j, "end"] == r["end"]
                    and pd.notna(p.loc[j, "系列线"]) and str(p.loc[j, "系列线"]).strip()]
        named = {s for j in siblings for s in matched[j]}
        # 没有同档期的点名行时无法判断“其他”指什么，按未匹配处理
        matched[i] = [s for s in sku_attr["sku"].tolist() if s not in named] if siblings else []
    rows = []
    for i, r in p.loc[~p["platform_node"]].iterrows():
        skus = matched[i]
        if not skus:
            log.setdefault("promo_no_sku_match", []).append(r["act_name"])
            continue
        days = pd.date_range(r["start"], r["end"], freq="D")
        rows.append(pd.MultiIndex.from_product([[r["act_id"]], skus, days], names=["act_id", "sku", "date"]).to_frame(index=False))
    ad = pd.concat(rows, ignore_index=True) if rows else pd.DataFrame(columns=["act_id", "sku", "date"])
    targets = p.loc[p["calendar_2024"] & p["product_scope"].isin(["sku", "series"]), "act_id"]
    base = p.loc[p["calendar_2024"] & p["product_scope"].eq("all"), "act_id"]
    if len(targets) and len(base):
        target_days = pd.MultiIndex.from_frame(ad.loc[ad["act_id"].isin(targets), ["sku", "date"]])
        overlaps = pd.MultiIndex.from_frame(ad[["sku", "date"]]).isin(target_days)
        ad = ad.loc[~(ad["act_id"].isin(base) & overlaps)].reset_index(drop=True)
    meta = p[["act_id", "act_name", "优惠规则", "价格档", "赠品档", "系列线", "start", "end", "is_event"]].reset_index(drop=True)
    meta["kind"] = np.where(p["platform_node"], "platform", "calendar")
    meta["expert"] = pd.NA
    meta["fixed_cost"] = meta["act_id"].map(lambda a: float(cfg.cost.activity_fixed_cost.get(a, 0.0)))
    meta["fixed_cost"] = meta["fixed_cost"] + meta["act_name"].map(lambda a: float(cfg.cost.activity_fixed_cost.get(a, 0.0)))
    return ad, meta


def live_activities(tables: dict, items: pd.DataFrame | None, cfg: Config, log: dict,
                    goods_map: pd.DataFrame | None = None):
    """达播排期 → goods_id → 单品；按 live_activity_grain 分组成活动；坑位费汇总到活动。
    返回 live_sku（sku, date, expert, w, act_id）、live_meta、goods_map。"""
    live = tables.get("live")
    empty = (pd.DataFrame(columns=["sku", "date", "expert", "w", "act_id"]),
             pd.DataFrame(columns=["act_id", "act_name", "kind", "expert", "start", "end", "fixed_cost"]),
             pd.DataFrame(columns=["goods_id", "sku", "share"]))
    no_goods = goods_map is None and (items is None or items["goods_id"].isna().all())
    if live is None or no_goods:
        log["live"] = "无达播排期或无 goods_id（需要 ERP 明细）"
        return empty
    if goods_map is not None:  # 汇总模式：SQL 已算好 goods_id × 单品 的件数和占比
        gm = goods_map.copy()
    else:
        key = cfg.product.sku_key
        gm = items[items["goods_id"].notna()].groupby(["goods_id", key])["purchase_qty"].sum().rename("n").reset_index()
        gm["share"] = gm["n"] / gm.groupby("goods_id")["n"].transform("sum")
        gm = gm.rename(columns={key: "sku"})
    gm = gm[gm["share"] >= cfg.feature.live_goods_min_share]
    gm["share"] = gm["share"] / gm.groupby("goods_id")["share"].transform("sum")

    lv = _dedup_live(live)
    lv = lv[(lv["live_date"] >= cfg.scope.start) & (lv["live_date"] <= cfg.scope.end)]
    log["live_rows_in_scope"] = len(lv)
    x = lv.merge(gm[["goods_id", "sku", "share"]], on="goods_id", how="left")
    um = x["sku"].isna()
    log["live_rows_goods_unmatched"] = int(lv["goods_id"].isin(set(lv["goods_id"]) - set(gm["goods_id"])).sum())
    x = x[~um].rename(columns={"live_date": "date", "expert_name": "expert", "share": "w"})
    grain = cfg.feature.live_activity_grain
    x["act_id"] = pd.array([live_period(e, d, grain) for e, d in zip(x["expert"], x["date"])], dtype="string")
    live_sku = x.groupby(["sku", "date", "expert", "act_id"], as_index=False)["w"].sum()
    live_sku["w"] = live_sku["w"].clip(upper=1.0)

    meta = live_sku.groupby("act_id").agg(expert=("expert", "first"), start=("date", "min"), end=("date", "max"),
                                          n_days=("date", "nunique"), n_sku=("sku", "nunique")).reset_index()
    meta["act_name"] = meta["act_id"].str.replace("LIVE|", "", regex=False).str.replace("|", " ", regex=False)
    meta["kind"] = "live"
    meta["is_event"] = False
    meta["优惠规则"] = ""
    # 坑位费
    fees = tables.get("live_fees")
    meta["fixed_cost"] = 0.0
    if fees is not None and len(fees):
        f = fees.dropna(subset=["live_date", "expert_name", "fee"]).copy()
        f["act_id"] = [live_period(e, d[:10], grain) for e, d in zip(f["expert_name"], f["live_date"])]
        fs = f.groupby("act_id")["fee"].sum()
        meta["fixed_cost"] = meta["act_id"].map(fs).fillna(0.0)
        log["live_fees_total"] = round(float(f["fee"].sum()), 2)
        log["live_fees_unmatched"] = round(float(fs[~fs.index.isin(meta["act_id"])].sum()), 2)
    else:
        log["live_fees"] = "无坑位费表，达播活动的固定投入按 0 计"
    return live_sku, meta, gm[["goods_id", "sku", "share"]]


def filter_channels(items: pd.DataFrame, cfg: Config, log: dict) -> pd.DataFrame:
    """只保留 cfg.scope.model_channels 的销量（默认去掉达播）。"""
    keep = cfg.scope.model_channels
    if not keep:
        return items
    m = items["channel"].isin(keep)
    log["model_channels"] = "、".join(keep)
    log["excluded_channel_units_share"] = round(float(items.loc[~m, "keep"].sum() / max(items["keep"].sum(), 1e-9)), 4)
    return items[m]


def live_scope(tables: dict, cfg: Config, log: dict) -> dict:
    """达播渠道不在建模渠道里时，不生成达播活动和达播变量。"""
    keep = cfg.scope.model_channels
    if keep and "达播" not in keep and tables.get("live") is not None:
        log["live_skipped"] = "达播渠道不在建模范围内，不评估达播"
        return {**tables, "live": None}
    return tables


def build(tables: dict, cfg: Config) -> dict:
    """预处理入口。汇总模式转给 agg.build_pre；明细模式在本地完成：订单拆件与分摊 → 单品×日面板 → 分层 → 活动和达播展开。"""
    if "_agg" in tables:  # MaxCompute 汇总模式
        from promo.data.agg import build_pre
        return build_pre(tables, cfg)
    log: dict = {}
    products = clean_products(tables["products"], cfg)
    items_all = order_items(tables, products, cfg, log)
    _, sku_day_channel = daily_sku_panel(items_all, cfg)  # 渠道分布用全部渠道
    items = filter_channels(items_all, cfg, log)
    sku_day, _ = daily_sku_panel(items, cfg)
    attr = sku_attributes(items, cfg)
    tables = live_scope(tables, cfg, log)
    dates = pd.date_range(cfg.scope.start, cfg.scope.end, freq="D")
    tiers = tiering(attr, len(dates), cfg)
    act_days, act_meta = promo_activities(tables["promotions"], attr, cfg, log)
    live_sku, live_meta, goods_map = live_activities(tables, items, cfg, log)
    meta = pd.concat([act_meta, live_meta], ignore_index=True)
    cd = (items.assign(n_paid=items["paid"].notna().astype(int)).groupby(["code_norm", cfg.product.sku_key, "pay_date"])[["purchase_qty", "n_paid", "paid", "sales"]].sum(min_count=1)
          .reset_index().rename(columns={"code_norm": "code", cfg.product.sku_key: "sku", "pay_date": "date",
                                         "purchase_qty": "n"}))
    return dict(code_day=cd, products=products, items=items, sku_day=sku_day, sku_day_channel=sku_day_channel,
                sku_attr=attr, tiers=tiers, act_days=act_days, live_sku=live_sku, act_meta=meta,
                goods_map=goods_map, dates=dates, log=log)
