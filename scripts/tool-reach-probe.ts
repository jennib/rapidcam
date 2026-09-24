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
 * ## RESULT: MEASURED AND REJECTED — the readout should not exist
 *
 * Two findings, and the second is the one that decides it.
 *
 * **The obvious metric does not work.** "Model minus its own opening, thresholded
 * at the cusp", at a 0.3 mm stepover:
 *
 *     smooth dome   d6  91.7% missed, worst 5.25mm
 *     smooth dome   d1   7.8% missed, worst 2.73mm
 *     1mm channel   d6   3.0% missed, worst 8.00mm
 *
 * A d6 cuts a 20 mm dome perfectly well, so 91.7% is not a fact about the tool.
 * The cusp is 3.75 um at that stepover, so "worse than the cusp" degenerates into
 * "differs at all"; and a heightfield puts the background at full depth, giving
 * every model a vertical rim no ball can cut into — which is why even a d1 reads
 * 7.8% on a dome. Excluding that rim needs `Heightfield.coverage`, which is
 * import-time only and deliberately not persisted.
 *
 * **But no CAM package answers this with a number.** Vectric answers it with the
 * 3-D preview; Fusion, PowerMill and Mastercam answer it with a stock model plus
 * a rest pass. The actionable output is a picture or a second toolpath, never a
 * percentage — and inventing a readout none of them has would be inventing a
 * convention this project's users do not know.
 *
 * **The shipped preview already answers it, exactly.** Measured through
 * `rasterizeStock` on a channel 8 mm deep, reporting the deepest cut it shows:
 *
 *     channel   d6      d3      d1
 *     6mm       4.75    8.00    7.99
 *     3mm       0.50    3.52    7.99
 *     2mm       0.19    0.43    7.99
 *     1mm       0.03    0.07    0.28
 *
 * Monotonic in both directions, and right at the edge — a d1 in a 1 mm channel
 * only grazes it. A user who previews a d6 on a 3 mm channel sees an uncut
 * channel, which is the whole answer, in the idiom every CAM user already has.
 *
 * So this file is the evidence for NOT building the readout. Kept rather than
 * deleted because the next person to want one should find the measurement, not
 * repeat it.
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

console.log(
  `${"model".padEnd(30)} ${"tool".padStart(6)} ${"missed".padStart(8)} ${"worst".padStart(9)}`,
);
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
// Why the numbers above are not a readout, restated where it is run.
// ---------------------------------------------------------------------------
console.log(`
${"=".repeat(58)}`);
console.log("REJECTED as a readout.");
console.log("  The fraction is dominated by the silhouette rim: a d1 reads 7.8% on a smooth");
console.log("  dome it cuts perfectly, because a heightfield puts the background at full");
console.log("  depth and no ball can cut that inside corner.");
console.log("  And no CAM package scores this as a number anyway - Vectric simulates it,");
console.log("  Fusion and PowerMill answer it with a stock model and a rest pass.");
console.log("  RapidCAM's own 3-D preview already shows a bit failing to reach: a d6 on a");
console.log("  3mm channel previews 0.50mm of an 8mm channel. That is the convention, and");
console.log("  it works. Look at the preview.");
