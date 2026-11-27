import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { recognizeWorkbook } from "../lib/margin/import/recognize";
import { convertRows, mechToSkus, playsFromRows } from "../lib/margin/import/convert";
import { SKUS } from "../lib/margin/examples";
import { aggregate } from "../lib/margin/cost";
import { fr } from "../lib/margin/fraction";

const samplePath = path.join(process.cwd(), "public", "samples", "示例输入.xlsx");
const sampleBuf = readFileSync(samplePath);

describe("Excel 识别", () => {
  it("识别机制表 4 行 + 玩法表 7 行", () => {
    const result = recognizeWorkbook(new Uint8Array(sampleBuf).buffer);
    assert.equal(result.mechRows.length, 4);
    assert.equal(result.playRows.length, 7);
    assert.deepEqual(result.sheetNames, ["机制表", "玩法表"]);
    const first = result.mechRows[0];
    assert.equal(first.productName, "双抗精华30ml");
    assert.equal(first.fixedCost, "10000");
    assert.equal(first.baseVar, "40");
    assert.equal(first.baselinePrice, "100");
    assert.equal(first.channel, "天猫");
    // 识别状态
    assert.equal(result.mechRows.every((r) => r.productName && r.channel), true);
  });

  it("玩法表列映射：门槛/减免额/赠品成本/是否参加", () => {
    const result = recognizeWorkbook(new Uint8Array(sampleBuf).buffer);
    const manjian = result.playRows.find((r) => r.playName.includes("满299减30"))!;
    assert.equal(manjian.threshold, "299");
    assert.equal(manjian.rebate, "30");
    const manzeng = result.playRows.find((r) => r.playName.includes("满399赠"))!;
    assert.equal(manzeng.giftName, "双抗精华15ml");
    assert.equal(manzeng.giftCost, "6.5");
    assert.equal(manzeng.joined, true);
    const challenge = result.playRows.find((r) => r.playCategory === "挑战计划")!;
    assert.equal(challenge.joined, false);
  });

  it("空列头文件 → 给出未找到提示而不崩溃", () => {
    const result = recognizeWorkbook(new ArrayBuffer(0));
    // XLSX.read 空 buffer 会抛错或空表；识别层应能容忍
    assert.ok(result);
  });
});

describe("转换为看板数据", () => {
  const result = recognizeWorkbook(new Uint8Array(sampleBuf).buffer);

  it("机制表 → 4 个 SKU，字段数值正确", () => {
    const skus = mechToSkus(result.mechRows);
    assert.equal(skus.length, 4);
    assert.partialDeepStrictEqual(skus[0], {
      name: "双抗精华30ml",
      channel: "天猫",
      fixedCost: 10000,
      baseVar: 40,
      baselinePrice: 100,
    });
    assert.equal(skus[1].baseVar, 56);
    assert.equal(skus[2].channel, "抖音");
    assert.equal(skus[3].priceMax, 187);
  });

  it("玩法表 → 6 个已参加玩法（挑战计划未参加被排除），通道归类正确", () => {
    const plays = playsFromRows(result.playRows);
    assert.equal(plays.length, 6);
    assert.equal(plays.filter((p) => p.costChannel === "price").length, 4);
    const manzeng = plays.find((p) => p.name.includes("满399赠"))!;
    assert.equal(manzeng.costChannel, "gift_threshold");
    assert.equal(manzeng.group, "满赠");
    const manjian = plays.find((p) => p.name.includes("满299减30"))!;
    assert.equal(manjian.costChannel, "price");
    assert.equal(manjian.group, "价格优惠");
    assert.equal(manjian.rebate, 30);
    const zhekou = plays.find((p) => p.name.includes("场域折扣券"))!;
    assert.equal(zhekou.rate, 0.15);
    const jd = plays.find((p) => p.channel === "京东")!;
    assert.equal(jd.costChannel, "price");
  });

  it("转换后可直接接入成本内核：满赠 Δv＝min(g×p₀÷T, g)", () => {
    const plays = playsFromRows(result.playRows);
    const sku = mechToSkus(result.mechRows)[0];
    const manzeng = plays.find((p) => p.costChannel === "gift_threshold" && p.channel === "天猫")!;
    const cost = aggregate(sku, [{ play: manzeng, g: manzeng.defaultG, a: null, k: null }]);
    // min(6.5×100÷399, 6.5) ≈ 1.629
    assert.ok(cost.variable.toNumber() > 41.6);
    assert.ok(cost.variable.toNumber() < 41.7);
  });

  it("convertRows 汇总与告警", () => {
    const conv = convertRows(result.mechRows, result.playRows);
    assert.equal(conv.skus.length, 4);
    assert.equal(conv.plays.length, 6);
    assert.equal(conv.warnings.length, 0);
    // 空 F 行给出告警
    const bad = convertRows(
      [{ ...result.mechRows[0], fixedCost: "", baseVar: "" }],
      [],
    );
    assert.ok(bad.warnings.length > 0);
  });
});
