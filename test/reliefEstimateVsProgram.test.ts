/**
 * The analytic relief estimate against the program it claims to describe.
 *
 * `estimateOpSeconds` answers a mill relief with `reliefEstimateSeconds` — raster
 * length ÷ feed, from the image's SIZE — instead of posting the program and timing
 * it. test/reliefEstimate.test.ts checks that formula against hand-worked numbers
 * for a 4×4 solid and nothing else, so for as long as it existed the two were
 * free to drift, and on relief-medallion's finish they had: 2500 s on the card,
 * 5012 s in the program (2.0×).
 *
 * What this file establishes, all of it measured 2026-10-04:
 *
 *  1. WHERE THE FORMULA IS RIGHT. A relief that cuts full depth over the whole
 *     image in one unbroken raster agrees with its program to within 3.3%, across
 *     every input the formula reads (stepdown, depth, row pitch, feed). Those are the
 *     tight assertions, and they are the real drift guard: change `passes` or the
 *     row pitch on one side and not the other and they fail.
 *  2. WHY THE MEDALLION IS 2× OFF. Not the length: with the steep pass OFF the
 *     same op is 7 runs and 2438 s against the formula's 2500 s. With it on, the
 *     steep cells (1.9% of the grid) split the raster into 1300 runs, and every run
 *     plunges from safeZ at plunge rate and retracts. Plunges and rapids are two
 *     thirds of the program and none of it is in length ÷ feed.
 *  3. WHY NO FORMULA CAN FIX IT. The estimate never reads the image, so two
 *     reliefs of the same size and settings get the same number, and their
 *     programs differ by 3×. The error is in the image, not in the arithmetic.
 *
 * (2) and (3) are KNOWN DIVERGENCE tests: they pin a gap that exists IN THE
 * FORMULA, with a band around the measured value. The formula is still what a
 * card shows for a relief past RELIEF_CARD_PROGRAM_BUDGET_MM, and that card's
 * tooltip (`opItem.estimateTipRelief`) makes exactly these claims, so they stay.
 *
 * THE ACCURATE FIX, taken in #400 (2026-12-19): below that budget the card posts
 * the real program and times it, so the medallion's card IS its program. The last
 * section of this file drives both sides of the budget.
 */
import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { estimateOpSeconds, type GCodeOptions, generateGCode } from "../src/cam/gcode";
import { wordMap } from "../src/cam/gcodeWords";
import {
  RELIEF_CARD_PROGRAM_BUDGET_MM,
  reliefCardFormulaSeconds,
  reliefEstimateSeconds,
  reliefRasterLengthMM,
} from "../src/cam/reliefEstimate";
import { DEFAULT_RAPID_RATE, estimateGCodeTime } from "../src/cam/timeEstimate";
import type { CAMOperation } from "../src/cam/types";
import { registerEmbeddedImage } from "../src/core/imageManager";
import { applyFile, type RcamFile } from "../src/io/fileio";
import { CADDocument } from "../src/model/document";
import { RasterImageEntity } from "../src/model/entities";

// --- fixtures -----------------------------------------------------------------

let imageSeq = 0;
/** Register a 100×100 greyscale image whose byte at (x, y) ∈ [0,1]² is `f(x, y)`. */
function shapedImage(f: (x: number, y: number) => number): string {
  const px = 100;
  const bytes = new Uint8Array(px * px);
  for (let y = 0; y < px; y++)
    for (let x = 0; x < px; x++)
      bytes[y * px + x] = Math.max(0, Math.min(255, Math.round(f(x / (px - 1), y / (px - 1)))));
  const id = `vs-program-${imageSeq++}`;
  registerEmbeddedImage({
    id,
    name: id,
    width: px,
    height: px,
    data: btoa(String.fromCharCode(...bytes)),
  });
  return id;
}

