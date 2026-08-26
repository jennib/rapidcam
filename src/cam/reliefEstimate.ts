/**
 * Ballpark cut time for a relief op WITHOUT generating its G-code.
 *
 * The per-op run-time estimate (`estimateOpSeconds`) generates the full program
 * and parses it, which for a relief is pathologically slow: a large photo at a
 * fine stepover posts hundreds of thousands of G1 lines, blocking the main
 * thread for tens of seconds on the op-list card. A relief's time is dominated
 * by one analytic quantity — raster distance ÷ feed — so this is the dialog's
 * own relief estimate, moved here so the op list and the dialog agree.
 *
 * Returns null when the op is not a mill relief (caller falls back to the full
 * program, which stays accurate for every other op type and for the export
 * preview, whose estimate still parses the real posted program).
 */
import type { CADDocument } from "../model/document";
import { RasterImageEntity } from "../model/entities";
import { reliefSpacing } from "./halftone";
import { reliefImageIds } from "./reliefOps";
import { DEFAULTS, type CAMOperation } from "./types";

export function reliefEstimateSeconds(op: CAMOperation, doc: CADDocument): number | null {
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
  const lenMM = rows * ent.widthMM * passes;
  return op.feedrate > 0 ? (lenMM / op.feedrate) * 60 : 0;
}
