// @vitest-environment happy-dom
import { describe, expect, test } from "vitest";
import { applyFile, serializeDoc } from "../src/io/fileio";
import { checkRcamText } from "../src/io/aiCheck";
import { dimensionMeasure, makeDimension } from "../src/model/dimensions";
import { CADDocument, docGeo, ORIGIN_ENTITY_ID } from "../src/model/document";
import { CircleEntity, LineEntity } from "../src/model/entities";
import { solve } from "../src/solver/solver";

/** A rigid block: two lines forming an L over (0,0)-(10,0)-(10,10), origin (5,5). */
function blockDoc(): { doc: CADDocument; blockId: string } {
  const doc = new CADDocument({ width: 300, height: 200 }, "mm");
  const a = doc.add(new LineEntity({ x: 0, y: 0 }, { x: 10, y: 0 }));
  const b = doc.add(new LineEntity({ x: 10, y: 0 }, { x: 10, y: 10 }));
  doc.groups.push({
    id: "blk-1",
    name: "",
    entityIds: [a.id, b.id],
    rigid: true,
    origin: { x: 5, y: 5 },
    angle: 0,
  });
  return { doc, blockId: "blk-1" };
}

describe("block-level dimensioning", () => {
  test("docGeo resolves a rigid block's origin and bbox points", () => {
    const { doc, blockId } = blockDoc();
    const geo = docGeo(doc);
    expect(geo(blockId)?.getPoint("origin")).toEqual({ x: 5, y: 5 });
    expect(geo(blockId)?.getPoint("bl")).toEqual({ x: 0, y: 0 });
    expect(geo(blockId)?.getPoint("tr")).toEqual({ x: 10, y: 10 });
    expect(geo(blockId)?.getPoint("center")).toEqual({ x: 5, y: 5 });
    expect(geo(blockId)?.getPoint("mid_b")).toEqual({ x: 5, y: 0 });
  });

  test("a dimension measures the block's origin against outside geometry", () => {
    const { doc, blockId } = blockDoc();
    const c = doc.add(new CircleEntity({ x: 50, y: 5 }, 2));
    const dim = makeDimension("horizontal", {
      points: [
        { entityId: blockId, key: "origin" },
        { entityId: c.id, key: "c" },
      ],
      value: 0,
      offset: 0,
    });
    expect(dimensionMeasure(dim, docGeo(doc))).toBeCloseTo(45, 6); // |5 - 50|
  });

  test("a driving dimension places the block's origin", () => {
    const { doc, blockId } = blockDoc();
    doc.addDimension(
      makeDimension("horizontal", {
        points: [
          { entityId: ORIGIN_ENTITY_ID, key: "p" },
          { entityId: blockId, key: "origin" },
        ],
        value: 50,
        offset: 0,
      }),
    );

    const res = solve(doc);
    expect(res.converged).toBe(true);
    expect(doc.groups[0].origin?.x).toBeCloseTo(50, 3);
  });

  test("a dimension across the block's own bbox does not drive it", () => {
    const { doc, blockId } = blockDoc();
    // Both anchors on the same block → internal → reference, whatever the value.
    doc.addDimension(
      makeDimension("horizontal", {
        points: [
          { entityId: blockId, key: "bl" },
          { entityId: blockId, key: "tr" },
        ],
        value: 999,
        offset: 0,
      }),
    );

    const res = solve(doc);
    expect(res.converged).toBe(true);
    // The block was not asked to resize: its bbox width is still 10.
    expect(doc.groups[0].origin).toEqual({ x: 5, y: 5 });
  });

  test("a block-level dimension survives a save/load round-trip", () => {
    const { doc, blockId } = blockDoc();
    const c = doc.add(new CircleEntity({ x: 50, y: 5 }, 2));
    doc.addDimension(
      makeDimension("horizontal", {
        points: [
          { entityId: blockId, key: "origin" },
          { entityId: c.id, key: "c" },
        ],
        value: 45,
        offset: 0,
      }),
    );

    const doc2 = new CADDocument({ width: 1, height: 1 });
    applyFile(doc2, serializeDoc(doc, "BlockDim"));
    const dim = doc2.dimensions[0];
    expect(dim.points[0]).toEqual({ entityId: blockId, key: "origin" });
    expect(dimensionMeasure(dim, docGeo(doc2))).toBeCloseTo(45, 6);
  });

  test("a block-level dimension is not flagged as a dangling reference", () => {
    const { doc, blockId } = blockDoc();
    const c = doc.add(new CircleEntity({ x: 50, y: 5 }, 2));
    doc.addDimension(
      makeDimension("horizontal", {
        points: [
          { entityId: blockId, key: "origin" },
          { entityId: c.id, key: "c" },
        ],
        value: 45,
        offset: 0,
      }),
    );

    const r = checkRcamText(JSON.stringify(serializeDoc(doc, "BlockDim")));
    expect(r.issues.filter((i) => i.check === "refs")).toEqual([]);
  });
});
