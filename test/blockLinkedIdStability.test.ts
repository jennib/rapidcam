// @vitest-environment happy-dom
import { describe, expect, test } from "vitest";
import type { CAMOperation } from "../src/cam/types";
import {
  type BlockDef,
  captureBlock,
  enterBlockEdit,
  finishBlockEdit,
  insertBlockAsGroup,
  insertLinkedBlock,
} from "../src/model/blockLibrary";
import { makeConstraint } from "../src/model/constraints";
import { CADDocument, type GroupDef } from "../src/model/document";
import { CircleEntity, LineEntity } from "../src/model/entities";

/**
 * Re-materialising a linked instance must not churn its members' ids.
 *
 * It used to drop every member and rebuild it with a fresh id, so
 * `pruneReferences` then filtered away everything bound to them: a Profile op
 * came back with `entityIds: []` — still listed, correctly named, cutting
 * nothing — and constraints and dimensions went the same way. It fired on the
 * ordinary Phase 2b workflow (edit one instance, every instance updates) and on
 * every instance of the definition, not only the edited one.
 *
 * `cam/lint.ts` catches the empty op at export, so this never silently cut air;
 * the loss was of the binding, silently, at edit time.
 */

function profileOp(id: string, entityIds: string[]): CAMOperation {
  return {
    id,
    name: `Profile ${id}`,
    type: "profile",
    entityIds,
    side: "outside",
    toolType: "end-mill",
    toolNumber: 1,
    diameter: 6,
    feedrate: 800,
    plungeRate: 300,
    spindleSpeed: 18000,
    safeZ: 5,
    depth: -5,
    stepdown: 1,
    stepover: 0.4,
  };
}

/** A document with a saved definition and `count` linked instances of it. */
function linkedDoc(count = 1): { doc: CADDocument; def: BlockDef; insts: GroupDef[] } {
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
  // Drop the source block so only the linked instances remain.
  doc.groups = [];
  doc.entities = doc.entities.filter((e) => e.id !== line.id && e.id !== circle.id);
  const insts: GroupDef[] = [];
  for (let i = 0; i < count; i++) {
    insertLinkedBlock(doc, def, { origin: { x: 100 + i * 100, y: 150 } });
    insts.push(doc.groups[doc.groups.length - 1]);
  }
  return { doc, def, insts };
}

/** Run the real Edit Block → Finish cycle on one instance. */
function editAndFinish(doc: CADDocument, inst: GroupDef, move = { x: 5, y: 0 }): void {
  enterBlockEdit(doc, inst.id);
  const member = doc.entities.find((e) => inst.entityIds.includes(e.id));
  member?.translate(move);
  finishBlockEdit(doc, inst.id);
}

describe("linked block re-materialisation keeps member ids", () => {
  test("a toolpath on the edited instance keeps its geometry", () => {
    const { doc, insts } = linkedDoc();
    const before = [...insts[0].entityIds];
    doc.operations.push(profileOp("op1", before));

    editAndFinish(doc, insts[0]);

    expect(doc.operations[0].entityIds).toEqual(before);
    // And the members really are still there to cut.
    for (const id of before) expect(doc.entities.some((e) => e.id === id)).toBe(true);
  });

  test("a toolpath on ANOTHER instance survives editing the first", () => {
    // rematerializeInstances re-projects every instance, so instance B's members
    // were destroyed by an edit to instance A.
    const { doc, insts } = linkedDoc(2);
    const bIds = [...insts[1].entityIds];
    doc.operations.push(profileOp("opB", bIds));

    editAndFinish(doc, insts[0]);

    expect(doc.operations[0].entityIds).toEqual(bIds);
    expect(insts[1].entityIds).toEqual(bIds);
  });

  test("a constraint on a member survives the edit", () => {
    const { doc, insts } = linkedDoc();
    const outside = doc.add(new LineEntity({ x: 0, y: 0 }, { x: 10, y: 0 }));
    doc.constraints.push(
      makeConstraint("coincident", {
        points: [
          { entityId: insts[0].entityIds[0], key: "a" },
          { entityId: outside.id, key: "a" },
        ],
      } as never) as never,
    );

    editAndFinish(doc, insts[0]);

    expect(doc.constraints).toHaveLength(1);
  });

  test("the edit still reaches every instance's geometry", () => {
    // Ids are stable; positions must still update, or the fix would be a no-op.
    const { doc, insts } = linkedDoc(2);
    const bMemberBefore = {
      ...doc.entities.find((e) => e.id === insts[1].entityIds[0])!.bounds().min,
    };

    editAndFinish(doc, insts[0], { x: 25, y: 0 });

    const bMemberAfter = doc.entities.find((e) => e.id === insts[1].entityIds[0])!.bounds().min;
    expect(bMemberAfter.x).not.toBeCloseTo(bMemberBefore.x, 6);
  });

  // --- controls -------------------------------------------------------------

  test("CONTROL: a genuinely new insert still gets FRESH ids", () => {
    // materializeMembers is shared with the insert path, where two inserts of the
    // same definition must never collide. Reusing ids there would be the bug.
    const { doc, def } = linkedDoc();
    const first = insertBlockAsGroup(doc, def, { origin: { x: 10, y: 10 } });
    const second = insertBlockAsGroup(doc, def, { origin: { x: 200, y: 10 } });
    const firstIds = new Set(first.map((e) => e.id));
    expect(first).toHaveLength(2);
    expect(second).toHaveLength(2);
    for (const e of second) expect(firstIds.has(e.id)).toBe(false);
    // No duplicate ids anywhere in the document.
    const all = doc.entities.map((e) => e.id);
    expect(new Set(all).size).toBe(all.length);
  });

  test("CONTROL: a member deleted during the edit IS pruned from the toolpath", () => {
    // The surplus id going unused is correct — that geometry is genuinely gone.
    const { doc, insts } = linkedDoc();
    const ids = [...insts[0].entityIds];
    doc.operations.push(profileOp("op1", ids));

    enterBlockEdit(doc, insts[0].id);
    const doomed = ids[1];
    doc.entities = doc.entities.filter((e) => e.id !== doomed);
    doc.pruneReferences();
    finishBlockEdit(doc, insts[0].id);

    expect(doc.operations[0].entityIds).toEqual([ids[0]]);
  });
});
