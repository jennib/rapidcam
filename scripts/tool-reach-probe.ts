/**
 * "Can this bit actually reach my model's detail?" — the question the dialog
 * cannot currently answer.
 *
 * The cusp readout says what finish a stepover gives. It says nothing about
 * whether the bit FITS: a ball-nose cannot enter a concavity tighter than its own
 * radius, so a ⌀6 in a model with 2 mm channels simply does not cut them, and
 * nothing in the app says so. The user finds out on the machine.
 *
 * The measurement already exists. `toolSweptFloor` is the morphological OPENING
 * of the depth field by the tool — erode by where the tip may go, dilate by what
 * the body swept — and rest machining already uses it to work out what one tool
 * left for another. The gap between the model and its own opening IS the
 * unreachable detail, for a single tool, with no new geometry.
 *
 * This probe measures it on shapes with a known answer, so the readout can be
 * designed against numbers rather than guesses.
 *
 * ## RESULT: the obvious metric does not work, and this file is why
 *
 * "Model minus its own opening, thresholded at the cusp" is NOT a reachability
 * measure. Measured, at a 0.3 mm stepover:
 *
 *     smooth dome   ⌀6  91.7% missed, worst 5.25mm
 *     smooth dome   ⌀1   7.8% missed, worst 2.73mm
 *     1mm channel   ⌀6   3.0% missed, worst 8.00mm
 *
 * A ⌀6 cuts a 20 mm dome perfectly well, so 91.7% is not a fact about the tool.
 * Two causes, both real:
 *
 * 1. **The cusp is the wrong threshold.** At a 0.3 mm stepover a ⌀6 leaves a
 *    3.75 µm cusp, so "worse than the cusp" degenerates into "differs at all",
 *    and an opening differs from its input almost everywhere by a little.
 * 2. **The silhouette rim dominates.** A heightfield puts the background at full
 *    depth, so every model has a vertical wall around its outline, and no ball
 *    can cut that inside corner. That belongs to the heightfield, not to the
 *    user's bit — and it is why even a ⌀1 reads 7.8% on a dome.
 *
 * `worstMM` discriminates where the fraction does not — a ⌀6 leaves the FULL
 * 8 mm of a 1 mm channel standing, which is exactly the fact worth telling
 * someone — but it is polluted by the same rim.
 *
 * So the machinery is right and the definition is not. A usable readout has to
 * exclude the model/background junction, which needs `Heightfield.coverage` —
 * import-time only, and deliberately not persisted with the pixels. That is the
 * real work, and it is not a five-minute readout.
 *
 * The baseline below encodes both facts and currently FAILS on purpose: it is
 * the specification the next attempt has to satisfy, not a broken test.
 *
 * Run: npx tsx scripts/tool-reach-probe.ts
 */
import { rasterField } from "../src/cam/rasterEngrave";
import { HEIGHTFIELD_WHITE_THRESHOLD } from "../src/cam/reliefEncoding";
import { cuspHeight } from "../src/cam/scallop";
import { stlHeightfield } from "../src/cam/stlHeightfield";
import { type ToolShape, toolSweptFloor } from "../src/cam/toolProfile";
import { parseSTL } from "../src/io/stlImport";
import { binarySTL, box, hemisphere } from "../test/stlFixtures";

const STEPOVER = 0.3;

/** A slab with a straight channel of the given width cut down into it. */
function channelled(widthMM: number): number[][] {
  const half = widthMM / 2;
  return [
    ...box(0, 0, 0, 40, 40, 2), // floor of the channel
    ...box(0, 0, 0, 20 - half, 40, 10), // left land
    ...box(20 + half, 0, 0, 40, 40, 10), // right land
  ];
}

interface Reach {
  /** Share of the model's cells where the tool leaves more than the cusp. */
  missed: number;
  /** The worst it leaves standing, mm. */
  worstMM: number;
}

/**
 * How much of this model the tool cannot reach.
 *
 * The threshold is the CUSP the pass already leaves — the tolerance the user
 * accepted when they chose the stepover — so "missed" means "worse than the
 * finish you asked for", not "different from the model", which every real tool
 * is everywhere.
 */
