import { describe, expect, test } from "vitest";
import { blockIdsForDragExclude } from "../src/core/transform";
import { SnapEngine } from "../src/input/snapping";
import { CADDocument } from "../src/model/document";
import { LineEntity } from "../src/model/entities";
import { Viewport } from "../src/view/viewport";

/** A rigid block over (100,100)-(110,110): two lines, origin at the bbox centre. */
function blockDoc(): CADDocument {
  const doc = new CADDocument({ width: 300, height: 250 }, "mm");
  const a = doc.add(new LineEntity({ x: 100, y: 100 }, { x: 110, y: 100 }));
  const b = doc.add(new LineEntity({ x: 110, y: 100 }, { x: 110, y: 110 }));
  doc.groups.push({
    id: "blk-1",
    name: "",
    entityIds: [a.id, b.id],
    rigid: true,
    origin: { x: 105, y: 105 },
    angle: 0,
  });
  return doc;
}

describe("block drag self-snap", () => {
  test("snapPoints skips a block's reference points when its group id is excluded", () => {
    const doc = blockDoc();
    expect(doc.snapPoints().some((p) => p.entityId === "blk-1")).toBe(true);
    expect(doc.snapPoints(new Set(["blk-1"])).some((p) => p.entityId === "blk-1")).toBe(false);
  });

  test("blockIdsForDragExclude names every block that has a selected member", () => {
    const doc = blockDoc();
    const members = doc.groups[0].entityIds.map((id) => doc.entities.find((e) => e.id === id)!);
    expect(blockIdsForDragExclude(doc, members)).toEqual(new Set(["blk-1"]));
    // A partial selection still names the block — its ref points must not grab it.
    expect(blockIdsForDragExclude(doc, [members[0]])).toEqual(new Set(["blk-1"]));
    // An unrelated selection names nothing.
    const loose = doc.add(new LineEntity({ x: 200, y: 200 }, { x: 210, y: 200 }));
    expect(blockIdsForDragExclude(doc, [loose])).toEqual(new Set());
  });

  test("a dragged block moves instead of snapping to its own corner", () => {
    const doc = blockDoc();
    const view = new Viewport(); // scale = 3 px/mm
    const snap = new SnapEngine();
    snap.gridEnabled = false;

    const members = doc.groups[0].entityIds.map((id) => doc.entities.find((e) => e.id === id)!);
    const movedPoints = members.flatMap((e) => e.snapPoints().map((p) => p.pos));
    const memberIds = new Set(doc.groups[0].entityIds);
    const delta = { x: 0.5, y: 0.5 }; // ~2px at scale 3 — inside the 10px pickup

    // Without the block id excluded, the block's own `bl` corner (coincident with
    // a member endpoint) grabs the drag and cancels it — proving the guard matters.
    const broken = snap.resolveDrag(delta, movedPoints, view, doc, memberIds);
    expect(broken.delta.x).toBeCloseTo(0, 6);
    expect(broken.delta.y).toBeCloseTo(0, 6);

    // With the block id excluded, the drag passes through un-snapped.
    const fixed = snap.resolveDrag(delta, movedPoints, view, doc, new Set([...memberIds, "blk-1"]));
    expect(fixed.delta.x).toBeCloseTo(delta.x, 6);
    expect(fixed.delta.y).toBeCloseTo(delta.y, 6);
  });
});
