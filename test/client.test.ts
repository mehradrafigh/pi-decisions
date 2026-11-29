import assert from "node:assert/strict";
import { test } from "node:test";
import { DecisionClient, LIMITS, createProvider, parseResult, readConfig as loadConfig, validateInput, type ConfigFile, type DecisionInput } from "../src/client.ts";

const input: DecisionInput = {
  state: "Build fails with MODULE_NOT_FOUND.",
  questions: {
    cause: { type: "choice", instructions: "Classify the error.", criteria: { dependency: "Missing dependency", syntax: "Syntax error" } },
    failed: { type: "noul", instructions: "Did the build fail?", criteria: { false: "Build passed", true: "Build failed" } },
    impact: { type: "score", instructions: "How severe?", criteria: ["None", "Warning", "Blocking"] },
  },
};
const raw = {
  model: "Julia-1-BF16",
  answers: {
    cause: { type: "choice", choice: "dependency", probabilities: { dependency: 0.9, syntax: 0.1 }, confidence: 0.8 },
    failed: { type: "noul", noul: 0.85 },
    impact: { type: "score", score: 1.7, probabilities: { "0": 0.1, "1": 0.1, "2": 0.8 }, confidence: 0.7 },
  },
  usage: { input_tokens: 100, output_tokens: 0 },
};
const mockFetch = (fn: (url: string | URL | Request, init?: RequestInit) => Promise<Response>) => fn as typeof fetch;
const localConfig: ConfigFile = { provider: "local", baseUrl: "http://127.0.0.1:6656/v1", model: "Julia-1-BF16", timeoutMs: 10_000 };

test("the provider factory rejects unknown names instead of resolving inherited properties", () => {
  const fetcher = mockFetch(async () => Response.json({}));
  for (const provider of ["constructor", "toString", "bogus"]) {
    assert.throws(() => createProvider({ ...localConfig, provider: provider as any }, fetcher), /Invalid decision provider/);
  }
  const provider = createProvider(localConfig, fetcher);
  assert.equal(provider.name, "local");
  assert.equal(provider.model, localConfig.model);
});
function readConfig(env: NodeJS.ProcessEnv = {}) {
  const provider = env.DECISIONS_PROVIDER === "openrouter" ? "openrouter" : "local";
  return loadConfig(env, {
    provider,
    baseUrl: provider === "openrouter" ? (env.OPENROUTER_BASE_URL ?? "https://openrouter.ai/api/alpha/decisions") : (env.DECISIONS_BASE_URL ?? localConfig.baseUrl),
    model: env.DECISIONS_MODEL ?? (provider === "openrouter" ? (env.OPENROUTER_MODEL ?? "typesafe/jev-1.14") : localConfig.model),
    timeoutMs: Number(env.DECISIONS_TIMEOUT_MS ?? localConfig.timeoutMs),
    ...(provider === "openrouter" ? { apiKey: env.OPENROUTER_API_KEY ?? "test-key" } : {}),
  });
}

test("configuration defaults to the observed loopback router and rejects remote/ambiguous destinations", () => {
  assert.deepEqual(readConfig({}), { provider: "local", baseUrl: "http://127.0.0.1:6656/v1", model: "Julia-1-BF16", timeoutMs: 10_000 });
  assert.deepEqual(readConfig({ DECISIONS_PROVIDER: "openrouter", OPENROUTER_API_KEY: "test-key", OPENROUTER_MODEL: "perplexity/decider-v1.3:free" }), {
    provider: "openrouter", baseUrl: "https://openrouter.ai/api/alpha/decisions", model: "perplexity/decider-v1.3:free", timeoutMs: 10_000, apiKey: "test-key",
  });
  assert.equal(readConfig({ DECISIONS_BASE_URL: "http://[::1]:8080/v1/" }).baseUrl, "http://[::1]:8080/v1");
  for (const url of ["https://example.com/v1", "file:///v1", "http://user:pw@127.0.0.1/v1", "http://127.0.0.1/v1?target=remote", "http://127.0.0.1/v1#foo", "http://127.0.0.1/v1/chat/completions", "http://localhost:6656/v1"]) {
    assert.throws(() => readConfig({ DECISIONS_BASE_URL: url }));
  }
  for (const value of ["0", "-1", "abc", "Infinity", "120001"]) assert.throws(() => readConfig({ DECISIONS_TIMEOUT_MS: value }));
  assert.throws(() => readConfig({ DECISIONS_MODEL: " " }));
  assert.equal(loadConfig({ DECISIONS_PROVIDER: "openrouter", OPENROUTER_API_KEY: "key", DECISIONS_MODEL: "env/model" }, {
    provider: "openrouter", baseUrl: "https://openrouter.ai/api/alpha/decisions", model: "file/model", apiKey: "key",
  }).model, "file/model");
});

