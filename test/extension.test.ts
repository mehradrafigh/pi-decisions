import assert from "node:assert/strict";
import { test } from "node:test";
import { GUIDELINES, OUTPUT_SCHEMA, SMOKE_INPUT, prepareInput } from "../src/extension.ts";
import { harness } from "./helpers.ts";

test("registers a direct tool with proactive guidance and an opt-in output hook, without model switching", () => {
  const h = harness();
  assert.equal(h.tools.size, 1);
  assert.deepEqual([...h.tools.keys()], ["julia_ask"]);
  assert.deepEqual([...h.commands.keys()], ["julia"]);
  const tool = h.tools.get("julia_ask");
  assert.equal(tool.label, "Julia Ask");
  assert.deepEqual(tool.promptGuidelines, GUIDELINES);
  assert.match(tool.promptGuidelines.join("\n"), /Proactively use julia_ask without asking/);
  assert.match(tool.promptGuidelines.join("\n"), /not a general-purpose subagent/);
  assert.match(tool.promptGuidelines.join("\n"), /before any external or consequential action/);
  assert.match(tool.promptGuidelines.join("\n"), /decision checkpoint, not authorization/);
  assert.equal(tool.defaultActive, undefined);
  assert.equal(tool.exposure, "direct");
  assert.deepEqual(tool.outputSchema, OUTPUT_SCHEMA);
  assert.equal(tool.annotations.idempotentHint, true);
  assert.match(tool.promptGuidelines.join("\n"), /tools\.julia_ask inside a codemode script/);
  assert.deepEqual([...h.handlers.keys()], ["session_start", "session_tree", "session_shutdown", "tool_result"]);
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
  const command = h.commands.get("julia");
  await command.handler("status", h.ctx);
  assert.match(h.notices.at(-1)!, /Not called yet; connection is not checked/);
  await command.handler("off", h.ctx);
  assert.deepEqual(h.api.getActiveTools(), ["read", "bash"]);
  await assert.rejects(h.tools.get("julia_ask").execute("id", SMOKE_INPUT, undefined, undefined, h.ctx), /disabled/);
  await command.handler("on", h.ctx);
  await command.handler("on", h.ctx);
  assert.deepEqual(h.api.getActiveTools(), ["read", "bash", "julia_ask"]);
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
    const result = await h.tools.get("julia_ask").execute("id", SMOKE_INPUT, undefined, undefined, h.ctx);
    assert.equal(result.details.answers.team.choice, "billing");
    assert.deepEqual(result.structuredContent, result.details);
    assert.match(result.content[0].text, /Advisory model decisions/);
    assert.equal(result.usage.totalTokens, 24);
    assert.equal(result.usage.cost.total, 0);
    await h.commands.get("julia").handler("status", h.ctx);
    assert.match(h.notices.at(-1)!, /Successful tool calls: 1; errors: 0/);
    await h.commands.get("julia").handler("check", h.ctx);
    assert.match(h.notices.at(-1)!, /Synthetic billing test: passed/);

    globalThis.fetch = async () => { throw new Error("offline"); };
    const broken = harness();
    await assert.rejects(broken.tools.get("julia_ask").execute("id", SMOKE_INPUT, undefined, undefined, broken.ctx), /Use the main model/);
    await broken.commands.get("julia").handler("status", broken.ctx);
    assert.match(broken.notices.at(-1)!, /errors: 1/);
  } finally {
    globalThis.fetch = original;
  }
});
