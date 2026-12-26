/**
 * Apollo pre-flight linter tests. Run with: npx vitest run test/lint.test.ts
 *
 * Two layers:
 *  - unit checks against hand-built LintContexts + minimal G-code snippets, one
 *    per predicate (each snippet trips exactly its own check);
 *  - a false-positive guard + end-to-end cases asserting real generateGCode
 *    output lints clean on a sane job and flags a deliberately-broken one.
 */

import { test, expect } from "vitest";
import { lintGCode, buildLintContext, type LintContext } from "../src/cam/lint";
import { generateGCode } from "../src/cam/gcode";
import { type CAMOperation, DEFAULTS } from "../src/cam/types";
import { CADDocument } from "../src/model/document";
import {
  CircleEntity,
  type Entity,
  PolylineEntity,
  RasterImageEntity,
  RectEntity,
} from "../src/model/entities";
import { registerEmbeddedImage } from "../src/core/imageManager";

// A 100 × 80mm stock, top-origin: X/Y envelope [0,100]×[0,80], Z top 0, bottom −10.
const CTX: LintContext = {
  bounds: { xMin: 0, xMax: 100, yMin: 0, yMax: 80 },
  zTop: 0,
  zBottom: -10,
  machineKind: "mill",
};

const codes = (g: string, ctx = CTX) => lintGCode(g, ctx).map((f) => f.code);

// --- rapid through stock -----------------------------------------------------
test("rapid through stock: G0 XY below the surface is an error", () => {
  const g = ["G0 Z5", "G1 Z-3 F300", "G0 X10 Y10", "G0 Z5"].join("\n");
  //                       ^ still at Z-3 when the next line rapids in XY
  const f = lintGCode(g, CTX).find((x) => x.code === "rapid-through-stock");
  expect(f?.severity).toBe("error");
});

test("rapid through stock: a proper retract-first sequence is clean", () => {
  const g = ["G0 Z5", "G1 Z-3 F300", "G0 Z5", "G0 X10 Y10"].join("\n");
  expect(codes(g)).not.toContain("rapid-through-stock");
});

// --- out of bounds -----------------------------------------------------------
// A cut (below-surface) move off the stock is the hazard; a safe-Z rapid off the
// work (park/end position) is legitimate and must NOT be flagged.
test("out of bounds: a cut past the stock edge is an error", () => {
  const g = ["G0 Z5", "G0 X120 Y10", "G1 Z-3 F300"].join("\n"); // plunge at X120 > xMax 100
  const f = lintGCode(g, CTX).find((x) => x.code === "out-of-bounds");
  expect(f?.severity).toBe("error");
});

test("out of bounds: negative excursion caught too", () => {
  const g = ["G0 Z5", "G0 X-5 Y10", "G1 Z-3 F300"].join("\n");
  expect(codes(g)).toContain("out-of-bounds");
});

test("out of bounds: a cut on the edge is within tolerance", () => {
  const g = ["G0 Z5", "G0 X100 Y80", "G1 Z-3 F300"].join("\n");
  expect(codes(g)).not.toContain("out-of-bounds");
});

test("out of bounds: a safe-Z rapid off the work (park) is not flagged", () => {
  const g = ["G0 Z5", "G0 X-20 Y-20 ; park for tool change"].join("\n");
  expect(codes(g)).not.toContain("out-of-bounds");
});

// --- over deep ---------------------------------------------------------------
test("over-deep: cutting well below the stock bottom warns", () => {
  const g = ["G0 Z5", "G0 X10 Y10", "G1 Z-12 F300"].join("\n"); // bottom is −10, 2mm past
  const f = lintGCode(g, CTX).find((x) => x.code === "over-deep");
  expect(f?.severity).toBe("warning");
});

test("over-deep: a normal through-cut overshoot (<1mm) stays quiet", () => {
  const g = ["G0 Z5", "G0 X10 Y10", "G1 Z-10.5 F300"].join("\n"); // 0.5mm onto the spoilboard
  expect(codes(g)).not.toContain("over-deep");
});

// --- fast plunge -------------------------------------------------------------
test("fast plunge: a straight plunge at/above cutting feed warns", () => {
  const g = [
    "G0 Z5",
    "G0 X10 Y10",
    "G1 X20 Y10 F1000", // establish the cutting feed
    "G0 Z5",
    "G0 X30 Y30",
    "G1 Z-3 F1200", // plunge faster than cutting → warn
  ].join("\n");
  const f = lintGCode(g, CTX).find((x) => x.code === "fast-plunge");
  expect(f?.severity).toBe("warning");
});

test("fast plunge: a slow plunge below cutting feed is clean", () => {
  const g = [
    "G0 Z5",
    "G0 X10 Y10",
    "G1 X20 Y10 F1000",
    "G0 Z5",
    "G0 X30 Y30",
    "G1 Z-3 F300", // proper plunge rate
  ].join("\n");
  expect(codes(g)).not.toContain("fast-plunge");
});

test("fast plunge: a ramp entry (lateral + Z at feed) is not flagged", () => {
  const g = [
    "G0 Z5",
    "G0 X10 Y10",
    "G1 X20 Y10 F1000",
    "G0 Z5",
    "G0 X30 Y30",
    "G1 X40 Y30 Z-3 F1000", // ramps down while moving laterally — intentional
  ].join("\n");
  expect(codes(g)).not.toContain("fast-plunge");
});

test("fast plunge: a plunge is compared with its OWN toolpath's feed, not the one before", () => {
  // Benchmark job 6: names engraved at F800, then the outline plunging at F1100
  // and cutting at F2190. Nothing is wrong, and the export asked "Export anyway?".
  const g = [
    `; --- Engrave "Part names"  T3 V-Bit`,
    "G0 X10 Y10",
    "G1 Z-0.4 F200",
    "G1 X20 Y10 F800",
    "G0 Z5",
    `; --- Profile (outside) "Outline"  T9 End Mill`,
    "G0 X30 Y30",
    "G1 Z-3 F1100",
    "G1 X60 Y30 F2190",
  ].join("\n");
  expect(codes(g)).not.toContain("fast-plunge");
});

