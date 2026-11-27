"""设置：全部可调参数集中在这里。接入真实数据后，重点核对标 [核对] 的项。

结构：Config 由若干分组组成，每组一个 dataclass。
    SourceConfig   数据从哪里读
    ScopeConfig    时间、平台、渠道范围
    ProductConfig  单品口径和头部 / 长尾分层
    CostConfig     利润计算用到的成本参数
    BaselineConfig 常态日和常态价基准
    FeatureConfig  优惠力度、控制变量、广告的构造方式
    ModelConfig    Meridian 模型设定、先验、采样
    McConfig       MaxCompute 汇总数据的口径信息（由取数清单写入）

类的默认值就是当前推荐设定（v11）。旧设定通过 apply_spec(cfg, "v10") 等还原，用于复现历史结果。
旧结果目录里保存的 config.pkl 缺少 v11 新增的字段，读回时按 v10 的取值补齐（见 _LEGACY_*）。
"""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Literal

from promo.runtime import RuntimeConfig

AGG_DATA_DIR = "./input/data_agg_1126"
PREVIOUS_AGG_DATA_DIR = "./input/data_agg_v2"
LEGACY_AGG_DATA_DIR = "./input/data_agg"
RAW_DATA_DIR = "./input/data_raw"
INPUT_CHECKS_DIR = "./input/out_checks_1126"
MODEL_RESULT_DIR = "./result/model"
BACKTEST_RESULT_DIR = "./result/backtest"


@dataclass
class SourceConfig:
    """数据来源：明细文件（csv / excel / sql）或合成数据。用 MaxCompute 汇总结果时只用到 data_dir。"""
    kind: Literal["csv", "excel", "sql", "synth"] = "csv"
    data_dir: str = RAW_DATA_DIR
    # 文件名（csv/parquet/xlsx 均可，按扩展名读取）
    files: dict = field(default_factory=lambda: {
        "orders": "orders.csv",            # 订单表（order sheet）
        "gift_mapping": "gift_mapping.csv",
        "products": "products.csv",        # 产品主数据（main）
        "promotions": "promotions.csv",    # 活动排期（Promotion）
        "expense": "expense.csv",          # 投放花费（expense；旧版 Advertisement 字段名也能读）
        # 以下为可选表：文件不存在时跳过对应处理
        "erp_detail": "erp_detail.csv",    # ERP 明细（ERP）：goods_id、num、退款金额、trade_status
        "erp_main": "erp_main.csv",        # ERP 主表（ERP Main）：pay_status、platform_cost
        "self_live": "self_live.csv",      # 自播订单（self live）
        "live": "live.csv",                # 达播排期（live）
        "live_fees": "live_fees.csv",      # 达播坑位费（自建表：live_date, expert_name, goods_id 可空, fee）
    })
    # kind="sql" 时使用
    sql_url: str = ""
    sql: dict = field(default_factory=dict)  # {"orders": "select ...", ...}


@dataclass
class ScopeConfig:
    """分析范围：起止日期、平台、品牌、建模渠道。"""
    start: str = "2025-01-01"
    end: str = "2026-08-31"   # ERP 数据到 2026-09，可按需延长
    # 订单表 platform_name 中视为淘宝/天猫的取值 [核对]
    platforms: tuple = ("淘宝", "天猫")
    # 活动排期 适用范围 中识别淘宝/天猫的关键词 [核对]
    promo_channel_keywords: tuple = ("天猫", "淘宝")
    # expense 表 channel1 中识别淘宝/天猫的关键词 [核对]
    ad_channel_keywords: tuple = ("天猫", "淘宝")
    brand: str = "Proya"        # 产品主数据 brand
    erp_brand: str = "珀莱雅"   # ERP 表 brand
    erp_platforms: tuple = ("淘宝",)
    # 建模用的渠道（v9）：只保留这些渠道的销量；None = 全部渠道。
    # 默认去掉达播（李佳琦、二梯队等）：达播排期不是真实开播日，留在销量里会被算给广告和排期活动。
    # 去掉后不评估达播，达播对货架的带动也看不到。
    model_channels: tuple | None = ("货架", "自播")


