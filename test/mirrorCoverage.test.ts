/**
 * Mirror handles every entity type that can be mirrored (#267).
 *
 * Found by auditing the curve work: `mirrorEntity` had branches for line,
 * circle, arc, polyline, bezier, rect, text and image, and returned `null` for
 * everything else. `null` means "skipped" at the call site, which at least says
 * so out loud — but it meant **ellipse, polybezier and point could not be
 * mirrored at all**, and all three were added by the audit that exists to catch
 * a feature stopping short of one entity type.
 *
 * Three misses in one tool, none of them caught by:
 *   - the compiler, because an `instanceof` chain is not exhaustive;
 *   - `docs/adding-an-entity-type.md`, whose list of "places nothing forces"
 *     named transform, trim, extend, intersect, snapping, the thumbnail, the
 *     merge-driver names and both exporters — and not this one. Third time that
 *     list has turned out to be short.
 *
 * `BUILDERS` is a `Record<EntityType, …>`, so a new member of the union is a
 * COMPILE error here rather than a silent fourth miss.
 */

import { describe, expect, it } from "vitest";
import {
  ArcEntity,
  BezierEntity,
  CircleEntity,
  EllipseEntity,
  type Entity,
  type EntityType,
  LineEntity,
  PointEntity,
  PolyBezierEntity,
  PolylineEntity,
  RasterImageEntity,
  RectEntity,
  TextEntity,
} from "../src/model/entities";
import { bezierNode } from "../src/model/polyBezier";
import { mirrorEntity } from "../src/tools/mirrorTool";
import type { Vec2 } from "../src/core/vec2";

const BUILDERS: Record<EntityType, () => Entity> = {
  line: () => new LineEntity({ x: 10, y: 0 }, { x: 50, y: 0 }),
  circle: () => new CircleEntity({ x: 30, y: 20 }, 10),
  ellipse: () => new EllipseEntity({ x: 30, y: 20 }, 18, 9, 0.3),
  polybezier: () => {
    const a = bezierNode("a", { x: 10, y: 0 });
    const b = bezierNode("b", { x: 60, y: 40 });
    a.outH = { x: 25, y: 40 };
    b.inH = { x: 40, y: 0 };
    return new PolyBezierEntity([a, b], false);
  },
  arc: () => new ArcEntity({ x: 30, y: 20 }, 10, 0, Math.PI / 2),
  polyline: () =>
    new PolylineEntity(
      [
        { x: 10, y: 0 },
        { x: 30, y: 10 },
        { x: 50, y: 0 },
      ],
      false,
    ),
  rectangle: () => new RectEntity({ x: 10, y: 0 }, { x: 50, y: 25 }),
  bezier: () =>
    new BezierEntity({ x: 10, y: 0 }, { x: 20, y: 20 }, { x: 40, y: 20 }, { x: 50, y: 0 }),
  point: () => new PointEntity({ x: 15, y: 15 }),
  text: () => new TextEntity("Ag", "bundled-sans", 10, { x: 10, y: 0 }),
  image: () => new RasterImageEntity("img-1", { x: 10, y: 0 }, 40, 28),
};

/** The y axis, as a mirror line. */
const A: Vec2 = { x: 0, y: -60 };
const B: Vec2 = { x: 0, y: 60 };

describe("every entity type can be mirrored", () => {
  for (const [type, build] of Object.entries(BUILDERS) as [EntityType, () => Entity][]) {
    it(`mirrors a ${type}`, () => {
      const m = mirrorEntity(build(), A, B);
      expect(m, `Mirror returned null for a ${type} — it is skipped, not mirrored`).not.toBeNull();
    });
  }
});

describe("and puts it on the other side", () => {
  // Not just "returned something": a branch that handed back an unreflected
  // copy would satisfy the suite above and leave the mirror image on top of
  // the original. Every specimen sits at x > 0, so every reflection must land
  // at x < 0.
  for (const [type, build] of Object.entries(BUILDERS) as [EntityType, () => Entity][]) {
    it(`reflects a ${type} across the axis`, () => {
      const src = build();
      const m = mirrorEntity(src, A, B);
      expect(m).not.toBeNull();
      const before = src.bounds();
      const after = m!.bounds();
      expect(before.min.x, `the ${type} specimen does not start clear of the axis`).toBeGreaterThan(
        0,
      );
      expect(after.max.x, `the mirrored ${type} did not cross the axis`).toBeLessThan(0.001);
    });
  }
});

