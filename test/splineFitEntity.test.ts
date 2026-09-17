/**
 * A fitted curve on the entity — the `fit` flag, and the promise it makes
 * (#262).
 *
 * The promise is one sentence: **the curve passes through its knots, whatever
 * just happened to them.** That is easy to hold while the only thing moving a
 * knot is a drag, and hard to hold once you remember what else moves one — the
 * solver, a paste, and all four transforms in core/transform.ts, which write
 * `n.pos` directly and would never think to announce it.
 *
 * So the fit is lazy and keyed on the knots rather than recomputed by whoever
 * moved one. These tests come at it from as many directions as I could find,
 * because the failure mode is silent: stale handles still draw a perfectly
 * plausible curve, just not one that goes through the points any more.
 */

import { describe, expect, it } from "vitest";
import { CADDocument } from "../src/model/document";
import { PolyBezierEntity } from "../src/model/entities";
import { bezierNode } from "../src/model/polyBezier";
import { applyFlipH, applyRotate, applyScale } from "../src/core/transform";
import type { Vec2 } from "../src/core/vec2";
import { emptyOverlay } from "../src/view/overlay";
import { Renderer } from "../src/view/renderer";
import { Viewport } from "../src/view/viewport";

const PTS: Vec2[] = [
  { x: 0, y: 0 },
  { x: 30, y: 40 },
  { x: 80, y: 10 },
  { x: 120, y: 55 },
];

function fitted(points = PTS, closed = false): PolyBezierEntity {
  return new PolyBezierEntity(
    points.map((p, i) => bezierNode(`n${i}`, p)),
    closed,
    undefined,
    true,
  );
}

/**
 * A fitted curve whose handles are ALREADY computed.
 *
 * Every "is it still fitted after X" test needs this. The fit is lazy, so a
 * curve nobody has read yet has no fit to go stale, and transforming one of
 * those and then reading it exercises the FIRST fit rather than the refit.
 */
function settled(points = PTS, closed = false): PolyBezierEntity {
  const e = fitted(points, closed);
  e.outlinePoints(0.01);
  return e;
}

/**
 * Does `e` draw the curve a freshly-fitted one on the same knots would?
 *
 * This is the property, and getting to it took two false starts worth
 * recording. "The curve passes through its knots" is VACUOUS: a segment runs
 * `[knot, outH, inH, knot]`, so its ends are its knots whatever the handles
 * say — that assertion cannot fail, and it sat here passing while a mutation
 * that fitted once and never again also passed. What can go stale is the
 * SHAPE between the knots, so that is what gets compared.
 */
function matchesFreshFit(e: PolyBezierEntity): number {
  const fresh = new PolyBezierEntity(
    e.knotPoints().map((q, i) => bezierNode(`f${i}`, q)),
    e.closed,
    undefined,
    true,
  );
  const a = e.outlinePoints(0.01);
  const c = fresh.outlinePoints(0.01);
  if (a.length !== c.length) return Number.POSITIVE_INFINITY;
  let worst = 0;
  for (let i = 0; i < a.length; i++)
    worst = Math.max(worst, Math.hypot(a[i].x - c[i].x, a[i].y - c[i].y));
  return worst;
}

describe("the curve stays the fit of its own points", () => {
  it("is curved at all, with no handles ever given", () => {
    // `bezierNode` tucks both handles onto the knot, so an UNfitted curve of
    // these nodes is a run of straight lines. Nothing here placed a handle.
    const e = fitted();
    const straight = new PolyBezierEntity(
      PTS.map((p, i) => bezierNode(`n${i}`, p)),
      false,
    );
    expect(e.outlinePoints(0.01).length).toBeGreaterThan(straight.outlinePoints(0.01).length * 2);
    expect(matchesFreshFit(e)).toBeLessThan(1e-9);
  });

  it("re-fits after a knot is dragged", () => {
    // Moving a knot changes the chord lengths, so the old fit is no longer the
    // right answer — the shape between every OTHER pair of points changes too.
    // That global re-fairing is what a spline is.
    const e = settled();
    e.setPoint("nn1", { x: 30, y: -40 });
    expect(e.nodes[1].pos).toEqual({ x: 30, y: -40 });
    expect(matchesFreshFit(e)).toBeLessThan(1e-9);
  });

  it("re-fits after a NON-UNIFORM scale, which never goes near setPoint", () => {
    // The case that needs the knot-keyed cache. `applyScale` writes `n.pos`
    // directly, so a dirty flag set in `setPoint` would be stale here.
    //
    // Non-uniform on purpose: a cubic maps affinely, so under a SIMILARITY
    // (rotate, flip, uniform scale) the transformed old fit and a fresh fit are
    // the same curve, and no test can tell a stale one from a fresh one. Squash
    // one axis and the chord lengths change unevenly, and they part company.
    const e = settled();
    applyScale([e], 0, 0, 2.5, 0.4);
    expect(matchesFreshFit(e)).toBeLessThan(1e-9);
  });

  it("survives a rotate and a flip, which cannot go stale in a way that shows", () => {
    // Kept as a guard on the transforms themselves — if one of them moved the
    // knots without moving the handles, the shape would leap. It is NOT a
    // staleness guard, for the reason in the test above.
    const e = settled();
    applyRotate([e], 10, 10, 0.7, () => {});
    expect(matchesFreshFit(e)).toBeLessThan(1e-9);
    applyFlipH([e], 25);
    expect(matchesFreshFit(e)).toBeLessThan(1e-9);
  });

  it("fits a closed ring, wrap included", () => {
    const e = settled(PTS, true);
    expect(e.segmentCount()).toBe(4);
    expect(matchesFreshFit(e)).toBeLessThan(1e-9);
  });
});