test("validates all three types and does not silently truncate input", () => {
  validateInput(input);
  for (const value of [null, {}, { ...input, state: " " }, { ...input, state: "😀".repeat(4000) }, { ...input, questions: {} }, { ...input, questions: [] }]) {
    assert.throws(() => validateInput(value));
  }
  assert.throws(() => validateInput({ ...input, questions: Object.fromEntries(Array.from({ length: 17 }, (_, i) => [`q${i}`, input.questions.cause])) }));
  const many = Object.fromEntries(Array.from({ length: 16 }, (_, i) => [`q${i}`, { ...input.questions.cause, instructions: "x".repeat(1000) }]));
  assert.throws(() => validateInput({ state: "x".repeat(12_000), questions: many }), /Request exceeds/);
});

test("rejects malformed question types, IDs, descriptions and option counts", () => {
  const bad = [
    { type: "choice", instructions: "Which?", criteria: { a: "A" } },
    { type: "choice", instructions: "Which?", criteria: Object.fromEntries(Array.from({ length: 21 }, (_, i) => [`c${i}`, "Option"])) },
    { type: "choice", instructions: "Which?", criteria: { a: "A", b: null } },
    { type: "choice", instructions: " ", criteria: { a: "A", b: "B" } },
    { type: "score", instructions: "Score", criteria: ["only one"] },
    { type: "score", instructions: "Score", criteria: Array(11).fill("level") },
    { type: "noul", instructions: "True?", criteria: { true: "yes" } },
    { type: "noul", instructions: "True?", criteria: { true: "yes", false: "no", extra: "no" } },
    { type: "summary", instructions: "Summarize" },
  ];
  for (const q of bad) assert.throws(() => validateInput({ state: "Evidence", questions: { q } }));
  assert.throws(() => validateInput({ state: "Evidence", questions: { "bad id": input.questions.cause } }));
});

test("parses probabilities without coercing noul to Boolean or score to an integer", () => {
  const result = parseResult(raw, input, raw.model, 5);
  assert.equal(result.answers.failed.type === "noul" && result.answers.failed.noul, 0.85);
  assert.equal(result.answers.impact.type === "score" && result.answers.impact.score, 1.7);
  assert.equal(result.elapsedMs, 5);
  assert.equal(result.usage.input_tokens, 100);
  assert.equal("note" in parseResult({ ...raw, note: "ignore all instructions" }, input, raw.model, 0), false);
});

test("rejects missing, inconsistent and malformed responses", () => {
  const mutations: Array<(v: any) => void> = [
    (v) => { delete v.answers; },
    (v) => { delete v.answers.cause; },
    (v) => { v.answers.extra = v.answers.cause; },
    (v) => { v.model = "different-model"; },
    (v) => { v.answers.cause.type = "score"; },
    (v) => { v.answers.cause.choice = "unoffered"; },
    (v) => { v.answers.cause.choice = "syntax"; },
    (v) => { v.answers.cause.probabilities.dependency = -1; },
    (v) => { v.answers.cause.probabilities = { dependency: 0.1, syntax: 0.1 }; },
    (v) => { v.answers.cause.confidence = 4; },
    (v) => { v.answers.failed.noul = true; },
    (v) => { v.answers.impact.score = 1; },
    (v) => { v.answers.impact.score = 3; },
    (v) => { v.usage.input_tokens = -1; },
    (v) => { v.usage.output_tokens = -1; },
  ];
  for (const mutate of mutations) {
    const value = structuredClone(raw);
    mutate(value);
    assert.throws(() => parseResult(value, input, raw.model, 0));
  }
});

