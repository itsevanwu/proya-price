import assert from "node:assert/strict";
import { test } from "node:test";
import { POST as chat } from "../app/api/chat/route";
import { POST as simulateRequest } from "../app/api/simulate/route";
import { questions, respond } from "../lib/assistant";
import { getPerformance, units } from "../lib/demo-data";
import { defaultInput, initialSimulation, parseScenarioInput, scenarios, simulate } from "../lib/simulation";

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

test("0 点常态基准不产生额外销量、佣金或利润", () => {
  for (const scenario of scenarios) {
    const result = simulate(scenario, { scenarioId: scenario.id, price: 0, coupon: 0, gift: 0 });
    assert.equal(result.extraUnits, 0);
    assert.equal(result.units, result.baseline.units);
    assert.equal(result.averagePrice, result.baseline.averagePrice);
    assert.equal(result.profit, 0);
    assert.ok(result.parts.every(({ value }) => value === 0));
  }
});

test("加码档增加销量但减少利润，且触发外推提示", () => {
  const result = simulate(scenarios[0], { ...defaultInput, price: 13, coupon: 7, gift: 4 });
  assert.ok(result.extraUnits > initialSimulation.extraUnits);
  assert.ok(result.profit < initialSimulation.profit);
  assert.equal(result.outsideHistory, true);
  assert.equal(result.parts.reduce((sum, part) => sum + part.value, 0), result.profit);
  assert.equal(result.curve.find((point) => point.depth === result.totalDepth)?.profit, result.profit);
});

test("模拟参数拒绝错误类型、极值与未知活动", () => {
  for (const invalid of [
    null, { ...defaultInput, scenarioId: "unknown" }, { ...defaultInput, price: 21 },
    { ...defaultInput, coupon: -1 }, { ...defaultInput, gift: Infinity }, { ...defaultInput, gift: "3" },
  ]) assert.equal(parseScenarioInput(invalid), null);
  assert.deepEqual(parseScenarioInput(defaultInput), defaultInput);
});

test("模拟接口返回结果并拒绝非法请求", async () => {
  const response = await simulateRequest(jsonRequest("simulate", defaultInput));
  assert.equal(response.status, 200);
  assert.equal((await response.json()).profit, initialSimulation.profit);
  const bad = await simulateRequest(jsonRequest("simulate", { ...defaultInput, price: -3 }));
  assert.equal(bad.status, 400);
});

test("推荐问题均返回对应主题和依据；支持主题追问与未识别问题", () => {
  for (const { id, question } of questions) {
    assert.equal(respond(question).topic, id);
    assert.ok(respond(question, id).source);
  }
  assert.equal(respond("为什么？", undefined, "checks").topic, "checks");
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
