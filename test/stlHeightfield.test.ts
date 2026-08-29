/**
 * The heightfield rasteriser.
 *
 * Every assertion here is on a shape whose height is known in closed form, and
 * the field was rendered to ASCII and read by eye before any of them were
 * written (`npx tsx scripts/stl-probe.ts`) — which is how the pinhole guarded
 * below was found in the first place, with the numeric tests all passing.
 */
import { describe, expect, test } from "vitest";
import { PLINTH_WARN, stlHeightfield } from "../src/cam/stlHeightfield";
import { parseSTL } from "../src/io/stlImport";
import {
  binarySTL,
  hemisphere,
  hollowBall,
  openReliefSurface,
  sliverPlate,
  sphere,
  steppedBlock,
  type Tri,
  overhangBlock,
} from "./stlFixtures";

const field = (tris: Tri[], opts = {}) => stlHeightfield(parseSTL(binarySTL(tris)), opts);
const at = (hf: ReturnType<typeof field>, col: number, row: number) =>
  hf.gray[row * hf.width + col];
/** Decode a cell back to a model height in mm. */
const zAt = (hf: ReturnType<typeof field>, col: number, row: number) =>
  (at(hf, col, row) / 255) * (hf.zMaxMM - hf.zMinMM) + hf.zMinMM;

