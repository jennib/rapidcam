// @vitest-environment happy-dom
import { describe, expect, test } from "vitest";
import { applyFile, serializeDoc } from "../src/io/fileio";
import { checkRcamText } from "../src/io/aiCheck";
import { dimensionMeasure, makeDimension } from "../src/model/dimensions";
import { blockSnapPoints, CADDocument, docGeo, ORIGIN_ENTITY_ID, refsAnchorBlockBbox } from "../src/model/document";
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

  test("blockSnapPoints offers origin, corners, edge midpoints and centre", () => {
    const { doc, blockId } = blockDoc();
    const points = blockSnapPoints(doc).filter((p) => p.entityId === blockId);
    expect(points.map((p) => p.key).sort()).toEqual(
      ["bl", "br", "center", "mid_b", "mid_l", "mid_r", "mid_t", "origin", "tl", "tr"].sort(),
    );
    expect(points.find((p) => p.key === "origin")?.pos).toEqual({ x: 5, y: 5 });
    expect(points.find((p) => p.key === "center")?.pos).toEqual({ x: 5, y: 5 });
    expect(points.find((p) => p.key === "mid_b")?.pos).toEqual({ x: 5, y: 0 });
    expect(points.find((p) => p.key === "mid_r")?.pos).toEqual({ x: 10, y: 5 });
    expect(points.find((p) => p.key === "mid_t")?.pos).toEqual({ x: 5, y: 10 });
    expect(points.find((p) => p.key === "mid_l")?.pos).toEqual({ x: 0, y: 5 });
  });

  test("blockSnapPoints omits a block whose members are all hidden", () => {
    const { doc, blockId } = blockDoc();
    expect(blockSnapPoints(doc).some((p) => p.entityId === blockId)).toBe(true);
    for (const id of doc.groups.find((g) => g.id === blockId)!.entityIds) {
      doc.entities.find((e) => e.id === id)!.visible = false;
    }
    expect(blockSnapPoints(doc).some((p) => p.entityId === blockId)).toBe(false);
  });

  test("pickPoint prefers a block's bbox corner over its coincident member endpoint", () => {
    const { doc, blockId } = blockDoc();
    // (0,0) is both the block's `bl` bbox corner and the first line's `a` endpoint.
    const pick = doc.pickPoint({ x: 0, y: 0 }, 0.5);
    expect(pick?.ref).toEqual({ entityId: blockId, key: "bl" });
  });

  test("pickPoint prefers the block's origin over its coincident centre", () => {
    const { doc, blockId } = blockDoc();
    // origin == centre == (5,5) at creation; origin is the drivable anchor.
    const pick = doc.pickPoint({ x: 5, y: 5 }, 0.5);
    expect(pick?.ref).toEqual({ entityId: blockId, key: "origin" });
  });

  test("snapPoints exposes a block's points for drawing-tool snapping", () => {
    const { doc, blockId } = blockDoc();
    expect(doc.snapPoints().some((p) => p.entityId === blockId && p.key === "center")).toBe(
      true,
    );
  });

  test("refsAnchorBlockBbox flags bbox points but not origin or plain entities", () => {
    const { doc, blockId } = blockDoc();
    const c = doc.add(new CircleEntity({ x: 50, y: 5 }, 2));
    expect(refsAnchorBlockBbox(doc, [{ entityId: blockId, key: "bl" }])).toBe(true);
    expect(refsAnchorBlockBbox(doc, [{ entityId: blockId, key: "center" }])).toBe(true);
    expect(refsAnchorBlockBbox(doc, [{ entityId: blockId, key: "origin" }])).toBe(false);
    expect(refsAnchorBlockBbox(doc, [{ entityId: c.id, key: "c" }])).toBe(false);
    expect(refsAnchorBlockBbox(doc, [])).toBe(false);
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
