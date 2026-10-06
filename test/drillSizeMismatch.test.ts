import { describe, expect, it } from "vitest";
import { buildLintContext, lintDocumentFast } from "../src/cam/lint";
import { DEFAULTS, type CAMOperation, type ToolDef } from "../src/cam/types";
import { CADDocument } from "../src/model/document";
import { CircleEntity, RectEntity } from "../src/model/entities";

/**
 * A Drill hole is as wide as the TOOL, not the circle it was picked from.
 *
 * Found by building the "drill a ring of holes" guide: a 10 mm circle drilled with the default 6 mm
 * tool exported one plunge at the centre (G0 X70 Y90, G1 Z-12), a 6 mm hole, and pre-flight said
 * nothing. Drill is the right op for a hole the size of the tool and the wrong one for any other, and
 * the drawing gives no hint, because the circle looks like the hole it is going to be.
 *
 * Warning, not error: drilling a smaller pilot hole at each circle and cutting it to size afterwards is
 * ordinary, so a circle that another toolpath in the same job also cuts is left alone.
 */

const op = (over: Partial<CAMOperation>): CAMOperation =>
  ({
    id: "d1",
    name: "Drill 1",
    type: "drill",
    ...DEFAULTS,
    entityIds: [],
    depth: -12,
    diameter: 6,
    ...over,
  }) as CAMOperation;

const docWith = (diameters: number[], tool = 6) => {
  const doc = new CADDocument({ width: 200, height: 150 });
  doc.stockThickness = 12;
  const circles = diameters.map((d, i) => doc.add(new CircleEntity({ x: 30 + i * 30, y: 60 }, d / 2)));
  doc.operations.push(op({ entityIds: circles.map((c) => c.id), diameter: tool }));
  return { doc, circles };
};

const findings = (doc: CADDocument) =>
  lintDocumentFast(buildLintContext(doc)).filter((f) => f.code === "drill-size-mismatch");

describe("a drill toolpath whose circles are not the tool's size", () => {
  it("is reported: a 10 mm circle with the 6 mm tool makes a 6 mm hole", () => {
    const { doc } = docWith([10]);
    const f = findings(doc);
    expect(f).toHaveLength(1);
    expect(f[0].severity).toBe("warning");
    expect(f[0].params).toMatchObject({ name: "Drill 1", count: 1, tool: 6, sizes: "⌀10mm" });
  });

  it("says what to do, in the app's own words", () => {
    const msg = findings(docWith([10]).doc)[0].message;
    expect(msg).toContain("Drill 1");
    expect(msg).toMatch(/⌀10mm/);
    expect(msg).toMatch(/⌀6mm/);
    expect(msg).toContain("Profile (inside)");
  });

  it("is reported for a circle SMALLER than the tool too: the hole comes out bigger than drawn", () => {
    expect(findings(docWith([3]).doc)).toHaveLength(1);
  });

  it("counts the circles that disagree and lists their sizes once each", () => {
    const f = findings(docWith([6, 8, 10, 10]).doc);
    expect(f).toHaveLength(1);
    expect(f[0].params).toMatchObject({ count: 3, tool: 6, sizes: "⌀8mm, ⌀10mm" });
  });

  // ── the controls ────────────────────────────────────────────────────────────────────────────

  it("says nothing when the circle IS the tool's size", () => {
    expect(findings(docWith([6]).doc)).toHaveLength(0);
  });

  it("says nothing within a hair of the tool's size (drawn numbers are rarely exact)", () => {
    expect(findings(docWith([6.05]).doc)).toHaveLength(0);
  });

  it("says nothing for a profile or a pocket: those cut the size that was drawn", () => {
    const doc = new CADDocument({ width: 200, height: 150 });
    doc.stockThickness = 12;
    const c = doc.add(new CircleEntity({ x: 70, y: 90 }, 5));
    doc.operations.push(op({ type: "profile", side: "inside", entityIds: [c.id], name: "Profile 1" }));
    doc.operations.push(op({ type: "pocket", entityIds: [c.id], name: "Pocket 1", id: "p2" }));
    expect(findings(doc)).toHaveLength(0);
  });

  it("leaves a circle alone when another toolpath in the job also cuts it (pilot hole, then bore)", () => {
    const { doc, circles } = docWith([10]);
    doc.operations.push(
      op({ type: "profile", side: "inside", entityIds: [circles[0].id], name: "Bore", id: "b1" }),
    );
    expect(findings(doc)).toHaveLength(0);
  });

  it("but not when the other toolpath is for a DIFFERENT circle", () => {
    const { doc } = docWith([10]);
    const other = doc.add(new CircleEntity({ x: 150, y: 60 }, 5));
    doc.operations.push(
      op({ type: "profile", side: "inside", entityIds: [other.id], name: "Bore", id: "b1" }),
    );
    expect(findings(doc)).toHaveLength(1);
  });

  it("ignores a picked shape that is not a circle: drill only ever uses circles", () => {
    const doc = new CADDocument({ width: 200, height: 150 });
    const r = doc.add(new RectEntity({ x: 10, y: 10 }, { x: 60, y: 40 }));
    doc.operations.push(op({ entityIds: [r.id] }));
    expect(findings(doc)).toHaveLength(0);
  });

  it("measures against the LIBRARY tool's diameter, not the stale number on the operation", () => {
    const { doc } = docWith([10]);
    const tool = {
      id: "t10",
      name: "10mm",
      toolType: "end-mill",
      diameter: 10,
      feedrate: 1000,
      plungeRate: 300,
      spindleSpeed: 18000,
      safeZ: 5,
    } as unknown as ToolDef;
    doc.tools = [tool];
    doc.operations[0].toolId = "t10"; // op.diameter still says 6
    expect(findings(doc)).toHaveLength(0);
  });
});
