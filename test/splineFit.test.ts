/**
 * The fitted curve is defined by two properties, and these are what is
 * asserted — not a table of control points I worked out by hand (#262).
 *
 *   1. it passes through every given point, exactly;
 *   2. its curvature is continuous across each one.
 *
 * A hand-computed expectation would only prove the code still does what it did
 * the day I wrote it. These say what a natural cubic spline IS, so a wrong
 * coefficient anywhere in the solve fails them — which is how the coefficients
 * were checked in the first place.
 *
 * The C2 test needs one piece of care. Each segment is parameterised 0…1, but
 * the spans have different chord lengths, so the second derivatives are only
 * comparable after dividing by the span squared. Comparing them raw would fail
 * on correct code the moment the points were unevenly spaced.
 */

import { describe, expect, it } from "vitest";
import { fitHandles, splineTangents } from "../src/model/splineFit";
import type { Vec2 } from "../src/core/vec2";

/** The four control points of each span, as the entity will hold them. */
function segments(points: Vec2[], closed = false): [Vec2, Vec2, Vec2, Vec2][] {
  const H = fitHandles(points, closed);
  const n = points.length;
  const count = closed ? n : n - 1;
  const out: [Vec2, Vec2, Vec2, Vec2][] = [];
  for (let i = 0; i < count; i++) {
    const j = (i + 1) % n;
    out.push([points[i], H[i].outH, H[j].inH, points[j]]);
  }
  return out;
}

const span = (a: Vec2, b: Vec2) => Math.hypot(b.x - a.x, b.y - a.y);

/** B''(0) of a cubic — 6(P0 − 2P1 + P2). */
const accelStart = (s: [Vec2, Vec2, Vec2, Vec2]): Vec2 => ({
  x: 6 * (s[0].x - 2 * s[1].x + s[2].x),
  y: 6 * (s[0].y - 2 * s[1].y + s[2].y),
});
/** B''(1) of a cubic — 6(P1 − 2P2 + P3). */
const accelEnd = (s: [Vec2, Vec2, Vec2, Vec2]): Vec2 => ({
  x: 6 * (s[1].x - 2 * s[2].x + s[3].x),
  y: 6 * (s[1].y - 2 * s[2].y + s[3].y),
});

/** Point on a cubic at t. */
function evalAt(s: [Vec2, Vec2, Vec2, Vec2], t: number): Vec2 {
  const u = 1 - t;
  const w = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t];
  return {
    x: w[0] * s[0].x + w[1] * s[1].x + w[2] * s[2].x + w[3] * s[3].x,
    y: w[0] * s[0].y + w[1] * s[1].y + w[2] * s[2].y + w[3] * s[3].y,
  };
}

/** Unevenly spaced on purpose: even spacing hides a bad chord-length term. */
const WOBBLE: Vec2[] = [
  { x: 0, y: 0 },
  { x: 12, y: 30 },
  { x: 55, y: 18 },
  { x: 70, y: 60 },
  { x: 130, y: 40 },
];

describe("it passes through the points", () => {
  it("starts and ends each span exactly on the given points", () => {
    const segs = segments(WOBBLE);
    expect(segs).toHaveLength(4);
    segs.forEach((s, i) => {
      expect(s[0]).toEqual(WOBBLE[i]);
      expect(s[3]).toEqual(WOBBLE[i + 1]);
    });
  });

  it("closes the ring back onto the first point", () => {
    const segs = segments(WOBBLE, true);
    expect(segs).toHaveLength(5);
    expect(segs[4][3]).toEqual(WOBBLE[0]);
  });
});

