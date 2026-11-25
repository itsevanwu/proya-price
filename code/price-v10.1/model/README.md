# 淘宝促销活动增量利润测算（Google Meridian 2.2）

按《字段表》（v2，十张表）搭建。单平台（淘宝/天猫）、日粒度、按大单品输出。必需四张：订单表、产品主数据、活动排期、投放花费（expense）；可选五张：ERP 明细、ERP Main、自播订单（self live）、达播排期（live）、坑位费（自建）。购物金（gold）和 `customer_id` 暂不使用。

回答的问题：每个活动相对"**保留常态日优惠、不做这个活动**"，带来多少净增量件数和增量利润；待审批方案在某个力度下是否值得做。

## 安装与运行

### 2024–2025 正式训练与 2026 固定 / 双月滚动回测

本分支先用 `bash run_formal.sh check` 检查四折输入与 A10。优化队列使用 `bash run_formal.sh start`，用 `status` 查看当前进度、`watch` 持续刷新。
T4 用 `bash run_formal.sh check-sampling --chain-batch 2` 验证两批真实采样进度，正式启动也传入 `--chain-batch 2`。完整命令、口径、恢复方式及产物说明见 [运行记录](../../../runs/README.md)。
优化队列按训练截止日拟合映射、折扣响应及校准参照，默认使用衰减趋势和训练期相似日。固定回测为 2026 年 1–9 月，滚动回测为 1–2、3–4、5–6、7–8 月。

### A10 服务器（8 vCPU / 30 GiB RAM / 22.5 GiB VRAM）

已提供专用入口 [run_a10.sh](../run_a10.sh) 和 [requirements-cuda.txt](../requirements-cuda.txt)。依赖由你在服务器安装；脚本本身不安装、不下载。建议把仓库和虚拟环境都放在 `/mnt/workspace`。

```bash
cd /mnt/workspace/price/code/price-v10.1   # 按实际仓库位置调整
/usr/local/bin/python -m venv /mnt/workspace/price-venv
source /mnt/workspace/price-venv/bin/activate
python -m pip install --upgrade pip
python -m pip install -r requirements-cuda.txt
python -m pip check

# 先验证 CUDA、float32、反事实利润与官方 Analyzer 的一致性。
# 自检使用合成输入和先验样本，输出的 speedup 只代表这个微基准。
bash run_a10.sh check

# 实际汇总数据先跑检查，再试跑，最后正式训练。
bash run_a10.sh train --source agg --checks-only
bash run_a10.sh train --source agg --quick --out ./result/a10_quick
bash run_a10.sh train --source agg --out ./result/a10_model

# 滚动回测，以及使用已训练模型模拟方案。
bash run_a10.sh backtest --source agg --out ./result/a10_backtest
bash run_a10.sh scenario --out ./result/a10_model --plans ./pending_plans.csv
bash run_a10.sh report --out ./result/a10_model --backtest ./result/a10_backtest
```

`run_a10.sh` 默认使用当前环境中的 `python3`，也可用 `PYTHON_BIN=/mnt/workspace/price-venv/bin/python bash run_a10.sh ...` 指定解释器。入口强制要求 JAX 检测到 CUDA 设备，缺少 GPU 支持时会退出，避免无意中在 CPU 上跑完整训练。纯 CPU 或保持双精度时，可直接运行原来的 Python 入口，并加 `--device cpu --precision float64`。

