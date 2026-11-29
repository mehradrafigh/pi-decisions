import type { DecisionInput, DecisionResult } from "./client.ts";

export const OUTPUT_POLICY = "output-v1";
export const CATEGORIES = ["transient_service", "authentication", "configuration", "code_failure", "unknown"] as const;
export type FailureCategory = typeof CATEGORIES[number];
export type OutputEvent = {
  toolName: string;
  toolCallId: string;
  parentToolCallId?: string;
  isError: boolean;
  content: Array<{ type: string; text?: string }>;
  details?: unknown;
  input?: unknown;
};
export type PreparedOutput = {
  input: DecisionInput;
  truncated: boolean;
  redacted: boolean;
  ruleCategory?: FailureCategory;
};
export type OutputVerdict = {
  category: FailureCategory;
  method: "rules" | "model" | "unavailable";
  result?: DecisionResult;
};

export const OUTPUT_QUESTIONS: DecisionInput["questions"] = {
  failure: {
    type: "choice", instructions: "Which condition does this failure log report?",
    criteria: {
      transient_service: "Service temporarily unavailable, connection reset, or request timed out",
      authentication: "Invalid credentials, forbidden access, or missing permission",
      configuration: "Missing dependency, missing deployment, or incorrect configuration",
      code_failure: "A source code error or a failing test assertion",
      unknown: "No cause is reported, or different failures have different causes",
    },
  },
};

