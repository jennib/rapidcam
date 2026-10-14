import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildLintContext, lintDocumentFast, profileHoleFinding } from "../src/cam/lint";
import { type CAMOperation, DEFAULTS } from "../src/cam/types";
import { applyFile, type RcamFile } from "../src/io/fileio";
import { CADDocument } from "../src/model/document";
import { CircleEntity, RectEntity } from "../src/model/entities";

/**
 * A hole picked for an OUTSIDE profile is a hole cut the wrong way round, and it says so in the
 * words that fix it.
 *
 * Found by doing what the empty-canvas hint says: import a plate with two holes (an SVG, so
 * everything arrives selected), press Add Toolpath, and export. The default toolpath is Profile
 * (outside) and it was prefilled with the plate AND both circles. Pre-flight said "sweeps through
 * rectangle, which needs 6mm of clearance and has 0mm ... Space the geometry, cut the parts in
 * separate setups, or profile with a smaller tool". None of that is the fix: the circles want their
 * own Profile (inside). It is the first thing a newcomer does and the first error they meet.
 *
 * Same severity as the error it replaces; only the diagnosis changes. The cases that must NOT
 * change carry as much weight: two real neighbours too close together still get the old finding.
 */

const op = (over: Partial<CAMOperation>): CAMOperation =>
  ({
    id: "op1",
    name: "Profile (outside) 1",
    type: "profile",
    side: "outside",
    ...DEFAULTS,
    entityIds: [],
    diameter: 6,
    depth: -3,
    ...over,
  }) as CAMOperation;

/** A 100 x 80 plate with two 10 mm holes in it. */
function plate() {
  const doc = new CADDocument({ width: 400, height: 400 });
  doc.stockThickness = 12;
  const outline = doc.add(new RectEntity({ x: 20, y: 20 }, { x: 120, y: 100 }));
  const a = doc.add(new CircleEntity({ x: 50, y: 60 }, 5));
  const b = doc.add(new CircleEntity({ x: 90, y: 60 }, 5));
  return { doc, outline, a, b };
}

const run = (doc: CADDocument) => lintDocumentFast(buildLintContext(doc));
const holes = (doc: CADDocument) => run(doc).filter((f) => f.code === "profile-outside-hole");
const collisions = (doc: CADDocument) => run(doc).filter((f) => f.code === "profile-collision");

describe("holes picked for an outside profile", () => {
  it("are reported as holes, with the count and what they sit in", () => {
    const { doc, outline, a, b } = plate();
    doc.operations = [op({ entityIds: [outline.id, a.id, b.id] })];
    const f = holes(doc);
    expect(f).toHaveLength(1);
    expect(f[0].severity).toBe("error"); // as the collision error it replaces was
    expect(f[0].opId).toBe("op1");
    expect(f[0].params).toMatchObject({
      name: "Profile (outside) 1",
      count: 2,
      names: "rectangle",
    });
    expect(f[0].entityIds).toEqual(expect.arrayContaining([a.id, b.id, outline.id]));
  });

  it("do not ALSO raise the generic collision error: one voice, and the right one", () => {
    const { doc, outline, a, b } = plate();
    doc.operations = [op({ entityIds: [outline.id, a.id, b.id] })];
    expect(collisions(doc)).toHaveLength(0);
  });

  it("say what to do, in the app's own words, and not the generic advice", () => {
    const { doc, outline, a, b } = plate();
    doc.operations = [op({ entityIds: [outline.id, a.id, b.id] })];
    const msg = holes(doc)[0].message;
    expect(msg).toContain("2 picked shapes sit inside rectangle");
    expect(msg).toContain("loose plugs");
    expect(msg).toContain("Profile (inside)");
    expect(msg).not.toMatch(/separate setups|smaller tool|Space the geometry/);
  });

  it("use the singular for one hole", () => {
    const { doc, outline, a } = plate();
    doc.operations = [op({ entityIds: [outline.id, a.id] })];
    const msg = holes(doc)[0].message;
    expect(msg).toContain("1 picked shape sits inside rectangle");
    expect(msg).toContain("as a hole, use Profile (inside)");
  });

  it("are reported even when only the holes are picked (the plate is not in the op)", () => {
    const { doc, a, b } = plate();
    doc.operations = [op({ entityIds: [a.id, b.id] })];
    expect(holes(doc)).toHaveLength(1);
    expect(holes(doc)[0].params).toMatchObject({ count: 2 });
  });
});

