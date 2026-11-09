import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
let checked = 0;
async function checkDirectory(path: string) {
  for (const entry of await readdir(path, { withFileTypes: true })) {
    const file = join(path, entry.name);
    if (entry.isDirectory()) await checkDirectory(file);
    else if (entry.isFile() && /\.(ts|js)$/.test(entry.name)) {
      const result = spawnSync(process.execPath, ["--check", file], { stdio: "inherit" });
      if (result.error) throw result.error;
      if (result.status !== 0) process.exit(result.status ?? 1);
      checked++;
    }
  }
}
for (const directory of ["src", "test", "scripts", ".pi/extensions"]) await checkDirectory(join(root, directory));
console.log(`Node syntax checks passed for ${checked} files. This is not static TypeScript typechecking.`);
