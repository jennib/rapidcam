/**
 * Tufting G-code. The mill path (gcode.ts) and the laser path (lasergcode.ts)
 * both trace geometry with one head; a tufting gun also has to POINT the way
 * it travels, and on the machine this was built for its Y may only climb while
 * the needle is in the cloth. The planner (tufting/tuftPlan.ts) cuts the
 * drawing into runs that respect both; this file turns runs into a program:
 *
 *     G0 X.. Y.. A..      travel with the needle out, turning the gun on the way
 *     G1 Z<work>          needle into the cloth
 *     <gun on>, G4        start the gun, let it reach speed
 *     G1 X.. Y.. ...      stitch
 *     <gun off>
 *     G0 Z<clear>         needle out
 *
 * Standard G-code for grblHAL (or any controller with an A axis): G0/G1, G4
 * dwell in seconds, G93 inverse-time feed while a free-turning gun turns,
 * M0 to change yarn between toolpaths.
 */

import type { Vec2 } from "../core/vec2";
import { type CADDocument, stockFootprint } from "../model/document";
import { expandOpPatternTargets } from "./patternExpand";
import { insertTimeEstimateComment } from "./timeEstimate";
import { n, toAsciiGcode } from "./postprocessors/base";
import type { CAMOperation } from "./types";
import { DEFAULTS } from "./types";
import { tuftFillRegions, tuftFrame, tuftLinePaths } from "./tufting/tuftGeometry";
import { formatStops, gunOf, sanitizeTuftMachine, type TuftMachine } from "./tufting/tuftMachine";
import {
  clampRunToRisingY,
  emptyNotes,
  fillShapeRuns,
  orderRuns,
  pathRuns,
  type TuftRun,
} from "./tufting/tuftPlan";

export interface TuftGCodeOptions {
  /** The machine (Machine Settings). Unset = the defaults, so direct calls work without a profile. */
  machine?: Partial<TuftMachine>;
  /** Machine-wide custom lines injected after the setup block. */
  customStart?: string;
  /** Machine-wide custom lines injected before M30. */
  customEnd?: string;
}

/** One toolpath's share of the program: its runs in stitch order, machine mm. */
export interface TuftOpPlan {
  op: CAMOperation;
  runs: TuftRun[];
  /** What was skipped and why, for `; NOTE:` lines. */
  notes: string[];
}

/** Toolpath types a tufting machine stitches. */
export const isTuftOp = (op: CAMOperation): boolean =>
  op.type === "tuft-line" || op.type === "tuft-fill";

/** Row spacing a fill uses, mm — also the width a row of yarn is drawn at. */
export function tuftRowSpacing(op: Pick<CAMOperation, "tuftRowSpacing">): number {
  const s = op.tuftRowSpacing ?? DEFAULTS.tuftRowSpacing;
  return Number.isFinite(s) && s >= 0.5 ? s : DEFAULTS.tuftRowSpacing;
}

/**
 * The direction a fill's rows run in the DESIGN, degrees: 90 = up, 0 = across.
 * Mirroring reflects it for the machine (see planTuftOps); a vertical or
 * horizontal fill reads the same either way.
 */
export function tuftFillAngle(op: Pick<CAMOperation, "tuftFillAngle">): number {
  const a = op.tuftFillAngle ?? DEFAULTS.tuftFillAngle;
  return Number.isFinite(a) ? a : DEFAULTS.tuftFillAngle;
}

const end = (r: TuftRun): Vec2 => r.pts[r.pts.length - 1];

function nearestVertexDist(ring: Vec2[], p: Vec2): number {
  let d = Infinity;
  for (const v of ring) d = Math.min(d, Math.hypot(v.x - p.x, v.y - p.y));
  return d;
}

function mm(v: number): string {
  return `${n(v)}mm`;
}

/**
 * Plan every toolpath, in order, continuing from where the last one ended.
 * Shared by the generator and anything that needs to know where the gun goes
 * without reading the program back.
 */