@dataclass
class ProductConfig:
    """单品口径：分析单元用哪个字段、哪些类型算主品或赠品、头部与长尾怎么分。"""
    # 分析单元：大单品名（广告按它关联）。可改为 "product_code"
    sku_key: str = "single_name_summary"
    # product_type 中算作"售卖主品"的取值，其余算赠品/物料 [核对]
    main_types: tuple = ("正装", "自组套装", "套装")
    gift_types: tuple = ("赠品", "小样", "中样", "物料")
    gift_code_prefixes: tuple = ("70",)
    # 头部：按净成交额累计占比到此为止的单品各自建模；其余按 tail_group_by 合并
    head_cum_share: float = 0.80
    head_max: int = 40
    tail_group_by: str = "series"  # 或 "third_category"
    tail_min_units_per_day: float = 3.0  # 合并后仍过小的组并入"长尾-其他"


@dataclass
class CostConfig:
    """利润计算的成本参数。标 [核对] 的要与财务口径对齐。"""
    platform_fee_rate: float = 0.05        # 平台技术服务费，占实付 [核对]
    fulfillment_per_order: float = 6.0     # 物流+包装，元/单 [核对]
    default_commission_rate: float = 0.20  # 有达人但佣金为空时的默认佣金率 [核对]
    refund_handling_per_order: float = 8.0 # 退款处理成本，元/退款单 [核对]
    # tm_promotion_desc 中由平台出资的券名关键词；命中的"省X元"加回商家收入 [核对]
    # 默认留空：先看 checks 输出的券名汇总再决定
    platform_funded_keywords: tuple = ()
    # 每个排期活动的固定投入（报名费等），key=活动 id 或活动名称 [核对]
    # 达播坑位费不在这里填，放 live_fees 表
    activity_fixed_cost: dict = field(default_factory=dict)
    # 平台费：有 ERP Main 的 platform_cost 时按实际费率；没有时用上面的 platform_fee_rate
    use_erp_platform_cost: bool = True
    # expense 中李佳琦/二梯队达播的花费：True = 计入对应达播活动的成本（不作为媒体变量，
    # 因为它只在达播日发生，与达播变量完全共线）
    live_spend_as_cost: bool = True


@dataclass
class BaselineConfig:
    """常态日和常态价基准的定义。所有“超额力度”都是相对这个基准度量的。"""
    # 常态日基准：
    #   "code_price"（v9 默认）：按产品编码（10 码）定。每个编码的常态价 = 滚动窗口内的最高成交价（件均实付，
    #                只看件数 ≥ code_price_min_n 的日子）；编码当天件均成交价 ≥ 常态价 × (1 − code_price_tol) 为该编码的常态日；
    #                单元当天按常态价成交的件数占比 ≥ code_normal_share 即为单元常态日。需要 code_day 表（v9 SQL 已加）
    #   "top_price"：每个单元成交价最高的那部分日子为常态日（成交价 ≥ 该单元自身的 top_price_quantile 分位），
    #                基准 = 这些日子的滚动中位数。不依赖活动排期，排期几乎天天有活动时也有足够的常态日
    #   "calendar"：无排期活动、且不在活动前后窗口的日子；"mode"：滚动众数；"quantile"：滚动分位
    method: Literal["code_price", "top_price", "calendar", "mode", "quantile"] = "code_price"
    code_price_window: int = 91        # 常态价的滚动窗口（天，居中）；0 = 全期最高价。滚动是为了适应调价
    code_price_min_n: int = 3          # 算最高价时只看件数 ≥ 此值的日子（避免一两单的异常高价）
    code_price_tol: float = 0.03       # 成交价在最高价 3% 以内算按常态价成交
    code_normal_share: float = 0.5     # 单元当天按常态价成交的件数占比 ≥ 此值为常态日
    top_price_quantile: float = 0.90   # 0.90 = 每个单元成交价最高的 10% 的日子
    top_price_measure: str = "paid"    # 成交价口径：paid = 实付/零售价（含玩法券）；sales = 单品级优惠后价格/零售价
    top_price_window: int = 180        # top_price 时的滚动窗口（常态日较分散，窗口放宽）
    top_price_min_obs: int = 5
    window_days: int = 45      # 滚动窗口
    min_obs: int = 7           # 窗口内常态日少于此数则向前填充
    # 活动前后排除的天数。价格本身只在活动期变动时取 0–2 即可；
    # 若有预售定金、价保、提前领券等使价格在活动前后也偏离日常，则调大
    exclude_pre_days: int = 2
    exclude_post_days: int = 2
    quantile: float = 0.80     # method="quantile" 时，价格比的分位
    mode_round: float = 0.01   # method="mode" 时，价格比取整精度


