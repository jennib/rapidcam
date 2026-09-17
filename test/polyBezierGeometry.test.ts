/**
 * The polybezier's geometry, before anything is built on it (#248).
 *
 * The claim this module makes is "smooth by construction": a smooth node holds
 * its handles collinear through the knot whoever moves them. That is a property
 * worth testing on its own, because every consumer above it — the entity, the
 * tool, the renderer, CAM — inherits it or does not.
 */

import { describe, expect, it } from "vitest";
import { distToSegment } from "../src/core/geom";
import { dist } from "../src/core/vec2";
import {
  bezierChainBounds,
  bezierNode,
  bezierSegment,
  bezierSegmentCount,
  cornerNode,
  distToBezierChain,
  flattenBezierChain,
  parseNodeKey,
  reflowSmooth,
  reverseNodes,
  smoothNode,
  translateNode,
  type BezierNode,
} from "../src/model/polyBezier";

/** Two nodes with handles pulled out horizontally: a flat S from (0,0) to (100,0). */
function chain(): BezierNode[] {
  const a = bezierNode("a", { x: 0, y: 0 });
  const b = bezierNode("b", { x: 100, y: 0 });
  a.outH = { x: 30, y: 40 };
  b.inH = { x: 70, y: -40 };
  return [a, b];
}

/** Angle of `h` seen from `p`. */
const bearing = (p: { x: number; y: number }, h: { x: number; y: number }) =>
  Math.atan2(h.y - p.y, h.x - p.x);

describe("segments share their knot", () => {
  it("names the four control points of each segment", () => {
    const ns = chain();
    expect(bezierSegmentCount(ns, false)).toBe(1);
    const s = bezierSegment(ns, false, 0);
    expect(s).not.toBeNull();
    expect(s![0]).toEqual({ x: 0, y: 0 });
    expect(s![1]).toEqual({ x: 30, y: 40 });
    expect(s![2]).toEqual({ x: 70, y: -40 });
    expect(s![3]).toEqual({ x: 100, y: 0 });
  });

  it("gives a closed chain one more segment than an open one", () => {
    const ns = [...chain(), bezierNode("c", { x: 50, y: 80 })];
    expect(bezierSegmentCount(ns, false)).toBe(2);
    expect(bezierSegmentCount(ns, true)).toBe(3);
    // The closing segment runs from the last node back to the first.
    const closing = bezierSegment(ns, true, 2);
    expect(closing![0]).toEqual({ x: 50, y: 80 });
    expect(closing![3]).toEqual({ x: 0, y: 0 });
  });

  it("has no segment at all below two nodes", () => {
    expect(bezierSegmentCount([bezierNode("a", { x: 0, y: 0 })], false)).toBe(0);
    expect(bezierSegmentCount([], true)).toBe(0);
    expect(bezierSegment([bezierNode("a", { x: 0, y: 0 })], false, 0)).toBeNull();
  });
});

describe("a smooth node keeps its handles collinear", () => {
  it("turns the other handle to face the opposite way", () => {
    const n = bezierNode("a", { x: 10, y: 10 }, true);
    n.inH = { x: 0, y: 10 }; // 10 to the left
    n.outH = { x: 30, y: 30 }; // just placed, up and right
    reflowSmooth(n, "out");

    const inB = bearing(n.pos, n.inH);
    const outB = bearing(n.pos, n.outH);
    expect(Math.abs(Math.abs(inB - outB) - Math.PI)).toBeLessThan(1e-9);
  });

  it("preserves the other handle's own LENGTH", () => {
    // Illustrator's smooth point, not its symmetric one: one side of a joint
    // must be able to be gentler than the other.
    const n = bezierNode("a", { x: 0, y: 0 }, true);
    n.inH = { x: -5, y: 0 }; // short
    n.outH = { x: 40, y: 30 }; // long, just placed
    reflowSmooth(n, "out");
    expect(Math.hypot(n.inH.x, n.inH.y)).toBeCloseTo(5, 9);
  });

  it("leaves a CORNER node alone", () => {
    const n = bezierNode("a", { x: 0, y: 0 }, false);
    n.inH = { x: -5, y: 0 };
    n.outH = { x: 40, y: 30 };
    reflowSmooth(n, "out");
    expect(n.inH).toEqual({ x: -5, y: 0 });
  });

  it("does nothing when the moved handle sits on the knot", () => {
    // No direction to mirror. Reflecting a zero-length handle would send the
    // other one to NaN.
    const n = bezierNode("a", { x: 7, y: 7 }, true);
    n.inH = { x: 0, y: 7 };
    n.outH = { x: 7, y: 7 };
    reflowSmooth(n, "out");
    expect(Number.isFinite(n.inH.x) && Number.isFinite(n.inH.y)).toBe(true);
  });
});