/** Dark = deep, so 0 cuts the full depth and 255 is the untouched surface. */
const SHAPES = {
  /** Every cell at full depth: the formula's own assumption. */
  solid: () => 0,
  ramp: (x: number) => 255 * x,
  /** Surface at the rim, deepening toward the centre; the outer ring is blank. */
  dome: (x: number, y: number) => 255 * Math.min(1, Math.hypot(x - 0.5, y - 0.5) * 2),
  /** A deep disk on an untouched white sheet: most of the image cuts nothing. */
  diskOnWhite: (x: number, y: number) => (Math.hypot(x - 0.5, y - 0.5) < 0.3 ? 0 : 255),
};

function reliefDoc(shape: keyof typeof SHAPES): { doc: CADDocument; img: RasterImageEntity } {
  const doc = new CADDocument({ width: 120, height: 120 });
  doc.stockThickness = 10;
  const img = doc.add(new RasterImageEntity(shapedImage(SHAPES[shape]), { x: 10, y: 10 }, 50, 50, 0));
  return { doc, img };
}

const finishOp = (img: RasterImageEntity, over: Partial<CAMOperation> = {}): CAMOperation => ({
  id: "f",
  name: "finish",
  type: "engrave",
  entityIds: [img.id],
  side: "outside",
  toolType: "ball-nose",
  toolNumber: 1,
  diameter: 3,
  feedrate: 1500,
  plungeRate: 300,
  spindleSpeed: 18000,
  safeZ: 5,
  depth: -4,
  stepdown: 1,
  stepover: 0.4,
  rasterLineInterval: 0.5,
  rasterDotPitch: 0.5,
  ...over,
});

const roughOp = (img: RasterImageEntity, over: Partial<CAMOperation> = {}): CAMOperation => ({
  id: "r",
  name: "rough",
  type: "relief-rough",
  entityIds: [img.id],
  side: "outside",
  toolType: "end-mill",
  toolNumber: 1,
  diameter: 4,
  feedrate: 1500,
  plungeRate: 300,
  spindleSpeed: 18000,
  safeZ: 5,
  depth: -4,
  stepdown: 1,
  stepover: 0.5,
  finishAllowance: 0.5,
  ...over,
});

/** The program the op card would have posted had it not taken the shortcut. */
const post = (op: CAMOperation, doc: CADDocument): string =>
  generateGCode([op], doc, { postProcessor: "grbl" });
const programSeconds = (op: CAMOperation, doc: CADDocument): number =>
  estimateGCodeTime(post(op, doc)).seconds;
const analytic = (op: CAMOperation, doc: CADDocument): number => {
  const s = reliefEstimateSeconds(op, doc);
  if (s === null) throw new Error("expected an analytic relief estimate");
  return s;
};
/** analytic ÷ program: below 1 the card is too short, above 1 it is too long. */
const ratio = (op: CAMOperation, doc: CADDocument): number =>
  analytic(op, doc) / programSeconds(op, doc);

/**
 * Where a program's time goes, by kind of move. Mirrors the linear-move
 * arithmetic of `estimateGCodeTime` (the relief programs hold no arcs), and is
 * checked against it below rather than trusted.
 */
function timeByKind(gcode: string, plungeRate: number) {
  const out = { plunge: 0, cut: 0, rapid: 0 };
  let x = 0;
  let y = 0;
  let z = 0;
  let feed = 0;
  let motion = -1;
  for (const raw of gcode.split("\n")) {
    const w = wordMap(raw);
    if (w.size === 0) continue;
    if (w.has("G")) {
      const g = w.get("G") as number;
      if (g === 0 || g === 1) motion = g;
    }
    if (w.has("F")) feed = w.get("F") as number;
    if (!(w.has("X") || w.has("Y") || w.has("Z"))) continue;
    const nx = w.get("X") ?? x;
    const ny = w.get("Y") ?? y;
    const nz = w.get("Z") ?? z;
    const d = Math.hypot(nx - x, ny - y, nz - z);
    if (motion === 0) out.rapid += (d / DEFAULT_RAPID_RATE) * 60;
    else if (feed === plungeRate) out.plunge += (d / feed) * 60;
    else out.cut += (d / feed) * 60;
    x = nx;
    y = ny;
    z = nz;
  }
  return out;
}

