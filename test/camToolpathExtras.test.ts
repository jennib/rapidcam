import { test, expect } from "vitest";
import { CADDocument } from "../src/model/document";
import { CircleEntity, RectEntity } from "../src/model/entities";
import { generateGCode } from "../src/cam/gcode";
import { rasterizeStock } from "../src/cam/stockRasterizer";
import { selectedOpsInOrder, getAssociatedOperations, type CAMOperation } from "../src/cam/types";

const baseOp = (over: Partial<CAMOperation>): CAMOperation => ({
  id: "x",
  name: "op",
  type: "profile",
  entityIds: [],
  side: "outside",
  toolType: "end-mill",
  toolNumber: 1,
  diameter: 6,
  feedrate: 900,
  plungeRate: 250,
  spindleSpeed: 18000,
  safeZ: 5,
  depth: -3,
  stepdown: 3,
  stepover: 0.4,
  ...over,
});

// --- export-selected: ordering -----------------------------------------------

test("selectedOpsInOrder returns selected ops in document order, not tick order", () => {
  const ops = [
    baseOp({ id: "a", name: "A" }),
    baseOp({ id: "b", name: "B" }),
    baseOp({ id: "c", name: "C" }),
  ];
  // Ticked c then a (out of order); a Set preserves that insertion order.
  const ids = new Set(["c", "a"]);
  const picked = selectedOpsInOrder(ops, ids);
  expect(picked.map((o) => o.id)).toEqual(["a", "c"]); // document order
});

test("selectedOpsInOrder ignores unknown / deleted ids", () => {
  const ops = [baseOp({ id: "a" }), baseOp({ id: "b" })];
  expect(selectedOpsInOrder(ops, new Set(["b", "ghost"])).map((o) => o.id)).toEqual(["b"]);
});

test("a combined export of a subset contains only those toolpaths", () => {
  const doc = new CADDocument({ width: 100, height: 100 });
  const a = doc.add(new CircleEntity({ x: 20, y: 20 }, 3));
  const b = doc.add(new CircleEntity({ x: 50, y: 50 }, 3));
  const drillA = baseOp({
    id: "da",
    name: "Drill A",
    type: "drill",
    toolType: "drill",
    entityIds: [a.id],
  });
  const drillB = baseOp({
    id: "db",
    name: "Drill B",
    type: "drill",
    toolType: "drill",
    entityIds: [b.id],
  });
  doc.operations.push(drillA, drillB);

  const out = generateGCode(selectedOpsInOrder(doc.operations, new Set(["da"])), doc);
  expect(out).toContain('"Drill A"');
  expect(out).not.toContain('"Drill B"');
});

// --- preview mirrors lead-in/out ---------------------------------------------

test("stock preview carves more material when a lead-in is present", () => {
  const doc = new CADDocument({ width: 100, height: 100 });
  const rect = doc.add(new RectEntity({ x: 30, y: 30 }, { x: 70, y: 70 }));
  const profile = baseOp({
    id: "p",
    type: "profile",
    side: "outside",
    entityIds: [rect.id],
    depth: -3,
    stepdown: 3,
  });

  const cutCells = (op: CAMOperation): number => {
    const hm = rasterizeStock([op], doc);
    let cut = 0;
    for (let i = 0; i < hm.data.length; i++) if (hm.data[i] < hm.stockT - 1e-6) cut++;
    return cut;
  };

  const withoutLead = cutCells(profile);
  const linear = cutCells({ ...profile, leadIn: { type: "linear", length: 4 } });
  const arcIn = cutCells({ ...profile, leadIn: { type: "arc", length: 4 } });
  const arcOut = cutCells({ ...profile, leadOut: { type: "arc", length: 4 } });

  // A LINEAR lead is `length` back along the ENTRY TANGENT (see `leadInGeo`),
  // and the path is started at the midpoint of its longest edge, so that lead
  // lies ON the contour and inside the band the contour pass already sweeps. It
  // removes nothing extra, in the program or the preview -- this used to assert
  // that it did, and passed only on the few cells that point-stamping phase
  // noise happened to add at the band edge. Sweeping the segment exactly took
  // that noise away and the claim with it.
  expect(linear).toBe(withoutLead);

  // An ARC lead is the one that cuts: it swings `length` out along the NORMAL,
  // so its groove reaches outside the contour. The preview used to draw every
  // lead as the tangential line above, which is why an arc lead previewed
  // identically to a linear one (both +16 noise cells) while the program cut a
  // real groove. Now both read `leadInGeo`.
  expect(arcIn).toBeGreaterThan(withoutLead);
  expect(arcOut).toBeGreaterThan(withoutLead);
});

// --- too-small pocket: no finishing wall lap ---------------------------------

test("a pocket too small for the tool emits a NOTE and no finishing lap", () => {
  const doc = new CADDocument({ width: 100, height: 100 });
  // 4x4 rect, ⌀6 tool (toolR 3) → cannot be cleared.
  const rect = doc.add(new RectEntity({ x: 48, y: 48 }, { x: 52, y: 52 }));
  const op = baseOp({
    id: "tiny",
    type: "pocket",
    entityIds: [rect.id],
    diameter: 6,
    depth: -3,
    stepdown: 3,
    finishPass: true,
  });
  const out = generateGCode([op], doc);
  expect(out).toMatch(/NOTE:.*too small/);
  expect(out).not.toMatch(/finishing pass \(full-depth wall\)/);
});

