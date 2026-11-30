"""促销反事实的精确增量公式及 CUDA 融合归约。

Meridian 在内部标准化的 KPI 上对 non-media treatments 为线性：
  Δraw[s,g,t] = Σn gamma_gn[s,g,n] × Δtreatment_normalized[g,t,n] × KPI_std × population[g]
因此广告、趋势、控制变量在两条路径中抵消，无需每个活动重复计算 Adstock/Hill。
这里只加速当前使用的 log KPI；level KPI 保留 Analyzer 路径。
"""
from __future__ import annotations

import numpy as np

from promo.model.posterior import allocate_draws
from promo.runtime import get_runtime


def effective_coefficients(mmm, treatment):
    """通过公开 transformer 求斜率，包含每个变量的 population scaling。"""
    from meridian import backend
    dtype = backend.np_float_dtype
    tr = mmm.non_media_transformer
    zero = np.zeros_like(treatment, dtype=dtype)
    slope = np.asarray(tr.forward(backend.to_tensor(zero + 1))) - np.asarray(tr.forward(backend.to_tensor(zero)))
    if not np.allclose(slope, slope[:, :1], rtol=1e-5, atol=1e-7):
        raise ValueError("non-media transformer 不再是按变量的仿射变换，无法使用增量公式")
    gamma = np.asarray(mmm.inference_data.posterior["gamma_gn"])
    if gamma.shape[-2:] != (treatment.shape[0], treatment.shape[-1]):
        raise ValueError("gamma_gn 的 geo / treatment 维度与面板不一致")
    gamma = gamma.reshape(-1, gamma.shape[-2], gamma.shape[-1])
    pop = np.asarray(mmm.input_data.population)
    scale = float(np.asarray(mmm.kpi_transformer.population_scaled_stdev))
    return np.asarray(gamma * slope[:, 0][None] * (scale * pop)[None, :, None], dtype=dtype)


def _reduce_numpy(gamma, da, dc, units, terms):
    """CPU 参考公式，也供测试与基准比较。"""
    qa = units[None] * np.exp(np.einsum("sgn,gtn->sgt", gamma, da))
    qc = units[None] * np.exp(np.einsum("sgn,gtn->sgt", gamma, dc))
    dq = qa - qc
    sums = np.stack([dq.sum(2), (dq * terms[0]).sum(2), (qc * terms[1]).sum(2),
                     (qc * terms[2]).sum(2), (qc * terms[3]).sum(2)])
    return sums, dq


def _cuda_kernel():
    """JIT 编译的核心运算：指数、利润分项相乘、按时间求和在设备上一次完成，只把按单元汇总的结果拷回主机。"""
    import jax
    import jax.numpy as jnp

    @jax.jit
    def reduce(gamma, da, dc, units, terms):
        qa = units[None] * jnp.exp(jnp.einsum("sgn,gtn->sgt", gamma, da, precision="highest"))
        qc = units[None] * jnp.exp(jnp.einsum("sgn,gtn->sgt", gamma, dc, precision="highest"))
        dq = qa - qc
        # 只把 (5, batch, G) 拷回主机，不回传整个 (batch,G,T)。XLA 融合指数、利润乘法及求和。
        return jnp.stack([dq.sum(2), (dq * terms[0]).sum(2), (qc * terms[1]).sum(2),
                          (qc * terms[2]).sum(2), (qc * terms[3]).sum(2)])
    return reduce


