"""CSV 的可失效 Parquet 读取缓存，保留原有字符串/空值口径。"""
from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path
import tempfile

import pandas as pd


def read_csv_files(files, cache_dir=None):
    """读入并合并一组 CSV。给了缓存目录时，按“路径 + 大小 + 修改时间”建 Parquet 缓存，源文件一变缓存自动失效。"""
    files = [Path(f) for f in files]
    key = [(str(f.resolve()), f.stat().st_mtime_ns, f.stat().st_size) for f in files]
    if cache_dir is None or os.environ.get("PRICE_DISABLE_TABLE_CACHE") == "1":
        return pd.concat([pd.read_csv(f, dtype=str, keep_default_na=False) for f in files], ignore_index=True)
    digest = hashlib.sha256(json.dumps(key).encode()).hexdigest()
    path = Path(cache_dir) / "table_cache" / (digest + ".parquet")
    if path.exists():
        try:
            return pd.read_parquet(path)
        except (ImportError, OSError, ValueError):
            pass  # 缓存损坏时从 CSV 重建。
    frame = pd.concat([pd.read_csv(f, dtype=str, keep_default_na=False) for f in files], ignore_index=True)
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile(dir=path.parent, suffix=".parquet", delete=False) as f:
            tmp = Path(f.name)
        try:
            frame.to_parquet(tmp, index=False)
            os.replace(tmp, path)
        finally:
            tmp.unlink(missing_ok=True)
    except (ImportError, OSError):
        pass  # 没有 pyarrow 或缓存目录只读时，仍可正常读入 CSV。
    return frame
