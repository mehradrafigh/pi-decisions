import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { readConfig, type ConfigFile } from "./client.ts";

export const CONFIG_PATH = fileURLToPath(new URL("../config.json", import.meta.url));

export const ON_OFF = ["off", "on"];
export const TIMEOUT_VALUES = ["1000", "2000", "5000", "10000", "20000", "60000"];
export const PROVIDER_VALUES = ["local", "openrouter"];

export function readConfigFile(path = CONFIG_PATH): ConfigFile {
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("config.json must contain an object");
    return parsed as ConfigFile;
  } catch (error) {
    throw new Error(`Could not load pi-decisions config.json: ${error instanceof Error ? error.message : String(error)}`);
  }
}

export function applySetting(file: ConfigFile, id: string, value: string): ConfigFile {
  switch (id) {
    case "provider": return { ...file, provider: value === "openrouter" ? "openrouter" : "local" };
    case "baseUrl": return { ...file, baseUrl: value };
    case "model": return { ...file, model: value };
    case "timeoutMs": return Number(value) > 0 ? { ...file, timeoutMs: Number(value) } : file;
    case "outputJudge": return { ...file, outputJudge: value === "on" };
    default: return file;
  }
}

/** Validate first so a rejected value never reaches disk; the rename keeps the file whole on failure. */
export function saveConfigFile(file: ConfigFile, path = CONFIG_PATH): void {
  if (file.outputJudge !== undefined && typeof file.outputJudge !== "boolean") throw new Error("outputJudge must be on or off");
  readConfig(process.env, file);
  const tmp = `${path}.tmp`;
  try {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(tmp, `${JSON.stringify(file, null, 2)}\n`, "utf8");
    renameSync(tmp, path);
  } catch (error) {
    try { rmSync(tmp, { force: true }); } catch { /* A stale temp file must not mask the save error. */ }
    throw new Error(`Could not save ${path}: ${error instanceof Error ? error.message : String(error)}`);
  }
}
