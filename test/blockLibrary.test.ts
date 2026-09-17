// @vitest-environment happy-dom
import { beforeEach, describe, expect, test } from "vitest";
import { StorageKeys } from "../src/core/storageKeys";
import {
  captureBlock,
  deleteBlock,
  getBlock,
  instantiateBlock,
  listBlocks,
  renameBlock,
  saveBlock,
} from "../src/model/blockLibrary";
import { CADDocument, type GroupDef } from "../src/model/document";
import { CircleEntity, LineEntity } from "../src/model/entities";

/** A block centred at (50,50): a horizontal line plus a circle. */
function makeDoc() {
  const doc = new CADDocument({ width: 400, height: 300 }, "mm");
  const line = doc.add(new LineEntity({ x: 40, y: 50 }, { x: 60, y: 50 }));
  const circle = doc.add(new CircleEntity({ x: 50, y: 50 }, 5));
  doc.groups.push({
    id: "blk-1",
    name: "Widget",
    entityIds: [line.id, circle.id],
    rigid: true,
    origin: { x: 50, y: 50 },
    angle: 0,
  });
  return { doc, line, circle, block: doc.groups[0] };
}

beforeEach(() => {
  localStorage.removeItem(StorageKeys.blockLibrary);
});

describe("captureBlock", () => {
  test("serializes members in the canonical local frame without mutating them", () => {
    const { doc, line, circle, block } = makeDoc();
    const lineBefore = { a: { ...line.a }, b: { ...line.b } };

    const snapshots = captureBlock(doc, block);

    expect(snapshots).toHaveLength(2);
    const lineSnap = snapshots.find((s) => s.type === "line")!;
    expect(lineSnap).toMatchObject({ a: { x: -10, y: 0 }, b: { x: 10, y: 0 } });
    const circleSnap = snapshots.find((s) => s.type === "circle")!;
    expect(circleSnap).toMatchObject({ center: { x: 0, y: 0 }, radius: 5 });
    // Every stored member is unselected, whatever the document's selection state.
    expect(snapshots.every((s) => s.selected === false)).toBe(true);
    // The document is untouched.
    expect(line.a).toEqual(lineBefore.a);
    expect(line.b).toEqual(lineBefore.b);
    expect(circle.center).toEqual({ x: 50, y: 50 });
  });

  test("returns an empty array for a block with no live members", () => {
    const doc = new CADDocument({ width: 100, height: 100 });
    const block: GroupDef = {
      id: "blk-x",
      name: "",
      entityIds: ["missing"],
      rigid: true,
      origin: { x: 0, y: 0 },
      angle: 0,
    };
    expect(captureBlock(doc, block)).toEqual([]);
  });
});

describe("instantiateBlock", () => {
  test("applies uniform scale, then rotation, then translation", () => {
    const { doc, block } = makeDoc();
    const def = { id: "d", name: "Widget", entities: captureBlock(doc, block), updatedAt: 0 };

    // Insert at (200,100), scaled x2, rotated 90° CCW.
    const inserted = instantiateBlock(doc, def, {
      origin: { x: 200, y: 100 },
      scale: 2,
      angle: Math.PI / 2,
    });

    expect(inserted).toHaveLength(2);
    const line = inserted.find((e) => e.type === "line") as LineEntity;
    const circle = inserted.find((e) => e.type === "circle") as CircleEntity;
    // Local (-20,0)->(20,0) rotated 90° CCW -> (0,-20)->(0,20), translated.
    expect(line.a.x).toBeCloseTo(200, 6);
    expect(line.a.y).toBeCloseTo(80, 6);
    expect(line.b.x).toBeCloseTo(200, 6);
    expect(line.b.y).toBeCloseTo(120, 6);
    expect(circle.center.x).toBeCloseTo(200, 6);
    expect(circle.center.y).toBeCloseTo(100, 6);
    expect(circle.radius).toBeCloseTo(10, 6);
    // Inserted members are the new selection.
    expect(inserted.every((e) => e.selected)).toBe(true);
    expect(doc.entities).toHaveLength(5); // origin + 2 originals + 2 inserted
  });

  test("inserting the same definition twice yields fresh, non-colliding ids", () => {
    const { doc, block } = makeDoc();
    const def = { id: "d", name: "Widget", entities: captureBlock(doc, block), updatedAt: 0 };
    const a = instantiateBlock(doc, def, { origin: { x: 0, y: 0 } });
    const b = instantiateBlock(doc, def, { origin: { x: 100, y: 0 } });
    const aIds = new Set(a.map((e) => e.id));
    expect(b.every((e) => !aIds.has(e.id))).toBe(true);
    expect(a[0].id).not.toBe(b[0].id);
  });

  test("defaults scale to 1 and angle to 0", () => {
    const { doc, block } = makeDoc();
    const def = { id: "d", name: "Widget", entities: captureBlock(doc, block), updatedAt: 0 };
    const inserted = instantiateBlock(doc, def, { origin: { x: 0, y: 0 } });
    const line = inserted.find((e) => e.type === "line") as LineEntity;
    expect(line.a).toEqual({ x: -10, y: 0 });
    expect(line.b).toEqual({ x: 10, y: 0 });
  });
});

describe("the saved-block library", () => {
  test("save, list, get, then delete", () => {
    expect(listBlocks()).toEqual([]);
    const { doc, block } = makeDoc();
    const saved = saveBlock("My Widget", captureBlock(doc, block));

    expect(saved.name).toBe("My Widget");
    expect(saved.entities).toHaveLength(2);
    expect(listBlocks()).toHaveLength(1);
    expect(getBlock(saved.id)?.name).toBe("My Widget");

    deleteBlock(saved.id);
    expect(listBlocks()).toEqual([]);
    expect(getBlock(saved.id)).toBeUndefined();
  });

  test("an empty name falls back to 'Block'", () => {
    const saved = saveBlock("   ", []);
    expect(saved.name).toBe("Block");
  });

  test("rename updates the saved name in place without duplicating", () => {
    const saved = saveBlock("Old Name", []);
    renameBlock(saved.id, "New Name");
    expect(listBlocks()).toHaveLength(1);
    expect(listBlocks()[0].id).toBe(saved.id);
    expect(getBlock(saved.id)?.name).toBe("New Name");
  });

  test("rename to an empty name falls back to 'Block'", () => {
    const saved = saveBlock("Old Name", []);
    renameBlock(saved.id, "   ");
    expect(getBlock(saved.id)?.name).toBe("Block");
  });

  test("a corrupt store degrades to an empty list", () => {
    localStorage.setItem(StorageKeys.blockLibrary, "{not json");
    expect(listBlocks()).toEqual([]);
  });
});
