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
| `/` | 比较训练拟合与固定回测，按建模单元筛选日销量，查看滚动回测、销量分解、历史活动、质量诊断和输入检查 |
| `/simulation` | 将待审批方案放入历史窗口，对比常态优惠，查看增量件数、增量利润及单变量扫描 |
| `/assistant` | 提交推荐问题或相关主题的自拟问题，用简报卡片查看结论、指标和对应页面 |

## 数据和计算

- `lib/demo-data.ts` 生成可复现的日销量与回测指标，并定义数据检查、诊断和历史活动记录。看板的历史活动和模拟页的新方案使用各自的示例口径。
- `lib/plan.ts` 定义方案输入、历史窗口校验与 CSV 导出。示例使用正式 V1 的训练日期范围，演示面板包含双抗精华、源力精华、红宝石面霜和盾护防晒四个构造单元。
- `lib/simulation.ts` 按模型的促销变量转换、对数需求反事实和增量利润分解计算，面板数据和系数样本来自 `lib/synthetic-scenario-panel.ts`。P10/P90 与正利润比例均由构造样本计算。
- `lib/assistant.ts` 按主题匹配问题，从演示数据和计算结果组织答案。对话在当前页面内保留。

## 方案模拟口径

方案字段、单变量扫描和结果字段参照 [model/scenario.py](../code/price-v10.1/model/scenario.py) 与 [model/counterfactual.py](../code/price-v10.1/model/counterfactual.py)。

- 用 `scope` 指定系列或 SKU 关键词，或填 `ALL`。用 `start`、`end` 指定包两端的可比历史窗口。平台节点、广告与达播保持窗口原有设定。
- 业务口径填 `std_price_ratio`（规范到手价 / 零售价）、`peak_price_ratio`（极限到手价 / 零售价）。赠品成本率 `gift_ratio` 可留空，表示沿用常态。扫描固定规范价与赠品设置，按 0–20 个百分点的叠券深度扫描极限价，步长 2 个百分点。
- 模型口径填 `x_price`、`x_order`、`x_gift`，均相对常态，可为负。扫描固定叠券、赠品，扫描 0–25 个百分点的超额直降，步长 2.5 个百分点。
- 固定投入 `fixed_cost` 以元计，超额力度均为 0 时也计入利润。方案的外推提醒按建模单元和各变量比较历史 P95 与最大值。
- 页面把百分数、百分点换算成小数提交至 `POST /api/simulate`。例如页面的 `75%` 和 `6 点` 分别提交 `0.75`、`0.06`。返回 `pending_plan_sim`、`pending_plan_extrapolation` 和 `depth_scan`，并可下载已运行参数。CSV 列与 [Python 方案表示例](../code/price-v10.1/model/pending_plans_example.csv) 一致。正式评估使用与训练产物配套的数据和模型运行现有 Python 流程。

问答通过 `POST /api/chat` 提交 `message`，可选传入 `questionId` 与 `previousTopic`。本地启动无需外部服务或密钥。
