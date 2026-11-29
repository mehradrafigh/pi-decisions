import assert from "node:assert/strict";
import { test } from "node:test";
import { OUTPUT_QUESTIONS, modelVerdict, outputNotice, prepareOutput, redactEvidence, type OutputEvent } from "../src/output.ts";
import { harness } from "./helpers.ts";
import { withLocalUsage } from "../src/usage.ts";

const event = (text: string, extra: Partial<OutputEvent> = {}): OutputEvent => ({ toolName: "bash", toolCallId: "call-123", isError: false, content: [{ type: "text", text }], ...extra });
const semantic = event("Error: the inference backend is warming up; the request could not complete.");
function response(choice = "transient_service") {
  const criteria = OUTPUT_QUESTIONS.failure;
  if (criteria.type !== "choice") throw new Error("Bad test setup");
  return {
    model: "Julia-1-BF16",
    answers: { failure: { type: "choice", choice, probabilities: Object.fromEntries(Object.keys(criteria.criteria).map((key) => [key, key === choice ? 1 : 0])), confidence: 1 } },
    usage: { input_tokens: 35, output_tokens: 0 },
  };
}

test("only relevant top-level tool results are eligible, including failed CI fetched successfully", () => {
  assert.equal(prepareOutput(event("42 tests passed, 0 failed, no errors")), undefined);
  assert.equal(prepareOutput(event("HTTP 503", { toolName: "read" })), undefined);
  assert.equal(prepareOutput(event("HTTP 503", { toolName: "decide" })), undefined);
  assert.equal(prepareOutput(event("failure", { toolName: "codemode", input: { code: "return await tools.decide(input)" } })), undefined);
  assert.equal(prepareOutput(event("HTTP 503", { parentToolCallId: "outer" })), undefined);
  assert.equal(prepareOutput(event("", { isError: true })), undefined);
  assert.ok(prepareOutput(event("Process stopped", { details: { exitCode: 1 } })));
  assert.ok(prepareOutput(event('{"conclusion":"failure","job":"integration"}', { toolName: "codemode" })));
  assert.ok(prepareOutput(event("CI job failed: HTTP 503 Service Unavailable", { details: { exitCode: 0 } })));
});

test("explicit signals use deterministic rules; mixed failures and HTTP 429 do not imply retryability", () => {
  const fixtures = [
    ["SAP AI Core HTTP 503 Service Unavailable", "transient_service"],
    ["HTTP/1.1 502 Bad Gateway", "transient_service"],
    ['{"status":504,"message":"gateway timeout"}', "transient_service"],
    ["HTTP 401 invalid client credentials", "authentication"],
    ["HTTP 403 Forbidden", "authentication"],
    ["EACCES: permission denied", "authentication"],
    ["HTTP 404 deployment not found", "configuration"],
    ["Error MODULE_NOT_FOUND", "configuration"],
    ["error TS2322: invalid type", "code_failure"],
    ["AssertionError: expected 5, got 6", "code_failure"],
    ["Job A failed: HTTP 503\nJob B failed: AssertionError", "unknown"],
    ["HTTP 429 quota exhausted", "unknown"],
  ];
  for (const [log, category] of fixtures) assert.equal(prepareOutput(event(log))?.ruleCategory, category, log);
});

test("evidence is bounded, marked incomplete, focused on errors, and best-effort redacted", () => {
  const log = `start\n${"ordinary output\n".repeat(900)}\nHTTP 503 Service Unavailable\n${"tail\n".repeat(900)}`;
  const prepared = prepareOutput(event(log))!;
  assert.ok(prepared.truncated);
  assert.ok(Buffer.byteLength(prepared.input.state) <= 6000);
  assert.match(prepared.input.state, /HTTP 503/);
  assert.equal(prepared.ruleCategory, "unknown");
  assert.match(outputNotice({ category: "unknown", method: "rules" }, prepared), /truncated/);
  const secretLog = 'Error calling backend. Authorization: Bearer secret-bearer\n{"password":"very-secret"}\nclient_secret=hidden';
  const clean = prepareOutput(event(secretLog))!;
  assert.equal(clean.redacted, true);
  assert.doesNotMatch(clean.input.state, /secret-bearer|very-secret|hidden/);
  assert.equal(redactEvidence("-----BEGIN RSA PRIVATE KEY-----\nsecret\n-----END RSA PRIVATE KEY-----"), "[REDACTED PRIVATE KEY]");
  assert.match(secretLog, /very-secret/); // Original input/result is never mutated.
});

