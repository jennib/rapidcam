/**
 * Offset refuses out loud, and stays quiet when there is nothing to refuse.
 *
 * `commitOffset`'s switch had no `default` while `doc.hitTest` picks anything
 * with a `distanceTo`, so a bezier or a text object ran the whole gesture —
 * Type to Draw field open, hint showing, no preview — and committed nothing
 * without a word (#239). Same class as the fillet/chamfer/extend refusals fixed
 * in #89.
 *
 * Both halves are pinned here, because the tools turn naggy otherwise: a real
 * pick of an unsupported type must SPEAK, and a miss must not.
 */

import { describe, expect, it } from "vitest";
import { CADDocument, ORIGIN_ENTITY_ID } from "../src/model/document";
import {
  ArcEntity,
  BezierEntity,
  CircleEntity,
  EllipseEntity,
  PolyBezierEntity,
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
import { bezierNode } from "../src/model/polyBezier";
import { commitOffset, offsetRefusal } from "../src/tools/offsetTool";

const BUILDERS: Record<EntityType, () => Entity> = {
  line: () => new LineEntity({ x: 0, y: 0 }, { x: 40, y: 0 }),
  circle: () => new CircleEntity({ x: 20, y: 20 }, 10),
  ellipse: () => new EllipseEntity({ x: 20, y: 20 }, 14, 8),
  polybezier: () => {
    const a = bezierNode("a", { x: 10, y: 10 });
    const b = bezierNode("b", { x: 60, y: 40 });
    a.outH = { x: 30, y: 45 };
    b.inH = { x: 40, y: 5 };
    return new PolyBezierEntity([a, b], false);
  },
  arc: () => new ArcEntity({ x: 20, y: 20 }, 10, 0, Math.PI / 2),
  polyline: () =>
    new PolylineEntity(
      [
        { x: 0, y: 0 },
        { x: 30, y: 0 },
        { x: 30, y: 20 },
      ],
      false,
    ),
  rectangle: () => new RectEntity({ x: 0, y: 0 }, { x: 40, y: 25 }),
  bezier: () =>
    new BezierEntity({ x: 0, y: 0 }, { x: 10, y: 20 }, { x: 30, y: 20 }, { x: 40, y: 0 }),
  text: () => new TextEntity("Ag", "bundled-sans", 10, { x: 0, y: 0 }),
  point: () => new PointEntity({ x: 5, y: 5 }),
  image: () => new RasterImageEntity("img-1", { x: 0, y: 0 }, 30, 20),
};

/** Types `commitOffset` actually builds a parallel copy for. */
const OFFSETTABLE: EntityType[] = [
  "line",
  "circle",
  "ellipse",
  "polybezier",
  "arc",
  "polyline",
  "rectangle",
];

function harness(entity: Entity) {
  const doc = new CADDocument({ width: 300, height: 250 });
  doc.add(entity);
  const notices: string[] = [];
  // A partial ToolContext — doc, pushHistory and notify are all commitOffset
  // touches. Typed the way the other offset tests type theirs.
  const ctx: any = {
    doc,
    pushHistory: () => {},
    notify: (m: string) => notices.push(m),
  };
  return { doc, notices, ctx, before: doc.entities.length };
}

describe("Offset refusals", () => {
  it("classifies every entity type", () => {
    // The fixture and the refusal table must agree on the whole union, or a new
    // entity type silently escapes both.
    const all = Object.keys(ENTITY_TYPES) as EntityType[];
    expect(Object.keys(BUILDERS).sort()).toEqual([...all].sort());
    for (const t of all) {
      const refusal = offsetRefusal(BUILDERS[t]());
      expect(OFFSETTABLE.includes(t) ? refusal === null : typeof refusal === "string").toBe(true);
    }
  });

  for (const type of Object.keys(BUILDERS) as EntityType[]) {
    if (OFFSETTABLE.includes(type)) {
      it(`offsets a ${type} and says nothing`, () => {
        const { doc, notices, ctx, before } = harness(BUILDERS[type]());
        commitOffset(doc.entities.find((e) => e.type === type) as Entity, 3, ctx);
        expect(doc.entities.length).toBeGreaterThan(before);
        expect(notices).toEqual([]);
      });
    } else {
      it(`refuses a ${type} with a reason, and adds nothing`, () => {
        const { doc, notices, ctx, before } = harness(BUILDERS[type]());
        const ent = doc.entities.find((e) => e.id !== ORIGIN_ENTITY_ID) as Entity;
        commitOffset(ent, 3, ctx);
        expect(doc.entities.length).toBe(before);
        expect(notices).toHaveLength(1);
        expect(notices[0].length).toBeGreaterThan(10);
      });
    }
  }

  it("points text at Explode, which is the real way through", () => {
    // Not a spelling test — the message has to name the escape hatch, because
    // Explode genuinely converts text to the glyph outlines offset accepts.
    const why = offsetRefusal(BUILDERS.text());
    expect(why).toMatch(/explode/i);
  });
});
