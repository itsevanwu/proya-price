"""逐活动反事实：实际 vs "保留常态日优惠、不做该活动"，增量件数、增量利润及分解，按单元和单品输出。

对同一批后验样本：
    Q_act = E[件数 | 实际优惠路径]
    Q_cf  = E[件数 | 该活动覆盖的单元×日 超额力度置 0，前置/后置/交叉/平方项随之重算]
    Δ件数 = Q_act − Q_cf
    Δ利润 = Σ Q_act·m_act − Σ Q_cf·m_cf − 固定投入
         = 量的贡献 Σ(Q_act−Q_cf)·m_act − 价格让利漏损 − 赠品漏损 − 固定投入
其中 m 为每件净利润：实收 − 平台费 − 佣金 − 商品成本 − 赠品成本 − 履约/退款处理。
活动日的 m_cf 按常态日到手价、常态日赠品率、常态日佣金率计算；其余日期 m_cf = m_act。
    Δ利润 = 量的贡献 − 价格让利漏损 − 赠品漏损 − 额外佣金 − 固定投入
额外佣金：本来就会买的人，这次因为走了达人渠道而多付的佣金（主要出现在达播活动）。
固定投入：排期活动的报名费等（config）；达播活动的坑位费（live_fees 表）+ 达播渠道广告花费（expense）。

去掉排期活动：把覆盖单元×日的 x_price/x_order/x_gift 置 0；
去掉达播活动：另外把 x_live_* 也置 0（达播日的专属低价已体现在 x_price 里）。
"""
from __future__ import annotations

import numpy as np
import pandas as pd

from promo.config import Config
from promo.model import depth
from promo.model.features import PROMO_KEYS, Panel, _roll
from promo.runtime import get_runtime


def _per_unit(num: np.ndarray, units: np.ndarray) -> np.ndarray:
    """合计金额 ÷ 件数 = 每件金额 (G,T)。无成交日用前后最近的有成交日填充。"""
    with np.errstate(divide="ignore", invalid="ignore"):
        v = np.where(units > 0, num / units, np.nan)
    df = pd.DataFrame(v.T).ffill().bfill()
    out = df.to_numpy().T
    return np.nan_to_num(out)


class Margins:
    """每件的收入、成本拆项（G,T）。"""

    def __init__(self, P: Panel, cfg: Config):
        """从面板的金额合计算出每件的各项收入和成本，以及它们的常态日水平。"""
        m, u = P.money, P.money["units"]
        c = cfg.cost
        # 平台费率：有 ERP Main 的 platform_cost 时按实际（单元×日，无值日前后填充）；否则用配置值
        with np.errstate(divide="ignore", invalid="ignore"):
            fr = np.where(m["pfee_base"] > 0, m["pfee"] / m["pfee_base"], np.nan)
        if np.isfinite(fr).any():
            self.fee = np.nan_to_num(pd.DataFrame(fr.T).ffill().bfill().to_numpy().T, nan=c.platform_fee_rate)
        else:
            self.fee = np.full(u.shape, c.platform_fee_rate)
        self.retail_u = _per_unit(m["retail"], u)
        self.paid_u = _per_unit(m["paid"], u)
        self.pfund_u = _per_unit(m["pfund"], u)
        self.gift_u = _per_unit(m["gift_cost"], u)
        self.cogs_u = _per_unit(m["cogs"], u)
        self.fulfill_u = _per_unit(c.fulfillment_per_order * m["orders_gross"]
                                   + c.refund_handling_per_order * m["refund_orders"], u)
        with np.errstate(divide="ignore", invalid="ignore"):
            cr = np.where(m["paid"] > 0, m["comm"] / m["paid"], np.nan)
        self.comm_rate = np.nan_to_num(pd.DataFrame(cr.T).ffill().bfill().to_numpy().T)
        # 常态日佣金率（去掉达播后，本来会买的人按常态日的渠道结构付佣金）
        b = cfg.baseline
        self.comm_base = np.nan_to_num(_roll(np.where(P.normal_mask, cr, np.nan), b.window_days, b.min_obs, "median"))
        # 常态日水平
        # 常态日水平（平均实收口径；与建模用的峰值口径无关）
        self.paid_base_u = self.retail_u * (P.base_mean["price_ratio"] - P.base_mean["order_rate"])
        self.gift_base_u = self.retail_u * P.base_mean["gift_rate"]

    def margin(self, paid_u, gift_u, comm_rate=None):
        """每件净利润 = 实收 + 平台出资 −（平台费率 + 佣金率）× 实收 − 商品成本 − 赠品成本 − 履约与退款处理。"""
        cr = self.comm_rate if comm_rate is None else comm_rate
        return (paid_u + self.pfund_u - (self.fee + cr) * paid_u
                - self.cogs_u - gift_u - self.fulfill_u)

    @property
    def m_act(self):
        """实际发生的每件净利润。"""
        return self.margin(self.paid_u, self.gift_u)