test("fast plunge: a toolpath's first plunge is checked too, though its cut comes after it", () => {
  const g = [
    `; --- Pocket "Slow cut"  T9 End Mill`,
    "G0 X30 Y30",
    "G1 Z-3 F1100",
    "G1 X60 Y30 F600",
  ].join("\n");
  const f = lintGCode(g, CTX).find((x) => x.code === "fast-plunge");
  expect(f?.line).toBe(3);
  expect(f?.params?.opName).toBe("Slow cut");
});

test("fast plunge: two toolpaths of one name are still two toolpaths", () => {
  const g = [
    `; --- Profile "Outline"  T3 End Mill`,
    "G0 X10 Y10",
    "G1 Z-1 F200",
    "G1 X20 Y10 F2190",
    "G0 Z5",
    `; --- Profile "Outline"  T9 End Mill`,
    "G0 X30 Y30",
    "G1 Z-3 F1100",
    "G1 X60 Y30 F600", // slower than its plunge; the F2190 above is not its feed
    "G0 Z5",
  ].join("\n");
  const f = lintGCode(g, CTX).find((x) => x.code === "fast-plunge");
  expect(f?.line).toBe(8);
  expect(codes(g.replace("F600", "F2000"))).not.toContain("fast-plunge");
});

test("fast plunge: one slow stretch is not the toolpath's cutting feed", () => {
  const g = [
    `; --- Profile "Outline"  T9 End Mill`,
    "G0 X30 Y30",
    "G1 Z-3 F1100",
    "G1 X60 Y30 F2190",
    "G1 X61 Y31 F700", // eased round a corner
  ].join("\n");
  expect(codes(g)).not.toContain("fast-plunge");
});

test("fast plunge: a cut that is all arcs has a cutting feed too", () => {
  const g = [`; --- Profile "Hole"  T9 End Mill`, "G0 X30 Y30", "G1 Z-3 F1100", "G2 X30 Y30 I5 J0 F600"].join("\n");
  expect(codes(g)).toContain("fast-plunge");
});

test("fast plunge: coming down to the stock's top cuts nothing", () => {
  // The way into a ramp: straight down to the surface, then sideways and down.
  const g = [
    `; --- Profile "Outline"  T9 End Mill`,
    "G0 X30 Y30",
    "G0 Z0.5",
    "G1 Z0 F1100",
    "G1 X40 Y30 Z-3 F900",
    "G1 X60 Y30 F900",
  ].join("\n");
  expect(codes(g)).not.toContain("fast-plunge");
  expect(codes(g.replace("G1 Z0 F1100", "G1 Z-0.5 F1100"))).toContain("fast-plunge");
});

// --- missing tool change -----------------------------------------------------
test("missing tool change: manual marker with commented pause warns", () => {
  const g = [
    "; *** Manual tool change to T2 (⌀3mm) ***",
    "; M0 ; uncomment to pause for manual tool change",
    "M3 S18000",
  ].join("\n");
  const f = lintGCode(g, CTX).find((x) => x.code === "missing-tool-change");
  expect(f?.severity).toBe("warning");
});

test("missing tool change: an active M0 clears the warning", () => {
  const g = [
    "; *** Manual tool change to T2 (⌀3mm) ***",
    "M0 ; pause for manual tool change",
    "M3 S18000",
  ].join("\n");
  expect(codes(g)).not.toContain("missing-tool-change");
});

// --- laser scoping -----------------------------------------------------------
test("laser: Z-based checks are skipped, bounds still apply", () => {
  const laserCtx: LintContext = { ...CTX, machineKind: "laser" };
  const g = ["G0 X120 Y10", "G1 Z-99"].join("\n"); // OOB + a nonsense Z
  const found = codes(g, laserCtx);
  expect(found).toContain("out-of-bounds");
  expect(found).not.toContain("over-deep");
});

// --- false-positive guard: real generated output ----------------------------
function docWith(op: Partial<CAMOperation>): { doc: CADDocument; op: CAMOperation } {
  const doc = new CADDocument({ width: 100, height: 80 });
  doc.stockThickness = 10;
  const rect = doc.add(new RectEntity({ x: 20, y: 20 }, { x: 80, y: 60 }));
  doc.add(new CircleEntity({ x: 50, y: 40 }, 15));
  const base: CAMOperation = {
    id: "op1",
    name: "profile",
    type: "profile",
    entityIds: [rect.id],
    side: "outside",
    toolNumber: 1,
    toolType: "end-mill",
    diameter: 6,
    feedrate: 1000,
    plungeRate: 300,
    spindleSpeed: 18000,
    safeZ: 5,
    depth: -3,
    stepdown: 1.5,
    stepover: 0.4,
    ...op,
  } as CAMOperation;
  return { doc, op: base };
}

test("clean profile job produces no findings", () => {
  const { doc, op } = docWith({});
  const g = generateGCode([op], doc);
  expect(g).toMatch(/^G1 /m); // guard: there IS a toolpath to find fault with
  expect(lintGCode(g, buildLintContext(doc))).toEqual([]);
});

test("clean pocket job produces no findings", () => {
  const { doc, op } = docWith({ type: "pocket" });
  const g = generateGCode([op], doc);
  expect(g).toMatch(/^G1 /m); // guard: there IS a toolpath to find fault with
  expect(lintGCode(g, buildLintContext(doc))).toEqual([]);
});

test("end-to-end: a job deeper than the stock warns over-deep", () => {
  const { doc, op } = docWith({ depth: -15 }); // stock is 10mm thick
  const g = generateGCode([op], doc);
  const found = lintGCode(g, buildLintContext(doc)).map((f) => f.code);
  expect(found).toContain("over-deep");
});

test("an operation bound to no geometry warns empty-toolpath", () => {
  const { doc, op } = docWith({ entityIds: [] });
  doc.operations.push(op); // doc-level check reads doc.operations
  const g = generateGCode([op], doc);
  const found = lintGCode(g, buildLintContext(doc));
  const empty = found.find((f) => f.code === "empty-toolpath");
  expect(empty).toBeDefined();
  expect(empty?.severity).toBe("warning");
  expect(empty?.message).toContain("cut nothing");
});

