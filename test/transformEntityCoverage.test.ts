/**
 * Every entity type must move under every transform.
 *
 * `applyScale`, `applyRotate`, `applyFlipH` and `applyFlipV` are four
 * `instanceof` chains over the same set of entity types, and a chain that falls
 * off the end does nothing at all — no throw, no warning, no compile error.
 * They had already drifted: scale and rotate were missing `PointEntity` while
 * both flips had it, so a drawing containing a drill point came apart the
 * moment it was rotated (#241). Six surfaces share those two functions,
 * including block insertion at an angle and circular patterns.
 *
 * This is the guard for the CLASS, not for that one entity. It builds one of
 * every `EntityType` and asserts each one actually moves, so the next type
 * added to the union fails here until all four chains know about it.
 *
 * Deliberately asserts only that the entity MOVED, not where it landed —
 * per-type correctness (a text block's size, an image's mirrored footprint, an
 * arc's sweep) belongs to the tests that already cover each of those. The one
 * thing no other test asserts is that nothing was silently skipped.
 */

import { describe, expect, it } from "vitest";
import {
  ArcEntity,
  BezierEntity,
  CircleEntity,
  EllipseEntity,
  PolyBezierEntity,
  type Entity,
  ENTITY_TYPES,
  type EntityType,
  LineEntity,
  PointEntity,
  PolylineEntity,
  RasterImageEntity,
  RectEntity,
  TextEntity,
} from "../src/model/entities";
import { bezierNode } from "../src/model/polyBezier";
import { applyFlipH, applyFlipV, applyRotate, applyScale } from "../src/core/transform";

/**
 * One of every entity type, all placed away from the origin and off both axes
 * so that no transform below has a fixed point to hide in: a point at (0, y)
 * does not move under a flip about x=0, and that would read as a pass.
 */
const BUILDERS: Record<EntityType, () => Entity> = {
  line: () => new LineEntity({ x: 10, y: 20 }, { x: 40, y: 30 }),
  circle: () => new CircleEntity({ x: 25, y: 35 }, 8),
  ellipse: () => new EllipseEntity({ x: 30, y: 30 }, 14, 8, Math.PI / 7),
  polybezier: () => {
    const a = bezierNode("a", { x: 10, y: 10 });
    const b = bezierNode("b", { x: 60, y: 40 });
    a.outH = { x: 30, y: 45 };
    b.inH = { x: 40, y: 5 };
    return new PolyBezierEntity([a, b], false);
  },
  rectangle: () => new RectEntity({ x: 10, y: 15 }, { x: 40, y: 45 }),
  polyline: () =>
    new PolylineEntity(
      [
        { x: 12, y: 18 },
        { x: 30, y: 22 },
        { x: 35, y: 40 },
      ],
      false,
    ),
  arc: () => new ArcEntity({ x: 20, y: 25 }, 10, 0, Math.PI / 2),
  bezier: () =>
    new BezierEntity({ x: 10, y: 12 }, { x: 20, y: 30 }, { x: 30, y: 30 }, { x: 40, y: 12 }),
  point: () => new PointEntity({ x: 22, y: 17 }),
  text: () => new TextEntity("Ag", "bundled-sans", 10, { x: 14, y: 26 }),
  image: () => new RasterImageEntity("img-1", { x: 16, y: 28 }, 30, 20),
};

/** Every entity type, from the record the union itself keeps exhaustive. */
const ALL_TYPES = Object.keys(ENTITY_TYPES) as EntityType[];

/**
 * A position fingerprint that does not depend on knowing the entity's fields.
 * `bounds()` is implemented by every type and shifts whenever the entity does,
 * which is exactly the question here.
 */
function fingerprint(e: Entity): string {
  const b = e.bounds();
  return [b.min.x, b.min.y, b.max.x, b.max.y].map((n) => n.toFixed(6)).join(",");
}

/**
 * The four transforms, each with arguments chosen so that NOTHING placed by
 * `BUILDERS` is a fixed point of it — every entity above sits in the first
 * quadrant away from both axes, and each transform below moves that region.
 */
const TRANSFORMS: [string, (es: Entity[]) => void][] = [
  ["applyScale", (es) => applyScale(es, 0, 0, 2, 2)],
  ["applyRotate", (es) => applyRotate(es, 0, 0, Math.PI / 2)],
  ["applyFlipH", (es) => applyFlipH(es, 0)],
  ["applyFlipV", (es) => applyFlipV(es, 0)],
];

describe("transform coverage across every entity type", () => {
  it("has a builder for every entity type", () => {
    // Guards the fixture itself: a new type added to ENTITY_TYPES with no
    // builder here would otherwise silently shrink this whole suite.
    expect(Object.keys(BUILDERS).sort()).toEqual([...ALL_TYPES].sort());
  });

  for (const [name, apply] of TRANSFORMS) {
    describe(name, () => {
      for (const type of ALL_TYPES) {
        it(`moves a ${type}`, () => {
          const e = BUILDERS[type]();
          const before = fingerprint(e);
          apply([e]);
          expect(fingerprint(e), `${name} left the ${type} where it was`).not.toBe(before);
        });
      }
    });
  }

  it("moves every type at once, the way a real multi-selection does", () => {
    // The per-type cases above pass a single entity. The chains run over a
    // list, so this drives the shape the tools actually hand them.
    const all = ALL_TYPES.map((t) => BUILDERS[t]());
    const before = all.map(fingerprint);
    applyRotate(all, 0, 0, Math.PI / 2);
    for (let i = 0; i < all.length; i++) {
      expect(fingerprint(all[i]), `${ALL_TYPES[i]} did not rotate with the selection`).not.toBe(
        before[i],
      );
    }
  });
});
