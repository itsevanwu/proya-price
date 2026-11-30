"""优惠力度的度量口径（唯一定义）。

模型里的“力度”都是相对常态日的超额部分，0 = 常态日水平。这里集中定义三件事，
特征构造、方案模拟、利润换算都从这里取，保证口径一致：

1. 价格比 → 超额力度（excess）
2. 方案的到手价 ↔ 超额力度（plan_to_x / x_to_plan）
3. 峰值力度 → 平均实收（mean_paid）

两种口径（FeatureConfig.depth_scale）：

- "log_normal"（v11 默认）：相对常态成交价的对数降幅。
      x_price = ln(常态规范到手价 / 当日规范到手价)
      x_order = ln(当日规范 / 当日极限) − ln(常态规范 / 常态极限)
  两者相加 = ln(常态极限到手价 / 当日极限到手价)，即消费者看到的总降幅。
  系数可以直接读成价格弹性，各单元可比，也不依赖零售价（零售价是当前快照，
  个别单品的常态成交价已高于它）。

- "rsp_points"（v10 及以前）：以零售价为分母的点数差。
      x_price = 常态规范价比 − 当日规范价比
      x_order = 当日叠券深度 − 常态叠券深度
  常态价比在各单元之间从 0.63 到 1.04 不等，同样的“10 个点”含义不同。

赠品力度 x_gift 两种口径下都是“赠品成本 ÷ 零售价”的超额部分。

符号约定：p1 = 规范到手价 ÷ 零售价；p2 = 极限到手价 ÷ 零售价 = p1 − 叠券深度；
b1、b2 是它们的常态日基准。
"""
from __future__ import annotations

import numpy as np

LOG = "log_normal"
POINTS = "rsp_points"


def _stages(ratios: dict, floor: float):
    """(p1, p2)：两阶段价格比，下限 floor。

    件数不足的日子，峰值用“平均值 − 常见差距”近似，可能得到 0 甚至负数（真实数据里
    出现过超额直降 1.555）。价格比不可能小于等于 0，统一截到 floor。
    """
    p1 = np.maximum(ratios["price_ratio"], floor)
    p2 = np.clip(ratios["price_ratio"] - ratios["order_rate"], floor, None)
    return p1, p2


def excess(ratios: dict, base: dict, scale: str = LOG, floor: float = 0.05) -> dict:
    """价格比 → 超额力度。无成交日（NaN）记为 0，即常态日水平。"""
    gift = np.nan_to_num(ratios["gift_rate"] - base["gift_rate"])
    with np.errstate(invalid="ignore", divide="ignore"):
        p1, p2 = _stages(ratios, floor)
        b1, b2 = _stages(base, floor)
        if scale == LOG:
            x_price = np.log(b1 / p1)
            x_order = np.log(p1 / p2) - np.log(b1 / b2)
        elif floor <= 0:
            # v10 的原始写法（不截断）。单独保留是为了让 --spec v10 的模型输入与历史结果逐值相同
            x_price = base["price_ratio"] - ratios["price_ratio"]
            x_order = ratios["order_rate"] - base["order_rate"]
        else:
            # 点数口径配合截断：避免出现大于 1 的降幅
            x_price = b1 - p1
            x_order = (p1 - p2) - (b1 - b2)
    return {"x_price": np.nan_to_num(x_price), "x_order": np.nan_to_num(x_order), "x_gift": gift}


def n_floored(ratios: dict, floor: float = 0.05) -> int:
    """价格比被截到下限的单元×日个数，供数据检查使用。"""
    with np.errstate(invalid="ignore"):
        p1 = ratios["price_ratio"]
        p2 = ratios["price_ratio"] - ratios["order_rate"]
        return int(((p1 < floor) | (p2 < floor)).sum())


def plan_to_x(std_ratio, peak_ratio, base: dict, scale: str = LOG, floor: float = 0.05):
    """方案的 规范到手价/零售价、极限到手价/零售价 → (x_price, x_order)。

    base：各单元×日的常态基准，所以同一个方案在不同单品上的超额力度不同。
    """
    b1, b2 = _stages(base, floor)
    std = np.maximum(std_ratio, floor)
    peak = np.clip(peak_ratio, floor, None)
    if scale == LOG:
        return np.log(b1 / std), np.log(std / peak) - np.log(b1 / b2)
    return b1 - std, (std - peak) - (b1 - b2)


def x_to_plan(x_price, x_order, base: dict, scale: str = LOG, floor: float = 0.05):
    """plan_to_x 的逆运算：超额力度 → (规范到手价/零售价, 极限到手价/零售价)。"""
    b1, b2 = _stages(base, floor)
    if scale == LOG:
        std = b1 * np.exp(-x_price)
        peak = std / (np.exp(x_order) * b1 / b2)
        return std, peak
    std = b1 - x_price
    return std, std - ((b1 - b2) + x_order)


def mean_paid(paid_base_u, retail_u, pass_through, depth, scale: str = LOG):
    """给定峰值口径的总超额力度 depth = x_price + x_order，换算每件平均实收（元）。

    不是每个人都能拿到极限到手价，所以平均实收的降幅小于峰值降幅，两者之比是
    传导系数 pass_through（由历史数据回归得到，可以按单元不同）。

    - 对数口径：平均实收 = 常态平均实收 × exp(−传导系数 × depth)
    - 点数口径：平均实收 = 常态平均实收 − 零售价 × 传导系数 × depth
    """
    if scale == LOG:
        return paid_base_u * np.exp(-pass_through * depth)
    return paid_base_u - retail_u * pass_through * depth


def fit_pass_through(dp: np.ndarray, dm: np.ndarray, by_unit: bool = True, shrink: float = 30.0,
                     min_abs: float = 0.01, bounds: tuple = (0.3, 1.5)):
    """传导系数：峰值超额力度每变动 1，平均实收口径的超额力度变动多少。

    dp、dm：(G,T) 峰值口径和平均口径的总超额力度。
    返回 (全店系数, 各单元系数 (G,1))。

    by_unit=True（v11）：
        取“平均口径力度 ÷ 峰值口径力度”的中位数，而不是过原点回归。
        峰值取的是当天成交价的低分位，个别日子会低到接近 0（合成数据里约一成的格子、真实数据里
        也有超额直降大于 1 的情况）。回归的斜率由这些极端点决定：合成数据上回归得到 0.44，
        而绝大多数日子的比值在 0.9 左右；真实数据三批取数的回归结果是 0.79、1.10、0.97，很不稳定。
        中位数不受极端点影响，两种力度口径下的结果也一致。
        各单元用券率不同，所以按单元取中位数；样本少的单元向全店值收缩：
            权重 = n / (n + shrink)，n 是该单元力度明显偏离常态（|dp| > min_abs）的天数。
    by_unit=False（v10）：全店一个系数，过原点回归，与历史结果逐值相同。
    """
    sel = np.abs(dp) > min_abs
    units = np.ones((dp.shape[0], 1))
    if not by_unit:
        total = float((dp[sel] @ dm[sel]) / (dp[sel] @ dp[sel])) if sel.sum() > 30 else 1.0
        return total, units * total
    total = float(np.median(dm[sel] / dp[sel])) if sel.sum() > 30 else 1.0
    total = float(np.clip(total, *bounds))
    units *= total
    for g in range(dp.shape[0]):
        s = sel[g]
        n = int(s.sum())
        if n < 5:
            continue
        own = float(np.median(dm[g, s] / dp[g, s]))
        w = n / (n + shrink)
        units[g, 0] = w * own + (1 - w) * total
    return total, np.clip(units, *bounds)