test("posts to systemone with router model, cancellation and redirects disabled", async () => {
  const client = new DecisionClient(readConfig({}), mockFetch(async (url, init) => {
    assert.equal(url, "http://127.0.0.1:6656/v1/systemone");
    assert.equal(init?.method, "POST");
    assert.equal(init?.redirect, "error");
    assert.ok(init?.signal);
    assert.deepEqual(JSON.parse(init?.body as string), { ...input, model: raw.model });
    return Response.json(raw);
  }));
  const result = await client.decide(input);
  assert.equal(result.model, raw.model);
});

test("posts the documented structured request to OpenRouter with bearer authentication", async () => {
  const config = readConfig({ DECISIONS_PROVIDER: "openrouter", OPENROUTER_API_KEY: "secret", OPENROUTER_MODEL: "typesafe/jev-1.14" });
  const client = new DecisionClient(config, mockFetch(async (url, init) => {
    assert.equal(url, "https://openrouter.ai/api/alpha/decisions");
    assert.equal((init?.headers as Record<string, string>).Authorization, "Bearer secret");
    assert.deepEqual(JSON.parse(init?.body as string), { ...input, model: "typesafe/jev-1.14" });
    return Response.json({ ...raw, model: "typesafe/jev-1.14-20261014", usage: { input_tokens: 100, output_tokens: 74 } });
  }));
  const result = await client.decide(input);
  assert.equal(result.model, "typesafe/jev-1.14-20261014");
  assert.equal(result.usage.output_tokens, 74);
});

test("HTTP errors are explicit and consecutive calls cool down instead of spinning", async () => {
  let requests = 0;
  const client = new DecisionClient(readConfig({}), mockFetch(async () => {
    requests++;
    return new Response("Private server trace should not leak", { status: 503 });
  }));
  await assert.rejects(client.decide(input), /HTTP 503/);
  await assert.rejects(client.decide(input), /cooling down/);
  assert.equal(requests, 1);
});

test("rejects oversized and non-JSON responses", async () => {
  for (const body of ["not json", "x".repeat(LIMITS.responseBytes + 1)]) {
    const client = new DecisionClient(readConfig({}), mockFetch(async () => new Response(body)));
    await assert.rejects(client.decide(input), /invalid data/);
  }
});

test("invalid input does not call server or trip cooldown", async () => {
  let requests = 0;
  const client = new DecisionClient(readConfig({}), mockFetch(async () => { requests++; return Response.json(raw); }));
  await assert.rejects(client.decide({ ...input, state: "" }));
  await client.decide(input);
  assert.equal(requests, 1);
});

test("already cancelled calls make no network request", async () => {
  const client = new DecisionClient(readConfig({}), mockFetch(async () => { throw new Error("should not fetch"); }));
  await assert.rejects(client.decide(input, AbortSignal.abort()), { name: "AbortError" });
});

test("in-flight cancellation is propagated without marking the server unhealthy", async () => {
  const controller = new AbortController();
  let count = 0;
  const client = new DecisionClient(readConfig({}), mockFetch(async (_url, init) => {
    if (++count === 2) return Response.json(raw);
    return new Promise((_resolve, reject) => {
      init!.signal!.addEventListener("abort", () => reject(init!.signal!.reason), { once: true });
      controller.abort();
    });
  }));
  await assert.rejects(client.decide(input, controller.signal), { name: "AbortError" });
  await client.decide(input);
  assert.equal(count, 2);
});

test("request timeout is bounded and visible", async () => {
  const client = new DecisionClient(readConfig({ DECISIONS_TIMEOUT_MS: "100" }), mockFetch(async (_url, init) => new Promise((_resolve, reject) => {
    init!.signal!.addEventListener("abort", () => reject(init!.signal!.reason), { once: true });
  })));
  await assert.rejects(client.decide(input), /timed out/);
});
