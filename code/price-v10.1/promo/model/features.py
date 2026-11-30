"""建模单元×日面板、常态日基准、超额力度及派生变量、控制变量、广告。"""
from __future__ import annotations

from dataclasses import dataclass, field

import numpy as np
import pandas as pd

from promo.model import depth, promo_math
from promo.config import Config

MONEY = ["units", "units_gross", "orders_gross", "refund_orders", "retail", "sales", "paid", "comm",
         "pfund", "gift_cost", "cogs", "pfee", "pfee_base"]
PROMO_KEYS = ("x_price", "x_order", "x_gift")


@dataclass
class Panel:
    """建模用的全部数组，统一为 (单元 G, 天 T) 的形状。特征构造的产物，后面各层都只读它。"""
    units: list            # 建模单元名
    dates: pd.DatetimeIndex
    money: dict            # name -> (G,T)
    ratios: dict           # 建模口径（默认两阶段峰值）的 price_ratio / order_rate / gift_rate (G,T)，无成交日为 NaN
    base: dict             # 同上三项的常态日基准 (G,T)
    x: dict                # x_price / x_order / x_gift / x_live_* (G,T)
    act_unit: pd.DataFrame # act_id, unit, date, coverage, kind（calendar / live）
    act_meta: pd.DataFrame
    normal_mask: np.ndarray
    groups: np.ndarray     # 单元的品类（交叉项用）
    weights: np.ndarray    # 单元规模
    controls: np.ndarray
    control_names: list
    media: np.ndarray
    media_names: list
    sku_map: pd.DataFrame  # sku -> unit
    ratios_mean: dict = field(default_factory=dict)  # 平均成交口径（利润用）
    base_mean: dict = field(default_factory=dict)
    # 传导系数：峰值力度每变动 1，平均实收口径的力度变动多少（方案模拟换算利润用）。
    # v11 为 (G,1) 数组（按单元）；旧存档里是一个数，两种写法在计算中都能直接广播
    pass_through: float | np.ndarray = 1.0
    live_vars: list = field(default_factory=list)
    live_spend: dict = field(default_factory=dict)  # expert -> (G,T) 达播渠道花费（计入达播活动成本）
    cfg: Config = field(repr=False, default=None)
    training_treatments: np.ndarray | None = field(repr=False, default=None)
    price_depth_scale: np.ndarray | None = field(repr=False, default=None)

    def treatments(self, xd: dict | None = None):
        """生成 non-media treatments，(G,T,N) 和名称。xd：反事实时替换的变量（键同 self.x）。"""
        fc = self.cfg.feature
        x = {**self.x, **(xd or {})}
        price = x["x_price"]
        if self.price_depth_scale is not None:
            scale = self.price_depth_scale[:, None]
            price = scale * np.tanh(price / scale)
        d = promo_math.derived(price, x["x_order"], x["x_gift"],
                               pre_days=fc.pre_days, post_days=fc.post_days, decay=fc.lag_decay,
                               groups=self.groups, weights=self.weights,
                               use_sq=fc.use_squared_depth, use_cross=fc.use_cross,
                               extra={k: x[k] for k in self.live_vars})
        names = [k for k in d if fc.use_gift or k != "x_gift"]
        values = np.stack([d[k] for k in names], axis=-1)
        if self.training_treatments is not None and xd is None:
            values[:, :self.training_treatments.shape[1]] = self.training_treatments
        return values, names


def price_depth_scales(depth):
    """训练期间正直降力度的第 90 百分位。稀疏单元借用整体尺度。"""
    positive = depth[depth > 0]
    pooled = np.quantile(positive, .90) if positive.size else .01
    scales = []
    for row in depth:
        values = row[row > 0]
        scales.append(np.quantile(values, .90) if values.size >= 14 else pooled)
    return np.maximum(scales, .01)


def _grid(df: pd.DataFrame, units: list, dates, col: str) -> np.ndarray:
    """长表（unit, date, 值）→ (G,T) 数组，缺的格子补 0。"""
    s = df.set_index(["unit", "date"])[col]
    idx = pd.MultiIndex.from_product([units, dates], names=["unit", "date"])
    return s.reindex(idx, fill_value=0).to_numpy(float).reshape(len(units), len(dates))


def _dilate(mask: np.ndarray, pre: int, post: int) -> np.ndarray:
    """把布尔掩码沿时间向前扩 pre 天、向后扩 post 天（用于排除活动前后的日子）。"""
    out = mask.copy()
    for j in range(1, pre + 1):
        out[:, :-j] |= mask[:, j:]
    for j in range(1, post + 1):
        out[:, j:] |= mask[:, :-j]
    return out


