# PROYA 经营决策工作台

一个 Next.js App Router 全栈演示。界面参考 [UI 原型](../ui/index.html)，内容取自训练报告的指标和分析口径。报告方案保留原报告结果，自定义预测使用构造的 10 码商品与销量数据。

## 本地运行

需要 Node.js 22 或更新版本。

```bash
cd view
npm ci
npm run dev -- --port 3210
```

打开 [http://localhost:3210](http://localhost:3210)。生产构建可用 `npm run build` 后运行 `npm run start -- --port 3210`。使用 `npm test` 运行演示数据与接口测试，使用 `npm run check` 检查类型。

## 页面

| 地址 | 用途 |
| --- | --- |
| `/` | 按商品看销量预测与实际的差距，查看促销利润、销量来源和数据检查 |
| `/simulation` | 对比 P1–P4 的预测结果和力度扫描，也可用自定义日期、商品和优惠完成预测 |
| `/margin` | 按商品和玩法测算净利率或反推销量，支持 Excel 导入、校对及历史记录 |
| `/agent` | 按目标净利率或目标销量枚举同渠道玩法，或对比红宝石精华 618 方案 P1 和 P2 |

## 数据和计算

- `lib/demo-data.ts` 生成可复现的日销量与回测指标，并定义数据检查、诊断和历史活动记录。看板的历史活动和预测页的新方案使用各自的示例口径。
- `lib/plan.ts` 提供报告方案 P1–P4。自定义方案可多选 `lib/products.ts` 的 24 个演示商品编码，给每个编码设置自己的优惠。同场使用各自优惠计算合计结果，活动固定费用统一扣除一次。
- `lib/report-simulation-results.ts` 保存《珀莱雅 v10.1 2026 年 1 至 9 月回测报告》第 5 节的四套汇总结果，以及同批次导出的 44 个曲线点和 8 条历史优惠提示。原始数值来自旧模型 `pkg/out_v10` 下的 `pending_plan_sim.csv`、`depth_scan.csv` 和 `pending_plan_extrapolation.csv`。报告方案使用货架和自播数据。该版用于方案模拟的拟合覆盖 2025-01-01 至 2026-09-30，与 2026 年回测部分只用 2025 年训练的口径分别计算。
- `lib/simulation.ts` 在报告方案的日期、商品、优惠和费用都匹配时直接显示原始结果。晚于报告数据范围的日期可沿用同月同日开始且天数相同的报告方案。其余输入走演示预测，面板数据和系数样本来自 `lib/synthetic-scenario-panel.ts`。API 的 `source` 标明 `report` 或 `demo`。
- `lib/margin/` 提供利润测算示例的成本、到手价、净利率及销量反推逻辑。看板与决策 Agent 共用当前标签页导入的商品和玩法，导入数据保存在会话存储中。财务测算独立于促销预测的报告与演示面板。
- `/api/margin/compute` 负责看板计算，`/api/margin/recommend` 按同渠道与玩法互斥组规则枚举组合。推荐和手动保存的测算写入服务端的 `data/history.json`，最多保留 500 条。

## 方案模拟口径

方案字段、单变量扫描和结果字段参照 [model/scenario.py](../code/price-v10.1/model/scenario.py) 与 [model/counterfactual.py](../code/price-v10.1/model/counterfactual.py)。

- 自定义方案通过 `product_prices` 提交商品，每项包含 `code` 和对应的 `pricing`。`scan_code` 用于选择力度扫描的商品，省略时使用首个商品。力度扫描每次只调整所选商品的一个价格因素，并显示整场活动的利润变化。旧版请求仍可通过 `scope` 为一组商品提交共同的优惠。`start`、`end` 为活动日期，首尾均计入。超出历史数据的活动参照可用的最近同期，并保留活动天数。遇到闰日且参照年份为平年时，按 2 月最后一天作为开始日期。平台节点、广告与达播沿用参照日期的设定。
- API 的 `input` 保留填写的活动日期，`pending_plan_sim.start` 和 `pending_plan_sim.end` 记录实际用于模拟的参照日期。预测结果表展示填写的活动日期。原报告方案保留原商品范围，自定义 Demo 方案保留构造的 10 码。
- 业务口径填 `std_price_ratio`（规范到手价 / 零售价）、`peak_price_ratio`（极限到手价 / 零售价）。赠品成本率 `gift_ratio` 可留空，表示沿用常态。扫描固定规范价与赠品设置，按 0–20 个百分点的叠券深度扫描极限价，步长 2 个百分点。
- 模型口径填 `x_price`、`x_order`、`x_gift`，均相对常态，可为负。扫描固定叠券、赠品，扫描 0–25 个百分点的超额直降，步长 2.5 个百分点。
- 固定投入 `fixed_cost` 以元计，超额力度均为 0 时也计入利润。方案的外推提醒按建模单元和各变量比较历史 P95 与最大值。
- 页面把百分数、百分点换算成小数提交至 `POST /api/simulate`。例如页面的 `75%` 和 `6 点` 分别提交 `0.75`、`0.06`。接口返回 `pending_plan_sim`、`pending_plan_extrapolation` 和 `depth_scan`。正式评估使用与训练产物配套的数据和模型运行现有 Python 流程。

决策 Agent 在对话中收集商品、销量和净利率，支持沿用上一轮参数继续测算。点击输入框旁的「推荐问题」展开三条快捷提问。618 方案回复直接展示 P1、P2 的折扣力度与增量利润曲线，明细可进入相应的促销预测预设。旧地址 `/assistant` 自动跳转至 `/agent`。
