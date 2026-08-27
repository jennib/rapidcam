// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import Ajv2020 from "ajv/dist/2020";
import { describe, expect, test } from "vitest";
import { applyFile, serializeDoc } from "../src/io/fileio";
import { captureBlock, insertLinkedBlock, type BlockDef } from "../src/model/blockLibrary";
import { CADDocument, type GroupDef } from "../src/model/document";
import { CircleEntity, LineEntity } from "../src/model/entities";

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
});
