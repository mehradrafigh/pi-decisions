export type Question =
  | { type: "choice"; instructions: string; criteria: Record<string, string> }
  | { type: "score"; instructions: string; criteria: string[] }
  | { type: "noul"; instructions: string; criteria?: { false: string; true: string } };
export type DecisionInput = { state: string; questions: Record<string, Question> };
export type Answer =
  | { type: "choice"; choice: string; probabilities: Record<string, number>; confidence?: number }
  | { type: "score"; score: number; probabilities: Record<string, number>; confidence?: number }
  | { type: "noul"; noul: number };
export type DecisionResult = {
  model: string;
  answers: Record<string, Answer>;
  usage: { input_tokens: number; output_tokens: number };
  elapsedMs: number;
};
export type Config = { baseUrl: string; model: string; timeoutMs: number };

export const LIMITS = { stateBytes: 12_000, requestBytes: 24_000, questions: 16, responseBytes: 64_000 };
const ID = /^[a-zA-Z0-9_-]{1,64}$/;

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}
function nonempty(value: unknown, max: number): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= max;
}
function probability(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1;
}

/** Local-only by design. Tool arguments cannot change the destination. */
export function readConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const url = new URL(env.JULIA_BASE_URL ?? "http://127.0.0.1:6656/v1");
  check(["http:", "https:"].includes(url.protocol), "JULIA_BASE_URL must use HTTP(S)");
  check(["127.0.0.1", "[::1]"].includes(url.hostname), "JULIA_BASE_URL must use a loopback IP (127.0.0.1 or [::1])");
  check(!url.username && !url.password && !url.search && !url.hash, "JULIA_BASE_URL cannot contain credentials, query, or fragment");
  check(url.pathname.replace(/\/$/, "") === "/v1", "JULIA_BASE_URL must end in /v1");
  const timeoutMs = Number(env.JULIA_TIMEOUT_MS ?? 10_000);
  check(Number.isInteger(timeoutMs) && timeoutMs >= 100 && timeoutMs <= 120_000, "JULIA_TIMEOUT_MS must be 100–120000");
  const model = env.JULIA_MODEL ?? "Julia-1-BF16";
  check(nonempty(model, 256), "JULIA_MODEL must be a nonempty model ID");
  return { baseUrl: url.href.replace(/\/$/, ""), model, timeoutMs };
}

export function validateInput(value: unknown): asserts value is DecisionInput {
  check(object(value), "Input must be an object");
  check(nonempty(value.state, LIMITS.stateBytes), "state must be nonempty text (not a path)");
  check(Buffer.byteLength(value.state) <= LIMITS.stateBytes, `state exceeds ${LIMITS.stateBytes} bytes; select a smaller evidence excerpt`);
  check(object(value.questions), "questions must be an object keyed by question ID");
  const entries = Object.entries(value.questions);
  check(entries.length >= 1 && entries.length <= LIMITS.questions, `Supply 1–${LIMITS.questions} questions`);
  for (const [id, q] of entries) {
    check(ID.test(id), `Invalid question ID: ${id}`);
    check(object(q) && nonempty(q.instructions, 1000), `${id}: provide a nonempty question of at most 1000 characters`);
    if (q.type === "choice") {
      check(object(q.criteria), `${id}: choice criteria must map IDs to descriptions`);
      const options = Object.entries(q.criteria);
      check(options.length >= 2 && options.length <= 20, `${id}: choice needs 2–20 options`);
      for (const [key, description] of options) {
        check(ID.test(key) && nonempty(description, 300), `${id}: option IDs must be short identifiers and descriptions 1–300 characters`);
      }
    } else if (q.type === "score") {
      check(Array.isArray(q.criteria) && q.criteria.length >= 2 && q.criteria.length <= 10, `${id}: score needs 2–10 ordered rubric levels`);
      check(q.criteria.every((v) => nonempty(v, 300)), `${id}: rubric descriptions must be 1–300 characters`);
    } else if (q.type === "noul") {
      if (q.criteria !== undefined) {
        check(object(q.criteria) && Object.keys(q.criteria).length === 2 && nonempty(q.criteria.false, 300) && nonempty(q.criteria.true, 300), `${id}: noul criteria must contain only false and true descriptions`);
      }
    } else {
      throw new Error(`${id}: type must be choice, score, or noul`);
    }
  }
  check(Buffer.byteLength(JSON.stringify(value)) <= LIMITS.requestBytes, `Request exceeds ${LIMITS.requestBytes} bytes; split into smaller batches`);
}