// --- 1. where the formula is right ---------------------------------------------

/**
 * Measured across the table below: every row is a little SHORT, by 1.2% to 3.3%
 * (worst: rows 1mm apart). The program's path follows Z, so it is longer than the
 * row it rides, and each pass starts with a plunge. Five percent is a stated
 * tolerance with room for a retuned ramp or rapid, not a number fitted to pass.
 */
const NOMINAL_TOLERANCE = 0.05;

describe("finish relief, full depth over the whole image: the formula IS the program", () => {
  // Each row changes ONE input from the base op, so a formula that reads that
  // input differently from the generator fails on exactly that row. (Built to be
  // perturbed: the suite's other relief tests only ever assert freshly built state.)
  const cases: [string, keyof typeof SHAPES, Partial<CAMOperation>][] = [
    ["base: 4 passes, 0.5mm rows", "solid", {}],
    ["a ramp instead of a solid", "ramp", {}],
    ["stepdown 2 → 2 passes", "solid", { stepdown: 2 }],
    ["stepdown 3 → ceil(4/3) = 2 passes", "solid", { stepdown: 3 }],
    ["stepdown 0 → one pass to full depth", "solid", { stepdown: 0 }],
    ["depth -6 → 6 passes", "solid", { depth: -6 }],
    ["rows 1mm apart", "solid", { rasterLineInterval: 1 }],
    ["feed 3000", "solid", { feedrate: 3000 }],
  ];
  test.each(cases)("%s", (_name, shape, over) => {
    const { doc, img } = reliefDoc(shape);
    const op = finishOp(img, over);
    expect(Math.abs(ratio(op, doc) - 1)).toBeLessThan(NOMINAL_TOLERANCE);
  });

  test("the attribution helper agrees with the estimator it mirrors", () => {
    const { doc, img } = reliefDoc("solid");
    const op = finishOp(img);
    const gcode = post(op, doc);
    const k = timeByKind(gcode, op.plungeRate);
    expect(k.plunge + k.cut + k.rapid).toBeCloseTo(estimateGCodeTime(gcode).seconds, 6);
  });
});

// --- relief-rough ---------------------------------------------------------------

describe("relief-rough on a solid: KNOWN DIVERGENCE, the formula is short", () => {
  test("every row of every pass is its own run, ramped in at plunge rate", () => {
    const { doc, img } = reliefDoc("solid");
    const op = roughOp(img);
    // Measured 0.78: 200 s analytic against 257 s. The program lifts and re-enters
    // for each row of each of the 4 planes, and ramps in at the plunge feed rate
    // (here 5× slower than the cut). The band says "short by a fifth, not by a
    // multiple"; it is not a target.
    const r = ratio(op, doc);
    expect(r).toBeGreaterThan(0.6);
    expect(r).toBeLessThan(0.95);
  });
});

// --- 3. the estimate never reads the image --------------------------------------

