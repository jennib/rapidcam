/**
 * Golden output tripwire for the Stock-model refactor (Phase 1). Each generator
 * path is captured by a byte-hash of a representative program. Phase 1 routes the
 * CAM/preview/bounds code through `doc.stock` / `stockFootprint` instead of reading
 * `doc.canvas` / `doc.stockThickness` directly; because the stock fills the frame
 * at the origin, the output MUST stay byte-identical. If a hash changes here, a
 * refactor step altered behavior — stop and diff before touching the hash.
 *
 * The baselines have moved twice, both times for the product name in the
 * program's header comment and nothing else: RapidCAM -> rcam (2026-09-08),
 * and back to "; RapidCAM generated G-code - https://rapidcam.app" (2026-09-24).
 * Each was verified rather than assumed — putting the previous header back into
 * the current code reproduced all four previous hashes exactly, which proves
 * the change is confined to that one comment line and no motion moved. Do the
 * same before ever blessing a new hash here.
 *
 * `enclosure` moved a third time (2026-12-27), and that time the motion did: outlines
 * are offset to 0.0001 mm and no longer to 0.01 (cam/clip.ts). Setting CLIP_DECIMALS
 * back to 2 gave the previous hash, and the surface the two programs leave is the same.
 */
import { test, expect } from "vitest";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { CADDocument } from "../src/model/document";
import { CircleEntity, RectEntity } from "../src/model/entities";
import { generateGCode } from "../src/cam/gcode";
import { generateRotaryProgram } from "../src/cam/klein";
import { applyFile } from "../src/io/fileio";
import type { RcamFile } from "../src/io/fileio";
import type { CAMOperation } from "../src/cam/types";

const here = dirname(fileURLToPath(import.meta.url));
// The "; Estimated run time" header is a DERIVED comment (see timeEstimate.ts, its
// own tests). Strip it before hashing so these goldens keep guarding motion/structure
// only — an estimator tweak (e.g. a different rapid rate) must not trip a motion
// tripwire, and the pre-estimate baselines stay valid.
const stripEstimate = (g: string): string => g.replace(/^; Estimated run time:[^\n]*\n/m, "");
const sha = (s: string) => createHash("sha256").update(stripEstimate(s)).digest("hex");

function profileOp(
  id: string,
  entityIds: string[],
  opts: Partial<CAMOperation> = {},
): CAMOperation {
  return {
    id,
    name: id,
    type: "profile",
    side: "outside",
    entityIds,
    toolType: "end-mill",
    toolNumber: 1,
    diameter: 6,
    feedrate: 1000,
    plungeRate: 300,
    spindleSpeed: 18000,
    safeZ: 5,
    depth: -3,
    stepdown: 1.5,
    stepover: 0.4,
    ...opts,
  };
}

// Flat mill — the reference Enclosure Lid (pocket regions + tabbed/leaded profile).
function enclosureGcode(): string {
  const file = JSON.parse(
    readFileSync(join(here, "fixtures", "enclosure-lid.rcam"), "utf8"),
  ) as RcamFile;
  const doc = new CADDocument({ width: 10, height: 10 });
  applyFile(doc, file);
  // Pin the controller here rather than relying on the fixture: the post is
  // machine configuration now, so the tripwire must state which one it hashes.
  return generateGCode(doc.operations, doc, { postProcessor: "grbl" });
}

// Rotary wrap — the wrapped / inverse-time (G93) path.
function rotaryGcode(): string {
  const doc = new CADDocument({ width: 200, height: Math.PI * 100 });
  doc.machineKind = "mill-rotary";
  doc.rotary = { axisWord: "A", diameter: 100, wrapAxis: "y" };
  const c = doc.add(new CircleEntity({ x: 100, y: 80 }, 25));
  doc.operations = [profileOp("op1", [c.id], { depth: -4, stepdown: 2 })];
  // Pinned: these goldens guard motion, not the default controller (GRBL since 2026-12).
  return generateRotaryProgram(doc, { postProcessor: "linuxcnc" }).program;
}

// Non-default origin (center / center / bed) — exercises resolveOrigin's non-zero
// ox/oy branches and the stock thickness in zOffset, which the front-left-top
// goldens leave at 0. This is the doc that actually covers the resolveOrigin repoint.
function centerBedGcode(): string {
  const doc = new CADDocument({ width: 120, height: 90 });
  doc.stockThickness = 8;
  doc.origin = { x: "center", y: "center", z: "bed" };
  const c = doc.add(new CircleEntity({ x: 60, y: 45 }, 20));
  doc.operations = [profileOp("op1", [c.id], { side: "inside", depth: -8, stepdown: 4 })];
  // Pinned: these goldens guard motion, not the default controller (GRBL since 2026-12).
  return generateGCode(doc.operations, doc, { postProcessor: "linuxcnc" });
}

