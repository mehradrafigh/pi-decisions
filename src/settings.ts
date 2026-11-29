import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { readConfig, type ConfigFile } from "./client.ts";

export const EXTENSION_NAME = "pi-decisions";

export const ON_OFF = ["off", "on"];
export const TIMEOUT_VALUES = ["1000", "2000", "5000", "10000", "20000", "60000"];
export const PROVIDER_VALUES = ["local", "openrouter"];

// Switching provider in the modal must also switch to a valid endpoint. Otherwise
// changing local -> openrouter validates the still-local HTTP URL and fails before
// the user can select the provider.
const PROVIDER_DEFAULTS = {
  local: { baseUrl: "http://127.0.0.1:6656/v1", model: "Julia-1-BF16" },
  openrouter: { baseUrl: "https://openrouter.ai/api/alpha/decisions", model: "typesafe/jev-1.14" },
} as const;

/**
 * User-scoped config, outside any package checkout. Pi reconciles git packages with
 * `git clean -fdx`, so a config inside the checkout is deleted on every update.
 * Mirrors getAgentDir() without importing the host: the config directory can be
 * relocated with --agent-dir or PI_CODING_AGENT_DIR, so resolve it per call.
 */
export function configPath(env: NodeJS.ProcessEnv = process.env): string {
  const agentDir = env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent");
  return join(agentDir, "extensions", EXTENSION_NAME, "config.json");
}

/** Built-in local defaults, used only when no config file exists yet. */
export const DEFAULT_CONFIG: ConfigFile = {
  provider: "local",
  baseUrl: "http://127.0.0.1:6656/v1",
  model: "Julia-1-BF16",
  timeoutMs: 10_000,
  outputJudge: false,
};

export function configExists(path = configPath()): boolean {
  return existsSync(path);
}

/** A missing file falls back to local defaults; a malformed one still fails loudly. */
export function readConfigFile(path = configPath()): ConfigFile {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { ...DEFAULT_CONFIG };
    throw new Error(`Could not read ${path}: ${error instanceof Error ? error.message : String(error)}`);
  }
  try {
    const parsed: unknown = JSON.parse(text);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("config.json must contain an object");
    return parsed as ConfigFile;
  } catch (error) {
    throw new Error(`Could not load ${path}: ${error instanceof Error ? error.message : String(error)}. Fix it, or delete it to fall back to local defaults.`);
  }
}

export function applySetting(file: ConfigFile, id: string, value: string): ConfigFile {
  switch (id) {
    case "provider": {
      const provider = value === "openrouter" ? "openrouter" : "local";
      return provider === file.provider ? file : { ...file, provider, ...PROVIDER_DEFAULTS[provider] };
    }
    case "baseUrl": return { ...file, baseUrl: value };
    case "model": return { ...file, model: value };
    case "apiKey": return value ? { ...file, apiKey: value } : { ...file, apiKey: undefined };
    case "timeoutMs": return Number(value) > 0 ? { ...file, timeoutMs: Number(value) } : file;
    case "outputJudge": return { ...file, outputJudge: value === "on" };
    default: return file;
  }
}

/** Validate first so a rejected value never reaches disk; the rename keeps the file whole on failure. */
export function saveConfigFile(file: ConfigFile, path = configPath()): void {
  if (file.outputJudge !== undefined && typeof file.outputJudge !== "boolean") throw new Error("outputJudge must be on or off");
  readConfig(process.env, file);
  const tmp = `${path}.tmp`;
  try {
    mkdirSync(dirname(path), { recursive: true });
    // 0600: the file may hold an OpenRouter key.
    writeFileSync(tmp, `${JSON.stringify(file, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
    renameSync(tmp, path);
  } catch (error) {
    try { rmSync(tmp, { force: true }); } catch { /* A stale temp file must not mask the save error. */ }
    throw new Error(`Could not save ${path}: ${error instanceof Error ? error.message : String(error)}`);
  }
}