class CF:
    """反事实计算器：给定一组“被改动的优惠力度”，算出销量和利润相对实际的变化。

    对数模型下：反事实件数 = 观测件数 × exp(反事实与实际的对数期望之差)。
    只有优惠变量变化时，这个差值就是 系数 × 变量差，不必重算广告、趋势等其余部分，
    因此默认走快速路径（accelerator.FastCF）；初始化时会与官方 Analyzer 对账。"""
    def __init__(self, mmm, P: Panel, cfg: Config):
        """核对面板与模型输入一致（单元顺序、优惠变量），准备每件利润分项，按设定选择快速或官方路径。"""
        from meridian.analysis import analyzer
        self.P, self.cfg = P, cfg
        geos = [str(g) for g in mmm.input_data.geo.values]
        if geos != [str(u) for u in P.units]:
            raise ValueError("Meridian 的 geo 顺序与面板单元顺序不一致")
        tr, _ = P.treatments()
        if not np.allclose(np.asarray(mmm.input_data.non_media_treatments), tr):
            raise ValueError("面板重算的优惠变量与模型输入不一致（配置是否改过？）")
        self.an = analyzer.Analyzer(mmm)
        self.M = Margins(P, cfg)
        self.log = cfg.model.kpi_transform == "log"
        self.fast = None
        self._mask_cache = None
        if self.log and get_runtime(cfg).fast_cf:
            from promo.model.accelerator import FastCF
            self.fast = FastCF(mmm, P, cfg)
            return
        self._raw_act = self._raw(None)
        # 对数设定：实际件数取观测值，反事实 = 观测值 × exp(log 期望之差)；加法设定：直接用期望件数
        self.Q_act = (np.broadcast_to(P.money["units"], self._raw_act.shape) if self.log else self._raw_act)

    def _raw(self, treat):
        """官方 Analyzer 给出的 KPI 期望 (S,G,T)；treat 为 None 时用实际的优惠变量。"""
        from meridian.analysis.tensors import DataTensors
        nd = None if treat is None else DataTensors(non_media_treatments=treat)
        q = np.asarray(self.an.expected_outcome(use_kpi=True, aggregate_geos=False,
                                                aggregate_times=False, new_data=nd,
                                                batch_size=get_runtime(self.cfg).analysis_batch))
        return q.reshape(-1, q.shape[-2], q.shape[-1])  # (S,G,T)

    def _eo(self, treat):
        """给定优惠变量下的期望件数 (S,G,T)。"""
        if self.fast is not None:
            from promo.model.posterior import allocate_draws
            f = self.fast
            out = allocate_draws((len(f.gamma), *f.units.shape), f.dtype, self.cfg)
            delta = treat - f.base
            for start in range(0, len(f.gamma), f.rt.draw_batch):
                ix = slice(start, start + f.rt.draw_batch)
                out[ix] = f.units[None] * np.exp(np.einsum("sgn,gtn->sgt", f.gamma[ix], delta))
            return out
        r = self._raw(treat)
        if not self.log:
            return r
        return self.P.money["units"][None] * np.exp(r - self._raw_act)

    def run_mask(self, mask: np.ndarray, zero_keys=PROMO_KEYS, plan: dict | None = None,
                 fixed_cost: float = 0.0, Qc: np.ndarray | None = None, keep_draws: bool = True) -> dict:
        """mask: (G,T) bool。zero_keys：反事实中在 mask 内置 0 的变量。
        plan=None 时为"去掉活动"；否则为方案：把 mask 内的 x_price/x_order/x_gift 设为 plan 值，
        与 mask 内置 0 的反事实比较。"""
        P, M = self.P, self.M
        x = P.x
        zero = {k: np.where(mask, 0.0, x[k]) for k in zero_keys if k in x}
        cache_key = (tuple(zero), mask.shape, mask.tobytes())
        if self._mask_cache is None or self._mask_cache[0] != cache_key:
            self._mask_cache = (cache_key, P.treatments(zero)[0])
        tr_cf = self._mask_cache[1]
        fast = self.fast is not None and Qc is None
        if Qc is None and not fast:
            Qc = self._eo(tr_cf)
        tr_p = None
        if plan is None:
            Qa = None if fast else (self._eo(P.treatments()[0]) if self.fast else self.Q_act)
            paid_a, gift_a, comm_a = M.paid_u, M.gift_u, M.comm_rate
        else:
            xp = np.where(mask, plan["x_price"], x["x_price"])
            xo = np.where(mask, plan["x_order"], x["x_order"])
            xg = np.where(mask, plan["x_gift"], x["x_gift"])
            tr_p, _ = P.treatments({**zero, "x_price": xp, "x_order": xo, "x_gift": xg})
            Qa = None if fast else self._eo(tr_p)
            # 方案下的平均实收：由常态日平均实收和传导系数换算（两种力度口径的公式见 depth.mean_paid）
            plan_paid = depth.mean_paid(M.paid_base_u, M.retail_u, P.pass_through, xp + xo, self.cfg.feature.depth_scale)
            paid_a = np.where(mask, plan_paid, M.paid_u)
            gift_a = np.where(mask, M.retail_u * (P.base_mean["gift_rate"] + xg), M.gift_u)
            comm_a = np.where(mask, M.comm_base, M.comm_rate)
        paid_c = np.where(mask, M.paid_base_u, paid_a)
        gift_c = np.where(mask, M.gift_base_u, gift_a)
        comm_c = np.where(mask, M.comm_base, comm_a)
        m_a = M.margin(paid_a, gift_a, comm_a)
        if fast:
            terms = np.stack([m_a, (paid_c - paid_a) * (1 - M.fee), gift_a - gift_c,
                              comm_a * paid_a - comm_c * paid_c])
            return dict(self.fast.reduce(tr_p, tr_cf, terms, keep_draws=keep_draws), fixed=fixed_cost)
        dQ = Qa - Qc                                                           # (S,G,T)
        vol = (dQ * m_a).sum(axis=2)                                           # (S,G)
        leak_p = (Qc * ((paid_c - paid_a) * (1 - M.fee))).sum(axis=2)
        leak_g = (Qc * (gift_a - gift_c)).sum(axis=2)
        comm_x = (Qc * (comm_a * paid_a - comm_c * paid_c)).sum(axis=2)
        res = dict(dQ_g=dQ.sum(axis=2), vol_g=vol, leak_p_g=leak_p, leak_g_g=leak_g, comm_g=comm_x,
                   dprofit_g=vol - leak_p - leak_g - comm_x, fixed=fixed_cost)
        if keep_draws:
            res["dQ"] = dQ
        return res


