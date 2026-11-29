import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { isBuiltin, stripTypeScriptTypes } from "node:module";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { PARAMETERS } from "../src/extension.ts";

const root = fileURLToPath(new URL("../", import.meta.url));

test("package has no third-party dependencies or installation hooks", async () => {
  const pkg = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
  for (const field of ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies", "bundledDependencies"]) {
    assert.equal(Object.keys(pkg[field] ?? {}).length, 0, `${field} requires explicit user approval`);
  }
  for (const hook of ["preinstall", "install", "postinstall", "prepare"]) assert.equal(pkg.scripts[hook], undefined);
  assert.match(pkg.version, /^\d+\.\d+\.\d+$/);
  assert.deepEqual(pkg.pi.extensions, ["./src/extension.ts"]);
  assert.ok(pkg.files.includes("config.example.json"));
});

test("config.json is packaged and contains the required provider settings", async () => {
  const config = JSON.parse(await readFile(join(root, "config.example.json"), "utf8"));
  assert.ok(["local", "openrouter"].includes(config.provider));
  assert.equal(typeof config.baseUrl, "string");
  assert.equal(typeof config.model, "string");
  assert.equal(config.timeoutMs === undefined || Number.isInteger(config.timeoutMs), true);
});

test("runtime imports use only Node built-ins or local files after native type stripping", async () => {
  async function checkDirectory(directory: string) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) await checkDirectory(path);
      else if (entry.isFile() && entry.name.endsWith(".ts")) {
        const source = stripTypeScriptTypes(await readFile(path, "utf8"));
        // Guard static imports/re-exports. The optional host test deliberately imports
        // the already-installed Pi entry dynamically; it does not fetch a dependency.
        for (const match of source.matchAll(/\b(?:from\s*|import\s*)["']([^"']+)["']/g)) {
          assert.ok(match[1].startsWith(".") || isBuiltin(match[1]), `${path}: unapproved runtime import ${match[1]}`);
        }
      }
    }
  }
  for (const directory of ["src", "test", "scripts", ".pi/extensions"]) await checkDirectory(join(root, directory));
});

test("plain JSON Schema retains required fields, question types and strict bounds", () => {
  const schema = JSON.parse(JSON.stringify(PARAMETERS));
  assert.equal(schema.type, "object");
  assert.equal(schema.additionalProperties, false);
  assert.deepEqual(schema.required, ["state", "questions"]);
  const questions = schema.properties.questions;
  assert.equal(questions.minProperties, 1);
  assert.equal(questions.maxProperties, 16);
  assert.equal(questions.additionalProperties, false);
  const variants = Object.values(questions.patternProperties)[0] as any;
  assert.deepEqual(variants.anyOf.map((v: any) => v.properties.type.const), ["choice", "score", "noul"]);
  assert.equal(variants.anyOf[0].properties.criteria.maxProperties, 20);
  assert.equal(variants.anyOf[1].properties.criteria.maxItems, 10);
  assert.deepEqual(variants.anyOf[2].required, ["type", "instructions"]);
});