describe("the shapes that carry orientation", () => {
  it("keeps an ellipse's semi-axes and reflects its angle", () => {
    // An ellipse is symmetric about both its own axes, so rx/ry cannot change;
    // only which way it leans does. Reflecting about the y axis (phi = pi/2)
    // takes theta to pi - theta.
    const src = new EllipseEntity({ x: 30, y: 20 }, 18, 9, 0.3);
    const m = mirrorEntity(src, A, B) as EllipseEntity;
    expect(m.rx).toBeCloseTo(18, 9);
    expect(m.ry).toBeCloseTo(9, 9);
    expect(m.center.x).toBeCloseTo(-30, 9);
    expect(Math.cos(m.angle)).toBeCloseTo(Math.cos(Math.PI - 0.3), 9);
    expect(Math.sin(m.angle)).toBeCloseTo(Math.sin(Math.PI - 0.3), 9);
  });

  it("reverses a curve's winding, handles and all", () => {
    // Reflection reverses handedness, so the chain is reversed to keep the
    // direction of travel consistent — the same correction the polyline branch
    // makes. Reversing a chain must swap each node's two handles with it, or
    // every one of them ends up pointing the wrong way.
    const src = BUILDERS.polybezier() as PolyBezierEntity;
    const m = mirrorEntity(src, A, B) as PolyBezierEntity;
    expect(m.nodes.map((n) => n.id)).toEqual(["b", "a"]);
    // Node "a" was the start with its out-handle at (25,40); reflected that is
    // (-25,40), and after the reverse it is that node's IN handle.
    const a = m.nodes[1];
    expect(a.inH.x).toBeCloseTo(-25, 9);
    expect(a.inH.y).toBeCloseTo(40, 9);
  });

  it("carries a fitted curve's flag across", () => {
    const src = new PolyBezierEntity(
      [
        { x: 10, y: 0 },
        { x: 40, y: 40 },
        { x: 70, y: 5 },
      ].map((q, i) => bezierNode(`n${i}`, q)),
      false,
      undefined,
      true,
    );
    const m = mirrorEntity(src, A, B) as PolyBezierEntity;
    expect(m.fit).toBe(true);
    // And genuinely curved on the far side. NOTE this does not test how the
    // source handles were read: the copy is fitted, so it re-derives its own
    // handles whatever it was given. What it pins is that `fit` crosses over —
    // a copy that arrived unfitted would keep whatever handles it was handed,
    // and a never-drawn source would hand it a polygon.
    expect(m.outlinePoints(0.01).length).toBeGreaterThan(40);
  });
});

describe("mirrored about a DIAGONAL axis", () => {
  /**
   * The general case, and the one a wrong formula survives.
   *
   * Reflecting about the y axis takes an angle theta to pi - theta, which a
   * sign error or a missing factor can still get right. A diagonal axis does
   * not forgive any of them. The check is independent of how each branch is
   * implemented: **reflect the original's own outline, and compare shapes**. If
   * the branch is right the two point sets describe the same curve.
   */
  const P: Vec2 = { x: -20, y: -20 };
  const Q: Vec2 = { x: 60, y: 60 }; // a 45-degree axis, off the origin

  /** Reflect a point across the P-Q line. */
  function reflect(p: Vec2): Vec2 {
    const dx = Q.x - P.x;
    const dy = Q.y - P.y;
    const len = Math.hypot(dx, dy);
    const ux = dx / len;
    const uy = dy / len;
    const vx = p.x - P.x;
    const vy = p.y - P.y;
    const d = vx * ux + vy * uy;
    const px = P.x + d * ux;
    const py = P.y + d * uy;
    return { x: 2 * px - p.x, y: 2 * py - p.y };
  }

  /** Farthest any point of `a` sits from the polyline `b`. */
  function deviation(a: Vec2[], b: Vec2[]): number {
    let worst = 0;
    for (const p of a) {
      let best = Number.POSITIVE_INFINITY;
      for (let i = 0; i + 1 < b.length; i++) {
        const s = b[i];
        const e = b[i + 1];
        const vx = e.x - s.x;
        const vy = e.y - s.y;
        const L2 = vx * vx + vy * vy;
        let tt = L2 ? ((p.x - s.x) * vx + (p.y - s.y) * vy) / L2 : 0;
        tt = Math.max(0, Math.min(1, tt));
        best = Math.min(best, Math.hypot(p.x - (s.x + tt * vx), p.y - (s.y + tt * vy)));
      }
      worst = Math.max(worst, best);
    }
    return worst;
  }

  const outline = (e: Entity): Vec2[] => {
    const any = e as unknown as { outlinePoints?: (t: number) => Vec2[] };
    return typeof any.outlinePoints === "function" ? any.outlinePoints(0.02) : [];
  };

  // Only the types that expose an outline AND carry an orientation a diagonal
  // could get wrong. A circle has neither an `outlinePoints` nor an angle —
  // centre and radius cannot lean — so the bounds check above is the whole of
  // what there is to verify for it. Text, images and points likewise.
  const SHAPED: EntityType[] = ["ellipse", "polybezier", "polyline", "rectangle"];

  for (const type of SHAPED) {
    it(`a ${type} lands exactly on the reflection of itself`, () => {
      const src = BUILDERS[type]();
      const m = mirrorEntity(src, P, Q);
      expect(m).not.toBeNull();

      const want = outline(src).map(reflect);
      const got = outline(m!);
      expect(want.length, `no outline to compare for a ${type}`).toBeGreaterThan(2);
      expect(got.length).toBeGreaterThan(2);
      // Both directions: one alone passes if the mirror produced a fragment.
      expect(deviation(got, want), `the mirrored ${type} is not the reflection`).toBeLessThan(0.05);
      expect(deviation(want, got)).toBeLessThan(0.05);
    });
  }
});