def _q(v, p):
    """分位数，返回 Python 浮点数。"""
    return float(np.quantile(v, p))


def depth_response(cf: "CF", mults=(0.25, 0.5, 0.75, 1.0, 1.25, 1.5)) -> pd.DataFrame:
    """力度响应曲线（相当于 Meridian 给广告画的 response curve，这里换成促销力度）。
    对每个单元：把它有超额力度的日子（直降 + 叠券 > 0.5 个点）的力度（x_price / x_order / x_gift）整体乘以一个倍数，
    与"这些日子都回到常态日水平"（倍数 0）相比的增量件数和增量利润。倍数 1 = 历史实际的力度路径；> 1 超出历史范围，属于外推。
    利润里的平均实收按"常态日实收 − 传导系数 × 峰值降幅"换算（同方案模拟），不含活动固定投入。
    其他单元的力度保持实际值；同品类蚕食带来的其他单元件数变化计入该单元的结果。"""
    P, x = cf.P, cf.P.x
    G, T = len(P.units), len(P.dates)
    rows = []
    for g, u in enumerate(P.units):
        depth = x["x_price"][g] + x["x_order"][g]
        on = depth > 0.005
        if not on.any():
            continue
        d1, dmax = float(depth[on].mean()), float(depth.max())
        mask = np.zeros((G, T), bool)
        mask[g, on] = True   # 只动有超额力度的日子；其余日子（力度在常态附近的小幅波动）两边都保持实际值
        Qc = None if cf.fast else cf._eo(P.treatments({k: np.where(mask, 0.0, x[k]) for k in PROMO_KEYS})[0])
        base = dict(unit=u, promo_days=int(on.sum()), hist_avg_depth=d1, hist_max_depth=dmax)
        rows.append(dict(**base, mult=0.0, avg_depth=0.0, incr_units_mean=0.0, incr_units_p10=0.0, incr_units_p90=0.0,
                         incr_profit_mean=0.0, incr_profit_p10=0.0, incr_profit_p90=0.0, p_profit_positive=np.nan))
        for m in mults:
            s = summarize(cf.run_mask(mask, plan={k: m * x[k] for k in PROMO_KEYS}, Qc=Qc, keep_draws=False))
            rows.append(dict(**base, mult=float(m), avg_depth=m * d1,
                             **{k: s[k] for k in ("incr_units_mean", "incr_units_p10", "incr_units_p90", "incr_profit_mean",
                                                  "incr_profit_p10", "incr_profit_p90", "p_profit_positive")}))
    return pd.DataFrame(rows)