describe("its curvature is continuous through every point", () => {
  /** |B''| either side of each interior joint, scaled by the spans. */
  function mismatches(points: Vec2[], closed: boolean): number[] {
    const segs = segments(points, closed);
    const out: number[] = [];
    const joints = closed ? segs.length : segs.length - 1;
    for (let k = 0; k < joints; k++) {
      const before = segs[k];
      const after = segs[(k + 1) % segs.length];
      const hb = span(before[0], before[3]);
      const ha = span(after[0], after[3]);
      const a = accelEnd(before);
      const b = accelStart(after);
      // Per the header: comparable only once divided by the span squared.
      out.push(
        Math.hypot(a.x / (hb * hb) - b.x / (ha * ha), a.y / (hb * hb) - b.y / (ha * ha)),
      );
    }
    return out;
  }

  it("matches across every joint of an open curve, unevenly spaced", () => {
    for (const m of mismatches(WOBBLE, false)) expect(m).toBeLessThan(1e-9);
  });

  it("matches across every joint of a closed ring, including the wrap", () => {
    // The wrap joint is the one the cyclic solve exists for. Dropping the
    // Sherman-Morrison correction leaves the others fine and breaks this.
    for (const m of mismatches(WOBBLE, true)) expect(m).toBeLessThan(1e-9);
  });

  it("relaxes straight at the two ends of an open curve — 'natural'", () => {
    const segs = segments(WOBBLE);
    const a = accelStart(segs[0]);
    const b = accelEnd(segs[segs.length - 1]);
    expect(Math.hypot(a.x, a.y)).toBeLessThan(1e-9);
    expect(Math.hypot(b.x, b.y)).toBeLessThan(1e-9);
  });
});

describe("shapes it must get right", () => {
  it("leaves collinear points dead straight", () => {
    // A spline through points on a line must BE that line — no wander. The
    // classic symptom of a sign error in the solve is a curve that bows away
    // between the points while still touching each one.
    const line: Vec2[] = [
      { x: 0, y: 10 },
      { x: 7, y: 10 },
      { x: 40, y: 10 },
      { x: 55, y: 10 },
    ];
    for (const s of segments(line)) {
      for (let t = 0; t <= 1.0001; t += 0.1) {
        expect(Math.abs(evalAt(s, t).y - 10)).toBeLessThan(1e-9);
      }
    }
  });

  it("stays close to a circle when given points on one", () => {
    // The fairness test. Twelve points on a circle of radius 50: a good fit
    // hugs it; a wobbly one bulges between the points.
    const R = 50;
    const pts: Vec2[] = [];
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      pts.push({ x: R * Math.cos(a), y: R * Math.sin(a) });
    }
    let worst = 0;
    for (const s of segments(pts, true)) {
      for (let t = 0; t <= 1.0001; t += 0.05) {
        const p = evalAt(s, t);
        worst = Math.max(worst, Math.abs(Math.hypot(p.x, p.y) - R));
      }
    }
    // Measured at 0.006mm on a 50mm radius — about one part in 8000.
    expect(worst).toBeLessThan(0.05);
  });

  it("draws a straight line through exactly two points", () => {
    const segs = segments([
      { x: 0, y: 0 },
      { x: 60, y: 20 },
    ]);
    expect(segs).toHaveLength(1);
    for (let t = 0; t <= 1.0001; t += 0.1) {
      const p = evalAt(segs[0], t);
      expect(Math.abs(p.y - p.x / 3)).toBeLessThan(1e-9);
    }
  });
});

describe("degenerate input cannot produce NaN", () => {
  it("survives two points on top of each other", () => {
    // A zero-length span puts a zero on the diagonal and takes the whole solve
    // with it. Clamped rather than special-cased.
    const H = fitHandles([
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 10, y: 0 },
      { x: 30, y: 15 },
    ]);
    for (const h of H) {
      expect(Number.isFinite(h.inH.x) && Number.isFinite(h.inH.y)).toBe(true);
      expect(Number.isFinite(h.outH.x) && Number.isFinite(h.outH.y)).toBe(true);
    }
  });

  it("yields nothing alarming for zero or one point", () => {
    expect(fitHandles([])).toEqual([]);
    const one = fitHandles([{ x: 4, y: 9 }]);
    expect(one).toHaveLength(1);
    expect(one[0].inH).toEqual({ x: 4, y: 9 });
    expect(splineTangents([{ x: 4, y: 9 }])).toEqual([{ x: 0, y: 0 }]);
  });
});