test("a bound operation does not warn empty-toolpath", () => {
  const { doc, op } = docWith({}); // bound to the rect
  doc.operations.push(op);
  const g = generateGCode([op], doc);
  expect(lintGCode(g, buildLintContext(doc)).map((f) => f.code)).not.toContain("empty-toolpath");
});

test("buildLintContext maps a centered origin into emitted bounds", () => {
  const doc = new CADDocument({ width: 100, height: 80 });
  doc.origin = { x: "center", y: "center", z: "top" };
  const ctx = buildLintContext(doc);
  expect(ctx.bounds).toEqual({ xMin: -50, xMax: 50, yMin: -40, yMax: 40 });
});

// --- positioned StockRect (workholding phase 2) ------------------------------
// New Project centres the blank on a margin-padded sheet (stockRect off (0,0))
// so there's room to draw clamps that overhang it. resolveOrigin's ox/oy already
// fold stockRect.x/y in, but the bounds calc used to build the envelope from
// canvas (0,0) regardless — silently shifting the whole valid box by
// (-stockRect.x, -stockRect.y). On the New Project default (200×150 stock
// centred on a 300×250 sheet, so stockRect = {x:50,y:50,...}) that produced a
// false "outside the stock" error on the first export of a first project, while
// letting a real off-stock move through on the opposite edge.
test("buildLintContext anchors bounds to a POSITIONED stockRect, not canvas (0,0)", () => {
  const doc = new CADDocument({ width: 300, height: 250 });
  doc.origin = { x: "left", y: "front", z: "top" };
  doc.stockRect = { x: 50, y: 50, width: 200, height: 150 };
  const ctx = buildLintContext(doc);
  expect(ctx.bounds).toEqual({ xMin: 0, xMax: 200, yMin: 0, yMax: 150 });
});

test("out of bounds: a positioned stockRect doesn't false-flag a move inside the true stock", () => {
  const doc = new CADDocument({ width: 300, height: 250 });
  doc.origin = { x: "left", y: "front", z: "top" };
  doc.stockRect = { x: 50, y: 50, width: 200, height: 150 };
  const ctx = buildLintContext(doc);
  const g = ["G0 Z5", "G0 X22 Y103", "G1 Z-3 F300"].join("\n"); // comfortably inside 0-200 × 0-150
  expect(codes(g, ctx)).not.toContain("out-of-bounds");
});

test("out of bounds: a positioned stockRect still catches a move genuinely off the stock", () => {
  const doc = new CADDocument({ width: 300, height: 250 });
  doc.origin = { x: "left", y: "front", z: "top" };
  doc.stockRect = { x: 50, y: 50, width: 200, height: 150 };
  const ctx = buildLintContext(doc);
  const g = ["G0 Z5", "G0 X22 Y-3", "G1 Z-3 F300"].join("\n"); // 3mm past the true Y0 edge
  expect(codes(g, ctx)).toContain("out-of-bounds");
});

// --- G93 inverse-time feed (rotary combined moves) ---------------------------
test("fast plunge: G93 inverse-time moves aren't compared as if F were mm/min", () => {
  // Under G93 (cam/klein.ts, a rotary job with inverseTimeFeed) F is
  // 1/minutes-for-the-whole-move, not mm/min — a short pure-Z plunge naturally
  // gets a NUMERICALLY LARGER F than a long lateral move at the same true
  // surface feed, which the check (before it knew about G93) read as "plunging
  // at or above the cutting feed" on essentially every rotary job.
  const g = [
    "G93",
    "G0 Z5",
    "G0 X10 Y10",
    "G1 X73 A13.369 F15.873", // 63mm lateral move at surface feed 1000mm/min
    "G0 Z5",
    "G0 X30 Y30",
    "G1 Z-3 F37.5", // 8mm plunge at surface feed 300mm/min — but a LARGER inverse-time F
  ].join("\n");
  expect(codes(g)).not.toContain("fast-plunge");
});

test("fast plunge: a G94 plunge after a G93 block is compared normally again", () => {
  const g = [
    "G93",
    "G1 X73 A13.369 F15.873",
    "G94",
    "G0 Z5",
    "G0 X30 Y30",
    "G1 X40 Y30 F1000", // establishes an ordinary mm/min cutting feed
    "G0 Z5",
    "G0 X50 Y50",
    "G1 Z-3 F1200", // genuinely faster than the cutting feed — should still warn
  ].join("\n");
  expect(codes(g)).toContain("fast-plunge");
});

// --- word tokenisation -------------------------------------------------------
// The generator always writes spaces between words, so these cases only ever
// arise from hand-typed text — which the custom program start/end blocks
// (Machine Settings) inject verbatim into every program. A parser that reads
// them as one opaque token silently drops the coordinates, and the move then
// slips past every geometric check below.

test("run-together words: an off-stock cut is caught without spaces", () => {
  const g = ["G0Z5", "G0X120Y10", "G1Z-3F300"].join("\n"); // X120 > xMax 100
  expect(codes(g)).toContain("out-of-bounds");
});

test("run-together words: a partially spaced line is caught too", () => {
  const g = ["G0 Z5", "G0 X120Y10", "G1 Z-3 F300"].join("\n");
  expect(codes(g)).toContain("out-of-bounds");
});

test("run-together words: an over-deep cut is caught without spaces", () => {
  const g = ["G0 Z5", "G0 X10 Y10", "G1Z-15F300"].join("\n"); // zBottom −10
  expect(codes(g)).toContain("over-deep");
});

test("run-together words: a legitimate tight-packed program still lints clean", () => {
  // Positive control — the fix must not make every compact program noisy.
  const g = ["G0Z5", "G0X10Y10", "G1Z-3F300", "G1X50Y40F600", "G0Z5"].join("\n");
  expect(codes(g)).toEqual([]);
});

