import { describe, expect, it } from "vitest";
import { generateGCode } from "../src/cam/gcode";
import { parseGcodePath } from "../src/cam/gcodePath";
import { buildLintContext, type LintFinding, lintDocumentFast } from "../src/cam/lint";
import { applyDrillToProfileInside, planDrillToProfileInside } from "../src/cam/lintFix";
import { DEFAULTS, type CAMOperation, type ToolDef } from "../src/cam/types";
import { CADDocument } from "../src/model/document";
import { CircleEntity } from "../src/model/entities";

/**
 * The one-click fix on the drill-size warning: "Cut N holes to size with Profile (inside)".
 *
 * Asked for after "if I drill a 5 mm hole with a 3 mm bit, shouldn't the hole come out 5 mm?". A Drill
 * plunges once at the centre, so it does not; a Profile (inside) circles the bit round the hole and
 * does. The warning already said so in words. The fix does it: the circles bigger than the bit leave
 * the drill for a new Profile (inside) with the same tool, placed straight after it.
 *
 * Offered only where it is right. Not for a circle smaller than the bit (no bit cuts a hole smaller
 * than itself), and not for a twist drill, which cannot cut with its side.
 */

const drill = (over: Partial<CAMOperation>): CAMOperation =>
  ({
    id: "d1",
    name: "Drill 1",
    type: "drill",
    ...DEFAULTS,
    side: "outside",
    entityIds: [],
    depth: -12,
    diameter: 3,
    ...over,
  }) as CAMOperation;

/** Circles in a row, all picked for one drill with a `tool` mm bit. */
const docWith = (diameters: number[], tool = 3, over: Partial<CAMOperation> = {}) => {
  const doc = new CADDocument({ width: 200, height: 150 });
  doc.stockThickness = 12;
  const circles = diameters.map((d, i) => doc.add(new CircleEntity({ x: 30 + i * 30, y: 60 }, d / 2)));
  doc.operations.push(drill({ entityIds: circles.map((c) => c.id), diameter: tool, ...over }));
  return { doc, circles };
};

const finding = (doc: CADDocument): LintFinding | undefined =>
  lintDocumentFast(buildLintContext(doc)).find((f) => f.code === "drill-size-mismatch");

/** Plan and apply the finding's fix, as the export service does. */
const fix = (doc: CADDocument, name = "Profile (inside) 1"): CAMOperation => {
  const f = finding(doc);
  if (!f?.fix) throw new Error("no fix offered");
  const plan = planDrillToProfileInside(doc, f.fix);
  if (!plan) throw new Error("fix did not apply");
  return applyDrillToProfileInside(doc, plan, name);
};

/**
 * The hole the posted program cuts round (cx, cy): the farthest the tool centre gets from it while
 * cutting, plus the tool's radius, doubled. Read off the G-code, not the operation.
 */
const cutDiameter = (gcode: string, cx: number, cy: number, tool: number): number => {
  let far = 0;
  for (const s of parseGcodePath(gcode).segments) {
    if (s.rapid) continue;
    for (const p of s.pts) {
      const d = Math.hypot(p.x - cx, p.y - cy);
      if (d < 10) far = Math.max(far, d); // only moves round THIS hole
    }
  }
  return 2 * far + tool;
};

/** Where the program puts the centre of the first hole: the drill's plunge, before the fix. */
const plungeAt = (gcode: string): { x: number; y: number } => {
  const s = parseGcodePath(gcode).segments.find((seg) => seg.plunge);
  if (!s) throw new Error("no plunge");
  return s.pts[0];
};

describe("the drill-size warning offers a fix only where it is the right one", () => {
  it("offers it for a 5 mm circle drilled with a 3 mm end mill", () => {
    const { doc, circles } = docWith([5]);
    const f = finding(doc);
    expect(f?.fix).toEqual({ kind: "drill-to-profile-inside", opId: "d1", entityIds: [circles[0].id] });
  });

  it("names only the circles BIGGER than the bit; the warning still names the smaller one", () => {
    const { doc, circles } = docWith([3, 5, 2]);
    const f = finding(doc);
    expect(f?.entityIds).toEqual([circles[1].id, circles[2].id]);
    expect(f?.fix).toMatchObject({ entityIds: [circles[1].id] });
  });

  it("offers none when every circle is smaller than the bit", () => {
    const f = finding(docWith([2]).doc);
    expect(f).toBeDefined(); // the warning itself still stands
    expect(f?.fix).toBeUndefined();
  });

  it("offers none for a twist drill, which cannot cut with its side", () => {
    const f = finding(docWith([5], 3, { toolType: "drill" }).doc);
    expect(f).toBeDefined();
    expect(f?.fix).toBeUndefined();
  });

  it("goes by the LIBRARY tool's type, not the stale one on the operation", () => {
    const { doc } = docWith([5], 3, { toolId: "t3" });
    doc.tools = [
      {
        id: "t3",
        name: "3mm drill",
        toolType: "drill",
        diameter: 3,
        feedrate: 300,
        plungeRate: 300,
        spindleSpeed: 10000,
        safeZ: 5,
      } as unknown as ToolDef,
    ];
    expect(finding(doc)?.fix).toBeUndefined();
    // The control: the same library entry as an end mill gets the fix.
    doc.tools[0].toolType = "end-mill";
    expect(finding(doc)?.fix).toBeDefined();
  });
});

