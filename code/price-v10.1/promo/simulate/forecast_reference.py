"""用训练期同一单元的相似日期校准样本外的对数销量水平。"""
from dataclasses import dataclass

import numpy as np


@dataclass
class HistoricalReference:
    """每个单元、每个预测日对应的若干训练期相似日及其权重，和这些相似日的加权对数销量。"""
    indices: np.ndarray   # unit × forecast day × historical neighbour
    weights: np.ndarray
    log_units: np.ndarray

    def apply(self, latent, n_train):
        """每个后验样本保留一半模型相对历史邻居的对数销量变化。"""
        result = latent[:, :, n_train:].copy()
        for g, indices in enumerate(self.indices):
            historical = latent[:, g, indices]
            reference = np.einsum("btk,tk->bt", historical, self.weights[g])
            result[:, g] = self.log_units[g] + 0.5 * (result[:, g] - reference)
        return result


def historical_reference(training, panel, neighbors):
    """距离使用已知排期、力度、达播、季节和日期，销量只从截止日前读取。"""
    n = len(training.dates)
    if neighbors < 1 or not panel.dates[:n].equals(training.dates) or panel.units != training.units:
        raise ValueError("历史参照需要一致的训练前缀、单元和正数邻居数")
    target = np.log1p(training.money["units"])
    k = min(n, neighbors)
    future = np.arange(n, len(panel.dates))
    past = np.arange(n)
    # 月份的距离使用年度周期，允许去年同期进入参照集。
    age = future[:, None] - past
    calendar = (n - 1 - past) / 180 + 2 * np.sin(np.pi * age / 365.25) ** 2
    calendar += 0.25 * (age % 7 != 0)
    shape = (len(panel.units), len(future), k)
    indices = np.empty(shape, dtype=int)
    weights = np.empty(shape)
    event_cols = [i for i, c in enumerate(panel.control_names)
                  if c == "event" or c.startswith("ev_")]
    for g in range(len(panel.units)):
        distance = calendar.copy()
        for j in event_cols:
            flag = panel.controls[g, :, j]
            distance += 4 * np.abs(flag[future, None] - flag[past])
        for name, scale in [("x_price", .15), ("x_order", .10), ("x_gift", .03),
                            *((name, .50) for name in training.live_vars)]:
            v = panel.x[name][g]
            distance += np.minimum(np.abs(v[future, None] - v[past]) / scale, 3)
        # 忽略上市前的零销量，上市后保留零销量日。
        launched = np.flatnonzero(training.money["units_gross"][g] > 0)
        first = int(launched[0]) if launched.size else 0
        distance[:, :first] = np.inf
        idx = np.argsort(distance, axis=1, kind="stable")[:, :k]
        d = np.take_along_axis(distance, idx, axis=1)
        w = np.exp(-(d - d[:, :1]))
        indices[g] = idx
        weights[g] = w / w.sum(axis=1, keepdims=True)
    levels = (np.take_along_axis(target[:, None, :], indices, axis=2) * weights).sum(axis=2)
    return HistoricalReference(indices, weights, levels)