test("parenthetical comments are not read as motion", () => {
  // `(...)` is the other standard comment syntax. Scanning words without
  // stripping it would read this as a cut at X120, off the stock.
  const g = ["G0 Z5", "(rapid to X120 Y10 next time)", "G0 X10 Y10", "G1 Z-3 F300"].join("\n");
  expect(codes(g)).toEqual([]);
});

test("a space between a letter and its number is still one word", () => {
  const g = ["G0 Z5", "G0 X 120 Y 10", "G1 Z-3 F300"].join("\n");
  expect(codes(g)).toContain("out-of-bounds");
});

// --- G53 machine coordinates -------------------------------------------------
// G53 makes ONE line's coordinates raw machine position. Nothing in the program
// records where the work origin sits on the table, so those numbers cannot be
// compared against the stock envelope — doing so reported confident errors on
// the machine-coordinate retract and park blocks that the Machine Settings
// catalogue recommends, which is how a safety tool teaches people to ignore it.

test("G53: a machine-coordinate retract is not an out-of-bounds cut", () => {
  const g = ["G53 G0 Z-5", "G0 Z5", "G0 X10 Y10", "G1 Z-3 F300"].join("\n");
  expect(codes(g)).toEqual([]);
});

test("G53: a machine-coordinate park is neither out-of-bounds nor a rapid through stock", () => {
  const g = ["G0 Z5", "G0 X10 Y10", "G1 Z-3 F300", "G0 Z5", "G53 G0 Z-5", "G53 G0 X0 Y0"].join(
    "\n",
  );
  expect(codes(g)).toEqual([]);
});

test("G53 is non-modal: the very next line is judged in work coordinates again", () => {
  // Positive control — the exemption must not leak past its own line, or a real
  // off-stock cut after a G53 park would go unreported.
  const g = ["G53 G0 Z-5", "G0 X120 Y10", "G1 Z-3 F300"].join("\n"); // X120 > xMax 100
  expect(codes(g)).toContain("out-of-bounds");
});

test("G53 does not suppress an over-deep cut on a following line", () => {
  const g = ["G53 G0 Z-5", "G0 X10 Y10", "G1 Z-15 F300"].join("\n"); // zBottom −10
  expect(codes(g)).toContain("over-deep");
});

// A stock that does NOT straddle the work origin — the shape that exposed the
// position-leak below. The default CTX starts at X0 Y0, where an untracked
// position is coincidentally inside the envelope and hides the bug.
const OFFSET_CTX: LintContext = {
  bounds: { xMin: 20, xMax: 120, yMin: 20, yMax: 100 },
  zTop: 0,
  zBottom: -10,
  machineKind: "mill",
};

test("G53: machine coordinates do not leak into the next move's position", () => {
  // `G0 Z5` is innocent, but inherited a "before" Z of −5 from the G53 line and
  // so read as engaged in material at X0 Y0 — outside this stock.
  const g = ["G53 G0 Z-5", "G0 Z5", "G0 X30 Y30", "G1 Z-3 F300"].join("\n");
  expect(codes(g, OFFSET_CTX)).toEqual([]);
});

test("G53: a real off-stock cut after a machine-frame move is still caught", () => {
  // Positive control for the leak fix — suppressing the leak must not suppress
  // the check itself.
  const g = ["G53 G0 Z-5", "G0 Z5", "G0 X200 Y30", "G1 Z-3 F300"].join("\n");
  expect(codes(g, OFFSET_CTX)).toContain("out-of-bounds");
});

// --- relief rough/finish mismatch -------------------------------------------

/**
 * The guard for the drift the relief path warns about in its own doc comment:
 * roughing leaves its allowance relative to ITS depth, so if the finish op is
 * set deeper the finisher meets a wall of material rather than the allowance.
 */
function reliefPair(over: Partial<CAMOperation> = {}): CADDocument {
  const doc = new CADDocument({ width: 100, height: 80 });
  const img = doc.add(new RasterImageEntity("img-x", { x: 10, y: 10 }, 40, 40, 0));
  const base: CAMOperation = {
    id: "r",
    name: "Rough",
    type: "relief-rough",
    entityIds: [img.id],
    side: "outside",
    toolType: "end-mill",
    toolNumber: 1,
    diameter: 6,
    feedrate: 1500,
    plungeRate: 300,
    spindleSpeed: 18000,
    safeZ: 5,
    depth: -8,
    stepdown: 2,
    stepover: 0.4,
    finishAllowance: 0.5,
  };
  doc.operations.push(base, {
    ...base,
    id: "f",
    name: "Finish",
    type: "engrave",
    toolType: "ball-nose",
    diameter: 3,
    ...over,
  });
  return doc;
}

test("relief mismatch: a finish pass deeper than its roughing pass is flagged", () => {
  const doc = reliefPair({ depth: -12 });
  const f = lintGCode("G0 Z5", buildLintContext(doc)).find(
    (x) => x.code === "relief-pass-mismatch",
  );
  expect(f?.severity).toBe("warning");
  expect(f?.message).toContain("8mm");
  expect(f?.message).toContain("12mm");
  expect(f?.entityIds?.length).toBe(1);
});

test("relief mismatch: disagreeing about Invert carves the image and its negative", () => {
  const doc = reliefPair({ rasterInvert: true });
  const f = lintGCode("G0 Z5", buildLintContext(doc)).find(
    (x) => x.code === "relief-pass-mismatch",
  );
  expect(f?.message).toContain("Invert");
});

// --- relief stepover wider than the bit --------------------------------------

test("relief stepover: rows wider than the cutter leave uncut stripes", () => {
  // ⌀3 ball, rows 4mm apart: the passes never meet, so what stands between them
  // is not a cusp but full-height stock — a program that looks entirely normal.
  const doc = reliefPair({ rasterLineInterval: 4 });
  const f = lintGCode("G0 Z5", buildLintContext(doc)).find((x) => x.code === "relief-stepover-gap");
  expect(f?.severity).toBe("warning");
  expect(f?.message).toContain("never touch");
  expect(f?.entityIds?.length).toBe(1);
});

