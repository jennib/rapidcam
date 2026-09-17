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
 * SWEEP EXACTNESS.
 *
 * A toolpath is drawn by rasterising the volume the tool sweeps along each
 * segment: every cell within reach takes `depth + height(distance to the
 * SEGMENT)`. Because a tool's height law is monotonic in lateral distance, the
 * lowest point a moving tool reaches over a cell IS the law applied to the
 * nearest distance — so there is nothing to sample and no scallop at all.
 *
 * It was not always so, and the history is why these tests measure what they do.
 * The sweep used to be approximated by STAMPS along the path, which leaves a
 * scallop `(spacing/2 - tipR)/tanHalf` deep between neighbours. For a V-cone the
 * spacing came from the tool's footprint, which is itself proportional to depth,
 * so the ripple grew LINEARLY with the cut: measured 0.035/0.131/0.261/0.644/
 * 1.243mm at depths 1/2/3/5.08/8mm. Sizing the spacing to hide that cost ~5x the
 * stamps and still only BOUNDED the error at one cell (0.25mm); sweeping the
 * segment removes it instead, and is faster than either.
 *
 * Ripple is depth sampled along a stroke at a fixed offset from its wall — a
 * constant in an ideal cut, so any variation IS the scallop. It is now zero, and
 * these assert that rather than a tolerance, because an exact algorithm that
 * quietly goes back to sampling should redden immediately.
 */
describe("swept paths leave no scallop", () => {
  const engraveRipple = (
    startDepth: number | undefined,
    depth = -5.08,
    tipDiameter = 0,
  ): { ripple: number; cut: number } => {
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
    // A carve on a pocket floor has to have the pocket, or the cut starts below
    // a surface that still exists and the flank never shows.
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
      tipDiameter,
      depth,
      stepdown: Math.abs(depth),
      startDepth,
    });
    const hm = rasterizeStock(ops, doc);
    const RES = hm.gridW / hm.stockW;
    const ds: number[] = [];
    // 0.5mm off the centreline: on the cone's flank, where sparse stamps showed.
    for (let x = 22; x <= 38; x += 0.25)
      ds.push(hm.data[Math.round(20.5 * RES) * hm.gridW + Math.round(x * RES)]);
    // The POSITIVE CONTROL travels with the measurement: an uncut stroke is
    // also perfectly flat, so "ripple 0" means nothing without "and it cut".
    return { ripple: Math.max(...ds) - Math.min(...ds), cut: hm.stockT - Math.min(...ds) };
  };

  it("a v-bit engrave at the surface is flat along its length", () => {
    // Was 0.6441mm when stamped at the deepest pass's footprint, then 0.0347mm
    // with the spacing capped at one cell. Sweeping the segment: 0.
    const surf = engraveRipple(undefined);
    expect(surf.cut).toBeGreaterThan(1); // it really cut the flank
    expect(surf.ripple).toBe(0);
  });

  it("and so is one that starts on a pocket floor", () => {
    // Was 0.297mm, then 0.1387, then 0.0347.
    const onFloor = engraveRipple(-3);
    expect(onFloor.cut).toBeGreaterThan(1);
    expect(onFloor.ripple).toBe(0);
  });

  it.each([-2, -5.08, -8])("does not ripple at any depth (%pmm)", (depth) => {
    // THE property a footprint-derived spacing could never have: the old rule
    // rippled 0.131 / 0.644 / 1.243mm at these three depths.
    const r = engraveRipple(undefined, depth);
    expect(r.cut).toBeGreaterThan(1);
    expect(r.ripple).toBe(0);
  });

  it.each([0, 0.5, 1.5])("is exact for a %pmm flat tip too", (tipDiameter) => {
    // A flat tip moved where the worst scallop sat -- to `y = tipR`, not the
    // centreline -- and sizing a cap from the centreline was wrong by 1.5x
    // (0.376mm against a 0.25mm cell). A swept segment has no such trap: there
    // is no spacing to size.
    const r = engraveRipple(undefined, -2, tipDiameter);
    expect(r.cut).toBeGreaterThan(0.5);
    expect(r.ripple).toBe(0);
  });

  const peelRipple = (startDepth: number | undefined): { ripple: number; cut: number } => {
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
    return { ripple: Math.max(...ds) - Math.min(...ds), cut: hm.stockT - Math.min(...ds) };
  };

  it("the v-carve peel is flat along a stroke as well", () => {
    // The peel kept its own per-pass footprint step and rippled 0.107mm, which
    // was accepted because its rings overlap. It no longer has a step at all.
    // 0.6mm in from the stroke wall the peel is only ~0.875mm deep -- shallow,
    // but unambiguously cut, which is all the control has to establish.
    expect(peelRipple(undefined).cut).toBeGreaterThan(0.5);
    expect(peelRipple(undefined).ripple).toBe(0);
    expect(peelRipple(-3).cut).toBeGreaterThan(0.5);
    expect(peelRipple(-3).ripple).toBe(0);
  });
});

