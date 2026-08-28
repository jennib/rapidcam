// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import Ajv2020 from "ajv/dist/2020";
import { describe, expect, test } from "vitest";
import { applyFile, serializeDoc } from "../src/io/fileio";
import {
  captureBlock,
  finishBlockEdit,
  insertLinkedBlock,
  rematerializeInstances,
  renameBlockDefinition,
  type BlockDef,
} from "../src/model/blockLibrary";
import { makeConstraint } from "../src/model/constraints";
import { CADDocument, type GroupDef } from "../src/model/document";
import { CircleEntity, type Entity, LineEntity } from "../src/model/entities";

const here = dirname(fileURLToPath(import.meta.url));
const schema = JSON.parse(readFileSync(join(here, "..", "public", "schema", "rcam-v3.schema.json"), "utf8"));
const validateSchema = new Ajv2020({ allErrors: true, strict: false }).compile(schema);

/** A block centred at (50,50): a horizontal line plus a circle. */
function makeDoc(): { doc: CADDocument; block: GroupDef } {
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
  return { doc, block: doc.groups[0] };
}

/** The library-side view of a block, as `captureBlock` would store it. */
function libDef(doc: CADDocument, block: GroupDef, id: string): BlockDef {
  return { id, name: "Widget", entities: captureBlock(doc, block), updatedAt: 0 };
}

/** The member of `group` with the given entity type. */
function member(doc: CADDocument, group: GroupDef, type: string): Entity {
  return group.entityIds
    .map((id) => doc.entities.find((e) => e.id === id))
    .find((e): e is Entity => e?.type === type)!;
}

