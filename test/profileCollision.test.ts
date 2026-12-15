/**
 * Issue #27: an outside profile cuts BESIDE the part, so it destroys material a
 * full tool diameter past the drawn line. Nest two parts closer than that and
 * cutting the first machines the edge off the second — both toolpaths valid,
 * program posts clean, loss visible only on the finished parts.
 *
 * The tests that matter here are the ones that must NOT fire. A collision check
 * that reports every drilled plate gets switched off, and then it guards
 * nothing; so the hole-in-a-part case and the comfortably-spaced case carry as
 * much weight as the gouge itself.
 */
import { test, expect } from "vitest";
import { CADDocument } from "../src/model/document";
import { RectEntity, CircleEntity } from "../src/model/entities";
import { type CAMOperation, DEFAULTS } from "../src/cam/types";
import { buildLintContext, lintGCode } from "../src/cam/lint";

function profileOp(entityIds: string[], diameter: number, over: Partial<CAMOperation> = {}) {
  return {
    ...DEFAULTS,
    id: "op-collide",
    name: "Cutout",
    type: "profile",
    entityIds,
    side: "outside",
    diameter,
    depth: -5,
    ...over,
  } as CAMOperation;
}

/** Two 30mm squares whose facing edges are `gap` apart. */
function twoSquares(gap: number): { doc: CADDocument; a: RectEntity; b: RectEntity } {
  const doc = new CADDocument({ width: 400, height: 400 });
  doc.stockThickness = 12;
  const a = doc.add(new RectEntity({ x: 20, y: 20 }, { x: 50, y: 50 }));
  const b = doc.add(new RectEntity({ x: 50 + gap, y: 20 }, { x: 50 + gap + 30, y: 50 }));
  return { doc, a, b };
}

const collisions = (doc: CADDocument) =>
  lintGCode("", buildLintContext(doc)).filter((f) => f.code === "profile-collision");

test("an outside profile whose cutter reaches the neighbour is an error", () => {
  // ⌀6 tool: the cut reaches 2·r = 6mm beyond the outline. A 4mm gap is inside that.
  const { doc, a, b } = twoSquares(4);
  doc.operations.push(profileOp([a.id], 6, { finishPass: true }));

  const found = collisions(doc);
  expect(found).toHaveLength(1);
  expect(found[0].severity).toBe("error");
  // Both sides of the collision are highlighted, not just the op's own part.
  expect(found[0].entityIds).toEqual(expect.arrayContaining([a.id, b.id]));
  // The advice carries the two numbers that let you fix it without guessing.
  // 6.2, not 6: the ROUGHING lap is offset by toolR + finishAllowance and the
  // cutter sweeps its radius around that, so the far edge sits at
  // 2·toolR + allowance. Pinning the .2 keeps the allowance inside the reach —
  // dropping it would under-report every roughed profile by exactly that much.
  // With the finishing pass ON: off, the allowance is stored but never cut.
  expect(found[0].message).toContain("6.2mm of clearance");
  expect(found[0].message).toContain("has 4mm");
});

test("the finish allowance is part of the reach, not a rounding detail", () => {
  // Same tool, same parts, allowance the only variable: a 6.5mm gap clears a
  // ⌀6 cut with no allowance (reach 6) and not one leaving 1mm on the wall
  // (reach 7). This is the assertion above stated as a difference, so it cannot
  // pass on a check that ignores the allowance and happens to round to 6.2.
  const clean = twoSquares(6.5);
  clean.doc.operations.push(profileOp([clean.a.id], 6, { finishAllowance: 0 }));
  expect(collisions(clean.doc)).toHaveLength(0);

  const roughed = twoSquares(6.5);
  roughed.doc.operations.push(
    profileOp([roughed.a.id], 6, { finishPass: true, finishAllowance: 1 }),
  );
  expect(collisions(roughed.doc)).toHaveLength(1);

  // The same allowance STORED with the finishing pass off is not cut — the post
  // reads finishAllowance(op), which is 0 then — so it is not reach either. A new
  // toolpath stores 0.2 with the pass off, and reading it raw here once made
  // every nest one cutter apart a false collision error.
  const stored = twoSquares(6.5);
  stored.doc.operations.push(
    profileOp([stored.a.id], 6, { finishPass: false, finishAllowance: 1 }),
  );
  expect(collisions(stored.doc)).toHaveLength(0);
});

