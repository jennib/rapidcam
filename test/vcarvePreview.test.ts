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
 * geometry through `makeStepFn` rather than through the peel's per-pass step: a
 * v-bit engrave or score (`rasterizeOp`) and a chamfer (`rasChamfer`).
 *
 * TWO things make those sweeps coarse, and they are independent:
 *
 *  - Sizing the radius from |depth| instead of the depth below the surface
 *    being cut, which scatters a carve on a pocket floor into dots.
 *  - Spacing at a FRACTION OF THE FOOTPRINT at all. A V-cone's scallop between
 *    two stamps `s` apart is `(s/2)/tanHalf` deep, and the footprint is itself
 *    proportional to depth, so that rule makes the ripple grow with depth --
 *    `depth/4` at the centreline, 1.27mm on this 5.08mm groove. Per-pass
 *    shrinking cannot touch it, because the DEEPEST pass's own footprint is
 *    exactly the number the old rule used. Only a cap on the scallop does.
 */
describe("v-bit sweeps other than the peel", () => {
  const engraveRipple = (startDepth: number | undefined, depth = -5.08): number => {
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
      depth,
      stepdown: Math.abs(depth), // one pass, so this measures spacing and not stepdown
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
    // surface actually being cut brought that to 0.139mm, and the scallop cap
    // below now takes it to 0.0347mm. A grid cell is 0.25mm, which is the width
    // at which the difference stops being visible at all.
    expect(engraveRipple(-3)).toBeLessThan(0.25);
  });

  it("keeps a v-bit engrave smooth when it starts at the surface", () => {
    // Was 0.644mm (this test pinned that baseline before `makeStepFn` existed).
    // A v-bit engrave was swept at half the deepest pass's footprint, which on a
    // 5.08mm-deep 60 degree groove is a 1.466mm spacing and a 1.27mm scallop at
    // the centreline; measured 0.5mm off it, 0.644mm. Capping the spacing so the
    // scallop stays inside one grid cell gives 0.0347mm.
    //
    // 0.06 is ~1.7x the measured value: tight enough that even DOUBLING the cap
    // (which would give ~0.134mm) reddens this, rather than a threshold parked
    // safely out of the way.
    expect(engraveRipple(undefined)).toBeLessThan(0.06);
  });

  it("does not let the ripple grow with the depth of the cut", () => {
    // The property the scallop cap exists for, and the one a footprint-fraction
    // rule cannot have: the spacing comes from the tool's angle and the grid,
    // not from how deep the groove is. Measured across depths 1/2/3/5.08/8mm,
    // the old rule rippled 0.035/0.131/0.261/0.644/1.243 -- dead linear in depth
    // -- and this one gives 0.0347 at every one of them. (1mm agrees because
    // below 4/RES the footprint is the tighter of the two rules anyway.)
    const deep = engraveRipple(undefined); // -5.08mm: was 0.644
    const shallow = engraveRipple(undefined, -2); // -2mm: was 0.131, 4.9x apart
    // The additive term keeps this from turning into a ratio between two
    // near-zero numbers if the spacing ever gets much finer; it is well under
    // the 0.0347 both sides actually sit at.
    expect(Math.max(deep, shallow)).toBeLessThan(Math.min(deep, shallow) * 1.5 + 0.01);
  });
});

/**
 * POSITIVE CONTROL for the scallop cap above.
 *
 * Only a V-cone's footprint changes with depth, so only a V-bit may be stepped
 * per pass. A flat end mill and a ball nose both present their full radius at
 * every depth, and stepping THOSE by a cone law would be wrong and would make
 * every profile and pocket in the app slower for nothing.
 *
 * A flat tool's spacing is invisible in the FLOOR it cuts -- overlapping discs
 * at one depth leave the same flat floor however densely you stamp them -- so
 * this measures the one place it does show: the EDGE of the swept band. Discs of
 * radius R stamped R/2 apart reach R at each centre and only `sqrt(R^2 -
 * (R/4)^2)` between them, so the band's half-width ripples by a knowable amount.
 * Make the step finer and that scalloping smooths out, which is exactly what a
 * leaked cone law would do.
 */
describe("non-V tools are not stepped per pass", () => {
  /** Peak-to-peak variation in the swept band's half-width, mm. */
  const bandEdgeRipple = (toolType: "end-mill" | "ball-nose", diameter: number): number => {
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
    // Well inside the ends, so the caps of the sweep are not measured.
    for (let x = 30; x <= 50; x += 1 / RES) {
      let half = 0;
      for (let dy = 0; dy <= diameter; dy += 1 / RES)
        if (hm.data[Math.round((20 + dy) * RES) * hm.gridW + Math.round(x * RES)] < hm.stockT - 1e-9)
          half = dy;
      widths.push(half);
    }
    return Math.max(...widths) - Math.min(...widths);
  };

  it("steps a flat end mill at half its radius, exactly as before", () => {
    // A 12mm cutter is stamped every 3mm (radius 6, stepped at r/2), so the band
    // reaches 6mm at a stamp and sqrt(36 - 2.25) = 5.81mm between two -- a
    // 0.19mm scallop, which lands on 0.25mm (one cell) once quantised to the
    // grid. Measured 0.25mm. A cone law here would step ~0.29mm and smooth the
    // edge to 0, so this reddens if the V-bit rule ever leaks to flat tools.
    expect(bandEdgeRipple("end-mill", 12)).toBeGreaterThan(0.2);
  });

  it("steps a ball nose the same way — its widest section is depth-independent", () => {
    // A ball presents its full radius at the equator whatever depth it is at, so
    // it is a flat-footprint tool for spacing purposes, not a cone.
    expect(bandEdgeRipple("ball-nose", 12)).toBeGreaterThan(0.2);
  });
});

