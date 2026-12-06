import { describe, expect, it } from "vitest";
import { type CiRun, type PromoteFacts, promoteMode, promoteVerdict } from "../scripts/promoteVerdict";

describe("promoteMode: a lost flag never pushes", () => {
  it("pushes nothing with no flags", () => {
    expect(promoteMode([], {})).toEqual({ push: false, target: "origin/main" });
  });

  it("pushes with --yes, to the given commit", () => {
    expect(promoteMode(["--yes"], {}).push).toBe(true);
    expect(promoteMode(["abc123", "--yes"], {})).toEqual({ push: true, target: "abc123" });
  });

  it("--dry-run wins over --yes", () => {
    expect(promoteMode(["--yes", "--dry-run"], {}).push).toBe(false);
  });

  // What the script really receives from PowerShell (measured): the `--` is
  // dropped, npm keeps the flag as its own config and passes it only as env.
  it("PowerShell `npm run promote -- --dry-run`: no argv, npm_config_dry_run set: no push", () => {
    expect(promoteMode([], { npm_config_dry_run: "true" }).push).toBe(false);
    expect(promoteMode([], { npm_config_dry_run: "true", npm_config_yes: "true" }).push).toBe(false);
  });

  it("PowerShell `npm run promote -- --yes`: no argv, npm_config_yes set: pushes", () => {
    expect(promoteMode([], { npm_config_yes: "true" }).push).toBe(true);
  });
});

const SHA = "a".repeat(40);
const PROD = "b".repeat(40);
const pass: CiRun = { headSha: SHA, event: "push", status: "completed", conclusion: "success" };

function facts(over: Partial<PromoteFacts> = {}): PromoteFacts {
  return { sha: SHA, productionSha: PROD, productionIsAncestor: true, shaIsBehindProduction: false, ciRuns: [pass], ...over };
}

describe("promoteVerdict", () => {
  it("promotes a fast-forward whose push CI passed", () => {
    expect(promoteVerdict(facts()).ok).toBe(true);
  });

  it("refuses when production is already there", () => {
    expect(promoteVerdict(facts({ productionSha: SHA })).ok).toBe(false);
  });

  it("refuses an older commit — that is a rollback, done in Vercel", () => {
    const v = promoteVerdict(facts({ shaIsBehindProduction: true, productionIsAncestor: false }));
    expect(v.ok).toBe(false);
    expect(v.reason).toMatch(/Rollback/);
  });

  it("refuses a non-fast-forward (production has a commit main lacks)", () => {
    expect(promoteVerdict(facts({ productionIsAncestor: false })).ok).toBe(false);
  });

  it("refuses with no CI run at all", () => {
    expect(promoteVerdict(facts({ ciRuns: [] })).ok).toBe(false);
  });

  it("does not accept a green run for a DIFFERENT commit", () => {
    expect(promoteVerdict(facts({ ciRuns: [{ ...pass, headSha: PROD }] })).ok).toBe(false);
  });

  it("does not accept a pull_request run in place of the push run", () => {
    expect(promoteVerdict(facts({ ciRuns: [{ ...pass, event: "pull_request" }] })).ok).toBe(false);
  });

  it("refuses while CI is still running", () => {
    const running = { ...pass, status: "in_progress", conclusion: "" };
    expect(promoteVerdict(facts({ ciRuns: [running] })).ok).toBe(false);
  });

  it("refuses when any push run for the commit failed, even beside a green re-run", () => {
    const failed = { ...pass, conclusion: "failure" };
    expect(promoteVerdict(facts({ ciRuns: [failed, pass] })).ok).toBe(false);
  });
});