describe("flattening", () => {
  it("shares the knot between segments rather than repeating it", () => {
    const ns = [...chain(), bezierNode("c", { x: 200, y: 0 })];
    const pts = flattenBezierChain(ns, false, 0.01);
    // The joint at (100,0) must appear once.
    const atJoint = pts.filter((p) => Math.hypot(p.x - 100, p.y) < 1e-6);
    expect(atJoint).toHaveLength(1);
  });

  it("does not repeat the start of a closed ring", () => {
    // Handles pulled OUT, so the ring is genuinely curved. A first draft left
    // them tucked on their knots, which makes every segment a straight line
    // flattening to two points — three unique points for the whole ring, and a
    // "more than 3 points" assertion that failed for the right reason.
    const ns = [
      bezierNode("a", { x: 0, y: 0 }),
      bezierNode("b", { x: 100, y: 0 }),
      bezierNode("c", { x: 50, y: 80 }),
    ];
    ns[0].outH = { x: 30, y: -30 };
    ns[1].inH = { x: 70, y: -30 };
    ns[1].outH = { x: 110, y: 40 };
    ns[2].inH = { x: 80, y: 80 };
    ns[2].outH = { x: 10, y: 60 };
    ns[0].inH = { x: -10, y: 20 };

    const pts = flattenBezierChain(ns, true, 0.05);
    expect(pts.length).toBeGreaterThan(10);
    expect(
      Math.hypot(pts[0].x - pts[pts.length - 1].x, pts[0].y - pts[pts.length - 1].y),
    ).toBeGreaterThan(1e-6);
  });

  it("gets closer to the curve when asked for a tighter tolerance", () => {
    const ns = chain();
    expect(flattenBezierChain(ns, false, 0.001).length).toBeGreaterThan(
      flattenBezierChain(ns, false, 1).length,
    );
  });

  it("yields nothing for a chain with no segments", () => {
    expect(flattenBezierChain([bezierNode("a", { x: 1, y: 2 })], false, 0.05)).toEqual([]);
  });
});

describe("bounds and distance", () => {
  it("bounds the CURVE, not the control polygon", () => {
    // The handles reach y = ±40, and a cubic never reaches its control points.
    // For this S the y component is
    //   y(t) = 3(1-t)^2 t (40) + 3(1-t) t^2 (-40) = 120 t(1-t)(1-2t),
    // whose extremum is at t = 1/2 - sqrt(3)/6, giving 40/sqrt(3) = 23.094/2.
    // Asserted from that rather than from a remembered number — the first
    // draft of this line guessed 15 and the code was right.
    const exact =
      120 *
      (() => {
        const t = 0.5 - Math.sqrt(3) / 6;
        return t * (1 - t) * (1 - 2 * t);
      })();
    const b = bezierChainBounds(chain(), false);
    expect(b).not.toBeNull();
    expect(b!.max.y).toBeLessThan(40); // nowhere near the handle
    expect(b!.max.y).toBeCloseTo(exact, 6);
  });

  it("reports a lone node as a point", () => {
    const b = bezierChainBounds([bezierNode("a", { x: 4, y: 9 })], false);
    expect(b).toEqual({ min: { x: 4, y: 9 }, max: { x: 4, y: 9 } });
  });

  it("measures zero on the curve and more off it", () => {
    const ns = chain();
    expect(distToBezierChain(ns, false, { x: 0, y: 0 })).toBeLessThan(0.05);
    expect(distToBezierChain(ns, false, { x: 50, y: 0 })).toBeLessThan(0.05); // the S crosses here
    expect(distToBezierChain(ns, false, { x: 50, y: 60 })).toBeGreaterThan(40);
  });
});

