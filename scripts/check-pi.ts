import assert from "node:assert/strict";
import { access, mkdtemp, readFile, realpath, rm, stat } from "node:fs/promises";
import { constants } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";
import { stripVTControlCharacters } from "node:util";
import { configPath } from "../src/settings.ts";
import { renderModalFrame } from "../src/modal-frame.ts";
import { GUIDELINES, OUTPUT_SCHEMA, PARAMETERS } from "../src/extension.ts";

// Reuse an explicitly installed Pi host. Never download or install it for tests.
async function findPi() {
  const candidates = process.env.PI_PACKAGE_DIR ? [process.env.PI_PACKAGE_DIR] : [];
  if (!process.env.PI_PACKAGE_DIR) {
    for (const dir of (process.env.PATH ?? "").split(delimiter).filter(Boolean)) {
      try {
        const executable = join(dir, process.platform === "win32" ? "pi.cmd" : "pi");
        await access(executable, constants.X_OK);
        candidates.push(dirname(await realpath(executable)));
        break;
      } catch { /* Keep searching PATH. */ }
    }
  }
  for (let dir of candidates) {
    while (true) {
      try {
        const pkg = JSON.parse(await readFile(join(dir, "package.json"), "utf8"));
        if (["@earendil-works/pi-coding-agent", "@mariozechner/pi-coding-agent"].includes(pkg.name) && typeof pkg.main === "string") {
          return { entry: join(dir, pkg.main), version: pkg.version };
        }
      } catch { /* Walk up from the installed executable to its package root. */ }
      const parent = dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  }
  throw new Error("An existing Pi installation is required. Put pi on PATH or set PI_PACKAGE_DIR. Nothing will be installed automatically.");
}

const host = await findPi();
const { discoverAndLoadExtensions, initTheme } = await import(pathToFileURL(host.entry).href);
const requireHost = createRequire(host.entry);
const tuiTools = await import(pathToFileURL(requireHost.resolve("@earendil-works/pi-tui")).href);
const { getThemeByName } = await import(pathToFileURL(join(dirname(host.entry), "modes/interactive/theme/theme.js")).href);
initTheme("dark", false);
const theme = getThemeByName("dark");
assert.ok(theme);
for (const width of [12, 40, 86, 120]) {
  const lines = renderModalFrame(width, [theme.fg("accent", "模型 😀 é"), "x".repeat(300)], ["Ctrl-S save"], theme, tuiTools);
  for (const line of lines) assert.equal(tuiTools.visibleWidth(line), width, "ANSI and wide Unicode must not shift the frame");
}
const root = fileURLToPath(new URL("../", import.meta.url));
const agentDir = await mkdtemp(join(tmpdir(), "pi-decisions-loader-"));
const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
process.env.PI_CODING_AGENT_DIR = agentDir;
try {
  const result = await discoverAndLoadExtensions([], root, agentDir);
  assert.deepEqual(result.errors, []);
  const loaded = result.extensions.find((e: { resolvedPath: string }) => e.resolvedPath === join(root, ".pi/extensions/decisions.ts"));
  assert.ok(loaded, "Project extension must be discovered");
  const tool = loaded.tools.get("decide")?.definition;
  assert.ok(tool);
  assert.deepEqual(tool.promptGuidelines, GUIDELINES);
  assert.deepEqual(tool.parameters, PARAMETERS);
  assert.deepEqual(tool.outputSchema, OUTPUT_SCHEMA);
  assert.equal(tool.exposure, "direct");
  assert.ok(loaded.commands.has("decisions"));
  assert.ok(loaded.handlers.has("tool_result"), "Automatic output hook must be registered");
  assert.ok(loaded.handlers.has("session_tree"), "Journal must follow branch navigation");
  const command = loaded.commands.get("decisions");
  const notices: string[] = [];
  async function modal(drive: (component: any, closed: () => boolean) => void | Promise<void>) {
    let closed = false;
    await command.handler("config", {
      mode: "tui", hasUI: true,
      ui: {
        notify: (message: string) => notices.push(message), setStatus() {},
        async custom(factory: any) {
          const component = await factory({ requestRender() {} }, theme, tuiTools.getKeybindings(), () => { closed = true; });
          component.focused = true;
          await drive(component, () => closed);
          assert.ok(closed, "Test interaction must close the modal");
        },
      },
    });
  }
  const down = "\x1b[B";
  const enter = "\r";
  const escape = "\x1b";
  const ctrlS = "\x13";
  const editModel = (component: any, model: string, submit = true) => {
    component.handleInput(down); component.handleInput(down); component.handleInput(enter);
    component.handleInput("\x01"); component.handleInput("\x0b");
    component.handleInput(model);
    if (submit) component.handleInput(enter);
  };
  await modal(async (component) => {
    for (const width of [20, 40, 86, 120]) {
      const lines = component.render(width);
      const plain = lines.map(stripVTControlCharacters);
      assert.equal(plain[0], `╭${"─".repeat(width - 2)}╮`);
      for (const line of lines) assert.equal(tuiTools.visibleWidth(line), width);
      for (const line of plain.slice(1, -1)) assert.ok(line.startsWith("│ ") && line.endsWith(" │"));
      assert.ok(plain.at(-1).startsWith("╰") && plain.at(-1).endsWith("╯"));
      assert.match(plain.at(-1), /Ctrl-S save/);
      if (width >= 86) assert.match(plain.join("\n"), /Save changes/);
    }
    editModel(component, "cancelled-model", false);
    component.handleInput(escape); // Cancel only the unsubmitted field.
    component.handleInput(escape); // Close modal.
  });
  await assert.rejects(readFile(configPath(), "utf8"), { code: "ENOENT" });
  await modal(async (component, closed) => {
    editModel(component, "local-custom-model");
    assert.equal(closed(), false, "Autosave should not close the modal");
    assert.equal(JSON.parse(await readFile(configPath(), "utf8")).model, "local-custom-model");
    component.handleInput(escape);
  });
  assert.equal(JSON.parse(await readFile(configPath(), "utf8")).model, "local-custom-model");
  await modal(async (component) => {
    for (let i = 0; i < 4; i++) component.handleInput(down); // Timeout.
    component.handleInput(enter);
    assert.equal(JSON.parse(await readFile(configPath(), "utf8")).timeoutMs, 20_000);
    component.handleInput(down); component.handleInput(enter); // Output judging.
    assert.equal(JSON.parse(await readFile(configPath(), "utf8")).outputJudge, true);
    component.handleInput(down); component.handleInput(enter); // Explicit Save still works.
  });
  const savedLocal = await readFile(configPath(), "utf8");
  await modal((component, closed) => {
    assert.match(component.render(86).map(stripVTControlCharacters).join("\n"), /local-custom-model/);
    component.handleInput(enter); // Provider opens an actual picker, not a cycle.
    assert.match(component.render(86).map(stripVTControlCharacters).join("\n"), /openrouter/);
    component.handleInput(down); component.handleInput(enter);
    assert.match(component.render(86).map(stripVTControlCharacters).join("\n"), /Pending changes/);
    component.handleInput(ctrlS); // Missing key must keep the modal open and file unchanged.
    assert.equal(closed(), false);
    assert.match(component.render(86).map(stripVTControlCharacters).join("\n"), /Not saved/);
    component.handleInput(escape);
  });
  assert.equal(await readFile(configPath(), "utf8"), savedLocal);
  await modal((component) => {
    component.handleInput(enter); component.handleInput(down); component.handleInput(enter);
    editModel(component, "openrouter-custom-model");
    component.handleInput(down); component.handleInput(enter); // Key input.
    component.handleInput("synthetic-test-key");
    assert.ok(!component.render(86).join("\n").includes("synthetic-test-key"));
    // Extended terminal protocol shortcut also commits the still-open text input.
    component.handleInput("\x1b[115;5u");
  });
  const saved = JSON.parse(await readFile(configPath(), "utf8"));
  assert.equal(saved.provider, "openrouter");
  assert.equal(saved.model, "openrouter-custom-model");
  assert.equal(saved.apiKey, "synthetic-test-key");
  if (process.platform !== "win32") assert.equal((await stat(configPath())).mode & 0o777, 0o600);
  assert.ok(notices.some((notice) => notice.includes("saved to config.json")));
  await modal((component) => {
    assert.match(component.render(86).map(stripVTControlCharacters).join("\n"), /openrouter-custom-model/);
    component.handleInput(escape);
  });
  await modal(async (component) => {
    editModel(component, "openrouter-autosaved-model");
    assert.equal(JSON.parse(await readFile(configPath(), "utf8")).model, "openrouter-autosaved-model");
    component.handleInput(escape);
  });
  await modal((component) => {
    assert.match(component.render(86).map(stripVTControlCharacters).join("\n"), /openrouter-autosaved-model/);
    component.handleInput(escape);
  });
  console.log(`Pi ${host.version}: extension loaded; real-host modal borders, provider picker, model editing, masked key, autosave/reopen, explicit save and cancel/error persistence checks passed. No dependencies installed.`);
} finally {
  if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
  await rm(agentDir, { recursive: true, force: true });
}
