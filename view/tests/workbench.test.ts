import assert from "node:assert/strict";
import { test } from "node:test";
import { POST as chat } from "../app/api/chat/route";
import { POST as simulateRequest } from "../app/api/simulate/route";
import { respond } from "../lib/assistant";
import { questions } from "../lib/questions";
import { getPerformance, units } from "../lib/demo-data";
import { parsePlan, planCsv, referenceWindow, reportPresets, type BusinessPlan, type ModelPlan } from "../lib/plan";
import { demoSkus } from "../lib/products";
import { simulate } from "../lib/simulation";

function jsonRequest(endpoint: string, body: unknown) {
  return new Request(`http://localhost/api/${endpoint}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

test("合成全店销量为各单元之和，回测始终在训练截止日之后", () => {
  const all = getPerformance("all");
  const byUnit = units.map(({ id }) => getPerformance(id));
  assert.equal(all.training.length, 91);
  all.training.forEach((point, index) => {
    assert.equal(point.actual, byUnit.reduce((sum, unit) => sum + unit.training[index].actual, 0));
    assert.ok(point.lower <= point.predicted && point.predicted <= point.upper);
  });
  assert.ok(all.folds.every((fold) => fold.cutoff < fold.start));
  assert.ok(all.fixedMetrics.wape > all.trainingMetrics.wape);
});

const defaultPlan: BusinessPlan = { plan_id: "D1", plan_name: "双抗 618 促销方案", scope: "双抗精华", start: "2025-06-12", end: "2025-06-20", std_price_ratio: 0.75, peak_price_ratio: 0.67, fixed_cost: 48_000 };
const deeperCouponPlan = { ...defaultPlan, plan_id: "D4", peak_price_ratio: 0.57 };
const modelPlan: ModelPlan = { plan_id: "M1", plan_name: "模型口径", scope: "双抗精华、红宝石面霜", start: defaultPlan.start, end: defaultPlan.end, fixed_cost: 18_000, x_price: 0, x_order: 0, x_gift: 0 };

test("历史窗口、系列关键词和两阶段价格均使用方案输入口径", () => {
  const result = simulate(defaultPlan)!;
  assert.equal(result.pending_plan_sim.n_units, 2);
  assert.equal(result.pending_plan_sim.start, defaultPlan.start);
  assert.equal(result.pending_plan_sim.implied_std_price_ratio, defaultPlan.std_price_ratio);
  assert.ok(Math.abs(result.pending_plan_sim.implied_peak_price_ratio - defaultPlan.peak_price_ratio) < 1e-12);
  assert.equal(result.pending_plan_sim.avg_x_gift, 0);
  assert.ok(simulate({ ...defaultPlan, gift_ratio: 0 })!.pending_plan_sim.avg_x_gift < 0);
  assert.equal(simulate(modelPlan)!.pending_plan_sim.n_units, 4);
  assert.equal(simulate({ ...defaultPlan, scope: "ALL" })!.pending_plan_sim.n_units, demoSkus.length);
  assert.equal(simulate({ ...defaultPlan, scope: "未知产品" }), null);
});

test("自定义方案可按 10 码区分同名商品，并能合并多个编码", async () => {
  assert.equal(new Set(demoSkus.map(({ code }) => code)).size, 24);
  assert.ok(demoSkus.every(({ code }) => /^\d{10}$/.test(code)));
  const [first, second] = demoSkus.filter(({ id }) => id === "double").map(({ code }) => code);
  const custom = { ...defaultPlan, plan_id: "CUSTOM" };
  const one = simulate({ ...custom, scope: first })!.pending_plan_sim;
  const other = simulate({ ...custom, scope: second })!.pending_plan_sim;
  assert.equal(one.n_units, 1);
  assert.equal(other.n_units, 1);
  assert.notEqual(one.incr_units_mean, other.incr_units_mean);
  const input = { ...custom, scope: `${first}、${second}、${first}` };
  const response = await simulateRequest(jsonRequest("simulate", input));
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.source, "demo");
  assert.equal(result.pending_plan_sim.n_units, 2);
  assert.equal(result.pending_plan_sim.incr_units_mean, simulate(defaultPlan)!.pending_plan_sim.incr_units_mean);
  const bad = await simulateRequest(jsonRequest("simulate", { ...custom, scope: `${first}、9999999999` }));
  assert.equal(bad.status, 422);
  const allCodes = await simulateRequest(jsonRequest("simulate", { ...custom, scope: demoSkus.map(({ code }) => code).join("、") }));
  assert.equal(allCodes.status, 200);
  assert.equal((await allCodes.json()).pending_plan_sim.n_units, 24);
});

test("同场商品各用自己的价格，切换扫描商品时合计方案与固定费用保持一致", async () => {
  const [first, second] = demoSkus.filter(({ id }) => id === "double").map(({ code }) => code);
  const [plan_id, plan_name] = ["CUSTOM", "分别定价的双抗活动"];
  const { start, end, fixed_cost } = defaultPlan;
  const prices = [
    { code: first, pricing: { std_price_ratio: 0.78, peak_price_ratio: 0.70 } },
    { code: second, pricing: { std_price_ratio: 0.68, peak_price_ratio: 0.56 } },
  ];
  const campaign = { plan_id, plan_name, start, end, fixed_cost, product_prices: prices };
  const run = async (body: object) => {
    const response = await simulateRequest(jsonRequest("simulate", body));
    assert.equal(response.status, 200);
    return response.json();
  };
  const result = await run(campaign);
  const summary = result.pending_plan_sim;
  assert.deepEqual(result.input.product_prices, prices);
  assert.equal(result.input.scan_code, first);
  assert.equal(summary.n_units, 2);
  assert.equal(summary.fixed_cost, fixed_cost);
  assert.ok(Math.abs(summary.implied_std_price_ratio - 0.73) < 1e-12);
  assert.ok(Math.abs(summary.implied_peak_price_ratio - 0.63) < 1e-12);
  assert.equal(result.depth_scan[0].value, 0.78);
  assert.ok(Math.abs(result.depth_scan.find(({ value }: { value: number }) => value === 0.7).incr_profit_mean - summary.incr_profit_mean) < 1e-8);

  const switched = await run({ ...campaign, scan_code: second });
  assert.deepEqual(switched.pending_plan_sim, summary);
  assert.equal(switched.depth_scan[0].value, 0.68);
  assert.ok(Math.abs(switched.depth_scan.find(({ value }: { value: number }) => value === 0.56).incr_profit_mean - summary.incr_profit_mean) < 1e-8);

  const sharedPrices = await run({ ...campaign, product_prices: [prices[0], { ...prices[1], pricing: prices[0].pricing }] });
  const oldPlan = simulate({ ...defaultPlan, ...prices[0].pricing, plan_id, plan_name, scope: `${first}、${second}` })!;
  assert.equal(sharedPrices.pending_plan_sim.incr_profit_mean, oldPlan.pending_plan_sim.incr_profit_mean);
  assert.notEqual(sharedPrices.pending_plan_sim.incr_profit_mean, summary.incr_profit_mean);

  const withoutFee = await run({ ...campaign, fixed_cost: 0 });
  assert.ok(Math.abs(withoutFee.pending_plan_sim.incr_profit_mean - summary.incr_profit_mean - fixed_cost) < 1e-8);
  for (const body of [
    { ...campaign, scan_code: "9999999999" },
    { ...campaign, product_prices: [prices[0], prices[0]] },
    { ...campaign, product_prices: [{ ...prices[0], pricing: { std_price_ratio: null, peak_price_ratio: null } }] },
    { ...campaign, product_prices: [{ ...prices[0], code: "9999999999" }] },
  ]) {
    assert.equal((await simulateRequest(jsonRequest("simulate", body))).status, 400);
  }
});

test("P1 至 P4 使用报告原始结果，含利润区间、曲线及优惠提示", async () => {
  const expected = [
    { units: 2268, profit: 490503, low: 377332 },
    { units: 4610, profit: 936057, low: 710205 },
    { units: -227, profit: -42861, low: -72001 },
    { units: 3754, profit: 482540, low: 446159 },
  ];
  for (const [index, plan] of Object.values(reportPresets).entries()) {
    const response = await simulateRequest(jsonRequest("simulate", plan));
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.equal(result.source, "report");
    assert.equal(result.pending_plan_sim.start, plan.start);
    assert.equal(result.pending_plan_sim.end, plan.end);
    assert.equal(Math.round(result.pending_plan_sim.incr_units_mean), expected[index].units);
    assert.equal(Math.round(result.pending_plan_sim.incr_profit_mean), expected[index].profit);
    assert.equal(Math.round(result.pending_plan_sim.incr_profit_p10), expected[index].low);
    assert.equal(result.depth_scan.length, 11);
    assert.equal(result.depth_scan[0].scan, plan.plan_id === "P4" ? "x_price" : "peak_price_ratio");
  }
  const p4 = simulate(reportPresets.P4)!;
  assert.equal(p4.pending_plan_sim.n_units, 33);
  assert.equal(p4.pending_plan_extrapolation.length, 8);
});

test("未来同档活动可参照报告，改动优惠、费用或日期后走演示试算", () => {
  const future = { ...reportPresets.P4, start: "2027-07-28", end: "2027-07-28" };
  const result = simulate(future)!;
  assert.equal(result.source, "report");
  assert.equal(result.input.start, future.start);
  assert.equal(result.pending_plan_sim.start, reportPresets.P4.start);
  assert.equal(simulate({ ...future, x_price: 0.05 })!.source, "demo");
  assert.equal(simulate({ ...reportPresets.P1, fixed_cost: 100 })!.source, "demo");
  assert.equal(simulate({ ...reportPresets.P1, end: "2025-06-04" })!.source, "demo");
});

test("零超额力度无增量件数，固定投入仍从利润扣除", () => {
  const result = simulate(modelPlan)!.pending_plan_sim;
  assert.equal(result.incr_units_mean, 0);
  assert.equal(result.incr_units_p10, 0);
  assert.equal(result.incr_units_p90, 0);
  assert.equal(result.incr_profit_mean, -modelPlan.fixed_cost);
  assert.equal(result.p_profit_positive, 0);
});

test("业务口径只扫极限价，模型口径只扫超额直降", () => {
  const business = simulate({ ...defaultPlan, gift_ratio: 0.05 })!.depth_scan;
  assert.deepEqual(business.map(({ value }) => value), [0.75, 0.73, 0.71, 0.69, 0.67, 0.65, 0.63, 0.61, 0.59, 0.57, 0.55]);
  assert.ok(business.every((row) => row.scan === "peak_price_ratio" && row.implied_std_price_ratio === business[0].implied_std_price_ratio && row.avg_x_gift === business[0].avg_x_gift && row.fixed_cost === defaultPlan.fixed_cost));
  const model = simulate({ ...modelPlan, x_order: -0.02, x_gift: 0.03 })!.depth_scan;
  assert.deepEqual(model.map(({ value }) => value), Array.from({ length: 11 }, (_, i) => i / 40));
  assert.ok(model.every((row) => row.scan === "x_price" && Math.abs(row.avg_x_order + 0.02) < 1e-12 && Math.abs(row.avg_x_gift - 0.03) < 1e-12 && row.fixed_cost === modelPlan.fixed_cost));
});

test("按单元与变量提示外推，区间和利润分解与计算结果一致", () => {
  const regular = simulate(defaultPlan)!;
  const deep = simulate(deeperCouponPlan)!;
  const plan = deep.pending_plan_sim;
  assert.ok(plan.incr_units_mean > regular.pending_plan_sim.incr_units_mean);
  assert.ok(plan.incr_profit_mean < regular.pending_plan_sim.incr_profit_mean);
  assert.ok(plan.incr_profit_p10 < plan.incr_profit_mean && plan.incr_profit_mean < plan.incr_profit_p90);
  assert.ok(Math.abs(plan.volume_contrib - plan.price_giveaway_leak - plan.gift_leak - plan.extra_commission - plan.fixed_cost - plan.incr_profit_mean) < 1e-6);
  assert.ok(deep.pending_plan_extrapolation.some((row) => row.unit.startsWith("双抗精华") && row.variable === "x_order" && row.plan > row.hist_max));
  assert.equal(regular.pending_plan_extrapolation.length, 0);
});

test("拒绝无效或无法匹配的日期、倒挂价格和非法成本，支持带符号的模型口径", () => {
  for (const invalid of [
    null, { ...defaultPlan, peak_price_ratio: 0.91 }, { ...defaultPlan, fixed_cost: -1 },
    { ...defaultPlan, start: "2025-02-29" }, { ...defaultPlan, start: "2025-12-31" },
    { ...defaultPlan, end: "2030-04-10" }, { ...defaultPlan, gift_ratio: "0" },
  ]) assert.ok("error" in parsePlan(invalid));
  assert.deepEqual(parsePlan({ ...modelPlan, x_price: -0.05 }), { plan: { ...modelPlan, x_price: -0.05 } });
  assert.deepEqual(parsePlan({ ...defaultPlan, x_price: -0.05 }), { plan: defaultPlan });
});

test("未来活动使用可用的最近同期，保持活动天数", () => {
  assert.deepEqual(referenceWindow("2026-12-29", "2027-01-03"), { start: "2024-12-29", end: "2025-01-03" });
  assert.deepEqual(referenceWindow("2028-02-29", "2028-03-02"), { start: "2025-02-28", end: "2025-03-02" });
  assert.deepEqual(referenceWindow("2024-02-29", "2024-02-29"), { start: "2024-02-29", end: "2024-02-29" });
});

test("接口保留未来活动日期，并以往年同期走原有方案模拟", async () => {
  const future = { ...defaultPlan, start: "2027-06-12", end: "2027-06-20" };
  const response = await simulateRequest(jsonRequest("simulate", future));
  assert.equal(response.status, 200);
  const { input, ...analysis } = await response.json();
  assert.deepEqual(input, future);
  const historical = simulate(defaultPlan)!;
  assert.deepEqual(analysis.pending_plan_sim, historical.pending_plan_sim);
  assert.deepEqual(analysis.pending_plan_extrapolation, historical.pending_plan_extrapolation);
  assert.deepEqual(analysis.depth_scan, historical.depth_scan);
  const direct = simulate({ ...modelPlan, start: future.start, end: future.end })!;
  assert.deepEqual(direct.pending_plan_sim, simulate(modelPlan)!.pending_plan_sim);
});

test("导出 CSV 使用现有方案列、比例小数与空赠品字段", () => {
  const [header, row] = planCsv({ ...defaultPlan, plan_name: '方案 "A",618' }).slice(1).split("\r\n");
  assert.equal(header, "plan_id,plan_name,scope,start,end,std_price_ratio,peak_price_ratio,gift_ratio,x_price,x_order,x_gift,fixed_cost");
  assert.equal(row, '"D1","方案 ""A"",618","双抗精华","2025-06-12","2025-06-20",0.75,0.67,,,,,48000');
  assert.match(planCsv(modelPlan), /,,,,0,0,0,18000/);
});

test("方案接口验证输入并返回与正式输出对应的三类数据", async () => {
  const response = await simulateRequest(jsonRequest("simulate", defaultPlan));
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.pending_plan_sim.incr_profit_mean, simulate(defaultPlan)!.pending_plan_sim.incr_profit_mean);
  assert.equal(body.depth_scan.length, 11);
  assert.ok(Array.isArray(body.pending_plan_extrapolation));
  const request = (value: unknown) => simulateRequest(jsonRequest("simulate", value));
  assert.equal((await request({ ...defaultPlan, fixed_cost: -1 })).status, 400);
  assert.equal((await request({ ...defaultPlan, scope: "未知产品" })).status, 422);
});

test("推荐问题均返回对应主题和依据；支持主题追问与未识别问题", () => {
  for (const { id, question } of questions) {
    assert.equal(respond(question).topic, id);
    assert.ok(respond(question, id).source);
  }
  assert.equal(respond("为什么？", undefined, "checks").topic, "checks");
  assert.equal(respond("怎么看促销预测？").topic, "simulation");
  assert.equal(respond("今天杭州天气如何？").topic, null);
});

test("问答接口拒绝空问题和无效推荐项", async () => {
  const response = await chat(jsonRequest("chat", { message: "展开说说", previousTopic: "fit" }));
  assert.equal(response.status, 200);
  assert.equal((await response.json()).topic, "fit");
  for (const body of [{ message: "   " }, { message: "你好", questionId: "missing" }, { message: "字".repeat(301) }]) {
    assert.equal((await chat(jsonRequest("chat", body))).status, 400);
  }
});
