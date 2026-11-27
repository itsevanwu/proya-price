import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { Frac, fr } from "../lib/margin/fraction";
import { aggregate, ExclusionError } from "../lib/margin/cost";
import { comboPrice } from "../lib/margin/price";
import { profitMargin, requiredQuantity, wholeUnitsLabel } from "../lib/margin/curve";
import { computeSku } from "../lib/margin/compute";
import { enumerateCombos } from "../lib/margin/enumerate";
import { PlaySelection, PlaySpec, SkuInputs } from "../lib/margin/params";
import { PLAYS, SKUS, playById, playsByChannel } from "../lib/margin/examples";

function makeSku(overrides: Partial<SkuInputs> = {}): SkuInputs {
  return {
    id: "test-sku",
    name: "测试SKU",
    channel: "天猫",
    fixedCost: 10000,
    baseVar: 40,
    baselinePrice: 100,
    priceMin: 40,
    priceMax: 120,
    ...overrides,
  };
}

function giftPlay(threshold: number | null, g: number): PlaySelection {
  const spec: PlaySpec = {
    playId: "test-gift",
    name: "满赠",
    channel: "天猫",
    playType: "店铺满赠",
    group: "",
    costChannel: "gift_threshold",
    threshold,
    rebate: null,
    rate: null,
    fixedAmount: null,
    displayValue: null,
    defaultG: null,
    defaultA: null,
    defaultK: null,
    baseRef: "",
    ruleText: "",
    affectsVar: true,
    affectsFixed: false,
  };
  return { play: spec, g, a: null, k: null };
}

function influencerPlay(a: number, k: number): PlaySelection {
  const spec: PlaySpec = {
    playId: "test-influencer",
    name: "达播",
    channel: "天猫",
    playType: "达播",
    group: "",
    costChannel: "influencer",
    threshold: null,
    rebate: null,
    rate: null,
    fixedAmount: null,
    displayValue: null,
    defaultG: null,
    defaultA: null,
    defaultK: null,
    baseRef: "",
    ruleText: "",
    affectsVar: true,
    affectsFixed: true,
  };
  return { play: spec, g: null, a, k };
}

describe("Frac", () => {
  it("精确分数运算避免浮点误差", () => {
    assert.equal(fr(0.1).add(fr(0.2)).cmp(fr(0.3)), 0);
    assert.equal(new Frac(1n, 3n).fmt(), "0.333333");
    assert.equal(new Frac(30000n, 85n).ceil(), 353);
    assert.equal(new Frac(-7n, 2n).ceil(), -3);
    assert.equal(fr("41.667").fmt(), "41.667");
  });
});

describe("成本聚合（demo 锚点）", () => {
  it("满600赠140、g=10、p₀=100 → Δv=5/3≈1.67，v′=41.67", () => {
    const sku = makeSku();
    const result = aggregate(sku, [giftPlay(600, 10)]);
    assert.equal(result.variable.sub(new Frac(125n, 3n)).isZero(), true); // 40 + 5/3 = 125/3
    assert.equal(result.variable.fmt(), "41.6667");
    assert.equal(result.fixed.cmp(fr(10000)) === 0, true);
  });

  it("达播 a=5%、K=100000、v=40、FC=10000 → v′=45、F=110000", () => {
    const sku = makeSku();
    const result = aggregate(sku, [influencerPlay(0.05, 100000)]);
    assert.equal(result.variable.cmp(fr(45)) === 0, true);
    assert.equal(result.fixed.cmp(fr(110000)) === 0, true);
  });

  it("同互斥组冲突抛 ExclusionError", () => {
    const sku = makeSku();
    const a = giftPlay(600, 10);
    a.play = { ...a.play, group: "满赠" };
    const b = giftPlay(599, 10);
    b.play = { ...b.play, playId: "test-gift-2", name: "产品赠品", group: "满赠" };
    assert.throws(() => aggregate(sku, [a, b]), ExclusionError);
  });

  it("g/a 未填按 0 计并警告", () => {
    const sku = makeSku();
    const sel = giftPlay(600, null as unknown as number);
    const result = aggregate(sku, [sel]);
    assert.equal(result.variable.cmp(fr(40)) === 0, true);
    assert.equal(result.warnings.some((w) => w.includes("g 未填写")), true);
  });
});

describe("等净利率曲线（demo 锚点）", () => {
  it("r=30%、p=100、F=10000、v′=125/3 → Q=352.94，最低整件 353", () => {
    const q = requiredQuantity(fr(0.3), fr(100), fr(10000), new Frac(125n, 3n))!;
    assert.equal(q.cmp(new Frac(6000n, 17n)) === 0, true); // 10000×3/85
    assert.equal(q.ceil(), 353);
    assert.equal(wholeUnitsLabel(q), "353");
    // 反算校验
    assert.equal(profitMargin(fr(100), q, fr(10000), new Frac(125n, 3n)).cmp(fr(0.3)) === 0, true);
  });

  it("达播：r=30%、p=100、F=110000、v′=45 → Q=4400", () => {
    const q = requiredQuantity(fr(0.3), fr(100), fr(110000), fr(45))!;
    assert.equal(q.ceil(), 4400);
  });

  it("分母≤0 → 无有限解", () => {
    assert.equal(requiredQuantity(fr(0.5), fr(100), fr(10000), fr(55)), null);
  });
});