test("UTF-8 excerpts respect byte bounds", () => {
  const prepared = prepareOutput(event("Error\n" + "😀你好\n".repeat(4000)))!;
  assert.ok(prepared.truncated);
  assert.ok(Buffer.byteLength(prepared.input.state) <= 6000);
  assert.equal(prepared.input.state.isWellFormed(), true);
});

test("model output is constrained to the policy categories and the notice never authorizes a rerun", () => {
  const verdict = modelVerdict({ ...response(), elapsedMs: 12 } as any);
  assert.equal(verdict.method, "model");
  assert.match(outputNotice(verdict, prepareOutput(semantic)!), /separately authorized and safe/);
  assert.match(outputNotice(verdict, prepareOutput(semantic)!), /not authorization/);
  assert.throws(() => modelVerdict({ ...response("execute_command"), elapsedMs: 1 } as any));
});

test("judge is opt-in; controls and master off prevent automatic requests", async () => {
  const original = globalThis.fetch;
  let requests = 0;
  try {
    globalThis.fetch = async () => { requests++; return Response.json(response()); };
    const h = harness();
    assert.equal(await h.handlers.get("tool_result")(semantic, h.ctx), undefined);
    await h.commands.get("decisions").handler("output on", h.ctx);
    assert.ok(await h.handlers.get("tool_result")(semantic, h.ctx));
    assert.equal(requests, 1);
    await h.commands.get("decisions").handler("off", h.ctx);
    assert.equal(await h.handlers.get("tool_result")(semantic, h.ctx), undefined);
    await h.commands.get("decisions").handler("on", h.ctx);
    await h.commands.get("decisions").handler("output off", h.ctx);
    assert.equal(await h.handlers.get("tool_result")(semantic, h.ctx), undefined);
    assert.equal(requests, 1);
  } finally { globalThis.fetch = original; }
});

test("automatic rules preserve output contracts and journal metadata without model requests", async () => {
  const original = globalThis.fetch;
  try {
    globalThis.fetch = async () => { throw new Error("rules must not call the decision model"); };
    const h = harness(true);
    const input = { ...event("AI Core returned HTTP 503 Service Unavailable", { isError: true }), structuredContent: { ok: false }, details: { exitCode: 1 } };
    const patch = await h.handlers.get("tool_result")(input, h.ctx);
    assert.deepEqual(patch.content.slice(0, -1), input.content);
    assert.equal(patch.structuredContent, input.structuredContent);
    assert.equal(Object.hasOwn(patch, "isError"), false);
    assert.equal(Object.hasOwn(patch, "details"), false);
    assert.equal(Object.hasOwn(patch, "usage"), false);
    assert.match(patch.content.at(-1).text, /transient_service \(rules/);
    assert.equal(h.getBranch()[0].data.category, "transient_service");
    assert.equal(h.getBranch()[0].data.toolCallId, "call-123");
    assert.equal(h.getBranch()[0].data.answers, undefined);
    assert.doesNotMatch(JSON.stringify(h.getBranch()), /Service Unavailable/);
    assert.equal(h.messages.length, 0);
  } finally { globalThis.fetch = original; }
});

test("automatic model requests send evidence only and add usage rather than replacing prior cost", async () => {
  const original = globalThis.fetch;
  try {
    globalThis.fetch = async (_url, init) => {
      const body = JSON.parse(init?.body as string);
      assert.deepEqual(body.questions, OUTPUT_QUESTIONS);
      assert.doesNotMatch(JSON.stringify(body), /DO_NOT_SEND|private-cwd/);
      return Response.json(response());
    };
    const h = harness(true);
    h.ctx.cwd = "/private-cwd";
    const prior = { input: 10, output: 5, cacheRead: 3, cacheWrite: 2, totalTokens: 20, cost: { input: 1, output: 2, cacheRead: 3, cacheWrite: 4, total: 10 } };
    const patch = await h.handlers.get("tool_result")({ ...semantic, input: { command: "DO_NOT_SEND" }, usage: prior }, h.ctx);
    assert.equal(patch.usage.input, 45);
    assert.equal(patch.usage.totalTokens, 55);
    assert.deepEqual(patch.usage.cost, prior.cost);
    assert.equal(prior.input, 10);
    assert.equal(h.getBranch()[0].data.method, "model");
    assert.equal(h.getBranch()[0].data.inputTokens, 35);
    assert.deepEqual(withLocalUsage(35), { input: 35, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 35, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } });
  } finally { globalThis.fetch = original; }
});