@dataclass
class FeatureConfig:
    """特征构造：优惠力度口径、前后窗口、大促和季节控制变量、广告进模型的方式、达播、稀疏单元处理。"""
    # 折扣力度口径：
    #   "peak"（默认，业务口径）：两阶段峰值
    #       第一阶段 规范到手价/RSP = 单品级优惠后价格（订单表 total_amount）/ 零售价 的低分位
    #       第二阶段 极限到手价/RSP = 叠加玩法券、满减后价格（订单 share_amount）/ 零售价 的低分位
    #       x_price = 规范到手价的超额降幅；x_order = 玩法券叠加深度（规范 − 极限）的超额部分
    #   "mean"：当天平均成交价（买得多、没领券的人也算进去）
    # 利润始终按平均实收计算，与口径无关
    depth_measure: str = "peak"
    peak_quantile: float = 0.10   # "峰值"取当天单件到手价的这个分位（避免个别异常低价）
    peak_min_items: int = 10      # 当天件数少于此数时，峰值 = 平均值 − 该单元常见的（平均 − 峰值）差距
    pre_days: int = 7
    post_days: int = 7
    lag_decay: float = 0.7          # 前后窗口内距离越远权重越小
    # 力度的非线性（二选一）：
    #   saturate_price_depth：直降力度过一条饱和曲线 scale × tanh(x / scale)，scale = 该单元训练期正力度的 P90。
    #                         力度越深边际效应越小，外推时不会无限放大（v11 默认）
    #   use_squared_depth：加一个直降平方项（v10）。真实数据上平方项不显著，力度扫描找不到利润拐点
    saturate_price_depth: bool = True
    use_squared_depth: bool = False
    # 力度的度量口径（定义见 promo/model/depth.py）：
    #   "log_normal" = 相对常态成交价的对数降幅，系数即价格弹性，各单元可比（v11 默认）
    #   "rsp_points" = 以零售价为分母的点数差（v10）
    depth_scale: str = "log_normal"
    depth_ratio_floor: float = 0.05     # 价格比的下限；低于它视为数据近似造成的异常并截断
    # 传导系数（峰值力度 → 平均实收）按单元估计，样本少的单元向全店系数收缩；False = 全店一个系数（v10）
    pass_through_by_unit: bool = True
    pass_through_shrink: float = 30.0   # 收缩强度：单元有效天数 n 的权重 = n / (n + 该值)
    # v10.1 将超额赠品成本率作为活动力度，并计入利润。
    use_gift: bool = True
    # 同品类交叉（一个单品打折对同品类其他单品的影响）。合成数据验证：真实存在时关掉会高估排期增量约 50%，
    # 所以默认保留，但先验收窄（treatment_prior_sd_by_var["cross"]）；真实数据里方向不稳时用 --cross off 做对照
    use_cross: bool = True
    use_event_controls: bool = True # 大促节点虚拟变量
    # 大促虚拟变量的拆法（吸收平台流量，让"自家力度"只从同一天不同单品的差异里识别）：
    #   "single" = 所有大促共用一个变量（v8 默认）
    #   "type"   = 按 event_types 分类型，各一个变量（双11 / 618 / 38 / 其他）
    #   "node"   = 每个平台节点（起止日期相同的大促行合并）一个变量，可区分预售、正式、返场等阶段
    event_split: str = "type"
    event_types: dict = field(default_factory=lambda: {
        "ev_1111": ("双11", "双十一"), "ev_618": ("618",), "ev_38": ("38", "女王节")})  # 其余大促归 ev_other
    # 大促提前量（天）：排期里大促行的开始日晚于平台实际预热时，把虚拟变量往前延。
    # 例 {"ev_1111": 10}。键为 event_types 的键或 "ev_other"；event_split="single" 时用 "event"。node 模式不加提前量。
    # 当前真实排期的大促行已从预售开始（双11 10-08、618 05-06/05-13、38 02-15），默认不加
    event_lead_days: dict = field(default_factory=dict)
    # 平台节点行（排期表里 clean_action = "大促标记"）是否并入大促变量：
    #   "auto"（v11 默认）：只有当建模范围内每个自然年都有平台节点行时才并入。
    #        目前只有 2026 年整理了平台节点，并入后大促变量的覆盖天数从 2024 年的 12% 跳到 2026 年的 48%，
    #        同一个变量在训练期和测试期含义不同，会系统性高估 2026 年
    #   True = 总是并入（v10）；False = 从不并入
    platform_nodes_as_events: bool | str = "auto"
    # 排期“系列线”写法 → 主数据的系列或单品。匹配前先去掉这些后缀（“红宝石系列” → “红宝石”）
    series_suffixes: tuple = ("系列",)
    # 去后缀后仍对不上的写法在这里列出：{"CA": ["双抗精华", "红宝石精华"]} [核对]
    series_alias: dict = field(default_factory=dict)
    # 系列线写“其他”时：指同一档期里没有被其他行点名的单品
    series_other_tokens: tuple = ("其他",)
    # 平台爆发日（v9.1）：大促窗口内、全店件数 ≥ 前后 29 天中位数 × peak_ratio 的日子，每天一个虚拟变量
    # （11-11、尾款日、618 当天等）。只在平台大促窗口内找，避免吸走自家活动的效果。0 = 不加
    # 两种刻画“单日爆发”的办法：
    #   event_stage_controls：大促排期各阶段的首日和末日。日期事先已知，回测和预测期同样可用（v11 默认）
    #   peak_ratio：按销量本身挑爆发日（全店件数 ≥ 前后中位数 × 该值），每天一个变量（v10 为 2.5）。
    #               这是用结果挑变量，样本内拟合变好但带不到样本外；0 = 不加
    event_stage_controls: bool = True
    peak_ratio: float = 0.0
    peak_max_days: int = 40
    peak_days: tuple = ()           # 也可以直接指定日期，如 ("2025-11-11", "2025-10-24")；与自动识别的合并
    event_keywords: tuple = ("双11", "双十一", "618", "38", "女王节", "88", "99", "双12", "双十二", "年货")
    use_dow_controls: bool = True
    # 单元各自的年度季节项（正弦/余弦阶数）。Meridian 的时间趋势是所有单元共用的，
    # 季节性差异大的品类（如防晒）需要自己的季节项，否则季节高峰会和同季的大促混淆
    season_fourier_order: int = 1   # v8 起 2 → 1：两年数据只有两个季节循环，阶数高容易与大促混淆
    # 广告进模型的方式（简化 1）：
    #   "media"   = Meridian 媒体变量（带滞后和饱和曲线，先验见 ModelConfig 的 eta_m_sd / alpha_m_beta / ec_m_*）
    #   "control" = log(1+花费) 经简单滞后后作为控制变量，各单元共享系数；没有饱和、滞后参数，最容易收敛（退路）
    #   "none"    = 不放广告（只做对照）
    ad_mode: str = "media"
    ad_control_decay: float = 0.5   # ad_mode="control" 时花费的几何滞后衰减
    merge_ad_channels: bool = True  # 所有广告渠道合成一个 "ad"（v8 默认）；False 时按下面的归并方式分渠道
    # 投放表的大单品名对不上建模单元时的处理（真实数据里 41% 的花费挂在套装名下）：
    #   1. expense_name_map：名称 → 单品名列表，花费按这些单品的成交额占比分摊 [核对]
    #   2. 名称以 expense_bundle_suffixes 结尾（“红宝石套装”）：去掉后缀，分摊到名称对应系列的全部单品
    # 两步都对不上的花费不进模型，记入 expense_unmatched.csv
    expense_name_map: dict = field(default_factory=lambda: {
        "早C晚A": ["双抗精华", "红宝石精华"],
        "能量抗老面霜": ["能量面霜"], "能量抗老眼霜": ["能量眼霜"], "能量抗老精华": ["能量精华"],
        "能量抗老精华油": ["能量精华油"], "能量抗老面膜": ["能量面膜"], "光学瓶精华": ["光学瓶"],
    })
    expense_bundle_suffixes: tuple = ("套装",)
    expense_min_match_share: float = 0.90   # 花费匹配率低于此值时，数据检查标为“阻断”
    # 稀疏单元（简化 5）：零成交天数占比超过此值的单元
    #   "merge" = 长尾单元合并为"长尾-稀疏合并"，合并后仍稀疏则剔除；头部单元稀疏时剔除
    #   "drop"  = 直接剔除；"keep" = 不处理（v7 行为）
    sparse_zero_share: float = 0.5
    sparse_unit_action: str = "merge"
    # 广告媒体变量的归并方式："channel2"（按销售渠道：货架/自播，默认）或 "point_map"（按投放工具）
    media_group_by: str = "channel2"
    channel2_media: dict = field(default_factory=lambda: {"货架": "ad_shelf", "自播": "ad_selflive"})
    # media_group_by="point_map" 时：投放工具 → 建模渠道，未列出的归入 "ad_other" [核对]
    point_map_media: dict = field(default_factory=lambda: {
        "UDS": "ad_uds", "UD智汇投": "ad_uds", "全站推广": "ad_site", "全域通": "ad_site",
        "直通车": "ad_ztc", "引力魔方": "ad_display", "TopShow": "ad_display", "IP": "ad_display",
        "超级直播": "ad_live", "超级短视频": "ad_video", "短直联投": "ad_video",
    })
    # 达播：expert_name → 变量名；expense.channel2 中对应的取值 [核对]
    live_experts: dict = field(default_factory=lambda: {"李佳琦": "x_live_ljq", "二梯队达播": "x_live_t2"})
    live_other_var: str = "x_live_other"
    # 达播活动的评估粒度："day"（每个达播日一个活动）、"week"、"month"
    live_activity_grain: dict = field(default_factory=lambda: {"李佳琦": "day", "二梯队达播": "month"})
    # goods_id → 单品：链接内主品件数占比 ≥ 此值的单品算作该链接的单品
    live_goods_min_share: float = 0.2
    # 订单渠道标签优先级：自播（self live 匹配到 oid）> 达播（goods_id + 支付日匹配排期）> 货架
    channel_priority: tuple = ("自播", "达播", "货架")


