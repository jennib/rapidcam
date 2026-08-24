import { describe, it, expect } from "vitest";
import { rasterizeStock } from "../src/cam/stockRasterizer";
import { CADDocument } from "../src/model/document";
import { LineEntity, RectEntity } from "../src/model/entities";
import type { CAMOperation } from "../src/cam/types";

const vcarveOp = (entityIds: string[]): CAMOperation => ({
  id: "v1",
  name: "carve",
  type: "vcarve",
  entityIds,
  side: "outside",
  toolType: "v-bit",
  toolNumber: 1,
  diameter: 12,
  vAngle: 90,
  feedrate: 1000,
  plungeRate: 300,
  spindleSpeed: 18000,
  safeZ: 5,
  depth: -5,
  stepdown: 1.5,
  stepover: 0.4,
  vStep: 0.5,
});

describe("v-carve stock preview", () => {
  it("carves a floor that deepens from wall to centre", () => {
    const doc = new CADDocument({ width: 100, height: 100 }); // stockT = 10
    // 40 mm square centred at (30,30).
    const rect = doc.add(new RectEntity({ x: 10, y: 10 }, { x: 50, y: 50 }));
    const hm = rasterizeStock([vcarveOp([rect.id])], doc);

    const RES = hm.gridW / hm.stockW; // cells per mm
    const heightAt = (x: number, y: number): number =>
      hm.data[Math.round(y * RES) * hm.gridW + Math.round(x * RES)];

    const centre = heightAt(30, 30); // near the spine — deepest
    const nearWall = heightAt(12, 30); // 2 mm in from the x=10 wall — shallow
    const uncut = heightAt(80, 80); // outside the shape

    expect(uncut).toBeCloseTo(hm.stockT, 5); // untouched stock
    expect(nearWall).toBeLessThan(hm.stockT); // some material removed
    expect(centre).toBeLessThan(nearWall - 1); // and the centre is clearly deeper
    expect(centre).toBeGreaterThanOrEqual(hm.stockT - 5 - 1e-6); // clamped at |depth|
  });
});

/**
 * Stamp DENSITY along the cut, which is what makes a carved stroke read as a
 * groove rather than a row of craters.
 *
 * The peel's rings are stamped by sweeping the V-cone along each loop. Space
 * those stamps by the DEEPEST pass's footprint and the shallow rings — whose
 * cone barely dips into the material — land as disconnected dots. A start depth
 * made it much worse, because the footprint was sized from |depth| (the full
 * distance below the STOCK TOP) while the bit only enters the material for
 * |depth| − |startDepth| of that.
 *
 * Measured as ripple: depth sampled along a stroke at a fixed offset from its
 * wall is a constant in the ideal carve, so any variation is the scallop
 * between stamps.
 */
describe("v-carve preview density", () => {
  /** Peak-to-peak depth variation along a stroke, 0.6mm in from its wall. */
  const ripple = (startDepth: number | undefined): number => {
    const doc = new CADDocument({ width: 60, height: 40 });
    const floor = doc.add(new RectEntity({ x: 5, y: 5 }, { x: 55, y: 35 }));
    const stroke = doc.add(new RectEntity({ x: 20, y: 18 }, { x: 40, y: 22 }));
    const common = {
      name: "o",
      side: "outside" as const,
      toolNumber: 1,
      feedrate: 1000,
      plungeRate: 300,
      spindleSpeed: 18000,
      safeZ: 5,
      stepdown: 1.5,
      stepover: 0.4,
    };
    const ops: CAMOperation[] = [];
    // The reported case is a carve on a pocket floor, so the pocket has to be
    // there: without it the carve starts below a surface that still exists and
    // the height field never shows the flank at all.
    if (startDepth !== undefined)
      ops.push({
        ...common,
        id: "p",
        type: "pocket",
        entityIds: [floor.id],
        toolType: "end-mill",
        diameter: 6,
        depth: -3,
      });
    ops.push({
      ...common,
      id: "v",
      type: "vcarve",
      entityIds: [stroke.id],
      toolType: "v-bit",
      diameter: 12,
      vAngle: 60,
      vStep: 0.4,
      depth: -5.08,
      startDepth,
    });
    const hm = rasterizeStock(ops, doc);
    const RES = hm.gridW / hm.stockW;
    const ds: number[] = [];
    for (let x = 22; x <= 38; x += 0.25)
      ds.push(hm.data[Math.round(18.6 * RES) * hm.gridW + Math.round(x * RES)]);
    return Math.max(...ds) - Math.min(...ds);
  };

  it("keeps a stroke smooth when the carve starts at the surface", () => {
    // Was 0.107mm before the per-pass step; a cell is 0.25mm, so this is well
    // below anything the preview could render.
    expect(ripple(undefined)).toBeLessThan(0.08);
  });

  it("keeps it smooth when the carve starts on a pocket floor", () => {
    // THE regression: 0.297mm when the footprint was sized from |depth| rather
    // than from the depth below the surface actually being carved.
    expect(ripple(-3)).toBeLessThan(0.12);
  });

  it("does not go coarser just because the cut starts lower", () => {
    // The two cut the same 2.08mm-deep flank shape; a start depth must not
    // change how finely it is sampled. (It was 2.8x coarser.)
    expect(ripple(-3)).toBeLessThan(ripple(undefined) * 2);
  });
});