describe("组合极限到手价", () => {
  it("满299减30：p₀=100 未达门槛不生效", () => {
    const sku = makeSku();
    const spec = playById("tm-03")!;
    const res = comboPrice(sku, [{ play: spec, g: null, a: null, k: null }]);
    assert.equal(res.price.cmp(fr(100)) === 0, true);
  });

  it("品类券减20：p₀=100 → p=80", () => {
    const sku = makeSku();
    const spec = playById("tm-04")!;
    const res = comboPrice(sku, [{ play: spec, g: null, a: null, k: null }]);
    assert.equal(res.price.cmp(fr(80)) === 0, true);
  });

  it("场域85折：p₀=100 → p=85", () => {
    const sku = makeSku();
    const spec = playById("tm-06")!;
    const res = comboPrice(sku, [{ play: spec, g: null, a: null, k: null }]);
    assert.equal(res.price.cmp(fr(85)) === 0, true);
  });

  it("红宝石 p₀=128 满足满299门槛不满足；锁权 g=4 → v′=60", () => {
    const sku = makeSku({ baseVar: 56, baselinePrice: 128 });
    const lock = playById("tm-05")!;
    const cost = aggregate(sku, [{ play: lock, g: 4, a: null, k: null }]);
    assert.equal(cost.variable.cmp(fr(60)) === 0, true);
  });
});

describe("computeSku 场景", () => {
  it("场景A：Q=500、v′=41.67、F=10000、p=100 → r≈15.8%", () => {
    const sku = makeSku();
    const result = computeSku(sku, [giftPlay(600, 10)], "A", 500, null);
    assert.equal(result.error, null);
    assert.ok(Math.abs(result.variable - 41.6667) < 0.0005);
    // r = 1 - 41.6667/100 - 10000/(100*500)
    assert.ok(result.modeA?.r != null);
    assert.ok(Math.abs(result.modeA.r - (1 - 0.416667 - 0.2)) < 0.00005);
    assert.equal(result.curves.length, 5);
    assert.ok(result.curves[2].points.length > 0);
  });

  it("场景B：r=30% → Q需最低整件 353", () => {
    const sku = makeSku();
    const result = computeSku(sku, [giftPlay(600, 10)], "B", null, 0.3);
    assert.equal(result.modeB!.qWhole, "353 件");
    assert.equal(result.modeB!.noSolution, false);
  });

  it("场景B 无解：r=50%、v′=55、p=100", () => {
    const sku = makeSku({ baseVar: 55 });
    const result = computeSku(sku, [], "B", null, 0.5);
    assert.equal(result.modeB!.noSolution, true);
    assert.equal(result.modeB!.qWhole, "无有限解");
  });
});

describe("推荐组合枚举", () => {
  it("天猫池：给销量+目标净利率，枚举含裸价并按 r 降序、达标在前", () => {
    const sku = SKUS.find((s) => s.id === "sku-antia30")!;
    const pool = playsByChannel("天猫");
    const result = enumerateCombos(sku, pool, "margin", {
      quantity: 3000,
      targetRate: 0.2,
    });
    assert.equal(result.poolSize, pool.length);
    assert.ok(result.combos.length > 5);
    assert.equal(result.combos[0].label, "无玩法（裸价 p₀）");
    // 裸价 r = 1 - 40/100 - 10000/300000 = 0.5667 → 达标
    assert.equal(result.combos[0].pass, true);
    // 达标组合排在前面
    const firstFail = result.combos.findIndex((c) => !c.pass);
    if (firstFail >= 0) {
      assert.equal(result.combos.slice(firstFail).every((c) => !c.pass), true);
    }
  });

  it("给净利率+目标销量：Q需 ≤ 目标 即达标", () => {
    const sku = SKUS.find((s) => s.id === "sku-antia30")!;
    const result = enumerateCombos(sku, playsByChannel("天猫"), "volume", {
      targetRate: 0.3,
      targetQuantity: 500,
    });
    for (const combo of result.combos) {
      if (combo.noSolution) {
        assert.equal(combo.pass, false);
      } else if (combo.pass) {
        assert.ok(combo.value! <= 500);
      }
    }
    // 裸价：Q需 = 10000/(70-40) = 334 → 达标
    const bare = result.combos.find((c) => c.label.startsWith("无玩法"))!;
    assert.equal(bare.value, 334);
    assert.equal(bare.pass, true);
  });

  it("互斥组约束：任一组合不含同组两条玩法", () => {
    const sku = SKUS.find((s) => s.id === "sku-antia30")!;
    const result = enumerateCombos(sku, playsByChannel("天猫"), "margin", {
      quantity: 2000,
      targetRate: 0.25,
    });
    const groups = new Map(PLAYS.map((p) => [p.playId, p.group]));
    for (const combo of result.combos) {
      const used = combo.playIds.map((id) => groups.get(id) ?? "").filter(Boolean);
      assert.equal(new Set(used).size, used.length);
    }
  });
});
