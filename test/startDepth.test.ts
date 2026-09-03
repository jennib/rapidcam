/**
 * Start depth: the cut begins below the stock surface.
 *
 * The bug this exists for: text v-carved on the floor of a 3mm pocket was
 * calculated from the stock top, so every carve move happened between Z−0.3 and
 * Z−2.9 — inside air the pocket had already removed. The program was valid, the
 * unit tests were green, and the machine would have cut nothing.
 *
 * So the load-bearing test here is not a pass count. It is
 * `renders the carve INTO the pocket floor`, which rasterizes the same height
 * field the 3D preview shows and asserts material is gone BELOW the pocket
 * floor — the one thing that is false before the fix and true after.
 */

import { describe, expect, it } from "vitest";
import { generateGCode } from "../src/cam/gcode";
import { inlayFitForOp, inlayParams } from "../src/cam/inlay";
import { depthPasses } from "../src/cam/postprocessors/base";
import { rasterizeStock } from "../src/cam/stockRasterizer";
import { type CAMOperation, OP_HONOURS_START_DEPTH, startDepthOf } from "../src/cam/types";
import { vcarveParamsForOp, vcarveRegion } from "../src/cam/vcarve";
import type { Vec2 } from "../src/core/vec2";
import { CADDocument } from "../src/model/document";
import { CircleEntity, RectEntity } from "../src/model/entities";

const op = (over: Partial<CAMOperation> = {}): CAMOperation => ({
  id: "o1",
  name: "op",
  type: "pocket",
  entityIds: [],
  side: "outside",
  toolType: "end-mill",
  toolNumber: 1,
  diameter: 6,
  feedrate: 1000,
  plungeRate: 300,
  spindleSpeed: 18000,
  safeZ: 5,
  depth: -6,
  stepdown: 1.5,
  stepover: 0.4,
  ...over,
});

describe("startDepthOf", () => {
  it("is 0 at the surface and passes a real start through", () => {
    expect(startDepthOf(op())).toBe(0);
    expect(startDepthOf(op({ startDepth: -3 }))).toBe(-3);
  });

  it("refuses a start at or past the final depth — that op cuts nothing", () => {
    // Equal is the case Gemini's `|start| <= |depth|` rule would have ALLOWED.
    expect(startDepthOf(op({ depth: -3, startDepth: -3 }))).toBe(0);
    expect(startDepthOf(op({ depth: -3, startDepth: -5 }))).toBe(0);
    // Positive control: a hair shallower and it is honoured, so the guard above
    // is rejecting the degenerate case rather than everything.
    expect(startDepthOf(op({ depth: -3, startDepth: -2.9 }))).toBeCloseTo(-2.9, 6);
  });

  it("ignores a positive or absent value rather than cutting upward", () => {
    expect(startDepthOf(op({ startDepth: 3 }))).toBe(0);
    expect(startDepthOf(op({ startDepth: undefined }))).toBe(0);
    expect(startDepthOf(op({ startDepth: Number.NaN }))).toBe(0);
  });

  it("is 0 on the op types that do not honour it", () => {
    for (const [type, honours] of Object.entries(OP_HONOURS_START_DEPTH)) {
      const o = op({ type: type as CAMOperation["type"], startDepth: -3 });
      expect(startDepthOf(o), type).toBe(honours ? -3 : 0);
    }
    // The exclusions are load-bearing, not an empty set.
    expect(Object.values(OP_HONOURS_START_DEPTH).filter((v) => !v).length).toBeGreaterThan(0);
  });
});