/**
 * The scallop cap is sized from the tool's own geometry, and a FLAT-TIP
 * engraving bit moves where the worst scallop is.
 *
 * A sharp cone's deepest gap between two stamps is on the centreline. A flat tip
 * cuts flat out to `tipR`, so a stamp reads zero there while the midpoint
 * between two stamps has already started climbing the cone — and the gap peaks
 * at `y = tipR` instead. Sizing the cap from the centreline (the obvious
 * reading) is wrong by 1.5x: a 0.5mm-tip bit rippled 0.376mm against a 0.25mm
 * cell before this was measured rather than assumed.
 */
describe("the cap is sized for the tip the tool actually has", () => {
  /** Worst ripple anywhere in the first 1.2mm off the centreline. */
  const worstRipple = (tipDiameter: number): number => {
    const doc = new CADDocument({ width: 200, height: 60 });
    const line = doc.add(new LineEntity({ x: 10, y: 30 }, { x: 190, y: 30 }));
    const hm = rasterizeStock(
      [
        {
          id: "f",
          name: "o",
          type: "engrave",
          entityIds: [line.id],
          side: "outside",
          toolType: "v-bit",
          toolNumber: 1,
          diameter: 6,
          vAngle: 60,
          tipDiameter,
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
    let worst = 0;
    for (let dy = 0; dy <= 1.2; dy += 1 / RES / 4) {
      const ds: number[] = [];
      for (let x = 20; x <= 180; x += 0.25)
        ds.push(hm.data[Math.round((30 + dy) * RES) * hm.gridW + Math.round(x * RES)]);
      worst = Math.max(worst, Math.max(...ds) - Math.min(...ds));
    }
    return worst;
  };

  // A cell is 0.25mm and the cap is sized to exactly that, so 0.28 leaves only
  // grid-sampling slack. Measured 0.2332 / 0.2488 / 0.2374 for these three tips,
  // with the peak sitting at y ~= tipR each time. Sizing the cap from the
  // centreline instead puts the 0.5mm case at 0.3738 and reddens this.
  it.each([0, 0.5, 1.5])("keeps a %pmm-tip bit inside one cell everywhere", (tipDiameter) => {
    expect(worstRipple(tipDiameter)).toBeLessThan(0.28);
  });
});

/**
 * AREA CLEARING deliberately does NOT take the cap.
 *
 * The cap costs ~5x the stamps, which is worth paying where the swept groove IS
 * the surface. An op that clears an area lays its passes a stepover apart, and
 * the ridges between them dwarf the scallop: capping a 160mm v-bit pocket took
 * it from 68ms to 764ms to remove a 0.25mm artefact sitting on top of a 4.16mm
 * one — the floor's cross-section is identical with and without. So a pocket
 * keeps the footprint rule, the same call `rasVcarve` makes for the same reason.
 *
 * This pins that decision rather than the artefact: if the cap is ever extended
 * to area clearing, the scallop assertion reddens and this comment is the note
 * explaining what it costs.
 */
describe("area clearing keeps the footprint rule", () => {
  const pocketFloor = (): { corduroy: number; scallop: number } => {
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

    // Across the rows: the corduroy a 4.8mm stepover leaves with a cone.
    const across: number[] = [];
    for (let y = 40; y <= 80; y += 1 / RES) across.push(at(60, y));

    // Along the deepest row: the scallop the cap would remove.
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
      scallop: Math.max(...along) - Math.min(...along),
    };
  };

  it("leaves ridges far larger than the scallop a cap would remove", () => {
    const { corduroy, scallop } = pocketFloor();
    // Measured 4.1569mm of corduroy against a 1.4722mm scallop. Capping would
    // take the scallop to 0.2495 and leave the corduroy untouched -- a 6%
    // correction to what the floor looks like, for 11x the time.
    expect(corduroy).toBeGreaterThan(4);
    expect(corduroy).toBeGreaterThan(scallop * 2.5);
  });

  it("is not paying for the cap", () => {
    // The pin. If a change routes area clearing through the capped step, this
    // drops to ~0.25 and reddens -- read the block comment above before
    // updating it.
    expect(pocketFloor().scallop).toBeGreaterThan(1);
  });
});
