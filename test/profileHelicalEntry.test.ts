/**
 * A profile enters a closed contour by ramping down along it, not by driving the
 * tool straight in. How long that ramp is: test/profileRampLength.test.ts. Run with: npx vitest run test/profileHelicalEntry.test.ts
 *
 * Before this, every profile pass began `G1 Z<depth> F<plungeRate>` — an axial
 * plunge into solid stock at each stepdown, with a non-centre-cutting end mill
 * as likely as not. Pocket entries have spiralled since they were written; the
 * profile path simply never got the same treatment, on any shape.
 *
 * What's pinned here is the shape of the entry and, as much as the behaviour
 * itself, the three cases that must KEEP plunging: a lead-in owns the entry, a
 * finishing lap drops into cleared kerf, and a helix may never descend past a
 * tab it would otherwise machine away.
 */

import { test, expect } from "vitest";
import { CADDocument } from "../src/model/document";
import { CircleEntity, RectEntity } from "../src/model/entities";
import { generateGCode } from "../src/cam/gcode";
import type { CAMOperation } from "../src/cam/types";

function op(entityIds: string[], extra: Partial<CAMOperation> = {}): CAMOperation {
  return {
    id: "op1",
    name: "op1",
    type: "profile",
    side: "outside",
    entityIds,
    diameter: 3.175,
    depth: -6,
    stepdown: 2,
    feedrate: 800,
    plungeRate: 300,
    spindleSpeed: 12000,
    safeZ: 5,
    ...extra,
  } as CAMOperation;
}

/** A 60mm square profiled with the given options. */
function squareGcode(extra: Partial<CAMOperation> = {}): string[] {
  const doc = new CADDocument({ width: 100, height: 100 });
  doc.stockThickness = 6;
  const r = doc.add(new RectEntity({ x: 20, y: 20 }, { x: 80, y: 80 }));
  doc.operations = [op([r.id], extra)];
  return generateGCode(doc.operations, doc).split("\n");
}

/** A circle profiled with the given options. */
function circleGcode(extra: Partial<CAMOperation> = {}): string[] {
  const doc = new CADDocument({ width: 100, height: 100 });
  doc.stockThickness = 6;
  const c = doc.add(new CircleEntity({ x: 50, y: 50 }, 20));
  doc.operations = [op([c.id], { side: "inside", ...extra })];
  return generateGCode(doc.operations, doc).split("\n");
}

/** Feed moves that change X/Y *and* Z at once — i.e. a spiral. */
const helixMoves = (g: string[]) => g.filter((l) => /^G1 X\S+ Y\S+ Z/.test(l));
/** Helical interpolation proper: an arc that also changes Z. */
const helixArcs = (g: string[]) => g.filter((l) => /^G[23] .*\bZ-?\d/.test(l));
/** A straight descent into the cut at the plunge feed. */
const plunges = (g: string[]) => g.filter((l) => /^G1 Z-\d.*F/.test(l));

// --- the entry ---------------------------------------------------------------
test("a square profile ramps down its own contour instead of plunging", () => {
  const g = squareGcode();
  // Three stepdowns, each a ramp along the last side, up to the lap's start.
  expect(helixMoves(g)).toHaveLength(3);

  // The flat lap after the descent is what actually cuts the wall to size, so
  // the ramp must not have replaced it: four corners, three times over.
  const flat = g.filter((l) => /^G1 X\S+ Y\S+(?! Z)/.test(l) && !/Z/.test(l));
  expect(flat.length).toBeGreaterThanOrEqual(12);
});

test("a circle profile uses real helical interpolation, not a tessellated spiral", () => {
  const g = circleGcode();
  // One G2 with a Z word per stepdown — an arc, not a fan of short segments.
  expect(helixArcs(g)).toHaveLength(3);
  expect(helixMoves(g)).toHaveLength(0);
});

test("a shallower ramp angle buys a longer ramp, never a steeper dive", () => {
  // One 6mm pass around a ~253mm perimeter. At 30° the ramp is 10mm, part of one
  // side; at 1° it is 344mm, a whole lap and 91mm more: two sides, then four.
  const deep = { depth: -6, stepdown: 6 };
  const shallow = helixMoves(squareGcode({ ...deep, rampAngle: 1 }));
  const steep = helixMoves(squareGcode({ ...deep, rampAngle: 30 }));
  expect(steep).toHaveLength(1);
  expect(shallow).toHaveLength(6);
});

