// @vitest-environment happy-dom
import { describe, expect, test } from "vitest";
import { applyFile, serializeDoc } from "../src/io/fileio";
import {
  type BlockDef,
  captureBlock,
  enterBlockEdit,
  insertLinkedBlock,
} from "../src/model/blockLibrary";
import { CADDocument, type GroupDef } from "../src/model/document";
import { CircleEntity, LineEntity } from "../src/model/entities";

/**
 * A save taken part way through `Edit Block` must still write a re-openable
 * block.
 *
 * Edit Block sets `rigid = false` so the members edit loose, and
 * `doc.editingBlockPath` — which lives in `snapshot()` (undo) but deliberately not
 * in the file. Persisting the document in that state wrote the group with no
 * `rigid` flag at all, so reopening gave back a plain loose group and the block
 * was gone for good. Autosave fires 2 s after any change, and entering the edit
 * IS a change, so this destroyed the block with no user action whatsoever.
 *
 * The fix re-freezes the block in the FILE only. Finishing the edit for real on
 * save would be worse than the bug: autosave would eject the user from Edit
 * Block every two seconds.
 */

/** A block of two entities centred at (50,50), mid-edit. */
function editingDoc(): { doc: CADDocument; block: GroupDef } {
  const doc = new CADDocument({ width: 400, height: 300 }, "mm");
  const line = doc.add(new LineEntity({ x: 40, y: 50 }, { x: 60, y: 50 }));
  const circle = doc.add(new CircleEntity({ x: 50, y: 50 }, 5));
  doc.groups.push({
    id: "blk-1",
    name: "Widget",
    entityIds: [line.id, circle.id],
    rigid: true,
    origin: { x: 50, y: 50 },
    angle: Math.PI / 6,
  });
  const block = doc.groups[0];
  // Exactly what the Edit Block command does.
  enterBlockEdit(doc, block.id);
  return { doc, block };
}

function reopen(doc: CADDocument): CADDocument {
  const fresh = new CADDocument({ width: 400, height: 300 }, "mm");
  applyFile(fresh, serializeDoc(doc, "midedit") as never);
  return fresh;
}

describe("a save taken mid-Edit-Block", () => {
  test("reopens as a rigid block, keeping its angle", () => {
    const { doc } = editingDoc();
    const g = reopen(doc).groups.find((x) => x.id === "blk-1")!;
    expect(g.rigid).toBe(true);
    expect(g.angle).toBeCloseTo(Math.PI / 6, 9);
  });

  test("does not end the user's edit — the live document is untouched", () => {
    const { doc, block } = editingDoc();
    serializeDoc(doc, "midedit");
    // The whole point: saving must not eject the user from Edit Block.
    expect(block.rigid).toBe(false);
    expect(doc.editingBlock).toBe("blk-1");
  });

  test("the written origin re-centres on members moved during the edit", () => {
    const { doc } = editingDoc();
    for (const e of doc.entities)
      if (doc.groups[0].entityIds.includes(e.id)) e.translate({ x: 10, y: 4 });
    const g = reopen(doc).groups.find((x) => x.id === "blk-1")!;
    expect(g.origin!.x).toBeCloseTo(60, 6);
    expect(g.origin!.y).toBeCloseTo(54, 6);
  });

  test("a linked instance reopens rigid and KEEPS its origin", () => {
    // Its origin is where the definition's local (0,0) lands, so re-centring it
    // would shift the instance on the next re-materialisation.
    const doc = new CADDocument({ width: 400, height: 300 }, "mm");
    const line = doc.add(new LineEntity({ x: 40, y: 50 }, { x: 60, y: 50 }));
    const circle = doc.add(new CircleEntity({ x: 50, y: 50 }, 5));
    doc.groups.push({
      id: "src",
      name: "Widget",
      entityIds: [line.id, circle.id],
      rigid: true,
      origin: { x: 50, y: 50 },
      angle: 0,
    });
    const def: BlockDef = {
      id: "blklib-a",
      name: "Widget",
      entities: captureBlock(doc, doc.groups[0]),
      updatedAt: 0,
    };
    insertLinkedBlock(doc, def, { origin: { x: 200, y: 150 } });
    const inst = doc.groups.find((g) => g.definitionId)!;

    enterBlockEdit(doc, inst.id);
    // Drag a member well away from the instance origin.
    const moved = doc.entities.find((e) => inst.entityIds.includes(e.id))!;
    moved.translate({ x: 40, y: 0 });

    const g = reopen(doc).groups.find((x) => x.id === inst.id)!;
    expect(g.rigid).toBe(true);
    expect(g.origin).toEqual({ x: 200, y: 150 });
  });

  // --- controls: the fix must touch nothing else -----------------------------

  test("a rigid block NOT being edited serializes unchanged", () => {
    const { doc, block } = editingDoc();
    block.rigid = true;
    doc.editingBlockPath = [];
    const g = reopen(doc).groups.find((x) => x.id === "blk-1")!;
    expect(g.rigid).toBe(true);
    // Origin is left exactly as stored — not re-centred behind the user's back.
    expect(g.origin).toEqual({ x: 50, y: 50 });
  });

  test("a genuinely loose group is still loose after a save", () => {
    const doc = new CADDocument({ width: 400, height: 300 }, "mm");
    const a = doc.add(new LineEntity({ x: 0, y: 0 }, { x: 10, y: 0 }));
    const b = doc.add(new LineEntity({ x: 0, y: 5 }, { x: 10, y: 5 }));
    doc.groups.push({ id: "loose", name: "Feature output", entityIds: [a.id, b.id] });
    const g = reopen(doc).groups.find((x) => x.id === "loose")!;
    expect(g.rigid).toBeUndefined();
  });
});