test("parts exactly one cutter apart along a long edge only touch: no collision", () => {
  // The kerf-tight nest, as a carcass sheet is cut: the default op stores a
  // 0.2mm allowance with the finishing pass off, which is not cut, so the
  // neighbour one cutter away is touched, not gouged. Reading that allowance
  // raw made this a false error ("needs 3.38mm, has 3.18mm").
  const doc = new CADDocument({ width: 400, height: 600 });
  doc.stockThickness = 18;
  const a = doc.add(new RectEntity({ x: 20, y: 20 }, { x: 120, y: 420 }));
  doc.add(new RectEntity({ x: 120 + 3.175, y: 20 }, { x: 220 + 3.175, y: 420 }));
  doc.operations.push(profileOp([a.id], 3.175));
  expect(collisions(doc)).toHaveLength(0);
  // A hundredth closer, as a real nester's rounding left one pair of a carcass
  // sheet: still only touching.
  const real = new CADDocument({ width: 400, height: 600 });
  real.stockThickness = 18;
  const r1 = real.add(new RectEntity({ x: 20, y: 20 }, { x: 120, y: 420 }));
  real.add(new RectEntity({ x: 120 + 3.165, y: 20 }, { x: 220 + 3.165, y: 420 }));
  real.operations.push(profileOp([r1.id], 3.175));
  expect(collisions(real)).toHaveLength(0);
  // Control: 0.1mm closer is a real gouge, and still an error.
  const close = new CADDocument({ width: 400, height: 600 });
  close.stockThickness = 18;
  const c = close.add(new RectEntity({ x: 20, y: 20 }, { x: 120, y: 420 }));
  close.add(new RectEntity({ x: 120 + 3.075, y: 20 }, { x: 220 + 3.075, y: 420 }));
  close.operations.push(profileOp([c.id], 3.175));
  expect(collisions(close)).toHaveLength(1);
});

test("NEGATIVE CONTROL: the same parts spaced clear of the cutter pass", () => {
  const { doc, a } = twoSquares(20);
  doc.operations.push(profileOp([a.id], 6));
  expect(collisions(doc)).toHaveLength(0);
});

test("the gap that matters is the CUTTER's reach, not the tool radius", () => {
  // 4mm gap clears a ⌀3 tool (reach 3mm) and not a ⌀6 (reach 6mm). Same geometry,
  // so this isolates the tool as the variable and pins the factor at 2·r — a
  // check written against radius alone would pass both and miss half of every gouge.
  const near = twoSquares(4);
  near.doc.operations.push(profileOp([near.a.id], 3));
  expect(collisions(near.doc)).toHaveLength(0);

  const wide = twoSquares(4);
  wide.doc.operations.push(profileOp([wide.a.id], 6));
  expect(collisions(wide.doc)).toHaveLength(1);
});

test("a hole INSIDE the part is not a victim of the part's own outside profile", () => {
  // The false positive that would make this check useless: every plate with a
  // drilled hole. The hole sits in the hollow the swept band excludes, so
  // subtracting the nominal outline is what makes this pass.
  const doc = new CADDocument({ width: 400, height: 400 });
  doc.stockThickness = 12;
  const plate = doc.add(new RectEntity({ x: 50, y: 50 }, { x: 110, y: 110 }));
  doc.add(new CircleEntity({ x: 80, y: 80 }, 5));
  doc.operations.push(profileOp([plate.id], 6));

  expect(collisions(doc)).toHaveLength(0);
});

test("a hidden neighbour is not a victim — hidden geometry is not cut", () => {
  // machinable.ts's rule, the AutoCAD one: a layer that is off does not plot.
  // Nothing is standing there to damage, only stock.
  const { doc, a, b } = twoSquares(4);
  b.visible = false;
  doc.operations.push(profileOp([a.id], 6));
  expect(collisions(doc)).toHaveLength(0);

  // Positive control on the mechanism: the SAME geometry visible does fire, so
  // the pass above is the visibility rule and not a broken fixture.
  b.visible = true;
  expect(collisions(doc)).toHaveLength(1);
});

test("an inside profile sweeps inward, and is judged against what is inside", () => {
  // A ring cut on the inside of a big square: the cutter sweeps into the middle,
  // so a small part parked there is at risk, and one outside the square is not.
  const doc = new CADDocument({ width: 400, height: 400 });
  doc.stockThickness = 12;
  const frame = doc.add(new RectEntity({ x: 40, y: 40 }, { x: 120, y: 120 }));
  const inner = doc.add(new CircleEntity({ x: 80, y: 46 }, 3)); // near the inside edge
  const outside = doc.add(new CircleEntity({ x: 80, y: 150 }, 3)); // clear of the frame
  doc.operations.push(profileOp([frame.id], 6, { side: "inside" }));

  const found = collisions(doc);
  expect(found).toHaveLength(1);
  expect(found[0].entityIds).toEqual(expect.arrayContaining([frame.id, inner.id]));
  expect(found[0].entityIds).not.toContain(outside.id);
});