def _roll(arr: np.ndarray, window: int, min_obs: int, how: str, q: float = 0.5, step: float = 0.01) -> np.ndarray:
    """沿时间的居中滚动统计（中位数 / 分位数 / 众数），窗口内有效值不足时用前后最近的值填充。
    用来从“常态日”的取值得到每一天的常态基准。"""
    if how in ("median", "quantile"):
        frame = pd.DataFrame(arr.T)
        rolling = frame.rolling(window, center=True, min_periods=min_obs)
        values = rolling.median() if how == "median" else rolling.quantile(q)
        values = values.ffill().bfill()
        for g in values.columns[values.isna().all()]:
            values[g] = np.nanmedian(arr[g]) if np.isfinite(arr[g]).any() else 0.0
        return values.to_numpy().T.astype(arr.dtype, copy=False)
    out = np.empty_like(arr)
    for g in range(arr.shape[0]):
        s = pd.Series(arr[g])
        r = s.rolling(window, center=True, min_periods=min_obs)
        if how == "median":
            v = r.median()
        elif how == "quantile":
            v = r.quantile(q)
        else:  # mode
            def mode(a):
                a = a[np.isfinite(a)]
                if len(a) == 0:
                    return np.nan
                k = np.round(a / step).astype(int)
                vals, cnt = np.unique(k, return_counts=True)
                return vals[cnt.argmax()] * step
            v = r.apply(mode, raw=True)
        v = v.ffill().bfill()
        if v.isna().all():
            v[:] = np.nanmedian(arr[g]) if np.isfinite(arr[g]).any() else 0.0
        out[g] = v.to_numpy()
    return out


def peak_ratios(items: pd.DataFrame | None, sku_map: pd.DataFrame, units: list, dates, mean: dict, cfg: Config,
                sku_peak: pd.DataFrame | None = None, fitted_gap: dict | None = None) -> dict:
    """两阶段峰值：单元×日 内单件到手价/零售价 的低分位。
    第一阶段（规范到手价）用 sales（订单表 total_amount 分摊），第二阶段（极限到手价）用 paid（订单表 share_amount 分摊）。
    件数不足的日子：峰值 = 平均值 − 该单元常见差距（有效日差距的 45 天滚动中位数）。"""
    fc = cfg.feature
    idx = pd.MultiIndex.from_product([units, dates], names=["unit", "date"])
    if sku_peak is None:
        key = cfg.product.sku_key
        it = items.loc[items["retail"] > 0, [key, "pay_date", "sales", "paid", "retail"]]
        ratios = it[["sales", "paid"]].div(it["retail"], axis=0)
        groups = ratios.groupby([it[key].rename("sku"), it["pay_date"].rename("date")])
        quantiles = groups.quantile(fc.peak_quantile).set_axis(["peak1", "peak2"], axis=1)
        counts = groups.count().set_axis(["n_peak1", "n_peak2"], axis=1)
        sku_peak = quantiles.join(counts).reset_index()
    sp = sku_peak.merge(sku_map[["sku", "unit"]], on="sku")
    if "n_peak" in sp:  # V0/V1 的共同样本口径
        sp = sp.dropna(subset=["peak1", "peak2"]).copy()
        sp["n_peak1"] = sp["n_peak2"] = sp["n_peak"]
    shape = (len(units), len(dates))
    m1 = mean["price_ratio"]
    m2 = mean["price_ratio"] - mean["order_rate"]
    out = {}
    for stage, mn in ((1, m1), (2, m2)):
        name = f"p{stage}"
        count = sp[f"n_peak{stage}"]
        grouped = sp.assign(samples=count, weighted=sp[f"peak{stage}"] * count).groupby(["unit", "date"])
        samples = grouped["samples"].sum().reindex(idx, fill_value=0)
        peak = grouped["weighted"].sum(min_count=1).reindex(idx) / samples.where(samples > 0)
        pk = peak.to_numpy(dtype=float, na_value=np.nan).reshape(shape)
        ok = samples.ge(fc.peak_min_items).to_numpy().reshape(shape)
        if fitted_gap is None:
            gap = _roll(np.where(ok, mn - pk, np.nan), 45, 3, "median")
        else:
            gap = fitted_gap[name][:, None]
        out[name] = np.where(ok, pk, mn - np.nan_to_num(gap))
    return {"price_ratio": out["p1"], "order_rate": out["p1"] - out["p2"], "gift_rate": mean["gift_rate"],
            "_ok_share": float(ok[np.isfinite(m1)].mean()) if np.isfinite(m1).any() else 0.0}


