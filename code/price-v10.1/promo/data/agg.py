"""读入 MaxCompute 拉回来的汇总表（fetch_mc.py 的输出），组装成和 preprocess.build 一样的结构。

本地不再接触订单明细：单品×日面板、两阶段峰值、渠道拆分、链接→单品映射、数据检查计数都已在 SQL 里算好。
之后的特征、建模、反事实、方案模拟、回测代码完全不变。

与明细模式的两处差别：
- 长尾单元的峰值 = 单元内各单品峰值按件数加权平均（明细模式是单元内所有件直接取分位数）；头部单品完全一致。
- 广告只能按 channel2 归并（media_group_by="point_map" 需要明细的 point_map，汇总表里没有）。
"""
from __future__ import annotations

import json
from pathlib import Path

import numpy as np
import pandas as pd

from promo.data import io_loaders
from promo.data import preprocess
from promo.config import Config
from promo.runtime import get_runtime
from promo.data.table_cache import read_csv_files

SUM_KEYS = {"checks": None, "channel_counts": ["channel"], "platform_counts": ["platform_name"],
            "refund_status_counts": ["refund_status"], "coupons": ["coupon"], "goods_map": ["goods_id", "sku"]}
CHUNK_SUMMARIES = ("sku_attr", *SUM_KEYS)
ORDER_RESULTS = ("sku_day", "sku_attr", "code_day", "goods_map", "checks")


def _read(d: Path, name: str, cache_dir=None) -> pd.DataFrame | None:
    """读一张汇总结果：单个 CSV，或一个目录下按日期切块的多个 CSV（合并）。计数类小表保留分块标记 _chunk。"""
    f = d / f"{name}.csv"
    if f.exists():
        df = read_csv_files([f], cache_dir)
    elif (d / name).is_dir():
        fs = sorted((d / name).glob("*.csv"))
        if not fs:
            return None
        df = read_csv_files(fs, cache_dir)
    else:
        return None
    df.columns = [c.strip().lower() for c in df.columns]
    return df if name in CHUNK_SUMMARIES else df.drop(columns="_chunk", errors="ignore")


def _num(df: pd.DataFrame, skip=()) -> pd.DataFrame:
    """把除 skip 以外的列转成数值；空串和 NULL 记为缺失。"""
    for c in df.columns:
        if c not in skip:
            df[c] = pd.to_numeric(df[c].replace({"": np.nan, "\\N": np.nan, "NULL": np.nan}), errors="coerce")
    return df


def apply_manifest(cfg, path, start=None, end=None, all_channels=False):
    """读取数清单 manifest.json，把取数时的口径（渠道、平台、单品字段、峰值分位、计件版本）写进设定，
    保证建模口径与取数口径一致；建模日期超出取数范围时报错。"""
    cfg.mc.order_quantity_version = None
    if not path.exists():
        return
    manifest = json.loads(path.read_text(encoding="utf-8"))
    cfg.mc.tables = manifest.get("tables", cfg.mc.tables)
    if manifest.get("schema_version") != 1:
        return  # 历史 manifest 没有提供完整口径
    settings = manifest["settings"]
    cfg.mc.order_quantity_version = settings.get("order_quantity_version")
    scope = cfg.scope
    scope.start = start or manifest["start"]
    scope.end = end or manifest["end"]
    if not manifest["start"] <= scope.start <= scope.end <= manifest["end"]:
        raise ValueError("建模日期超出了本批 CSV 的取数范围")
    channels = tuple(settings["model_channels"]) or None
    if all_channels and channels:
        raise ValueError("--all-channels 需要取数时设置 model_channels = []")
    scope.model_channels = channels
    scope.platforms = tuple(settings["platforms"])
    scope.brand = settings["brand"]
    scope.ad_channel_keywords = tuple(settings["ad_channel_keywords"])
    cfg.product.sku_key = settings["rules"]["sku_key"]
    cfg.feature.peak_quantile = settings["rules"]["peak_quantile"]
    cfg.mc.channel_cols = settings["channel_cols"]