test("relief stepover: a stepover inside the bit lints clean (positive control)", () => {
  // 0.3mm on the same ⌀3 bit. Without this the test above would pass on a rule
  // that fires for every relief op.
  const doc = reliefPair({ rasterLineInterval: 0.3 });
  expect(lintGCode("G0 Z5", buildLintContext(doc)).map((x) => x.code)).not.toContain(
    "relief-stepover-gap",
  );
});

test("relief stepover: a halftone is not measured against its bit's width", () => {
  // A halftone DERIVES its row pitch from the groove width and ignores this
  // field; grooves overlapping their neighbours is the printing mechanism.
  const doc = reliefPair({
    rasterLineInterval: 4,
    toolType: "v-bit",
    vAngle: 60,
    halftone: true,
  });
  expect(lintGCode("G0 Z5", buildLintContext(doc)).map((x) => x.code)).not.toContain(
    "relief-stepover-gap",
  );
});

test("relief mismatch: matched passes lint clean (positive control)", () => {
  // Same depth, same invert — the pairing and the check both ran, and found
  // nothing. Without this the two tests above would pass on a rule that fires
  // for every relief pair.
  const doc = reliefPair();
  expect(lintGCode("G0 Z5", buildLintContext(doc)).map((x) => x.code)).not.toContain(
    "relief-pass-mismatch",
  );
});

/**
 * Two ROUGHING passes on one image — the arrangement `restToolDiameter` invites.
 * The rest pass works out what the earlier tool left by opening the same field
 * with each tool, so a depth mismatch hands it two different surfaces to
 * subtract and it answers confidently and wrongly.
 */
function reliefRoughRest(over: Partial<CAMOperation> = {}): CADDocument {
  const doc = reliefPair();
  doc.operations.pop(); // drop the engrave; this is rough-against-rough
  const rough = doc.operations[0];
  doc.operations.push({
    ...rough,
    id: "rest",
    name: "Rest",
    diameter: 3,
    restToolDiameter: 6,
    ...over,
  });
  return doc;
}

test("relief mismatch: a REST pass at a different depth from its roughing pass is flagged", () => {
  const f = lintGCode("G0 Z5", buildLintContext(reliefRoughRest({ depth: -12 }))).find(
    (x) => x.code === "relief-pass-mismatch",
  );
  expect(f?.severity).toBe("warning");
  expect(f?.message).toContain("8mm");
  expect(f?.message).toContain("12mm");
  expect(f?.entityIds?.length).toBe(1);
});

test("relief mismatch: two roughing passes disagreeing about Invert are flagged", () => {
  const f = lintGCode("G0 Z5", buildLintContext(reliefRoughRest({ rasterInvert: true }))).find(
    (x) => x.code === "relief-pass-mismatch",
  );
  expect(f?.message).toContain("Invert");
});

test("relief mismatch: a correctly matched rest pass lints clean (positive control)", () => {
  // Without this, the two above pass just as well for a rule that fires on any
  // two relief-rough ops sharing an image — which is the normal arrangement.
  expect(lintGCode("G0 Z5", buildLintContext(reliefRoughRest())).map((x) => x.code)).not.toContain(
    "relief-pass-mismatch",
  );
});

test("relief mismatch: ops on DIFFERENT images are not paired", () => {
  const doc = reliefPair({ depth: -12 });
  doc.operations[1].entityIds = ["some-other-image"];
  expect(lintGCode("G0 Z5", buildLintContext(doc)).map((x) => x.code)).not.toContain(
    "relief-pass-mismatch",
  );
});

// --- relief axial engagement -------------------------------------------------

let engCounter = 0;
/** A doc with one ⌀3 ball-nose finish over a solid-black image, at the given stepdown. */
function finishDoc(stepdown: number): CADDocument {
  const id = `img-eng-${engCounter++}`;
  registerEmbeddedImage({
    id,
    name: id,
    width: 8,
    height: 8,
    data: btoa(String.fromCharCode(...new Array(64).fill(0))), // solid black → full depth
  });
  const doc = new CADDocument({ width: 100, height: 80 });
  const img = doc.add(new RasterImageEntity(id, { x: 10, y: 10 }, 40, 40, 0));
  doc.operations.push({
    id: "f",
    name: "Finish",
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
    depth: -8,
    stepdown,
    stepover: 0.4,
    rasterLineInterval: 0.3,
  });
  return doc;
}

test("relief engagement: a finish whose stepdown exceeds the bit's radius is flagged", () => {
  const f = lintGCode("G0 Z5", buildLintContext(finishDoc(8))).find(
    (x) => x.code === "relief-engagement",
  );
  expect(f?.severity).toBe("warning");
  expect(f?.message).toContain("8.0mm");
  expect(f?.message).toContain("radius");
});

test("relief engagement: a finish stepped within the bit's radius lints clean (positive control)", () => {
  expect(lintGCode("G0 Z5", buildLintContext(finishDoc(1))).map((x) => x.code)).not.toContain(
    "relief-engagement",
  );
});

// --- tool-number collisions --------------------------------------------------

/** Two profile ops on the same rect, so only the TOOL differs between them. */
function twoOpDoc(a: Partial<CAMOperation>, b: Partial<CAMOperation>): CADDocument {
  const doc = new CADDocument({ width: 100, height: 80 });
  doc.stockThickness = 10;
  const r = doc.add(new RectEntity({ x: 20, y: 20 }, { x: 60, y: 50 }));
  const base: CAMOperation = {
    id: "o1",
    name: "one",
    type: "profile",
    entityIds: [r.id],
    side: "outside",
    toolType: "end-mill",
    toolNumber: 1,
    diameter: 6,
    feedrate: 1000,
    plungeRate: 300,
    spindleSpeed: 18000,
    safeZ: 5,
    depth: -2,
    stepdown: 1,
    stepover: 0.4,
  };
  doc.operations = [
    { ...base, ...a },
    { ...base, id: "o2", name: "two", ...b },
  ];
  return doc;
}

const docCodes = (doc: CADDocument): string[] =>
  lintGCode(generateGCode(doc.operations, doc), buildLintContext(doc)).map((f) => f.code);