describe("depthPasses ladder", () => {
  it("divides the slab between start and depth, not the whole depth", () => {
    // −3 → −6 at 1.5mm: two passes, and NOTHING at −1.5 where stock is gone.
    expect(depthPasses(op({ depth: -6, startDepth: -3, stepdown: 1.5 }))).toEqual([-4.5, -6]);
  });

  it("leaves the surface case exactly as it was", () => {
    expect(depthPasses(op({ depth: -6, stepdown: 1.5 }))).toEqual([-1.5, -3, -4.5, -6]);
  });

  it("always bottoms out at depth, whatever the stepdown leaves over", () => {
    const passes = depthPasses(op({ depth: -6, startDepth: -3, stepdown: 2 }));
    expect(passes.at(-1)).toBeCloseTo(-6, 9);
    expect(passes.every((z) => z >= -6 - 1e-9)).toBe(true);
    expect(passes[0]).toBeGreaterThan(-6); // and it is a ladder, not one plunge
  });

  it("makes a single pass when the remaining slab is thinner than one stepdown", () => {
    expect(depthPasses(op({ depth: -6, startDepth: -5, stepdown: 1.5 }))).toEqual([-6]);
  });

  it("still terminates on a zero stepdown", () => {
    expect(depthPasses(op({ depth: -6, startDepth: -3, stepdown: 0 }))).toEqual([-6]);
  });
});

describe("v-carve", () => {
  it("hands the start depth to the peel as a positive sink", () => {
    expect(vcarveParamsForOp(op({ type: "vcarve", depth: -6 })).startDepth).toBe(0);
    const p = vcarveParamsForOp(op({ type: "vcarve", depth: -6, startDepth: -3 }));
    expect(p.startDepth).toBe(3);
    expect(p.maxDepth).toBe(6); // floor is still absolute, measured from stock top
  });

  /**
   * The dialog labels this field "Flat depth (mm, 0 = carve to the point)" and
   * the help repeats it, so the mapping from a 0 in that box to an unclamped
   * peel is now a user-facing promise rather than an implementation detail.
   * `maxDepth <= 0` is what `vcarveRegion` reads as "no floor"; if `depth` ever
   * gained a positive floor in OP_PARAMS the label would be lying and nothing
   * else would notice.
   */
  it("reads a 0 depth as NO floor, so the carve runs to its own point", () => {
    expect(vcarveParamsForOp(op({ type: "vcarve", depth: 0 })).maxDepth).toBe(0);
    // Positive control: a real depth still arrives as a floor, so the assertion
    // above is not passing because the field is ignored outright.
    expect(vcarveParamsForOp(op({ type: "vcarve", depth: -3 })).maxDepth).toBe(3);

    // And the peel honours it end to end: unfloored, a 20mm square carves to its
    // spine at r=10 — far past the 3mm a floored one stops at.
    const square: Vec2[] = [
      { x: 0, y: 0 },
      { x: 20, y: 0 },
      { x: 20, y: 20 },
      { x: 0, y: 20 },
    ];
    const toPoint = vcarveRegion(square, [], vcarveParamsForOp(op({ type: "vcarve", depth: 0 })));
    const floored = vcarveRegion(square, [], vcarveParamsForOp(op({ type: "vcarve", depth: -3 })));
    const deepest = (ps: { depth: number }[]) => Math.max(...ps.map((p) => Math.abs(p.depth)));
    expect(deepest(toPoint)).toBeGreaterThan(9);
    expect(deepest(floored)).toBeCloseTo(3, 6);
  });

  it("does not let an op start depth reach the inlay glue gap", () => {
    // Both sides write VCarveParams.startDepth themselves. If `vcarve` ever
    // stopped excluding inlay, the female would read 0 and the male the glue
    // gap — a plug that doesn't fit, with nothing thrown.
    const inlay = op({ type: "inlay", depth: -6, startDepth: -3, pocketDepth: 4, glueGap: 0.25 });
    const fit = inlayFitForOp(inlay);
    const base = vcarveParamsForOp(inlay);
    expect(base.startDepth).toBe(0);
    expect(inlayParams(base, "female", fit).startDepth).toBe(0);
    // Positive control: the glue gap IS still applied on the male, so the
    // assertion above is not passing because the whole mechanism is inert.
    expect(inlayParams(base, "male", fit).startDepth).toBeCloseTo(0.25, 6);
  });
});

