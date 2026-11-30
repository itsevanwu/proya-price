"""按《字段表》结构生成合成数据，并给出真值。

九张表：orders（订单表）、products（产品主数据）、promotions（活动排期）、expense（投放花费）、
erp_detail（ERP 明细）、erp_main（ERP Main）、self_live（自播订单）、live（达播排期）、live_fees（坑位费，自建）。
字段名、取值形式、脏值、缺失比例尽量贴近字段表的说明，用来在接入真实数据前跑通整条流程，
并检验模型能否把已知的真实增量估回来。

真实需求（大单品 g，日期 t）：
    λ_gt = base_g · 季节 · 趋势 · 星期 · 大促流量 · exp(Σ β_k · 优惠变量_k) + 广告带来的件数
优惠变量由 promo_math.derived 生成（超额直降、超额满减、超额赠品、平方项、前置、后置、交叉、达播），
与建模特征定义一致。"大促流量"是平台带来的、与本店力度无关的流量，不计入活动增量。
达播日：该单品当天另有专属低价（计入 x_price）和达播本身的效应（x_live_*）。

刻意放进去、模型必须处理掉的数据问题：
- 预售未付尾款订单（trade_status=20，或 80 且 pay_status=1）：不是真实成交，必须剔除
- 部分退款：订单表 refund_status 仍为 0，只有 ERP 的 refund_amount 能看到
- 淘宝重复 oid、其他平台订单、抖音活动行、抖音广告行、关联不上的组合名广告、关联不上的达播 goods_id
"""
from __future__ import annotations

import numpy as np
import pandas as pd

from promo.model import promo_math
from promo.config import Config

# 真实系数（对数尺度）
TRUE_BETA = dict(x_price=3.0, x_order=2.0, x_gift=1.5, x_price_sq=4.0, pre=-1.0, post=-1.2, cross=-0.8,
                 x_live_ljq=0.8, x_live_t2=0.3)
LIVE_EXTRA_PRICE = {"李佳琦": 0.06, "二梯队达播": 0.03}   # 达播日专属低价（额外直降，占零售价）
LIVE_VAR = {"李佳琦": "x_live_ljq", "二梯队达播": "x_live_t2"}
LIVE_COMM = {"李佳琦": 0.20, "二梯队达播": 0.15}
LIVE_FEE = {"李佳琦": 150000.0, "二梯队达播": 15000.0}   # 每个单品每场坑位费
LIVE_SKUS = ["红宝石面霜", "红宝石精华", "双抗精华", "源力精华", "双抗水乳", "红宝石水乳"]
PLATFORM_FEE_TRUE = 0.045
EVENT_TRAFFIC = 1.25   # 大促日平台流量放大，与力度无关
TIER_PRICE = {"A": 0.18, "B": 0.12, "C": 0.06}
TIER_GIFT = {"A": 0.08, "B": 0.05, "C": 0.025, "无": 0.0}
# 常规广告：(channel2, point_map, 效应强度)。李佳琦/二梯队达播的花费只在达播日发生，效应并入 x_live
AD_CHANNELS = [("货架", "UDS", 0.06), ("货架", "直通车", 0.04), ("货架", "引力魔方", 0.025),
               ("货架", "全站推广", 0.02), ("自播", "超级直播", 0.03)]

