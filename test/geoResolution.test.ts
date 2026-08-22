/**
 * One entity lookup, in one place.
 *
 * `(id) => id === STOCK_ENTITY_ID ? stockRefEntity(doc) : byId.get(id)` was
 * hand-written twelve times across seven files, and the copies had already
 * drifted: three of them also resolved `__stock__#mid_l` — a segment ref naming
 * one edge of the stock rect — and nine did not. Nothing made them agree, and
 * nothing would have failed if a thirteenth copy got it wrong again. The same
 * was true of the badge-visibility test, written identically twice in the
 * renderer.
 *
 * These tests are about the RESOLUTION RULES rather than any one caller, since
 * the rules are now the shared thing that a caller can be wrong about.
 */
import { describe, expect, it } from "vitest";
import {
  CADDocument,
  docGeo,
  isStockRef,
  ORIGIN_ENTITY_ID,
  refVisible,
  STOCK_ENTITY_ID,
} from "../src/model/document";
import { LineEntity } from "../src/model/entities";

function doc(): CADDocument {
  return new CADDocument({ width: 200, height: 160 });
}

describe("what counts as a reference to the stock rect", () => {
  it("resolves the bare id", () => {
    expect(isStockRef(STOCK_ENTITY_ID)).toBe(true);
  });

  it("resolves one named EDGE of it — the form nine of the twelve copies missed", () => {
    expect(isStockRef(`${STOCK_ENTITY_ID}#mid_l`)).toBe(true);
  });

  it("does not claim an ordinary entity that merely starts with the same text", () => {
    // The copies tested `startsWith(STOCK_ENTITY_ID)`, which swallows any id
    // beginning `__stock__`. Ids in a `.rcam` are whatever the file says, so
    // this now matches on the separator: `__stock__2` is a real entity and has
    // to resolve to itself.
    expect(isStockRef(`${STOCK_ENTITY_ID}2`)).toBe(false);
    const d = doc();
    const id = d.add(new LineEntity({ x: 0, y: 0 }, { x: 40, y: 0 })).id;
    expect(docGeo(d)(id)).toBeDefined();
  });

  it("says nothing about the origin, which is a real entity in the document", () => {
    expect(isStockRef(ORIGIN_ENTITY_ID)).toBe(false);
  });
});

describe("the shared lookup", () => {
  it("finds entities, and the stock rect that is not one", () => {
    const d = doc();
    const id = d.add(new LineEntity({ x: 10, y: 10 }, { x: 60, y: 10 })).id;
    const geo = docGeo(d);
    expect(geo(id)?.id).toBe(id);
    expect(geo(STOCK_ENTITY_ID)?.id).toBe(STOCK_ENTITY_ID);
    expect(geo("no-such-entity")).toBeUndefined();
  });
});

describe("whether a reference's geometry is on screen", () => {
  it("shows a badge on visible geometry and hides one on a hidden layer", () => {
    const d = doc();
    const line = d.add(new LineEntity({ x: 10, y: 10 }, { x: 60, y: 10 }));
    const geo = docGeo(d);
    expect(refVisible(d, geo, line.id)).toBe(true);

    d.layerFor(line).visible = false;
    expect(refVisible(d, geo, line.id)).toBe(false);
  });

  it("follows a SEGMENT ref back to the entity that owns it", () => {
    // `<id>#<vertexId>` names one edge; hiding the polyline has to hide the
    // dimension attached to its edge too, or the badge floats beside nothing.
    const d = doc();
    const line = d.add(new LineEntity({ x: 10, y: 10 }, { x: 60, y: 10 }));
    const geo = docGeo(d);
    d.layerFor(line).visible = false;
    expect(refVisible(d, geo, `${line.id}#mid_l`)).toBe(false);
  });

  it("always shows the stock rect and the origin — neither can be hidden", () => {
    const d = doc();
    const geo = docGeo(d);
    expect(refVisible(d, geo, STOCK_ENTITY_ID)).toBe(true);
    expect(refVisible(d, geo, `${STOCK_ENTITY_ID}#mid_l`)).toBe(true);
    expect(refVisible(d, geo, ORIGIN_ENTITY_ID)).toBe(true);
  });

  it("hides a reference to an entity that is not there at all", () => {
    expect(refVisible(doc(), docGeo(doc()), "deleted-long-ago")).toBe(false);
  });
});
