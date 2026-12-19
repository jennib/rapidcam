/**
 * Nominal cut time for a relief op WITHOUT generating its G-code: raster length
 * ÷ feed, from the image's size and the op's settings. It never reads a pixel.
 *
 * That is the whole trade, and it is not a small one. The per-op run-time
 * estimate (`estimateOpSeconds`) would otherwise generate the full program and
 * parse it, and for a relief that is the expensive thing (measured 2026-10-04,
 * Node on the dev machine: 62k cells → 130k lines in 0.34 s + 0.14 s to parse;
 * 250k cells → 504k lines in 1.3 s + 0.55 s, roughly linear in cells; and the
 * card's estimate would also have to ship the image pixels to the worker). So
 * this stays pixel-free — and the number is only right where the relief happens
 * to cut full depth over the whole image, in one unbroken raster:
 *
 *  - A smooth relief that does (a solid or a ramp, finish): within ~3% of the
 *    program, and a little short.
 *  - A relief with blank or shallow areas: LONGER than the program, up to ~3× —
 *    those areas are counted as cut (a dome 1.8×, a disk on a white background 3×).
 *  - A relief with steep walls: SHORTER, ~2× on relief-medallion. The steep pass
 *    leaves each steep cell to a contour, which splits the raster there; every
 *    piece plunges from safeZ at plunge rate and retracts, and none of that is
 *    in raster length ÷ feed. The medallion's finish is 1300 pieces, 1.9% of its
 *    cells steep, two thirds of its program's time in plunges and rapids. The
 *    same op with the steep pass off is 7 pieces and 2438 s against this
 *    function's 2500 s.
 *  - relief-rough: 0.8× on a solid, 3× on a disk on white, 7× on a dome. It
 *    charges every depth plane the whole image, where the program cuts a plane
 *    only where the surface is that deep; and it leaves out the ramp at plunge
 *    rate and the lift on every row of every plane. The medallion's 2% agreement
 *    is those two errors cancelling.
 *
 * `test/reliefEstimateVsProgram.test.ts` drives each of those numbers against the
 * real program; read it before "fixing" this formula, because no formula over
 * (image size, op settings) can know which of them applies. An accurate card
 * needs the image — see that test's header for what that would cost.
 *
 * So the op card uses this formula only for a relief too big to post on every
 * edit (`reliefCardFormulaSeconds`, below); anything smaller is timed from its
 * real program, like every other op. A card that does fall back says so in its
 * tooltip (`opItem.estimateTipRelief`); the export preview and a single-op
 * export both time the real posted program, so they are exact.
 *
 * Returns null when the op is not a mill relief (caller falls back to the full
 * program, which stays accurate for every other op type).
 */
import type { CADDocument } from "../model/document";
import { RasterImageEntity } from "../model/entities";
import { reliefSpacing } from "./halftone";
import { reliefImageIds } from "./reliefOps";
import { DEFAULTS, type CAMOperation } from "./types";

export function reliefEstimateSeconds(op: CAMOperation, doc: CADDocument): number | null {
  const lenMM = reliefRasterLengthMM(op, doc);
  if (lenMM === null) return null;
  return op.feedrate > 0 ? (lenMM / op.feedrate) * 60 : 0;
}

/**
 * How much scanning a relief op will do, in mm — the raster length, with no
 * reference to how fast it is run.
 *
 * Split from the time estimate because one caller needs the WORK and not the
 * duration: an import check has to decide whether dry-running this op is
 * affordable, and cut time is the wrong question there — halve the feedrate and
 * the relief takes twice as long to run while costing exactly the same to
 * generate. Deriving one from the other would also read a `feedrate: 0` file as
 * doing no work at all.
 *
 * Null for anything that is not a mill relief.
 */
export function reliefRasterLengthMM(op: CAMOperation, doc: CADDocument): number | null {
  // A laser's engrave-on-image is a raster, not a mill relief — the depth and
  // stepover this formula reads are meaningless there.
  if (doc.isLaser) return null;
  if (op.type !== "engrave" && op.type !== "relief-rough") return null;
  const imageId = reliefImageIds(op, doc)[0];
  if (imageId === undefined) return null;
  const ent = doc.entities.find((e) => e.id === imageId);
  if (!(ent instanceof RasterImageEntity)) return null;
  const maxDepth = Math.abs(op.depth);
  if (!(maxDepth > 0)) return 0;

  let passes: number;
  let rows: number;
  if (op.type === "relief-rough") {
    const allowance = Math.max(0, op.finishAllowance ?? 0);
    const stepdown = op.stepdown > 0 ? op.stepdown : maxDepth;
    const pitch = Math.max(0.05, (op.stepover > 0 ? op.stepover : DEFAULTS.stepover) * op.diameter);
    passes = Math.max(1, Math.ceil((maxDepth - allowance) / stepdown));
    rows = ent.heightMM / pitch;
  } else {
    // Finish (engrave on image). `reliefSpacing` resolves the halftone row pitch
    // too, so this stays right when the op is a V-carve halftone.
    const stepdown = op.stepdown > 0 ? op.stepdown : maxDepth;
    passes = Math.max(1, Math.ceil(maxDepth / stepdown));
    rows = ent.heightMM / reliefSpacing(op).lineInterval;
  }
  return rows * ent.widthMM * passes;
}

/**
 * Raster length up to which the op card posts a relief's real program to time it,
 * rather than quote the formula above (#400).
 *
 * The card runs on a debounce after every edit, in the G-code worker, and the
 * worker is the one an export waits behind, so this is a budget on that wait.
 * Measured 2026-12-19 in Node on the dev machine, generate + time: the medallion's
 * finish (100 m of raster) 0.7 s, a 300 mm photo at 0.5 mm rows (180 m) 2.7–3 s —
 * cost grows faster than the length (src/io/aiCheck.ts's dry-run budget measured
 * the same curve: 120 m 0.3 s, 220 m 0.8 s, 420 m 4 s). 120 m keeps the wait
 * near a second and takes in the shipped medallion with room to spare.
 *
 * Posting also means the estimate ships the image's pixels to the worker. That
 * was the other reason for the shortcut, and it has mostly gone: the base64 is
 * encoded once and cached (core/imageManager), so a 3000×3000 photo measured
 * 570 ms the first time — which autosave pays anyway — and 20 ms after.
 */
export const RELIEF_CARD_PROGRAM_BUDGET_MM = 120_000;

/**
 * The op card's shortcut: the formula's seconds for a mill relief past
 * {@link RELIEF_CARD_PROGRAM_BUDGET_MM}, and null for everything else — a smaller
 * relief included, which the caller times from its real program like any op.
 *
 * Every question "is this card a formula?" asks THIS function: the estimate
 * (`estimateOpSeconds`), whether its payload needs pixels
 * (`estimateNeedsImagePixels`) and which tooltip it carries. One answer, so a
 * card can never show the program's number under the formula's caveat, or post
 * a program without the pixels it reads.
 */
export function reliefCardFormulaSeconds(op: CAMOperation, doc: CADDocument): number | null {
  const lenMM = reliefRasterLengthMM(op, doc);
  if (lenMM === null || lenMM <= RELIEF_CARD_PROGRAM_BUDGET_MM) return null;
  return reliefEstimateSeconds(op, doc);
}