test("tool-number-collision: one T-number, two different cutters is an error", () => {
  const doc = twoOpDoc(
    { toolType: "end-mill", diameter: 6 },
    { toolType: "ball-nose", diameter: 6 },
  );
  expect(docCodes(doc)).toContain("tool-number-collision");

  // The relief default that shipped: same number, same diameter, different type.
  const finding = lintGCode(generateGCode(doc.operations, doc), buildLintContext(doc)).find(
    (f) => f.code === "tool-number-collision",
  );
  expect(finding?.severity).toBe("error");
  expect(finding?.message).toContain("T1");
});

test("tool-number-collision: a different DIAMETER on one number is caught too", () => {
  const doc = twoOpDoc({ diameter: 6 }, { diameter: 3 });
  expect(docCodes(doc)).toContain("tool-number-collision");
});

test("tool-number-collision: the cutter compared is the RESOLVED one, not the inline fallback", () => {
  // `toolId` wins over the inline fields at post time (resolveOpTool), and the
  // inline ones are only a fallback the file is free to leave stale. Comparing
  // them raw let a ⌀3 ball nose hide behind a ⌀6 end-mill fallback on the same
  // T-number: identical hashes, no finding, and the post emits the ball nose
  // with the roughing cutter still fitted. That is the exact failure this check
  // was written for, on the one path its docblock claims to cover.
  const doc = twoOpDoc({}, {});
  doc.tools = [
    {
      id: "t-bn3",
      name: "3mm Ball Nose",
      toolType: "ball-nose",
      diameter: 3,
      feedrate: 1000,
      plungeRate: 300,
      spindleSpeed: 18000,
      safeZ: 5,
    },
  ];
  doc.operations[1].toolId = "t-bn3";
  expect(docCodes(doc)).toContain("tool-number-collision");
});

test("tool-number-collision: two DISTINCT library tools of the same shape still collide", () => {
  // Two ⌀6 end mills are not one tool — different stickout, so different length
  // offsets under the same T-word. The shape hash cannot see that; the ids can.
  const doc = twoOpDoc({}, {});
  const mill = {
    name: "6mm End Mill",
    toolType: "end-mill" as const,
    diameter: 6,
    feedrate: 1000,
    plungeRate: 300,
    spindleSpeed: 18000,
    safeZ: 5,
  };
  doc.tools = [
    { ...mill, id: "t-a", name: "6mm End Mill (long)" },
    { ...mill, id: "t-b", name: "6mm End Mill (stub)" },
  ];
  doc.operations[0].toolId = "t-a";
  doc.operations[1].toolId = "t-b";
  expect(docCodes(doc)).toContain("tool-number-collision");
});

test("POSITIVE CONTROL: one library tool driving two ops on one number is normal, not a finding", () => {
  // Guards the id comparison above from firing on the arrangement it exists to
  // permit: one physical cutter, two passes, no tool change.
  const doc = twoOpDoc({}, {});
  doc.tools = [
    {
      id: "t-shared",
      name: "6mm End Mill",
      toolType: "end-mill",
      diameter: 6,
      feedrate: 1000,
      plungeRate: 300,
      spindleSpeed: 18000,
      safeZ: 5,
    },
  ];
  doc.operations[0].toolId = "t-shared";
  doc.operations[1].toolId = "t-shared";
  expect(docCodes(doc)).not.toContain("tool-number-collision");
});

test("POSITIVE CONTROL: two ops sharing one number AND one cutter is normal, not a finding", () => {
  // Without this the assertions above pass just as well for a check that fires
  // on every job with more than one operation.
  const doc = twoOpDoc({}, {});
  expect(docCodes(doc)).not.toContain("tool-number-collision");
  // ...and different cutters on different numbers is the correct arrangement.
  const ok = twoOpDoc({ toolNumber: 1, diameter: 6 }, { toolNumber: 2, diameter: 3 });
  expect(docCodes(ok)).not.toContain("tool-number-collision");
});

test("inlay: pocket depth + saw allowance deeper than stock warns", () => {
  const doc = new CADDocument({ width: 100, height: 80 });
  doc.stockThickness = 10;
  const rect = doc.add(new RectEntity({ x: 10, y: 10 }, { x: 40, y: 40 }));
  const op: CAMOperation = {
    id: "in1",
    name: "Inlay",
    type: "inlay",
    entityIds: [rect.id],
    side: "outside",
    toolType: "v-bit",
    vAngle: 90,
    toolNumber: 1,
    diameter: 12,
    feedrate: 1000,
    plungeRate: 300,
    spindleSpeed: 18000,
    safeZ: 5,
    depth: -8,
    stepdown: 1.5,
    stepover: 0.4,
    vStep: 1,
    pocketDepth: 8,
    glueGap: 0.5,
    sawAllowance: 4,
    inlayMargin: 10,
  };
  doc.operations.push(op);
  const g = generateGCode([op], doc);
  const found = lintGCode(g, buildLintContext(doc)).map((f) => f.code);
  expect(found).toContain("inlay-through-stock"); // 8 + 4 = 12 > 10
});

test("inlay: a sane fit is not flagged", () => {
  const doc = new CADDocument({ width: 100, height: 80 });
  doc.stockThickness = 10;
  const rect = doc.add(new RectEntity({ x: 10, y: 10 }, { x: 40, y: 40 }));
  const op: CAMOperation = {
    id: "in1",
    name: "Inlay",
    type: "inlay",
    entityIds: [rect.id],
    side: "outside",
    toolType: "v-bit",
    vAngle: 90,
    toolNumber: 1,
    diameter: 12,
    feedrate: 1000,
    plungeRate: 300,
    spindleSpeed: 18000,
    safeZ: 5,
    depth: -3,
    stepdown: 1.5,
    stepover: 0.4,
    vStep: 1,
    pocketDepth: 3,
    glueGap: 0.5,
    sawAllowance: 1,
    inlayMargin: 10,
  };
  doc.operations.push(op);
  const g = generateGCode([op], doc);
  const found = lintGCode(g, buildLintContext(doc)).map((f) => f.code);
  expect(found).not.toContain("inlay-through-stock");
});

