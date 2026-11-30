"""独立取数配置。所有业务默认值集中在 config.toml。"""
from dataclasses import dataclass, replace
from datetime import date
from pathlib import Path
import re
import tomllib


@dataclass
class Rules:
    """影响 SQL 计算口径的规则：单品字段、主品和赠品的类型、默认佣金率、平台出资券关键词、峰值分位。"""
    sku_key: str
    main_types: list[str]
    gift_types: list[str]
    gift_code_prefixes: list[str]
    default_commission_rate: float
    platform_funded_keywords: list[str]
    use_erp_platform_cost: bool
    peak_quantile: float


@dataclass
class Config:
    """取数配置，对应同目录的 config.toml：日期、平台、渠道、源表、分区和筛选条件、口径规则。"""
    start: str
    end: str
    platforms: list[str]
    model_channels: list[str]
    brand: str
    ad_channel_keywords: list[str]
    out: str
    chunk: str
    max_rows: int
    tables: dict
    month_partitions: dict
    snapshot_filters: dict
    where: dict
    channel_cols: dict
    rules: Rules
    live_date_basis: str = "live_date"
    erp_scoped_snapshot: bool = False

    @property
    def live_source_key(self) -> str:
        """达播排期用哪张源表：按成交区间展开时用销售汇总表，否则用逐日排期表。"""
        return "live_sales" if self.live_date_basis == "transaction_dates" else "live"

    @classmethod
    def load(cls, path, overrides):
        """读 config.toml，命令行给出的日期和输出目录优先；日期统一成 YYYY-MM-DD 并校验先后。"""
        with Path(path).open("rb") as f:
            values = tomllib.load(f)
        values.update({k: v for k, v in overrides.items() if v is not None})
        values["rules"] = Rules(**values["rules"])
        cfg = cls(**values)
        cfg.start = date.fromisoformat(str(cfg.start)).isoformat()
        cfg.end = date.fromisoformat(str(cfg.end)).isoformat()
        if cfg.start > cfg.end:
            raise ValueError("开始日期必须早于或等于结束日期")
        if cfg.chunk not in ("month", "half", "week") or not 1 <= cfg.max_rows <= 10000:
            raise ValueError("chunk 或 max_rows 配置有误，max_rows 应在 1 到 10000 之间")
        if not cfg.platforms or not cfg.ad_channel_keywords:
            raise ValueError("platforms 和 ad_channel_keywords 不能为空")
        if cfg.live_date_basis not in ("live_date", "transaction_dates"):
            raise ValueError("live_date_basis 只支持 live_date 或 transaction_dates")
        if cfg.live_date_basis == "transaction_dates" and not cfg.tables.get("live_sales"):
            raise ValueError("成交区间匹配需要配置 live_sales")
        suffixes = list(cfg.channel_cols.values())
        if (len(set(suffixes)) != len(suffixes) or "other" in suffixes
                or not all(re.fullmatch("[a-z][a-z0-9_]*", s) for s in suffixes)):
            raise ValueError("渠道列后缀应为唯一的小写 SQL 标识符，other 为保留名称")
        for filters in (cfg.where, cfg.month_partitions, cfg.snapshot_filters):
            if filters.keys() - cfg.tables.keys():
                raise ValueError("筛选配置含未知源表")
        return cfg

    def for_dates(self, start, end):
        """返回一份带上“本日期块的分区条件 + 快照条件 + 额外筛选”的配置副本，供渲染 SQL 使用。"""
        where = {}
        for name in self.tables:
            conditions = [self.snapshot_filters.get(name), self.where.get(name)]
            if col := self.month_partitions.get(name):
                conditions.append(f"{col} BETWEEN '{start[:7]}' AND '{end[:7]}'")
            where[name] = " AND ".join(f"({c})" for c in conditions if c)
        return replace(self, where=where)