describe("linked block instances", () => {
  test("insertLinkedBlock stores one definition and links the group", () => {
    const { doc, block } = makeDoc();
    const inserted = insertLinkedBlock(doc, libDef(doc, block, "blklib-a"), {
      origin: { x: 100, y: 100 },
    });

    expect(inserted).toHaveLength(2);
    expect(doc.blockDefinitions).toHaveLength(1);
    expect(doc.blockDefinitions[0].id).toBe("blklib-a");
    const group = doc.groups.find((g) => g.rigid && g.definitionId);
    expect(group?.definitionId).toBe("blklib-a");
  });

  test("two inserts of the same definition share it", () => {
    const { doc, block } = makeDoc();
    const def = libDef(doc, block, "blklib-shared");
    insertLinkedBlock(doc, def, { origin: { x: 0, y: 0 } });
    insertLinkedBlock(doc, def, { origin: { x: 100, y: 0 } });

    expect(doc.blockDefinitions).toHaveLength(1);
    expect(doc.groups.filter((g) => g.definitionId === "blklib-shared")).toHaveLength(2);
  });

  test("renameBlockDefinition renames the definition and every instance", () => {
    const { doc, block } = makeDoc();
    const def = libDef(doc, block, "blklib-ren");
    insertLinkedBlock(doc, def, { origin: { x: 0, y: 0 } });
    insertLinkedBlock(doc, def, { origin: { x: 100, y: 0 } });

    renameBlockDefinition(doc, "blklib-ren", "Bracket");

    expect(doc.blockDefinitions).toHaveLength(1);
    expect(doc.blockDefinitions[0].name).toBe("Bracket");
    const linked = doc.groups.filter((g) => g.definitionId === "blklib-ren");
    expect(linked).toHaveLength(2);
    expect(linked.every((g) => g.name === "Bracket")).toBe(true);
  });

  test("renameBlockDefinition is a no-op for an unknown definition", () => {
    const { doc } = makeDoc();
    renameBlockDefinition(doc, "nope", "Bracket");
    expect(doc.groups[0].name).toBe("Widget");
    expect(doc.blockDefinitions).toHaveLength(0);
  });

  test("pruneBlockDefinitions drops a definition no group references", () => {
    const { doc, block } = makeDoc();
    insertLinkedBlock(doc, libDef(doc, block, "blklib-prune"), { origin: { x: 100, y: 100 } });
    expect(doc.blockDefinitions).toHaveLength(1);

    // Explode the only instance (its group goes), then prune.
    doc.groups = doc.groups.filter((g) => !g.definitionId);
    doc.pruneBlockDefinitions();
    expect(doc.blockDefinitions).toHaveLength(0);
  });

  test("pruneBlockDefinitions keeps a definition a surviving instance references", () => {
    const { doc, block } = makeDoc();
    const def = libDef(doc, block, "blklib-keep");
    insertLinkedBlock(doc, def, { origin: { x: 0, y: 0 } });
    insertLinkedBlock(doc, def, { origin: { x: 100, y: 0 } });
    expect(doc.blockDefinitions).toHaveLength(1);

    // Explode one of the two instances; the other still references the definition.
    const exploded = doc.groups.find((g) => g.definitionId)!;
    doc.groups = doc.groups.filter((g) => g !== exploded);
    doc.pruneBlockDefinitions();
    expect(doc.blockDefinitions).toHaveLength(1);
    expect(doc.blockDefinitions[0].id).toBe("blklib-keep");
  });

  test("a linked block survives a save/load round-trip", () => {
    const { doc, block } = makeDoc();
    insertLinkedBlock(doc, libDef(doc, block, "blklib-rt"), { origin: { x: 42, y: 42 } });

    const doc2 = new CADDocument({ width: 1, height: 1 });
    applyFile(doc2, serializeDoc(doc, "Linked"));

    expect(doc2.blockDefinitions).toHaveLength(1);
    expect(doc2.blockDefinitions[0].id).toBe("blklib-rt");
    expect(doc2.blockDefinitions[0].name).toBe("Widget");
    expect(doc2.blockDefinitions[0].entities).toHaveLength(2);
    const linked = doc2.groups.find((g) => g.definitionId);
    expect(linked?.definitionId).toBe("blklib-rt");
    expect(linked?.rigid).toBe(true);
  });

  test("a linked-block file validates against the published schema", () => {
    const { doc, block } = makeDoc();
    insertLinkedBlock(doc, libDef(doc, block, "blklib-schema"), { origin: { x: 0, y: 0 } });

    expect(validateSchema(serializeDoc(doc, "Linked"))).toBe(true);
  });

  test("finishing a linked block edit re-projects every instance", () => {
    const { doc, block } = makeDoc();
    const def = libDef(doc, block, "blklib-edit");
    insertLinkedBlock(doc, def, { origin: { x: 0, y: 0 } });
    insertLinkedBlock(doc, def, { origin: { x: 200, y: 0 } });

    const a = doc.groups.find((g) => g.definitionId && g.origin?.x === 0)!;
    const b = doc.groups.find((g) => g.definitionId && g.origin?.x === 200)!;
    a.rigid = false;
    doc.editingBlockId = a.id;
    // Edit the definition through instance A: widen its circle 5 -> 8.
    (member(doc, a, "circle") as CircleEntity).radius = 8;

    finishBlockEdit(doc, a.id);

    // The shared definition holds the edit...
    const circleSnap = doc.blockDefinitions[0].entities.find((s) => s.type === "circle") as {
      radius: number;
    };
    expect(circleSnap.radius).toBeCloseTo(8, 6);
    // ...and both instances carry it, each at its own origin.
    expect((member(doc, a, "circle") as CircleEntity).radius).toBeCloseTo(8, 6);
    const bCircle = member(doc, b, "circle") as CircleEntity;
    expect(bCircle.radius).toBeCloseTo(8, 6);
    expect(bCircle.center.x).toBeCloseTo(200, 6);
    expect(a.rigid).toBe(true);
    expect(b.rigid).toBe(true);
  });

  test("re-materialization preserves each instance's insert scale", () => {
    const { doc, block } = makeDoc();
    const def = libDef(doc, block, "blklib-scale");
    insertLinkedBlock(doc, def, { origin: { x: 0, y: 0 }, scale: 1 });
    insertLinkedBlock(doc, def, { origin: { x: 200, y: 0 }, scale: 2 });

    const a = doc.groups.find((g) => g.definitionId && g.origin?.x === 0)!;
    a.rigid = false;
    doc.editingBlockId = a.id;
    (member(doc, a, "circle") as CircleEntity).radius = 8;

    finishBlockEdit(doc, a.id);

    const b = doc.groups.find((g) => g.definitionId && g.origin?.x === 200)!;
    const bCircle = member(doc, b, "circle") as CircleEntity;
    expect(bCircle.radius).toBeCloseTo(16, 6); // 8 * the instance's scale 2
    expect(bCircle.center.x).toBeCloseTo(200, 6);
  });

  /**
   * This asserted `doc.constraints` became `[]` — re-materialisation dropped and
   * re-created every member with a fresh id, so `pruneReferences` swept away
   * everything bound to them. That was the bug, not the contract: the same sweep
   * emptied CAM operations on linked instances (see
   * `test/blockLinkedIdStability.test.ts`).
   *
   * The invariant the test was really protecting is "no DANGLING references
   * afterwards", and that still holds — now because members keep their ids, so
   * nothing is left dangling to prune.
   */
  test("re-materialization keeps constraints on surviving members, and leaves none dangling", () => {
    const { doc, block } = makeDoc();
    insertLinkedBlock(doc, libDef(doc, block, "blklib-prune"), { origin: { x: 0, y: 0 } });
    const a = doc.groups.find((g) => g.definitionId)!;
    const circleId = member(doc, a, "circle").id;
    doc.addConstraint(makeConstraint("fixed", { entities: [circleId] }));

    const def0 = doc.blockDefinitions[0];
    def0.entities = def0.entities.map((s) => (s.type === "circle" ? { ...s, radius: 9 } : s));
    rematerializeInstances(doc, def0);

    expect(doc.constraints).toHaveLength(1);
    expect(doc.constraints[0].entities).toEqual([circleId]);
    // The edit really did land, and nothing points at geometry that is gone.
    expect((member(doc, a, "circle") as CircleEntity).radius).toBeCloseTo(9, 6);
    const live = new Set(doc.entities.map((e) => e.id));
    for (const c of doc.constraints) for (const id of c.entities) expect(live.has(id)).toBe(true);
  });
});
