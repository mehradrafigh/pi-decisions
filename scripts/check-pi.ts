import assert from "node:assert/strict";
import { access, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { constants } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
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
const { discoverAndLoadExtensions } = await import(pathToFileURL(host.entry).href);
const root = fileURLToPath(new URL("../", import.meta.url));
const agentDir = await mkdtemp(join(tmpdir(), "pi-decisions-loader-"));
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
  console.log(`Pi ${host.version}: project extension, plain JSON Schema, output hook, branch-aware journal hooks and /decisions command loaded successfully. No project dependencies installed.`);
} finally {
  await rm(agentDir, { recursive: true, force: true });
}