describe("applying it", () => {
  it("turns a drill whose every circle is too big into a Profile (inside), in the same place", () => {
    const { doc, circles } = docWith([5, 8]);
    doc.operations.unshift(drill({ id: "first", name: "First", entityIds: [] }));
    doc.operations.push(drill({ id: "last", name: "Last", entityIds: [] }));
    const op = fix(doc);
    expect(doc.operations.map((o) => o.id)).toEqual(["first", op.id, "last"]);
    expect(op.id).not.toBe("d1");
    expect(op).toMatchObject({
      type: "profile",
      side: "inside",
      name: "Profile (inside) 1",
      entityIds: [circles[0].id, circles[1].id],
    });
  });

  it("leaves the circles the bit CAN drill on the drill, and puts the new profile straight after it", () => {
    const { doc, circles } = docWith([3, 5, 2]);
    const op = fix(doc);
    expect(doc.operations.map((o) => o.type)).toEqual(["drill", "profile"]);
    expect(doc.operations[0].entityIds).toEqual([circles[0].id, circles[2].id]);
    expect(op.entityIds).toEqual([circles[1].id]);
  });

  it("keeps the tool, feeds and depth, and the formula behind the depth; drops the peck", () => {
    const { doc } = docWith([5], 3, {
      toolId: "t3",
      toolNumber: 4,
      feedrate: 700,
      plungeRate: 150,
      spindleSpeed: 16000,
      depth: -12,
      peckDepth: 2,
      face: "bottom",
      coolant: "mist",
      paramExprs: { depth: "-stock.thickness", peckDepth: "2" },
    });
    const op = fix(doc);
    expect(op).toMatchObject({
      toolId: "t3",
      toolNumber: 4,
      feedrate: 700,
      plungeRate: 150,
      spindleSpeed: 16000,
      depth: -12,
      face: "bottom",
      coolant: "mist",
      paramExprs: { depth: "-stock.thickness" },
    });
    expect(op.peckDepth).toBeUndefined();
    expect(op.paramExprs).not.toHaveProperty("peckDepth");
  });

  it("shares no objects with the drill: editing one later cannot change the other", () => {
    const { doc } = docWith([3, 5], 3, { paramExprs: { depth: "-12" } });
    const op = fix(doc);
    op.paramExprs!.depth = "-6";
    expect(doc.operations[0].paramExprs?.depth).toBe("-12");
  });

  it("clears the warning for the holes it moved", () => {
    const { doc } = docWith([5]);
    fix(doc);
    expect(finding(doc)).toBeUndefined();
  });

  it("cuts the hole the size drawn: a 5 mm circle with a 3 mm bit posts a 5 mm hole", () => {
    const { doc } = docWith([5]);
    // The control: the drill, as it was, plunges once and makes a 3 mm hole.
    const before = generateGCode(doc.operations, doc);
    const c = plungeAt(before);
    expect(cutDiameter(before, c.x, c.y, 3)).toBeCloseTo(3, 3);

    fix(doc);
    const after = generateGCode(doc.operations, doc);
    expect(cutDiameter(after, c.x, c.y, 3)).toBeCloseTo(5, 2);
  });

  it("is refused, changing nothing, once the finding is stale", () => {
    const { doc, circles } = docWith([5]);
    const f = finding(doc)!;
    expect(planDrillToProfileInside(doc, f.fix!)).not.toBeNull(); // the control

    doc.operations[0].entityIds = []; // the circle was taken off the drill meanwhile
    expect(planDrillToProfileInside(doc, f.fix!)).toBeNull();

    doc.operations[0].entityIds = [circles[0].id];
    doc.operations[0].type = "pocket"; // ...or the drill is a drill no longer
    expect(planDrillToProfileInside(doc, f.fix!)).toBeNull();

    doc.operations = [];
    expect(planDrillToProfileInside(doc, f.fix!)).toBeNull();
  });
});