def load_tables(cfg: Config, *, start=None, end=None, all_channels=False) -> dict:
    """读入一批汇总结果并校验口径版本（赠品映射版本、主品计件版本必须整批一致），
    再整理成与明细模式相同的表结构，后面的特征和建模代码不用区分来源。"""
    d = Path(cfg.source.data_dir)
    apply_manifest(cfg, d / "manifest.json", start, end, all_channels)
    agg = {}
    for name in [*ORDER_RESULTS, "channel_counts", "source_day", "quantity_bridge", "expense_day",
                 "platform_counts", "refund_status_counts", "coupons", "products", "promotions", "live"]:
        agg[name] = _read(d, name, get_runtime(cfg).work_dir)
    missing = [n for n in ["sku_day", "sku_attr", "checks", "expense_day", "products", "promotions"] if agg[n] is None]
    if missing:
        raise FileNotFoundError(f"{d} 下缺少汇总结果：{missing}（先运行 fetch_mc）")
    expected = cfg.mc.order_quantity_version
    versions = set()
    for name in ORDER_RESULTS:
        df = agg[name]
        if df is None:
            continue
        if cfg.feature.use_gift:
            if "gift_mapping_version" not in df or not df["gift_mapping_version"].eq("1").all():
                raise ValueError(f"{name} 包含旧口径数据，请用新版 fetch_mc 从订单重新生成汇总")
        if "order_quantity_version" in df:
            found = set(df["order_quantity_version"].unique())
            if found - {"1", "2"}:
                raise ValueError(f"{name} 包含无效的主品计件口径")
            versions.update(map(int, found))
        else:
            versions.add(0)
    if len(versions) != 1 or (expected is not None and expected not in versions):
        raise ValueError("同一批汇总的主品计件口径不一致，请重新生成汇总")
    cfg.mc.order_quantity_version = versions.pop()
    for name in ("quantity_bridge", "channel_counts"):
        frame = agg.get(name)
        if frame is None:
            continue
        if "order_quantity_version" in frame:
            if not frame["order_quantity_version"].eq(str(cfg.mc.order_quantity_version)).all():
                raise ValueError(f"{name} 主品计件口径不一致")
        elif cfg.mc.order_quantity_version == 2:
            raise ValueError(f"{name} 缺少新版订单口径标记")
    if cfg.mc.order_quantity_version == 2 and agg["source_day"] is None:
        raise ValueError("新版汇总缺少 source_day 订单来源日表")
    # 保留计数表的分块日期，由各次建模或回测按范围合计。
    agg["sku_day"] = _num(agg["sku_day"], skip=("sku", "dt"))
    agg["sku_attr"] = _num(agg["sku_attr"], skip=("sku", "series", "third_category", "_chunk"))
    if agg.get("code_day") is not None:
        agg["code_day"] = _num(agg["code_day"], skip=("code", "sku", "dt"))
    for name, keys in SUM_KEYS.items():
        if agg.get(name) is None:
            continue
        agg[name] = _num(agg[name], skip=(*(keys or ()), "_chunk"))

    # 给特征代码用的"原表"
    ex = _num(agg["expense_day"], skip=("dt", "big_product_name"))
    inv = {v: k for k, v in cfg.mc.channel_cols.items()}
    long = []
    for c in [c for c in ex.columns if c.startswith("spend_")]:
        ch = inv.get(c[len("spend_"):], "其他")
        x = ex[["dt", "big_product_name", c]].rename(columns={c: "spend"})
        x = x[x["spend"].fillna(0) != 0]
        long.append(x.assign(channel2=ch))
    ex = pd.concat(long, ignore_index=True) if long else pd.DataFrame(columns=["dt", "big_product_name", "spend", "channel2"])
    ex = ex.rename(columns={"dt": "date_time"}).assign(channel1=cfg.scope.ad_channel_keywords[0], point_map="")
    tables = {
        "_agg": agg,
        "products": io_loaders.clean("products", agg["products"]),
        "promotions": io_loaders.clean("promotions", agg["promotions"]),
        "expense": io_loaders.clean("expense", ex.astype({"spend": str})),
        "live": io_loaders.clean("live", agg["live"]) if agg.get("live") is not None else None,
        "live_fees": None,
        # 只用来告诉检查代码这些表在 SQL 里用到了
        "erp_detail": pd.DataFrame() if cfg.mc.tables.get("erp_detail") else None,
        "erp_main": pd.DataFrame() if cfg.mc.tables.get("erp_main") else None,
        "self_live": pd.DataFrame() if cfg.mc.tables.get("self_live") else None,
    }
    lf = d / cfg.source.files.get("live_fees", "live_fees.csv")
    if lf.exists():
        tables["live_fees"] = io_loaders.clean("live_fees", pd.read_csv(lf, dtype=str, keep_default_na=False))
    return tables


def _scope_summaries(agg: dict, cfg: Config) -> dict:
    """计数类小表按建模日期范围筛选分块后合计。部分重叠的分块只能整块计入。"""
    summaries = agg.copy()
    for name in CHUNK_SUMMARIES:
        df = agg.get(name)
        if df is None:
            continue
        if "_chunk" in df:
            bounds = df["_chunk"].str.extract(r"^(\d{4}-\d{2}-\d{2})_(\d{4}-\d{2}-\d{2})$")
            # 旧手工导出的计数表可能没有日期。部分重叠块只能按整块使用。
            included = bounds[0].isna() | (bounds[0].le(cfg.scope.end) & bounds[1].ge(cfg.scope.start))
            df = df.loc[included].drop(columns="_chunk")
        if name in SUM_KEYS:
            keys = SUM_KEYS[name]
            df = (df.sum(numeric_only=True).to_frame().T if keys is None
                  else df.groupby(keys, as_index=False).sum(numeric_only=True))
        summaries[name] = df
    return summaries


