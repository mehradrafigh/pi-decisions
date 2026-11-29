import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { applySetting, configPath, readConfigFile, saveConfigFile } from "../src/settings.ts";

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

test("switching provider also selects compatible endpoint and model defaults", () => {
  const customized = { ...base, model: "custom-model", baseUrl: "http://127.0.0.1:8080/v1" };
  assert.deepEqual(applySetting(customized, "provider", "local"), customized);
  const local = applySetting(base, "provider", "openrouter");
  assert.deepEqual(local, {
    ...base,
    provider: "openrouter",
    baseUrl: "https://openrouter.ai/api/alpha/decisions",
    model: "typesafe/jev-1.14",
  });

  const openrouter = applySetting({ ...local, apiKey: "key" }, "provider", "local");
  assert.equal(openrouter.provider, "local");
  assert.equal(openrouter.baseUrl, base.baseUrl);
  assert.equal(openrouter.model, base.model);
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

test("a missing config falls back to built-in local defaults instead of failing to load", () => {
  const dir = mkdtempSync(join(tmpdir(), "decisions-settings-"));
  const path = join(dir, "config.json");

  const file = readConfigFile(path);
  assert.equal(file.provider, "local");
  assert.equal(file.baseUrl, "http://127.0.0.1:6656/v1");
  assert.equal(file.outputJudge, false);
  // Reading must not create a file: an unexpected one would shadow DECISIONS_* env fallbacks.
  assert.equal(existsSync(path), false);
});

test("a malformed config still fails loudly and names the file", () => {
  const dir = mkdtempSync(join(tmpdir(), "decisions-settings-"));
  const path = join(dir, "config.json");
  writeFileSync(path, "{ not json");
  assert.throws(() => readConfigFile(path), /Could not load .*config\.json/);
});

test("config lives in the Pi agent directory, not the package checkout", () => {
  const previous = process.env.PI_CODING_AGENT_DIR;
  try {
    process.env.PI_CODING_AGENT_DIR = "/tmp/pi-agent-dir";
    assert.equal(configPath(), join("/tmp/pi-agent-dir", "extensions", "pi-decisions", "config.json"));
    delete process.env.PI_CODING_AGENT_DIR;
    assert.match(configPath(), /[/\\]\.pi[/\\]agent[/\\]extensions[/\\]pi-decisions[/\\]config\.json$/);
  } finally {
    if (previous !== undefined) process.env.PI_CODING_AGENT_DIR = previous;
  }
});
