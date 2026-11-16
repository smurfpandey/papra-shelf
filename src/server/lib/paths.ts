// The repo root, found by walking up to the nearest package.json instead of
// counting "../". Three modules need it — env.ts (.env), web.ts (dist/web) and
// migrate.ts (migrations) — and all three must keep working whether the server
// runs from src/server (tsx) or dist/server (node), and whether a module sits
// at the top of src/server or one folder down.
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";

let cached: string | undefined;

export function repoRoot(): string {
  if (cached) return cached;
  for (let dir = import.meta.dirname; ; dir = dirname(dir)) {
    if (existsSync(join(dir, "package.json"))) {
      cached = dir;
      return dir;
    }
    const parent = dirname(dir);
    // dirname() is a fixed point at the filesystem root: stop there instead of
    // looping, and fail loudly — a missing package.json is a packaging bug.
    if (parent === dir) throw new Error(`no package.json above ${import.meta.dirname}`);
  }
}
