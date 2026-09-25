import { describe, expect, it } from "vitest";
import { type CiRun, type PromoteFacts, promoteVerdict } from "../scripts/promoteVerdict";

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
