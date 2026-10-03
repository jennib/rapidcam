// The pre-push gate: lint and the type checks, before anything leaves this machine.
//
// Why it exists. CI runs e2e on pull requests only, so a direct push to `main` is the one way to
// land a change that no browser test has seen, and between 2026-09-28 and 10-01 nine commits did
// exactly that; one of them turned `Type check & build` red for seven minutes over a type error
// that `tsc` would have named in seconds. The rule is still "everything reaches `main` through a
// pull request". This is the cheap net under that rule, not a replacement for it.
//
// Why only this much. `npm run validate` (the whole unit suite and a build) takes minutes, and a
// gate that slow is a gate people bypass. Lint and both type checks take seconds, and they are the
// checks whose failure cost the most for the least. The unit suite and e2e stay with CI.
//
// Wired by `.githooks/pre-push`; `npm install` points git at that folder (scripts/install-hooks.mjs).
// `git push --no-verify` skips it, and is for when you mean to.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

/** What runs, in order. Every entry must be an npm script; test/prePushHook.test.ts holds that line. */
export const CHECKS = ["npm run lint", "npm run typecheck"];

/** An all-zero object id is how git says "this ref is being deleted". */
const isDeletion = (sha) => /^0+$/.test(sha);

/**
 * `stdin` is what git hands a pre-push hook: one `<local ref> <local sha> <remote ref> <remote sha>`
 * line per ref being pushed. Anything being pushed needs the checks; a push that only deletes refs
 * (a merged branch) does not. No lines at all means the hook was run by hand, which means check.
 */
export function needsChecks(stdin) {
  const refs = stdin
    .split("\n")
    .map((line) => line.trim().split(/\s+/))
    .filter((fields) => fields.length >= 2 && fields[1] !== "");
  if (refs.length === 0) return true;
  return refs.some((fields) => !isDeletion(fields[1]));
}

function readStdin() {
  try {
    return readFileSync(0, "utf8");
  } catch {
    return ""; // a terminal, or nothing piped in: run by hand
  }
}

/**
 * The hook's whole behaviour, returning the exit status git acts on (non-zero stops the push).
 * `spawn` and `out` are injectable so a test can drive it without running lint for real.
 */
export function runChecks(stdin, { spawn = spawnSync, out = console } = {}) {
  if (!needsChecks(stdin)) return 0;
  out.log("pre-push: lint and type check (the unit and e2e suites run in CI)");
  for (const command of CHECKS) {
    const result = spawn(command, { shell: true, stdio: "inherit" });
    if (result.status !== 0) {
      out.error(
        `\npre-push: \`${command}\` failed, so nothing was pushed. Fix it, or push with --no-verify if you mean to.`,
      );
      return result.status ?? 1;
    }
  }
  return 0;
}

// Only when run as the hook, never when a test imports it.
if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) process.exit(runChecks(readStdin()));