@dataclass
class ModelConfig:
    """Meridian 模型设定：采样规模、KPI 形式、各类先验、样本外预测的校准。"""
    n_chains: int = 4
    n_adapt: int = 1000
    n_burnin: int = 1000
    n_keep: int = 1000
    seed: int = 7
    # KPI 形式："log" = 对 log(1+净件数) 建模（乘法需求：同样力度在大促日带来的件数更多），
    # 反事实时按 exp(差值) 换算回件数；"level" = Meridian 默认的加法模型
    kpi_transform: str = "log"
    # 样本外预测的两项校准（只影响 promo.simulate.forecasting，不影响增量归因）：
    forecast_reference_days: int = 14              # 相似日校准用的训练期参照日个数；0 = 不校准
    forecast_trend_half_life: float | None = 28.0  # 趋势外推的半衰期（天）；None = 线性外推不衰减
    # 预测分布里加入各单元共同的日度冲击（见 promo.model.posterior.day_shock）。
    # 模型的观测噪声在单元之间独立，加总到全店后相互抵消，全店日销量的 80% 区间实际只覆盖了约 36%。
    # 打开后把残差里“各单元同涨同跌”的部分单独估计出来，按日共用；False = v10 行为
    common_day_shock: bool = True
    knots_per_year: int = 2   # 时间趋势节点数（每年）；太密会把多周的大促期吸进趋势。v8 起 6 → 2
    # 广告（全部渠道合计）占净件数比例的先验 [核对]
    # 广告与活动常同步加码，不加约束时模型容易把促销效果算给广告。按业务经验设定，并做敏感性
    # 控制变量（大促、星期）系数在各单元之间的差异先验 sd。取很小值 = 各单元共享同一个系数（按单元规模等比例），
    # 这样大促日的平台流量抬升不会吸收掉"同一天不同单品力度不同"带来的促销效应
    control_geo_sd: float = 0.01
    media_share_prior_mean: float = 0.10
    media_share_prior_sd: float = 0.02
    # 优惠类变量系数先验（标准化尺度）
    treatment_prior_sd: float = 1.0
    # 个别变量单独设先验 sd（简化 6）：变化很小、数据几乎估不出来的变量收窄
    treatment_prior_sd_by_var: dict = field(default_factory=lambda: {"x_gift": 0.1, "cross": 0.3})
    # 标准化尺度；None 沿用 Meridian 默认。仅正式回测显式设置赠品的单元间差异。
    gift_geo_prior_sd: float | None = 0.05
    # 季节项系数在各单元之间的差异先验 sd（简化 4）。v7 为 5（几乎不约束），v8 为 0.5（各单元季节形状相近）
    season_geo_sd: float = 0.5
    # 大促、爆发日系数在各单元之间的差异先验 sd（v9.1）。0.01 = 各单元相同；
    # 放宽后头部单品可以比长尾涨得多（v9 时双11窗口少预测约一半，主要因为强制各单元相同）
    event_geo_sd: float = 0.5
    # 广告媒体变量的先验（简化 1，ad_mode="media" 时有效）。设为 None 用 Meridian 默认值
    eta_m_sd: float | None = 0.1                # 广告效果在单元之间的差异；小 = 各单元共享（按规模等比例）
    alpha_m_beta: tuple | None = (3.0, 7.0)     # 滞后衰减率 Beta(a,b)，均值 0.3：效果主要在当天和之后几天
    ec_m_loc: float | None = 0.8                # 半饱和点（花费 / 平均花费）
    ec_m_sd: float = 0.2                        # Meridian 默认 sd 0.8，收窄到 0.2
    # ---- v10：与 Meridian 框架对齐的设定 ----
    # 广告花费进模型前先除以单元规模。Meridian 的媒体变量按 population 换算成"人均"后再过 Hill 饱和曲线，
    # 各单元才可比；对数设定下 population 固定为 1，这一步缺失，头部单元会被当成远比长尾单元饱和。
    #   "units" = 除以单元日均净件数（相当于 Meridian 的 population）；"spend" = 除以单元自身日均花费；"none" = 不换算（v9）
    # 只影响媒体变量的尺度；花费金额（media_spend）仍是原值。kpi_transform="level" 时 Meridian 自己按 population 换算，此项不起作用
    media_unit_scale: str = "units"
    # 残差标准差：False = 所有单元共用一个（默认）；True = 每个单元一个（Meridian 的 unique_sigma_for_each_geo）。
    # 合成数据（快速检查）：打开后各单元的 80% 预测区间覆盖率更均匀（56%–99% → 79%–83%），
    # 但排期增量 / 真值从 0.51 降到 0.38（与逐活动真值的相关 0.79 → 0.70），所以默认关闭，只作为对照（--sigma geo）
    unique_sigma: bool = False
    # 基准单元（Meridian 的 baseline_geo：时间趋势 mu_t 以它为参照，其余单元估截距差）。
    # "largest" = 净件数最多的单元；None = Meridian 默认（population 最大者；对数设定下 population 全为 1，实际取第一个单元）
    baseline_geo: str | None = "largest"
    quick: dict = field(default_factory=lambda: dict(n_chains=2, n_adapt=150, n_burnin=150, n_keep=150))