// --- chamfer preview ---------------------------------------------------------

test("chamfer preview carves the edge with a V-bit (and nothing without one)", () => {
  const doc = new CADDocument({ width: 120, height: 120 });
  const rect = doc.add(new RectEntity({ x: 30, y: 30 }, { x: 90, y: 90 }));
  const cham = baseOp({
    id: "c",
    type: "chamfer",
    toolType: "v-bit",
    vAngle: 60,
    entityIds: [rect.id],
    depth: -3,
    stepdown: 10,
    chamferWidth: 3,
    chamferSide: "on",
  });
  const cutCells = (op: CAMOperation): number => {
    const hm = rasterizeStock([op], doc);
    let cut = 0;
    for (let i = 0; i < hm.data.length; i++) if (hm.data[i] < hm.stockT - 1e-6) cut++;
    return cut;
  };
  expect(cutCells(cham)).toBeGreaterThan(0);
  // The rasterizer mirrors the g-code guard: a chamfer needs a V-bit.
  expect(cutCells({ ...cham, toolType: "end-mill" })).toBe(0);

  // Sharpening tapers the bevel to the surface at the corners, so the preview
  // heightmap differs from the plain chamfer (the corners change).
  const plain = rasterizeStock([cham], doc).data;
  const sharp = rasterizeStock([{ ...cham, sharpenCorners: true }], doc).data;
  let differs = false;
  for (let i = 0; i < plain.length; i++)
    if (Math.abs(plain[i] - sharp[i]) > 1e-3) {
      differs = true;
      break;
    }
  expect(differs).toBe(true);
});

// --- getAssociatedOperations --------------------------------------------------

test("getAssociatedOperations matches operations by entityIds, islandIds, and region containment", () => {
  const op1 = baseOp({ id: "op1", name: "Op 1", entityIds: ["e1", "e2"] });
  const op2 = baseOp({ id: "op2", name: "Op 2", entityIds: ["e3"], islandIds: ["e4"] });
  const op3 = baseOp({
    id: "op3",
    name: "Op 3",
    entityIds: [],
    regions: [{ containingLoops: [["e5", "e6"]] }],
  });

  const ops = [op1, op2, op3];

  expect(getAssociatedOperations(ops, ["e1"]).map((o) => o.id)).toEqual(["op1"]);
  expect(getAssociatedOperations(ops, ["e4"]).map((o) => o.id)).toEqual(["op2"]);
  expect(getAssociatedOperations(ops, ["e6"]).map((o) => o.id)).toEqual(["op3"]);
  expect(getAssociatedOperations(ops, ["e2", "e3"]).map((o) => o.id)).toEqual(["op1", "op2"]);
  expect(getAssociatedOperations(ops, ["e99"])).toEqual([]);
});

test("getAssociatedOperations sees through a region ref's glyph-contour suffix", () => {
  // A pocket picked inside a letter names ONE contour of the text ("t7#3"), not
  // the whole entity. Deleting or editing the text must still cascade to it —
  // otherwise the op silently outlives the geometry it was cut from.
  const op = baseOp({
    id: "op1",
    name: "Counter",
    entityIds: [],
    regions: [{ containingLoops: [["t7#0"], ["t7#3"]] }],
  });

  expect(getAssociatedOperations([op], ["t7"]).map((o) => o.id)).toEqual(["op1"]);
  expect(getAssociatedOperations([op], ["t70"])).toEqual([]); // not a prefix match
});

test("an entity whose own id ends in a #N suffix still cascades", () => {
  // Ids from an imported file are arbitrary strings, so one can collide with the
  // glyph-contour encoding. Matching the id exactly before decoding means the
  // collision can only ever miss, never mis-target.
  const op = baseOp({
    id: "op1",
    name: "Odd",
    entityIds: [],
    regions: [{ containingLoops: [["weird#3"]] }],
  });

  expect(getAssociatedOperations([op], ["weird#3"]).map((o) => o.id)).toEqual(["op1"]);
  expect(getAssociatedOperations([op], ["weird"]).map((o) => o.id)).toEqual(["op1"]);
});

test("a real glyph-contour ref still cascades to its text entity", () => {
  // The suffix a TextEntity contour actually carries: centroid and area in em
  // units, not an ordinal. Deleting the text must still take the pocket with it.
  const op = baseOp({
    id: "op1",
    name: "Counter",
    entityIds: [],
    regions: [{ containingLoops: [["ent1#0.932:0.264:0.212"], ["ent1#0.932:0.264:0.097"]] }],
  });

  expect(getAssociatedOperations([op], ["ent1"]).map((o) => o.id)).toEqual(["op1"]);
  expect(getAssociatedOperations([op], ["ent2"])).toEqual([]);
  // A negative centroid (text placed left of its own origin) parses the same.
  const neg = baseOp({
    id: "op2",
    name: "N",
    entityIds: [],
    regions: [{ containingLoops: [["ent9#-0.412:-0.088:0.150"]] }],
  });
  expect(getAssociatedOperations([neg], ["ent9"]).map((o) => o.id)).toEqual(["op2"]);
});
