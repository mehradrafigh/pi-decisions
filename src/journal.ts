import { randomUUID } from "node:crypto";
import type { Answer, DecisionResult } from "./client.ts";
import { CATEGORIES, OUTPUT_POLICY, type FailureCategory, type OutputVerdict, type PreparedOutput } from "./output.ts";

export const JOURNAL_TYPE = "pi-julia-decision";
export const JOURNAL_CAP = 100;
const TOOL_CALL_ID_MAX = 2048;
export type DecisionRecord = {
  version: 1;
  id: string;
  at: number;
  kind: "ask" | "output";
  tool: "julia_ask" | "bash" | "codemode";
  toolCallId: string;
  policy: "ask-v1" | typeof OUTPUT_POLICY;
  method: "model" | "rules" | "unavailable";
  model?: string;
  elapsedMs: number;
  inputTokens: number;
  category?: FailureCategory;
  truncated?: boolean;
  redacted?: boolean;
  answers?: Record<string, Answer>;
};

const object = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);
const text = (v: unknown, max: number): v is string => typeof v === "string" && v.length > 0 && v.length <= max && !/[\x00-\x1f\x7f]/.test(v);
const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0;
const probability = (v: unknown): v is number => finite(v) && v <= 1;
const identifier = (v: string) => /^[a-zA-Z0-9_-]{1,64}$/.test(v);
function boundedToolCallId(value: string): string {
  if (value.length <= TOOL_CALL_ID_MAX) return value;
  const suffix = value.slice(-31);
  return `${value.slice(0, TOOL_CALL_ID_MAX - suffix.length - 1)}…${suffix}`;
}

function parseAnswers(value: unknown): Record<string, Answer> | undefined {
  if (!object(value) || Object.keys(value).length < 1 || Object.keys(value).length > 16) return;
  const answers: Record<string, Answer> = Object.create(null);
  for (const [id, a] of Object.entries(value)) {
    if (!identifier(id) || !object(a)) return;
    if (a.type === "noul") {
      if (!probability(a.noul)) return;
      answers[id] = { type: "noul", noul: a.noul };
      continue;
    }
    if (!["choice", "score"].includes(a.type as string) || !object(a.probabilities)) return;
    const entries = Object.entries(a.probabilities);
    if (entries.length < 2 || entries.length > 20 || entries.some(([k, p]) => !identifier(k) || !probability(p))) return;
    const probabilities = Object.fromEntries(entries) as Record<string, number>;
    if (Math.abs(Object.values(probabilities).reduce((sum, p) => sum + p, 0) - 1) > 0.01) return;
    if (a.confidence !== undefined && !probability(a.confidence)) return;
    const confidence = a.confidence === undefined ? {} : { confidence: a.confidence as number };
    if (a.type === "choice") {
      if (typeof a.choice !== "string" || !Object.hasOwn(probabilities, a.choice)) return;
      if (probabilities[a.choice] < Math.max(...Object.values(probabilities)) - 1e-6) return;
      answers[id] = { type: "choice", choice: a.choice, probabilities, ...confidence };
    } else {
      if (!finite(a.score) || a.score > entries.length - 1 || entries.length > 10) return;
      if (!entries.every(([k]) => /^(?:0|[1-9]\d*)$/.test(k)) || !Array.from({ length: entries.length }, (_, i) => String(i)).every((k) => Object.hasOwn(probabilities, k))) return;
      const expected = Object.entries(probabilities).reduce((sum, [k, p]) => sum + Number(k) * p, 0);
      if (Math.abs(expected - a.score) > 0.01) return;
      answers[id] = { type: "score", score: a.score, probabilities, ...confidence };
    }
  }
  return answers;
}