# 旧结果目录的 config.pkl 没有 v11 新增的字段。读回时按 v10 的取值补齐，保证旧模型仍按当时的口径解读。
_LEGACY_FEATURE = dict(depth_scale="rsp_points", depth_ratio_floor=0.0, pass_through_by_unit=False,
                       pass_through_shrink=30.0, platform_nodes_as_events=True, series_suffixes=(),
                       series_alias={}, series_other_tokens=(), expense_name_map={},
                       expense_bundle_suffixes=(), expense_min_match_share=0.0,
                       saturate_price_depth=False, event_stage_controls=False)
_LEGACY_MODEL = dict(common_day_shock=False, forecast_reference_days=0, forecast_trend_half_life=None,
                     gift_geo_prior_sd=None)


def _legacy_setstate(defaults):
    """生成 __setstate__：反序列化旧存档时，缺少的字段用 defaults（v10 的取值）补齐。"""
    def __setstate__(self, state):
        self.__dict__.update({**defaults, **state})
    return __setstate__


FeatureConfig.__setstate__ = _legacy_setstate(_LEGACY_FEATURE)
ModelConfig.__setstate__ = _legacy_setstate(_LEGACY_MODEL)


@dataclass
class McConfig:
    """汇总 CSV 的来源信息；无清单的旧数据沿用历史默认值。"""
    tables: dict = field(default_factory=lambda: dict(erp_detail=True, erp_main=True, self_live=True))
    channel_cols: dict = field(default_factory=lambda: {"货架": "shelf", "自播": "self", "李佳琦": "ljq", "二梯队达播": "t2"})
    order_quantity_version: int | None = None


