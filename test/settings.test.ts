import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { applySetting, readConfigFile, saveConfigFile } from "../src/settings.ts";

const base = { provider: "local" as const, baseUrl: "http://127.0.0.1:6656/v1", model: "Julia-1-BF16", timeoutMs: 10_000 };

test("applies typed settings and round-trips them through config.json", () => {
  const dir = mkdtempSync(join(tmpdir(), "decisions-settings-"));
  const path = join(dir, "config.json");
  writeFileSync(path, JSON.stringify(base));

  let file = readConfigFile(path);
  file = applySetting(file, "timeoutMs", "20000");
  file = applySetting(file, "outputJudge", "on");
  file = applySetting(file, "model", "other-model");
  saveConfigFile(file, path);

  const saved = JSON.parse(readFileSync(path, "utf8"));
  assert.equal(saved.timeoutMs, 20000);
  assert.equal(saved.outputJudge, true);
  assert.equal(saved.model, "other-model");
});

test("refuses to write a config the client would reject", () => {
  const dir = mkdtempSync(join(tmpdir(), "decisions-settings-"));
  const path = join(dir, "config.json");
  writeFileSync(path, JSON.stringify(base));

  // Remote destination for the local provider is rejected by readConfig before anything is written.
  assert.throws(() => saveConfigFile({ ...base, baseUrl: "https://example.com/v1" }, path), /loopback/);
  assert.throws(() => saveConfigFile({ ...base, timeoutMs: 5 }, path), /timeoutMs/);
  assert.equal(JSON.parse(readFileSync(path, "utf8")).baseUrl, base.baseUrl);
});