选用 CUDA 12 的 JAX wheel，适配 570 系列驱动。`nvidia-smi` 的 CUDA 12.8 表示驱动支持能力，不能据此认定实例已经安装了开发工具包；所需 CUDA 用户态库由服务器上的 pip 依赖提供。使用 CUDA 13 需要更高版本驱动。本配置依据 [JAX 安装文档](https://docs.jax.dev/en/latest/installation.html) 与 [Meridian 2.2.0 依赖声明](https://github.com/google/meridian/blob/v2.2.0/pyproject.toml)。如果服务器原先设置了指向另一套 CUDA 的 `LD_LIBRARY_PATH`，需检查它是否遮蔽 pip 提供的库。

加速覆盖以下部分：

| 环节 | 实现 |
|---|---|
| Meridian MCMC | JAX/XLA 在 A10 上采样；链可并行或分批，后验重建单独分批。默认正式采样为 4 链、1000 adapt、1000 burnin、1000 keep |
| 活动、方案、力度响应曲线 | 使用 Meridian 的 treatment 线性增量公式，省去重复的广告 Adstock/Hill、控制项和趋势计算；指数、利润分项和时间求和由 JIT CUDA 核融合执行 |
| 局部活动 | 只计算受影响的日期，同时保留前置、后置和同品类溢出；日期长度分桶，减少重新编译 |
| 报告分解 | 分批计算 Shapley 与基础销量、广告曲线；相同的广告路径复用计算，只保留均值或样本×单元汇总 |
| 后验预测和回测 | 分批生成期望及观测噪声；大矩阵使用匿名临时 mmap，减少 RAM 峰值；逐折训练并在折间释放旧图 |
| 预处理和读入 | 滚动基准和品类交叉项向量化；汇总 CSV 读取后建立 Parquet 缓存，源文件路径、大小或修改时间变化时自动失效 |
| CPU 与内存 | CPU 数值库配置 8 线程；TensorFlow 不占 GPU；JAX 默认预分配 80% 显存；编译缓存设 2 GiB 上限 |

字符串清洗、表关联、滚动分位、统计检查与 HTML 生成继续使用 CPU。MaxCompute 上的明细汇总仍由原有 SQL 完成。当前快速反事实适用于默认 `log` KPI；`level` KPI 自动保留原版 Analyzer 路径。

常用资源参数如下，放在 `run_a10.sh` 后面即可覆盖默认值：

| 参数 | A10 默认 | 用途 |
|---|---:|---|
| `--precision` | `float32` | A10 速度配置；`float64` 用于精度复核。原 Python 入口默认仍为 `float64` |
| `--chain-batch` | `4` | 同时采样的链数上限；设为 2 时，4 条链分两批，总样本量保持不变 |
| `--draw-batch` | `128` | 反事实、预测和报告一次处理的后验样本数 |
| `--analysis-batch` | `128` | 官方 Analyzer 每链一次处理的 draw 数上限 |
| `--reconstruction-batch` | `64` | 采样后重建确定性参数的批量 |
| `--gpu-memory-fraction` | `0.80` | JAX 显存预分配比例；并非整个进程的硬内存限制 |
| `--host-array-mib` | `256` | 单个预测矩阵超过该 MiB 阈值时改用临时 mmap |
| `--work-dir` | `/mnt/workspace/price-runtime` | Parquet、JAX 编译缓存及匿名临时预测文件位置 |
| `--no-fast-cf` | 关闭 | 用原版 Analyzer 反事实和报告分解公式做对照 |

每次初始化快速反事实时，程序都会用少量真实后验样本与官方 Analyzer 对账，失败即停止。float32 与 float64 的 MCMC 轨迹和结果可能不同；没有减少采样数来换速度。可用下面的双精度命令另存一份结果，比较 R-hat、预测误差及增量利润：

```bash
bash run_a10.sh train --source agg --precision float64 --out ./result/a10_float64

# 如果采样阶段显存不足，降低每批链数与重建批量；如果分析阶段不足，降低 draw/analysis 批量。
bash run_a10.sh train --source agg --chain-batch 2 --reconstruction-batch 32 \
  --draw-batch 64 --analysis-batch 64 --out ./result/a10_small_batch
```

`performance.json` 记录运行设备、精度、批量、各阶段耗时和主机内存 RSS 峰值。首次运行包含 JAX 编译；后续运行可复用缓存，但更换数据形状或精度可能触发重编译。可删除 `work-dir` 中的缓存重建，或用 `PRICE_DISABLE_TABLE_CACHE=1` 禁用表缓存。

本地验证复用了已有环境，没有下载依赖。覆盖 CPU 上的 Meridian 真实 API 对账、JIT 数学核、分批样本顺序、利润分项、报表分解、缓存失效与原有业务测试。A10 的端到端耗时、显存峰值和服务器锁定的 JAX 0.7.2 环境需要在目标服务器运行 `check` 和实际训练后确认；这里不承诺尚未实测的 GPU 倍数。

### 通用运行方式

从 `code/price-v10.1` 运行。汇总数据和数据检查分别在 `input/data_agg/`、`input/out_checks/`。建模结果、方案模拟和报告默认写到 `result/model/`，滚动回测写到 `result/backtest/`。

```bash
pip install "google-meridian==2.2.0" pandas numpy statsmodels pyarrow openpyxl sqlalchemy "plotly>=5"
# Python 3.11+；CPU 可跑，GPU 更快

# 1. 合成数据跑通（含真值对照；--quick 约 5 分钟，正式采样在 2 核 CPU 上约 10 分钟）
python -m model.run_pipeline --source synth --out ./result/synth --quick

# 2. 真实数据：先只做数据检查
python -m model.run_pipeline --source csv --data-dir ./input/data_raw --checks-only

# 3. 快速建模跑通，再正式建模
python -m model.run_pipeline --source csv --data-dir ./input/data_raw --quick --out ./result/quick
python -m model.run_pipeline --source csv --data-dir ./input/data_raw --out ./result/model

# 4. 敏感性
python -m model.run_pipeline ... --no-event-controls      # 不放大促虚拟变量
python -m model.run_pipeline ... --baseline mode          # 基准价改用众数口径
python -m model.run_pipeline ... --baseline quantile      # 基准价改用分位口径
python -m model.run_pipeline ... --media-share 0.05 --media-share-sd 0.02   # 广告贡献先验

# 5. 滚动回测（检验模型的预测能力；每个切点训练一次，耗时 = 折数 × 一次建模）
python -m model.backtest --source csv --data-dir ./input/data_raw --out ./result/backtest \
    --cutoffs 2025-12-31,2026-03-31,2026-06-30 --horizon-days 61 --quick

# 6. 待审批方案
python -m model.run_pipeline ... --plans pending_plans.csv
```

`input/data_raw/` 下放：

| 文件 | 来源 | 必需 |
|---|---|---|
| `orders.csv` | 订单表 | 是 |
| `products.csv` | 产品主数据 | 是 |
| `promotions.csv` | 活动排期 | 是 |
| `expense.csv` | 投放花费（旧版 `ads.csv` 的中文字段名也能读） | 是 |
| `erp_detail.csv` | ERP 明细 | 否，但强烈建议：没有它就无法剔除预售、无法处理部分退款、无法匹配达播 |
| `erp_main.csv` | ERP Main | 否：没有时不判断 pay_status，平台费用配置值 |
| `self_live.csv` | 自播订单 | 否 |
| `live.csv` | 达播排期 | 否 |
| `live_fees.csv` | **坑位费（需自建）**：`live_date, expert_name, goods_id（可空）, fee` | 否：没有时达播固定投入只含 expense 里的达播花费 |

文件名在 `config.py` 的 `SourceConfig.files` 里改；Excel 可写成 `"文件.xlsx::工作表名"`。用 SQL 时填 `kind="sql"`、连接串和每张表一条 SQL。

## 数据在 MaxCompute 上：SQL 预处理 + 本地建模

订单、ERP 明细是几千万行，本地装不下，也不能整表下载。这时订单级的预处理全部放到 MaxCompute 上用 SQL 做，只把汇总结果拉到本地：

| 在哪做 | 做什么 | 数据量 |
|---|---|---|
| MaxCompute（`data_fetch/mc_sql.py`） | 去重、合并 ERP、剔除预售未付尾款、退款、渠道标签、拆件、金额分摊、单品×日汇总、两阶段峰值、数据检查计数 | 扫全量明细 |
| 拉回本地（`data_fetch`） | 按月切块执行，每块几百到几千行；达到 1 万行上限时自动对半再切 | 单品×日约几十万行 |
| 本地（`agg.py` + 原有代码） | 特征、建模、反事实、方案模拟、回测 | 与明细模式完全相同 |

```bash
# 1. 在 data_fetch/config.toml 中配置表名和分区条件（MaxCompute 分区表必须写分区条件）
# 2a. 能用 pyodps 连 MaxCompute：自动执行并拉取
pip install pyodps
export ODPS_ACCESS_ID=... ODPS_ACCESS_KEY=... ODPS_PROJECT=... ODPS_ENDPOINT=...
python -m data_fetch --start 2025-01-01 --end 2025-01-31 --out ./input/data_agg_test   # 先拉一个月试
python -m data_fetch
# 2b. 生成 SQL 后在 DataWorks 执行，结果存成 input/data_agg/<名称>/<起始日>_<结束日>.csv
python -m data_fetch --render-only --out ./input/sql_rendered
# 3. 本地从汇总结果开始（坑位费表 live_fees.csv 放在 input/data_agg/ 下）
python -m model.run_pipeline --source agg --checks-only
python -m model.run_pipeline --source agg
python -m model.backtest --source agg
```

拉回本地的结果：`sku_day`（单品×日的件数、金额、成本、平台费、峰值分位数、分渠道件数）、`sku_attr`、`goods_map`、`expense_day`、`checks` 等计数表，以及产品主数据、活动排期、达播排期三张小表。没有订单级明细离开 MaxCompute。

默认汇总覆盖 2024-01-01 至 2026-09-30。直接使用项目默认汇总训练时，训练截止于 2025-12-31。数据检查验证完整汇总，滚动回测按每一折的切点留出测试期销量。

**验证**：同一套 SQL 在 DuckDB 上（经 sqlglot 从 Hive 语法转写）对合成数据执行，与明细模式比对：件数、金额、成本、佣金、广告、达播变量、活动和固定投入完全一致；平台费差 0.008%（跨月主订单）；折扣力度相关 0.997–0.999（SQL 用近似分位数，长尾单元的峰值按单品件数加权）。独立取数程序已用 2026-06-01 的真实数据完成新旧 SQL 对账，并通过模型读入检查。

与明细模式的差别：广告只能按 `channel2` 归并（汇总表不含 `point_map`）。

## 字段表 → 代码

| 表 | 用到的字段 | 用途 |
|---|---|---|
| 订单表 | `oid` | 去重（淘宝重复 oid 只算一次，优惠描述合并） |
| | `pay_time` | 取支付日；退款按支付日扣回 |
| | `platform_name` | 只保留淘宝/天猫（取值在 `ScopeConfig.platforms` 核对） |
| | `product_codes` | 按 `\|` 拆件，同码写两遍 = 2 件；关联主数据的唯一字段 |
| | `total_amount` | 单品级优惠后金额 → **第一阶段：规范到手价** |
| | `share_amount` | 无 ERP 时作为收入；有 ERP 时只用于核对 |
| | `refund_status` | 无 ERP 时：=5 视为整单退款；有 ERP 时只用于核对 |
| | `talent_id` / `talent_nm` / `tot_comsn_amt` | 佣金；有达人但佣金为空时按默认佣金率补 |
| | `tm_promotion_desc` | 券名汇总（`coupon_names.csv`）；可按关键词识别平台出资部分 |
| 产品主数据 | `product_code` | 关联订单 |
| | `product_type` | 完整组合未命中主赠映射时沿用商品类型、70 前缀及零售价规则 |
| | `single_name_summary` | 分析单元（大单品）；广告也按它关联 |
| | `retail_price` | 订单金额分摊权重；力度的分母 |
| | `product_cost` | 主品成本；赠品成本 → **赠品力度** 和利润扣项 |
| | `series` / `third_category` | 长尾合并、活动系列线匹配、同品类交叉 |
| 活动排期 | `适用范围`、`系列线`、`开始日期`、`结束日期`、`活动名称`/`优惠规则`、`状态` | 活动 × 单品 × 日；常态日识别；大促标记 |
| 投放花费（expense） | `date_time`、`channel1`、`big_product_name`、`spend` | 广告花费；只取淘宝 |
| | `channel2` | 货架、自播 → 媒体变量 `ad_shelf`、`ad_selflive`；李佳琦、二梯队达播 → **计入对应达播活动的成本**（只在达播日发生，与达播变量共线） |
| | `point_map` | `media_group_by="point_map"` 时按投放工具归并媒体变量 |
| ERP 明细 | `oid` | 关联订单表 |
| | `tid` | 关联 ERP Main |
| | `goods_id` | 天猫链接 ID：匹配达播排期；链接 → 单品 |
| | `trade_status` | =20 或（=80 且 pay_status=1）→ **预售未付尾款，剔除** |
| | `share_amount`（分摊后应收） | **收入**；也是**第二阶段：极限到手价**（叠加玩法券后） |
| | `refund_amount`、`refund_num`、`num` | **净销售额 = share_amount − refund_amount**；件数按同一比例扣；`num` 用来核对拆件 |
| ERP Main | `pay_status` | 按 tid 取 max，判断尾款是否付清 |
| | `platform_cost` | 按 tid 内子单应收占比分摊 → **实际平台费率** |
| 自播订单 | `sub_order` | = 订单表 oid，标记自播订单 |
| 达播排期 | `live_date`、`goods_id`、`expert_name` | 默认用专场成交区间展开 `live_date`。订单 oid 关联 ERP 明细取 goods_id，再用商品链接和支付日匹配。同一商品日仅保留一条记录，生成达播变量和活动。 |
| 坑位费（自建） | `live_date`、`expert_name`、`fee` | 汇总到达播活动的固定投入 |

**没用到的**：`goods_name`（随活动改）、`spec_id`（链接规格不等于单品）、`sku_name`/`spu_name`（填充率低）、`daily_selling_price`（珀莱雅基本没值）、价格档/赠品档字母（实际力度从订单算，更准）。

## 方法

### 1. 订单 → 单品 × 日（`preprocess.py`）
- 合并 ERP 后剔除预售未付尾款订单。
- 退款比例 = `refund_amount` ÷ 分摊后应收（应收为 0 时按 `refund_num ÷ num`）；净件数、净金额 = 原值 ×（1 − 退款比例）。
- 订单渠道标签：自播 > 达播（李佳琦 / 二梯队达播）> 货架，与 expense 的 `channel2` 一一对应。
- v10.1 先用完整订单编码组合匹配主赠映射表，按两栏的实际件数分别计入主品销量和赠品成本。见《使用说明》的“v10.1 赠品口径”。
- 订单金额、实付、佣金、平台费按**零售价权重**分摊到订单内各主品；订单内赠品的成本也按同样权重分摊到主品。

### 2. 建模单元（`preprocess.tiering`）
- 头部大单品（按净成交额累计到 80%）各自一个单元；长尾按 `series` 合并。
- 单元 = Meridian 的 geo；population = 单元日均净件数。

### 3. 折扣力度：两阶段峰值口径（`features.py`）
按业务口径定义折扣深度（`depth_measure="peak"`，默认）：

| 阶段 | 业务含义 | 数据 |
|---|---|---|
| 第一阶段：**规范到手价 / RSP** | 活动级别对应的 DBAS 最低到手价 | 单元×日内，单件 `total_amount`（单品级优惠后）/ 零售价 的 10% 分位 |
| 第二阶段：**极限到手价 / RSP** | 规范到手价叠加玩法券之后 | 单元×日内，单件 ERP `share_amount` / 零售价 的 10% 分位 |

- 取低分位而不是最小值，避免个别异常低价；当天件数少于 10 件时，用"平均值 − 该单元常见差距"近似。
- **常态日**：该单元没有排期活动、没有达播、且不在活动前后 2 天内。基准 = 常态日的 45 天滚动中位数。
- **超额力度**（模型变量）：
  - `x_price` = 常态日规范到手价比 − 当天规范到手价比（第一阶段多降了多少）
  - `x_order` = 当天叠券深度（规范 − 极限）− 常态日叠券深度（第二阶段多叠了多少）
  - `x_gift` = 当天赠品成本率 − 常态日赠品成本率
- **利润始终按平均实收计算**：不是每个人都能拿到极限到手价，所以收入用实际的 `share_amount − refund_amount`。
- **传导系数**：峰值总降幅每 1 个点，平均实收降多少个点（过原点回归）；方案模拟时用它把方案的峰值力度换算成平均实收。
- 改回平均成交价口径：`depth_measure="mean"`。备选基准口径 `--baseline mode / quantile` 用于敏感性检验。

### 4. 优惠类变量（`promo_math.py`）
在三项超额力度之外派生：
- `x_price_sq`：直降平方项，捕捉力度效应的非线性（深度活动边际效应更大）
- `pre` / `post`：未来 / 过去 7 天总力度的加权平均，捕捉**活动前观望**和**活动后回落**
- `cross`：同品类其他单元的力度，捕捉**蚕食**
- `x_live_ljq`、`x_live_t2`：李佳琦、二梯队达播。单品有达播的那天为 1（长尾单元按单品成交占比加权）。达播专属低价已经在 `x_price` 里，所以这两个变量反映的是**价格以外**的达播效应（达人流量、直播间转化）

反事实中去掉活动后，这些派生变量全部按同一函数重算。

**两类活动**：
- 排期活动（活动排期表）：反事实把覆盖单元×日的 `x_price/x_order/x_gift` 置 0。
- 达播活动（达播排期表）：另外把该达人的 `x_live_*` 置 0。按 `live_activity_grain` 分组：默认李佳琦每个达播日一个活动，二梯队按月合并。

### 5. Meridian 模型（`model.py`）
以下设定都是在合成数据上逐项验证后定下的，每一项都对结果有实质影响：

| 设定 | 默认 | 为什么 |
|---|---|---|
| KPI | `log(1+净件数)`（`kpi_transform="log"`） | 需求是乘法的：同样力度在大促日（流量高）带来的件数更多。Meridian 默认的加法模型会把这部分算给大促变量，合成数据里合计增量被估成负数 |
| 大促、星期系数 | 各单元共享（`control_geo_sd=0.01`） | 平台流量对各单品按比例抬升；共享后可以利用"同一天不同单品力度深浅不同"来识别促销效应 |
| 季节项 | 各单元自己的年度正弦/余弦（2 阶） | Meridian 的时间趋势是所有单元共用的；防晒这类季节性强的品类，夏季高峰会和 618、88 混淆 |
| 广告 | 花费（v10 起先除以单元日均净件数）作为 media，几何衰减 + Hill；**贡献占比先验** 均值 10%、sd 2% | 广告常在活动期同步加码，不加约束时模型会把促销效果算给广告（合成数据中广告贡献被高估到真值的 2–3.5 倍） |
| 优惠类变量 | non-media treatments，系数先验 Normal(0,1)，基准值 0 | 正负皆可；0 = 常态日水平 |
| 趋势节点 | 每年 6 个 | 太密会把多周的大促期吸进趋势 |

对数设定下，反事实件数 = 观测净件数 × exp(反事实与实际的 log 期望之差)。

### 6. 反事实与利润（`counterfactual.py`）
对同一批后验样本：

```
Δ件数 = E[件数 | 实际] − E[件数 | 该活动覆盖的单元×日 超额力度置 0]
Δ利润 = 量的贡献 − 价格让利漏损 − 赠品漏损 − 额外佣金 − 固定投入
```

- 每件利润 = 实收 − 平台费 − 佣金 − 商品成本 − 赠品成本 − 履约/退款处理；平台费用 ERP Main 的实际费率
- **额外佣金**：本来就会买的人，这次走了达人渠道而多付的佣金（达播活动的主要成本之一）
- **固定投入**：排期活动的报名费（`activity_fixed_cost`）；达播活动 = 坑位费（`live_fees`）+ expense 中该达人渠道在这些天的花费
- **价格让利漏损**：本来就会按常态价买的人，这次也拿到了更低价
- **赠品漏损**：同上，赠品部分
- 单元增量按活动窗口内各单品件数占比分摊到单品（长尾单元为近似）

### 7. 面板回归对照（`panel_check.py`）
`log(件数+1)` 对同一组优惠变量回归，两种时间设定：A 单元×季度 + 大促 + 星期；B 日期固定效应。B 只靠单元之间的力度差异识别，不受大促共线影响，是 Meridian 结果最重要的交叉检验。

### 8. 待审批方案（`scenario.py`）
方案放到历史上可比的窗口中模拟，扫描力度，超出历史范围时给出警告。力度可以直接按业务口径填：

| plan_id | plan_name | scope | start | end | std_price_ratio | peak_price_ratio | gift_ratio | fixed_cost |
|---|---|---|---|---|---|---|---|---|
| P1 | 红宝石品牌日加深 | 红宝石 | 2026-04-10 | 2026-04-12 | 0.62 | 0.55 | 0.12 | 50000 |

- `std_price_ratio` = 规范到手价 / RSP；`peak_price_ratio` = 极限到手价 / RSP；`gift_ratio` = 赠品成本 / RSP（可空）。
- 代码按各单元的常态日峰值基准换算成超额力度，所以同一方案在不同单品上的超额力度不同。
- 力度扫描：固定规范到手价，扫描极限到手价（叠券深度 0–20 个点）。
- 也可以直接填模型口径 `x_price / x_order / x_gift`，见 `pending_plans_example.csv`。

### 9. 滚动回测（`backtest.py`）
正式结果用全部数据估计；回测只用来检验模型能不能信。每个切点：
- 数据截到"切点 + 测试天数"，模型完全看不到之后的数据；
- 测试期的销量用 Meridian 的 holdout 留出，不参与估计；优惠力度、活动排期、广告花费作为已知输入；
- 预测分布 = 后验期望 + 观测噪声，换算回件数。

指标（只算测试期）：每日总销量的 MAPE、R²、80% 区间覆盖率；单元×日 wMAPE；**活动窗口误差**（测试期内每个活动覆盖的单元×日，实际总件数 vs 预测总件数）；朴素预测（训练期最后 28 天日均）作为对照。
输出：`backtest_summary.csv`（每折一行）、`backtest_daily.csv`（每日实际 vs 预测）、`backtest_activity.csv`（逐活动窗口）。

合成数据上的回测结果（3 折，每折测试 61 天，2 链 × 250 样本）：

| 训练截至 | 测试期 | 每日总量 MAPE（朴素） | 活动窗口误差（朴素） | 总量偏差 | 每日 80% 覆盖 |
|---|---|---|---|---|---|
| 2025-12-31 | 2026-01 ~ 03 | 12.1%（13.0%） | 14.4%（42.3%） | +11.8% | 98% |
| 2026-03-31 | 2026-04 ~ 05 | 17.9%（12.2%） | 20.1%（35.8%） | +18.6% | 79% |
| 2026-06-30 | 2026-07 ~ 08 | 8.3%（11.8%） | 7.5%（33.6%） | −8.1% | 100% |

活动窗口的预测误差只有朴素预测的 1/5 到 1/2，说明促销和达播效应在样本外也成立；误差主要来自整体水平（时间趋势外推）和 618 预售（高估 32%）。

注意：两年数据里每个大促只出现一两次，切点应避开最大的大促，让训练期至少包含一整年；单品分层和常态日基准用到了测试期的数据（价格是事先定好的，影响很小）。

## v10：与 Meridian 框架对齐（2026-11-12）

对照 Meridian 2.2 的源码逐项核对 `model.py`，改了一处会影响结果的设定，加了两项可选设定和三张诊断表。

**1. 广告花费先除以单元规模再进模型（影响结果）**

Meridian 内部把媒体变量除以 `population × 全体中位数` 后再过 Hill 饱和曲线，这样各单元的“人均”投放才可比。对数设定下 `population` 固定为 1，这一步等于没做：所有单元共用一条按绝对花费定的饱和曲线，头部单元被当成深度饱和、长尾单元几乎没有广告效果。v10 在传给 Meridian 之前先把花费除以单元日均净件数（`model.media_unit_scale = "units"`）；花费金额本身不变。

合成数据（4 链 × 300，两边 R-hat 最大值都是 1.02；各单元广告占比的真值都在 13.5%–14.4%）：

| | v9.1 | v10 |
|---|---|---|
| 各单元的广告占比 | 2.9%（最小单元）~ 18.7%（最大单元） | 11.2% ~ 12.2% |
| 与各单元真值的平均偏差 | 4.8 个点 | 1.9 个点 |
| 广告合计占比（真值 13.7%，先验均值 10%） | 15.8% | 11.9% |
| 排期增量 / 真值 | 0.50 | 0.49 |
| 与逐活动真值的相关 | 0.78 | 0.77 |

促销增量基本不变，变的是广告在单元之间怎么分。**真实数据上广告占比 44%–54%、远高于 10% 的先验，很可能与这一项有关**（尚未在真实数据上验证）：贡献占比先验约束的是各单元×日 log 抬升的平均值，不换算时抬升集中在花费最大的几个头部单品上，而它们又占了大部分销量，按件数加权后的占比就被放大。真实数据的单元规模差距比合成数据大得多，这个放大会更明显。重跑后先看 `report.html` 第 2 部分的广告占比有没有降下来。

**2. 可选设定**

| 设定 | 配置 / 参数 | 默认 | 说明 |
|---|---|---|---|
| 基准单元 | `model.baseline_geo` | `"largest"` | Meridian 的时间趋势以基准单元为参照。对数设定下 population 全为 1，Meridian 默认会取排序后的第一个单元（可能是很小的长尾单元）；改为净件数最多的单元 |
| 每个单元各自的残差标准差 | `model.unique_sigma`、`--sigma geo` | 关 | Meridian 的 `unique_sigma_for_each_geo`。合成数据上长尾单元的 log 残差是头部的 3 倍（0.11 ~ 0.38），打开后各单元 80% 预测区间的覆盖率从 56%–99% 变成 79%–83%；但排期增量 / 真值从 0.51 降到 0.38、相关从 0.79 降到 0.70，所以默认关闭，只用来对照 |

**3. 新增诊断（`model.diagnostics`，自动写入结果目录和 `report.html` 第 6 部分）**

| 文件 | 内容 |
|---|---|
| `model_review.csv` | Meridian 自带的建模后检查（`meridian.analysis.review.ModelReviewer`）：收敛、基础销量是否为负、后验预测 p 值、拟合优度 |
| `eda_vif.csv` | Meridian 自带的共线性检查（`meridian.model.eda`）：每个变量的 VIF，合计和单元内最高值。合成数据上 `x_price` 17.6、`x_order` 11.5、`x_price_sq` 9.9，即直降、叠券、平方项三者相互难以分开，单个系数不稳，但合计的促销效应仍可用 |
| `nonmedia_coef.csv` 新增列 | `post_sd_over_prior`（后验 sd ÷ 先验 sd，接近 1 = 数据没提供信息）；`geo_sd`（系数在单元间的差异，Meridian 的 `xi_n`） |
| `sigma_by_unit.csv` | 残差标准差（log 尺度）；`--sigma geo` 时每个单元一行 |

核对后**没有改**的地方：优惠变量系数在单元间的差异先验（Meridian 默认 HalfNormal(5)，看起来很宽，但后验 `xi_n` 只有 0.003–0.008，数据已经把它压到接近共享）；反事实、回测、方案模拟调用 Meridian 的方式。

```bash
python -m model.run_pipeline --source agg --mcmc 4,1000,1000,1000
python -m model.run_pipeline ... --spec v9            # 还原 v9.1 的设定（同一份数据、同一个种子，结果与 v9.1 逐值相同）
python -m model.run_pipeline ... --media-scale spend  # 改为除以单元自身日均花费（各单元相对自己平时的投放水平饱和）
python -m model.run_pipeline ... --sigma geo          # 每个单元各自的残差标准差
```

旧结果目录里的 `mmm.pkl` 仍可直接用于方案模拟和出报告（模型已经估好，不受新设定影响）。

### v10.1：四张分析图（对应 Meridian 的 response curve / prior-posterior / baseline）

Meridian 自带的图按 KPI 原值计算、只面向广告；这里的 KPI 是 log 件数、主角是促销力度，所以在 `report.py` 里换算回件数后自己画，写进同一份 `report.html`。

| 图 | 位置 | 回答什么 | 数据文件 |
|---|---|---|---|
| 基础销量再拆解：趋势水平 / 季节 / 星期 / 大促变量 / 爆发日，附「大促窗口内」各部分占比表 | 第 2 部分 | 大促和爆发日变量吸走了多少销量，促销增量是否因此偏保守 | `baseline_decomp_daily.csv` |
| 广告响应曲线：各单元花费 0–2 倍对应的广告件数，附平均与边际「每千元件数」表 | 第 2 部分 | 当前投放在饱和曲线的哪一段，加投还有没有效果 | `ad_response.csv` |
| 力度响应曲线：各单元超额力度 0–1.5 倍对应的增量件数和增量利润，附利润最高的倍数 | 第 5 部分 | 这个单元的折扣打到多深利润最高 | `depth_response.csv` |
| 先验与后验分布：促销变量系数和广告参数 | 第 6 部分 | 结果是数据估出来的，还是先验给的 | `prior_posterior.csv` |

口径：
- **基础销量再拆解**：在去掉促销力度和广告之后，依次再去掉大促变量、爆发日（置 0）、季节、星期（换成全期平均），五部分之和等于第 2 部分的「基础销量」。因为是乘法模型，结果与去掉的先后顺序有关（大促在前）。
- **广告响应曲线**：0 倍（全停）和 2 倍超出历史范围，两端只看形状。`--ad-mode control` 时按控制变量 `ad_log` 换算，同样能画。
- **力度响应曲线**：只动有超额力度（直降 + 叠券 > 0.5 个点）的日子，1 倍 = 历史实际，> 1 倍是外推；平均实收按传导系数换算（同方案模拟），不含活动固定投入。每个单元 7 次反事实，单元多、样本多时较慢，可用 `--skip-curves` 跳过。
- 前三张从 `mmm.pkl` 计算并缓存；力度响应曲线需要面板数据，由 `run_pipeline` 算出。**旧结果目录不用重新建模**：运行一次 `python -m model.scenario --out 结果目录 --plans 方案表.csv ...` 会补算力度响应曲线并重出报告；只运行 `python -m model.report --out 结果目录` 则补另外三张。

合成数据上看到的（4 链 × 300）：大促窗口内大促变量占 19.3%、促销力度占 8.5%；广告的边际每千元件数约为平均的 0.42（已在递减区间）；促销系数的后验 sd 不到先验的 2%（由数据决定），广告贡献占比的后验宽度几乎没变（sd 是先验的 97%，位置略有上移），数据提供的信息很少。合成数据的力度响应曲线利润全程为负，是成本参数随意设定造成的，不代表真实结论。

## v9.1：大促峰值拟合（2026-11-11）

v9 真实数据三组对照（基准 / node / 广告作控制变量）里，双11 窗口少预测 44%–49%、11-11 当天少预测 83%–89%，拆成平台节点也没改善。原因：大促虚拟变量的系数被强制为各单元相同（头部单品暴涨、长尾小涨只能取平均），而且一个覆盖几周的变量拟合不出单日爆发。v9.1：

| 调整 | 配置 / 参数 | 默认 |
|---|---|---|
| 大促、爆发日系数允许各单元不同 | `model.event_geo_sd`、`--event-geo-sd` | 0.5（v9 为 0.01） |
| 平台爆发日每天一个变量：只在平台大促窗口内找，全店件数 ≥ 前后 29 天中位数 × 2.5 的日子；也可手动列日期 | `feature.peak_ratio / peak_max_days / peak_days`、`--peak-ratio` | 2.5、最多 40 天 |

爆发日的抬升归给平台，自家力度在这些天只能从同一天不同单品的差异里识别，增量更保守（合成数据上排期增量约 −11%）。识别出的日期见 `data_checks.csv`「平台爆发日变量」。

三组对照里广告占比都在 44%–54%：这是“广告全停到 0”的反事实，店铺从没停过广告，属于外推，不必硬压。关键看活动增量对广告设定是否敏感（件数 456–535 万，±8%；利润 3.4–5.1 亿）。广告作控制变量（`--ad-mode control`）收敛最好、结论最保守，建议作主口径。

## v9 口径调整（2026-11-11）

| # | 调整 | 默认 | 怎么改回 / 调 |
|---|---|---|---|
| 1 | **去掉达播渠道**：建模只用货架、自播的销量，不生成达播变量和达播活动（达播排期不是真实开播日，留在销量里会被算给广告和排期活动） | `scope.model_channels = ("货架", "自播")` | `--all-channels` |
| 2 | **常态日按产品编码（10 码）的最高成交价定**：每个编码的常态价 = 91 天滚动窗口内的最高件均实付（只看件数 ≥ 3 的日子，适应调价）；编码当天成交价在常态价 3% 以内算按常态价成交；单元当天按常态价成交的件数 ≥ 50% 为常态日。基准 = 常态日的 180 天滚动中位数。不再依赖排期（排期几乎天天有活动） | `baseline.method = "code_price"`、`code_price_window / code_price_min_n / code_price_tol / code_normal_share` | `--baseline calendar`；`top_price` = 单元级最高价的 10% 的日子 |
| 3 | **大促按类型拆开**：双11 / 618 / 38 / 其他各一个虚拟变量；平台流量归给大促变量，自家力度主要从同一天不同单品的差异识别 | `feature.event_split = "type"` | `--event-split single/node`；`event_lead_days` 往前延 |
| 4 | **赠品忽略**（主要是礼金充值）：不作为力度、不计成本 | `feature.use_gift = False` | — |

达播渠道的过滤在 MaxCompute SQL 里做（`sku_day`、`sku_attr` 只汇总货架、自播）；新增 `code_day`（产品编码 × 日 的件数和成交额，按常态价定常态日用）。**用 v9 重新拉 `sku_day`、`sku_attr`、`code_day` 三张表**。没有 `code_day` 时常态日回退到单元级最高价日（`data_checks.csv` 标「回退」）。
用旧的 `data_agg` 也能跑：程序按分渠道件数和实付在本地近似扣除（件数、实付精确；峰值价仍含达播成交、佣金偏高约 1/3），`data_checks.csv` 会标「本地近似」。

合成数据验证（快速检查，同一份数据、含达播渠道以便与真值对比）：

| 常态日口径 | 基准价（真值 0.819） | 排期增量 / 真值 | 相关 |
|---|---|---|---|
| calendar（按排期） | 0.821 | 0.65 | 0.85 |
| **code_price（按编码最高价，默认）** | **0.823** | **0.71** | **0.88** |
| top_price（单元级最高 10%） | 0.832 | 0.83 | 0.92 |

code_price 的基准价最接近真值；top_price 的增量更接近真值，是因为基准价偏高、恰好抵消了大促拆分带来的低估。整体偏低（约 0.7）主要来自大促按类型拆开（大促期间的平均抬升归给平台流量），属于保守方向。SQL（DuckDB 模拟）与明细计算逐值一致，包括 code_day 和常态日判定。

大促行的起止日见 `data_checks.csv`（「大促行：…」）。真实排期的大促行已从预售开始（双11 10-08、618 05-06 / 05-13、38 02-15）；若某个节点的行开始得比平台预热晚，用 `feature.event_lead_days = {"ev_1111": 10}` 往前延。

合成数据 v9 滚动回测（快速检查，3 个切点 × 61 天）：

| 切点 | 每日总量 MAPE（朴素） | 活动窗口误差（朴素） | 80% 区间覆盖 |
|---|---|---|---|
| 2025-12-31 | 4.6%（10.9%） | 7.3%（23.6%） | 93% |
| 2026-03-31 | 3.4%（11.1%） | 2.8%（32.1%） | 97% |
| 2026-06-30 | 4.0%（9.6%） | 3.6%（15.0%） | 93% |

### 方案模拟（不重新建模）

```bash
python -m model.scenario --out ./result/model_v9 --plans ./my_plans.csv --source agg --data-dir ./input/data_agg
```

用结果目录里的 `mmm.pkl` 和 `config.pkl`（建模设定）直接评估方案，几分钟出结果，并更新 `report.html` 第 5 部分。方案表格式见 `pending_plans_example.csv`：业务口径填 规范到手价 / RSP、极限到手价 / RSP；窗口选一个可比的历史时段。

## 模型简化（v8）与收敛

v7 在真实数据上没有收敛（R-hat 最大 499，最差的是广告参数 beta_gm / ec_m / alpha_m）。v8 把默认设定简化为：

| # | 简化 | 配置项（`config.py`） | v7 → v8 |
|---|---|---|---|
| 1 | 广告合成一个渠道；效果在单元间共享；滞后、饱和先验收窄 | `feature.merge_ad_channels`、`model.eta_m_sd`、`model.alpha_m_beta`、`model.ec_m_loc / ec_m_sd` | 分渠道、Meridian 默认 → 合并、0.1、Beta(3,7)、TN(0.8, 0.2) |
| 1' | 退路：广告作为控制变量（无饱和、滞后参数） | `feature.ad_mode` 或 `--ad-mode control` | media |
| 2 | 交叉项保留但先验收窄（合成数据：真实存在时关掉会高估排期增量约 50%）；真实数据方向不稳时用 `--cross off` 对照 | `model.treatment_prior_sd_by_var["cross"]`、`--cross on/off` | 1 → 0.3 |
| 3 | 趋势节点 | `model.knots_per_year` | 6 → 2 |
| 4 | 季节阶数、季节项单元差异 | `feature.season_fourier_order`、`model.season_geo_sd` | 2 → 1、5 → 0.5 |
| 5 | 稀疏单元（零成交天数 > 50%）合并 / 剔除 | `feature.sparse_zero_share`、`feature.sparse_unit_action` | 不处理 → merge |
| 6 | 赠品系数先验收窄 | `model.treatment_prior_sd_by_var` | 1 → 0.1 |

```bash
# 快速检查（看 R-hat 方向）
python -m model.run_pipeline --source agg --out ./result/model_v8_test --mcmc 4,300,300,300
# 广告参数仍不收敛时的退路
python -m model.run_pipeline --source agg --out ./result/model_v8_ctrl --mcmc 4,300,300,300 --ad-mode control
# 正式运行；换种子复核
python -m model.run_pipeline --source agg --out ./result/model_v8 --mcmc 4,1000,1000,1000
python -m model.run_pipeline --source agg --out ./result/model_v8_s11 --mcmc 4,1000,1000,1000 --seed 11
# 与简化前对比
python -m model.run_pipeline --source agg --out ./result/model_v7spec --spec v7
```

合成数据快速检查（2 链 × 150，真值对比）：

| 设定 | R-hat 最大 | 合计 / 真值 | 排期 | 达播 |
|---|---|---|---|---|
| v7 | 1.24 | 1.08 | 1.02 | 1.11 |
| v8 默认 | 1.14 | 1.03 | 0.92 | 1.10 |
| v8 + `--cross off` | 1.23 | 1.30 | 1.54 | 1.16 |
| v8 + `--ad-mode control --cross off` | 1.12 | 1.18 | 1.29 | 1.12 |

`--ad-mode control` 时 Meridian 仍要求至少一个媒体变量，所以保留合并后的 `ad`，但贡献先验压到约 0.1%，广告作用由控制变量 `ad_log` 承担。

大促虚拟变量拆法（`--event-split`，v8.2 新增，默认 single）：`single` 所有大促一个变量；`type` 按双11 / 618 / 38 / 其他各一个（`feature.event_types` 可改关键词）；`node` 每个平台节点一个（预售、爆发、返场分开）。拆开后，大促期间的平均抬升归给平台流量，自家力度主要靠同一天不同单品的力度差异来识别，增量会更保守。合成数据（type）：排期 0.86 × 真值（single 为 0.92）。

所用设定写在 `run_info.json` 的 `settings`，并显示在 `report.html` 顶部。剔除 / 合并的单元见 `data_checks.csv`，`sku_tiering.csv` 的 `unit_model` 列是实际建模单元（空 = 被剔除）。

## 可视化报告（`report.py`）

`run_pipeline` 跑完会自动生成 `out/report.html`（离线可打开，双击即可）。也可以单独生成，或加上回测结果：

```bash
python -m model.report --out ./result/model --backtest ./result/backtest
python -m model.report --out ./result/model --meridian-summary   # 另生成 Meridian 自带报告（广告视角）
```

| 部分 | 图 |
|---|---|
| 概览 | 全部 / 排期 / 达播的净增量件数、占活动期销量比例、增量利润；收敛状态；拟合 R² |
| 1 模型拟合 | 每日实际 vs 预测（含 80% 区间），可切换到单个单元 |
| 2 销量分解 | 每周销量拆成 基础 / 促销力度 / 达播 / 广告（类似 MMM 的贡献图）；全期占比；各单元构成；v10.1：基础销量再拆解、广告响应曲线 |
| 3 活动 | 利润瀑布（量的贡献 → 各项漏损 → 增量利润）；增量件数和增量利润最高的活动（含区间）；按类型汇总；增量 vs 利润散点；排期活动时间线 |
| 4 单品 | 全部活动合计的单品增量 |
| 5 方案 | 力度扫描曲线、方案模拟表；v10.1：各单元的力度响应曲线 |
| 6 诊断 | R-hat；Meridian 与两种面板回归的系数对照；v10：系数由数据决定的程度、Meridian 模型质量检查、VIF；v10.1：先验与后验分布 |
| 7 回测 | 测试期实际 vs 预测、活动窗口误差 vs 朴素预测 |
| 8 数据 | 各渠道净件数、净件数与退款率、数据检查表 |

拟合和分解从 `mmm.pkl` 计算，结果缓存为 `fit_daily.csv`、`decomposition_daily.csv`。旧的结果目录也能直接生成报告。

## 输出

| 文件 | 内容 |
|---|---|
| `data_checks.csv`、`coupon_names.csv`、`refund_rate_by_month.csv` | 数据检查；券名汇总（决定哪些券由平台出资） |
| `sku_tiering.csv`、`baseline_summary.csv` | 单品 → 单元；各单元常态日天数、基准比率、历史最大力度 |
| `rhat_summary.csv`、`predictive_accuracy.csv`、`nonmedia_coef.csv` | 收敛、拟合、优惠变量系数 |
| `model_review.csv`、`eda_vif.csv`、`sigma_by_unit.csv` | v10：Meridian 自带的模型质量检查、共线性（VIF）、残差标准差 |
| `baseline_decomp_daily.csv`、`ad_response.csv`、`depth_response.csv`、`prior_posterior.csv` | v10.1：基础销量再拆解、广告响应曲线、力度响应曲线、先验与后验 |
| `panel_fe_coef.csv`、`panel_fe_activity.csv` | 面板回归系数和增量 |
| `activity_list.csv` | 全部活动（排期 + 达播）及其固定投入 |
| `activity_incremental.csv` | **逐活动**：增量件数和利润（均值、80% 区间）、P(利润>0)、利润分解、外溢、重叠活动数；最后三行为合计：`ALL_CALENDAR`（排期）、`ALL_LIVE`（达播）、`ALL_EXECUTED`（全部） |
| `activity_by_unit.csv`、`activity_by_sku.csv` | 逐活动 × 单元 / 单品 |
| `sku_incremental_all.csv` | 全部活动合计，按单品 |
| `activity_by_type.csv` | 按活动类型汇总 |
| `pending_plan_sim.csv`、`pending_plan_extrapolation.csv`、`depth_scan.csv` | 方案模拟、外推警告、力度扫描 |
| `units_by_channel_month.csv` | 按月 × 单元 × 渠道（货架/自播/李佳琦/二梯队达播）的净件数和实付 |
| `expense_unmatched.csv`、`live_goods_map.csv`、`num_vs_items.csv` | 关联不上的广告大单品名；达播链接 → 单品映射；件数核对示例 |

## 合成数据验证结果（v2 字段表，两阶段峰值口径）

合成数据按字段表 v2 生成：16 个大单品、2025-01 至 2026-08、约 52 万淘宝订单、44 个排期活动、314 条达播排期（50 个达播活动）。刻意放入的数据问题：1.26 万单预售未付尾款、1.3 万单部分退款（订单表 refund_status 仍为 0）、重复 oid、其他平台订单、关联不上的组合名广告和达播链接。真值口径 = 扣除退款后的净件数。

| | 活动数 | 真值合计 | Meridian 估计 | 80% 区间 | 与逐活动真值相关 | 面板回归 A |
|---|---|---|---|---|---|---|
| 排期活动（ALL_CALENDAR） | 44 | 14,721 | 13,803 | 8,396 ~ 19,114 | 0.98 | 19,267 |
| 达播活动（ALL_LIVE） | 50 | 24,555 | 26,973 | 26,018 ~ 27,979 | 0.99 | 28,260 |
| 全部（ALL_EXECUTED） | 94 | 34,053 | 35,684 | 30,323 ~ 41,192 | — | 41,800 |

（平均成交价口径下，排期活动合计估成 19,191，偏高 30%；改成峰值口径后偏差降到 −6%，收敛也更好，R-hat 从 1.18 降到 1.05。）

结论：
- **活动之间的排序和相对大小估得很准**（相关 0.98–0.99），可以用来比较活动、筛掉亏损活动。
- **合计偏差**：排期活动 −6%，达播 +10%，全部 +5%。面板回归 A 系统性偏高约 20%。
- **逐活动 80% 区间偏窄**（只覆盖真值 18%–45%）。汇报时附上 `--no-event-controls`、`--media-share` 等敏感性结果，不要把区间当成完整的不确定性。
- 利润分解各项相加等于增量利润。合成数据里所有活动利润都为负，是因为成本和坑位费是随意设定的，**不代表真实结论**。
- 力度扫描里叠券越深、增量越少，这是合成数据的设定造成的：满减的直接效应（系数 2.0）几乎被活动前观望（−1.0）和活动后回落（−1.2）抵消。真实数据里会是什么形状，要看估计结果。

## 接入真实数据前必须核对（`config.py` 中标 [核对]）

1. `platform_name` 中淘宝/天猫的实际取值；活动排期 `适用范围`、广告 `渠道` 的写法。
2. `product_type` 的取值归类（哪些算主品、哪些算赠品）。
3. 成本参数：平台费率、履约成本、退款处理成本、默认佣金率。
4. 哪些券由平台出资：先看 `coupon_names.csv`，再填 `platform_funded_keywords`。
5. 排期活动的固定投入（报名费等）：填 `activity_fixed_cost`；**达播坑位费：整理成 `live_fees.csv`**。
6. 广告归并：默认按 `channel2`（`channel2_media`）；改按投放工具时设 `media_group_by="point_map"` 并核对 `point_map_media`。
9. `live_experts`：达播排期 `expert_name` 与 expense `channel2` 的取值是否都是"李佳琦""二梯队达播"。
7. **广告贡献占比先验**（`media_share_prior_mean/sd`）：对结论影响很大，最好有停投测试或业务经验支撑；至少跑 2–3 个取值做敏感性。

## 已知局限

- **重叠活动**：单个活动的增量不可直接加总，合计以 `ALL_EXECUTED` 为准。
- **大促共线**：大促日平台流量和本店力度同时上升，Meridian 对大促活动偏保守；要和面板回归 A 对照，并跑 `--no-event-controls` 做敏感性。
- **广告与活动同步加码**：数据本身分不清两者，广告贡献先验直接影响促销增量；有条件时用停投测试校准。
- **预售期**：紧接爆发期的预售阶段与"前置观望"重合，单独评估不可靠，建议与爆发期合并看。
- **达播渠道标签**按 goods_id + 支付日匹配，当天该链接的全部订单都算达播（与渠道 SQL 口径一致），会高估达播渠道的成交占比；这只影响 `units_by_channel_month.csv`，不影响增量估计。
- **购物金**、`customer_id` 暂未使用。
- Meridian 要求至少有一个媒体变量，所以不能去掉广告。
- **product_cost、retail_price 是当前快照**，不是历史值；历史期间若有调价或成本变化，利润会有偏差。
- **长尾单品的增量**由单元增量按件数占比分摊，是近似值。
- **待审批方案**只能放到历史窗口模拟，不能直接预测未来日期。
- 正式规模（约 50 个单元 × 600+ 天、4 链 × 1000 样本）CPU 上需要较长时间，先用 `--quick`。