# 大单品：名称、系列、三级类目、日均件数、正装编码的(规格, 零售价, 成本)
SKUS = [
    ("红宝石面霜", "赋能鲜颜（红宝石）", "乳液/面霜", 120, [("50g", 439, 62), ("30g", 299, 45)]),
    ("红宝石精华", "赋能鲜颜（红宝石）", "精华", 110, [("30ml", 469, 58), ("50ml", 699, 85)]),
    ("红宝石水乳", "赋能鲜颜（红宝石）", "护肤套装", 60, [("水120ml+乳120ml", 429, 70)]),
    ("双抗精华", "双抗", "精华", 140, [("30ml", 409, 50), ("50ml", 599, 72)]),
    ("双抗水乳", "双抗", "护肤套装", 70, [("水160ml+乳120ml", 379, 66)]),
    ("源力精华", "源力", "精华", 90, [("30ml", 489, 60)]),
    ("源力面霜", "源力", "乳液/面霜", 50, [("50g", 459, 64)]),
    ("早C晚A精华", "早C晚A", "精华", 45, [("30ml*2", 559, 80)]),
    ("盾护防晒", "防晒", "防晒", 80, [("50ml", 199, 28), ("30ml", 139, 21)]),
    ("水漾芯肌水", "水漾芯肌", "化妆水", 20, [("150ml", 159, 22)]),
    ("水漾芯肌乳", "水漾芯肌", "乳液/面霜", 15, [("120ml", 169, 24)]),
    ("能量面膜", "能量", "面膜", 12, [("5片", 129, 18)]),
    ("光感研白精华", "光感研白", "精华", 10, [("30ml", 399, 55)]),
    ("弹润面霜", "弹润", "乳液/面霜", 6, [("50g", 299, 40)]),
    ("洁面啫喱", "洁面", "洁面", 8, [("120g", 99, 12)]),
    ("修护面膜", "面膜", "面膜", 5, [("20片", 159, 25)]),
]
GIFTS = [("70001001", "红宝石面霜小样5g", "赠品", 6.0), ("70001002", "双抗精华小样7.5ml", "赠品", 7.5),
         ("10090011", "源力精华中样15ml", "中样", 14.0), ("10090012", "能量面膜1片", "小样", 3.0),
         ("70001003", "化妆包", "物料", 9.0), ("10090013", "盾护防晒小样10ml", "小样", 4.5)]


def _calendar(rng) -> list[dict]:
    """淘宝/天猫活动排期（另加少量抖音行，用来检验渠道过滤）。"""
    acts = []

    def add(name, s, e, price, gift, series=None, channel="天猫：珀莱雅官方旗舰店"):
        acts.append(dict(活动名称=name, 开始日期=s, 结束日期=e, 价格档=price, 赠品档=gift,
                         系列线=series, 适用范围=channel))

    for y in (2025, 2026):
        add(f"{y}年货节", f"{y}-01-08", f"{y}-01-15", "B", "B")
        add(f"{y}三八女王节", f"{y}-03-01", f"{y}-03-08", "B", "B")
        add(f"{y}红宝石超级品牌日", f"{y}-04-10", f"{y}-04-12", "A", "A", "红宝石")
        add(f"{y}防晒季", f"{y}-05-01", f"{y}-05-07", "C", "C", "防晒")
        add(f"{y}618预售", f"{y}-05-20", f"{y}-05-31", "C", "B")
        add(f"{y}618爆发", f"{y}-06-01", f"{y}-06-03", "A", "A")
        add(f"{y}618返场", f"{y}-06-16", f"{y}-06-18", "B", "C")
        add(f"{y}双抗品类日", f"{y}-07-15", f"{y}-07-17", "B", "B", "双抗")
        add(f"{y}88大促", f"{y}-08-05", f"{y}-08-08", "B", "B")
        for m in range(1, 13):
            if y == 2026 and m > 8:
                break
            add(f"{y}-{m:02d}会员日", f"{y}-{m:02d}-28", f"{y}-{m:02d}-28", "C", "无")
    add("2025源力新品首发", "2025-09-15", "2025-09-21", "B", "A", "源力")
    add("2025 99大促", "2025-09-07", "2025-09-09", "C", "C")
    add("2025双11第一波", "2025-10-20", "2025-10-24", "A", "A")
    add("2025双11第二波", "2025-11-09", "2025-11-11", "A", "B")
    add("2025双12", "2025-12-10", "2025-12-12", "B", "B")
    add("2025早C晚A试用季", "2025-11-25", "2025-11-30", "C", "A", "早C晚A")
    # 抖音行（应被过滤）
    add("2025抖音年货节", "2025-01-05", "2025-01-12", "A", "A", None, "抖音：红宝石大套账号、双抗水乳账号")
    add("2025抖音818", "2025-08-15", "2025-08-18", "A", "B", None, "抖音：早c晚a账号；唯品：官方旗舰店")
    for i, a in enumerate(acts, start=1):
        a["序号"] = str(i)
        a["优惠规则"] = f"{a['价格档']}价{a['赠品档']}赠" if a["赠品档"] != "无" else f"{a['价格档']}价"
    return acts


