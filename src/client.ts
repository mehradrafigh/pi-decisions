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
export type Provider = "local" | "openrouter";
export type Config = { provider: Provider; baseUrl: string; model: string; timeoutMs: number; apiKey?: string };
export type ConfigFile = {
  provider: Provider;
  baseUrl: string;
  model: string;
  timeoutMs?: number;
  apiKey?: string;
  outputJudge?: boolean;
};
export type ProviderResponse = { raw: unknown; model: string };

/** Provider strategy (port). Wire formats and authentication stay behind this interface. */
export interface DecisionProvider {
  readonly name: Provider;
  readonly model: string;
  decide(input: DecisionInput, signal: AbortSignal): Promise<ProviderResponse>;
}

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

/** Per-provider destination rules and wire details, kept out of shared validation and transport. */
type ProviderSpec = {
  /** Full endpoint for this provider, including its path. */
  endpoint(config: Config): string;
  /** Reject a remote, ambiguous or insecure destination. */
  validate(url: URL): void;
  /** Provider authentication; throws when a required key is missing. */
  apiKey(file: ConfigFile | undefined, env: NodeJS.ProcessEnv): string | undefined;
};

const PROVIDER_SPECS: Record<Provider, ProviderSpec> = {
  local: {
    endpoint: (config) => `${config.baseUrl}/systemone`,
    validate(url) {
      check(["http:", "https:"].includes(url.protocol), "DECISIONS_BASE_URL must use HTTP(S)");
      check(["127.0.0.1", "[::1]"].includes(url.hostname), "DECISIONS_BASE_URL must use a loopback IP (127.0.0.1 or [::1])");
      check(url.pathname.replace(/\/$/, "") === "/v1", "DECISIONS_BASE_URL must end in /v1");
    },
    apiKey: () => undefined,
  },
  openrouter: {
    endpoint: (config) => config.baseUrl,
    validate(url) {
      check(url.protocol === "https:", "Decision endpoint must use HTTPS");
      check(url.hostname === "openrouter.ai", "OPENROUTER_BASE_URL must use openrouter.ai");
      check(url.pathname.replace(/\/$/, "") === "/api/alpha/decisions", "OPENROUTER_BASE_URL must point to the Decisions API");
    },
    apiKey(file, env) {
      const key = file?.apiKey ?? (file ? undefined : env.OPENROUTER_API_KEY);
      check(nonempty(key, 512), "config.json must define apiKey for the OpenRouter provider");
      return key;
    },
  },
};