describe("a rectangle survives an axis-aligned mirror as a rectangle", () => {
  /**
   * Mirroring a part about its own centreline is most of what this tool is for,
   * and that result is still axis-aligned — so converting it to a polyline threw
   * away the W/H fields, the resize handles and the indexed corner treatments
   * for nothing. The conversion was explained as "the result is not
   * axis-aligned", which is true of a slanted axis and false of this one.
   *
   * `RectEntity.cornerRadii`'s own docblock makes the case: rounding a corner
   * used to replace the entity with a polyline, "which is why you can't edit a
   * fillet" (#53). Mirror was still doing it.
   */
  const VERT_A: Vec2 = { x: 0, y: -60 };
  const VERT_B: Vec2 = { x: 0, y: 60 };
  const HORIZ_A: Vec2 = { x: -60, y: 0 };
  const HORIZ_B: Vec2 = { x: 60, y: 0 };

  it("stays a RectEntity across a vertical axis", () => {
    const m = mirrorEntity(new RectEntity({ x: 10, y: 0 }, { x: 50, y: 25 }), VERT_A, VERT_B);
    expect(m).toBeInstanceOf(RectEntity);
    const r = m as RectEntity;
    // p0/p1 are a min/max pair, and reflecting both swaps which is which.
    expect([r.p0.x, r.p0.y]).toEqual([-50, 0]);
    expect([r.p1.x, r.p1.y]).toEqual([-10, 25]);
  });

  it("stays a RectEntity across a horizontal axis", () => {
    const m = mirrorEntity(new RectEntity({ x: 10, y: 5 }, { x: 50, y: 25 }), HORIZ_A, HORIZ_B);
    expect(m).toBeInstanceOf(RectEntity);
    const r = m as RectEntity;
    expect([r.p0.x, r.p0.y]).toEqual([10, -25]);
    expect([r.p1.x, r.p1.y]).toEqual([50, -5]);
  });

  it("carries a rounded corner to the corner it actually lands on", () => {
    // The subtle half. Corner treatments are INDEXED bl, br, tr, tl. A rect at
    // x 10..50 rounded at its BOTTOM-LEFT, mirrored about the y axis, spans
    // -50..-10 — and the corner that was at x=10 is now at x=-10, which is that
    // copy's BOTTOM-RIGHT. Left un-permuted, the round would reappear on the
    // wrong side and the copy would not be a mirror image at all.
    const src = new RectEntity({ x: 10, y: 0 }, { x: 50, y: 25 });
    src.cornerRadii = [4, 0, 0, 0]; // bl only
    const r = mirrorEntity(src, VERT_A, VERT_B) as RectEntity;
    expect(r.cornerRadii).toEqual([0, 4, 0, 0]); // br
    expect(src.cornerRadii).toEqual([4, 0, 0, 0]); // and the original is untouched
  });

  it("still falls back to a polyline on a slanted axis", () => {
    // The control: RectEntity is axis-aligned only, so a leaning result genuinely
    // cannot be one. Without this, "always return a rect" would pass everything
    // above and silently un-lean every diagonal mirror.
    const m = mirrorEntity(
      new RectEntity({ x: 10, y: 0 }, { x: 50, y: 25 }),
      { x: -20, y: -20 },
      { x: 60, y: 60 },
    );
    expect(m).toBeInstanceOf(PolylineEntity);
  });
});
