import { describe, it, expect } from "vitest";
import { CADDocument } from "../src/model/document";
import { RectEntity } from "../src/model/entities";
import { buildLintContext, lintDocumentFast } from "../src/cam/lint";
import { DEFAULTS, type CAMOperation } from "../src/cam/types";

/**
 * Parts one cut apart share a cut line (sharedLineTabs.test.ts); closer is a
 * collision error. Between one cut and two, the cutter overlaps itself down the
 * strip between them: wasted sheet, a wasted pass, tabs eaten from both sides.
 * Pre-flight says so, and names the gap that would share the line.
 */

const D = 3.175;

function doc(gap: number, over: Partial<CAMOperation> = {}): CADDocument {
  const d = new CADDocument({ width: 600, height: 500 });
  d.stockThickness = 18;
  const ids: string[] = [];
  for (let i = 0; i < 3; i++) {
    const x0 = 10 + i * (100 + gap);
    ids.push(d.add(new RectEntity({ x: x0, y: 10 }, { x: x0 + 100, y: 410 })).id);
  }
  d.operations.push({
    ...DEFAULTS,
    id: "p",
    name: "Profile parts out",
    type: "profile",
    side: "outside",
    toolType: "end-mill",
    diameter: D,
    depth: -18,
    entityIds: ids,
    ...over,
  } as CAMOperation);
  return d;
}

const findings = (d: CADDocument, code: string) =>
  lintDocumentFast(buildLintContext(d)).filter((f) => f.code === code);

describe("parts nested between one cut and two apart", () => {
  it("is a warning naming the gap that shares the line", () => {
    const f = findings(doc(4.5), "profile-gap-nearly-shared");
    expect(f).toHaveLength(1);
    expect(f[0].severity).toBe("warning");
    expect(f[0].params?.count).toBe(2); // three parts in a row: two neighbouring pairs
    expect(f[0].message).toMatch(/4\.5\d?mm apart/);
    expect(f[0].message).toContain("Set the gap to 3.18mm");
    expect(f[0].entityIds).toHaveLength(3);
  });

  it("counts a finishing allowance as part of the cut", () => {
    // 3.175 + 0.325 = 3.5 needed. At 4mm the parts are just over one cut apart.
    const on = { finishPass: true, finishAllowance: 0.325 };
    const f = findings(doc(4, on), "profile-gap-nearly-shared");
    expect(f).toHaveLength(1);
    expect(f[0].message).toContain("Set the gap to 3.5mm");
    // And a stored allowance with the finishing pass OFF is not cut, so not counted:
    // 3.5mm apart is then over one cut (3.175) and warns, never a collision.
    const off = { finishPass: false, finishAllowance: 0.325 };
    expect(findings(doc(3.5, off), "profile-collision")).toHaveLength(0);
    expect(findings(doc(3.5, off), "profile-gap-nearly-shared")).toHaveLength(1);
  });

  it.each([
    ["exactly one cut — the shared line", D],
    ["exactly two cuts", 2 * D],
    ["well apart", 20],
  ])("is quiet at %s", (_, gap) => {
    expect(findings(doc(gap), "profile-gap-nearly-shared")).toHaveLength(0);
    expect(findings(doc(gap), "profile-collision")).toHaveLength(0);
  });

  it("leaves a gap under one cut to the collision error", () => {
    expect(findings(doc(0.5 * D), "profile-gap-nearly-shared")).toHaveLength(0);
    expect(findings(doc(0.5 * D), "profile-collision")).toHaveLength(1);
  });
});
