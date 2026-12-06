/**
 * Whether a commit on `main` may go to production — the pure half of
 * `scripts/promote.ts`, kept apart so the refusals are tested rather than
 * asserted in prose.
 */

/** One row of `gh run list --json headSha,event,status,conclusion`. */
export interface CiRun {
  headSha: string;
  event: string;
  status: string;
  conclusion: string;
}

export interface PromoteFacts {
  /** The commit being promoted (full sha). */
  sha: string;
  /** Where `production` points now (full sha). */
  productionSha: string;
  /** `git merge-base --is-ancestor production sha` — false means production has commits main lacks. */
  productionIsAncestor: boolean;
  /** `git merge-base --is-ancestor sha production` — the commit is already live, or older than what is. */
  shaIsBehindProduction: boolean;
  /** CI runs reported for the commit. May include rows for OTHER commits: a query can match loosely. */
  ciRuns: CiRun[];
}

export type PromoteVerdict =
  | { ok: true; reason: string }
  | { ok: false; reason: string };

export interface PromoteMode {
  /** True only when the caller asked to push and did not also ask for a dry run. */
  push: boolean;
  /** The commit-ish to promote. */
  target: string;
}

/**
 * Read the command line, failing SAFE: a lost flag must never push.
 *
 * From PowerShell, `npm run promote -- --dry-run` reaches npm as
 * `run promote --dry-run`: PowerShell drops the bare `--` before `npm.ps1`
 * sees it, npm takes the flag as its OWN config, and the script gets no
 * arguments at all. That once pushed production from a "dry run". npm does pass
 * what it took on as `npm_config_<name>`, so those count too, and pushing needs
 * an explicit `--yes`: with no flags, nothing is pushed.
 */
export function promoteMode(argv: string[], env: Record<string, string | undefined>): PromoteMode {
  const flag = (name: string) =>
    argv.includes(`--${name}`) || env[`npm_config_${name.replace(/-/g, "_")}`] === "true";
  return {
    push: flag("yes") && !flag("dry-run"),
    target: argv.find((a) => !a.startsWith("--")) ?? "origin/main",
  };
}

export function promoteVerdict(f: PromoteFacts): PromoteVerdict {
  if (f.sha === f.productionSha) {
    return { ok: false, reason: `production is already at ${f.sha.slice(0, 7)} — nothing to promote.` };
  }
  if (f.shaIsBehindProduction) {
    return {
      ok: false,
      reason:
        `${f.sha.slice(0, 7)} is older than what is live. Production never moves backwards here — ` +
        "roll back with Vercel's Instant Rollback instead.",
    };
  }
  if (!f.productionIsAncestor) {
    return {
      ok: false,
      reason:
        "production has commits that main does not (a hotfix?). Merge production into main first; " +
        "promote only ever fast-forwards, so staging is always a superset of what is live.",
    };
  }
  // Only a PUSH run on exactly this commit counts. A pull_request run tested the
  // merge with a main that may since have moved, and a row for any other sha is
  // the wrong run — the kind of stale row that has reported false success here before.
  const runs = f.ciRuns.filter((r) => r.headSha === f.sha && r.event === "push");
  if (runs.length === 0) {
    return { ok: false, reason: `no CI run found for a push of ${f.sha.slice(0, 7)} to main.` };
  }
  if (runs.some((r) => r.status !== "completed")) {
    return { ok: false, reason: `CI for ${f.sha.slice(0, 7)} is still running — wait for it.` };
  }
  if (runs.some((r) => r.conclusion !== "success")) {
    return { ok: false, reason: `CI for ${f.sha.slice(0, 7)} did not pass.` };
  }
  return { ok: true, reason: `CI passed for ${f.sha.slice(0, 7)}; production fast-forwards to it.` };
}