describe("the defining invariant: a hemisphere reads sqrt(R^2 - r^2)", () => {
  test("at every cell, to within one cell", () => {
    const R = 10;
    const hf = field(hemisphere(R, 64, 128), { cellMM: 0.25 });
    const cw = hf.widthMM / hf.width;
    const chh = hf.heightMM / hf.height;
    let worst = 0;
    let checked = 0;
    for (let r = 0; r < hf.height; r++) {
      const y = hf.heightMM / 2 - (r + 0.5) * chh;
      for (let c = 0; c < hf.width; c++) {
        const x = -hf.widthMM / 2 + (c + 0.5) * cw;
        const rad = Math.hypot(x, y);
        if (rad > R - 0.5) continue; // the rim cell straddles the silhouette
        worst = Math.max(worst, Math.abs(Math.sqrt(R * R - rad * rad) - zAt(hf, c, r)));
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(4000); // the loop actually ran
    expect(worst).toBeLessThanOrEqual(cw);
  });

  test("the max wins over the flat bottom disc directly beneath it", () => {
    // The fixture closes the dome with a disc at z=0 under every point of it. A
    // rasteriser keeping the last triangle it saw, or the nearest, reads 0 here.
    const hf = field(hemisphere(10, 32, 64), { cellMM: 0.5 });
    const mid = { c: Math.floor(hf.width / 2), r: Math.floor(hf.height / 2) };
    expect(zAt(hf, mid.c, mid.r)).toBeGreaterThan(9.5);
    expect(at(hf, mid.c, mid.r)).toBe(255); // the top of the model is the top byte
  });
});

describe("no gaps in a surface the model covers", () => {
  test("a stepped block rasterises with no uncovered cell", () => {
    // Cell centres land exactly on the diagonal two triangles share, and a plain
    // `w < 0` test drops them from BOTH — a full-depth pinhole through a flat
    // face. This grid produced two of them.
    expect(field(steppedBlock(30, 30, 3, 2), { cellMM: 0.8 }).emptyCells).toBe(0);
  });

  test("...at every cell size across a sweep", () => {
    // Whether a cell centre lands exactly on a shared diagonal depends on how the
    // extent divides by the cell size, so a single size is a lottery ticket: of
    // 0.8/1/1.25/2/3 only 0.8 reproduces it. Sweep, so the guard keeps catching
    // the bug if the fixture is ever adjusted.
    const bad: number[] = [];
    for (let cellMM = 0.4; cellMM <= 3.0001; cellMM += 0.05)
      if (field(steppedBlock(30, 30, 3, 2), { cellMM }).emptyCells > 0) bad.push(cellMM);
    expect(bad).toEqual([]);
  });

  test("every cell of a closed block is a real sample, not just non-empty", () => {
    // Positive control for the above: `emptyCells` counts what no triangle
    // covered, so assert the heights are the three real treads and nothing else.
    const hf = field(steppedBlock(30, 30, 3, 2), { cellMM: 0.8 });
    const heights = new Set(Array.from(hf.gray, (g) => Math.round((g / 255) * 6)));
    expect([...heights].sort((a, b) => a - b)).toEqual([2, 4, 6]);
  });

  test("a plate tessellated into slivers has no gap either", () => {
    // Long thin facets are what real STLs are full of, and were assumed to be the
    // demanding case for the edge tolerance. (They are not — see EDGE_EPS — but
    // the integration check is still the one that would catch a regression.)
    for (const thin of [0.02, 0.002, 0.0002])
      for (const cellMM of [0.25, 0.4, 0.5, 0.7, 1])
        expect(field(sliverPlate(100, thin, 400), { cellMM }).emptyCells).toBe(0);
  });

  test("a shape that genuinely does not fill its bounding box still reports empties", () => {
    // Positive control the other way: emptyCells === 0 above is a property of a
    // rectangular model, not a counter that is always zero.
    expect(field(hemisphere(10, 32, 64), { cellMM: 0.5 }).emptyCells).toBeGreaterThan(0);
  });
});

describe("plinthRatio: is the model relief-shaped?", () => {
  test("THE CLAIM: it separates two shapes emptyCells cannot tell apart", () => {
    // A dome on its disc and a ball of the same radius cast the SAME shadow — a
    // circle in a square — so the cell-emptiness ratio the plan proposed is
    // identical for both. One is a relief that carves as itself; the other comes
    // out as a dome on a cylinder. This is the whole reason the signal changed.
    const dome = field(hemisphere(10, 48, 96), { cellMM: 0.25 });
    const ball = field(sphere(10, 48, 96), { cellMM: 0.25 });

    const emptyOf = (hf: ReturnType<typeof field>) => hf.emptyCells / (hf.width * hf.height);
    expect(emptyOf(ball)).toBeCloseTo(emptyOf(dome), 3);
    expect(emptyOf(dome)).toBeGreaterThan(0.2); // and it is a LARGE number for both

    expect(dome.plinthRatio).toBeLessThan(PLINTH_WARN);
    expect(ball.plinthRatio).toBeGreaterThan(PLINTH_WARN);
  });

  test("a sphere is exactly 20% plinth, which is arithmetic not a fixture", () => {
    // carved = ∫(√(R²−r²) + R)dA = (5/3)πR³ over the disc; the ball is (4/3)πR³.
    // So 1 − (4/3)/(5/3) = 0.2, and no amount of retessellating changes it.
    expect(field(sphere(10, 48, 96), { cellMM: 0.25 }).plinthRatio).toBeCloseTo(0.2, 2);
  });

  test("a sealed cavity does not change the answer", () => {
    // The outer form is what gets carved, so a ball hollowed to save print resin
    // must read the same 20% as a solid one. A measure taken from the model's
    // MATERIAL (its signed volume) reads 78% here instead — and on two of the
    // real files it went negative, which is impossible for a solid.
    const solid = field(sphere(10, 48, 96), { cellMM: 0.25 });
    const hollow = field(hollowBall(10, 1, 48, 96), { cellMM: 0.25 });
    expect(hollow.plinthRatio).toBeCloseTo(solid.plinthRatio, 2);
  });

  test("flat-backed shapes read zero", () => {
    for (const tris of [
      steppedBlock(30, 30, 3, 2),
      hemisphere(10, 48, 96),
      sliverPlate(100, 0.02, 200),
    ])
      expect(field(tris, { cellMM: 0.5 }).plinthRatio).toBeLessThan(0.01);
  });

  test("an open relief surface with no back reads zero, not 100%", () => {
    // A single skin has no underside, so top and bottom coincide and the span
    // collapses — which read as pure plinth and fired the loudest possible
    // warning on the most relief-shaped input there is. Shipped that way once.
    const open = field(openReliefSurface(), { cellMM: 0.25 });
    expect(open.plinthRatio).toBeLessThan(PLINTH_WARN);

    // Positive control: the assertion above must not be passing because the
    // field is degenerate. It has real relief in it, and a real height range —
    // `sliverPlate` misses this bug precisely by being flat.
    expect(open.zMaxMM - open.zMinMM).toBeCloseTo(8, 1);
    expect(new Set(open.gray).size).toBeGreaterThan(50);
    expect(open.emptyCells).toBe(0);
  });

  test("...and closing that same surface does not change the answer", () => {
    // Skipping skin cells must not be a licence to skip everything: the closed
    // version of the same face measures the same, so the exclusion is removing
    // the rim, not the model.
    const open = field(openReliefSurface(), { cellMM: 0.25 });
    const ball = field(sphere(10, 48, 96), { cellMM: 0.25 });
    expect(open.plinthRatio).toBeLessThan(0.01);
    expect(ball.plinthRatio).toBeCloseTo(0.2, 2); // the rim exclusion costs it nothing
  });

  test("it is a ratio, so scaling the model does not move it", () => {
    // Guards the cell area cancelling out of the two sums, which is why neither
    // is multiplied by one.
    const small = field(sphere(5, 48, 96), { cellMM: 0.125 });
    const large = field(sphere(50, 48, 96), { cellMM: 1.25 });
    expect(large.plinthRatio).toBeCloseTo(small.plinthRatio, 2);
  });

  test("the threshold keeps its measured margins on both sides", () => {
    // The threshold is an operating point on a CONTINUOUS distribution (929 real
    // objects, no gap), so it is pinned from both directions rather than left to
    // drift: the highest relief measured was 4.7% and the mildest solid 3-D form
    // is a sphere at exactly 20%. Anything that moves it outside those loses a
    // class, and this is what says so.
    expect(PLINTH_WARN).toBeGreaterThan(0.047 * 1.5); // clear of the worst relief
    expect(PLINTH_WARN).toBeLessThan(0.2); // still catches a plain sphere
  });

  test("a degenerate mesh reports zero rather than NaN", () => {
    // 0/0 here would render as "NaN% of what gets carved" in the import dialog.
    expect(field([]).plinthRatio).toBe(0);
    expect(field(steppedBlock(30, 30, 1, 0)).plinthRatio).toBe(0); // flat: no range
  });
});

describe("orientation: rotated into view, never mirrored", () => {
  /** A base plate with one tall pillar at the model's low-X, low-Y corner. */
  const pillar = (): Tri[] => [
    ...steppedBlock(20, 20, 1, 1), // 20×20 plate, 1 tall
    ...steppedBlock(5, 5, 1, 10), // 5×5 pillar at x,y ∈ [0,5], 10 tall
  ];

  test("row 0 is the TOP of the image (maximum Y)", () => {
    // Four steps rising toward +Y: the tall end must land on the first rows.
    const hf = field(steppedBlock(20, 20, 4, 3), { cellMM: 1 });
    expect(at(hf, 10, 0)).toBe(255);
    expect(at(hf, 10, hf.height - 1)).toBeLessThan(at(hf, 10, 0));
    expect(zAt(hf, 10, hf.height - 1)).toBeCloseTo(3, 1); // the lowest tread
  });

  test("column 0 is the model's minimum X — the image is not mirrored", () => {
    const hf = field(pillar(), { cellMM: 0.5 });
    // Pillar at low X / low Y ⇒ bottom-LEFT of the image.
    expect(zAt(hf, 2, hf.height - 3)).toBeCloseTo(10, 1);
    expect(zAt(hf, hf.width - 3, hf.height - 3)).toBeCloseTo(1, 1);
    expect(zAt(hf, 2, 2)).toBeCloseTo(1, 1);
  });

  test("+Y up looks down the Y axis and keeps the height range of that axis", () => {
    const hf = field(hemisphere(10, 32, 64), { up: "+Y", cellMM: 0.5 });
    expect(hf.widthMM).toBeCloseTo(20, 3); // X across
    expect(hf.heightMM).toBeCloseTo(10, 3); // Z up the page
    expect(hf.zMinMM).toBeCloseTo(-10, 3);
    expect(hf.zMaxMM).toBeCloseTo(10, 3);
  });

  test("-Z up carves the underside: the flat disc becomes the top surface", () => {
    const hf = field(hemisphere(10, 32, 64), { up: "-Z", cellMM: 0.5 });
    expect(hf.zMinMM).toBeCloseTo(-10, 3);
    expect(hf.zMaxMM).toBeCloseTo(0, 3);
    // Seen from below, the flat disc is the whole silhouette at one height.
    const mid = Math.floor(hf.width / 2);
    expect(at(hf, mid, Math.floor(hf.height / 2))).toBe(255);
  });
});

describe("the encoding", () => {
  test("model top = 255 = no cut; base = 0 = full depth", () => {
    const hf = field(steppedBlock(20, 20, 2, 5), { cellMM: 1 });
    expect(hf.zMinMM).toBeCloseTo(0, 6);
    expect(hf.zMaxMM).toBeCloseTo(10, 6);
    expect(Math.max(...hf.gray)).toBe(255);
    expect(zAt(hf, 10, 0)).toBeCloseTo(10, 6);
  });

  test("unmodelled cells encode as the base plane, i.e. full depth", () => {
    const hf = field(hemisphere(10, 32, 64), { cellMM: 0.5 });
    expect(at(hf, 0, 0)).toBe(0); // a bbox corner the dome never reaches
  });

  test("zMin/zMax come from the mesh, so resolution does not move the meaning", () => {
    const coarse = field(hemisphere(10, 32, 64), { cellMM: 1 });
    const fine = field(hemisphere(10, 32, 64), { cellMM: 0.2 });
    expect(fine.zMinMM).toBeCloseTo(coarse.zMinMM, 9);
    expect(fine.zMaxMM).toBeCloseTo(coarse.zMaxMM, 9);
  });

  test("scale converts model units to mm throughout", () => {
    const mm = field(steppedBlock(2, 2, 2, 0.5), { cellMM: 0.2 });
    const inch = field(steppedBlock(2, 2, 2, 0.5), { cellMM: 0.2 * 25.4, scale: 25.4 });
    expect(inch.widthMM).toBeCloseTo(mm.widthMM * 25.4, 6);
    expect(inch.zMaxMM).toBeCloseTo(mm.zMaxMM * 25.4, 6);
    // Same shape, bigger. Within one byte, because a tread landing exactly on a
    // rounding boundary (127.5) can fall either way once the scale factor makes
    // the ratio inexact — that is the 8-bit quantum, not a change of shape.
    let worst = 0;
    for (let i = 0; i < mm.gray.length; i++)
      worst = Math.max(worst, Math.abs(mm.gray[i] - inch.gray[i]));
    expect(worst).toBeLessThanOrEqual(1);
    expect(mm.gray.length).toBe(inch.gray.length);
  });

  test("a flat model has no relief: everything is the top surface", () => {
    const hf = field(steppedBlock(20, 20, 1, 0), { cellMM: 1 });
    expect(hf.zMaxMM).toBe(hf.zMinMM);
    expect(Array.from(hf.gray).every((g) => g === 255)).toBe(true);
  });
});

describe("the grid spans the model's bounding box exactly", () => {
  test("widthMM is the model's true width, not a rounded-up multiple of a pitch", () => {
    const hf = field(steppedBlock(37.3, 11.7, 3, 2), { cellMM: 0.5 });
    expect(hf.widthMM).toBeCloseTo(37.3, 4);
    expect(hf.heightMM).toBeCloseTo(11.7, 4);
  });

  test("the longest edge is capped, and the aspect ratio survives the cap", () => {
    const hf = field(steppedBlock(400, 100, 3, 2), { cellMM: 0.05, maxEdge: 200 });
    expect(Math.max(hf.width, hf.height)).toBeLessThanOrEqual(200);
    expect(hf.width / hf.height).toBeCloseTo(4, 1);
    expect(hf.widthMM).toBeCloseTo(400, 4); // the extent is unchanged by the cap
  });

  test("an empty mesh yields a 1x1 'no cut' field rather than throwing", () => {
    const hf = field([]);
    expect(hf.width).toBe(1);
    expect(hf.gray[0]).toBe(255);
    expect(hf.zMaxMM).toBe(0);
  });
});

describe("heightfield quality presets and resolution scaling", () => {
  test("presets scale grid cell count and sample pitch appropriately", () => {
    // 200mm x 100mm stepped block
    const standard = field(steppedBlock(200, 100, 3, 2), { quality: "standard" });
    const high = field(steppedBlock(200, 100, 3, 2), { quality: "high" });
    const ultra = field(steppedBlock(200, 100, 3, 2), { quality: "ultra" });

    // Standard caps at 1000px on 200mm -> 0.2mm/sample (1000 x 500)
    expect(standard.width).toBe(1000);
    expect(standard.height).toBe(500);
    expect(standard.widthMM / standard.width).toBeCloseTo(0.2, 4);

    // High caps at 2048px (200mm / 0.05mm = 4000 -> capped at 2048 x 1024) -> ~0.098mm/sample
    expect(high.width).toBe(2048);
    expect(high.height).toBe(1024);
    expect(high.widthMM / high.width).toBeCloseTo(200 / 2048, 4);

    // Ultra caps at 4096px (200mm / 0.025mm = 8000 -> capped at 4096 x 2048) -> ~0.049mm/sample
    expect(ultra.width).toBe(4096);
    expect(ultra.height).toBe(2048);
    expect(ultra.widthMM / ultra.width).toBeCloseTo(200 / 4096, 4);
  });

  test("small models sample at fine cell size without needing to hit maxEdge", () => {
    // 20mm x 10mm model
    const standard = field(steppedBlock(20, 10, 3, 2), { quality: "standard" });
    const high = field(steppedBlock(20, 10, 3, 2), { quality: "high" });
    const ultra = field(steppedBlock(20, 10, 3, 2), { quality: "ultra" });

    // Standard at 0.1mm -> 200 x 100
    expect(standard.width).toBe(200);
    expect(standard.height).toBe(100);

    // High at 0.05mm -> 400 x 200
    expect(high.width).toBe(400);
    expect(high.height).toBe(200);

    // Ultra at 0.025mm -> 800 x 400
    expect(ultra.width).toBe(800);
    expect(ultra.height).toBe(400);
  });
});


describe("plinthMM: WHERE the fill is, which the ratio cannot say", () => {
  /** Cells carrying any fill, over cells the model covers, and the mean over those. */
  const spread = (hf: ReturnType<typeof field>) => {
    let covered = 0;
    let hit = 0;
    let sum = 0;
    for (let i = 0; i < hf.plinthMM.length; i++) {
      if (hf.coverage[i] === 0) continue;
      covered++;
      if (hf.plinthMM[i] > 1e-6) {
        hit++;
        sum += hf.plinthMM[i];
      }
    }
    return { fraction: covered > 0 ? hit / covered : 0, mean: hit > 0 ? sum / hit : 0 };
  };

  test("THE CLAIM: one ratio, two opposite meanings, told apart by the map", () => {
    // A sphere and a pillar-with-a-cap both read ~20% plinth. The sphere's is
    // diffuse and inherent — no 3-axis pass could ever have done better. The
    // overhang's is one sharp region losing a whole feature. Acting on those two
    // identically is the mistake the percentage alone invites.
    const ball = field(sphere(10, 48, 96), { cellMM: 0.25 });
    const lip = field(overhangBlock(3), { cellMM: 0.25 });
    expect(lip.plinthRatio).toBeCloseTo(ball.plinthRatio, 1);

    // The ball fills nearly everything it covers, a little at a time.
    expect(spread(ball).fraction).toBeGreaterThan(0.9);
    // The overhang fills a minority of cells, every one of them by the FULL
    // pillar height — the air under the cap, exactly.
    const s = spread(lip);
    expect(s.fraction).toBeGreaterThan(0.2);
    expect(s.fraction).toBeLessThan(0.6);
    expect(s.mean).toBeCloseTo(10, 5);
    expect(lip.plinthWorstMM).toBeCloseTo(10, 5);
  });

  test("an undercut too shallow to trip the warning still shows on the map", () => {
    // The gap the warning cannot close: a 1mm lip reads under PLINTH_WARN, while
    // still packing the air under the cap solid to the full 10mm. No second
    // threshold is added for this — see PLINTH_WARN for what happened the last
    // time one was calibrated here — the map is what carries it.
    const shallow = field(overhangBlock(1), { cellMM: 0.25 });
    expect(shallow.plinthRatio).toBeLessThan(PLINTH_WARN);
    expect(shallow.plinthWorstMM).toBeCloseTo(10, 5);
    expect(spread(shallow).fraction).toBeGreaterThan(0.05);
  });

  test("the control: the same block with no overhang has an empty map", () => {
    // Without this the tests above would pass just as well if the map were
    // measuring the STEP rather than the overhang.
    const flat = field(overhangBlock(0), { cellMM: 0.25 });
    expect(flat.plinthWorstMM).toBe(0);
    expect(spread(flat).fraction).toBe(0);
    for (const tris of [steppedBlock(30, 30, 3, 2), hemisphere(10, 48, 96)])
      expect(field(tris, { cellMM: 0.5 }).plinthWorstMM).toBe(0);
  });

  test("a backless surface reads an empty map, on the same terms as the ratio", () => {
    // A skin has no underside, so top and bottom coincide. The ratio already
    // excludes those cells; the map has to make the same exclusion or the most
    // relief-shaped input there is turns solid red.
    const open = field(openReliefSurface(), { cellMM: 0.25 });
    expect(open.plinthWorstMM).toBe(0);
    // Positive control: it is not empty because the field is degenerate.
    expect(open.zMaxMM - open.zMinMM).toBeCloseTo(8, 1);
    expect(open.emptyCells).toBe(0);
  });

  test("the worst cell is a length in mm, so it scales with the model", () => {
    // Guards it being left in level or byte units, which would read the same on
    // a 20mm part and a 200mm one.
    const small = field(overhangBlock(3), { cellMM: 0.25 });
    const big = field(
      overhangBlock(3).map((t) => t.map((c) => c * 10)),
      { cellMM: 2.5 },
    );
    expect(small.plinthWorstMM).toBeCloseTo(10, 5);
    expect(big.plinthWorstMM).toBeCloseTo(100, 4);
    expect(big.plinthRatio).toBeCloseTo(small.plinthRatio, 2);
  });
});