// Laser — the fixed-Z beam generator path.
function laserGcode(): string {
  const doc = new CADDocument({ width: 100, height: 80 });
  doc.machineKind = "laser";
  const r = doc.add(new RectEntity({ x: 10, y: 10 }, { x: 90, y: 70 }));
  doc.operations = [profileOp("op1", [r.id], { laserPower: 80, laserPasses: 2 })];
  return generateGCode(doc.operations, doc);
}

// Baseline captured 2026-07-08 before repointing any consumer at doc.stock.
// `rotary` re-baselined 2026-07-10: the rotary banner gained a gSender-parseable
// "Cylinder Dia:" token + a surface-zero note (klein.ts rotaryBanner). Banner-only
// change — the wrapped motion is unchanged; see the klein.test.ts token test.
// ALL re-baselined 2026-07-12 for two deliberate output changes:
//   1. comments are transliterated to ASCII (⌀→"dia ", ×→x, °→deg, …) via
//      toAsciiGcode — motion words were already ASCII, so rotary/laser/centerBed
//      differ in comments only;
//   2. tabbed passes re-issue the cutting feed after each tab lift/descend
//      (previously the lap silently continued at plungeRate) — this adds F words
//      to `enclosure`'s motion; the behavior is pinned by test/tab-feed.test.ts.
// `rotary` re-baselined 2026-08-01: the flat program's "; Stock:" header line
// now rounds its dimensions (gcode.ts/lasergcode.ts) instead of interpolating
// the raw float — a rotary job's wrapped dimension is Math.PI * diameter, which
// printed its full precision straight into this fixture's header
// ("314.15926535897933mm") before the fix. Comment-only change: motion is
// identical, confirmed by diffing the two programs before re-pinning.
// `rotary` and `centerBed` re-baselined 2026-08-09: a profile now enters a closed
// contour by spiralling down it instead of plunging axially at each stepdown
// (gcode.ts helicalDescent / helicalBore) — the entry pocket ops always had.
// Both fixtures profile a CIRCLE, so each `G1 Z<step> F<plunge>` became a rapid
// to just above the previous floor, a feed down to it, and one helical `G2 … Z`
// revolution; the flat lap after it is unchanged. Diffed both programs in full
// before re-pinning: nothing else moved, and the rotary wrap linearises the
// helical arc into X/A/Z the same way it does every other arc.
//
// `enclosure` was deliberately NOT re-baselined for the helical entry above and
// MUST NOT change for it: its profile op has an arc lead-in, which keeps the
// plunge (the lead is the entry), and its pocket op already helixed. That it
// still matched is the control proving that change was scoped to the entry it
// claimed.
// `enclosure` re-baselined 2026-09-03: an arc lead now swings to the WASTE side
// of the loop instead of always taking the left normal for an outside profile
// (offset.ts leadInGeo). Its lead-in used to rapid to Y95 — the finished part's
// own top edge, with the toolpath at Y98 — and cut a 3mm-deep bite out of the
// lid before the lap started. 30 lines differ and they are all this op's lead
// moves: the entry rapid mirrors across the toolpath (Y95 -> Y101) and the four
// quarter-turns flip G3 -> G2 with it. Diffed the two programs in full before
// re-pinning; the laps, the pocket, the tabs and every header are identical.
// Pinned by profileLeadSide.test.ts, which asserts the side rather than a hash.
// `rotary` and `centerBed` re-baselined 2026-12-23: a profile's ramp is only as
// long as its angle needs, where it used to be a whole lap (gcode.ts rampedCircle).
// Both programs diffed in full, old generator against new: each pass starts part
// way round and posts a part-turn `G2 ... Z` instead of a full one, and the run-time
// comment drops. The level laps are the same lines. `enclosure` (an arc lead-in
// keeps the plunge) and `laser` came out byte for byte identical: the controls.
// `enclosure` re-baselined 2026-12-25: stepping from one ring of a pocket to the next
// no longer lifts and ramps in again because of a rounding error at the outermost ring
// (clearing.ts HOP_END). 276 lines shorter: lifts and repeated laps. The other three
// did not move: the controls.
const GOLDEN = {
  enclosure: "8c45988c9f89413556f6e0e210ee00c3e159e2dad9e547d80bfb52dc3eea5225",
  rotary: "1f6b7a6af1ab9f58127ca35a65bbbf45da797367912b998766ca49bddce32728",
  laser: "f3e5f9507f27537af3aed24b87a86529e246937d36e48327912626e00a29c51a",
  centerBed: "d26b138009df8d74a2565cab32308ba4f629d74fe956677f1f95e1152c777ba5",
};

test("golden: flat-mill (Enclosure Lid) G-code is byte-stable", () => {
  expect(sha(enclosureGcode())).toBe(GOLDEN.enclosure);
});
test("golden: rotary wrap G-code is byte-stable", () => {
  expect(sha(rotaryGcode())).toBe(GOLDEN.rotary);
});
test("golden: laser G-code is byte-stable", () => {
  expect(sha(laserGcode())).toBe(GOLDEN.laser);
});
test("golden: center/bed-origin G-code is byte-stable", () => {
  expect(sha(centerBedGcode())).toBe(GOLDEN.centerBed);
});