@dataclass
class Config:
    """全部设定的集合。Config() 即当前推荐设定（v11）。"""
    runtime: RuntimeConfig = field(default_factory=RuntimeConfig)
    source: SourceConfig = field(default_factory=SourceConfig)
    scope: ScopeConfig = field(default_factory=ScopeConfig)
    product: ProductConfig = field(default_factory=ProductConfig)
    cost: CostConfig = field(default_factory=CostConfig)
    baseline: BaselineConfig = field(default_factory=BaselineConfig)
    feature: FeatureConfig = field(default_factory=FeatureConfig)
    model: ModelConfig = field(default_factory=ModelConfig)
    mc: McConfig = field(default_factory=McConfig)


VARIANTS = ("combined", "calibration", "response")


def apply_variant(cfg: "Config", variant: str = "combined") -> "Config":
    """正式回测对比用的三个方案。combined 就是 v11 默认设定，另外两个各关掉一半，用来看每一半的贡献。

    - response   只改需求响应：力度饱和曲线、阶段首末日变量、不按销量挑爆发日
    - calibration 只改预测校准：相似日校准、趋势衰减
    - combined   两者都开
    """
    if variant not in VARIANTS:
        raise ValueError(f"未知优化方案 {variant}")
    f, m = cfg.feature, cfg.model
    m.gift_geo_prior_sd = 0.05
    response = variant in ("combined", "response")
    f.use_squared_depth, f.saturate_price_depth = not response, response
    f.event_stage_controls, f.peak_ratio = response, 0.0 if response else 2.5
    calibration = variant in ("combined", "calibration")
    m.forecast_reference_days = 14 if calibration else 0
    m.forecast_trend_half_life = 28.0 if calibration else None
    return cfg


