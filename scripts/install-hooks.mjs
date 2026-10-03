// Point git at the versioned hooks in `.githooks` (run by `npm install`, through "prepare").
//
// Never a reason to fail an install: a Vercel build or a source tarball has no `.git`, and a
// checkout where `git` itself is unavailable has nothing to configure. Both are a quiet no-op.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";

const HOOKS = ".githooks";

if (existsSync(".git") && existsSync(HOOKS)) {
  const current = spawnSync("git", ["config", "--get", "core.hooksPath"], { encoding: "utf8" });
  if (current.stdout?.trim() !== HOOKS) {
    const set = spawnSync("git", ["config", "core.hooksPath", HOOKS]);
    if (set.status === 0) console.log(`git hooks: pre-push check enabled (${HOOKS}/pre-push)`);
  }
}
process.exit(0);