function distribution(value: unknown, keys: string[]): Record<string, number> {
  check(object(value) && Object.keys(value).length === keys.length, "Invalid Julia probability distribution");
  const pairs = keys.map((key) => {
    check(Object.hasOwn(value, key) && probability(value[key]), `Missing/invalid probability for ${key}`);
    return [key, value[key]] as const;
  });
  check(Math.abs(pairs.reduce((sum, [, p]) => sum + p, 0) - 1) <= 0.01, "Julia probabilities do not sum to 1");
  return Object.fromEntries(pairs);
}

/** Normalize only known fields; arbitrary server text never becomes instructions. */
export function parseResult(raw: unknown, input: DecisionInput, model: string, elapsedMs: number): DecisionResult {
  check(object(raw) && object(raw.answers), "Julia response is missing answers");
  check(raw.model === model, "Julia returned an unexpected model ID");
  const answers: Record<string, Answer> = Object.create(null);
  check(Object.keys(raw.answers).length === Object.keys(input.questions).length, "Julia returned an unexpected number of answers");
  for (const [id, q] of Object.entries(input.questions)) {
    const a = Object.hasOwn(raw.answers, id) ? raw.answers[id] : undefined;
    check(object(a) && a.type === q.type, `Missing/mismatched Julia answer: ${id}`);
    if (q.type === "noul") {
      check(probability(a.noul), `${id}: invalid true probability`);
      answers[id] = { type: "noul", noul: a.noul };
      continue;
    }
    const keys = q.type === "choice" ? Object.keys(q.criteria) : q.criteria.map((_, i) => String(i));
    const probabilities = distribution(a.probabilities, keys);
    check(a.confidence === undefined || probability(a.confidence), `${id}: invalid confidence`);
    const confidence = a.confidence === undefined ? {} : { confidence: a.confidence as number };
    if (q.type === "choice") {
      check(typeof a.choice === "string" && keys.includes(a.choice), `${id}: returned choice is not an offered option`);
      check(probabilities[a.choice] >= Math.max(...Object.values(probabilities)) - 1e-6, `${id}: choice contradicts probabilities`);
      answers[id] = { type: "choice", choice: a.choice, probabilities, ...confidence };
    } else {
      check(typeof a.score === "number" && Number.isFinite(a.score) && a.score >= 0 && a.score <= keys.length - 1, `${id}: score is outside rubric`);
      const expected = keys.reduce((sum, key) => sum + Number(key) * probabilities[key], 0);
      check(Math.abs(a.score - expected) <= 0.01, `${id}: score contradicts probabilities`);
      answers[id] = { type: "score", score: a.score, probabilities, ...confidence };
    }
  }
  check(object(raw.usage) && Number.isSafeInteger(raw.usage.input_tokens) && (raw.usage.input_tokens as number) >= 0 && raw.usage.output_tokens === 0, "Invalid Julia usage");
  return { model, answers, usage: { input_tokens: raw.usage.input_tokens as number, output_tokens: 0 }, elapsedMs };
}

async function readBoundedJson(response: Response): Promise<unknown> {
  check(response.body, "Empty Julia response");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      check(size <= LIMITS.responseBytes, "Julia response exceeds size limit");
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export class JuliaClient {
  readonly config: Config;
  private blockedUntil = 0;
  private fetcher: typeof fetch;
  constructor(config = readConfig(), fetcher: typeof fetch = fetch) {
    this.fetcher = fetcher;
    // Validate explicit configurations too, including those used by tests.
    this.config = readConfig({ JULIA_BASE_URL: config.baseUrl, JULIA_MODEL: config.model, JULIA_TIMEOUT_MS: String(config.timeoutMs) });
  }

  async decide(input: DecisionInput, signal?: AbortSignal): Promise<DecisionResult> {
    validateInput(input);
    signal?.throwIfAborted();
    if (Date.now() < this.blockedUntil) throw new Error("Julia is cooling down after an error. Continue with the main model; retry after 30 seconds.");
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error("Julia request timed out")), this.config.timeoutMs);
    const combined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
    const start = performance.now();
    try {
      const response = await this.fetcher(`${this.config.baseUrl}/systemone`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...input, model: this.config.model }),
        signal: combined, redirect: "error",
      });
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error(`Julia HTTP ${response.status}; check the model and /v1/systemone support`);
      }
      const raw = await readBoundedJson(response);
      return parseResult(raw, input, this.config.model, Math.round(performance.now() - start));
    } catch (error) {
      if (signal?.aborted) throw error;
      this.blockedUntil = Date.now() + 30_000;
      throw new Error(`Julia unavailable or returned invalid data. Use the main model instead. ${error instanceof Error ? error.message : "Request failed"}`);
    } finally {
      clearTimeout(timer);
    }
  }
}
