import { describe, expect, test } from "vitest";
import { CADDocument } from "../src/model/document";
import { LineEntity } from "../src/model/entities";

/**
 * Phase 1 data-model foundation: a group can be a rigid block. The new
 * `rigid`/`origin`/`angle` fields are additive, so loose groups (and old files)
 * stay loose, and the fields must survive the snapshot/restore round-trip that
 * undo, the design tree, clipboard and save all go through.
 */

describe("block group model", () => {
  test("rigid / origin / angle survive a snapshot round-trip", () => {
    const doc = new CADDocument({ width: 200, height: 200 }, "mm");
    const a = doc.add(new LineEntity({ x: 0, y: 0 }, { x: 10, y: 0 }));
    const b = doc.add(new LineEntity({ x: 0, y: 10 }, { x: 10, y: 10 }));
    doc.groups.push({
      id: "blk-1",
      name: "Widget",
      entityIds: [a.id, b.id],
      rigid: true,
      origin: { x: 5, y: 5 },
      angle: Math.PI / 4,
    });

    const restored = new CADDocument({ width: 200, height: 200 }, "mm");
    restored.restore(doc.snapshot());

    const g = restored.groups[0];
    expect(g.rigid).toBe(true);
    expect(g.origin).toEqual({ x: 5, y: 5 });
    expect(g.angle).toBeCloseTo(Math.PI / 4);
  });

  test("a loose group snapshots with no rigid fields", () => {
    const doc = new CADDocument({ width: 200, height: 200 }, "mm");
    const a = doc.add(new LineEntity({ x: 0, y: 0 }, { x: 10, y: 0 }));
    doc.groups.push({ id: "g1", name: "", entityIds: [a.id] });

    const snap = doc.snapshot();
    expect(snap.groups?.[0].rigid).toBeUndefined();
    expect(snap.groups?.[0].origin).toBeUndefined();
    expect(snap.groups?.[0].angle).toBeUndefined();
  });
});