describe("and what must not change", () => {
  it("the right way round is clean: outline outside, holes in a toolpath of their own, inside", () => {
    const { doc, outline, a, b } = plate();
    doc.operations = [
      op({ id: "o1", name: "Outline", entityIds: [outline.id] }),
      op({ id: "o2", name: "Holes", side: "inside", entityIds: [a.id, b.id] }),
    ];
    expect(holes(doc)).toHaveLength(0);
    expect(collisions(doc)).toHaveLength(0);
  });

  it("the plate alone is clean: the holes only matter once they are picked", () => {
    const { doc, outline } = plate();
    doc.operations = [op({ entityIds: [outline.id] })];
    expect(holes(doc)).toHaveLength(0);
  });

  it("two real neighbours too close together still get the old collision finding", () => {
    const doc = new CADDocument({ width: 400, height: 400 });
    doc.stockThickness = 12;
    const a = doc.add(new RectEntity({ x: 20, y: 20 }, { x: 50, y: 50 }));
    doc.add(new RectEntity({ x: 54, y: 20 }, { x: 84, y: 50 }));
    doc.operations = [op({ entityIds: [a.id] })];
    expect(collisions(doc)).toHaveLength(1);
    expect(holes(doc)).toHaveLength(0);
  });

  it("a hole picked for an INSIDE profile is not a hole being cut the wrong way", () => {
    const { doc, a } = plate();
    doc.operations = [op({ side: "inside", entityIds: [a.id] })];
    expect(holes(doc)).toHaveLength(0);
  });
});

describe("the same finding for the dialog, before Apply", () => {
  it("is returned for a probe built from the picked shapes", () => {
    const { doc, outline, a, b } = plate();
    const probe = op({ id: "__reachProbe__", entityIds: [outline.id, a.id, b.id] });
    const f = profileHoleFinding(doc, probe);
    expect(f).not.toBeNull();
    expect(f?.params).toMatchObject({ count: 2 });
    // The probe is not an operation of the document, so it must not point at one.
    expect(f?.opId).toBeUndefined();
  });

  it("is null once the holes are taken out of the pick", () => {
    const { doc, outline } = plate();
    expect(
      profileHoleFinding(doc, op({ id: "__reachProbe__", entityIds: [outline.id] })),
    ).toBeNull();
  });

  it("is null for an inside profile", () => {
    const { doc, a, b } = plate();
    const probe = op({ id: "__reachProbe__", side: "inside", entityIds: [a.id, b.id] });
    expect(profileHoleFinding(doc, probe)).toBeNull();
  });
});

describe("the examples we ship", () => {
  // A new error that fires on something we ship is a regression with our own name on it. The rule
  // only means anything run over what is shipped.
  it("raise no hole-in-an-outside-profile finding", () => {
    let checked = 0;
    for (const f of readdirSync("examples").filter((n) => n.endsWith(".rcam"))) {
      const doc = new CADDocument({ width: 10, height: 10 });
      applyFile(doc, JSON.parse(readFileSync(`examples/${f}`, "utf8")) as RcamFile);
      expect(holes(doc), f).toEqual([]);
      if (doc.operations.some((o) => o.type === "profile" && o.side === "outside")) checked++;
    }
    // Control: some of them DO have an outside profile, or the loop proved nothing.
    expect(checked).toBeGreaterThan(5);
  });
});