/**
 * The same exactness for the tools that are NOT cones, which is the control that
 * matters: a V-bit's footprint changes with depth and a flat end mill's does
 * not, and a sweep must serve both without special-casing either.
 *
 * A flat tool's spacing never showed in the FLOOR it cut -- overlapping discs at
 * one depth leave the same floor however densely you stamp them -- so this
 * measures the one place it did show: the EDGE of the swept band. Stamped at
 * `R/2` that edge scalloped between `sqrt(R^2 - (R/4)^2)` and `R`; swept, it is
 * a stadium and the half-width is exactly R everywhere.
 */
describe("the sweep is exact for flat-footprint tools too", () => {
  const bandHalfWidth = (
    toolType: "end-mill" | "ball-nose",
    diameter: number,
  ): { min: number; max: number } => {
    const doc = new CADDocument({ width: 80, height: 40 });
    const line = doc.add(new LineEntity({ x: 20, y: 20 }, { x: 60, y: 20 }));
    const hm = rasterizeStock(
      [
        {
          id: "e",
          name: "o",
          type: "engrave",
          entityIds: [line.id],
          side: "outside",
          toolType,
          toolNumber: 1,
          diameter,
          feedrate: 1000,
          plungeRate: 300,
          spindleSpeed: 18000,
          safeZ: 5,
          stepover: 0.4,
          depth: -2,
          stepdown: 2,
        },
      ],
      doc,
    );
    const RES = hm.gridW / hm.stockW;
    const widths: number[] = [];
    for (let x = 30; x <= 50; x += 1 / RES) {
      let half = 0;
      for (let dy = 0; dy <= diameter; dy += 1 / RES)
        if (
          hm.data[Math.round((20 + dy) * RES) * hm.gridW + Math.round(x * RES)] <
          hm.stockT - 1e-9
        )
          half = dy;
      widths.push(half);
    }
    return { min: Math.min(...widths), max: Math.max(...widths) };
  };

  it("a flat end mill sweeps a stadium exactly one radius wide", () => {
    // Was 5.81..6.00 (a 0.25mm scallop once quantised) when stamped at R/2.
    const { min, max } = bandHalfWidth("end-mill", 12);
    expect(min).toBe(max);
    expect(max).toBeCloseTo(6, 5); // the tool radius, not a sampled approximation
  });

  it("a ball nose sweeps a constant-width trough", () => {
    // 4.25mm, not the full 6mm radius: a ball 2mm deep only reaches
    // sqrt(R^2 - (R-2)^2) = 4.47mm laterally, quantised onto the grid.
    const { min, max } = bandHalfWidth("ball-nose", 12);
    expect(max).toBeGreaterThan(4); // it really swept a trough
    expect(min).toBe(max);
  });
});

/**
 * A pocket floor, which is where the sweep had to earn its keep on cost rather
 * than looks: a v-bit pocket rows the whole area, so it is the op that sweeps
 * the most path. Capping the stamp spacing there took a 160mm pocket from 68ms
 * to 764ms to remove a scallop its own 4.157mm of between-row corduroy already
 * dwarfed. The sweep removes the scallop AND is faster than the original (41ms),
 * so the special case that exempted area clearing is gone.
 */
describe("a v-bit pocket floor", () => {
  const floor = (): { corduroy: number; alongRow: number; rowDepth: number } => {
    const doc = new CADDocument({ width: 120, height: 120 });
    const rect = doc.add(new RectEntity({ x: 20, y: 20 }, { x: 100, y: 100 }));
    const hm = rasterizeStock(
      [
        {
          id: "k",
          name: "o",
          type: "pocket",
          entityIds: [rect.id],
          side: "outside",
          toolType: "v-bit",
          toolNumber: 1,
          diameter: 12,
          vAngle: 60,
          feedrate: 1000,
          plungeRate: 300,
          spindleSpeed: 18000,
          safeZ: 5,
          stepover: 0.4,
          depth: -6,
          stepdown: 6,
        },
      ],
      doc,
    );
    const RES = hm.gridW / hm.stockW;
    const at = (x: number, y: number): number =>
      hm.data[Math.round(y * RES) * hm.gridW + Math.round(x * RES)];

    const across: number[] = [];
    for (let y = 40; y <= 80; y += 1 / RES) across.push(at(60, y));

    let bestY = 40;
    let deepest = Number.POSITIVE_INFINITY;
    for (let y = 40; y <= 80; y += 1 / RES) {
      const v = at(60, y);
      if (v < deepest) {
        deepest = v;
        bestY = y;
      }
    }
    const along: number[] = [];
    for (let x = 35; x <= 85; x += 0.25) along.push(at(x, bestY));

    return {
      corduroy: Math.max(...across) - Math.min(...across),
      alongRow: Math.max(...along) - Math.min(...along),
      rowDepth: hm.stockT - Math.min(...along),
    };
  };

  it("still shows the ridges its own stepover leaves", () => {
    // 4.157mm of corduroy is what a cone pocketing at 0.4 stepover really cuts,
    // and it must survive: it is the program's shape, not an artefact.
    expect(floor().corduroy).toBeGreaterThan(4);
  });

  it("but each row is flat along its length", () => {
    // Was 1.4722mm of scallop. Nothing samples any more, so it is zero -- paired
    // with the depth, because an uncut floor is flat too.
    const f = floor();
    expect(f.rowDepth).toBeGreaterThan(4);
    expect(f.alongRow).toBe(0);
  });
});
