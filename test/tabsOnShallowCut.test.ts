import { describe, it, expect } from "vitest";
import { CADDocument } from "../src/model/document";
import { RectEntity } from "../src/model/entities";
import { buildLintContext, lintDocumentFast } from "../src/cam/lint";
import { DEFAULTS, type CAMOperation } from "../src/cam/types";

/**
 * Tabs that can never hold anything.
 *
 * Found by building a real part in the app: a 4 x 3 inch plate on a 1/2 inch
 * blank, with the profile left at the dialog's default 3mm depth. Pre-flight
 * passed clean. Turning tabs ON — an explicit request to keep the part bridged
 * to the sheet while it is cut out — still passed clean, even though the cut
 * reaches 3mm into 12.7mm stock and frees nothing.
 *
 * This is `tab-width-under-tool` from the other side. That check catches a tab
 * the cutter machines away; this one catches a tab with no job, and both end the
 * same way — the user finds out when the part leaves the machine.
 *
 * Depth alone is deliberately NOT the signal: a shallow profile is an ordinary
 * rebate or groove. Tabs are what make it contradictory, because tabs have
 * exactly one purpose.
 */

function profileOp(over: Partial<CAMOperation>): CAMOperation {
  return {
    id: "op1",
    name: "Profile (outside) 1",
    type: "profile",
    side: "outside",
    ...DEFAULTS,
    entityIds: [],
    depth: -3,
    tabs: { enabled: true, count: 4, width: 10, height: 2 },
    ...over,
  } as CAMOperation;
}

function docWith(op: CAMOperation, thickness = 12.7): CADDocument {
  const doc = new CADDocument({ width: 400, height: 300 });
  const plate = doc.add(new RectEntity({ x: 0, y: 0 }, { x: 100, y: 75 }));
  doc.stockThickness = thickness;
  doc.operations.push({ ...op, entityIds: [plate.id] });
  return doc;
}

const findings = (doc: CADDocument) =>
  lintDocumentFast(buildLintContext(doc)).filter((f) => f.code === "tabs-on-shallow-cut");

describe("tabs on a cut that never goes through", () => {
  it("is reported", () => {
    // The case driven in the app: 3mm of cut into a 12.7mm blank, tabs on.
    expect(findings(docWith(profileOp({})))).toHaveLength(1);
  });

  it("says which numbers disagree, so the user can tell which one they meant", () => {
    const f = findings(docWith(profileOp({})))[0];
    expect(f.severity).toBe("error");
    expect(f.message).toContain("3mm");
    expect(f.message).toContain("12.7mm");
    // Both ways out, because the checker cannot know which setting was the slip.
    expect(f.message).toMatch(/depth/i);
    expect(f.message).toMatch(/turn the tabs off/i);
  });

  it("says nothing when the cut DOES go through", () => {
    // The control. Without it, a check that fired on every tabbed profile would
    // pass the test above perfectly.
    expect(findings(docWith(profileOp({ depth: -12.7 })))).toHaveLength(0);
    // ...and a cut deeper than the stock is through as well.
    expect(findings(docWith(profileOp({ depth: -15 })))).toHaveLength(0);
  });

  it("says nothing about a shallow profile with tabs OFF", () => {
    // The second control, and the one that keeps this from being noise: a
    // shallow profile on its own is an ordinary rebate or decorative groove.
    // Only the tabs make it a contradiction.
    expect(
      findings(docWith(profileOp({ tabs: { enabled: false, count: 4, width: 10, height: 2 } }))),
    ).toHaveLength(0);
  });

  it("does not fire on a laser, where a profile cuts through by definition", () => {
    const doc = docWith(profileOp({}));
    doc.machineKind = "laser";
    expect(findings(doc)).toHaveLength(0);
  });

  it("is exactly at the stock thickness, not a hair inside it", () => {
    // Floating point: a 12.7mm depth on 12.7mm stock must read as through.
    // `seversOutline` carries the epsilon; this pins that the check uses it
    // rather than a bare `>=` that a rounding error can flip.
    // 5e-7 short of through: inside seversOutline's 1e-6 epsilon, but not sitting
    // exactly on it, which would make this test balance on a rounding error.
    expect(findings(docWith(profileOp({ depth: -12.6999995 })))).toHaveLength(0);
    expect(findings(docWith(profileOp({ depth: -12.5 })))).toHaveLength(1);
  });
});