describe("KNOWN DIVERGENCE: the estimate never reads the image", () => {
  test("the same op on two images gets the same number — and programs 3× apart", () => {
    const solid = reliefDoc("solid");
    const sheet = reliefDoc("diskOnWhite");
    const a = analytic(finishOp(solid.img), solid.doc);
    const b = analytic(finishOp(sheet.img), sheet.doc);
    // Identical by construction: same size, same settings, no pixel consulted.
    expect(a).toBe(b);

    // Measured: 810 s vs 268 s. A white background cuts nothing, the formula
    // counts it as a full-depth pass.
    const solidProgram = programSeconds(finishOp(solid.img), solid.doc);
    const sheetProgram = programSeconds(finishOp(sheet.img), sheet.doc);
    expect(solidProgram / sheetProgram).toBeGreaterThan(2);
  });

  test("blank and shallow areas make the card LONGER than the program", () => {
    // Measured 2.99 and 1.79. The direction is the claim, which is why the tooltip
    // says "far longer or shorter" and not "a lower bound".
    const sheet = reliefDoc("diskOnWhite");
    expect(ratio(finishOp(sheet.img), sheet.doc)).toBeGreaterThan(2);
    const dome = reliefDoc("dome");
    expect(ratio(finishOp(dome.img), dome.doc)).toBeGreaterThan(1.4);
  });

  test("relief-rough is worse: it counts every plane as cutting every row end to end", () => {
    // Measured 3.25 on the disk on white and 7.14 on the dome (against 0.78 on a
    // solid, above). The program cuts a plane only where the surface is that deep,
    // so on a dome the deeper planes shrink to a small bowl; the formula does not
    // know the surface and charges each of them the whole image.
    const sheet = reliefDoc("diskOnWhite");
    expect(ratio(roughOp(sheet.img), sheet.doc)).toBeGreaterThan(2);
    const dome = reliefDoc("dome");
    expect(ratio(roughOp(dome.img), dome.doc)).toBeGreaterThan(3);
  });
});

// --- 2. the shipped example ------------------------------------------------------

describe("examples/relief-medallion.rcam", () => {
  function medallion(): { doc: CADDocument; rough: CAMOperation; finish: CAMOperation } {
    const file = JSON.parse(readFileSync("examples/relief-medallion.rcam", "utf8")) as RcamFile;
    const doc = new CADDocument({ width: 10, height: 10 });
    applyFile(doc, file);
    const rough = doc.operations.find((o) => o.type === "relief-rough");
    const finish = doc.operations.find((o) => o.type === "engrave");
    if (!rough || !finish) throw new Error("the example no longer holds a rough and a finish");
    return { doc, rough, finish };
  }

  test("the finish card is far shorter than its program (measured 2500 s vs 5012 s)", () => {
    const { doc, finish } = medallion();
    const r = ratio(finish, doc);
    // Measured 0.50. The band is wide on purpose: it has to survive the program
    // changing a little and still trip on the gap closing or doubling.
    expect(r).toBeGreaterThan(0.3);
    expect(r).toBeLessThan(0.7);
  });

  test("…because of plunges and retracts, which the formula has no term for", () => {
    const { doc, finish } = medallion();
    const k = timeByKind(post(finish, doc), finish.plungeRate);
    const total = k.plunge + k.cut + k.rapid;
    // Measured 67% (2402 s plunging + 945 s rapid of 5012 s).
    expect((k.plunge + k.rapid) / total).toBeGreaterThan(0.4);
    // The plunges alone are the largest single cost — the bit goes down from
    // safeZ at plunge rate at the start of every one of the 1300 runs.
    expect(k.plunge).toBeGreaterThan(k.rapid);
  });

  test("with the steep pass off, the same op IS within tolerance of the formula", () => {
    const { doc, finish } = medallion();
    expect(finish.reliefSteepPass).not.toBe(false); // the example ships with it on
    // The perturbation that isolates the cause: one flag, 7 runs instead of 1300.
    // Measured 2438 s program vs 2500 s analytic (2.5%).
    const unbroken = { ...finish, reliefSteepPass: false };
    expect(Math.abs(ratio(unbroken, doc) - 1)).toBeLessThan(NOMINAL_TOLERANCE);
  });

  test("the rough card is within 15% of its program — by two errors cancelling", () => {
    const { doc, rough } = medallion();
    // Measured 667 s vs 683 s. Not evidence the rough formula is sound (see the
    // solid above, and the shapes in the header of reliefEstimate.ts).
    expect(Math.abs(ratio(rough, doc) - 1)).toBeLessThan(0.15);

    // The cancelling: the formula assumes 667 s of cutting at the feed rate, and
    // the program cuts at the feed rate for 138 s of it (measured). What makes up
    // the rest is ramping in at plunge rate (246 s) and rapids (299 s) — the very
    // terms the formula leaves out, here exactly as large as the area it counts
    // that nothing cuts.
    const k = timeByKind(post(rough, doc), rough.plungeRate);
    expect(k.cut).toBeLessThan(0.4 * analytic(rough, doc));
    expect(k.plunge + k.rapid).toBeGreaterThan(0.5 * (k.plunge + k.cut + k.rapid));
  });
});