def code_price_days(code_day: pd.DataFrame, sku_map: pd.DataFrame, units: list, dates, b, log: dict) -> np.ndarray:
    """按产品编码（10 码）的最高成交价定常态日，返回 (G,T) bool。"""
    cd = code_day.merge(sku_map[["sku", "unit"]], on="sku")
    cd = cd.assign(n=cd.get("n_paid", cd["n"]))
    cd = cd[cd["n"].gt(0) & cd["paid"].notna()].copy()
    cd["price"] = cd["paid"] / cd["n"]
    T = len(dates)
    tidx = pd.Series(np.arange(T), index=dates)
    cd = cd[cd["date"].isin(dates)]
    cd["t"] = tidx[cd["date"]].to_numpy()
    flags = []
    for code, d in cd.groupby("code"):
        p = np.full(T, np.nan)
        n = np.zeros(T)
        p[d["t"].to_numpy()] = d["price"].to_numpy()
        n[d["t"].to_numpy()] = d["n"].to_numpy()
        ok = np.where(n >= b.code_price_min_n, p, np.nan)
        if not np.isfinite(ok).any():
            ok = p
        if b.code_price_window and b.code_price_window > 0:
            ref = pd.Series(ok).rolling(b.code_price_window, center=True, min_periods=1).max().ffill().bfill().to_numpy()
        else:
            ref = np.full(T, np.nanmax(ok))
        at = np.isfinite(p) & (p >= ref * (1 - b.code_price_tol))
        flags.append(pd.DataFrame({"code": code, "t": d["t"].to_numpy(), "normal": at[d["t"].to_numpy()]}))
    if not flags:
        log["code_price_codes"] = 0
        return np.zeros((len(units), T), dtype=bool)
    f = pd.concat(flags, ignore_index=True).merge(cd[["code", "t", "unit", "n"]], on=["code", "t"])
    f["nn"] = f["n"] * f["normal"]
    g = f.groupby(["unit", "t"])[["nn", "n"]].sum()
    share = (g["nn"] / g["n"]).rename("share").reset_index()
    out = np.zeros((len(units), T), bool)
    uidx = {u: i for i, u in enumerate(units)}
    share = share[share["unit"].isin(uidx)]
    out[share["unit"].map(uidx).to_numpy(), share["t"].to_numpy()] = (share["share"] >= b.code_normal_share).to_numpy()
    log["code_price_codes"] = int(cd["code"].nunique())
    log["code_price_normal_item_share"] = round(float(f["nn"].sum() / max(f["n"].sum(), 1e-9)), 4)
    return out


def top_price_days(ratios: dict, b) -> np.ndarray:
    """每个单元成交价最高的那部分日子：成交价 ≥ 该单元自身的 top_price_quantile 分位。"""
    r = ratios["price_ratio"] if b.top_price_measure == "sales" else ratios["price_ratio"] - ratios["order_rate"]
    thr = np.nanquantile(np.where(np.isfinite(r), r, np.nan), b.top_price_quantile, axis=1, keepdims=True)
    return np.isfinite(r) & (r >= thr - 1e-9)


def reference_baseline(ratios: dict, normal: np.ndarray, cfg: Config) -> dict:
    """常态日基准。
    calendar：常态日（无活动、且不在活动前后窗口）的滚动中位数（主口径）。
    mode：全部日期的滚动众数。quantile：全部日期的滚动分位（价格比取高分位，满减/赠品率取低分位）。"""
    b = cfg.baseline
    out = {}
    for k, r in ratios.items():
        if b.method == "calendar":
            out[k] = _roll(np.where(normal, r, np.nan), b.window_days, b.min_obs, "median")
        elif b.method in ("top_price", "code_price"):
            out[k] = _roll(np.where(normal, r, np.nan), b.top_price_window, b.top_price_min_obs, "median")
        elif b.method == "mode":
            out[k] = _roll(r, b.window_days, b.min_obs, "mode", step=b.mode_round)
        else:
            q = b.quantile if k == "price_ratio" else 1 - b.quantile
            out[k] = _roll(r, b.window_days, b.min_obs, "quantile", q=q)
    return out