def apply_spec(cfg: "Config", spec: str = "v11", ad_mode: str | None = None) -> "Config":
    """模型设定预设。

    v11 = 当前默认（Config 的默认值本身）；
    v10 = 2026-11 之前的设定，用于复现历史结果；
    v9 = v10 之前的 Meridian 设定（广告不按单元规模换算、基准单元取第一个）；
    v8 = 模型简化但口径同 v8（含达播、按排期定常态日、单个大促变量、含赠品）；v7 = 简化前。
    """
    f, m = cfg.feature, cfg.model
    if spec != "v11":  # v11 的改动全部还原
        for k, v in _LEGACY_FEATURE.items():
            setattr(f, k, v)
        for k, v in _LEGACY_MODEL.items():
            setattr(m, k, v)
        f.use_squared_depth, f.peak_ratio = True, 2.5
    if spec in ("v7", "v8", "v9"):  # v10 的 Meridian 设定还原
        m.media_unit_scale, m.unique_sigma, m.baseline_geo = "none", False, None
    if spec == "v9":
        f.use_gift = False
    if spec == "v7":
        f.use_cross, f.season_fourier_order, f.merge_ad_channels = True, 2, False
        f.sparse_unit_action, f.ad_mode = "keep", "media"
        m.knots_per_year, m.season_geo_sd = 6, 5.0
        m.treatment_prior_sd_by_var = {}
        m.eta_m_sd = m.alpha_m_beta = m.ec_m_loc = None
    if spec in ("v7", "v8"):  # v9 的口径改动（渠道、常态日、大促拆分、赠品）还原
        cfg.scope.model_channels = None
        cfg.baseline.method = "calendar"
        f.event_split, f.use_gift, f.peak_ratio = "single", True, 0.0
        m.event_geo_sd = m.control_geo_sd
    if ad_mode:
        f.ad_mode = ad_mode
    return cfg