def summarize(res: dict) -> dict:
    """把一次反事实的逐样本结果汇总成：增量件数和增量利润的均值、80% 区间、盈利概率，以及利润各分项的均值。"""
    dQ = res["dQ_g"].sum(axis=1)
    dpi = res["dprofit_g"].sum(axis=1) - res["fixed"]
    return dict(incr_units_mean=dQ.mean(), incr_units_p10=_q(dQ, .1), incr_units_p90=_q(dQ, .9),
                incr_profit_mean=dpi.mean(), incr_profit_p10=_q(dpi, .1), incr_profit_p90=_q(dpi, .9),
                p_profit_positive=float((dpi > 0).mean()),
                volume_contrib=res["vol_g"].sum(axis=1).mean(),
                price_giveaway_leak=res["leak_p_g"].sum(axis=1).mean(),
                gift_leak=res["leak_g_g"].sum(axis=1).mean(),
                extra_commission=res["comm_g"].sum(axis=1).mean(),
                fixed_cost=res["fixed"])


def activity_masks(P: Panel) -> dict[str, tuple[np.ndarray, tuple]]:
    """活动 id → (mask, 反事实中置 0 的变量)。另加三个合计：ALL_CALENDAR、ALL_LIVE、ALL_EXECUTED。"""
    G, T = len(P.units), len(P.dates)
    uidx = {u: i for i, u in enumerate(P.units)}
    tidx = pd.Series(np.arange(T), index=P.dates)
    all_keys = tuple(PROMO_KEYS) + tuple(P.live_vars)
    fc = P.cfg.feature
    expert = P.act_meta.drop_duplicates("act_id").set_index("act_id")["expert"]
    out = {}
    union = {"calendar": np.zeros((G, T), bool), "live": np.zeros((G, T), bool)}
    for (aid, kind), d in P.act_unit.groupby(["act_id", "kind"]):
        m = np.zeros((G, T), bool)
        m[d["unit"].map(uidx).to_numpy(), tidx[d["date"]].to_numpy()] = True
        if kind == "calendar":
            keys = PROMO_KEYS
        else:  # 只去掉该达人的达播变量（同一天另一位达人的达播保留）
            keys = tuple(PROMO_KEYS) + (fc.live_experts.get(expert.get(aid), fc.live_other_var),)
        out[aid] = (m, keys)
        union[kind] |= m
    if union["calendar"].any():
        out["ALL_CALENDAR"] = (union["calendar"], PROMO_KEYS)
    if union["live"].any():
        out["ALL_LIVE"] = (union["live"], all_keys)
    out["ALL_EXECUTED"] = (union["calendar"] | union["live"], all_keys)
    return out