export function planTuftOps(
  rawOps: CAMOperation[],
  doc: CADDocument,
  machine?: Partial<TuftMachine>,
): TuftOpPlan[] {
  const m = sanitizeTuftMachine(machine);
  const gun = gunOf(m);
  const frame = tuftFrame(doc, m);
  let pos: Vec2 = { x: 0, y: 0 };
  const plans: TuftOpPlan[] = [];

  for (const raw of rawOps) {
    const op = expandOpPatternTargets(raw, doc);
    const notes: string[] = [];
    let runs: TuftRun[] = [];
    const pn = emptyNotes();

    if (op.type === "tuft-line") {
      const { paths, notes: skipped } = tuftLinePaths(op, doc);
      notes.push(...skipped);
      const all: TuftRun[] = [];
      for (const p of paths) {
        all.push(...pathRuns({ pts: p.pts.map(frame.toMachine), closed: p.closed }, gun, pn));
      }
      runs = orderRuns(all, pos, gun);
    } else if (op.type === "tuft-fill") {
      const { regions, notes: skipped } = tuftFillRegions(op, doc);
      notes.push(...skipped);
      const spacing = tuftRowSpacing(op);
      const designAngle = tuftFillAngle(op);
      const angle = frame.mirrored ? 180 - designAngle : designAngle;
      const outline = op.tuftOutline !== false;
      let refused = false;
      const left = regions.map((r) => ({
        outer: r.outer.map(frame.toMachine),
        holes: r.holes.map((h) => h.map(frame.toMachine)),
      }));
      // Shape by shape, nearest first: outline it, then fill it.
      while (left.length > 0) {
        let k = 0;
        for (let i = 1; i < left.length; i++) {
          if (nearestVertexDist(left[i].outer, pos) < nearestVertexDist(left[k].outer, pos)) k = i;
        }
        const region = left.splice(k, 1)[0];
        const rings = [region.outer, ...region.holes];
        if (outline) {
          const ring = orderRuns(
            rings.flatMap((pts) => pathRuns({ pts, closed: true }, gun, pn)),
            pos,
            gun,
          );
          runs.push(...ring);
          if (ring.length > 0) pos = end(ring[ring.length - 1]);
        }
        const fill = fillShapeRuns(rings, spacing, angle, gun, pos);
        if (fill.refused) refused = true;
        runs.push(...fill.runs);
        if (fill.runs.length > 0) pos = end(fill.runs[fill.runs.length - 1]);
      }
      if (refused)
        notes.push(
          `rows running at ${n(designAngle)}deg can't be tufted — the gun can't face that way; ` +
            `change the fill direction`,
        );
    } else {
      notes.push(`${op.type} is not a tufting toolpath — skipped`);
    }

    if (pn.unreachableMM > 0)
      notes.push(
        `${mm(pn.unreachableMM)} of line runs in a direction the gun can't face — not tufted`,
      );
    if (m.yUpOnly) runs = runs.map(clampRunToRisingY);
    if (runs.length > 0) pos = end(runs[runs.length - 1]);
    plans.push({ op, runs, notes });
  }
  return plans;
}

/** Split a multi-line custom block into lines. */
function blockLines(block: string | undefined): string[] {
  if (!block?.trim()) return [];
  return block.replace(/\s+$/, "").split(/\r?\n/);
}

/**
 * How far a free-turning gun takes to finish a turn, mm. Turning across a
 * whole long segment would leave the gun pointing the old way for most of it,
 * so a turn is done over the first stretch of the segment and the rest runs
 * straight.
 */
export const TURN_SPAN = 2;

/** Turns smaller than this ride along without a stretch of their own, degrees. */
const SMALL_TURN = 0.5;

function emitRun(lines: string[], run: TuftRun, m: TuftMachine, feed: number): void {
  const gunOn = blockLines(m.gunOn);
  const gunOff = blockLines(m.gunOff);
  const s = run.pts[0];
  lines.push(`G0 X${n(s.x)} Y${n(s.y)} A${n(run.a[0])}`);
  lines.push(`G1 Z${n(m.workZ)} F${n(m.plungeFeed)}`);
  lines.push(...gunOn);
  if (gunOn.length > 0 && m.gunDelay > 0) lines.push(`G4 P${n(m.gunDelay)}`);

  if (m.turn === "stops") {
    for (let i = 1; i < run.pts.length; i++) {
      const p = run.pts[i];
      lines.push(`G1 X${n(p.x)} Y${n(p.y)}${i === 1 ? ` F${n(feed)}` : ""}`);
    }
  } else {
    // A free-turning gun turns while it stitches. Inverse time: each move is
    // given its own duration, so the turn neither slows the stitch nor depends
    // on how the controller counts degrees against millimetres.
    lines.push("G93");
    let held = run.a[0];
    for (let i = 0; i + 1 < run.pts.length; i++) {
      const a = run.pts[i];
      const b = run.pts[i + 1];
      const ai = run.a[i];
      const L = Math.hypot(b.x - a.x, b.y - a.y);
      const move = (to: Vec2, len: number): void => {
        lines.push(`G1 X${n(to.x)} Y${n(to.y)} A${n(ai)} F${n(feed / Math.max(len, 1e-6))}`);
      };
      if (Math.abs(ai - held) > SMALL_TURN && L > 2 * TURN_SPAN) {
        const f = TURN_SPAN / L;
        move({ x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f }, TURN_SPAN);
        move(b, L - TURN_SPAN);
      } else {
        move(b, L);
      }
      held = ai;
    }
    lines.push("G94");
  }

  lines.push(...gunOff);
  lines.push(`G0 Z${n(m.clearZ)}`);
}