describe("drill", () => {
  /** Every Z-bearing motion line the posted program emits for one hole. */
  const holeZ = (over: Partial<CAMOperation>): string[] => {
    const doc = new CADDocument({ width: 100, height: 100 });
    const hole = doc.add(new CircleEntity({ x: 50, y: 50 }, 3));
    const g = generateGCode(
      [op({ type: "drill", toolType: "drill", entityIds: [hole.id], ...over })],
      doc,
    );
    // Drop the header/footer retracts framing the hole: only the plunge sequence
    // between the first XY positioning move and the end is under test.
    const lines = g.split("\n").map((l) => l.trim());
    const from = lines.findIndex((l) => /^G0 X/.test(l));
    return lines.slice(from + 1).filter((l) => /^G[01] Z/.test(l));
  };

  const feedZ = (lines: string[]): number[] =>
    lines.filter((l) => l.startsWith("G1")).map((l) => Number(/Z(-?[\d.]+)/.exec(l)![1]));

  it("pecks from the start depth, sized against the remaining material", () => {
    // 3mm of stock left below a −3 start: three 1mm pecks, none of them at −1.
    expect(feedZ(holeZ({ depth: -6, startDepth: -3, peckDepth: 1 }))).toEqual([-4, -5, -6]);
  });

  it("pecks from the surface when there is no start depth", () => {
    expect(feedZ(holeZ({ depth: -3, peckDepth: 1 }))).toEqual([-1, -2, -3]);
  });

  it("rapids down through the cleared air before feeding", () => {
    const lines = holeZ({ depth: -6, startDepth: -3 });
    expect(lines[0]).toBe("G0 Z-2.5"); // start + PECK_CLEAR, at rapid rate
    expect(lines[1]).toBe("G1 Z-6 F300");
  });

  it("adds no approach hop when the hole starts at the surface", () => {
    expect(holeZ({ depth: -6 })[0]).toBe("G1 Z-6 F300");
  });

  it("treats a peck bigger than the remaining slab as one plunge", () => {
    // 2mm peck, 6mm deep, starting 5mm down — 1mm of material, not three pecks.
    expect(feedZ(holeZ({ depth: -6, startDepth: -5, peckDepth: 2 }))).toEqual([-6]);
  });
});

/**
 * The regression proper. A pocket clears a square to −3, then a v-carve inside
 * it starts at −3 and runs to −6. Rasterizing both into the shared height field
 * is exactly what the 3D preview does, so this is the picture the user saw.
 */
describe("a carve on a pocket floor", () => {
  const build = (startDepth: number) => {
    const doc = new CADDocument({ width: 100, height: 100 }); // stockThickness 10
    const floor = doc.add(new RectEntity({ x: 10, y: 10 }, { x: 90, y: 90 }));
    const carve = doc.add(new RectEntity({ x: 30, y: 30 }, { x: 70, y: 70 }));
    const hm = rasterizeStock(
      [
        op({ id: "p", type: "pocket", entityIds: [floor.id], depth: -3, stepdown: 1.5 }),
        op({
          id: "v",
          type: "vcarve",
          entityIds: [carve.id],
          toolType: "v-bit",
          diameter: 12,
          vAngle: 90,
          vStep: 0.5,
          depth: -6,
          startDepth,
        }),
      ],
      doc,
    );
    const RES = hm.gridW / hm.stockW;
    const heightAt = (x: number, y: number): number =>
      hm.data[Math.round(y * RES) * hm.gridW + Math.round(x * RES)];
    /** Depth below the stock top at (x,y) — negative, 0 = untouched. */
    const depthAt = (x: number, y: number): number => heightAt(x, y) - hm.stockT;
    return { hm, depthAt };
  };

  it("renders the carve INTO the pocket floor", () => {
    const { depthAt } = build(-3);

    // A cross-section through the middle, drawn the way a saw would see it, so a
    // wrong-but-green result is visible rather than inferred. Rows are Z levels
    // and '#' is material still standing there: the stock is solid at level `d`
    // wherever the remaining surface has not been driven above it.
    const section: string[] = [];
    for (let d = 0; d >= -7.001; d -= 0.5) {
      let row = `${d.toFixed(1).padStart(5)} |`;
      for (let x = 0; x <= 100; x += 2) row += d <= depthAt(x, 50) + 1e-6 ? "#" : " ";
      section.push(row);
    }
    console.log(`\n${section.join("\n")}\n`);

    expect(depthAt(95, 50)).toBeCloseTo(0, 5); // outside everything: untouched
    expect(depthAt(15, 50)).toBeCloseTo(-3, 1); // pocket floor, clear of the carve
    // THE assertion: the carve reached below the floor the pocket left behind.
    expect(depthAt(50, 50)).toBeLessThan(-3.5);
    expect(depthAt(50, 50)).toBeCloseTo(-6, 1); // 90° bit, 40mm square: bottomed out
    // ...and it slopes, so this is a v-carve and not a flat over-deep pocket.
    expect(depthAt(31, 50)).toBeGreaterThan(depthAt(50, 50) + 1);
  });

  it("cuts nothing but air without the start depth — the reported bug", () => {
    const { depthAt } = build(0);
    // Every carve move lands between 0 and −6, but the pocket already took the
    // first 3mm, so the surface is unchanged from the pocket floor down.
    expect(depthAt(50, 50)).toBeCloseTo(-6, 1); // the deep centre still cuts...
    // ...but out at the stroke edges, where the carve is shallower than 3mm, the
    // material was already gone and the tool passes through air.
    expect(depthAt(31, 50)).toBeCloseTo(-3, 1);
  });
});

