import { describe, expect, test } from "vitest";
import {
  editingBlockOf,
  rotateBlock,
  scaleBlock,
  singleBlockOf,
  translateBlock,
} from "../src/core/transform";
import { dist } from "../src/core/vec2";
import { makeConstraint } from "../src/model/constraints";
import { CADDocument } from "../src/model/document";
import { CircleEntity, LineEntity } from "../src/model/entities";
import { type PinMap, solve } from "../src/solver/solver";

/** Two lines forming an L at (0,0)-(10,0)-(10,10), grouped as a rigid block. */
function block(): { doc: CADDocument; a: LineEntity; b: LineEntity } {
  const doc = new CADDocument({ width: 300, height: 200 }, "mm");
  const a = doc.add(new LineEntity({ x: 0, y: 0 }, { x: 10, y: 0 }));
  const b = doc.add(new LineEntity({ x: 10, y: 0 }, { x: 10, y: 10 }));
  doc.groups.push({
    id: "blk",
    name: "",
    entityIds: [a.id, b.id],
    rigid: true,
    origin: { x: 5, y: 5 },
    angle: 0,
  });
  return { doc, a, b };
}

describe("block transforms", () => {
  test("translateBlock moves origin and members rigidly", () => {
    const { doc, a, b } = block();
    const blk = doc.groups[0];

    translateBlock(blk, doc, { x: 40, y: -5 });

    expect(blk.origin).toEqual({ x: 45, y: 0 });
    expect(a.a).toEqual({ x: 40, y: -5 });
    expect(dist(a.b, a.a)).toBeCloseTo(10, 6);
    expect(dist(b.b, a.a)).toBeCloseTo(Math.hypot(10, 10), 6);
  });

  test("rotateBlock rotates origin, angle, and members rigidly", () => {
    const { doc, a, b } = block();
    const blk = doc.groups[0];

    rotateBlock(blk, doc, 5, 5, Math.PI / 2);

    expect(blk.angle).toBeCloseTo(Math.PI / 2, 6);
    expect(blk.origin).toEqual({ x: 5, y: 5 }); // pivot = origin, so it stays
    expect(a.a.x).toBeCloseTo(10, 5);
    expect(a.a.y).toBeCloseTo(0, 5);
    expect(dist(a.b, a.a)).toBeCloseTo(10, 5);
    expect(dist(b.b, a.a)).toBeCloseTo(Math.hypot(10, 10), 5);
  });

  test("scaleBlock bakes the scale and re-freezes the origin", () => {
    const { doc, a } = block();
    const blk = doc.groups[0];

    scaleBlock(blk, doc, 5, 5, 2);

    expect(blk.origin).toEqual({ x: 5, y: 5 });
    expect(a.a).toEqual({ x: -5, y: -5 });
    expect(dist(a.b, a.a)).toBeCloseTo(20, 6);
  });

  test("singleBlockOf rejects a partial or mixed selection", () => {
    const { doc, a, b } = block();
    expect(singleBlockOf([a], doc)).toBeNull(); // b left out
    expect(singleBlockOf([a, b], doc)).toBe(doc.groups[0]);
    const loose = doc.add(new LineEntity({ x: 50, y: 50 }, { x: 60, y: 50 }));
    expect(singleBlockOf([a, b, loose], doc)).toBeNull(); // a non-member mixed in
  });

  test("editingBlockOf detects the block being edited, fully selected", () => {
    const { doc, a, b } = block();
    const blk = doc.groups[0];
    expect(editingBlockOf([a, b], doc)).toBeNull(); // not editing yet
    // Drawn BEFORE entering the edit, so it stays outside the block: geometry
    // added while inside now joins it (AutoCAD BEDIT), and an outsider is what
    // the "mixed" case below needs.
    const loose = doc.add(new LineEntity({ x: 50, y: 50 }, { x: 60, y: 50 }));

    blk.rigid = false;
    doc.editingBlockPath = [blk.id];
    expect(editingBlockOf([a, b], doc)).toBe(blk);
    expect(editingBlockOf([a], doc)).toBeNull(); // partial
    expect(editingBlockOf([a, b, loose], doc)).toBeNull(); // mixed
  });

  test("a cross-boundary pin resists a block drag instead of rotating it", () => {
    const { doc, a } = block();
    const blk = doc.groups[0];

    // A circle OUTSIDE the block, coincident with one member's endpoint, so the
    // block is pinned at that vertex (the same shape as the reported bug).
    const circle = doc.add(new CircleEntity({ x: 0, y: 0 }, 2));
    doc.addConstraint(
      makeConstraint("coincident", {
        points: [
          { entityId: circle.id, key: "c" },
          { entityId: a.id, key: "a" },
        ],
        entities: [],
      }),
    );

    const before = blk.angle!;
    translateBlock(blk, doc, { x: 50, y: 0 });

    // The drag pins the block's members (the fix): the cross-boundary pin then
    // resists instead of letting the block's free θ rotate it.
    const pins: PinMap = new Map();
    for (const id of blk.entityIds) {
      const ent = doc.entities.find((e) => e.id === id)!;
      for (const p of ent.dofPoints()) pins.set(`${id}:${p.key}`, { ...p.pos });
    }
    solve(doc, pins);

    expect(blk.angle!).toBeCloseTo(before, 6);
  });
});
