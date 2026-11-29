import assert from "node:assert/strict";
import { test } from "node:test";
import { GUIDELINES, OUTPUT_SCHEMA, SMOKE_INPUT, prepareInput, resolveOutputJudge } from "../src/extension.ts";
import { harness } from "./helpers.ts";

test("registers a direct tool with proactive guidance and an opt-in output hook, without model switching", () => {
  const h = harness();
  assert.equal(h.tools.size, 1);
  assert.deepEqual([...h.tools.keys()], ["decide"]);
  assert.deepEqual([...h.commands.keys()], ["decisions"]);
  const tool = h.tools.get("decide");
  assert.equal(tool.label, "Decide");
  assert.deepEqual(tool.promptGuidelines, GUIDELINES);
  assert.match(tool.promptGuidelines.join("\n"), /Proactively use decide without asking/);
  assert.match(tool.promptGuidelines.join("\n"), /not a general-purpose subagent/);
  assert.match(tool.promptGuidelines.join("\n"), /before any external or consequential action/);
  assert.match(tool.promptGuidelines.join("\n"), /decision checkpoint, not authorization/);
  assert.equal(tool.defaultActive, undefined);
  assert.equal(tool.exposure, "direct");
  assert.deepEqual(tool.outputSchema, OUTPUT_SCHEMA);
  assert.equal(tool.annotations.idempotentHint, true);
  assert.match(tool.promptGuidelines.join("\n"), /tools\.decide inside a codemode script/);
  assert.deepEqual([...h.handlers.keys()], ["session_start", "session_tree", "session_shutdown", "tool_result"]);
});

test("only a JSON boolean enables the output judge; a string is a config error, not \"true\"", () => {
  const config = { provider: "local" as const, baseUrl: "http://127.0.0.1:6656/v1", model: "test-model" };
  assert.equal(resolveOutputJudge({}, { ...config, outputJudge: true }), "1");
  assert.equal(resolveOutputJudge({}, { ...config, outputJudge: false }), "0");
  assert.equal(resolveOutputJudge({}, config), "0");
  assert.equal(resolveOutputJudge({ DECISIONS_OUTPUT_JUDGE: "1" }, { ...config, outputJudge: false }), "1");
  assert.throws(() => resolveOutputJudge({}, { ...config, outputJudge: "false" as any }), /must be a boolean/);
});

test("normalizes JSON object state for codemode-friendly calls", () => {
  const questions = SMOKE_INPUT.questions;
  assert.deepEqual(prepareInput({ state: { issue: 42, labels: ["bug", "unknown"] }, questions }), {
    state: '{"issue":42,"labels":["bug","unknown"]}', questions,
  });
  assert.equal(prepareInput(SMOKE_INPUT), SMOKE_INPUT);
});

test("on/off preserves unrelated tools and guards programmatic calls; status is honest before use", async () => {
  const h = harness();
  const command = h.commands.get("decisions");
  await command.handler("status", h.ctx);
  assert.match(h.notices.at(-1)!, /Not called yet; connection is not checked/);
  await command.handler("off", h.ctx);
  assert.deepEqual(h.api.getActiveTools(), ["read", "bash"]);
  await assert.rejects(h.tools.get("decide").execute("id", SMOKE_INPUT, undefined, undefined, h.ctx), /disabled/);
  await command.handler("on", h.ctx);
  await command.handler("on", h.ctx);
  assert.deepEqual(h.api.getActiveTools(), ["read", "bash", "decide"]);
  await command.handler("invalid", h.ctx);
  assert.match(h.notices.at(-1)!, /Usage:/);
});

test("returns visible tool data, raw details and zero-cost local usage; exposes errors", async () => {
  const original = globalThis.fetch;
  const raw = {
    model: "Julia-1-BF16", answers: { team: { type: "choice", choice: "billing", probabilities: { billing: 0.9, shipping: 0.05, access: 0.05 }, confidence: 0.85 } },
    usage: { input_tokens: 24, output_tokens: 0 },
  };
  try {
    globalThis.fetch = async () => Response.json(raw);
    const h = harness();
    const result = await h.tools.get("decide").execute("id", SMOKE_INPUT, undefined, undefined, h.ctx);
    assert.equal(result.details.answers.team.choice, "billing");
    assert.deepEqual(result.structuredContent, result.details);
    assert.match(result.content[0].text, /Advisory model decisions/);
    assert.equal(result.usage.totalTokens, 24);
    assert.equal(result.usage.cost.total, 0);
    await h.commands.get("decisions").handler("status", h.ctx);
    assert.match(h.notices.at(-1)!, /Successful tool calls: 1; errors: 0/);
    await h.commands.get("decisions").handler("check", h.ctx);
    assert.match(h.notices.at(-1)!, /Synthetic billing test: passed/);

    globalThis.fetch = async () => { throw new Error("offline"); };
    const broken = harness();
    await assert.rejects(broken.tools.get("decide").execute("id", SMOKE_INPUT, undefined, undefined, broken.ctx), /Use the main model/);
    await broken.commands.get("decisions").handler("status", broken.ctx);
    assert.match(broken.notices.at(-1)!, /errors: 1/);
  } finally {
    globalThis.fetch = original;
  }
});

test("a missing config file loads on local defaults and says so once, with the path", async () => {
  const h = harness(false, false); // no config.json in a fresh agent dir
  await h.handlers.get("session_start")({}, h.ctx);
  await h.handlers.get("session_start")({}, h.ctx); // Re-navigating a branch must not repeat it.
  const missing = h.notices.filter((notice) => notice.includes("No pi-decisions config at"));
  assert.equal(missing.length, 1);
  assert.match(missing[0]!, /extensions[/\\]pi-decisions[/\\]config\.json/);
  assert.match(missing[0]!, /built-in local defaults/);
  assert.equal(h.tools.size, 1);
});
