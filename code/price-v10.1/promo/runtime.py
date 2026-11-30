"""运行资源配置。此模块只导入标准库，必须在 NumPy/JAX/Meridian 前调用 bootstrap。"""
from __future__ import annotations

import argparse
from dataclasses import asdict, dataclass
import json
import os
from pathlib import Path
import sys
import time


@dataclass
class RuntimeConfig:
    """运行资源：设备、精度、线程数和各类批量大小。只影响速度和内存，不影响模型设定。"""
    device: str = "auto"
    precision: str = "float64"
    cpu_threads: int = 8
    chain_batch: int = 4
    draw_batch: int = 128
    analysis_batch: int = 128
    reconstruction_batch: int = 64
    gpu_memory_fraction: float = 0.80
    host_array_mib: int = 256
    work_dir: str = "./result/.runtime"
    fast_cf: bool = True


def add_arguments(ap):
    """把运行资源参数加到命令行解析器上。"""
    r = RuntimeConfig()
    ap.add_argument("--device", choices=["auto", "cuda", "cpu"], default=r.device)
    ap.add_argument("--precision", choices=["float32", "float64"], default=r.precision)
    for flag in ("cpu_threads", "chain_batch", "draw_batch", "analysis_batch", "reconstruction_batch", "host_array_mib"):
        ap.add_argument("--" + flag.replace("_", "-"), type=int, default=getattr(r, flag))
    ap.add_argument("--gpu-memory-fraction", type=float, default=r.gpu_memory_fraction)
    ap.add_argument("--work-dir", default=r.work_dir, help="JAX 编译缓存与临时预测数组目录，建议放 /mnt/workspace")
    ap.add_argument("--no-fast-cf", action="store_true", help="使用原版 Analyzer 反事实，供一致性对照")


def options(args) -> RuntimeConfig:
    """命令行参数 → RuntimeConfig，并做取值校验。"""
    r = RuntimeConfig(**{k: getattr(args, k) for k in asdict(RuntimeConfig()) if k != "fast_cf"})
    r.fast_cf = not args.no_fast_cf
    for name in ("cpu_threads", "chain_batch", "draw_batch", "analysis_batch", "reconstruction_batch", "host_array_mib"):
        if getattr(r, name) < 1:
            raise ValueError(f"{name} 必须为正整数")
    if not 0 < r.gpu_memory_fraction <= 0.95:
        raise ValueError("gpu_memory_fraction 必须在 (0, 0.95] 之间")
    return r


def bootstrap(argv=None) -> RuntimeConfig:
    """在导入数值库之前解析运行参数并设置环境变量（线程数、后端、显存策略必须在导入前生效）。"""
    ap = argparse.ArgumentParser(add_help=False, allow_abbrev=False)
    add_arguments(ap)
    args, _ = ap.parse_known_args(sys.argv[1:] if argv is None else argv)
    r = options(args)
    configure_environment(r)
    return r


def configure_environment(r):
    """设置线程上限、Meridian 后端、JAX 精度与显存预分配、编译缓存位置等环境变量。"""
    # 固定线程上限，避免 BLAS、TF 与 8 vCPU 的宿主配额相互抢占。
    for key in ("OMP_NUM_THREADS", "OPENBLAS_NUM_THREADS", "MKL_NUM_THREADS", "NUMEXPR_NUM_THREADS", "TF_NUM_INTRAOP_THREADS"):
        os.environ[key] = str(r.cpu_threads)
    os.environ["TF_NUM_INTEROP_THREADS"] = "1"
    os.environ.setdefault("TF_FORCE_GPU_ALLOW_GROWTH", "true")
    os.environ.setdefault("TF_CPP_MIN_LOG_LEVEL", "2")
    os.environ.setdefault("MERIDIAN_BACKEND", "jax")
    os.environ.setdefault("JAX_DEFAULT_MATMUL_PRECISION", "highest")
    if r.device == "cuda" and os.environ["MERIDIAN_BACKEND"] != "jax":
        raise RuntimeError("CUDA 入口要求 MERIDIAN_BACKEND=jax，请移除旧的 TensorFlow 后端配置")
    os.environ["MERIDIAN_ENABLE_JAX_X64"] = "true" if r.precision == "float64" else "false"
    os.environ["JAX_ENABLE_X64"] = os.environ["MERIDIAN_ENABLE_JAX_X64"]
    if r.device == "cpu":
        os.environ["JAX_PLATFORMS"] = "cpu"
    elif r.device == "cuda":
        # 首个后端负责计算，Meridian 的采样进度回调需要 CPU 设备接收步数。
        os.environ["JAX_PLATFORMS"] = "cuda,cpu"
    os.environ["XLA_PYTHON_CLIENT_MEM_FRACTION"] = str(r.gpu_memory_fraction)
    os.environ.setdefault("JAX_COMPILATION_CACHE_DIR", str(Path(r.work_dir).resolve() / "jax_cache"))
    os.environ.setdefault("JAX_PERSISTENT_CACHE_MIN_COMPILE_TIME_SECS", "1")
    os.environ.setdefault("JAX_COMPILATION_CACHE_MAX_SIZE", str(2 * 1024 ** 3))


