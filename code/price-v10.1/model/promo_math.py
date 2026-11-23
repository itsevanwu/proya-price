"""优惠路径的派生变量：前置观望、后置回落、同品类交叉、平方项。
合成数据的真值和建模特征共用这一份定义；反事实里改了优惠路径后，用同样的函数重算。

输入均为 (单元数 G, 天数 T) 的 numpy 数组。
"""
from __future__ import annotations

import numpy as np


def _weights(k: int, decay: float) -> np.ndarray:
    w = decay ** np.arange(k)
    return w / w.sum()


def lead(x: np.ndarray, k: int, decay: float) -> np.ndarray:
    """前置：未来 k 天优惠力度的加权平均（越近权重越大）。系数预期为负：等活动。"""
    G, T = x.shape
    out = np.zeros_like(x, dtype=float)
    for j, w in enumerate(_weights(k, decay), start=1):
        out[:, : T - j] += w * x[:, j:]
    return out


def lag(x: np.ndarray, k: int, decay: float) -> np.ndarray:
    """后置：过去 k 天优惠力度的加权平均。系数预期为负：已囤货。"""
    G, T = x.shape
    out = np.zeros_like(x, dtype=float)
    for j, w in enumerate(_weights(k, decay), start=1):
        out[:, j:] += w * x[:, : T - j]
    return out


def cross(x: np.ndarray, groups: np.ndarray, weights: np.ndarray) -> np.ndarray:
    """同品类其他单元的加权平均力度（不含自己）。系数预期为负：蚕食。
    groups: (G,) 品类标签；weights: (G,) 单元规模。品类内只有自己时为 0。"""
    G, T = x.shape
    out = np.zeros_like(x, dtype=float)
    for g in range(G):
        mask = (groups == groups[g]) & (np.arange(G) != g)
        if mask.any():
            w = weights[mask] / weights[mask].sum()
            out[g] = w @ x[mask]
    return out


def derived(x_price: np.ndarray, x_order: np.ndarray, x_gift: np.ndarray, *,
            pre_days: int, post_days: int, decay: float,
            groups: np.ndarray, weights: np.ndarray,
            use_sq: bool = True, use_cross: bool = True,
            extra: dict | None = None) -> dict[str, np.ndarray]:
    """由三个超额力度生成全部优惠类变量。extra：直接并入的其他变量（如达播 x_live_*）。
    达播日的低价已经体现在 x_price 里，所以前置/后置/交叉也会随之反映达播。"""
    depth = np.clip(x_price + x_order, 0, None)  # 消费者看到的总降价幅度
    out = {
        "x_price": x_price,
        "x_order": x_order,
        "x_gift": x_gift,
        "pre": lead(depth, pre_days, decay),
        "post": lag(depth, post_days, decay),
    }
    if use_sq:
        out["x_price_sq"] = np.clip(x_price, 0, None) ** 2
    if use_cross:
        out["cross"] = cross(depth, groups, weights)
    for k, v in (extra or {}).items():
        out[k] = v
    return out


def live_period(expert: str, date, grain: dict) -> str:
    """达播活动的分组键：同一达人、同一粒度周期内的达播合成一个活动。合成数据真值与模型共用。"""
    import pandas as pd
    d = pd.Timestamp(date)
    g = grain.get(expert, "month")
    if g == "day":
        key = d.strftime("%Y-%m-%d")
    elif g == "week":
        key = f"{d.isocalendar().year}-W{d.isocalendar().week:02d}"
    else:
        key = d.strftime("%Y-%m")
    return f"LIVE|{expert}|{key}"
