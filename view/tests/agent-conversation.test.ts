import assert from "node:assert/strict";
import { test } from "node:test";
import { nextAgentStep, suggestedQuestions } from "../lib/agent-conversation";
import { SKUS } from "../lib/margin/examples";

test("推荐问题进入各自的对话，信息齐全可直接测算", () => {
  const flows = suggestedQuestions.map(({ text, topic }) => nextAgentStep(text, SKUS, undefined, topic));
  assert.deepEqual(flows.map((step) => step.kind), ["clarify", "clarify", "simulation"]);
  const result = nextAgentStep("天猫双抗精华预计卖 3,000 件，目标净利率 20.5%", SKUS);
  assert.equal(result.kind, "calculate");
  assert.deepEqual(result.draft, { mode: "margin", skuId: SKUS[0].id, quantity: 3000, rate: 20.5 });
});

test("逐轮补充参数，追问只修改提到的值", () => {
  const first = nextAgentStep("反推达标所需销量", SKUS);
  assert.equal(first.kind, "clarify");
  const second = nextAgentStep("双抗精华 30ml", SKUS, first.draft);
  assert.equal(second.kind, "clarify");
  const third = nextAgentStep("600", SKUS, second.draft);
  assert.equal(third.kind, "clarify");
  const result = nextAgentStep("30％", SKUS, third.draft);
  assert.equal(result.kind, "calculate");
  const follow = nextAgentStep("如果净利率改成 25% 呢？", SKUS, result.draft);
  assert.equal(follow.kind, "calculate");
  assert.deepEqual(follow.draft, { ...result.draft, rate: 25 });
  assert.equal(nextAgentStep("换个话题，红宝石精华 618 的方案呢？", SKUS, follow.draft).kind, "simulation");
  assert.equal(nextAgentStep("你好", SKUS, follow.draft).kind, "text");
});

test("同名不同规格必须选 SKU，非法销量重新询问", () => {
  const first = nextAgentStep("双抗精华，销量 0 件，目标净利率 30%", SKUS);
  assert.equal(first.kind, "clarify");
  assert.equal(first.skuOptions?.length, 2);
  const second = nextAgentStep("双抗精华 50ml（京东）", SKUS, first.draft, undefined, SKUS[3].id);
  assert.equal(second.kind, "clarify");
  assert.equal(second.draft.quantity, undefined);
  const result = nextAgentStep("1万件", SKUS, second.draft);
  assert.equal(result.kind, "calculate");
  assert.equal(result.draft.skuId, SKUS[3].id);
  assert.equal(result.draft.quantity, 10000);
});