// --- tab width vs tool diameter ---------------------------------------------
// The tool sweeps its radius into each end of the tab span, so a tab no wider
// than the cutter is machined clean away and nothing holds the part on the last
// pass. Everything downstream still reports tabs — see test/tabPreview.test.ts,
// which measures what is actually left standing.
function tabbedProfileDoc(diameter: number, tabWidth: number): CADDocument {
  const doc = new CADDocument({ width: 100, height: 80 });
  doc.stockThickness = 10;
  const rect = doc.add(new RectEntity({ x: 20, y: 20 }, { x: 80, y: 60 }));
  const op: CAMOperation = {
    id: "p1",
    name: "Profile 1",
    type: "profile",
    entityIds: [rect.id],
    side: "outside",
    toolType: "end-mill",
    toolNumber: 1,
    diameter,
    feedrate: 1000,
    plungeRate: 300,
    spindleSpeed: 18000,
    safeZ: 5,
    depth: -10,
    stepdown: 2,
    stepover: 0.4,
    tabs: { enabled: true, strategy: "count", count: 4, spacing: 0, width: tabWidth, height: 2 },
  };
  doc.operations.push(op);
  return doc;
}

const tabCodes = (doc: CADDocument) =>
  lintGCode(generateGCode(doc.operations, doc), buildLintContext(doc)).map((f) => f.code);

test("tabs: a tab no wider than the cutter leaves nothing standing and is an error", () => {
  const doc = tabbedProfileDoc(6, 4); // the app's old fixed default against its default tool
  const f = lintGCode(generateGCode(doc.operations, doc), buildLintContext(doc)).find(
    (x) => x.code === "tab-width-under-tool",
  );
  expect(f?.severity).toBe("error");
  expect(f?.message).toContain("10mm"); // names the width that would work
  expect(f?.entityIds).toEqual(doc.operations[0].entityIds); // highlights the profile
  // Equal to the tool is still nothing — the boundary is inclusive.
  expect(tabCodes(tabbedProfileDoc(6, 6))).toContain("tab-width-under-tool");
});

test("tabs: a tab wider than the cutter is not flagged", () => {
  expect(tabCodes(tabbedProfileDoc(6, 10))).not.toContain("tab-width-under-tool");
  // Positive control: the same job DOES lint (the check ran and cleared it),
  // rather than the whole linter having produced nothing.
  expect(tabCodes(tabbedProfileDoc(6, 4))).toContain("tab-width-under-tool");
});

test("tabs: the check reads the LIBRARY tool, not the op's stale inline diameter", () => {
  // A width that is fine for the ⌀3mm the op still carries inline, and useless
  // for the ⌀8mm cutter the library will actually load at emit time.
  const doc = tabbedProfileDoc(3, 6);
  doc.tools.push({
    id: "t-lib",
    name: "8mm flat",
    toolType: "end-mill",
    diameter: 8,
    feedrate: 1000,
    plungeRate: 300,
    spindleSpeed: 18000,
    safeZ: 5,
  });
  expect(tabCodes(doc)).not.toContain("tab-width-under-tool"); // inline ⌀3: fine
  doc.operations[0].toolId = "t-lib";
  expect(tabCodes(doc)).toContain("tab-width-under-tool"); // real ⌀8: nothing left
});

test("tabs: disabled tabs are never flagged", () => {
  const doc = tabbedProfileDoc(6, 4);
  doc.operations[0].tabs!.enabled = false;
  expect(tabCodes(doc)).not.toContain("tab-width-under-tool");
});

// --- relief deeper than the blank -------------------------------------------
// Carve depth is filled in from the model's own Z range at import; stock
// thickness keeps whatever the document was created with (10mm). Nothing
// compared them, and the preview hid it by rescaling the relief to fit — so a
// model taller than the blank looked like a fidelity problem instead of a
// program that drives the cutter into the spoilboard.

import { registerHeightfield } from "../src/core/imageManager";

const reliefDoc = (stockT: number, depth: number) => {
  const doc = new CADDocument({ width: 120, height: 80 });
  doc.stockThickness = stockT;
  const gray = new Uint8Array(64 * 64);
  for (let i = 0; i < gray.length; i++) gray[i] = i % 256;
  const id = registerHeightfield(`lint-hf-${stockT}-${depth}`, 64, 64, gray, { zRangeMM: depth });
  const img = doc.add(new RasterImageEntity(id, { x: 10, y: 10 }, 100, 50, 0));
  const op = {
    id: "rel",
    name: "Relief",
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
    depth: -depth,
    stepdown: depth,
    stepover: 0.4,
  } as unknown as Parameters<typeof generateGCode>[0][number];
  doc.operations.push(op);
  return { doc, op };
};

// These two are the file's only full relief G-code generation: a 64×64
// heightfield engrave is thousands of moves to emit and lint, and under parallel
// load it has exceeded the suite-wide 30s budget. Give it headroom, not a
// slower hang detector.
test("relief: a carve deeper than the stock is flagged", () => {
  const { doc, op } = reliefDoc(10, 19); // the reported case: 19mm model, 10mm blank
  const found = lintGCode(generateGCode([op], doc), buildLintContext(doc)).map((f) => f.code);
  expect(found).toContain("relief-through-stock");
}, 60_000);

test("relief: a carve that fits the stock is not flagged", () => {
  const { doc, op } = reliefDoc(25, 19);
  const found = lintGCode(generateGCode([op], doc), buildLintContext(doc)).map((f) => f.code);
  expect(found).not.toContain("relief-through-stock");
}, 60_000);