def get_runtime(cfg) -> RuntimeConfig:
    """取设定里的运行资源；旧存档没有这个字段时补默认值。"""
    # 兼容旧 config.pkl。
    if not hasattr(cfg, "runtime"):
        cfg.runtime = RuntimeConfig()
    return cfg.runtime


def initialize(cfg, args=None) -> dict:
    """确认运行设备和精度已按设定生效，返回写进 performance.json 的环境信息；要求 CUDA 却没有时报错。"""
    if args is not None:
        cfg.runtime = options(args)
    r = get_runtime(cfg)
    if "meridian.backend" not in sys.modules:
        configure_environment(r)
    import jax
    if "meridian.backend" not in sys.modules:
        jax.config.update("jax_enable_x64", r.precision == "float64")
    if bool(jax.config.jax_enable_x64) != (r.precision == "float64"):
        raise RuntimeError("JAX 精度已初始化且与配置不同；请在新 Python 进程中设置 --precision")
    devices = jax.devices()
    if r.device == "cuda" and not any(d.platform == "gpu" for d in devices):
        raise RuntimeError("没有检测到 JAX CUDA 设备。请按 requirements-cuda.txt 安装 CUDA 12 依赖")
    # Meridian 依赖 TF，但数值计算由 JAX 执行。隐藏 TF 的 GPU，避免两套分配器争抢 A10。
    if os.environ.get("MERIDIAN_BACKEND", "jax") == "jax":
        import tensorflow as tf
        try:
            tf.config.set_visible_devices([], "GPU")
        except RuntimeError as exc:
            raise RuntimeError("TensorFlow 已提前初始化 GPU；请用新的进程启动入口") from exc
    info = {"settings": asdict(r), "devices": [str(d) for d in devices],
            "jax": jax.__version__, "backend": os.environ.get("MERIDIAN_BACKEND", "jax")}
    print("运行资源：" + json.dumps(info, ensure_ascii=False), flush=True)
    return info


def chain_batches(total: int, size: int):
    """把链数按每批上限拆开：4 条链每批 2 条 → [2, 2]；一批能跑完时返回整数。"""
    if total < 1 or size < 1:
        raise ValueError("采样链数与每批链数必须为正整数")
    batches = [min(size, total - i) for i in range(0, total, size)]
    return batches[0] if len(batches) == 1 else batches


def release_fold():
    """折间释放旧面板与不同形状的 XLA 图；不并发训练占满同一张卡。"""
    import gc
    gc.collect()
    if "jax" in sys.modules:
        sys.modules["jax"].clear_caches()


class Timings:
    """分阶段计时，连同内存峰值写进 performance.json。"""
    def __init__(self):
        """开始计时。"""
        self.start = self.last = time.perf_counter()
        self.stages = {}

    def mark(self, name):
        """记录从上一个记号到现在的耗时。"""
        now = time.perf_counter()
        self.stages[name] = round(now - self.last, 3)
        self.last = now

    def save(self, path, runtime_info):
        """写出各阶段耗时、总耗时和主机内存峰值。"""
        import resource
        Path(path).write_text(json.dumps({"runtime": runtime_info, "stages_seconds": self.stages,
                                         "peak_host_rss_mib": round(resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1024, 1),
                                         "total_seconds": round(time.perf_counter() - self.start, 3)},
                                        ensure_ascii=False, indent=2), encoding="utf-8")