def _log_from_checks(agg: dict) -> dict:
    """把 SQL 算好的各项计数整理成数据检查用的日志字典（匹配率、退款、未匹配件数等）。"""
    c = agg["checks"].iloc[0].to_dict()
    g = lambda k: float(c.get(k, 0) or 0)  # noqa: E731
    dedup = max(g("orders_dedup"), 1)
    log = dict(
        orders_raw=int(g("orders_raw")), orders_platform=int(g("orders_platform")), dup_oid_rows=int(g("dup_oid_rows")),
        erp_match_rate=round(g("erp_matched") / dedup, 4), erp_main_match_rate=round(g("erp_main_matched") / dedup, 4),
        erp_detail_dup_oid=0,
        presale_unpaid_orders=int(g("presale_unpaid_orders")), presale_unpaid_amount=round(g("presale_unpaid_amount"), 2),
        erp_vs_order_share_equal_share=round(g("share_equal") / max(g("share_both"), 1), 4),
        erp_vs_order_share_diff_amount=round(g("share_diff_amount"), 2),
        refund_full_orders=int(g("refund_full_orders")), refund_partial_orders=int(g("refund_partial_orders")),
        refund_status5_but_erp_no_refund=int(g("refund_status5_but_erp_no_refund")),
        erp_refund_but_status_not5=int(g("erp_refund_but_status_not5")),
        commission_imputed_orders=int(g("commission_imputed_orders")),
        items_total=int(g("items_total")), items_unmatched=int(g("items_unmatched")),
        items_cost_missing=int(g("items_cost_missing")),
        orders_without_main_item=int(g("orders_kept") - g("orders_with_main")),
    )
    for key in ("order_refunds", "missing_order_paid", "gift_mapped_orders", "gift_fallback_orders", "main_to_gift", "gift_cost_missing"):
        if key in c:
            log[key] = int(g(key))
    if g("num_known") > 0:
        log["num_eq_main_items_share"] = round(g("num_eq_main_items") / g("num_known"), 4)
        log["num_vs_items_examples"] = []
    for key in ("orders_with_main", "orders_with_purchase_qty", "multi_pack_orders", "multi_pack_unmapped_combos"):
        if key in c:
            log[key] = int(g(key))
    if "self_live_suborders" in c:
        log["self_live_suborder_matched"] = round(g("self_live_matched") / max(g("self_live_suborders"), 1), 4)
    if agg.get("channel_counts") is not None:
        cc = agg["channel_counts"]
        log["channel_mix_orders"] = dict(zip(cc["channel"], cc["n"].astype(int)))
    return log


def _keep_channels(sd: pd.DataFrame, cfg: Config, inv: dict, money: list, log: dict) -> pd.DataFrame:
    """只保留建模渠道。SQL 已按渠道过滤时（达播列为 0）不动；
    否则用分渠道的件数和实付在本地近似扣除：件数类按件数比例、金额类按实付比例缩放。
    近似的局限：峰值价（peak1/peak2）里仍含达播成交，佣金按实付比例分摊。重新拉数（SQL 已带渠道过滤）可消除。"""
    keep = cfg.scope.model_channels
    if not keep:
        return sd
    log["model_channels"] = "、".join(keep)
    drop_suf = [s for s, n in inv.items() if n not in keep and f"units_{s}" in sd]
    keep_suf = [s for s, n in inv.items() if n in keep and f"units_{s}" in sd]
    if not drop_suf or not keep_suf:
        log["channel_filter"] = "无分渠道列，未过滤"
        return sd
    du = sd[[f"units_{s}" for s in drop_suf]].fillna(0).sum(axis=1)
    if float(du.sum()) == 0:
        log["channel_filter"] = "SQL 已按渠道过滤"
        log["excluded_channel_units_share"] = 0.0
        return sd
    sd = sd.copy()
    ku = sd[[f"units_{s}" for s in keep_suf]].fillna(0).sum(axis=1)
    kp = sd[[f"paid_{s}" for s in keep_suf]].fillna(0).sum(axis=1)
    fu = (ku / sd["units"].where(sd["units"] > 0)).fillna(0).clip(0, 1)
    fp = (kp / sd["paid"].where(sd["paid"] > 0)).fillna(fu).clip(0, 1)
    log["excluded_channel_units_share"] = round(float(1 - ku.sum() / max(sd["units"].sum(), 1e-9)), 4)
    log["channel_filter"] = "本地近似（峰值价仍含达播成交；建议用新版 SQL 重新拉 sku_day）"
    quantity_columns = {"units", "units_gross", "orders_gross", "refund_orders", "refund_units"}
    for c in money:
        sd[c] = sd[c] * (fu if c in quantity_columns else fp)
    sd["units"] = ku.where(sd["units"] > 0, 0.0)
    return sd