describe("structural edits", () => {
  it("carries a node's handles when the knot moves", () => {
    const n = chain()[0];
    translateNode(n, { x: 5, y: -2 });
    expect(n.pos).toEqual({ x: 5, y: -2 });
    expect(n.outH).toEqual({ x: 35, y: 38 });
  });

  it("swaps in and out handles when reversed, so the curve is unchanged", () => {
    // Reversing a polyline once moved `points` and not `vertexIds`; the same
    // shape of bug here would leave every handle pointing the wrong way.
    const ns = chain();
    const before = flattenBezierChain(ns, false, 0.01);
    reverseNodes(ns);
    const after = flattenBezierChain(ns, false, 0.01).reverse();
    expect(after.length).toBe(before.length);
    for (let i = 0; i < before.length; i++) {
      expect(after[i].x).toBeCloseTo(before[i].x, 6);
      expect(after[i].y).toBeCloseTo(before[i].y, 6);
    }
  });
});

describe("making a node smooth pulls handles OUT when there are none", () => {
  /** A, B, C in a straight row 100 apart, every handle tucked on its knot. */
  const row = (): BezierNode[] => [
    bezierNode("a", { x: 0, y: 0 }, false),
    bezierNode("b", { x: 100, y: 0 }, false),
    bezierNode("c", { x: 200, y: 0 }, false),
  ];

  it("gives a CORNER node handles it did not have", () => {
    // The bug this exists for: flipping `smooth` and calling `reflowSmooth`
    // mirrors a zero-length handle onto a zero-length handle, so a chain drawn
    // with plain clicks could never be curved — and its handles cannot be
    // dragged out either, because they sit under the knot where the grip
    // hit-test finds the knot first. Found by driving the app.
    const ns = row();
    smoothNode(ns, false, 1);
    expect(ns[1].smooth).toBe(true);
    expect(dist(ns[1].inH, ns[1].pos)).toBeGreaterThan(1);
    expect(dist(ns[1].outH, ns[1].pos)).toBeGreaterThan(1);
  });

  it("points them along the chord between the NEIGHBOURS", () => {
    // A smooth curve through three points leaves the middle one parallel to the
    // line joining the outer two. Here that is the +X axis.
    const ns = row();
    ns[0].pos = { x: 0, y: 40 };
    ns[2].pos = { x: 200, y: 40 }; // both neighbours raised: chord still +X
    smoothNode(ns, false, 1);
    expect(ns[1].outH.y).toBeCloseTo(ns[1].pos.y, 9);
    expect(ns[1].outH.x).toBeGreaterThan(ns[1].pos.x);
    expect(ns[1].inH.x).toBeLessThan(ns[1].pos.x);
  });

  it("reaches a third of the way to each neighbour, per side", () => {
    const ns = row();
    ns[2].pos = { x: 400, y: 0 }; // the forward gap is now 300, the back one 100
    smoothNode(ns, false, 1);
    expect(dist(ns[1].inH, ns[1].pos)).toBeCloseTo(100 / 3, 6);
    expect(dist(ns[1].outH, ns[1].pos)).toBeCloseTo(300 / 3, 6);
  });

  it("leaves a handle that IS pulled out alone, and just reflows it", () => {
    // Re-smoothing a node someone has already shaped must not throw their
    // handle away and replace it with the automatic one.
    const ns = row();
    ns[1].outH = { x: 140, y: 60 };
    smoothNode(ns, false, 1);
    expect(ns[1].outH).toEqual({ x: 140, y: 60 });
    expect(ns[1].inH.x).toBeLessThan(100); // mirrored, not auto-placed
  });

  it("handles an END node of an open chain, which has one neighbour", () => {
    const ns = row();
    smoothNode(ns, false, 0);
    expect(dist(ns[0].outH, ns[0].pos)).toBeCloseTo(100 / 3, 6);
    expect(Number.isFinite(ns[0].inH.x)).toBe(true);
  });

  it("uses the wrap-around neighbours on a CLOSED chain", () => {
    // Node 0's "previous" is the last node. Without the wrap it would be
    // treated as an end and lean the wrong way.
    const ns = row();
    smoothNode(ns, true, 0);
    expect(dist(ns[0].inH, ns[0].pos)).toBeCloseTo(200 / 3, 6); // gap back to "c"
    expect(dist(ns[0].outH, ns[0].pos)).toBeCloseTo(100 / 3, 6);
  });

  it("survives neighbours sitting on top of each other", () => {
    const ns = [
      bezierNode("a", { x: 50, y: 0 }, false),
      bezierNode("b", { x: 100, y: 0 }, false),
      bezierNode("c", { x: 50, y: 0 }, false),
    ];
    smoothNode(ns, false, 1);
    expect(Number.isFinite(ns[1].inH.x) && Number.isFinite(ns[1].outH.y)).toBe(true);
  });

  it("cornerNode retracts the handles, not just the flag", () => {
    // Clearing `smooth` alone leaves the joint visibly rounded — the curve is
    // drawn from the handles, which do not care about the flag.
    const ns = row();
    smoothNode(ns, false, 1);
    cornerNode(ns, 1);
    expect(ns[1].smooth).toBe(false);
    expect(ns[1].inH).toEqual(ns[1].pos);
    expect(ns[1].outH).toEqual(ns[1].pos);
  });

  it("actually rounds the corner, measured on the flattened outline", () => {
    // The claim the whole function exists for, checked on geometry rather than
    // on handle coordinates. An L of three corner nodes flattens to the two
    // straight legs exactly; smoothing the elbow must lift the curve off them.
    const ns = [
      bezierNode("a", { x: 0, y: 0 }, false),
      bezierNode("b", { x: 100, y: 0 }, false),
      bezierNode("c", { x: 100, y: 200 }, false),
    ];
    /** How far `p` sits from the sharp L itself. */
    const offL = (p: { x: number; y: number }) =>
      Math.min(
        distToSegment(p, { x: 0, y: 0 }, { x: 100, y: 0 }),
        distToSegment(p, { x: 100, y: 0 }, { x: 100, y: 200 }),
      );
    const before = flattenBezierChain(ns, false, 0.05);
    expect(Math.max(...before.map(offL))).toBeLessThan(1e-6);

    smoothNode(ns, false, 1);
    const after = flattenBezierChain(ns, false, 0.05);
    expect(Math.max(...after.map(offL))).toBeGreaterThan(5);
  });
});

describe("point keys are built from ids, never positions", () => {
  it("round-trips a knot and both handles", () => {
    expect(parseNodeKey("nabc")).toEqual({ id: "abc", part: "pos" });
    expect(parseNodeKey("nabc.in")).toEqual({ id: "abc", part: "in" });
    expect(parseNodeKey("nabc.out")).toEqual({ id: "abc", part: "out" });
  });

  it("rejects a key that is not one of ours", () => {
    // A polyline's `v3`, a rectangle's `bl`, or a bare "n" must not resolve to
    // some node by accident.
    expect(parseNodeKey("v3")).toBeNull();
    expect(parseNodeKey("bl")).toBeNull();
    expect(parseNodeKey("n")).toBeNull();
  });
});
