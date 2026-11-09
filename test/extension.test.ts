import assert from "node:assert/strict";
import { test } from "node:test";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import juliaExtension, { GUIDELINES, SMOKE_INPUT } from "../src/extension.ts";

function harness() {
  const tools = new Map<string, any>();
  const commands = new Map<string, any>();
  const handlers = new Map<string, any>();
  const notices: string[] = [];
  let active = ["read", "bash", "julia_decide"];
  const api = {
    registerTool: (tool: any) => tools.set(tool.name, tool),
    registerCommand: (name: string, command: any) => commands.set(name, command),
    on: (event: string, handler: any) => handlers.set(event, handler),
    getActiveTools: () => active,
    setActiveTools: (next: string[]) => { active = next; },
    sendMessage: (message: any) => notices.push(message.content),
  };
  const ctx: any = { hasUI: true, ui: { setStatus: () => {}, notify: (message: string) => notices.push(message) } };
  juliaExtension(api as unknown as ExtensionAPI);
  return { tools, commands, handlers, notices, api, ctx };
}

test("registers a direct tool with proactive guidance, no automatic inference hooks or model switching", () => {
  const h = harness();
  assert.equal(h.tools.size, 1);
  const tool = h.tools.get("julia_decide");
  assert.deepEqual(tool.promptGuidelines, GUIDELINES);
  assert.match(tool.promptGuidelines.join("\n"), /Proactively use julia_decide without asking/);
  assert.match(tool.promptGuidelines.join("\n"), /not a general-purpose subagent/);
  assert.equal(tool.defaultActive, undefined);
  assert.equal(tool.exposure, undefined); // Pi defaults to direct and active.
  assert.deepEqual([...h.handlers.keys()], ["session_start", "session_shutdown"]);
});

test("on/off preserves unrelated tools and guards programmatic calls; status is honest before use", async () => {
  const h = harness();
  const command = h.commands.get("julia");
  await command.handler("status", h.ctx);
  assert.match(h.notices.at(-1)!, /Not called yet; connection is not checked/);
  await command.handler("off", h.ctx);
  assert.deepEqual(h.api.getActiveTools(), ["read", "bash"]);
  await assert.rejects(h.tools.get("julia_decide").execute("id", SMOKE_INPUT, undefined, undefined, h.ctx), /disabled/);
  await command.handler("on", h.ctx);
  await command.handler("on", h.ctx);
  assert.deepEqual(h.api.getActiveTools(), ["read", "bash", "julia_decide"]);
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
    const result = await h.tools.get("julia_decide").execute("id", SMOKE_INPUT, undefined, undefined, h.ctx);
    assert.equal(result.details.answers.team.choice, "billing");
    assert.match(result.content[0].text, /Advisory model decisions/);
    assert.equal(result.usage.totalTokens, 24);
    assert.equal(result.usage.cost.total, 0);
    await h.commands.get("julia").handler("status", h.ctx);
    assert.match(h.notices.at(-1)!, /Successful tool calls: 1; errors: 0/);
    await h.commands.get("julia").handler("check", h.ctx);
    assert.match(h.notices.at(-1)!, /Synthetic billing test: passed/);

    globalThis.fetch = async () => { throw new Error("offline"); };
    const broken = harness();
    await assert.rejects(broken.tools.get("julia_decide").execute("id", SMOKE_INPUT, undefined, undefined, broken.ctx), /Use the main model/);
    await broken.commands.get("julia").handler("status", broken.ctx);
    assert.match(broken.notices.at(-1)!, /errors: 1/);
  } finally {
    globalThis.fetch = original;
  }
});