/** Provider and destination come from process configuration, never tool arguments. */
export function readConfig(env: NodeJS.ProcessEnv = process.env, file?: ConfigFile): Config {
  const provider = file?.provider ?? env.DECISIONS_PROVIDER;
  check(provider === "local" || provider === "openrouter", "config.json must define provider as local or openrouter");
  const spec = PROVIDER_SPECS[provider];
  const baseUrl = file?.baseUrl ?? (provider === "openrouter" ? env.OPENROUTER_BASE_URL : env.DECISIONS_BASE_URL);
  check(nonempty(baseUrl, 2048), "config.json must define baseUrl");
  const url = new URL(baseUrl);
  check(!url.username && !url.password && !url.search && !url.hash, "Decision endpoint cannot contain credentials, query, or fragment");
  spec.validate(url);
  const timeoutMs = Number(file?.timeoutMs ?? env.DECISIONS_TIMEOUT_MS ?? 10_000);
  check(Number.isInteger(timeoutMs) && timeoutMs >= 100 && timeoutMs <= 120_000, "timeoutMs must be 100–120000");
  const model = file?.model ?? env.DECISIONS_MODEL;
  check(nonempty(model, 256), "config.json must define model");
  const apiKey = spec.apiKey(file, env);
  return { provider, baseUrl: url.href.replace(/\/$/, ""), model, timeoutMs, ...(apiKey !== undefined ? { apiKey } : {}) };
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

function distribution(value: unknown, keys: string[], id: string): Record<string, number> {
  check(object(value) && Object.keys(value).length === keys.length, `${id}: invalid probability distribution`);
  const pairs = keys.map((key) => {
    check(Object.hasOwn(value, key) && probability(value[key]), `Missing/invalid probability for ${key}`);
    return [key, value[key]] as const;
  });
  check(Math.abs(pairs.reduce((sum, [, p]) => sum + p, 0) - 1) <= 0.01, `${id}: probabilities do not sum to 1`);
  return Object.fromEntries(pairs);
}

/**
 * Validate and normalize one answer. Shared by the live response path and journal
 * restoration so the answer rules exist once. Without a question (restored metadata)
 * the offered options are taken from the probabilities themselves.
 */
export function parseAnswer(a: unknown, id: string, q?: Question): Answer {
  check(object(a), `Missing/mismatched decision answer: ${id}`);
  if (q) check(a.type === q.type, `Missing/mismatched decision answer: ${id}`);
  if (a.type === "noul") {
    check(probability(a.noul), `${id}: invalid true probability`);
    return { type: "noul", noul: a.noul };
  }
  check(a.type === "choice" || a.type === "score", `${id}: type must be choice, score, or noul`);
  check(object(a.probabilities), `${id}: invalid probability distribution`);
  const keys = q?.type === "choice" ? Object.keys(q.criteria)
    : q?.type === "score" ? q.criteria.map((_, index) => String(index))
    : Object.keys(a.probabilities);
  check(keys.length >= 2 && keys.length <= (a.type === "choice" ? 20 : 10), `${id}: invalid number of options`);
  const probabilities = distribution(a.probabilities, keys, id);
  check(a.confidence === undefined || probability(a.confidence), `${id}: invalid confidence`);
  const confidence = a.confidence === undefined ? {} : { confidence: a.confidence as number };
  if (a.type === "choice") {
    check(typeof a.choice === "string" && keys.includes(a.choice), `${id}: returned choice is not an offered option`);
    check(probabilities[a.choice] >= Math.max(...Object.values(probabilities)) - 1e-6, `${id}: choice contradicts probabilities`);
    return { type: "choice", choice: a.choice, probabilities, ...confidence };
  }
  check(keys.every((key, index) => key === String(index)), `${id}: score probabilities must be rubric indices`);
  check(typeof a.score === "number" && Number.isFinite(a.score) && a.score >= 0 && a.score <= keys.length - 1, `${id}: score is outside rubric`);
  const expected = keys.reduce((sum, key) => sum + Number(key) * probabilities[key], 0);
  check(Math.abs(a.score - expected) <= 0.01, `${id}: score contradicts probabilities`);
  return { type: "score", score: a.score, probabilities, ...confidence };
}

/** Normalize only known fields; arbitrary server text never becomes instructions. */
export function parseResult(raw: unknown, input: DecisionInput, model: string, elapsedMs: number): DecisionResult {
  check(object(raw) && object(raw.answers), "Decision response is missing answers");
  check(typeof raw.model === "string" && (raw.model === model || raw.model.startsWith(`${model}-`)), "Decision service returned an unexpected model ID");
  const answers: Record<string, Answer> = Object.create(null);
  check(Object.keys(raw.answers).length === Object.keys(input.questions).length, "Decision service returned an unexpected number of answers");
  for (const [id, q] of Object.entries(input.questions)) {
    answers[id] = parseAnswer(Object.hasOwn(raw.answers, id) ? raw.answers[id] : undefined, id, q);
  }
  check(object(raw.usage) && Number.isSafeInteger(raw.usage.input_tokens) && (raw.usage.input_tokens as number) >= 0 && Number.isSafeInteger(raw.usage.output_tokens) && (raw.usage.output_tokens as number) >= 0, "Invalid decision usage");
  return { model: raw.model as string, answers, usage: { input_tokens: raw.usage.input_tokens as number, output_tokens: raw.usage.output_tokens as number }, elapsedMs };
}

async function readBoundedJson(response: Response): Promise<unknown> {
  check(response.body, "Empty decision response");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      check(size <= LIMITS.responseBytes, "Decision response exceeds size limit");
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

class HttpDecisionProvider implements DecisionProvider {
  readonly name: Provider;
  readonly model: string;
  private readonly url: string;
  private readonly apiKey: string | undefined;
  private readonly fetcher: typeof fetch;
  constructor(
    name: Provider,
    url: string,
    model: string,
    apiKey: string | undefined,
    fetcher: typeof fetch,
  ) {
    this.name = name;
    this.url = url;
    this.model = model;
    this.apiKey = apiKey;
    this.fetcher = fetcher;
  }

  async decide(input: DecisionInput, signal: AbortSignal): Promise<ProviderResponse> {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (this.apiKey) headers.Authorization = `Bearer ${this.apiKey}`;
    const response = await this.fetcher(this.url, {
      method: "POST", headers,
      body: JSON.stringify({ ...input, model: this.model }),
      signal, redirect: "error",
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`${this.name} HTTP ${response.status}; check the model and decision endpoint`);
    }
    return { raw: await readBoundedJson(response), model: this.model };
  }
}

/** One HTTP transport; provider differences live in PROVIDER_SPECS. */
export function createProvider(config: Config, fetcher: typeof fetch = fetch): DecisionProvider {
  check(Object.hasOwn(PROVIDER_SPECS, config.provider), "Invalid decision provider");
  check(nonempty(config.model, 256), "Invalid decision model");
  const spec = PROVIDER_SPECS[config.provider];
  return new HttpDecisionProvider(config.provider, spec.endpoint(config), config.model, config.apiKey, fetcher);
}

export class DecisionClient {
  readonly config: Config;
  readonly provider: DecisionProvider;
  private blockedUntil = 0;
  constructor(config = readConfig(), fetcher: typeof fetch = fetch) {
    this.config = config;
    this.provider = createProvider(config, fetcher);
  }

  async decide(input: DecisionInput, signal?: AbortSignal): Promise<DecisionResult> {
    validateInput(input);
    signal?.throwIfAborted();
    if (Date.now() < this.blockedUntil) throw new Error("Decision provider is cooling down after an error. Continue with the main model; retry after 30 seconds.");
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error("Decision request timed out")), this.config.timeoutMs);
    const combined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
    const start = performance.now();
    try {
      const response = await this.provider.decide(input, combined);
      return parseResult(response.raw, input, response.model, Math.round(performance.now() - start));
    } catch (error) {
      if (signal?.aborted) throw error;
      this.blockedUntil = Date.now() + 30_000;
      throw new Error(`Decision provider unavailable or returned invalid data. Use the main model instead. ${error instanceof Error ? error.message : "Request failed"}`);
    } finally {
      clearTimeout(timer);
    }
  }
}