/**
 * The same too-coarse spacing reaches every OTHER v-bit path, which sweep their
 * geometry through `effectiveToolR` rather than through the peel's per-pass
 * step: a v-bit engrave or score (`rasterizeOp`) and a chamfer (`rasChamfer`).
 * Sizing that radius from |depth| instead of the depth below the surface being
 * cut scatters those sweeps into dots in exactly the same way.
 */
describe("v-bit sweeps other than the peel", () => {
  const engraveRipple = (startDepth: number | undefined): number => {
    const doc = new CADDocument({ width: 60, height: 40 });
    const floor = doc.add(new RectEntity({ x: 5, y: 5 }, { x: 55, y: 35 }));
    const line = doc.add(new LineEntity({ x: 20, y: 20 }, { x: 40, y: 20 }));
    const common = {
      name: "o",
      side: "outside" as const,
      toolNumber: 1,
      feedrate: 1000,
      plungeRate: 300,
      spindleSpeed: 18000,
      safeZ: 5,
      stepover: 0.4,
    };
    const ops: CAMOperation[] = [];
    if (startDepth !== undefined)
      ops.push({
        ...common,
        id: "p",
        type: "pocket",
        entityIds: [floor.id],
        toolType: "end-mill",
        diameter: 6,
        depth: -3,
        stepdown: 1.5,
      });
    ops.push({
      ...common,
      id: "e",
      type: "engrave",
      entityIds: [line.id],
      toolType: "v-bit",
      diameter: 12,
      vAngle: 60,
      depth: -5.08,
      stepdown: 5.08, // one pass, so this measures spacing and not stepdown
      startDepth,
    });
    const hm = rasterizeStock(ops, doc);
    const RES = hm.gridW / hm.stockW;
    const ds: number[] = [];
    // 0.5mm off the centreline: on the cone's flank, where sparse stamps show.
    for (let x = 22; x <= 38; x += 0.25)
      ds.push(hm.data[Math.round(20.5 * RES) * hm.gridW + Math.round(x * RES)]);
    return Math.max(...ds) - Math.min(...ds);
  };

  it("does not sample a v-bit engrave more coarsely just because it starts lower", () => {
    // An engrave on a -3mm floor running to -5.08 only puts 2.08mm of cone into
    // the material. Sizing the sweep from the full 5.08mm below the STOCK TOP
    // stepped ~2.4x too far apart and rippled by 0.644mm; measuring it from the
    // surface actually being cut gives 0.139mm. A grid cell is 0.25mm, which is
    // the width at which the difference stops being visible at all.
    expect(engraveRipple(-3)).toBeLessThan(0.25);
  });

  it("has a known, pre-existing baseline at the surface", () => {
    // NOT a fix, a pin. A v-bit engrave has always been swept at the deepest
    // pass's footprint, so its shallow passes ripple ~0.64mm on a 5mm-deep
    // groove. That is untouched by the start-depth work and is the same
    // per-pass argument the peel above now applies -- worth doing, in its own
    // change, to the shared sweep helpers rather than here.
    expect(engraveRipple(undefined)).toBeGreaterThan(0.25);
  });
});
