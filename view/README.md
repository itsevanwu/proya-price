# PROYA 营销分析工作台

一个 Next.js App Router 全栈演示。界面参考 [UI 原型](../ui/index.html)，内容取自训练报告的指标和分析口径。销量、模型诊断、活动记录和参数均为构造数据。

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
| `/simulation` | 填写活动日期，调节优惠和费用，比较预计销量及利润变化 |
| `/assistant` | 提交推荐问题或相关主题的自拟问题，用简报卡片查看结论、指标和对应页面 |

## 数据和计算

- `lib/demo-data.ts` 生成可复现的日销量与回测指标，并定义数据检查、诊断和历史活动记录。看板的历史活动和模拟页的新方案使用各自的示例口径。
- `lib/plan.ts` 定义方案输入、历史参照日期和 CSV 导出。参照数据覆盖正式 V1 的训练日期范围，演示提供 12 个商品、12 套可加载的参考方案与 14 条历史活动记录。
- `lib/simulation.ts` 按模型的促销变量转换、对数需求反事实和增量利润分解计算，面板数据和系数样本来自 `lib/synthetic-scenario-panel.ts`。P10/P90 与正利润比例均由构造样本计算。
- `lib/assistant.ts` 按主题匹配问题，从演示数据和计算结果组织答案。对话在当前页面内保留。

## 方案模拟口径

方案字段、单变量扫描和结果字段参照 [model/scenario.py](../code/price-v10.1/model/scenario.py) 与 [model/counterfactual.py](../code/price-v10.1/model/counterfactual.py)。

- 用 `scope` 指定系列或 SKU 关键词，或填 `ALL`。`start`、`end` 为活动日期，首尾均计入。超出历史数据的活动参照可用的最近同期，并保留活动天数。遇到闰日且参照年份为平年时，按 2 月最后一天作为开始日期。平台节点、广告与达播沿用参照日期的设定。
- API 的 `input` 保留填写的活动日期，`pending_plan_sim.start` 和 `pending_plan_sim.end` 记录实际用于模拟的参照日期。下载的 CSV 使用参照日期，可在原有 Python 方案模拟中复跑。
- 业务口径填 `std_price_ratio`（规范到手价 / 零售价）、`peak_price_ratio`（极限到手价 / 零售价）。赠品成本率 `gift_ratio` 可留空，表示沿用常态。扫描固定规范价与赠品设置，按 0–20 个百分点的叠券深度扫描极限价，步长 2 个百分点。
- 模型口径填 `x_price`、`x_order`、`x_gift`，均相对常态，可为负。扫描固定叠券、赠品，扫描 0–25 个百分点的超额直降，步长 2.5 个百分点。
- 固定投入 `fixed_cost` 以元计，超额力度均为 0 时也计入利润。方案的外推提醒按建模单元和各变量比较历史 P95 与最大值。
- 页面把百分数、百分点换算成小数提交至 `POST /api/simulate`。例如页面的 `75%` 和 `6 点` 分别提交 `0.75`、`0.06`。返回 `pending_plan_sim`、`pending_plan_extrapolation` 和 `depth_scan`，并可下载已运行参数。CSV 列与 [Python 方案表示例](../code/price-v10.1/model/pending_plans_example.csv) 一致。正式评估使用与训练产物配套的数据和模型运行现有 Python 流程。

问答通过 `POST /api/chat` 提交 `message`，可选传入 `questionId` 与 `previousTopic`。本地启动无需外部服务或密钥。
