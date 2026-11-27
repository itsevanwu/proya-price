import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { NextRequest } from "next/server";
import { POST as compute } from "../app/api/margin/compute/route";
import { POST as recommend } from "../app/api/margin/recommend/route";
import { convertRows } from "../lib/margin/import/convert";
import { recognizeWorkbook } from "../lib/margin/import/recognize";

function request(body: unknown) {
  return new NextRequest("http://localhost/api/margin", { method: "POST", body: JSON.stringify(body) });
}

test("Excel 校对后的同渠道玩法同时用于利润看板和两类推荐，空玩法池只计算裸价", async () => {
  const wb = recognizeWorkbook(new Uint8Array(readFileSync("public/samples/示例输入.xlsx")).buffer);
  const { skus, plays } = convertRows(wb.mechRows, wb.playRows);
  const [sku] = skus;
  const gift = plays.find((p) => p.channel === sku.channel && p.costChannel === "gift_threshold")!;
  const foreign = skus.find((s) => s.channel !== sku.channel)!;
  const board = await compute(request({
    skus: [sku, foreign], plays, selections: [{ playId: gift.playId, g: gift.defaultG }],
    mode: "A", quantity: 3000,
  }));
  assert.equal(board.status, 200);
  const { results } = await board.json();
  assert.equal(results[0].rows[0].playId, gift.playId);
  assert.equal(results[1].rows.length, 0);
  for (const params of [
    { mode: "margin", quantity: 3000, targetRate: 0.2 },
    { mode: "volume", targetQuantity: 600, rate: 0.3 },
  ]) {
    const response = await recommend(request({ sku, plays: [gift], ...params }));
    assert.equal(response.status, 200);
    const data = await response.json();
    assert.equal(data.poolSize, 1);
    assert.equal(data.totalEnumerated, 2);
    const chosen = data.combos.find((c: { playIds: string[] }) => c.playIds.includes(gift.playId));
    assert.equal(chosen.variable, results[0].variable);
    const baseline = await recommend(request({ sku, plays: [], ...params }));
    assert.equal((await baseline.json()).totalEnumerated, 1);
  }
});

test("利润接口拒绝无效商品、玩法和数量", async () => {
  assert.equal((await compute(request(null))).status, 400);
  assert.equal((await recommend(request(null))).status, 400);
  const wb = recognizeWorkbook(new Uint8Array(readFileSync("public/samples/示例输入.xlsx")).buffer);
  const { skus, plays } = convertRows(wb.mechRows, wb.playRows);
  assert.equal((await compute(request({ skus, plays, mode: "A", selections: [{ playId: "missing" }] }))).status, 400);
  assert.equal((await recommend(request({ sku: skus[0], mode: "volume", rate: 0.3, targetQuantity: -2 }))).status, 400);
});

test("零固定成本按原值导入，减至零元的券不会中断整池推荐", async () => {
  const wb = recognizeWorkbook(new Uint8Array(readFileSync("public/samples/示例输入.xlsx")).buffer);
  const { skus, plays } = convertRows([{ ...wb.mechRows[0], fixedCost: "0" }], wb.playRows);
  const sku = skus[0];
  assert.equal(sku.fixedCost, 0);
  const free = { ...plays[0], channel: sku.channel, costChannel: "price", threshold: null, rebate: null, rate: 1 };
  const board = await compute(request({ skus, plays: [free], selections: [{ playId: free.playId }], mode: "A", quantity: 3000 }));
  assert.match((await board.json()).results[0].error, /到手价为 0/);
  const agent = await recommend(request({ sku, plays: [free], mode: "margin", quantity: 3000, targetRate: 0.2 }));
  assert.equal((await agent.json()).combos[0].playIds.length, 0);
});
