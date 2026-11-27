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
| `/simulation` | 选择活动后调节直降、叠券、赠品成本率，对比常态基准，查看增量利润和力度响应曲线 |
| `/assistant` | 提交推荐问题或相关主题的自拟问题，用简报卡片查看结论、指标和对应页面 |

## 数据和计算

- `lib/demo-data.ts` 生成可复现的日销量与回测指标，并定义数据检查、诊断和历史活动记录。看板的历史活动和模拟页的新方案使用各自的示例口径。
- `lib/simulation.ts` 使用饱和响应演示销量变化。直降和叠券的峰值降幅通过传导系数折算为平均实收，再计算销量贡献、对原有销量的让利与赠品成本、佣金和固定投入。0 点代表保留常态优惠并移除额外活动，包括达人专场的额外流量和支出。
- `lib/assistant.ts` 按主题匹配问题，从演示数据和计算结果组织答案。推荐题、有限的上下文追问和未知主题的提示都走同一套规则。对话在当前页面内保留。

前端通过 `POST /api/simulate` 提交 `scenarioId`、`price`、`coupon`、`gift`，三个力度均以百分点计。问答通过 `POST /api/chat` 提交 `message`，可选传入 `questionId` 与 `previousTopic`。本地启动无需外部服务或密钥。