def _is_event(name: str, cfg: Config) -> bool:
    """活动名称里是否含大促关键词。"""
    return any(k in name for k in cfg.feature.event_keywords)


def _live_schedule(rng, acts, dates, names, cfg) -> list[tuple[int, int, str]]:
    """达播排期：(单品下标, 日期下标, 达人)。李佳琦在大促首日 + 每月一场；二梯队每月约 8 天。"""
    T = len(dates)
    cand = [names.index(n) for n in LIVE_SKUS]
    out = set()
    big = [a for a in acts if ("天猫" in a["适用范围"]) and not a["系列线"]
           and any(k in a["活动名称"] for k in ("618爆发", "双11", "女王", "88", "年货"))]
    for a in big:
        t = int(np.searchsorted(dates, pd.Timestamp(a["开始日期"])))
        if t < T:
            for g in rng.choice(cand, 3, replace=False):
                out.add((int(g), t, "李佳琦"))
    months = pd.period_range(dates[0], dates[-1], freq="M")
    for mth in months:
        idx = np.nonzero(dates.to_period("M") == mth)[0]
        t = int(rng.choice(idx))
        for g in rng.choice(cand, 2, replace=False):
            out.add((int(g), t, "李佳琦"))
        for t in rng.choice(idx, 8, replace=False):
            for g in rng.choice(cand, int(rng.integers(1, 3)), replace=False):
                if not any((g, t, "李佳琦") == o for o in out):
                    out.add((int(g), int(t), "二梯队达播"))
    # 同一单品同一天只保留一位达人（李佳琦优先，与"同一商品同一天取 max"一致）
    lj = {(g, t) for g, t, e in out if e == "李佳琦"}
    return sorted(o for o in out if o[2] == "李佳琦" or (o[0], o[1]) not in lj)