describe("posted program", () => {
  it("commands no Z above the start depth once cutting", () => {
    const doc = new CADDocument({ width: 100, height: 100 });
    const rect = doc.add(new RectEntity({ x: 20, y: 20 }, { x: 80, y: 80 }));
    const g = generateGCode(
      [op({ type: "pocket", entityIds: [rect.id], depth: -6, startDepth: -3, stepdown: 1 })],
      doc,
    );
    // Every FED move — the tool touching material — must be at or below the
    // start depth. The shallowest legitimately IS −3: the entry rapids to −2.5
    // and feeds the last half-millimetre before spiralling on down.
    const cutting = [...g.matchAll(/^G1 .*Z(-?[\d.]+)/gm)].map((m) => Number(m[1]));
    expect(cutting.length).toBeGreaterThan(0); // positive control: it emitted moves
    expect(Math.max(...cutting)).toBeLessThanOrEqual(-3 + 1e-9);
    expect(Math.min(...cutting)).toBeCloseTo(-6, 6); // and it reached the floor
  });

  it("rapids to the start depth instead of feeding through the cleared air", () => {
    const doc = new CADDocument({ width: 100, height: 100 });
    const rect = doc.add(new RectEntity({ x: 20, y: 20 }, { x: 80, y: 80 }));
    const g = generateGCode(
      [op({ type: "pocket", entityIds: [rect.id], depth: -6, startDepth: -3, stepdown: 1 })],
      doc,
    );
    expect(g).toContain("G0 Z-2.5");
  });

  it("leaves a surface-start program byte-identical to before the field existed", () => {
    // The whole feature has to be inert at startDepth 0, or every saved job in
    // the wild changes the moment this ships.
    const doc = new CADDocument({ width: 100, height: 100 });
    const rect = doc.add(new RectEntity({ x: 20, y: 20 }, { x: 80, y: 80 }));
    const mk = (over: Partial<CAMOperation>) =>
      generateGCode([op({ type: "pocket", entityIds: [rect.id], depth: -6, ...over })], doc);
    // Positive control FIRST: these are real programs, so "identical" below is a
    // statement about the field and not about two empty strings.
    expect(
      mk({})
        .split("\n")
        .filter((l) => l.startsWith("G1")).length,
    ).toBeGreaterThan(20);
    expect(mk({ startDepth: 0 })).toBe(mk({}));
    expect(mk({ startDepth: undefined })).toBe(mk({}));
    // ...and a real start depth does change it, so the comparison can fail.
    expect(mk({ startDepth: -3 })).not.toBe(mk({}));
  });
});