class FastCF:
    """快速反事实。对数模型下只有优惠变量变化时，件数之比 = exp(系数 × 变量差)，
    不必重算广告、控制项和趋势。初始化时用少量后验样本与官方 Analyzer 对账，不一致就停止。"""
    def __init__(self, mmm, P, cfg):
        """取出各单元各样本的有效系数，并与官方 Analyzer 的结果对账。"""
        from meridian import backend
        self.cfg, self.rt = cfg, get_runtime(cfg)
        self.base = P.treatments()[0]
        self.units = P.money["units"]
        self.gamma = effective_coefficients(mmm, self.base)
        self.dtype = backend.np_float_dtype
        import jax
        self.gpu = any(d.platform == "gpu" for d in jax.devices()) and self.rt.device != "cpu"
        self.kernel = _cuda_kernel() if self.gpu else None
        self.gamma_device = jax.device_put(self.gamma) if self.gpu else None
        self._verify(mmm)

    def _verify(self, mmm):
        """每次载入模型用少量真实后验样本与官方 Analyzer 对账，失败即停止。"""
        import arviz as az
        from meridian.analysis import analyzer
        from meridian.analysis.tensors import DataTensors
        post = mmm.inference_data.posterior.isel(chain=slice(0, 1), draw=slice(0, 2))
        an = analyzer.Analyzer(mmm, inference_data=az.InferenceData(posterior=post))
        altered = self.base.copy()
        altered[:, ::2, :] *= 0.5
        kw = dict(use_kpi=True, aggregate_geos=False, aggregate_times=False, batch_size=2)
        raw0 = np.asarray(an.expected_outcome(**kw)).reshape(-1, *self.units.shape)
        raw1 = np.asarray(an.expected_outcome(new_data=DataTensors(non_media_treatments=altered), **kw)).reshape(raw0.shape)
        delta = np.einsum("sgn,gtn->sgt", self.gamma[:len(raw0)], altered - self.base)
        tol = 3e-4 if self.dtype == np.float32 else 1e-8
        if not np.allclose(raw1 - raw0, delta, rtol=tol, atol=tol):
            raise ValueError("快速反事实与 Meridian Analyzer 不一致；可用 --no-fast-cf 对照")
        print(f"反事实增量公式对账通过（{len(raw0)} 个后验样本，{self.dtype.__name__}）", flush=True)

    def reduce(self, treat_a, treat_c, terms, keep_draws=False):
        """给定“方案下”和“反事实下”的优惠变量，分批算出每个样本、每个单元的增量件数和四个利润分项。
        没有变化的日期两边相消，只计算受影响的日期（含前后窗口和同品类溢出）。"""
        da = np.zeros_like(self.base) if treat_a is None else treat_a - self.base
        dc = treat_c - self.base
        S, G, _ = self.gamma.shape
        sums = np.zeros((5, S, G), dtype=np.float64)
        dq = allocate_draws((S, *self.units.shape), self.dtype, self.cfg) if keep_draws else None
        # 无变化的日期严格相消。保留前置/后置、同品类溢出及仅利润变化的日期。
        active = np.any((da != 0) | (dc != 0), axis=(0, 2)) | np.any(terms[1:] != 0, axis=(0, 1))
        if keep_draws:
            dq[:] = 0
        da, dc, units, terms = da[:, active], dc[:, active], self.units[:, active], terms[:, :, active]
        width = units.shape[1]
        if width == 0:
            result = {k: np.zeros((S, G)) for k in ("dQ_g", "vol_g", "leak_p_g", "leak_g_g", "comm_g", "dprofit_g")}
            if keep_draws:
                result["dQ"] = dq
            return result
        if self.gpu:
            import jax
            # 日期长度按 2 的幂分桶，多个活动复用同一张 XLA 图。
            bucket = max(16, 1 << (width - 1).bit_length())
            arrays = (np.pad(da, ((0, 0), (0, bucket-width), (0, 0))),
                      np.pad(dc, ((0, 0), (0, bucket-width), (0, 0))),
                      np.pad(units, ((0, 0), (0, bucket-width))),
                      np.pad(terms, ((0, 0), (0, 0), (0, bucket-width))))
            args = tuple(jax.device_put(np.asarray(v, dtype=self.dtype)) for v in arrays)
        for start in range(0, S, self.rt.draw_batch):
            stop = min(start + self.rt.draw_batch, S)
            if self.gpu:
                gamma = self.gamma_device[start:stop]
                # 尾批补齐，避免每个活动为不同尾批再编译一张 XLA 图。
                if len(gamma) < self.rt.draw_batch:
                    import jax.numpy as jnp
                    gamma = jnp.pad(gamma, ((0, self.rt.draw_batch - len(gamma)), (0, 0), (0, 0)))
                sums[:, start:stop] = np.asarray(self.kernel(gamma, *args))[:, :stop-start]
                if keep_draws:
                    # 完整 dQ 仅供显式请求；常规报表只需样本×单元汇总。
                    dq[start:stop, :, active] = _reduce_numpy(self.gamma[start:stop], da, dc, units, terms)[1]
            else:
                sums[:, start:stop], block = _reduce_numpy(self.gamma[start:stop], da, dc, units, terms)
                if keep_draws:
                    dq[start:stop, :, active] = block
        if not np.isfinite(sums).all():
            raise FloatingPointError("反事实出现非有限值；请检查模型外推或使用 --precision float64 复核")
        du, vol, lp, lg, comm = sums
        result = dict(dQ_g=du, vol_g=vol, leak_p_g=lp, leak_g_g=lg, comm_g=comm,
                      dprofit_g=vol - lp - lg - comm)
        if keep_draws:
            result["dQ"] = dq
        return result