function reach(tris: number[][], tool: ToolShape): Reach {
  const hf = stlHeightfield(parseSTL(binarySTL(tris)), { up: "+Z", scale: 1, cellMM: 0.1 });
  const depth = hf.zMaxMM - hf.zMinMM;
  const data = new Float32Array(hf.gray.length);
  for (let i = 0; i < hf.gray.length; i++) data[i] = hf.gray[i] / 255;

  const params = {
    widthMM: hf.widthMM,
    heightMM: hf.heightMM,
    lineIntervalMM: STEPOVER,
    dotPitchMM: STEPOVER,
    tone: "encoded" as const,
    gamma: 1,
    whiteThreshold: HEIGHTFIELD_WHITE_THRESHOLD,
  };
  const model = rasterField({ width: hf.width, height: hf.height, data }, params);
  const floor = toolSweptFloor(model, tool, depth);

  const cusp = cuspHeight(tool, STEPOVER);
  const tol = Number.isFinite(cusp) && cusp > 0 ? cusp : 1e-3;
  let cells = 0;
  let missed = 0;
  let worst = 0;
  for (let r = 0; r < model.rows.length; r++) {
    const want = model.rows[r].levels;
    const got = floor.rows[r].levels;
    for (let c = 0; c < want.length; c++) {
      cells++;
      // Levels run 1 = full depth. The floor a tool leaves can only be SHALLOWER
      // than the model asked for, so the shortfall is want - got.
      const shortMM = (want[c] - got[c]) * depth;
      if (shortMM > tol) missed++;
      if (shortMM > worst) worst = shortMM;
    }
  }
  return { missed: cells > 0 ? missed / cells : 0, worstMM: worst };
}

const ball = (d: number): ToolShape => ({ diameter: d, toolType: "ball-nose" });

const shapes: [string, number[][]][] = [
  ["smooth dome (nothing tight)", hemisphere(10, 48, 96)],
  ["6mm channel", channelled(6)],
  ["3mm channel", channelled(3)],
  ["2mm channel", channelled(2)],
  ["1mm channel", channelled(1)],
];

console.log(`${"model".padEnd(30)} ${"tool".padStart(6)} ${"missed".padStart(8)} ${"worst".padStart(9)}`);
console.log("-".repeat(58));
for (const [name, tris] of shapes) {
  for (const d of [6, 3, 1]) {
    const r = reach(tris, ball(d));
    console.log(
      `${name.padEnd(30)} ${`⌀${d}`.padStart(6)} ` +
        `${`${(r.missed * 100).toFixed(1)}%`.padStart(8)} ${`${r.worstMM.toFixed(2)}mm`.padStart(9)}`,
    );
  }
}

// ---------------------------------------------------------------------------
// The specification, evaluated last so the evidence is on screen either way.
//
// This currently FAILS, on purpose. It is what a usable readout has to satisfy,
// and the numbers above are why the obvious metric does not.
// ---------------------------------------------------------------------------
const blocked = reach(channelled(2), ball(6));
const easy = reach(hemisphere(10, 48, 96), ball(1));
const fails: string[] = [];
if (blocked.missed < 0.02 || blocked.worstMM < 1)
  fails.push(
    `a ⌀6 in a 2mm channel must read as blocked, got ${(blocked.missed * 100).toFixed(1)}% / ` +
      `${blocked.worstMM.toFixed(2)}mm`,
  );
if (easy.missed > 0.02)
  fails.push(
    `a ⌀1 on a smooth dome must read as clean, got ${(easy.missed * 100).toFixed(1)}% missed — ` +
      `the rim of the silhouette and a micron-scale cusp threshold, not the bit`,
  );

console.log(`
${"=".repeat(58)}`);
if (fails.length === 0) {
  console.log("SPECIFICATION MET — this metric is usable as a readout.");
} else {
  console.log("SPECIFICATION NOT MET (expected — see the header):");
  for (const f of fails) console.log(`  - ${f}`);
  console.log(
    "\nThe machinery (toolSweptFloor) is right; the DEFINITION is not. A usable " +
      "readout must exclude the model/background junction, which needs coverage — " +
      "import-time only today.",
  );
  process.exitCode = 1;
}