def sparse_units(pre: dict, cfg: Config) -> pd.DataFrame:
    """零成交天数占比高的单元：长尾合并为"长尾-稀疏合并"，合并后仍稀疏或头部单元稀疏则剔除。"""
    fc = cfg.feature
    tiers = pre["tiers"].copy()
    if fc.sparse_unit_action == "keep":
        return tiers
    T = len(pre["dates"])
    sd = pre["sku_day"][["sku", "date", "units"]]

    def zero_share(t):
        d = sd.merge(t[["sku", "unit"]], on="sku").groupby(["unit", "date"])["units"].sum()
        return 1 - (d > 0).groupby("unit").sum().reindex(t["unit"].unique()).fillna(0) / T

    z = zero_share(tiers)
    bad = z[z > fc.sparse_zero_share]
    log = pre["log"]
    log["sparse_units_before"] = {u: round(float(v), 3) for u, v in bad.items()}
    if not len(bad):
        return tiers
    is_tail = tiers["tier"].eq("tail")
    drop = set()
    if fc.sparse_unit_action == "merge":
        drop = set(tiers.loc[tiers["unit"].isin(bad.index) & ~is_tail, "unit"])  # 头部单元稀疏：剔除
        m = tiers["unit"].isin(bad.index) & is_tail
        if m.any():
            log["sparse_units_merged"] = sorted(tiers.loc[m, "unit"].unique())
            tiers.loc[m, "unit"] = "长尾-稀疏合并"
            z2 = float(zero_share(tiers[tiers["unit"] == "长尾-稀疏合并"]).iloc[0])
            log["sparse_merged_zero_share"] = round(z2, 3)
            if z2 > fc.sparse_zero_share:
                drop.add("长尾-稀疏合并")
    else:
        drop = set(bad.index)
    if drop:
        log["sparse_units_dropped"] = sorted(drop)
        log["sparse_units_dropped_paid"] = round(float(tiers.loc[tiers["unit"].isin(drop), "paid_total"].sum()), 2)
        tiers = tiers[~tiers["unit"].isin(drop)]
    return tiers


def expense_units(names, name2unit: pd.Series, sku_map: pd.DataFrame, fc) -> pd.DataFrame:
    """投放表的大单品名 → 建模单元及分摊权重。

    返回 big_product_name, unit, w, how 四列；同一个名称的 w 之和为 1。how 记录匹配方式：
    - "单品名"：名称就是单品名，整笔归入它所在的单元
    - "映射表"：名称在 FeatureConfig.expense_name_map 里，按列出单品的成交额占比分摊
    - "系列套装"：名称以套装后缀结尾，去掉后缀后对应到某个系列，按该系列各单品的成交额占比分摊
    对不上的名称不出现在结果里（调用方据此统计未匹配花费）。

    系列的对应规则（取最先满足的一级，避免“源力”同时命中“源力MED”）：
    系列名等于关键词 → 系列名以“（关键词）”结尾 → 系列名包含关键词。
    """
    sm = sku_map[["sku", "unit", "series", "paid_total"]].copy()
    sm["paid_total"] = sm["paid_total"].clip(lower=0) + 1e-9  # 成交额为 0 的单品（预测期新品）仍可分到极小权重
    series = sm["series"].astype(str)

    def by_skus(mask):
        d = sm[mask]
        return (d.assign(w=d["paid_total"] / d["paid_total"].sum()).groupby("unit", as_index=False)["w"].sum()
                if len(d) else None)

    rows = []
    for name in names:
        name = str(name)
        if name in name2unit.index and pd.notna(name2unit[name]):
            rows.append(pd.DataFrame({"big_product_name": name, "unit": [name2unit[name]], "w": [1.0], "how": "单品名"}))
            continue
        hit, how = None, ""
        if name in fc.expense_name_map:
            hit, how = by_skus(sm["sku"].isin(list(fc.expense_name_map[name]))), "映射表"
        else:
            key = next((name[:-len(s)] for s in fc.expense_bundle_suffixes if name.endswith(s) and len(name) > len(s)), None)
            if key:
                for match in (series == key, series.str.endswith(f"（{key}）"), series.str.contains(key, regex=False)):
                    if match.any():
                        hit, how = by_skus(match), "系列套装"
                        break
        if hit is not None:
            rows.append(hit.assign(big_product_name=name, how=how))
    cols = ["big_product_name", "unit", "w", "how"]
    return pd.concat(rows, ignore_index=True)[cols] if rows else pd.DataFrame(columns=cols)


def _adstock(x: np.ndarray, decay: float) -> np.ndarray:
    """几何滞后：当天的值 + decay × 前一天的累计（广告作为控制变量时使用）。"""
    out = np.zeros_like(x)
    acc = np.zeros(x.shape[0])
    for t in range(x.shape[1]):
        acc = x[:, t] + decay * acc
        out[:, t] = acc
    return out