const RULES: Array<[FailureCategory, RegExp]> = [
  ["transient_service", /\b(?:HTTP(?:\/\d(?:\.\d)?)?\s*[:=]?\s*|status(?:\s+code)?["']?\s*[:=]\s*)(?:502|503|504)\b|\b(?:ECONNRESET|ETIMEDOUT|EAI_AGAIN)\b/i],
  ["authentication", /\b(?:HTTP(?:\/\d(?:\.\d)?)?\s*[:=]?\s*|status(?:\s+code)?["']?\s*[:=]\s*)(?:401|403)\b|\b(?:EACCES|EPERM)\b|\bpermission denied\b|\binvalid (?:client )?credentials\b/i],
  ["configuration", /\b(?:HTTP(?:\/\d(?:\.\d)?)?\s*[:=]?\s*|status(?:\s+code)?["']?\s*[:=]\s*)404\b|\b(?:MODULE_NOT_FOUND|ERR_MODULE_NOT_FOUND|EADDRINUSE)\b|\bcommand not found\b/i],
  ["code_failure", /\berror TS\d{4}\b|\bAssertionError\b|\bassertion (?:failed|failure)\b/i],
];
const FAILURE_HINT = /\b(?:failed|failure|fatal|exception|error|unavailable|timed out|timeout|ECONNRESET|ETIMEDOUT|EAI_AGAIN|EACCES|EPERM|MODULE_NOT_FOUND|ERR_MODULE_NOT_FOUND|EADDRINUSE)\b|\bHTTP(?:\/\d(?:\.\d)?)?\s*[:=]?\s*[45]\d\d\b|\bexit(?:ed with)?(?: code)?\s*[:=]?\s*[1-9]\d*\b/i;

/** UTF-8 byte budgets, never half a surrogate or a replacement character. */
function start(text: string, bytes: number): string {
  let result = "", used = 0;
  for (const character of text) {
    used += Buffer.byteLength(character);
    if (used > bytes) break;
    result += character;
  }
  return result;
}
function end(text: string, bytes: number): string {
  // Slice near the end first to avoid allocating an array for an entire large log.
  let tail = text.slice(-bytes);
  if (/^[\uDC00-\uDFFF]/.test(tail)) tail = tail.slice(1);
  return Array.from(start(Array.from(tail).reverse().join(""), bytes)).reverse().join("");
}
function clip(text: string, bytes: number): string {
  return Buffer.byteLength(text) <= bytes ? text : `${start(text, Math.floor(bytes / 2) - 30)}\n[... omitted ...]\n${end(text, Math.floor(bytes / 2) - 30)}`;
}

/** Best-effort protection, not a comprehensive secret detector. Never changes the original result. */
export function redactEvidence(text: string): string {
  return text
    .replace(/-----BEGIN (?:[A-Z ]*PRIVATE KEY)-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, "[REDACTED PRIVATE KEY]")
    .replace(/\bBearer\s+[^\s"',;]+/gi, "Bearer [REDACTED]")
    .replace(/((?:api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|password|authorization)["']?\s*[:=]\s*)(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s,;&}]+)/gi, "$1[REDACTED]")
    .replace(/(https?:\/\/)[^\s/@:]+:[^\s/@]+@/gi, "$1[REDACTED]@");
}

function failureHint(text: string): boolean {
  // Avoid the most common successful-test summary false positives.
  return RULES.some(([, pattern]) => pattern.test(text)) || FAILURE_HINT.test(text.replace(/\b0 (?:failed|failures|errors)\b|\bno (?:failures|errors)\b/gi, ""));
}

export function prepareOutput(event: OutputEvent): PreparedOutput | undefined {
  if (!["bash", "codemode"].includes(event.toolName) || event.parentToolCallId) return;
  const script = (event.input as { code?: unknown } | undefined)?.code;
  if (event.toolName === "codemode" && typeof script === "string" && /\bdecide\b/.test(script)) return;
  const raw = event.content.filter((c) => c.type === "text" && typeof c.text === "string").map((c) => c.text).join("\n");
  if (!raw.trim()) return;
  const bounded = clip(raw, 48_000);
  const clean = redactEvidence(bounded).replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "");
  const details = event.details as { exitCode?: unknown } | undefined;
  const failedExit = typeof details?.exitCode === "number" && details.exitCode !== 0;
  if (!event.isError && !failedExit && !failureHint(clean)) return;

  const matches = new Set(RULES.filter(([, pattern]) => pattern.test(clean)).map(([category]) => category));
  // Rate limiting may mean a temporary throttle OR exhausted quota. Do not infer retryability.
  if (/\b(?:HTTP\s*[:=]?\s*|status(?:\s+code)?["']?\s*[:=]\s*)429\b/i.test(clean)) matches.add("unknown");
  const truncated = Buffer.byteLength(raw) > 6000 || /\[(?:[^\]\n]*\btruncated\b|\.\.\. omitted)/i.test(clean);
  const focused = clean.split("\n").filter((line) => failureHint(line) || /AI\s*Core|deployment|resource.group/i.test(line)).join("\n");
  const evidence = Buffer.byteLength(clean) <= 6000 ? clean
    : `BEGINNING\n${start(clean, 900)}\n[... excerpt ...]\nFAILURE LINES\n${clip(focused, 2700)}\n[... excerpt ...]\nEND\n${end(clean, 1800)}`;
  const ruleCategory = matches.size > 1 ? "unknown" : [...matches][0];
  return {
    input: { state: evidence, questions: OUTPUT_QUESTIONS },
    truncated, redacted: bounded !== redactEvidence(bounded),
    // A partial log must not acquire a blanket transient verdict from one visible line.
    ruleCategory: truncated && ruleCategory === "transient_service" ? "unknown" : ruleCategory,
  };
}

export function modelVerdict(result: DecisionResult): OutputVerdict {
  const answer = result.answers.failure;
  if (answer?.type !== "choice" || !CATEGORIES.includes(answer.choice as FailureCategory)) throw new Error("Unexpected output classification");
  return { category: answer.choice as FailureCategory, method: "model", result };
}

const ADVICE: Record<FailureCategory, string> = {
  transient_service: "A temporary service problem is suggested. Verify the affected service and failed job; retry only when separately authorized and safe, with bounded attempts/backoff. A timeout does not prove an operation had no side effects.",
  authentication: "Inspect credentials and permissions; do not retry unchanged solely on this classification.",
  configuration: "Inspect dependencies, deployment/resource IDs, endpoints and environment before retrying.",
  code_failure: "Inspect the failing code or assertion. An unchanged retry is not a fix.",
  unknown: "The cause is unclear, mixed, or insufficiently evidenced. Inspect the original logs; do not infer that a retry is safe.",
};

export function outputNotice(verdict: OutputVerdict, prepared: PreparedOutput): string {
  const confidence = verdict.result?.answers.failure;
  const score = confidence?.type === "choice" && confidence.confidence !== undefined
    ? `; uncalibrated confidence ${confidence.confidence.toFixed(3)}` : "";
  return `[pi-decisions] Advisory failure classification: ${verdict.category} (${verdict.method}${score}). ${ADVICE[verdict.category]}${prepared.truncated ? " Evidence was truncated; inspect the full original output." : ""} Original status/output remains authoritative; this is not authorization or a verified root cause.`;
}
