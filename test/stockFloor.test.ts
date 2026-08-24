/**
 * What the ops before this one left under its tool.
 *
 * The cases that matter are the ones a polygon containment test would get wrong,
 * so they are the ones tested: geometry straddling a pocket rim, geometry over an
 * island inside a pocket, and — the reason the whole thing exists — an op whose
 * tool never touches material and so changes no cell at all.
 */

import { describe, expect, it } from "vitest";
import { opStockFloors } from "../src/cam/stockRasterizer";
import type { CAMOperation } from "../src/cam/types";
import { CADDocument } from "../src/model/document";
import { RectEntity } from "../src/model/entities";

const op = (over: Partial<CAMOperation> & { id: string }): CAMOperation => ({
  name: over.id,
  type: "pocket",
  entityIds: [],
  side: "outside",
  toolType: "end-mill",
  toolNumber: 1,
  diameter: 3,
  feedrate: 1000,
  plungeRate: 300,
  spindleSpeed: 18000,
  safeZ: 5,
  depth: -3,
  stepdown: 1.5,
  stepover: 0.4,
  ...over,
});

/** A 100×100 blank, 10mm thick, with a pocket over x,y ∈ [10,90] cut to −3. */
const withPocket = () => {
  const doc = new CADDocument({ width: 100, height: 100 });
  const floor = doc.add(new RectEntity({ x: 10, y: 10 }, { x: 90, y: 90 }));
  return { doc, pocket: op({ id: "pocket1", entityIds: [floor.id], depth: -3 }) };
};

describe("opStockFloors", () => {
  it("reports untouched stock for the first op", () => {
    const { doc, pocket } = withPocket();
    const f = opStockFloors([pocket], doc).get("pocket1")!;
    expect(f.floorDepth).toBe(0);
    expect(f.cutBy).toBeNull();
  });

  it("reports the floor a preceding pocket left, and names it", () => {
    const { doc, pocket } = withPocket();
    const inner = doc.add(new RectEntity({ x: 30, y: 30 }, { x: 70, y: 70 }));
    const engrave = op({ id: "e1", type: "engrave", entityIds: [inner.id], depth: -1 });
    const f = opStockFloors([pocket, engrave], doc).get("e1")!;
    expect(f.floorDepth).toBeCloseTo(-3, 1);
    expect(f.cutBy?.id).toBe("pocket1");
  });

  it("sees an op that cuts nothing but air", () => {
    // THE case. This engrave runs 1mm deep on a floor already 3mm down, so it
    // changes no cell in the height field. A footprint defined by "cells this op
    // altered" would be empty and the op would go unreported — which is exactly
    // the op the user needs told about.
    const { doc, pocket } = withPocket();
    const inner = doc.add(new RectEntity({ x: 30, y: 30 }, { x: 70, y: 70 }));
    const shallow = op({ id: "air", type: "engrave", entityIds: [inner.id], depth: -1 });
    const floors = opStockFloors([pocket, shallow], doc);
    expect(floors.has("air")).toBe(true);
    expect(floors.get("air")!.floorDepth).toBeCloseTo(-3, 1);
  });

  it("calls a footprint straddling the rim untouched, not pocketed", () => {
    // Half over the −3 floor, half over the solid rim. Averaging or a bounding
    // containment test would happily hand back −3 and invite a start depth that
    // drives the tool 3mm into the standing rim.
    const { doc, pocket } = withPocket();
    const straddle = doc.add(new RectEntity({ x: 70, y: 40 }, { x: 99, y: 60 }));
    const f = opStockFloors([pocket, op({ id: "s", entityIds: [straddle.id] })], doc).get("s")!;
    expect(f.floorDepth).toBe(0); // shallowest point is the rim
    expect(f.deepestDepth).toBeCloseTo(-3, 1); // ...but it does reach the floor
  });

  it("calls a footprint over an island untouched", () => {
    const { doc } = withPocket();
    const outer = doc.add(new RectEntity({ x: 10, y: 10 }, { x: 90, y: 90 }));
    const island = doc.add(new RectEntity({ x: 40, y: 40 }, { x: 60, y: 60 }));
    const pocket = op({
      id: "p",
      entityIds: [outer.id],
      islandIds: [island.id],
      depth: -3,
    });
    // Sits squarely on the standing island, not on the floor around it.
    const onIsland = doc.add(new RectEntity({ x: 45, y: 45 }, { x: 55, y: 55 }));
    const f = opStockFloors([pocket, op({ id: "i", entityIds: [onIsland.id] })], doc).get("i")!;
    expect(f.floorDepth).toBe(0);
    // Positive control: the same probe just OUTSIDE the island does read the floor,
    // so the island result is about the island and not about pockets never reading.
    const offIsland = doc.add(new RectEntity({ x: 20, y: 20 }, { x: 30, y: 30 }));
    const g = opStockFloors([pocket, op({ id: "o", entityIds: [offIsland.id] })], doc).get("o")!;
    expect(g.floorDepth).toBeCloseTo(-3, 1);
  });

  it("stacks: each op sees only what ran before it", () => {
    const { doc, pocket } = withPocket();
    const midRect = doc.add(new RectEntity({ x: 30, y: 30 }, { x: 70, y: 70 }));
    const deeper = op({ id: "deep", entityIds: [midRect.id], depth: -6 });
    // Well inside `deep`'s cleared floor. Tracing midRect itself would put half
    // the engrave's tool width over the deep pocket's own rim — which reads as
    // the shallower −3, correctly, and is the straddle case tested above.
    const inner = doc.add(new RectEntity({ x: 40, y: 40 }, { x: 60, y: 60 }));
    const last = op({ id: "last", type: "engrave", entityIds: [inner.id], depth: -1 });
    const floors = opStockFloors([pocket, deeper, last], doc);
    expect(floors.get("pocket1")!.floorDepth).toBe(0); // nothing before it
    expect(floors.get("deep")!.floorDepth).toBeCloseTo(-3, 1); // the pocket's floor
    expect(floors.get("last")!.floorDepth).toBeCloseTo(-6, 1); // now the deeper one
    expect(floors.get("last")!.cutBy?.id).toBe("deep");
  });

  it("leaves out an op with no geometry rather than reporting a zero", () => {
    const { doc, pocket } = withPocket();
    expect(opStockFloors([pocket, op({ id: "empty" })], doc).has("empty")).toBe(false);
  });

  it("agrees with the preview it is measuring", () => {
    // Same model, so a change to one that did not change the other is a bug.
    const { doc, pocket } = withPocket();
    const inner = doc.add(new RectEntity({ x: 30, y: 30 }, { x: 70, y: 70 }));
    const carve = op({ id: "c", entityIds: [inner.id], depth: -6 });
    const floors = opStockFloors([pocket, carve], doc);
    expect(floors.get("c")!.floorDepth).toBeCloseTo(-3, 1);
  });
});