def generate(cfg: Config, seed: int = 2025, orders_scale: float = 1.0) -> dict:
    """生成一整套带真值的合成数据（十张源表 + 逐活动的真实增量）。

    需求按与模型相同的结构生成：基础销量 × 季节 × 大促流量 × 广告 × 促销力度（含观望、回落、蚕食）× 达播，
    并刻意放入真实数据里会遇到的问题（预售未付尾款、部分退款、重复子单、其他平台订单、关联不上的名称）。
    用途：验证整条流程能否跑通，以及估计结果离真值有多远。"""
    rng = np.random.default_rng(seed)
    dates = pd.date_range(cfg.scope.start, cfg.scope.end, freq="D")
    T, G = len(dates), len(SKUS)
    names = [s[0] for s in SKUS]
    series = np.array([s[1] for s in SKUS])
    cats = np.array([s[2] for s in SKUS])
    base = np.array([s[3] for s in SKUS], float) * orders_scale
    goods_ids = [str(620000000000 + 37 * g * 1000 + 13) for g in range(G)]  # 每个单品一个天猫链接
    live_ids = [str(820000000000 + 37 * g * 1000 + 13) for g in range(G)]   # 达播专属链接（只有达播带来的订单走这个链接）

    # ---------- 产品主数据 ----------
    prod_rows, sku_codes = [], []
    code = 10015400
    for (nm, ser, cat, _, variants) in SKUS:
        codes = []
        for spec, rp, cost in variants:
            code += 7
            codes.append((str(code), rp, cost))
            prod_rows.append(dict(product_code=str(code), product_name=f"珀莱雅{nm}{spec}", third_category=cat,
                                  single_name=f"{nm}{spec}", product_grading="核心大单品" if rp > 400 else "一般大单品",
                                  product_cost=str(cost), retail_price=str(rp), deleted="false", brand="Proya",
                                  series=ser, product_type="正装", product_echelon="一梯队",
                                  single_name_summary=nm, specifications=spec))
        sku_codes.append(codes)
    for gc, gname, gtype, gcost in GIFTS:
        prod_rows.append(dict(product_code=gc, product_name=f"珀莱雅{gname}", third_category="物料" if gtype == "物料" else "其他",
                              single_name=gname, product_grading="其他", product_cost=str(gcost), retail_price="#N/A",
                              deleted="false", brand="Proya", series="物料", product_type=gtype,
                              product_echelon="促销物料", single_name_summary="其他", specifications=""))
    prod_rows.append(dict(product_code="10000175-1", product_name="#REF!", third_category=None, single_name="其他",
                          product_grading=None, product_cost="#DIV/0!", retail_price="#N/A", deleted="true", brand="Proya",
                          series="其他", product_type=None, product_echelon=None, single_name_summary="其他", specifications=""))
    products = pd.DataFrame(prod_rows)

    # ---------- 活动排期 ----------
    acts = _calendar(rng)
    promo = pd.DataFrame(acts).rename(columns={"适用范围": "适用范围(渠道：店铺/账号)"})
    promo["年份"] = promo["开始日期"].str[:4]
    promo["版本(来源表)"] = promo["年份"] + "年渠道活动排期记录表 -agent项目"
    promo["记录类型"] = "店铺"
    promo["表内天数"] = ((pd.to_datetime(promo["结束日期"]) - pd.to_datetime(promo["开始日期"])).dt.days + 1).astype(str)
    promo["状态"] = "确定"
    promo["原文详细"] = promo["优惠规则"]
    promo["日期依据"] = "合并单元格"
    promo = promo[["序号", "年份", "版本(来源表)", "活动名称", "优惠规则", "价格档", "赠品档", "记录类型",
                   "适用范围(渠道：店铺/账号)", "系列线", "开始日期", "结束日期", "表内天数", "状态", "原文详细", "日期依据"]]

    # ---------- 真实优惠路径 ----------
    x_price = rng.normal(0, 0.006, (G, T))
    x_order = np.zeros((G, T))
    x_gift = np.zeros((G, T))
    event_day = np.zeros(T, bool)
    presale_day = np.zeros(T, bool)
    act_mask = {}
    for a in [a for a in acts if "天猫" in a["适用范围"] or "淘宝" in a["适用范围"]]:
        tm = (dates >= pd.Timestamp(a["开始日期"])) & (dates <= pd.Timestamp(a["结束日期"]))
        if not tm.any():
            continue
        gm = (np.array([a["系列线"] in s or a["系列线"] in n for s, n in zip(series, names)])
              if a["系列线"] else np.ones(G, bool))
        m = np.outer(gm, tm)
        act_mask[a["序号"]] = m
        big = _is_event(a["活动名称"], cfg) and not a["系列线"]
        if big:
            event_day |= tm
        if "预售" in a["活动名称"] or "第一波" in a["活动名称"]:
            presale_day |= tm
        mult = rng.uniform(0.5, 1.3, G)
        xp = TIER_PRICE[a["价格档"]] * mult
        xg = TIER_GIFT[a["赠品档"]] * rng.uniform(0.6, 1.4, G)
        xo = (0.05 if big else 0.0) * rng.uniform(0.6, 1.4, G)
        x_price = np.where(m, np.maximum(x_price, xp[:, None]), x_price)
        x_gift = np.where(m, np.maximum(x_gift, xg[:, None]), x_gift)
        x_order = np.where(m, np.maximum(x_order, xo[:, None]), x_order)
    cal_any = np.zeros((G, T), bool)
    for m in act_mask.values():
        cal_any |= m

    # 达播
    sched = _live_schedule(rng, acts, dates, names, cfg)
    x_live = {v: np.zeros((G, T)) for v in LIVE_VAR.values()}
    live_cell = {}
    for g, t, e in sched:
        x_live[LIVE_VAR[e]][g, t] = 1.0
        x_price[g, t] += LIVE_EXTRA_PRICE[e]
        live_cell[(g, t)] = e
    live_any = np.zeros((G, T), bool)
    for v in x_live.values():
        live_any |= v > 0

    # ---------- 基础需求 ----------
    doy = dates.dayofyear.values
    season_g = np.tile(1 + 0.10 * np.sin(2 * np.pi * (doy - 80) / 365.25), (G, 1))
    sun = np.array(["防晒" in c for c in cats])
    season_g[sun] = 1 + 0.55 * np.sin(2 * np.pi * (doy - 100) / 365.25)
    trend = 1 + 0.10 * (np.arange(T) / 365.25)
    dow = np.where(dates.dayofweek.values >= 5, 1.08, 0.97)
    traffic = np.where(event_day, EVENT_TRAFFIC, 1.0)
    base_gt = base[:, None] * season_g * trend * dow * traffic

    # ---------- 投放花费（expense） ----------
    ex_rows, ad_units = [], np.zeros((G, T))
    day_str = dates.strftime("%Y-%m-%d 00:00:00")
    for ch2, pm, a_c in AD_CHANNELS:
        spend0 = base * rng.uniform(4, 9)
        spend = spend0[:, None] * (1 + 1.2 * (cal_any | live_any)) * rng.lognormal(0, 0.35, (G, T))
        spend[rng.random((G, T)) < 0.08] = 0
        ads = np.zeros_like(spend)
        for t in range(T):
            ads[:, t] = spend[:, t] + (0.5 * ads[:, t - 1] if t else 0)
        K = np.median(ads, axis=1, keepdims=True) + 1e-9
        hill = ads ** 1.5 / (ads ** 1.5 + K ** 1.5)
        ad_units += base[:, None] * a_c * 2 * hill * season_g * trend
        for g in range(G):
            nz = spend[g] > 0
            ex_rows.append(pd.DataFrame({"date_time": day_str[nz], "channel1": "淘宝", "channel2": ch2, "point_map": pm,
                                         "big_product_name": names[g], "spend": np.round(spend[g, nz], 2)}))
    lv = []
    for (g, t), e in live_cell.items():
        amt = base[g] * (rng.uniform(300, 600) if e == "李佳琦" else rng.uniform(50, 120))
        lv.append(dict(date_time=day_str[t], channel1="淘宝", channel2=e,
                       point_map="UD智汇投" if e == "李佳琦" else "超级直播", big_product_name=names[g], spend=round(amt, 2)))
    ex_rows.append(pd.DataFrame(lv))
    # 关联不上的组合名、其他平台
    ex_rows.append(pd.DataFrame({"date_time": day_str[::7], "channel1": "淘宝", "channel2": "货架", "point_map": "UDS",
                                 "big_product_name": "双抗套装", "spend": 321.0}))
    ex_rows.append(pd.DataFrame({"date_time": day_str[:60], "channel1": "抖音", "channel2": "自播", "point_map": "千川",
                                 "big_product_name": "红宝石面霜", "spend": 999.0}))
    expense = pd.concat(ex_rows, ignore_index=True)

    kw = dict(pre_days=cfg.feature.pre_days, post_days=cfg.feature.post_days, decay=cfg.feature.lag_decay,
              groups=cats, weights=base.copy())
    X = dict(x_price=x_price, x_order=x_order, x_gift=x_gift, **x_live)

    def expected_units(xd):
        f = promo_math.derived(xd["x_price"], xd["x_order"], xd["x_gift"], **kw,
                               extra={k: xd[k] for k in x_live})
        eta = sum(TRUE_BETA[k] * f[k] for k in TRUE_BETA)
        return base_gt * np.exp(eta) + ad_units

    def refund_rate(xp):
        return 0.06 + 0.4 * np.clip(xp, 0, None) + np.where(event_day, 0.04, 0.0)[None, :]

    lam = expected_units(X)
    units = rng.poisson(lam * rng.lognormal(0, 0.08, (G, T)))

    # ---------- 订单 + ERP + 自播 ----------
    base_ratio = rng.uniform(0.78, 0.85, G)
    price_ratio = base_ratio[:, None] - x_price
    order_rate = 0.02 + x_order
    gift_rate = 0.03 + x_gift
    gift_codes = np.array([g[0] for g in GIFTS])
    gift_cost = np.array([g[3] for g in GIFTS])
    orders, erp_d, self_rows = [], [], []
    oid_seq = 5127600000000000000
    talents = ["淘客-一梯队", "淘客-二梯队", "烈儿宝贝"]
    partial_units = 0.0
    nonfull_units = 0.0

    def mk_order(g, t, idx, pr, od_rate, grate, refund_p, live_e, unpaid=None):
        nonlocal oid_seq, partial_units, nonfull_units
        codes = sku_codes[g]
        rp = np.array([c[1] for c in codes], float)
        R = rp[idx].sum()
        total = R * pr
        od = float(np.clip(R * od_rate * rng.uniform(0.5, 1.5), 0, total * 0.5))
        share = total - od
        gl, tot = [], 0.0
        while tot < grate * R - 2:
            gi = rng.integers(len(gift_codes))
            gl.append(gift_codes[gi])
            tot += gift_cost[gi]
        day = dates[t]
        sec = int(rng.integers(0, 86400))
        oid_seq += int(rng.integers(1, 50))
        oid = str(oid_seq)
        n = len(idx)
        save = R - total
        if event_day[t]:
            desc = f"活动价:省{save * 0.6:.2f}元|天猫{day.month}月大促官方立减:省{save * 0.4:.2f}元"
        else:
            desc = f"优惠价:省{save:.2f}元"
        if od > 0.5:
            desc += f"|店铺满减:省{od:.2f}元"
        # 退款
        full = rng.random() < refund_p
        part = (not full) and n >= 2 and rng.random() < 0.08
        if unpaid:
            full = part = False
            share_o = round(share * 0.1, 4)   # 只付了定金
        else:
            share_o = share
        if not full:
            nonfull_units += n
            if part:
                partial_units += 1
        r_amt = share_o if full else (share_o / n if part else 0.0)
        r_num = int(full)  # 生成器把整份的组成写入码串，每笔购买一份。部分退款按金额处理。
        rs_order = 5 if full else (int(rng.choice([1, 2, 3, 4])) if rng.random() < 0.003 else 0)
        rt = ((day + pd.Timedelta(seconds=sec) + pd.Timedelta(days=int(rng.integers(1, 10)))).strftime("%Y-%m-%d %H:%M:%S")
              if (full and rng.random() > 0.1) else "")
        # 达人与佣金
        gid = goods_ids[g]
        if live_e and rng.random() < 1 - np.exp(-TRUE_BETA[LIVE_VAR[live_e]]):
            gid = live_ids[g]
            ti = "李佳琦Austin" if live_e == "李佳琦" else "二梯队达人"
            cm = f"{LIVE_COMM[live_e] * share_o:.4f}" if rng.random() > 0.2 else ""
        elif rng.random() < 0.05:
            ti = talents[rng.integers(len(talents))]
            cm = f"{0.2 * share_o:.4f}" if rng.random() > 0.3 else ""
        else:
            ti, cm = "", ""
        pt = (day + pd.Timedelta(seconds=sec)).strftime("%Y-%m-%d %H:%M:%S")
        pc = [codes[i][0] for i in idx] + gl
        orders.append((oid, pt, f"珀莱雅（PROYA）{names[g]}护肤品", codes[idx[0]][0], "淘宝", f"{total:.4f}", ti, ti, cm,
                       f"{share_o:.4f}", desc, "", f"{total - share_o:.4f}", rs_order, rt, "|".join(pc)))
        if unpaid == "20":
            ts = 20
        elif unpaid == "80":
            ts = 80
        else:
            ts = int(rng.choice([70, 80], p=[0.3, 0.7]))
        erp_d.append(dict(oid=oid, tid=oid, goods_id=gid, num="1", price=f"{rp[idx[0]]:.4f}",
                          share_amount=f"{share_o:.4f}", total_amount=f"{total:.4f}", refund_amount=f"{r_amt:.4f}",
                          refund_num=r_num, refund_status=5 if (full or part) else 0, trade_status=ts,
                          pay_time=pt, platform_name="淘宝", brand="珀莱雅", _unpaid=unpaid or ""))
        if not unpaid and rng.random() < 0.10:
            self_rows.append(dict(sub_order=oid, parent_order=oid, live_id=f"LV{day:%Y%m%d}",
                                  username="珀莱雅官方旗舰店:安好", item_id=goods_ids[g], pay_time=pt,
                                  pay_amt=round(share_o, 2), live_start_time=f"{day:%Y-%m-%d} 09:00:00"))

    for g in range(G):
        cw = np.array([1.0 / (i + 1) for i in range(len(sku_codes[g]))])
        cw /= cw.sum()
        for t in range(T):
            n_left = int(units[g, t])
            live_e = live_cell.get((g, t))
            rp_ = refund_rate(x_price[g:g + 1, t:t + 1])[0, 0]
            while n_left > 0:
                s = int(min(n_left, rng.choice([1, 2, 3], p=[0.65, 0.25, 0.10])))
                n_left -= s
                idx = rng.choice(len(sku_codes[g]), size=s, p=cw)
                pr = price_ratio[g, t] * (1 + rng.normal(0, 0.015))
                mk_order(g, t, idx, pr, order_rate[g, t], gift_rate[g, t], rp_, live_e)
            # 预售期：额外的只付定金、未付尾款订单（不是真实成交）
            if presale_day[t]:
                for _ in range(int(rng.poisson(0.25 * units[g, t]))):
                    idx = rng.choice(len(sku_codes[g]), size=1, p=cw)
                    mk_order(g, t, idx, price_ratio[g, t], order_rate[g, t], gift_rate[g, t], 0.0, None,
                             unpaid="20" if rng.random() < 0.5 else "80")

    cols = ["oid", "pay_time", "goods_name", "spec_id", "platform_name", "total_amount", "talent_id", "talent_nm",
            "tot_comsn_amt", "share_amount", "tm_promotion_desc", "dy_promotion_desc", "share_discount",
            "refund_status", "refund_time", "product_codes"]
    od = pd.DataFrame(orders, columns=cols)
    ed = pd.DataFrame(erp_d)
    # 约 10% 的子单两两并成一个主单（tid）
    pair = rng.random(len(ed)) < 0.10
    ed.loc[pair, "tid"] = ed["oid"].shift(1)[pair].fillna(ed["oid"][pair])
    # ERP Main：pay_status、platform_cost
    em = ed.assign(sh=ed["share_amount"].astype(float)).groupby("tid").agg(
        sh=("sh", "sum"), unpaid=("_unpaid", "max"), trade_status=("trade_status", "max"), n=("num", "count")).reset_index()
    em["pay_status"] = np.where(em["unpaid"] == "80", 1, 2)
    em["platform_cost"] = (em["sh"] * PLATFORM_FEE_TRUE).round(4).astype(str)
    em["paid"] = em["sh"].round(4).astype(str)
    em["received"] = em["paid"]
    em["goods_count"] = em["n"].astype(str)
    em["platform_name"] = "淘宝"
    em["brand"] = "珀莱雅"
    erp_main = em[["tid", "pay_status", "platform_cost", "trade_status", "paid", "received", "goods_count",
                   "platform_name", "brand"]]
    erp_detail = ed.drop(columns="_unpaid")

    # 订单表：淘宝重复 oid、其他平台
    dup = od.sample(frac=0.01, random_state=seed).copy()
    dup["tm_promotion_desc"] = dup["tm_promotion_desc"] + "|美妆加补券:省0.00元"
    dy = od.sample(frac=0.02, random_state=seed + 1).copy()
    dy["platform_name"] = "抖音"
    dy["oid"] = dy["oid"] + ":" + dy["spec_id"]
    dy["tm_promotion_desc"] = ""
    dy["dy_promotion_desc"] = "平台大促限时优惠券"
    od = pd.concat([od, dup, dy], ignore_index=True).sample(frac=1, random_state=seed).reset_index(drop=True)
    od["sku_name"] = ""
    od["spu_name"] = ""

    # 达播排期、坑位费
    live_tbl = pd.DataFrame([dict(live_date=dates[t].strftime("%Y-%m-%d"), goods_id=live_ids[g], expert_name=e)
                             for (g, t), e in live_cell.items()])
    extra = live_tbl[live_tbl["expert_name"] == "李佳琦"].head(5).assign(expert_name="二梯队达播")  # 同日重复，取 max
    bad = pd.DataFrame([dict(live_date="2025-06-01", goods_id="999999999999", expert_name="李佳琦")])  # 关联不上
    live_tbl = pd.concat([live_tbl, extra, bad], ignore_index=True)
    fees = pd.DataFrame([dict(live_date=dates[t].strftime("%Y-%m-%d"), expert_name=e, goods_id=live_ids[g],
                              fee=LIVE_FEE[e]) for (g, t), e in live_cell.items()])

    # ---------- 真值：逐活动反事实（净件数口径） ----------
    q_part = partial_units / max(nonfull_units, 1)

    def expected_net(xd):
        return expected_units(xd) * (1 - refund_rate(xd["x_price"]) + 0.25 * presale_day[None, :])

    net = expected_net(X)
    promo_keys = ("x_price", "x_order", "x_gift")

    def zeroed(mask, keys):
        return {k: (np.where(mask, 0.0, v) if k in keys else v) for k, v in X.items()}

    masks = [(sid, next(a["活动名称"] for a in acts if a["序号"] == sid), m, promo_keys) for sid, m in act_mask.items()]
    grain = cfg.feature.live_activity_grain
    lgroups = {}
    for (g, t), e in live_cell.items():
        lgroups.setdefault(promo_math.live_period(e, dates[t], grain), (e, []))[1].append((g, t))
    for aid, (e, cells) in lgroups.items():
        m = np.zeros((G, T), bool)
        for g, t in cells:
            m[g, t] = True
        masks.append((aid, aid, m, promo_keys + (LIVE_VAR[e],)))
    allk = promo_keys + tuple(x_live)
    masks += [("ALL_CALENDAR", "全部排期活动", cal_any, promo_keys), ("ALL_LIVE", "全部达播", live_any, allk),
              ("ALL_EXECUTED", "全部活动", cal_any | live_any, allk)]
    truth = []
    for sid, nm, m, keys in masks:
        d = net - expected_net(zeroed(m, keys))
        row = dict(序号=sid, 活动名称=nm, true_incr_units=d.sum())
        for g in range(G):
            row[f"g::{names[g]}"] = d[g].sum()
        truth.append(row)
    truth_df = pd.DataFrame(truth)

    truth_panel = dict(dates=dates, names=names, lam=lam, units=units, x_price=x_price, x_order=x_order,
                       x_gift=x_gift, x_live=x_live, event_day=event_day, base_ratio=base_ratio, ad_units=ad_units,
                       q_partial=q_part)
    tables = dict(orders=od, products=products, promotions=promo, expense=expense, erp_detail=erp_detail,
                  erp_main=erp_main, self_live=pd.DataFrame(self_rows), live=live_tbl, live_fees=fees)
    return dict(tables=tables, truth=truth_df, truth_panel=truth_panel)


def write(cfg: Config, out_dir: str, **kw) -> dict:
    """生成合成数据并按源表文件名写到目录，真值另存为 truth_activity.csv。"""
    from pathlib import Path
    res = generate(cfg, **kw)
    p = Path(out_dir)
    p.mkdir(parents=True, exist_ok=True)
    for k, df in res["tables"].items():
        df.to_csv(p / cfg.source.files[k], index=False)
    res["truth"].to_csv(p / "truth_activity.csv", index=False)
    return res