// --- a part flush with the stock edge ----------------------------------------
// The everyday job: the board is already the part's width, the origin is the
// stock corner and the part sits at X0. An OUTSIDE profile then runs the tool
// CENTRE a radius past the stock edge (its cutting edge exactly on the edge),
// and a lead-in starts further out still, in air. Pre-flight compared the centre
// against the stock and called that "N moves travel outside the stock", an
// ERROR, on a correct program. A part that genuinely hangs off the board must
// still be caught: its cut runs a whole cutter width or more past the edge.
function flushDoc(rectX0: number, op: Partial<CAMOperation> = {}) {
  const doc = new CADDocument({ width: 100, height: 80 });
  doc.stockThickness = 10;
  doc.origin = { x: "left", y: "front", z: "top" };
  const rect = doc.add(new RectEntity({ x: rectX0, y: 20 }, { x: rectX0 + 60, y: 80 }));
  const base = {
    id: "op1",
    name: "parts out",
    type: "profile",
    entityIds: [rect.id],
    side: "outside",
    toolNumber: 1,
    toolType: "end-mill",
    diameter: 3.175,
    feedrate: 1000,
    plungeRate: 300,
    spindleSpeed: 18000,
    safeZ: 5,
    depth: -3,
    stepdown: 1.5,
    stepover: 0.4,
    ...op,
  } as CAMOperation;
  doc.operations = [base];
  const g = generateGCode([base], doc);
  return { doc, g, found: codes(g, buildLintContext(doc)) };
}

test("out of bounds: an outside profile on a part flush with the stock edge is not flagged", () => {
  const { g, found } = flushDoc(0);
  // Control: the tool centre really does go past X0 — the case under test.
  expect(g).toMatch(/^G1 X-1\.5/m);
  expect(found).not.toContain("out-of-bounds");
});

test("out of bounds: the same flush profile with a lead-in is not flagged", () => {
  const { g, found } = flushDoc(0, {
    leadIn: { type: "linear", length: 2 },
    leadOut: { type: "arc", length: 2 },
  });
  // The part is flush with the BACK edge too; the lead starts beyond the radius there.
  expect(g).toMatch(/^G[0-3] .*Y8[3-9]/m);
  expect(found).not.toContain("out-of-bounds");
});

test("out of bounds: the allowance follows the LIBRARY tool, not a stale inline diameter", () => {
  // Inline diameter 1mm, but the op is bound to a 12mm tool: the generator cuts
  // with 12mm (centre 6mm out), so the allowance must be 6mm, not 0.5mm.
  const doc = new CADDocument({ width: 100, height: 80 });
  doc.stockThickness = 10;
  doc.origin = { x: "left", y: "front", z: "top" };
  doc.tools = [
    {
      id: "t12",
      toolType: "end-mill",
      diameter: 12,
      feedrate: 1000,
      plungeRate: 300,
      spindleSpeed: 18000,
      safeZ: 5,
    } as (typeof doc.tools)[number],
  ];
  const rect = doc.add(new RectEntity({ x: 0, y: 20 }, { x: 60, y: 60 }));
  const op = {
    id: "op1",
    name: "parts out",
    type: "profile",
    entityIds: [rect.id],
    side: "outside",
    toolNumber: 1,
    toolType: "end-mill",
    diameter: 1,
    toolId: "t12",
    feedrate: 1000,
    plungeRate: 300,
    spindleSpeed: 18000,
    safeZ: 5,
    depth: -3,
    stepdown: 1.5,
    stepover: 0.4,
  } as CAMOperation;
  doc.operations = [op];
  const g = generateGCode([op], doc);
  expect(g).toMatch(/^G1 X-6/m); // control: the 12mm tool is what was posted
  expect(codes(g, buildLintContext(doc))).not.toContain("out-of-bounds");
});

test("out of bounds: a part that hangs off the stock is still an error", () => {
  const { found } = flushDoc(-10); // 10mm of the part is past X0
  expect(found).toContain("out-of-bounds");
});

test("out of bounds: a part just over a radius past the edge is still caught", () => {
  // 2mm overhang with a 3.175mm tool: the centre runs 3.6mm out, past the 1.6mm allowance.
  const { found } = flushDoc(-2);
  expect(found).toContain("out-of-bounds");
});

/** One toolpath on one shape, posted and checked as the export does. */
function posted(shape: Entity, over: Partial<CAMOperation>, laser = false) {
  const doc = new CADDocument({ width: 200, height: 200 }, "mm");
  doc.stockThickness = 12;
  if (laser) doc.machineKind = "laser";
  const id = doc.add(shape).id;
  doc.operations.push({
    ...DEFAULTS,
    ...{ id: "o", name: "Job", type: "pocket", side: "outside", entityIds: [id] },
    ...{ diameter: 6, depth: -3, stepdown: 3, ...over },
  } as CAMOperation);
  const gcode = generateGCode(doc.operations, doc);
  return lintGCode(gcode, buildLintContext(doc)).filter((f) => f.opId === "o" || f.message.includes('"Job"'));
}

test("a toolpath that has a shape and still cuts nothing is named", () => {
  const open = [{ x: 40, y: 40 }, { x: 90, y: 40 }, { x: 70, y: 80 }];
  const found = posted(new PolylineEntity(open, false), {});
  expect(found.map((f) => f.code)).toEqual(["cuts-nothing"]);
  // A program is plain ASCII, so there the name is spelled another way.
  expect(posted(new PolylineEntity(open, false), { name: "Tasche für Ø8" })).toHaveLength(1);
  // Closed, it is a pocket like any other. A drilled hole cuts too, whatever cycle it uses.
  expect(posted(new PolylineEntity(open, true), {})).toEqual([]);
  expect(
    posted(new CircleEntity({ x: 50, y: 50 }, 3), { type: "drill", toolType: "drill" }).map((f) => f.code),
  ).not.toContain("cuts-nothing");
});

test("on a laser too: a cut-out profile needs a closed shape there", () => {
  const line = () => new PolylineEntity([{ x: 40, y: 40 }, { x: 90, y: 40 }], false);
  expect(posted(line(), { type: "profile" }, true).map((f) => f.code)).toEqual(["cuts-nothing"]);
  expect(posted(line(), { type: "engrave" }, true)).toEqual([]);
});

test("where another warning already says why, it is not said twice", () => {
  const found = posted(new CircleEntity({ x: 50, y: 50 }, 2), {});
  expect(found.length).toBeGreaterThan(0);
  expect(found.map((f) => f.code)).not.toContain("cuts-nothing");
});
