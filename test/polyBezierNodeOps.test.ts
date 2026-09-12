/**
 * Inserting and deleting a node, and finding where on a chain a click landed
 * (#258).
 *
 * The property that matters for insert is that **the curve does not move**.
 * That is not a nicety: adding a point to shape a curve you have already got
 * right, and having the shape jump, makes the command useless. De Casteljau's
 * split gives it exactly, so the test measures the whole outline before and
 * after rather than checking the new node is merely somewhere sensible.
 *
 * Delete is the opposite case — the curve MUST move, because the span it ran
 * through is gone — so what is pinned there is that the damage is local and
 * that it refuses rather than leaving an entity with nothing to draw.
 */

import { describe, expect, it } from "vitest";
import {
  bezierNode,
  bezierSegmentCount,
  closestOnChain,
  deleteNodeAt,
  flattenBezierChain,
  insertNodeAt,
  nodeIndexById,
  type BezierNode,
} from "../src/model/polyBezier";
import { distToSegment } from "../src/core/geom";
import type { Vec2 } from "../src/core/vec2";

/** An S-bend with both handles genuinely pulled out. */
function chain(): BezierNode[] {
  const a = bezierNode("a", { x: 0, y: 0 });
  const b = bezierNode("b", { x: 60, y: 40 });
  const c = bezierNode("c", { x: 130, y: 10 });
  a.outH = { x: 20, y: 45 };
  b.inH = { x: 35, y: 50 };
  b.outH = { x: 85, y: 30 };
  c.inH = { x: 110, y: -20 };
  c.outH = { x: 150, y: 25 };
  a.inH = { x: -15, y: -20 };
  return [a, b, c];
}

/**
 * Farthest any point of `a` sits from the POLYLINE `b`, not from its nearest
 * vertex.
 *
 * Point-to-segment, and the distinction is not pedantry. `flattenBezierChain`
 * works to a CHORD tolerance, so where a curve is nearly straight one chord
 * spans many millimetres — two samplings of the very same curve then have
 * vertices far apart, and a nearest-VERTEX measure reports ~0.9mm of error
 * between a curve and itself. It did: this file failed on a split that a
 * direct probe showed to be exact to the last decimal. Second time in a day.
 */
function deviation(a: Vec2[], b: Vec2[]): number {
  let worst = 0;
  for (const p of a) {
    let best = Number.POSITIVE_INFINITY;
    for (let i = 0; i + 1 < b.length; i++) best = Math.min(best, distToSegment(p, b[i], b[i + 1]));
    worst = Math.max(worst, best);
  }
  return worst;
}

/** Distance from `p` to the polyline `line`, for the on-the-curve checks. */
const offCurve = (p: Vec2, line: Vec2[]): number => deviation([p], line);

describe("inserting a node leaves the curve exactly where it was", () => {
  for (const t of [0.5, 0.15, 0.85]) {
    it(`splits segment 0 at t=${t} without moving it`, () => {
      const ns = chain();
      const before = flattenBezierChain(ns, false, 0.005);
      const at = insertNodeAt(ns, false, 0, t, "new");

      expect(at).toBe(1);
      expect(ns).toHaveLength(4);
      expect(bezierSegmentCount(ns, false)).toBe(3);

      const after = flattenBezierChain(ns, false, 0.005);
      // Both directions: one alone would pass if a whole span vanished.
      expect(deviation(after, before)).toBeLessThan(0.01);
      expect(deviation(before, after)).toBeLessThan(0.01);
    });
  }

  it("puts the new node ON the curve, not beside it", () => {
    const ns = chain();
    const before = flattenBezierChain(ns, false, 0.005);
    const at = insertNodeAt(ns, false, 1, 0.4, "new");
    expect(offCurve(ns[at].pos, before)).toBeLessThan(0.01);
  });

  it("marks it smooth, because the split really is", () => {
    // Not a choice — de Casteljau hands back control points already collinear
    // through the split. Measured, so `smooth` cannot drift from the geometry.
    const ns = chain();
    const at = insertNodeAt(ns, false, 0, 0.35, "new");
    const n = ns[at];
    expect(n.smooth).toBe(true);
    const inA = Math.atan2(n.inH.y - n.pos.y, n.inH.x - n.pos.x);
    const outA = Math.atan2(n.outH.y - n.pos.y, n.outH.x - n.pos.x);
    expect(Math.abs(Math.abs(inA - outA) - Math.PI)).toBeLessThan(1e-9);
  });

  it("works on the closing segment of a ring", () => {
    const ns = chain();
    const before = flattenBezierChain(ns, true, 0.005);
    const at = insertNodeAt(ns, true, 2, 0.5, "new"); // the wrap segment
    expect(at).toBe(3);
    expect(bezierSegmentCount(ns, true)).toBe(4);
    const after = flattenBezierChain(ns, true, 0.005);
    expect(deviation(after, before)).toBeLessThan(0.01);
  });

  it("refuses a segment that is not there", () => {
    const ns = chain();
    expect(insertNodeAt(ns, false, 9, 0.5, "new")).toBe(-1);
    expect(ns).toHaveLength(3);
  });
});

