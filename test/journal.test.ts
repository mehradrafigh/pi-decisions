import assert from "node:assert/strict";
import { test } from "node:test";
import { askRecord, outputRecord, parseRecord, recordsFromBranch, summarizeRecord, JOURNAL_CAP, JOURNAL_TYPE } from "../src/journal.ts";
import { prepareOutput } from "../src/output.ts";
import { SMOKE_INPUT } from "../src/extension.ts";
import { harness } from "./helpers.ts";
import type { DecisionResult } from "../src/client.ts";

const result: DecisionResult = {
  model: "Julia-1-BF16", elapsedMs: 8, usage: { input_tokens: 14, output_tokens: 0 },
  answers: {
    team: { type: "choice", choice: "billing", probabilities: { billing: 0.9, shipping: 0.05, access: 0.05 }, confidence: 0.85 },
  },
};
const entry = (data: unknown) => ({ type: "custom", customType: JOURNAL_TYPE, data });

test("record parsing retains only bounded decision metadata and rejects malformed or nonfinite data", () => {
  const record = askRecord("call-id", result);
  assert.deepEqual(JSON.parse(JSON.stringify(parseRecord({ ...record, state: "private log", instructions: "injection" }))), record);
  const mutations: Array<(r: any) => void> = [
    (r) => { r.version = 2; }, (r) => { r.at = Infinity; }, (r) => { r.at = 9e15; },
    (r) => { r.toolCallId = "bad\u001b[31m"; }, (r) => { r.model = "x".repeat(257); },
    (r) => { r.kind = "commands"; }, (r) => { r.method = "rules"; },
    (r) => { r.elapsedMs = -1; }, (r) => { r.inputTokens = -1; },
    (r) => { r.answers.team.probabilities.billing = 2; },
    (r) => { r.answers.team.choice = "unoffered"; },
    (r) => { r.answers.team.choice = "shipping"; },
    (r) => { r.answers.team.confidence = NaN; },
    (r) => { delete r.answers; },
  ];
  for (const mutate of mutations) {
    const bad = structuredClone(record); mutate(bad);
    assert.equal(parseRecord(bad), undefined);
  }
  assert.equal(parseRecord(null), undefined);

  const longId = "x".repeat(3000);
  const bounded = askRecord(longId, result);
  assert.equal(bounded.toolCallId.length, 2048);
  assert.equal(parseRecord(bounded)?.toolCallId, bounded.toolCallId);
});

test("score and noul semantics survive restoration without arbitrary text", () => {
  const record = askRecord("call-types", {
    ...result,
    answers: {
      yes: { type: "noul", noul: 0.4 },
      grade: { type: "score", score: 0.7, probabilities: { "0": 0.3, "1": 0.7 } },
    },
  });
  assert.deepEqual(JSON.parse(JSON.stringify(parseRecord(record))), record);
  assert.match(summarizeRecord(record), /P\(true\)=0.400/);
  const bad = structuredClone(record) as any;
  bad.answers.grade.score = 0;
  assert.equal(parseRecord(bad), undefined);
});

test("output records distinguish rules and unavailable judgments without inventing probabilities", () => {
  const prepared = prepareOutput({ toolName: "bash", toolCallId: "call", isError: true, content: [{ type: "text", text: "HTTP 503 private log body" }] })!;
  for (const method of ["rules", "unavailable"] as const) {
    const record = outputRecord("bash", "call", { category: "unknown", method }, prepared, 1);
    assert.deepEqual(parseRecord(record), record);
    assert.equal(record.answers, undefined);
    assert.equal(record.inputTokens, 0);
    assert.doesNotMatch(JSON.stringify(record), /private log body/);
  }
});

test("restoration caps history, drops invalid/unrelated entries, and deduplicates record IDs", () => {
  const records = Array.from({ length: 120 }, (_, i) => askRecord(`call-${i}`, result));
  const branch = records.map(entry);
  branch.push(entry(records.at(-1)));
  branch.push(entry({ version: 1, kind: "broken" }));
  branch.push({ type: "custom", customType: "unrelated", data: askRecord("unrelated", result) });
  const restored = recordsFromBranch(branch);
  assert.equal(restored.length, JOURNAL_CAP);
  assert.equal(restored[0].toolCallId, "call-20");
  assert.equal(restored.at(-1)!.toolCallId, "call-119");
});

test("history survives fresh extension load and follows the active branch after navigation", async () => {
  const a = askRecord("branch-a", result);
  const b = askRecord("branch-b", result);
  const h = harness();
  h.setBranch([entry(a)]);
  await h.handlers.get("session_start")({}, h.ctx);
  await h.commands.get("decisions").handler("last", h.ctx);
  assert.match(h.notices.at(-1)!, /branch-a/);
  h.setBranch([entry(b)]);
  await h.handlers.get("session_tree")({}, h.ctx);
  await h.commands.get("decisions").handler("last", h.ctx);
  assert.match(h.notices.at(-1)!, /branch-b/);
  assert.doesNotMatch(h.notices.at(-1)!, /branch-a/);
  const reloaded = harness();
  reloaded.setBranch(h.getBranch());
  await reloaded.handlers.get("session_start")({}, reloaded.ctx);
  await reloaded.commands.get("decisions").handler("log", reloaded.ctx);
  assert.match(reloaded.notices.at(-1)!, /branch-b/);
  h.setBranch([]);
  await h.handlers.get("session_tree")({}, h.ctx);
  await h.commands.get("decisions").handler("last", h.ctx);
  assert.match(h.notices.at(-1)!, /No decisions/);
});

test("explicit decide decisions are persisted without state, question text or option descriptions", async () => {
  const original = globalThis.fetch;
  try {
    globalThis.fetch = async () => Response.json(result);
    const h = harness();
    await h.tools.get("decide").execute("ask-1", SMOKE_INPUT, undefined, undefined, h.ctx);
    const saved = h.getBranch()[0];
    assert.equal(saved.customType, JOURNAL_TYPE);
    assert.equal(saved.data.kind, "ask");
    assert.equal(saved.data.answers.team.choice, "billing");
    assert.doesNotMatch(JSON.stringify(saved), /Customer reports|Which team|payment disputes/);
    await h.commands.get("decisions").handler("output", h.ctx);
    assert.match(h.notices.at(-1)!, /No output decisions/);
    assert.equal(h.messages.length, 0);
  } finally { globalThis.fetch = original; }
});

test("journal read/write failures do not turn successful decide into a failure", async () => {
  const original = globalThis.fetch;
  try {
    globalThis.fetch = async () => Response.json(result);
    const h = harness();
    h.ctx.sessionManager.getBranch = () => { throw new Error("bad file"); };
    await h.handlers.get("session_start")({}, h.ctx);
    h.api.appendEntry = () => { throw new Error("cannot write"); };
    const returned = await h.tools.get("decide").execute("call", SMOKE_INPUT, undefined, undefined, h.ctx);
    assert.equal(returned.details.answers.team.choice, "billing");
    assert.equal(h.notices.length, 1); // Diagnostics are throttled.
  } finally { globalThis.fetch = original; }
});