describe("what fit mode takes away", () => {
  it("offers no handles to drag", () => {
    // They would be recomputed out from under the cursor on the next read.
    const e = fitted();
    expect(e.dragOnlyPoints()).toEqual([]);
    // The knots are still there to grab — they are what the curve is made of.
    expect(e.dofPoints()).toHaveLength(PTS.length);
  });

  it("ignores a write to a handle rather than pretending it took", () => {
    const e = fitted();
    const before = e.getPoint("nn1.out");
    e.setPoint("nn1.out", { x: 999, y: 999 });
    expect(e.getPoint("nn1.out")).toEqual(before);
  });

  it("hands the curve to the Pen when the flag is cleared", () => {
    // "Convert to a drawn curve": the handles it last computed become yours.
    const e = fitted();
    const shape = e.outlinePoints(0.01);
    e.fit = false;
    expect(e.dragOnlyPoints()).toHaveLength(PTS.length * 2);
    // Frozen exactly where it was — clearing the flag must not change a pixel.
    const after = e.outlinePoints(0.01);
    expect(after).toHaveLength(shape.length);
    for (let i = 0; i < shape.length; i++) {
      expect(after[i].x).toBeCloseTo(shape[i].x, 9);
      expect(after[i].y).toBeCloseTo(shape[i].y, 9);
    }
    // And now a handle CAN be moved, which is the whole point of converting.
    e.setPoint("nn1.out", { x: 45, y: 70 });
    expect(e.getPoint("nn1.out")).toEqual({ x: 45, y: 70 });
  });
});

describe("persistence", () => {
  it("round-trips the flag, and refits on the way back in", () => {
    const doc = new CADDocument({ width: 300, height: 300 });
    doc.add(fitted());
    const back = new CADDocument({ width: 10, height: 10 });
    back.restore(doc.snapshot());
    const e = back.entities.find((x): x is PolyBezierEntity => x instanceof PolyBezierEntity);
    expect(e?.fit).toBe(true);
    expect(matchesFreshFit(e!)).toBeLessThan(1e-9);
  });

  it("writes the computed handles out, so a reader ignoring `fit` still sees the curve", () => {
    // The format is meant to be readable by other tools. A file whose handles
    // were all sitting on their knots would draw as a polygon to anyone who
    // did not implement the flag.
    const doc = new CADDocument({ width: 300, height: 300 });
    doc.add(fitted());
    const snap = doc.snapshot().entities.find((s) => s.type === "polybezier") as {
      fit?: boolean;
      nodes: { pos: Vec2; inH: Vec2; outH: Vec2 }[];
    };
    expect(snap.fit).toBe(true);
    const onKnot = snap.nodes.filter(
      (n) => Math.hypot(n.outH.x - n.pos.x, n.outH.y - n.pos.y) < 1e-6,
    );
    expect(onKnot, "handles were written still tucked on their knots").toHaveLength(0);
  });

  it("omits `fit` on an ordinary drawn curve, so existing files are untouched", () => {
    const doc = new CADDocument({ width: 300, height: 300 });
    doc.add(
      new PolyBezierEntity(
        PTS.map((p, i) => bezierNode(`n${i}`, p)),
        false,
      ),
    );
    const snap = doc.snapshot().entities.find((s) => s.type === "polybezier") as object;
    expect("fit" in snap).toBe(false);
  });

  it("carries the flag through duplicate, which copy/paste uses", () => {
    expect(fitted().duplicate().fit).toBe(true);
  });
});

describe("what is drawn matches what can be grabbed", () => {
  /**
   * Count the handle CIRCLES the renderer draws for a selected curve.
   *
   * A fitted curve offers no draggable handles, so drawing them puts grips on
   * screen that cannot be picked up — the same lie as a grip that exists and
   * is never drawn, told the other way round. Found by looking at the app: the
   * curve came out right and wore a full set of handles it would not give you.
   *
   * `arc` calls rather than pixels: the knots are filled squares (`fillRect`)
   * and the handles are stroked circles, so the two are distinguishable
   * without rendering anything for real.
   */
  function handleCirclesDrawn(e: PolyBezierEntity): number {
    let arcs = 0;
    const ctx = new Proxy(
      {},
      {
        get(_t, prop) {
          if (prop === "measureText") return () => ({ width: 10 });
          if (prop === "canvas") return canvas;
          if (prop === "arc")
            return () => {
              arcs++;
            };
          if (prop === "createLinearGradient" || prop === "createPattern")
            return () => ({ addColorStop() {} });
          return () => undefined;
        },
        set: () => true,
      },
    ) as CanvasRenderingContext2D;
    const canvas = {
      getContext: () => ctx,
      width: 600,
      height: 400,
      style: {},
    } as unknown as HTMLCanvasElement;

    const doc = new CADDocument({ width: 300, height: 300 });
    doc.add(e);
    e.selected = true;
    const view = new Viewport();
    view.setSize(600, 400);
    new Renderer(canvas).render(doc, view, emptyOverlay());
    return arcs;
  }

  it("draws exactly one grip per handle it offers, and none when it offers none", () => {
    // Measured as a DIFFERENCE, not an absolute: other things on screen draw
    // circles too (the transform box's rotate handle, for one), and a first
    // draft counted those and reported a fitted curve as drawing a grip.
    const fittedCurve = fitted();
    expect(fittedCurve.dragOnlyPoints()).toEqual([]);
    const withFit = handleCirclesDrawn(fittedCurve);

    const drawn = fitted();
    drawn.outlinePoints(0.01); // settle the handles, then take them over
    drawn.fit = false;
    const handles = drawn.dragOnlyPoints().length;
    expect(handles).toBeGreaterThan(0);
    const withoutFit = handleCirclesDrawn(drawn);

    expect(withoutFit - withFit, "the grips drawn did not match the grips offered").toBe(handles);
  });
});
