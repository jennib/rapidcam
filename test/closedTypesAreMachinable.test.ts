/**
 * Every entity type that IS a closed shape must produce a machinable loop.
 *
 * `collectClosedLoops` is an `instanceof` chain, so a new closed type that is
 * missing from it falls straight off the end: no error, no warning, geometry
 * that draws perfectly and is simply never cut. That is the worst shape of bug
 * this codebase produces — the part comes off the machine wrong and nothing
 * said anything — and the compiler cannot catch it, because an `instanceof`
 * chain has no exhaustiveness.
 *
 * `EllipseEntity` was missing from it while already rendering, saving, snapping
 * and offsetting correctly (#243). Hence this file.
 *
 * The list is deliberately SPLIT rather than derived: saying which types are
 * closed is a judgement no table in the codebase makes, and writing it here
 * forces whoever adds a type to answer the question. Both halves are asserted —
 * an open type that started producing loops would be just as wrong.
 */

import { describe, expect, it } from "vitest";
import {
  ArcEntity,
  BezierEntity,
  CircleEntity,
  EllipseEntity,
  ENTITY_TYPES,
  type Entity,
  type EntityType,
  LineEntity,
  PointEntity,
  PolylineEntity,
  RasterImageEntity,
  RectEntity,
  TextEntity,
} from "../src/model/entities";
import { collectClosedLoops } from "../src/cam/loops";
import { signedArea } from "../src/cam/offset";

/** A specimen of each type, sized so a real loop has real area. */
const BUILDERS: Record<EntityType, () => Entity> = {
  line: () => new LineEntity({ x: 0, y: 0 }, { x: 40, y: 0 }),
  circle: () => new CircleEntity({ x: 50, y: 50 }, 20),
  ellipse: () => new EllipseEntity({ x: 50, y: 50 }, 30, 18, Math.PI / 6),
  rectangle: () => new RectEntity({ x: 0, y: 0 }, { x: 40, y: 25 }),
  polyline: () =>
    new PolylineEntity(
      [
        { x: 0, y: 0 },
        { x: 40, y: 0 },
        { x: 40, y: 30 },
      ],
      true,
    ),
  arc: () => new ArcEntity({ x: 50, y: 50 }, 20, 0, Math.PI / 2),
  bezier: () =>
    new BezierEntity({ x: 0, y: 0 }, { x: 10, y: 20 }, { x: 30, y: 20 }, { x: 40, y: 0 }),
  point: () => new PointEntity({ x: 5, y: 5 }),
  text: () => new TextEntity("O", "bundled-sans", 20, { x: 0, y: 0 }),
  image: () => new RasterImageEntity("img-1", { x: 0, y: 0 }, 30, 20),
};

/**
 * Types that are a closed boundary ON THEIR OWN, so one of them alone must
 * yield at least one loop.
 *
 * `text` is excluded deliberately: its contours are real closed loops, but they
 * come from the font, so a specimen only produces them when a font is loaded —
 * a condition about the fixture rather than about the dispatch this guards.
 */
const CLOSED_ALONE: EntityType[] = ["circle", "ellipse", "rectangle", "polyline"];

/**
 * Types that are an OPEN curve or not geometry at all. One alone yields nothing
 * — they only become loops by chaining with others, which
 * `chainOpenCurvesIntoLoops` covers.
 */
const OPEN_ALONE: EntityType[] = ["line", "arc", "bezier", "point", "image"];

describe("closed entity types are machinable", () => {
  it("classifies every entity type as closed, open, or deliberately excluded", () => {
    // The fixture cannot silently shrink: a new type must be named somewhere.
    const all = (Object.keys(ENTITY_TYPES) as EntityType[]).sort();
    const named = [...CLOSED_ALONE, ...OPEN_ALONE, "text"].sort();
    expect(named).toEqual(all);
    expect(Object.keys(BUILDERS).sort()).toEqual(all);
  });

  for (const type of CLOSED_ALONE) {
    it(`a lone ${type} yields a loop with real area`, () => {
      const loops = collectClosedLoops([BUILDERS[type]()]);
      expect(loops.length, `${type} produced no machinable loop — it would draw but never cut`).toBe(
        1,
      );
      // Area, not merely "a loop": a degenerate ring of coincident points would
      // satisfy a count and cut nothing.
      expect(Math.abs(signedArea(loops[0].verts))).toBeGreaterThan(1);
    });
  }

  for (const type of OPEN_ALONE) {
    it(`a lone ${type} yields no loop, as an open curve should`, () => {
      expect(collectClosedLoops([BUILDERS[type]()])).toEqual([]);
    });
  }

  it("skips a closed shape marked as construction", () => {
    // The other half of the contract, and what the boolean ops rely on to keep
    // CAM from cutting their inputs as well as their result.
    const e = BUILDERS.ellipse();
    e.isConstruction = true;
    expect(collectClosedLoops([e])).toEqual([]);
  });

  it("gives an ellipse the area its semi-axes say, not its bounding box", () => {
    // π·rx·ry = π·30·18 ≈ 1696. A tessellation that used the rotated AABB, or
    // that ignored `angle` and produced a differently-shaped ring, would still
    // be "a loop with real area" above.
    const loops = collectClosedLoops([BUILDERS.ellipse()]);
    expect(Math.abs(signedArea(loops[0].verts))).toBeCloseTo(Math.PI * 30 * 18, -1);
  });
});
