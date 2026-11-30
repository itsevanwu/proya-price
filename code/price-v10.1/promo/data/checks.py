"""接入数据后的质量检查。每条检查给出数值和判断，接真实数据时先跑 --checks-only。"""
from __future__ import annotations

import re

import numpy as np
import pandas as pd

from promo.config import Config

_SAVE_RE = re.compile(r"([^|:]+):省([\d.]+)元")


def feature_coverage_by_year(P) -> pd.DataFrame:
    """统计模型实际使用的面板变量。日期专属变量只统计对应年份。"""
    treatments, treatment_names = P.treatments()
    matrices = {
        "kpi": {"units": P.money["units"]},
        "treatment": dict(zip(treatment_names, treatments.transpose(2, 0, 1))),
        "control": dict(zip(P.control_names, P.controls.transpose(2, 0, 1))),
        "media": dict(zip(P.media_names, P.media.transpose(2, 0, 1))),
    }
    rows = []
    years = P.dates.year.to_numpy()
    for year in np.unique(years):
        period = years == year
        for group, variables in matrices.items():
            for name, values in variables.items():
                if group == "control" and name.startswith("pk_") and name[3:7] != str(year):
                    continue
                values = values[:, period]
                finite = np.isfinite(values)
                nonzero = finite & (np.abs(values) > 1e-9)
                rows.append(dict(year=year, group=group, feature=name, days=int(period.sum()),
                                 nonzero_days=int(nonzero.any(axis=0).sum()),
                                 nonzero_unit_days=int(nonzero.sum()),
                                 nonzero_units=int(nonzero.any(axis=1).sum()),
                                 nonfinite_unit_days=int((~finite).sum())))
    return pd.DataFrame(rows)


def yearly_inconsistency(coverage: pd.DataFrame, ratio: float = 1.5, gap: float = 0.10, min_days: int = 90):
    """找出各年覆盖天数占比相差过大的变量，返回 [(变量名, "2024 12%、2025 17%、2026 48%"), ...]。

    判据：最高年份的占比超过最低年份的 ratio 倍，且相差超过 gap。不足 min_days 天的年份不参与比较；
    按日期命名的爆发日变量（pk_）、星期和季节项天生各年不同或恒定，不检查。
    真实数据上的例子：平台节点只整理了 2026 年，ev_other 的覆盖从 12% 跳到 48%。
    """
    out = []
    c = coverage[(coverage["days"] >= min_days) & coverage["group"].isin(["treatment", "control"])]
    c = c[~c["feature"].str.startswith(("pk_", "dow", "season_"))]
    for name, d in c.groupby("feature", sort=False):
        if len(d) < 2:
            continue
        share = (d["nonzero_days"] / d["days"]).to_numpy()
        if share.max() - share.min() > gap and share.max() > ratio * max(share.min(), 1e-9):
            out.append((name, "、".join(f"{int(y)} 年 {s:.0%}" for y, s in zip(d["year"], share))))
    return out


def blocked(checks: pd.DataFrame) -> list[str]:
    """数据检查里标为“阻断”的项目名。主流程据此决定是否继续建模。"""
    return checks.loc[checks["status"].eq("阻断"), "item"].astype(str).tolist()