def spec_summary(cfg: "Config") -> dict:
    """把影响结果的关键设定摘成一个字典，写进 run_info.json 并显示在报告顶部，便于事后核对用的是哪套设定。"""
    f, m = cfg.feature, cfg.model
    return dict(ad_mode=f.ad_mode, merge_ad_channels=f.merge_ad_channels, use_cross=f.use_cross,
                season_fourier_order=f.season_fourier_order, season_geo_sd=m.season_geo_sd,
                knots_per_year=m.knots_per_year, sparse_unit_action=f.sparse_unit_action,
                sparse_zero_share=f.sparse_zero_share, event_split=f.event_split, peak_ratio=f.peak_ratio,
                event_geo_sd=m.event_geo_sd,
                model_channels=cfg.scope.model_channels, baseline=cfg.baseline.method,
                top_price_quantile=cfg.baseline.top_price_quantile, use_gift=f.use_gift, treatment_prior_sd_by_var=m.treatment_prior_sd_by_var,
                gift_geo_prior_sd=m.gift_geo_prior_sd, use_squared_depth=f.use_squared_depth,
                saturate_price_depth=f.saturate_price_depth, depth_scale=f.depth_scale,
                pass_through_by_unit=f.pass_through_by_unit,
                platform_nodes_as_events=f.platform_nodes_as_events, common_day_shock=m.common_day_shock,
                event_stage_controls=f.event_stage_controls, forecast_reference_days=m.forecast_reference_days,
                forecast_trend_half_life=m.forecast_trend_half_life,
                media_unit_scale=m.media_unit_scale, unique_sigma=m.unique_sigma, baseline_geo=m.baseline_geo,
                eta_m_sd=m.eta_m_sd, alpha_m_beta=m.alpha_m_beta, ec_m_loc=m.ec_m_loc, ec_m_sd=m.ec_m_sd,
                mcmc=[m.n_chains, m.n_adapt, m.n_burnin, m.n_keep], seed=m.seed)