// --- the card: the real program when it is affordable (#400) --------------------

describe("the op card times the real program when the relief is small enough", () => {
  function medallion(): { doc: CADDocument; rough: CAMOperation; finish: CAMOperation } {
    const file = JSON.parse(readFileSync("examples/relief-medallion.rcam", "utf8")) as RcamFile;
    const doc = new CADDocument({ width: 10, height: 10 });
    applyFile(doc, file);
    const rough = doc.operations.find((o) => o.type === "relief-rough");
    const finish = doc.operations.find((o) => o.type === "engrave");
    if (!rough || !finish) throw new Error("the example no longer holds a rough and a finish");
    return { doc, rough, finish };
  }
  const exact = (op: CAMOperation, doc: CADDocument, opts: GCodeOptions = {}) =>
    estimateGCodeTime(generateGCode([op], doc, opts), { motion: opts.motion }).seconds;

  test("the medallion's finish card IS its program (was 2500 s on the card vs 5012 s)", () => {
    const { doc, finish } = medallion();
    expect(reliefRasterLengthMM(finish, doc)).toBeLessThanOrEqual(RELIEF_CARD_PROGRAM_BUDGET_MM);
    expect(reliefCardFormulaSeconds(finish, doc)).toBeNull();
    const card = estimateOpSeconds(finish, doc, {});
    expect(card).toBeCloseTo(exact(finish, doc), 6);
    // The gap the formula left: still there in the formula, gone from the card.
    expect(card / analytic(finish, doc)).toBeGreaterThan(1.6);
  });

  test("…and the rough card too", () => {
    const { doc, rough } = medallion();
    expect(estimateOpSeconds(rough, doc, {})).toBeCloseTo(exact(rough, doc), 6);
  });

  test("two reliefs of one size and settings now get different numbers", () => {
    const solid = reliefDoc("solid");
    const disk = reliefDoc("diskOnWhite");
    const a = estimateOpSeconds(finishOp(solid.img), solid.doc, {});
    const b = estimateOpSeconds(finishOp(disk.img), disk.doc, {});
    // The formula gives both the same number (see the KNOWN DIVERGENCE above).
    expect(a / b).toBeGreaterThan(1.5);
  });

  test("the card uses the machine's speeds, which the formula never read", () => {
    const { doc, finish } = medallion();
    // A slow machine: 50 mm/s² and a 1000 mm/min Z.
    const opts: GCodeOptions = { motion: { rapidXY: 5000, rapidZ: 1000, accel: 50 } };
    const slow = estimateOpSeconds(finish, doc, opts);
    expect(slow).toBeCloseTo(exact(finish, doc, opts), 6);
    expect(slow).toBeGreaterThan(estimateOpSeconds(finish, doc, {}));
  });

  test("past the budget the card keeps the formula, without posting anything", () => {
    const { doc } = reliefDoc("solid");
    const big = doc.add(new RasterImageEntity(shapedImage(SHAPES.solid), { x: 0, y: 0 }, 400, 400, 0));
    const op = finishOp(big);
    expect(reliefRasterLengthMM(op, doc)).toBeGreaterThan(RELIEF_CARD_PROGRAM_BUDGET_MM);
    const t0 = performance.now();
    expect(estimateOpSeconds(op, doc, {})).toBe(reliefEstimateSeconds(op, doc));
    expect(reliefCardFormulaSeconds(op, doc)).toBe(reliefEstimateSeconds(op, doc));
    // Posting this would take tens of seconds; the formula is arithmetic.
    expect(performance.now() - t0).toBeLessThan(500);
  });
});