def run(tables: dict, pre: dict, P, cfg: Config) -> dict[str, pd.DataFrame]:
    """数据检查。返回若干张表：data_checks（每行一项：数值、状态、说明）、各年特征覆盖、按月退款率、
    券名汇总、未匹配的广告名称等。状态为“阻断”的项会让主流程停下来。"""
    log = pre["log"]
    rows = []

    def add(item, value, ok, note="", block=False):
        """记一项检查。status 三档：OK；注意 = 需要人看一眼；阻断 = 不修就不应该建模（block=True 且未通过）。"""
        rows.append(dict(item=item, value=value, status="OK" if ok else ("阻断" if block else "注意"), note=note))

    agg = pre.get("agg")
    if agg is not None:  # MaxCompute 汇总模式：分布类信息来自 SQL 的小表
        pcnt = agg["platform_counts"].sort_values("n", ascending=False).head(10)
        plat_vc = dict(zip(pcnt["platform_name"], pcnt["n"].astype(int)))
        rcnt = agg["refund_status_counts"]
        refund_vc = dict(zip(rcnt["refund_status"], rcnt["n"].astype(int)))
    else:
        o = tables["orders"]
        plat_vc = o["platform_name"].value_counts().head(10).to_dict()
        refund_vc = o[o["platform_name"].isin(cfg.scope.platforms)]["refund_status"].value_counts().to_dict()
    n_tb = max(log["orders_platform"], 1)
    add("数据来源", "MaxCompute 汇总表" if agg is not None else "订单明细", True)
    add("订单行数（原始）", log["orders_raw"], True)
    add("淘宝/天猫订单行数", log["orders_platform"], log["orders_platform"] > 0, f"platform_name 取值：{plat_vc}")
    add("重复 oid 行（已去重）", log["dup_oid_rows"], True, "金额只算一次，优惠描述合并")
    quantity_basis = log["order_quantity_basis"]
    add("主品计件口径", quantity_basis, True)
    missing = P.dates[~(P.money["orders_gross"] > 0).any(axis=0)]
    add("全店无可建模订单的天数", len(missing), len(missing) == 0, "、".join(missing.strftime("%Y-%m-%d")))

    source_checks = {}
    wide = quantity_basis == "订单宽表主品编码位置"
    if wide:
        add("退款和实付来源", "订单 refund_status = 5 整笔扣回；实付取订单 share_amount", True)
        add("宽表退款成功子单", log["order_refunds"], True)
        add("宽表实付缺失子单", log["missing_order_paid"], log["missing_order_paid"] == 0, "缺实付的主品仍计件，退出极限价样本")
        if agg is not None:
            source = agg["source_day"].set_index("dt")["source_orders"]
            source.index = pd.to_datetime(source.index)
            source = pd.to_numeric(source)
        else:
            source = (o.loc[o["platform_name"].isin(cfg.scope.platforms)]
                       .groupby(pd.to_datetime(o["pay_time"].str[:10], errors="coerce"))["oid"].nunique())
        coverage = pd.DataFrame(index=P.dates)
        coverage["source_orders"] = source.reindex(P.dates, fill_value=0)
        sku_totals = pre["sku_day"].groupby("date")[["units_gross", "refund_units", "units"]].sum()
        coverage = coverage.join(sku_totals).fillna(0)
        coverage["status"] = np.select(
            [coverage.source_orders.eq(0), coverage.units_gross.eq(0), coverage.units.eq(0)],
            ["订单来源缺失", "有订单但无建模主品", "有毛件且全部退款"], default="有净件")
        coverage.index.name = "date"
        absent = coverage.index[coverage.source_orders.eq(0)]
        add("订单来源缺失天数", len(absent), len(absent) == 0, "、".join(absent.strftime("%Y-%m-%d")))
        residual = (coverage.units_gross - coverage.refund_units - coverage.units).abs().sum()
        add("主品毛件减退款件与净件差额", residual, residual < 1e-6)
        coverage.loc[absent, ["units_gross", "refund_units", "units"]] = np.nan
        source_checks["order_source_by_day"] = coverage.reset_index()

    # ERP
    if tables.get("erp_detail") is not None:
        r = log.get("erp_match_rate", 0)
        add("订单 oid 在 ERP 明细中找到的比例", r, r > 0.95, "低于 95% 时检查 oid 写法是否一致（淘宝订单表 oid 格式）")
        add("ERP 明细重复 oid（已去重）", log.get("erp_detail_dup_oid", 0), log.get("erp_detail_dup_oid", 0) == 0)
        if "erp_main_match_rate" in log:
            add("ERP 明细 tid 在 ERP Main 中找到的比例", log["erp_main_match_rate"], log["erp_main_match_rate"] > 0.95)
        add("ERP 标记未付尾款（对账）" if wide else "预售未付尾款订单（已剔除）", log.get("presale_unpaid_orders", 0), True,
            f"金额 {log.get('presale_unpaid_amount', 0):,.0f} 元；规则：trade_status=20，或 =80 且 pay_status=1")
        r = log.get("erp_vs_order_share_equal_share")
        add("ERP share_amount 与订单表 share_amount 一致的订单占比", r, (r or 0) > 0.95,
            f"两者差额合计 {log.get('erp_vs_order_share_diff_amount', 0):,.0f} 元")
        add("ERP 整单退款（对账）" if wide else "整单退款订单", log.get("refund_full_orders", 0), True, "按 refund_amount / share_amount（ERP）")
        add("ERP 部分退款（对账）" if wide else "部分退款订单（按比例扣件数和金额）", log.get("refund_partial_orders", 0), True,
            "按 ERP 退款比例识别")
        add("订单表 refund_status=5 但 ERP 退款金额为 0", log.get("refund_status5_but_erp_no_refund", 0),
            log.get("refund_status5_but_erp_no_refund", 0) / n_tb < 0.01, "记录两表退款状态差异")
        add("ERP 有退款但订单表 refund_status≠5", log.get("erp_refund_but_status_not5", 0), True, "多为部分退款")
        if "num_eq_main_items_share" in log:
            r = log["num_eq_main_items_share"]
            add("旧汇总的 ERP num 与编码位置数相等比例", r, True, "ERP num 是购买份数，编码位置数是一份的主品件数")
    else:
        add("ERP 明细", "无", False, "缺少 ERP 商品链接与平台费")
    if "orders_with_purchase_qty" in log:
        fallback = log["orders_with_main"] - log["orders_with_purchase_qty"]
        add("ERP 购买份数缺失或无效的主品子单", fallback, fallback == 0, "ERP 对账字段" if wide else "按购买一份计算")
        add("ERP 购买多份的主品子单", log["multi_pack_orders"], True)
        unresolved = log["multi_pack_unmapped_combos"]
        add("未命中主赠机制表的多份组合子单", unresolved, unresolved == 0,
            "按商品主数据分类的结果计件，实物主赠待核对")

    # 渠道
    if "self_live_suborder_matched" in log:
        r = log["self_live_suborder_matched"]
        add("自播 sub_order 在订单 oid 中找到的比例", r, r > 0.9, "低时说明 sub_order 与 oid 不是同一个号，需要确认")
    add("订单渠道分布", str(log.get("channel_mix_orders", {})), True, "自播 > 达播 > 货架")
    if "live_rows_in_scope" in log:
        add("达播排期行数（期间内，去重后）", log["live_rows_in_scope"], log["live_rows_in_scope"] > 0)
        add("达播排期 goods_id 在订单中找不到的行", log["live_rows_goods_unmatched"],
            log["live_rows_goods_unmatched"] / max(log["live_rows_in_scope"], 1) < 0.1, "这些达播无法关联到单品")
    if "live_fees_total" in log:
        add("坑位费合计（元）", log["live_fees_total"], True)
        add("坑位费中对应不到达播活动的金额", log["live_fees_unmatched"], log["live_fees_unmatched"] == 0)
    elif "live_fees" in log:
        add("坑位费表", "无", False, log["live_fees"])
    for k, v in log.items():
        if k.startswith("live_spend_off_live_days_"):
            add(f"达播渠道花费不在达播日（{k.split('_')[-1]}，元）", v, v == 0, "不计入任何达播活动的成本")

    # 订单 → 件
    r = log["items_unmatched"] / max(log["items_total"], 1)
    add("product_codes 未匹配主数据的件占比", round(r, 4), r < 0.02, "主赠映射能识别角色；成本和零售价仍依赖商品主数据")
    if "gift_mapped_orders" in log:
        add("命中主赠映射的订单数", log["gift_mapped_orders"], True)
        add("沿用原分类的订单数", log["gift_fallback_orders"], True)
        add("从主品改判为赠品的件数", log["main_to_gift"], True)
        add("赠品成本缺失件数", log["gift_cost_missing"], log["gift_cost_missing"] == 0, "缺失成本按 0 计")
    add("无主品的订单数（已剔除）", log["orders_without_main_item"], log["orders_without_main_item"] / n_tb < 0.01,
        "只含赠品或全部未匹配")
    add("主品成本缺失的件数（按成本率补）", log["items_cost_missing"], log["items_cost_missing"] == 0,
        "product_cost 是当前快照，不是历史成本")
    add("有达人但佣金为空、按默认佣金率补的订单", log["commission_imputed_orders"], True,
        f"默认佣金率 {cfg.cost.default_commission_rate}")
    add("refund_status 分布（订单表）", str(refund_vc), True, "5=退款成功；1~4 含义未确认")

    # 平台费
    fb = P.money["pfee_base"].sum()
    if fb > 0:
        rate = P.money["pfee"].sum() / fb
        add("实际平台费率（platform_cost / 实付）", round(float(rate), 4), True,
            f"替代配置值 {cfg.cost.platform_fee_rate}；覆盖实付占比 {fb / max(P.money['paid'].sum(), 1):.1%}")
    else:
        add("实际平台费率", "无 ERP Main", False, f"使用配置值 {cfg.cost.platform_fee_rate}")

    # 活动
    add("活动排期总行数 / 淘宝天猫行数", f"{log['promo_rows_raw']} / {log['promo_rows_taobao']}", log["promo_rows_taobao"] > 0)
    if log.get("promo_no_sku_match"):
        add("系列线匹配不到单品的活动", "、".join(log["promo_no_sku_match"]), False, "检查 系列线 与 series/大单品名 的写法")
    add("达播变量", "、".join(P.live_vars) or "无", True)
    add("折扣力度口径", cfg.feature.depth_measure, True,
        "peak = 两阶段峰值（规范到手价、极限到手价的低分位）；mean = 平均成交价")
    if "peak_days_with_enough_items" in log:
        r = log["peak_days_with_enough_items"]
        add(f"单元×日 件数 ≥ {cfg.feature.peak_min_items}（可直接取峰值）的占比", r, r > 0.5,
            "不足的日子用 平均值 − 常见差距 近似；占比低时考虑合并长尾单元")
    add("传导系数（峰值降 1 个点 → 平均实收降多少个点）", log.get("pass_through_peak_to_mean"), True,
        "用于方案模拟时换算平均实收；明显小于 1 说明很多人没用满玩法券")
    if cfg.feature.pass_through_by_unit and log.get("pass_through_unit_range"):
        lo, hi = log["pass_through_unit_range"]
        add("传导系数（各单元范围）", f"{lo} ~ {hi}", True, "按单元估计，样本少的单元向全店系数收缩")
    scale_note = {"log_normal": "相对常态成交价的对数降幅，系数即价格弹性", "rsp_points": "以零售价为分母的点数差"}
    add("力度度量口径", log.get("depth_scale", cfg.feature.depth_scale), True, scale_note.get(cfg.feature.depth_scale, ""))
    floored = int(log.get("depth_floored_unit_days", 0))
    add("价格比低于下限被截断的单元×日", floored, floored / max(P.money["units"].size, 1) < 0.01,
        f"下限 {cfg.feature.depth_ratio_floor}；多来自件数不足时“平均值 − 常见差距”的近似，占比高时检查零售价和峰值样本")

    # 广告
    tot = log.get("ad_spend_total", 0)
    um = log.get("ad_spend_unmatched", 0)
    fc = cfg.feature
    matched_share = 1 - um / max(tot, 1)
    add("expense 花费未匹配到单品（元）", um, matched_share >= max(fc.expense_min_match_share, 0.95),
        f"占比 {um / max(tot, 1):.1%}；明细见 expense_unmatched.csv。在 feature.expense_name_map 里补映射",
        block=matched_share < fc.expense_min_match_share)
    if log.get("ad_spend_by_match"):
        add("expense 花费按匹配方式（万元）", str({k: round(v / 1e4) for k, v in log["ad_spend_by_match"].items()}), True,
            "单品名 = 直接对上；映射表 = feature.expense_name_map；系列套装 = 套装名按系列内各单品成交额分摊")
    if fc.ad_mode == "media":
        add("广告媒体变量", "、".join(P.media_names), len(P.media_names) > 0,
            "所有渠道合成一个" if fc.merge_ad_channels else "按渠道分开")
    else:
        add("广告进模型方式", fc.ad_mode, True, "control = log(1+滞后花费) 作为控制变量；none = 不放广告")

    ev = [c for c in P.control_names if c == "event" or c.startswith("ev_")]
    add("大促虚拟变量", "、".join(ev) or "无", True,
        f"拆法 {cfg.feature.event_split}；提前量 {cfg.feature.event_lead_days or '无'}")
    if log.get("platform_nodes_as_events"):
        add("平台节点并入大促变量", log["platform_nodes_as_events"], True)
    feature_cov = feature_coverage_by_year(P)
    for name, detail in yearly_inconsistency(feature_cov):
        add(f"变量各年覆盖不一致：{name}", detail, False,
            "同一个变量在不同年份的覆盖天数占比相差过大，模型在一个年份学到的系数未必适用于另一个年份；核对源表各年的整理口径")
    if log.get("peak_days"):
        add("平台爆发日变量", f"{len(log['peak_days'])} 天", True, "、".join(log["peak_days"]))
    if cfg.feature.event_split != "node":
        meta = P.act_meta
        ev_rows = meta[meta["kind"].isin(["calendar", "platform"]) & meta["is_event"].fillna(False).astype(bool)]
        for _, r in ev_rows.sort_values("start").iterrows():
            add(f"大促行：{r['act_name']}", f"{pd.Timestamp(r['start']):%Y-%m-%d} ~ {pd.Timestamp(r['end']):%Y-%m-%d}", True,
                "核对是否覆盖预热/预售；不够早时用 event_lead_days 往前延")
    for k, v in log.get("event_nodes", {}).items():
        add(f"大促节点 {k}", v, True)

    # 稀疏单元
    if log.get("sparse_units_before"):
        add("零成交天数占比高的单元（处理前）", str(log["sparse_units_before"]), fc.sparse_unit_action != "keep",
            f"阈值 {fc.sparse_zero_share:.0%}；处理方式 {fc.sparse_unit_action}")
    if log.get("sparse_units_merged"):
        add("合并为「长尾-稀疏合并」的单元", "、".join(log["sparse_units_merged"]), True,
            f"合并后零成交天数占比 {log.get('sparse_merged_zero_share')}")
    if log.get("sparse_units_dropped"):
        add("剔除的稀疏单元", "、".join(log["sparse_units_dropped"]), True,
            f"涉及实付 {log.get('sparse_units_dropped_paid', 0):,.0f} 元，不参与建模和增量计算")

    # 建模口径（v9）
    if log.get("model_channels"):
        add("建模渠道", log["model_channels"], True,
            f"去掉的渠道件数占比 {log.get('excluded_channel_units_share', 0):.1%}；{log.get('channel_filter', '')}")
        if "本地近似" in str(log.get("channel_filter", "")):
            add("渠道过滤方式", "本地近似", False, "峰值价仍含达播成交；用 v9 的 SQL 重新拉 sku_day 后消除")
    if log.get("live_skipped"):
        add("达播", "不评估", True, log["live_skipped"])
    add("赠品", "计入" if cfg.feature.use_gift else "忽略", True, "" if cfg.feature.use_gift else "赠品（礼金充值）不作为力度、不计成本")
    b = cfg.baseline
    if b.method == "code_price" and not log.get("baseline_fallback"):
        add("常态日口径", "code_price", True,
            f"每个产品编码（10 码）按 {b.code_price_window} 天滚动最高成交价定常态价，成交价在其 {b.code_price_tol:.0%} 以内算常态；"
            f"单元当天按常态价成交件数 ≥ {b.code_normal_share:.0%} 为常态日。编码数 {log.get('code_price_codes')}，"
            f"按常态价成交的件占比 {log.get('code_price_normal_item_share', 0):.1%}")
    elif log.get("baseline_fallback"):
        add("常态日口径", "top_price（回退）", False, log["baseline_fallback"])
    else:
        add("常态日口径", b.method, True,
            f"每个单元成交价最高的 {1 - b.top_price_quantile:.0%} 的日子（{b.top_price_measure}）" if b.method == "top_price"
        else "无排期活动、且不在活动前后窗口的日子" if b.method == "calendar" else "")

    # 基准可靠性
    nd = P.normal_mask.sum(axis=1)
    add("常态日天数（各单元中位数）", int(np.median(nd)), True)
    for u, n in zip(P.units, nd):
        if n < (30 if b.method in ("top_price", "code_price") else 60):
            add(f"常态日天数过少：{u}", int(n), False, "基准价主要靠前后填充，可改用 mode/quantile 口径做敏感性")
    zero = (P.money["units"] == 0).mean(axis=1)
    for u, z in zip(P.units, zero):
        if z > 0.2:
            add(f"零成交天数占比高：{u}", round(float(z), 3), False, "考虑并入更大的单元")
    m = pd.DataFrame({"month": P.dates.to_period("M").astype(str),
                      "gross": P.money["units_gross"].sum(axis=0), "net": P.money["units"].sum(axis=0)})
    mm = m.groupby("month")[["gross", "net"]].sum()
    mm["refund_rate"] = 1 - mm["net"] / mm["gross"]
    checks = pd.DataFrame(rows)

    # 券名汇总：用于决定哪些券由平台出资
    if agg is not None:
        cp = agg["coupons"].rename(columns={"cnt": "count", "saved": "sum"})
        coupons = cp.sort_values("sum", ascending=False).head(50).reset_index(drop=True) if len(cp) else \
            pd.DataFrame(columns=["coupon", "count", "sum"])
        pairs = []
    else:
        tb = o[o["platform_name"].isin(cfg.scope.platforms)]
        desc = tb["tm_promotion_desc"].dropna()
        pairs = desc.str.findall(_SAVE_RE).explode().dropna()
    if agg is not None:
        pass
    elif len(pairs):
        cp = pd.DataFrame(pairs.tolist(), columns=["coupon", "saved"])
        cp["coupon"] = cp["coupon"].str.replace(r"\d{4}年|\d+月", "", regex=True).str.strip()
        cp["saved"] = cp["saved"].astype(float)
        coupons = cp.groupby("coupon")["saved"].agg(["count", "sum"]).sort_values("sum", ascending=False).head(50).reset_index()
    else:
        coupons = pd.DataFrame(columns=["coupon", "count", "sum"])
    ex = pd.DataFrame(log.get("num_vs_items_examples", []))
    return dict(data_checks=checks, feature_coverage_by_year=feature_cov,
                refund_rate_by_month=mm.reset_index(), coupon_names=coupons,
                expense_unmatched=pre.get("expense_unmatched", pd.DataFrame()), live_goods_map=pre["goods_map"],
                num_vs_items=ex, **source_checks)