def build(pre: dict, tables: dict, cfg: Config, fitted: Panel | None = None) -> Panel:
    """特征构造的入口：预处理结果 → Panel。

    步骤：单品合并到建模单元 → 价格比（平均口径和两阶段峰值口径）→ 常态日与常态基准 →
    超额力度 → 传导系数 → 控制变量（大促、阶段首末日、星期、季节）→ 广告（名称对应到单元）→ 活动元数据。

    fitted 不为空时是“预测面板”：单元、基准、传导系数、控制变量的定义都沿用训练期的，
    训练期那段数据原样保留，只在后面接上预测期，保证测试期信息不回流。"""
    dates = pre["dates"]
    tiers = sparse_units(pre, cfg) if fitted is None else pre["tiers"].copy()
    sku_map = tiers[["sku", "unit", "tier", "series", "third_category", "paid_total"]]
    # 按名称排序：Meridian 内部按 geo 名称排序，两边顺序必须一致
    units = sorted(tiers["unit"].unique().tolist())
    G, T = len(units), len(dates)

    amount_bases = [col for col in ("retail_sales_valid", "retail_paid_valid") if col in pre["sku_day"]]
    columns = [*MONEY, *amount_bases]
    up = pre["sku_day"].merge(sku_map[["sku", "unit"]], on="sku").groupby(["unit", "date"])[columns].sum().reset_index()
    money = {c: _grid(up, units, dates, c) for c in columns}

    with np.errstate(divide="ignore", invalid="ignore"):
        retail = np.where(money["retail"] > 0, money["retail"], np.nan)
        sales_base = money.get("retail_sales_valid", retail)
        paid_base = money.get("retail_paid_valid", retail)
        price_ratio = money["sales"] / np.where(sales_base > 0, sales_base, np.nan)
        paid_ratio = money["paid"] / np.where(paid_base > 0, paid_base, np.nan)
        ratios = {
            "price_ratio": price_ratio,                       # 单品级优惠后价格 / 零售价
            "order_rate": price_ratio - paid_ratio,      # 订单级优惠（满减/券）/ 零售价
            "gift_rate": money["gift_cost"] / retail,                     # 赠品成本 / 零售价
        }
    if not cfg.feature.use_gift:  # 赠品（礼金充值）忽略：不作为力度，也不计成本
        money["gift_cost"] = np.zeros_like(money["gift_cost"])
        ratios["gift_rate"] = np.where(np.isfinite(ratios["price_ratio"]), 0.0, np.nan)

    # 活动 → 单元：单元内被覆盖的成交占比 ≥ 50% 才算该单元当天有活动
    ad = pre["act_days"].merge(sku_map[["sku", "unit", "paid_total"]], on="sku")
    tot = sku_map.groupby("unit")["paid_total"].sum()
    au = ad.groupby(["act_id", "unit", "date"])["paid_total"].sum().reset_index()
    au["coverage"] = au["paid_total"] / au["unit"].map(tot)
    au = au[au["coverage"] >= 0.5].drop(columns="paid_total")
    au = au[(au["date"] >= dates[0]) & (au["date"] <= dates[-1])]
    au["kind"] = "calendar"
    uidx = {u: i for i, u in enumerate(units)}
    tidx = pd.Series(np.arange(T), index=dates)
    active = np.zeros((G, T), bool)
    active[au["unit"].map(uidx).to_numpy(), tidx[au["date"]].to_numpy()] = True

    # 达播：单品达播日 → 单元变量 = Σ 链接内占比 w × 单品在单元内的成交占比
    fc = cfg.feature
    ls = pre["live_sku"]
    live_x, live_vars = {}, []
    if len(ls):
        sm = sku_map.assign(ushare=sku_map["paid_total"] / sku_map["unit"].map(tot))
        ls = ls.merge(sm[["sku", "unit", "ushare"]], on="sku")
        ls = ls[(ls["date"] >= dates[0]) & (ls["date"] <= dates[-1])]
        ls["v"] = ls["w"] * ls["ushare"]
        ls["var"] = ls["expert"].map(lambda e: fc.live_experts.get(e, fc.live_other_var))
        for var, d in ls.groupby("var"):
            g = d.groupby(["unit", "date"])["v"].sum().clip(upper=1.0).reset_index()
            live_x[var] = _grid(g, units, dates, "v")
            live_vars.append(var)
        la = ls.groupby(["act_id", "unit", "date"])["v"].sum().reset_index().rename(columns={"v": "coverage"})
        la["kind"] = "live"
        au = pd.concat([au, la], ignore_index=True)
        for v in live_x.values():
            active |= v > 0
    live_vars = sorted(live_vars)
    b = cfg.baseline
    if fitted is not None:
        normal = np.zeros((G, T), dtype=bool)
    elif b.method == "code_price" and pre.get("code_day") is not None and len(pre["code_day"]):
        normal = code_price_days(pre["code_day"], sku_map, units, dates, b, pre["log"])
    elif b.method in ("code_price", "top_price"):
        if b.method == "code_price":
            pre["log"]["baseline_fallback"] = "没有 code_day 表（旧版汇总数据），改用单元级最高价日（top_price）；用 v9 SQL 拉 code_day 后生效"
        normal = top_price_days(ratios, b)
    else:
        normal = ~_dilate(active, b.exclude_pre_days, b.exclude_post_days)
    normal &= np.isfinite(ratios["price_ratio"])

    # 平均成交口径（利润用）与建模口径（默认两阶段峰值）
    ratios_mean = ratios
    def baseline(values, previous):
        return (reference_baseline(values, normal, cfg) if fitted is None else
                {k: np.broadcast_to(previous[k][:, -1:], (G, T)).copy() for k in values})
    base_mean = baseline(ratios_mean, fitted.base_mean if fitted is not None else None)
    if fc.depth_measure == "peak":
        gaps = None
        if fitted is not None:
            gaps = {
                "p1": np.nanmedian((fitted.ratios_mean["price_ratio"] - fitted.ratios["price_ratio"])[:, -45:], axis=1),
                "p2": np.nanmedian((fitted.ratios_mean["price_ratio"] - fitted.ratios_mean["order_rate"] -
                                    fitted.ratios["price_ratio"] + fitted.ratios["order_rate"])[:, -45:], axis=1),
            }
            gaps = {k: np.nan_to_num(v) for k, v in gaps.items()}
        pk = peak_ratios(pre["items"], sku_map, units, dates, ratios_mean, cfg,
                         sku_peak=pre.get("sku_peak"), fitted_gap=gaps)
        pre["log"]["peak_days_with_enough_items"] = round(pk.pop("_ok_share"), 4)
        ratios = {k: np.where(np.isfinite(ratios_mean["price_ratio"]), v, np.nan) for k, v in pk.items()}
        base = baseline(ratios, fitted.base if fitted is not None else None)
    else:
        base = base_mean

    # 超额力度：口径由 depth_scale 决定（定义见 depth.py）；价格比低于下限的异常值在这里截断
    def excess(r, b):
        return depth.excess(r, b, fc.depth_scale, fc.depth_ratio_floor)
    x = {**excess(ratios, base), **{k: live_x[k] for k in live_vars}}
    pre["log"]["depth_scale"] = fc.depth_scale
    pre["log"]["depth_floored_unit_days"] = depth.n_floored(ratios, fc.depth_ratio_floor)
    # 传导系数：峰值口径的总力度（x_price + x_order）每变动 1 → 平均实收口径的力度变动多少（过原点回归）
    xm = excess(ratios_mean, base_mean)
    if fitted is not None:  # 预测期沿用训练期的系数
        pass_through = fitted.pass_through
    else:
        total, pass_through = depth.fit_pass_through(
            x["x_price"] + x["x_order"], xm["x_price"] + xm["x_order"],
            by_unit=fc.pass_through_by_unit, shrink=fc.pass_through_shrink)
        pre["log"]["pass_through_peak_to_mean"] = round(total, 3)
        pre["log"]["pass_through_unit_range"] = [round(float(pass_through.min()), 3), round(float(pass_through.max()), 3)]
        if not fc.pass_through_by_unit:
            pass_through = total  # v10：全店一个数

    ucat = (sku_map.sort_values("paid_total", ascending=False).drop_duplicates("unit")
            .set_index("unit")["third_category"].reindex(units).fillna("未知").to_numpy())
    weights = money["units"].mean(axis=1) + 1e-6 if fitted is None else fitted.weights.copy()

    # 控制变量
    ctrl, cn = [], []
    if fc.use_event_controls:
        meta = pre["act_meta"]
        evs = meta[meta["kind"].isin(["calendar", "platform"]) & meta["is_event"].fillna(False).astype(bool)].copy()
        groups = {}  # 变量名 -> (T,) 0/1
        if fc.event_split == "node":
            evs = evs.sort_values("start")
            for i, ((s0, e0), d) in enumerate(evs.groupby(["start", "end"], sort=True)):
                nm = f"ev_n{i + 1:02d}"
                groups[nm] = ((dates >= s0) & (dates <= e0)).astype(float)
                pre["log"].setdefault("event_nodes", {})[nm] = \
                    f"{pd.Timestamp(s0):%Y-%m-%d}~{pd.Timestamp(e0):%Y-%m-%d} " + "、".join(d["act_name"].astype(str).unique()[:2])
        else:
            for _, r in evs.iterrows():
                nm = "event"
                if fc.event_split == "type":
                    nm = next((k for k, kws in fc.event_types.items() if any(w in str(r["act_name"]) for w in kws)), "ev_other")
                v = groups.setdefault(nm, np.zeros(T))
                s0 = pd.Timestamp(r["start"]) - pd.Timedelta(days=int(fc.event_lead_days.get(nm, 0)))
                v[(dates >= s0) & (dates <= r["end"])] = 1
        for nm in sorted(groups):
            if groups[nm].any():
                ctrl.append(np.tile(groups[nm], (G, 1)))
                cn.append(nm)
        if fc.event_stage_controls:
            # 源表可同时包含平台阶段和重叠的店铺排期。同一天只计一次。
            for field, name in [("start", "ev_stage_start"), ("end", "ev_stage_end")]:
                flag = dates.isin(evs[field].dropna())
                if flag.any() and not flag.all():
                    ctrl.append(np.tile(flag.astype(float), (G, 1)))
                    cn.append(name)
        # 平台爆发日：大促窗口内全店件数远高于前后中位数的日子，每天一个变量
        in_ev = np.zeros(T, bool)
        for _, r in evs.iterrows():
            in_ev |= (dates >= r["start"]) & (dates <= r["end"])
        pk = set()
        if fitted is None and fc.peak_ratio and fc.peak_ratio > 0:
            tot = pd.Series(money["units"].sum(axis=0))
            med = tot.rolling(29, center=True, min_periods=7).median()
            ratio = (tot / med.where(med > 0)).to_numpy()
            cand = np.nonzero(in_ev & (np.nan_to_num(ratio) >= fc.peak_ratio))[0]
            cand = cand[np.argsort(-ratio[cand])][:fc.peak_max_days]
            pk |= {int(t) for t in cand}
        for d in (() if fitted is not None else fc.peak_days):
            t = np.nonzero(dates == pd.Timestamp(d))[0]
            if len(t):
                pk.add(int(t[0]))
        for t in sorted(pk):
            v = np.zeros(T)
            v[t] = 1
            ctrl.append(np.tile(v, (G, 1)))
            cn.append(f"pk_{dates[t]:%Y%m%d}")
        if pk:
            pre["log"]["peak_days"] = [f"{dates[t]:%Y-%m-%d}" for t in sorted(pk)]
    if fc.use_dow_controls:
        for d in range(1, 7):
            ctrl.append(np.tile((dates.dayofweek == d).astype(float), (G, 1)))
            cn.append(f"dow{d}")
    doy = dates.dayofyear.to_numpy() / 365.25
    for k in range(1, fc.season_fourier_order + 1):
        for fn, nm in ((np.sin, "sin"), (np.cos, "cos")):
            ctrl.append(np.tile(fn(2 * np.pi * k * doy), (G, 1)))
            cn.append(f"season_{nm}{k}")
    controls = np.stack(ctrl, axis=-1) if ctrl else np.zeros((G, T, 0))

    # 广告（expense）：只取淘宝/天猫；按大单品名关联到单元
    a = tables["expense"].copy()
    a = a[a["channel1"].fillna("").str.contains("|".join(cfg.scope.ad_channel_keywords))]
    a["date"] = pd.to_datetime(a["date_time"].astype(str).str[:10], errors="coerce")
    a = a[(a["date"] >= dates[0]) & (a["date"] <= dates[-1])]
    # 大单品名 → 单元（sku_key 不是大单品名时，按产品主数据映射）
    if cfg.product.sku_key == "single_name_summary":
        name2unit = sku_map.set_index("sku")["unit"]
    else:
        pm = pre["products"][["code_norm", "single_name_summary"]].rename(columns={"code_norm": "sku"})
        name2unit = pm.merge(sku_map, on="sku").drop_duplicates("single_name_summary").set_index("single_name_summary")["unit"]
    # 名称 → 单元：直接对上的整笔归入；套装等组合名按成交额占比分摊到成员单元；其余记为未匹配
    alloc = expense_units(a["big_product_name"].dropna().unique(), name2unit, sku_map, fc)
    total_spend = float(a["spend"].sum())
    um = a[~a["big_product_name"].isin(alloc["big_product_name"])]
    pre["expense_unmatched"] = (um.groupby(["big_product_name", "channel2"], dropna=False)["spend"].agg(["sum", "count"])
                                .sort_values("sum", ascending=False).reset_index())
    pre["log"]["ad_spend_unmatched"] = round(float(um["spend"].sum()), 2)
    pre["log"]["ad_spend_total"] = round(total_spend, 2)
    a = a.merge(alloc, on="big_product_name")
    a["spend"] = a["spend"] * a["w"]
    pre["log"]["ad_spend_by_match"] = {k: round(float(v), 2) for k, v in a.groupby("how")["spend"].sum().items()}

    # 达播渠道花费：计入达播活动成本（不作为媒体变量）
    live_ch = set(fc.live_experts)
    is_live = a["channel2"].isin(live_ch)
    live_spend = {}
    if cfg.cost.live_spend_as_cost:
        for e, d in a[is_live].groupby("channel2"):
            g = d.groupby(["unit", "date"])["spend"].sum().reset_index()
            live_spend[e] = _grid(g, units, dates, "spend")
            var = fc.live_experts.get(e)
            off = live_spend[e][(x[var] <= 0) if var in x else np.ones((G, T), bool)].sum()
            pre["log"][f"live_spend_off_live_days_{e}"] = round(float(off), 2)
        a = a[~is_live]

    if fc.merge_ad_channels:
        a["channel"] = "ad"
    elif fc.media_group_by == "point_map":
        def chan(r):
            for k, v in fc.point_map_media.items():
                if isinstance(r, str) and k in r:
                    return v
            return "ad_other"
        a["channel"] = a["point_map"].map(chan)
    else:
        a["channel"] = a["channel2"].map(lambda c: fc.channel2_media.get(c, f"ad_{c}"))
    chans = sorted(a["channel"].unique())
    media = np.zeros((G, T, len(chans)))
    for c, ch in enumerate(chans):
        s_ = a[a["channel"] == ch].groupby(["unit", "date"])["spend"].sum().reset_index()
        media[:, :, c] = _grid(s_, units, dates, "spend")
    keep = media.sum(axis=(0, 1)) > 0
    media, chans = media[:, :, keep], [c for c, k in zip(chans, keep) if k]
    if fc.ad_mode != "media" and len(chans):
        if fc.ad_mode == "control":  # 广告作为控制变量：log(1 + 几何滞后后的花费)，按单元自身均值标准化
            ad = _adstock(media.sum(axis=-1), fc.ad_control_decay)
            ad = np.log1p(ad / np.maximum(ad.mean(axis=1, keepdims=True), 1e-9))
            controls = np.concatenate([controls, ad[:, :, None]], axis=-1)
            cn = cn + ["ad_log"]
        # Meridian 必须有至少一个媒体变量：保留合并后的 "ad"，贡献先验压到接近 0（见 model.build_spec）
        media, chans = media.sum(axis=-1, keepdims=True), ["ad"]

    # 活动元数据：达播活动的固定投入 += 该活动单元×日上的达播渠道花费
    meta = pre["act_meta"]
    meta = meta[(meta["start"] <= dates[-1]) & (meta["end"] >= dates[0])].copy()
    meta["live_spend"] = 0.0
    if live_spend:
        tidx_ = pd.Series(np.arange(T), index=dates)
        for aid, d in au[au["kind"] == "live"].groupby("act_id"):
            e = meta.loc[meta["act_id"] == aid, "expert"].iloc[0]
            if e in live_spend:
                gi = d["unit"].map(uidx).to_numpy()
                ti = tidx_[d["date"]].to_numpy()
                meta.loc[meta["act_id"] == aid, "live_spend"] = float(live_spend[e][gi, ti].sum())
    meta["fixed_cost"] = meta["fixed_cost"].fillna(0.0) + meta["live_spend"]

    if fitted is not None:
        if units != fitted.units or not dates[:len(fitted.dates)].equals(fitted.dates):
            raise ValueError("预测面板必须保留训练期的单元顺序和完整日期前缀")
        n = len(fitted.dates)
        live_x = {k: x.get(k, np.zeros((G, T))) for k in fitted.live_vars}
        x = {k: v for k, v in x.items() if k in PROMO_KEYS}
        x.update(live_x)
        live_vars = list(fitted.live_vars)
        index = {k: i for i, k in enumerate(cn)}
        controls = np.stack([controls[:, :, index[k]] if k in index else np.zeros((G, T))
                             for k in fitted.control_names], axis=-1)
        cn = list(fitted.control_names)
        index = {k: i for i, k in enumerate(chans)}
        media = np.stack([media[:, :, index[k]] if k in index else np.zeros((G, T))
                          for k in fitted.media_names], axis=-1)
        chans = list(fitted.media_names)
        for current, previous in [(money, fitted.money), (ratios, fitted.ratios), (base, fitted.base),
                                  (ratios_mean, fitted.ratios_mean), (base_mean, fitted.base_mean), (x, fitted.x)]:
            for k in current:
                current[k][:, :n] = previous[k]
        controls[:, :n] = fitted.controls
        media[:, :n] = fitted.media
        normal[:, :n] = fitted.normal_mask

    depth_scale = None
    if fc.saturate_price_depth:
        depth_scale = price_depth_scales(x["x_price"]) if fitted is None else fitted.price_depth_scale
    return Panel(units=units, dates=dates, money=money, ratios=ratios, base=base, x=x, act_unit=au,
                 ratios_mean=ratios_mean, base_mean=base_mean, pass_through=pass_through,
                 act_meta=meta, normal_mask=normal, groups=ucat, weights=weights,
                 controls=controls, control_names=cn, media=media, media_names=chans, sku_map=sku_map,
                 live_vars=live_vars, live_spend=live_spend, cfg=cfg, price_depth_scale=depth_scale,
                 training_treatments=None if fitted is None else fitted.treatments()[0].copy())