/** Session files are editable. Validate and copy only known metadata; never restore arbitrary text. */
export function parseRecord(v: unknown): DecisionRecord | undefined {
  if (!object(v) || v.version !== 1 || !text(v.id, 64) || !finite(v.at) || v.at > 8.64e15) return;
  if (!["ask", "output"].includes(v.kind as string) || !["julia_ask", "bash", "codemode"].includes(v.tool as string)) return;
  if (!text(v.toolCallId, TOOL_CALL_ID_MAX) || !finite(v.elapsedMs) || !Number.isSafeInteger(v.inputTokens) || (v.inputTokens as number) < 0) return;
  if (!["model", "rules", "unavailable"].includes(v.method as string)) return;
  if (v.model !== undefined && !text(v.model, 256)) return;
  if (v.truncated !== undefined && typeof v.truncated !== "boolean") return;
  if (v.redacted !== undefined && typeof v.redacted !== "boolean") return;
  if (v.kind === "ask" && (v.tool !== "julia_ask" || v.method !== "model" || v.policy !== "ask-v1")) return;
  if (v.kind === "output" && (v.tool === "julia_ask" || v.policy !== OUTPUT_POLICY || !CATEGORIES.includes(v.category as FailureCategory))) return;
  const answers = v.answers === undefined ? undefined : parseAnswers(v.answers);
  if (v.answers !== undefined && !answers) return;
  if (v.method === "model" && (!answers || !text(v.model, 256))) return;
  if (v.method !== "model" && (answers || v.inputTokens !== 0)) return;
  if (v.kind === "output" && v.method === "model" && (Object.keys(answers!).length !== 1 || answers!.failure?.type !== "choice" || answers!.failure.choice !== v.category)) return;
  return {
    version: 1, id: v.id, at: v.at, kind: v.kind as DecisionRecord["kind"],
    tool: v.tool as DecisionRecord["tool"], toolCallId: v.toolCallId,
    policy: v.policy as DecisionRecord["policy"], method: v.method as DecisionRecord["method"],
    elapsedMs: v.elapsedMs, inputTokens: v.inputTokens as number,
    ...(v.model === undefined ? {} : { model: v.model as string }),
    ...(v.kind === "output" ? { category: v.category as FailureCategory, truncated: v.truncated === true, redacted: v.redacted === true } : {}),
    ...(answers ? { answers } : {}),
  };
}

export function askRecord(toolCallId: string, result: DecisionResult): DecisionRecord {
  return {
    version: 1, id: randomUUID(), at: Date.now(), kind: "ask", tool: "julia_ask", toolCallId: boundedToolCallId(toolCallId),
    policy: "ask-v1", method: "model", model: result.model, answers: result.answers,
    elapsedMs: result.elapsedMs, inputTokens: result.usage.input_tokens,
  };
}

export function outputRecord(tool: "bash" | "codemode", toolCallId: string, verdict: OutputVerdict, prepared: PreparedOutput, elapsedMs: number): DecisionRecord {
  return {
    version: 1, id: randomUUID(), at: Date.now(), kind: "output", tool, toolCallId: boundedToolCallId(toolCallId),
    policy: OUTPUT_POLICY, method: verdict.method, category: verdict.category,
    elapsedMs, inputTokens: verdict.result?.usage.input_tokens ?? 0,
    truncated: prepared.truncated, redacted: prepared.redacted,
    ...(verdict.result ? { model: verdict.result.model, answers: verdict.result.answers } : {}),
  };
}

export function recordsFromBranch(entries: readonly unknown[]): DecisionRecord[] {
  const records: DecisionRecord[] = [];
  const seen = new Set<string>();
  // Walk backwards so memory and the number of parsed records remain bounded.
  for (let i = entries.length - 1; i >= 0 && records.length < JOURNAL_CAP; i--) {
    const entry = entries[i];
    if (!object(entry) || entry.type !== "custom" || entry.customType !== JOURNAL_TYPE) continue;
    const record = parseRecord(entry.data);
    if (!record || seen.has(record.id)) continue;
    seen.add(record.id);
    records.push(record);
  }
  return records.reverse();
}

export function summarizeRecord(record: DecisionRecord): string {
  const decisions = record.category ?? Object.entries(record.answers ?? {}).map(([id, answer]) => {
    const value = answer.type === "choice" ? answer.choice : answer.type === "noul" ? `P(true)=${answer.noul.toFixed(3)}` : `score=${answer.score.toFixed(3)}`;
    return `${id}=${value}`;
  }).join(", ");
  // One bounded line for /julia log; /julia last shows the complete metadata.
  return `${new Date(record.at).toISOString()} ${record.kind} ${record.tool} ${record.toolCallId.slice(0, 48)}: ${decisions.slice(0, 320)} (${record.method}, ${record.elapsedMs}ms${record.truncated ? ", truncated" : ""})`;
}
