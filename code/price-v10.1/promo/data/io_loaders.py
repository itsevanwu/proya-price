"""原始表的字段定义、读取与基础清洗。字段名与《字段表》一致。

必需表：orders（订单表）、products（产品主数据）、promotions（活动排期）、expense（投放花费）
可选表：erp_detail（ERP）、erp_main（ERP Main）、self_live（自播订单）、live（达播排期）、live_fees（坑位费）
可选表缺失时，对应处理自动跳过（例如没有 ERP 就不剔除预售、退款按 refund_status=5 整单处理）。
"""
from __future__ import annotations

import warnings
from pathlib import Path

import pandas as pd

from promo.config import Config

# 只列建模用到的字段；其余字段读入后保留但不使用
GIFT_FIELDS = ("final_code_combination", "main_product_code", "gift_product_code")
TABLES = {
    "gift_mapping": dict.fromkeys(GIFT_FIELDS, "str"),
    "orders": {  # order sheet
        "oid": "str", "pay_time": "str", "goods_name": "str", "spec_id": "str",
        "platform_name": "str", "total_amount": "num", "talent_id": "str", "talent_nm": "str",
        "tot_comsn_amt": "num", "share_amount": "num", "tm_promotion_desc": "str",
        "share_discount": "num", "refund_status": "int", "refund_time": "str",
        "product_codes": "str",
    },
    "products": {  # main
        "product_code": "str", "product_name": "str", "third_category": "str",
        "single_name": "str", "product_grading": "str", "product_cost": "num",
        "retail_price": "num", "deleted": "str", "brand": "str", "series": "str",
        "product_type": "str", "product_echelon": "str", "single_name_summary": "str",
    },
    "promotions": {  # Promotion
        "序号": "str", "年份": "str", "活动名称": "str", "优惠规则": "str", "价格档": "str",
        "赠品档": "str", "记录类型": "str", "适用范围(渠道：店铺/账号)": "str", "系列线": "str",
        "开始日期": "str", "结束日期": "str", "状态": "str",
    },
    "expense": {  # expense（替代 Advertisement）
        "date_time": "str", "channel1": "str", "channel2": "str", "point_map": "str",
        "big_product_name": "str", "spend": "num",
    },
    "erp_detail": {  # ERP（明细）
        "oid": "str", "tid": "str", "goods_id": "str", "num": "num", "price": "num",
        "share_amount": "num", "total_amount": "num", "refund_amount": "num", "refund_num": "num",
        "refund_status": "int", "trade_status": "int", "pay_time": "str", "platform_name": "str", "brand": "str",
    },
    "erp_main": {  # ERP Main
        "tid": "str", "pay_status": "int", "platform_cost": "num", "trade_status": "int",
        "paid": "num", "received": "num", "goods_count": "num", "platform_name": "str", "brand": "str",
    },
    "self_live": {  # self live
        "sub_order": "str", "parent_order": "str", "live_id": "str", "username": "str",
        "item_id": "str", "pay_time": "str", "pay_amt": "num", "live_start_time": "str",
    },
    "live": {  # live（达播排期）
        "live_date": "str", "goods_id": "str", "expert_name": "str",
    },
    "live_fees": {  # 坑位费（自建）
        "live_date": "str", "expert_name": "str", "goods_id": "str", "fee": "num",
    },
}
REQUIRED = {
    "gift_mapping": GIFT_FIELDS,
    "orders": ["oid", "pay_time", "platform_name", "total_amount", "share_amount", "refund_status", "product_codes"],
    "products": ["product_code", "product_cost", "retail_price", "product_type", "single_name_summary"],
    "promotions": ["开始日期", "结束日期"],
    "expense": ["date_time", "big_product_name", "spend"],
    "erp_detail": ["oid", "tid", "goods_id"],
    "erp_main": ["tid"],
    "self_live": ["sub_order"],
    "live": ["live_date", "goods_id", "expert_name"],
    "live_fees": ["live_date", "expert_name", "fee"],
}
OPTIONAL = ("erp_detail", "erp_main", "self_live", "live", "live_fees")
# 旧版 Advertisement 字段名 → expense 字段名
EXPENSE_ALIASES = {"日期": "date_time", "渠道": "channel1", "细分渠道": "point_map", "点位": "placement",
                   "大单品名称": "big_product_name", "推广花费": "spend"}
PROMO_SCOPE_COL = "适用范围(渠道：店铺/账号)"
_DIRTY = {"#N/A", "#DIV/0!", "#REF!", "/", "无", "", "nan", "None", "NULL", "null", "<NA>"}


def _to_num(s: pd.Series) -> pd.Series:
    """转数值；Excel 错误值、空串、“无”等脏值记为缺失。"""
    s = s.astype("string").str.strip()
    s = s.where(~s.isin(_DIRTY))
    return pd.to_numeric(s, errors="coerce")


