/**
 * Deleting a layer, and the three things the button used to get wrong.
 *
 * `layersBar` filtered `doc.entities` and `doc.layers` directly instead of
 * going through the document. Found by driving the app: delete a layer holding
 * two lines that a dimension, a constraint and a toolpath all referred to, and
 * watch what is left behind.
 *
 *   BEFORE  entities [__origin__, b1, b2, a1]  parallel(b1,b2)  dim->b1,b2  Cut B[b1,b2]
 *   AFTER   entities [b1, b2]                  parallel(b1,b2)  dim->b1,b2  Cut B[b1,b2]
 *
 * — the origin gone, and every reference still pointing at deleted geometry.
 */
import { describe, expect, it } from "vitest";
import { CADDocument, DEFAULT_LAYER_ID, ORIGIN_ENTITY_ID } from "../src/model/document";
import { makeConstraint } from "../src/model/constraints";
import { LineEntity } from "../src/model/entities";

function twoLayerDoc() {
  const doc = new CADDocument({ width: 200, height: 160 });
  doc.layers.push({ id: "layer-b", name: "B", color: "#f88", visible: true, locked: false });
  const a = doc.add(new LineEntity({ x: 20, y: 20 }, { x: 80, y: 20 }));
  const b = doc.add(new LineEntity({ x: 20, y: 60 }, { x: 80, y: 60 }));
  a.layerId = "layer-b";
  b.layerId = "layer-b";
  const keep = doc.add(new LineEntity({ x: 120, y: 20 }, { x: 180, y: 20 }));
  doc.constraints.push(makeConstraint("parallel", { entities: [a.id, b.id] }));
  doc.dimensions.push({
    id: "d1",
    type: "distance",
    entities: [],
    value: 40,
    offset: 10,
    points: [
      { entityId: a.id, key: "a" },
      { entityId: b.id, key: "a" },
    ],
  } as never);
  doc.operations.push({ id: "op1", name: "Cut B", entityIds: [a.id, b.id] } as never);
  return { doc, a, b, keep };
}

describe("deleting a layer", () => {
  it("takes the geometry on it and leaves the rest", () => {
    const { doc, keep } = twoLayerDoc();
    expect(doc.removeLayer("layer-b").removed).toBe(2);
    expect(doc.layers.map((l) => l.id)).toEqual([DEFAULT_LAYER_ID]);
    expect(doc.entities.some((e) => e.id === keep.id)).toBe(true);
  });

  it("prunes the constraint, the dimension and the toolpath that referred to it", () => {
    const { doc } = twoLayerDoc();
    doc.removeLayer("layer-b");
    expect(doc.constraints).toEqual([]);
    expect(doc.dimensions).toEqual([]);
    // The op survives with nothing in it — same as any other delete — rather
    // than silently keeping ids that name nothing.
    expect(doc.operations[0].entityIds).toEqual([]);
  });

  it("NEVER deletes the origin, even when deleting the layer it sits on", () => {
    // Every document carries a hidden PointEntity on layer-0. Deleting the
    // default layer used to take the datum with it: the solver stopped
    // anchoring the sketch and the origin marker disappeared.
    const doc = new CADDocument({ width: 200, height: 160 });
    doc.layers.push({ id: "layer-b", name: "B", color: "#f88", visible: true, locked: false });
    const origin = doc.entities.find((e) => e.id === ORIGIN_ENTITY_ID);
    expect(origin?.layerId).toBe(DEFAULT_LAYER_ID); // the trap: it lives there

    doc.removeLayer(DEFAULT_LAYER_ID);
    expect(doc.entities.some((e) => e.id === ORIGIN_ENTITY_ID)).toBe(true);
  });

  it("moves the origin onto a layer that still exists", () => {
    // Left on a deleted layer it would resolve only through layerFor's
    // fallback, which is a safety net and not a place to live.
    const doc = new CADDocument({ width: 200, height: 160 });
    doc.layers.push({ id: "layer-b", name: "B", color: "#f88", visible: true, locked: false });
    doc.removeLayer(DEFAULT_LAYER_ID);
    const origin = doc.entities.find((e) => e.id === ORIGIN_ENTITY_ID);
    expect(doc.layers.some((l) => l.id === origin?.layerId)).toBe(true);
  });

  it("moves the active layer when it was the one deleted", () => {
    const { doc } = twoLayerDoc();
    doc.activeLayerId = "layer-b";
    doc.removeLayer("layer-b");
    expect(doc.layers.some((l) => l.id === doc.activeLayerId)).toBe(true);
  });

  it("refuses to delete the only layer, and says why", () => {
    const doc = new CADDocument({ width: 200, height: 160 });
    const r = doc.removeLayer(DEFAULT_LAYER_ID);
    expect(r.removed).toBe(0);
    expect(r.why).toMatch(/at least one layer/i);
    expect(doc.layers).toHaveLength(1);
  });

  it("refuses a layer that isn't there rather than emptying the document", () => {
    const { doc } = twoLayerDoc();
    const before = doc.entities.length;
    expect(doc.removeLayer("layer-nope").why).toMatch(/no such layer/i);
    expect(doc.entities).toHaveLength(before);
  });
});

describe("counting what is on a layer", () => {
  it("does not count the hidden origin as one of the user's objects", () => {
    // The confirmation said "contains 2 objects" for a layer holding one, and
    // would have claimed one object for an empty layer-0.
    const doc = new CADDocument({ width: 200, height: 160 });
    expect(doc.entitiesOnLayer(DEFAULT_LAYER_ID)).toEqual([]);
    doc.add(new LineEntity({ x: 0, y: 0 }, { x: 10, y: 0 }));
    expect(doc.entitiesOnLayer(DEFAULT_LAYER_ID)).toHaveLength(1);
  });
});