test("judge usage counts input and output tokens like the decide tool does", async () => {
  const original = globalThis.fetch;
  try {
    globalThis.fetch = async () => Response.json({ ...response(), usage: { input_tokens: 35, output_tokens: 12 } });
    const h = harness(true);
    const patch = await h.handlers.get("tool_result")(semantic, h.ctx);
    assert.equal(patch.usage.input, 47);
    assert.equal(patch.usage.totalTokens, 47);
    assert.equal(h.getBranch()[0].data.inputTokens, 47);
  } finally { globalThis.fetch = original; }
});

test("unavailable decision model gives bounded diagnostics and unknown advice, not an exception or retry", async () => {
  const original = globalThis.fetch;
  let requests = 0;
  try {
    globalThis.fetch = async () => { requests++; throw new Error("PRIVATE EXCEPTION"); };
    const h = harness(true);
    for (let i = 0; i < 2; i++) {
      const patch = await h.handlers.get("tool_result")(semantic, h.ctx);
      assert.match(patch.content.at(-1).text, /unknown \(unavailable/);
      assert.doesNotMatch(JSON.stringify(patch), /PRIVATE EXCEPTION/);
    }
    assert.equal(requests, 1); // The existing client cooldown applies.
    assert.equal(h.notices.length, 1);
    assert.equal(h.getBranch().length, 2);
    assert.equal(h.messages.length, 0);
  } finally { globalThis.fetch = original; }
});

test("cancellation, disabling and branch navigation discard in-flight judgments", async () => {
  const original = globalThis.fetch;
  try {
    for (const action of ["abort", "output off", "session_tree", "session_shutdown"]) {
      let started!: () => void;
      const ready = new Promise<void>((resolve) => { started = resolve; });
      globalThis.fetch = async (_url, init) => new Promise((_resolve, reject) => {
        init!.signal!.addEventListener("abort", () => reject(init!.signal!.reason), { once: true });
        started();
      });
      const h = harness(true);
      const controller = new AbortController();
      h.ctx.signal = controller.signal;
      const pending = h.handlers.get("tool_result")(semantic, h.ctx);
      await ready;
      if (action === "abort") controller.abort();
      else if (action === "output off") await h.commands.get("decisions").handler(action, h.ctx);
      else await h.handlers.get(action)({}, h.ctx);
      assert.equal(await pending, undefined);
      assert.equal(h.getBranch().length, 0);
    }
  } finally { globalThis.fetch = original; }
});

test("journal persistence failure cannot suppress a completed tool result", async () => {
  const h = harness(true);
  h.api.appendEntry = () => { throw new Error("disk unavailable"); };
  const patch = await h.handlers.get("tool_result")(event("HTTP 503"), h.ctx);
  assert.match(patch.content.at(-1).text, /transient_service/);
  await h.commands.get("decisions").handler("last", h.ctx);
  assert.match(h.notices.at(-1)!, /transient_service/); // Retained in memory, not falsely persisted.
});