// --- the cases that must keep plunging, and the one that must not ------------
test("an ARC lead-in keeps the plunge — the lead is the entry", () => {
  // The arc starts off the contour: spiralling around the contour would cut
  // before the lead had led anything in.
  const g = squareGcode({ leadIn: { type: "arc", length: 3 } });
  expect(helixMoves(g)).toHaveLength(0);
  expect(plunges(g).length).toBeGreaterThan(0);
});

test("a LINEAR lead-in keeps the ramp — it lies on the contour", () => {
  // A linear lead runs back along the entry tangent with no normal offset, so
  // it is the last `length` of the lap cut first: nothing can cut ahead of it,
  // and the arc's reasoning above does not apply. Excluding it from the ramp
  // (which `liType === "none"` did) bought nothing and cost the descent — every
  // stepdown became a full-width axial plunge at the point where the cutter is
  // tangent to the finished wall.
  const g = squareGcode({ leadIn: { type: "linear", length: 3 } });
  expect(helixMoves(g)).toHaveLength(3);

  // What Linear still buys is where the lap starts: mid-side rather than at the
  // corner a bare profile begins on. That is the whole of the difference now.
  const bare = squareGcode();
  const firstXY = (g2: string[]) => g2.find((l) => /^G0 X\S+ Y/.test(l));
  expect(firstXY(g)).not.toBe(firstXY(bare));
  // The ramp runs up to the midpoint of the offset top edge, where the lap starts.
  expect(helixMoves(g)[0]).toMatch(/^G1 X50 Y81\.588 /);

  // The ramp is a cutting move and has to carry the cutting feed, not the plunge
  // rate it descends from.
  const firstCut = g.find((l) => /^G1 X\S+ Y\S+ Z/.test(l));
  expect(firstCut).toMatch(/F800$/);
});

test("the finishing lap plunges, because its centre sits in the rough kerf", () => {
  const g = squareGcode({ finishPass: true, finishAllowance: 0.3 });
  // Roughing still spirals...
  expect(helixMoves(g).length).toBeGreaterThan(0);
  // ...and the last descent to full depth is a plunge, into stock already cut.
  const lastPlunge = plunges(g).at(-1);
  expect(lastPlunge).toMatch(/^G1 Z-6/);
});

test("a helix never descends past a tab it would machine away", () => {
  // 6mm stock cut through at -6 with 2mm tabs: tab tops sit at Z-4, so no
  // descending move on a tabbed pass may go below that.
  const g = squareGcode({
    depth: -6,
    stepdown: 2,
    tabs: { enabled: true, count: 4, width: 8, height: 2 },
  });
  for (const line of helixMoves(g)) {
    const z = Number(/Z(-?\d+(?:\.\d+)?)/.exec(line)![1]);
    expect(z, `helix cut to ${z}, below the Z-4 tab tops: ${line}`).toBeGreaterThanOrEqual(-4);
  }
  // Positive control: the tabs are real, and the pass below them still happens.
  expect(g.some((l) => /^G1 Z-4/.test(l))).toBe(true);
  expect(g.some((l) => /^G1 Z-6/.test(l))).toBe(true);
});

// --- feeds -------------------------------------------------------------------
test("the spiral cuts at the cutting feed, not the plunge feed", () => {
  const g = squareGcode();
  const first = helixMoves(g)[0];
  // A descent that inherited plungeRate as its modal feed would crawl around the
  // whole contour at 300mm/min.
  expect(first).toContain("F800");
});

test("the approach to the previous floor is still a plunge-rate move", () => {
  const g = squareGcode();
  // Rapid to just above the last floor, then FEED down to it — the tool is over
  // stock it has already cut, but a rapid into it would still be a crash.
  const i = g.findIndex((l) => /^G1 Z-2 F300$/.test(l));
  expect(i).toBeGreaterThan(0);
  expect(g[i - 1]).toMatch(/^G0 Z-1\.5$/);
});