def build_pre(tables: dict, cfg: Config) -> dict:
    """汇总模式下的预处理：组装单品×日面板、分渠道件数、两阶段峰值、单品属性与分层、活动和达播的展开。
    返回的结构与 preprocess.build（明细模式）一致。"""
    agg = _scope_summaries(tables["_agg"], cfg)
    log = _log_from_checks(agg)
    basis = {0: "旧汇总按编码位置计件", 1: "ERP num", 2: "订单宽表主品编码位置"}
    log["order_quantity_basis"] = basis[cfg.mc.order_quantity_version]
    products = preprocess.clean_products(tables["products"], cfg)
    dates = pd.date_range(cfg.scope.start, cfg.scope.end, freq="D")

    sd = agg["sku_day"].copy()
    sd["date"] = pd.to_datetime(sd["dt"])
    sd = sd[(sd["date"] >= dates[0]) & (sd["date"] <= dates[-1]) & sd["sku"].ne("")]
    money = ["units", "units_gross", "orders_gross", "refund_orders", "retail", "sales", "paid", "comm", "pfund",
             "gift_cost", "cogs", "pfee", "pfee_base"]
    money.extend(c for c in ("refund_units", "retail_sales_valid", "retail_paid_valid") if c in sd)
    inv = {v: k for k, v in cfg.mc.channel_cols.items()}
    inv["other"] = "其他达播"
    ch = []
    for suf, name in inv.items():
        if f"units_{suf}" in sd:
            ch.append(sd[["sku", "date"]].assign(channel=name, units=sd[f"units_{suf}"], paid=sd[f"paid_{suf}"]))
    sku_day_channel = pd.concat(ch, ignore_index=True)
    sku_day_channel = sku_day_channel[sku_day_channel["units"].fillna(0) != 0]
    sd = _keep_channels(sd, cfg, inv, money, log)
    sku_day = sd[["sku", "date", *money]].fillna({c: 0.0 for c in money})
    peak_counts = ["n_peak1", "n_peak2"] if cfg.mc.order_quantity_version == 2 else ["n_peak"]
    sku_peak = sd[["sku", "date", "peak1", "peak2", *peak_counts]]

    # 单品属性：系列和类目取 SQL 结果，成交额按当前时间范围重算（回测截断时随之变化）
    meta = agg["sku_attr"].groupby("sku").agg(series=("series", "max"), third_category=("third_category", "max"))
    tot = sku_day.groupby("sku").agg(paid_total=("paid", "sum"), units_total=("units", "sum"))
    attr = tot.join(meta, how="left").fillna({"series": "未知", "third_category": "未知"}).reset_index()
    attr = attr[["sku", "series", "third_category", "paid_total", "units_total"]]
    tiers = preprocess.tiering(attr, len(dates), cfg)
    act_days, act_meta = preprocess.promo_activities(tables["promotions"], attr, cfg, log)

    gm = None
    if agg.get("goods_map") is not None and len(agg["goods_map"]):
        gm = agg["goods_map"].copy()
        gm["share"] = gm["n"] / gm.groupby("goods_id")["n"].transform("sum")
    tables = preprocess.live_scope(tables, cfg, log)
    live_sku, live_meta, goods_map = preprocess.live_activities(tables, None, cfg, log, goods_map=gm)
    meta_all = pd.concat([act_meta, live_meta], ignore_index=True)
    code_day = None
    if agg.get("code_day") is not None:
        cd = agg["code_day"].copy()
        cd["date"] = pd.to_datetime(cd["dt"])
        fields = ["code", "sku", "date", "n", "paid", "sales"]
        if "n_paid" in cd:
            fields.append("n_paid")
        code_day = cd.loc[cd["date"].between(dates[0], dates[-1]), fields]
    return dict(code_day=code_day, products=products, items=None, sku_day=sku_day, sku_day_channel=sku_day_channel, sku_peak=sku_peak,
                sku_attr=attr, tiers=tiers, act_days=act_days, live_sku=live_sku, act_meta=meta_all,
                goods_map=goods_map, dates=dates, log=log, agg=agg)