/**
 * The inverse of the case above, and the one the header warns about: the op is
 * on the SMALL shape and the enclosing outline is the candidate victim.
 *
 * An inside profile's swept band is `nominal − inflate(nominal, −reach)` — an
 * annulus that lies, by construction, strictly inside the op's own outline.
 * Anything that CONTAINS that outline therefore contains the whole band, so a
 * plain area intersection reports the part a bore is drilled into as the bore's
 * victim, every time. The outside branch is guarded (it subtracts `nominal`, so
 * a hole in the hollow is not a victim); the inside branch has no counterpart.
 *
 * Driven in the app first: a 60x60 square with a centred 20mm bore and a 3mm
 * cutter — 20mm of clearance on every side — reports a blocking pre-flight
 * ERROR reading "needs 3mm of clearance from that outline and has 0mm".
 */
test("a bore inside a part does not collide with the part it is bored into", () => {
  const doc = new CADDocument({ width: 400, height: 400 });
  doc.stockThickness = 12;
  const plate = doc.add(new RectEntity({ x: 40, y: 40 }, { x: 100, y: 100 }));
  // Dead centre, 20mm clear of every edge — nothing a 3mm cutter can reach.
  const bore = doc.add(new CircleEntity({ x: 70, y: 70 }, 10));
  doc.operations.push(profileOp([bore.id], 3, { side: "inside" }));

  expect(collisions(doc)).toHaveLength(0);

  // Control: the same op DOES still have to fire on something genuinely inside
  // its swept band, or this test would pass by disabling the check.
  const victim = doc.add(new CircleEntity({ x: 70, y: 61 }, 1));
  const found = collisions(doc);
  expect(found).toHaveLength(1);
  expect(found[0].entityIds).toEqual(expect.arrayContaining([bore.id, victim.id]));
  expect(found[0].entityIds).not.toContain(plate.id);
});

test("one op naming several shapes does not say the same sentence twice", () => {
  // Two parts in one outside-profile op, both the same distance from the same neighbour between
  // them: the finding listed "sweeps through rectangle ... has 4mm" word for word twice, with
  // nothing to say which part either half referred to. Found by driving the app, not by a unit
  // test. (It was first found with two BORES in a plate, but a bore picked for an outside profile is
  // a hole cut the wrong way round and now has its own finding, profile-outside-hole; the
  // sentence-level dedupe belongs to genuine neighbours, which is what this builds.)
  const doc = new CADDocument({ width: 400, height: 400 });
  doc.stockThickness = 12;
  const a = doc.add(new RectEntity({ x: 20, y: 20 }, { x: 50, y: 50 }));
  const between = doc.add(new RectEntity({ x: 54, y: 20 }, { x: 84, y: 50 }));
  const b = doc.add(new RectEntity({ x: 88, y: 20 }, { x: 118, y: 50 }));
  doc.operations.push(profileOp([a.id, b.id], 6));

  const found = collisions(doc);
  expect(found).toHaveLength(1);
  const sentences = found[0].message.split(". An outside profile")[0].split("; ");
  expect(sentences).toHaveLength(1);
  // Both parts and the neighbour are still highlighted, so deduplicating the TEXT has not
  // narrowed what the canvas points at.
  expect(found[0].entityIds).toEqual(expect.arrayContaining([a.id, b.id, between.id]));
});

test("but genuinely different clearances are still listed separately", () => {
  // The control: dedupe must key on the sentence, not on the op, or a second
  // victim at a different distance would vanish from the report.
  const doc = new CADDocument({ width: 400, height: 400 });
  doc.stockThickness = 12;
  const a = doc.add(new RectEntity({ x: 100, y: 20 }, { x: 130, y: 50 }));
  doc.add(new RectEntity({ x: 134, y: 20 }, { x: 164, y: 50 })); // 4mm to the right
  doc.add(new RectEntity({ x: 70, y: 20 }, { x: 98, y: 50 })); // 2mm to the left
  doc.operations.push(profileOp([a.id], 6));
  const found = collisions(doc);
  expect(found).toHaveLength(1);
  const sentences = found[0].message.split(". An outside profile")[0].split("; ");
  expect(sentences).toHaveLength(2);
  expect(found[0].message).toContain("has 4mm");
  expect(found[0].message).toContain("has 2mm");
});