function describeTurning(m: TuftMachine): string {
  return m.turn === "free"
    ? `turns freely from A${n(m.aMin)} to A${n(m.aMax)} while stitching, lifts to turn corners sharper than ${n(m.liftAngle)}deg`
    : `turns to A${formatStops(m.stops).replace(/, /g, ", A")} with the needle out`;
}

export function generateTuftGCode(
  rawOps: CAMOperation[],
  doc: CADDocument,
  opts: TuftGCodeOptions = {},
): string {
  if (rawOps.length === 0) return "; No toolpaths\nM30\n";
  const m = sanitizeTuftMachine(opts.machine);
  const plans = planTuftOps(rawOps, doc, m);
  const foot = stockFootprint(doc);

  const xLabel = { left: "Left", center: "Center", right: "Right" }[doc.origin.x];
  const yLabel = { front: "Front (bottom)", center: "Center", back: "Back (top)" }[doc.origin.y];
  const md = doc.metadata ?? {};
  const lines: string[] = ["; RapidCAM generated G-code - https://rapidcam.app"];
  if (md.job?.trim()) lines.push(`; Job: ${md.job.trim()}`);
  if (md.revision?.trim()) lines.push(`; Revision: ${md.revision.trim()}`);
  if (md.notes?.trim()) lines.push(`; Notes: ${md.notes.trim().replace(/\r?\n/g, " ")}`);
  lines.push(
    "; Tufting machine: X across, Y up, Z needle in/out, A gun angle",
    "; A0 = gun travels toward +X, A90 = up; + turns counter-clockwise seen from the gun side",
    `; Gun ${describeTurning(m)}`,
    ...(m.yUpOnly ? ["; Y only moves up while the needle is in the cloth"] : []),
    ...(m.mirror ? ["; Mirrored left-right: tufted from the back of the cloth"] : []),
    `; Needle in at Z${n(m.workZ)}, out at Z${n(m.clearZ)}`,
    `; ${rawOps.length} toolpath${rawOps.length !== 1 ? "s" : ""}`,
    `; WCS origin X: ${xLabel}  Y: ${yLabel}`,
    `; Frame: ${n(foot.width)} x ${n(foot.height)}mm`,
    "; Run time below leaves out the gun's turns",
    "G21 ; metric",
    "G90 ; absolute",
    "G94 ; feed per minute",
    "G17 ; XY plane",
  );
  const start = blockLines(opts.customStart);
  if (start.length > 0) lines.push("; --- custom start ---", ...start);
  lines.push(`G0 Z${n(m.clearZ)} ; needle out`, "");

  let stitched = false;
  for (const { op, runs, notes } of plans) {
    const kind =
      op.type === "tuft-fill"
        ? `Tuft fill  rows:${n(tuftRowSpacing(op))}mm at ${n(tuftFillAngle(op))}deg${op.tuftOutline === false ? "" : " + outline"}`
        : "Tuft line";
    lines.push(`; --- ${kind} "${op.name}"  feed:${op.feedrate}mm/min  runs:${runs.length} ---`);
    for (const note of notes) lines.push(`; NOTE: ${note}`);
    if (runs.length === 0) {
      lines.push("");
      continue;
    }
    // A toolpath is a yarn. The first is loaded before the program starts;
    // every later one stops for the operator to change it.
    if (stitched && op.tuftPause !== false) {
      const tc = doc.toolChangePosition;
      if (tc) lines.push(`G0 X${n(tc.x)} Y${n(tc.y)} ; yarn change position`);
      lines.push(`M0 ; change yarn for "${op.name}", then cycle start`);
    }
    for (const run of runs) emitRun(lines, run, m, Math.max(1, op.feedrate));
    stitched = true;
    lines.push("");
  }

  lines.push(...blockLines(m.gunOff));
  const ep = doc.endPosition;
  if (ep) lines.push(`G0 X${n(ep.x)} Y${n(ep.y)} ; return to end position`);
  const endLines = blockLines(opts.customEnd);
  if (endLines.length > 0) lines.push("; --- custom end ---", ...endLines);
  lines.push("M30 ; end program");
  // The motion settings describe the mill; a tufting gun is timed at its feeds
  // (see estimateOptsFromPrefs, which says the same for the op cards).
  insertTimeEstimateComment(lines, { motion: null });
  return toAsciiGcode(lines.join("\n"));
}
