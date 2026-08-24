import { describe, expect, it } from "vitest";
import { importDxf } from "../src/io/dxfImport";
import { applyFile, serializeDoc } from "../src/io/fileio";
import { CADDocument, ORIGIN_ENTITY_ID } from "../src/model/document";
import { LineEntity, PointEntity } from "../src/model/entities";

/**
 * Points must survive a save and an undo.
 *
 * `CADDocument.snapshot()` matched entities with an `if (e instanceof …)` chain
 * covering seven types and then **fell through to `e as PolylineEntity`** for
 * anything else. `PointEntity` had no branch, so serializing one threw
 * `Cannot read properties of undefined (reading 'points')` — and since
 * `serializeDoc` and `pushHistory` both go through `snapshot()`, that meant a
 * document containing a point could neither be saved nor edited.
 *
 * It stayed invisible because the WCS origin is the only PointEntity most
 * documents ever hold, and `snapshot()` filters it out by id before the chain
 * ever sees it. `dxfImport.ts` creating a `PointEntity` per DXF `POINT` record
 * is what makes the gap reachable: import such a file, then make any edit.
 *
 * A point is a first-class entity everywhere else in this app — it has bounds,
 * a snap point, a DOF point, and can carry constraints — and every CAD package
 * this one follows persists one (AutoCAD's POINT, a Fusion sketch point, the
 * DXF POINT record it was imported from). So it is persisted, not dropped.
 */

function docWithPoint(): { doc: CADDocument; point: PointEntity } {
  const doc = new CADDocument({ width: 200, height: 150 });
  doc.add(new LineEntity({ x: 0, y: 0 }, { x: 10, y: 0 }));
  const point = doc.add(new PointEntity({ x: 42, y: 17 })) as PointEntity;
  return { doc, point };
}

describe("a point can be snapshotted", () => {
  it("snapshot() does not throw on a point entity", () => {
    const { doc } = docWithPoint();
    expect(() => doc.snapshot()).not.toThrow();
  });

  it("the point is serialized as a point, not mangled into a polyline", () => {
    const { doc } = docWithPoint();
    const types = doc.snapshot().entities.map((e) => e.type);
    expect(types).toContain("point");
    // The fall-through used to label it a polyline before it crashed on the
    // missing `points` array; a positive control that it is not doing so now.
    expect(types.filter((t) => t === "polyline")).toHaveLength(0);
  });
});

describe("a point round-trips", () => {
  it("survives snapshot → restore with its position, id and layer", () => {
    const { doc, point } = docWithPoint();
    const id = point.id;
    point.layerId = "0";
    point.name = "datum";

    const snap = doc.snapshot();
    const reopened = new CADDocument({ width: 10, height: 10 });
    reopened.restore(snap);

    const back = reopened.entities.find((e) => e.id === id);
    expect(back).toBeInstanceOf(PointEntity);
    expect((back as PointEntity).pos).toEqual({ x: 42, y: 17 });
    expect(back?.layerId).toBe("0");
    expect(back?.name).toBe("datum");
  });

  it("survives a full .rcam save and open", () => {
    const { doc, point } = docWithPoint();
    const id = point.id;

    const file = serializeDoc(doc, "points");
    const reopened = new CADDocument({ width: 10, height: 10 });
    applyFile(reopened, file);

    const back = reopened.entities.find((e) => e.id === id);
    expect(back).toBeInstanceOf(PointEntity);
    expect((back as PointEntity).pos).toEqual({ x: 42, y: 17 });
  });

  /**
   * The origin is special-cased on BOTH sides — filtered out by `snapshot()` and
   * re-created by `restore()` — so persisting other points must not disturb it.
   * Getting this wrong gives a document two origins, or none.
   */
  it("leaves exactly one origin, and does not serialize it", () => {
    const { doc } = docWithPoint();

    const snap = doc.snapshot();
    expect(snap.entities.filter((e) => e.id === ORIGIN_ENTITY_ID)).toHaveLength(0);

    const reopened = new CADDocument({ width: 10, height: 10 });
    reopened.restore(snap);
    expect(reopened.entities.filter((e) => e.id === ORIGIN_ENTITY_ID)).toHaveLength(1);

    // And the round-tripped point is not mistaken for it.
    const points = reopened.entities.filter((e) => e instanceof PointEntity);
    expect(points).toHaveLength(2); // the origin plus ours
  });
});

describe("history", () => {
  it("a document holding a point can be edited and undone", () => {
    // The reported symptom: import a DXF with a POINT, then do anything.
    const { doc } = docWithPoint();
    const before = doc.snapshot();
    doc.add(new LineEntity({ x: 5, y: 5 }, { x: 20, y: 20 }));
    expect(() => doc.snapshot()).not.toThrow();
    expect(() => doc.restore(before)).not.toThrow();
    expect(doc.entities.filter((e) => e instanceof PointEntity)).toHaveLength(2);
  });
});

describe("the reported route: a DXF POINT", () => {
  /**
   * The end-to-end repro, driven through the real importer rather than by
   * constructing a PointEntity by hand — `dxfImport` building one per DXF POINT
   * record (5c4831f) is what invalidated the "points are origin-only" premise
   * the format had been trimmed to (56255ab, two days earlier).
   */
  const dxfWithPoint = [
    "0",
    "SECTION",
    "2",
    "ENTITIES",
    "0",
    "LINE",
    "8",
    "0",
    "10",
    "0",
    "20",
    "0",
    "11",
    "10",
    "21",
    "5",
    "0",
    "POINT",
    "8",
    "0",
    "10",
    "30",
    "20",
    "40",
    "0",
    "ENDSEC",
    "0",
    "EOF",
  ].join("\n");

  it("imports as a point, and the document then saves", () => {
    const { entities } = importDxf(dxfWithPoint);
    const point = entities.find((e) => e instanceof PointEntity);
    expect(point, "the importer no longer makes a PointEntity — update this test").toBeDefined();

    const doc = new CADDocument({ width: 200, height: 150 });
    for (const e of entities) doc.add(e);

    // Both of these threw before: pushHistory and file save share snapshot().
    expect(() => doc.snapshot()).not.toThrow();
    const file = serializeDoc(doc, "from-dxf");

    const reopened = new CADDocument({ width: 10, height: 10 });
    applyFile(reopened, file);
    const back = reopened.entities.filter((e) => e instanceof PointEntity);
    expect(back).toHaveLength(2); // the origin plus the imported point
    expect(back.map((p) => (p as PointEntity).pos)).toContainEqual({ x: 30, y: 40 });
  });
});