ID_COLS = {"oid", "tid", "goods_id", "sub_order", "parent_order", "item_id", "live_id", "spec_id"}


def _to_str(s: pd.Series, is_id: bool = False) -> pd.Series:
    """去首尾空白，脏值记为缺失；is_id=True 时去掉数字 ID 被存成浮点后多出的 .0。"""
    s = s.astype("string").str.strip()
    if is_id:  # 数字 ID 被 Excel 存成浮点时去掉 .0（只对 ID 列做，单品名里的"3.0"不能动）
        s = s.str.replace(r"\.0$", "", regex=True)
    return s.where(~s.isin(_DIRTY))


def _read_file(path: Path, sheet: str | None = None) -> pd.DataFrame:
    """按扩展名读文件（csv / parquet / xlsx），全部按字符串读入，类型在 clean 里统一处理。"""
    suf = path.suffix.lower()
    if suf == ".csv":
        return pd.read_csv(path, dtype=str, keep_default_na=False)
    if suf == ".parquet":
        return pd.read_parquet(path).astype(str)
    if suf in (".xlsx", ".xls"):
        return pd.read_excel(path, sheet_name=sheet or 0, dtype=str, keep_default_na=False)
    raise ValueError(f"不支持的文件格式: {path}")


def clean(name: str, df: pd.DataFrame) -> pd.DataFrame:
    """统一一张表的字段名和类型：别名映射、必需字段检查、数值列和字符串列分别清洗。"""
    df = df.copy()
    df.columns = [str(c).strip() for c in df.columns]
    if name == "promotions":
        # MaxCompute 清洗表使用英文列名，明细文件也可以使用飞书原表头。
        aliases = {"seq_no": "序号", "year": "年份", "source_version": "版本(来源表)",
                   "activity_name": "活动名称", "discount_rule": "优惠规则", "price_tier": "价格档",
                   "gift_tier": "赠品档", "record_type": "记录类型", "scope": PROMO_SCOPE_COL,
                   "series_line": "系列线", "start_date": "开始日期", "end_date": "结束日期",
                   "status": "状态"}
        df = df.rename(columns={k: v for k, v in aliases.items() if v not in df.columns})
    if name == "expense":
        df = df.rename(columns={k: v for k, v in EXPENSE_ALIASES.items() if k in df.columns})
        if "channel2" not in df.columns:  # 旧表没有销售渠道，全部视为货架
            df["channel2"] = "货架"
    missing = [c for c in REQUIRED[name] if c not in df.columns]
    if missing:
        raise KeyError(f"表 {name} 缺少必需字段: {missing}")
    for col, typ in TABLES[name].items():
        if col not in df.columns:
            df[col] = pd.NA
            continue
        if typ == "num":
            df[col] = _to_num(df[col])
        elif typ == "int":
            df[col] = _to_num(df[col]).astype("Int64")
        else:
            df[col] = _to_str(df[col], col in ID_COLS)
    return df


def load_tables(cfg: Config) -> dict[str, pd.DataFrame | None]:
    """按 SourceConfig 读入全部明细表；可选表缺失时返回 None，由后续步骤跳过相应处理。"""
    src = cfg.source
    raw: dict[str, pd.DataFrame | None] = {}
    if src.kind == "synth":
        from promo.data.synth import generate
        raw = generate(cfg)["tables"]
    elif src.kind == "sql":
        import sqlalchemy
        eng = sqlalchemy.create_engine(src.sql_url)
        for name in TABLES:
            if name in src.sql:
                raw[name] = pd.read_sql(src.sql[name], eng).astype(str)
    else:
        d = Path(src.data_dir)
        for name, fn in src.files.items():
            if "::" in fn:  # 例如 "字段表.xlsx::Promotion "
                fn, sheet = fn.split("::", 1)
            else:
                sheet = None
            path = d / fn
            if not path.exists():
                # 兼容旧文件名
                if name == "expense" and (d / "ads.csv").exists():
                    path = d / "ads.csv"
                elif name == "gift_mapping" and not cfg.feature.use_gift:
                    continue
                elif name in OPTIONAL:
                    warnings.warn(f"可选表 {name} 不存在（{path}），跳过相关处理")
                    continue
            raw[name] = _read_file(path, sheet)
    if src.kind != "synth" and cfg.feature.use_gift and raw.get("gift_mapping") is None:
        raise ValueError("明细模式需要 gift_mapping，先从 MaxCompute 导出主赠映射表")
    out = {k: (clean(k, v) if v is not None else None) for k, v in raw.items()}
    for k in OPTIONAL:
        out.setdefault(k, None)
    return out