def sku_shares(P: Panel, sku_day: pd.DataFrame, t0, t1) -> pd.DataFrame:
    """单元内各单品在时间窗内的净件数占比，用于把单元增量分摊到单品（长尾单元为近似）。"""
    d = sku_day[(sku_day["date"] >= t0) & (sku_day["date"] <= t1)].merge(P.sku_map[["sku", "unit"]], on="sku")
    s = d.groupby(["unit", "sku"])["units"].sum().reset_index()
    s["share"] = s["units"] / s.groupby("unit")["units"].transform("sum")
    s["share"] = s["share"].fillna(0)
    return s[["unit", "sku", "share"]]


AGG = {"ALL_CALENDAR": "全部排期活动", "ALL_LIVE": "全部达播", "ALL_EXECUTED": "全部活动（排期 + 达播）"}


def run_all(cf: CF, sku_day: pd.DataFrame, cfg: Config) -> dict[str, pd.DataFrame]:
    """对每个活动和三个合计（全部排期 / 全部达播 / 全部活动）各做一次反事实，输出逐活动、逐单元、逐单品和按类型汇总的表。

    活动之间有重叠，单个活动的增量不能直接相加；合计以 ALL_EXECUTED 为准。"""
    P = cf.P
    masks = activity_masks(P)
    meta = P.act_meta.drop_duplicates("act_id").set_index("act_id")
    fc = cfg.feature
    rows, by_unit, by_sku = [], [], []
    singles = {k: v for k, v in masks.items() if k not in AGG}
    for aid, (m, keys) in masks.items():
        if not m.any():
            continue
        if aid in AGG:
            kinds = {"ALL_CALENDAR": ("calendar",), "ALL_LIVE": ("live",), "ALL_EXECUTED": ("calendar", "live")}[aid]
            fixed = float(meta.loc[meta["kind"].isin(kinds), "fixed_cost"].sum())
        else:
            fixed = float(meta.loc[aid, "fixed_cost"]) if aid in meta.index else 0.0
        res = cf.run_mask(m, zero_keys=keys, fixed_cost=fixed, keep_draws=False)
        s = summarize(res)
        tcols = np.nonzero(m.any(axis=0))[0]
        t0, t1 = P.dates[tcols.min()], P.dates[tcols.max()]
        overl = 0
        if aid not in AGG:
            overl = sum(1 for b, (mb, _) in singles.items() if b != aid and (mb & m).any())
        covered = m.any(axis=1)
        kind = meta.loc[aid, "kind"] if aid in meta.index else "total"
        row = dict(act_id=aid, kind=kind,
                   act_name=meta.loc[aid, "act_name"] if aid in meta.index else AGG[aid],
                   rule=meta.loc[aid, "优惠规则"] if aid in meta.index else "",
                   start=t0.date(), end=t1.date(), days=len(tcols), n_units=int(covered.sum()),
                   n_overlap_acts=overl,
                   avg_x_price=float(P.x["x_price"][m].mean()), avg_x_order=float(P.x["x_order"][m].mean()),
                   avg_x_gift=float(P.x["x_gift"][m].mean()),
                   actual_units_in_window=float(P.money["units"][m].sum()),
                   live_spend=float(meta.loc[aid, "live_spend"]) if aid in meta.index else np.nan, **s)
        own = res["dQ_g"][:, covered].sum(axis=1)
        row["incr_units_covered_mean"] = own.mean()
        row["incr_units_spillover_mean"] = (res["dQ_g"].sum(axis=1) - own).mean()
        rows.append(row)
        # 按单元
        start = len(by_unit)
        for g, u in enumerate(P.units):
            dq, dp = res["dQ_g"][:, g], res["dprofit_g"][:, g]
            if abs(dq.mean()) < 1e-9 and not covered[g]:
                continue
            by_unit.append(dict(act_id=aid, unit=u, covered=bool(covered[g]), incr_units_mean=dq.mean(),
                                incr_units_p10=_q(dq, .1), incr_units_p90=_q(dq, .9),
                                incr_profit_mean=dp.mean(), incr_profit_p10=_q(dp, .1), incr_profit_p90=_q(dp, .9),
                                p_profit_positive=float((dp > 0).mean())))
        # 按单品（单元增量按窗口内件数占比分摊）
        sh = sku_shares(P, sku_day, t0 - pd.Timedelta(days=fc.pre_days), t1 + pd.Timedelta(days=fc.post_days))
        ub = pd.DataFrame(by_unit[start:])
        if len(ub):
            x = ub.merge(sh, on="unit")
            x["incr_units_mean"] *= x["share"]
            x["incr_profit_mean"] *= x["share"]
            by_sku.append(x[["act_id", "unit", "sku", "share", "covered", "incr_units_mean", "incr_profit_mean"]])
    act = pd.DataFrame(rows)
    unit_df = pd.DataFrame(by_unit)
    sku_df = pd.concat(by_sku, ignore_index=True) if by_sku else pd.DataFrame()
    # 按活动类型汇总（单个活动增量在重叠时不可加总，这里只做描述）
    t = act[~act["act_id"].isin(list(AGG))].copy()
    t["type"] = [_act_type(n, k) for n, k in zip(t["act_name"], t["kind"])]
    by_type = t.groupby("type").agg(n=("act_id", "count"), incr_units=("incr_units_mean", "sum"),
                                    incr_profit=("incr_profit_mean", "sum"), fixed_cost=("fixed_cost", "sum"),
                                    share_profit_positive=("p_profit_positive", lambda s: (s > 0.5).mean())).reset_index()
    sku_total = sku_df[sku_df["act_id"] == "ALL_EXECUTED"].drop(columns="act_id") if len(sku_df) else sku_df
    return dict(activity_incremental=act, activity_by_unit=unit_df, activity_by_sku=sku_df,
                sku_incremental_all=sku_total, activity_by_type=by_type)


def _act_type(name: str, kind: str = "calendar") -> str:
    """按活动名称里的关键词归类（618、双11、38节……），只用于汇总展示。"""
    if kind == "live":
        return "达播-" + str(name).split(" ")[0]
    for k, v in [("会员日", "会员日"), ("品牌日", "品牌/品类日"), ("品类日", "品牌/品类日"), ("新品", "新品首发"),
                 ("618", "618"), ("双11", "双11"), ("双十一", "双11"), ("双12", "双12"), ("年货", "年货节"),
                 ("女王", "38节"), ("38", "38节"), ("88", "88大促"), ("99", "99大促")]:
        if k in str(name):
            return v
    return "其他"