describe("deleting a node", () => {
  it("removes it and rejoins its neighbours", () => {
    const ns = chain();
    expect(deleteNodeAt(ns, 1)).toBe(true);
    expect(ns.map((n) => n.id)).toEqual(["a", "c"]);
    expect(bezierSegmentCount(ns, false)).toBe(1);
  });

  it("leaves the surviving nodes' own handles alone", () => {
    // The change is local: the two spans either side become one, and nothing
    // further along the chain moves.
    const ns = chain();
    const keptOut = { ...ns[0].outH };
    const keptIn = { ...ns[2].inH };
    deleteNodeAt(ns, 1);
    expect(ns[0].outH).toEqual(keptOut);
    expect(ns[1].inH).toEqual(keptIn);
  });

  it("refuses when it would leave a chain with nothing to draw", () => {
    // Two nodes is one segment; one node is not a curve at all.
    const ns = [bezierNode("a", { x: 0, y: 0 }), bezierNode("b", { x: 10, y: 0 })];
    expect(deleteNodeAt(ns, 0)).toBe(false);
    expect(ns).toHaveLength(2);
  });

  it("refuses an index that names no node", () => {
    const ns = chain();
    expect(deleteNodeAt(ns, 7)).toBe(false);
    expect(deleteNodeAt(ns, -1)).toBe(false);
    expect(ns).toHaveLength(3);
  });
});

describe("finding where on the chain a click landed", () => {
  it("names the segment and the parameter, close enough to split there", () => {
    const ns = chain();
    // Aim at a point taken from the curve itself, 70% of the way along its
    // flattened form. A fixed index was a guess at how many points that would
    // be, and it was wrong: `undefined` reached `closestOnChain` and the test
    // failed reading `.x` of nothing.
    const outline = flattenBezierChain(ns, false, 0.005);
    const target = outline[Math.floor(outline.length * 0.7)];
    const hit = closestOnChain(ns, false, target);
    expect(hit).not.toBeNull();
    expect(hit!.dist).toBeLessThan(0.01);

    // And splitting there really does land on the point asked for.
    const at = insertNodeAt(ns, false, hit!.segment, hit!.t, "new");
    expect(Math.hypot(ns[at].pos.x - target.x, ns[at].pos.y - target.y)).toBeLessThan(0.05);
  });

  it("reports the distance honestly for a point well off the curve", () => {
    const ns = chain();
    const hit = closestOnChain(ns, false, { x: 60, y: 200 });
    expect(hit).not.toBeNull();
    expect(hit!.dist).toBeGreaterThan(100);
  });

  it("returns null when there is no segment to be near", () => {
    expect(closestOnChain([bezierNode("a", { x: 0, y: 0 })], false, { x: 1, y: 1 })).toBeNull();
  });
});

describe("nodes are addressed by id, never by position", () => {
  it("finds a node after one has been inserted before it", () => {
    const ns = chain();
    expect(nodeIndexById(ns, "c")).toBe(2);
    insertNodeAt(ns, false, 0, 0.5, "new");
    expect(nodeIndexById(ns, "c"), "an insert renumbered an existing node").toBe(3);
    expect(nodeIndexById(ns, "nope")).toBe(-1);
  });
});
