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
 *     G1 / G2 / G3 ...    stitch, curves as arcs where the gun can hold its angle
 *     <gun off>, G4       where the next run starts here (Machine Settings: "Turn
 *     G0 A..              in place"): stop the gun, turn it with the needle in,
 *     <gun on>, G4        start it again ("Stop the gun to turn")
 *     G1 / G2 / G3 ...    and carry on stitching
 *     <gun off>, G4       stop the gun, let it run down (Wait after gun off)
 *     G0 Z<clear>         needle out
 *
 * Standard G-code for grblHAL (or any controller with an A axis): G0/G1,
 * G2/G3 with I/J from the start point, G4 dwell in seconds, G93 inverse-time
 * feed while a free-turning gun turns, M0 (or T/M6, a machine setting) to
 * change yarn between toolpaths.
 */

import type { Vec2 } from "../core/vec2";
import { type FitMove, fitArcs } from "./arcfit";
import { type CADDocument, stockFootprint } from "../model/document";
import { expandOpPatternTargets } from "./patternExpand";
import { checkPatternExport, orderPatternOps } from "./patternPlan";
import { insertTimeEstimateComment } from "./timeEstimate";
import { keepCommentsOnOneLine, n, oneLine, toAsciiGcode } from "./postprocessors/base";
import type { CAMOperation } from "./types";
import { DEFAULTS } from "./types";
import { tuftFillRegions, tuftFrame, tuftLinePaths } from "./tufting/tuftGeometry";
import {
  flipA,
  formatStops,
  gunAlignedWith,
  gunOf,
  plannerFrame,
  sanitizeTuftMachine,
  type TuftMachine,
  turnBetween,
} from "./tufting/tuftMachine";
import {
  clampRunToRisingY,
  emptyNotes,
  fillShapeRuns,
  orderRuns,
  MAX_TURN_IN_PLACE,
  pathRuns,
  SIMPLIFY_TOLERANCE,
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
  const m = plannerFrame(sanitizeTuftMachine(machine));
  const gun = gunOf(m);
  const frame = tuftFrame(doc, m);
  let pos: Vec2 = { x: 0, y: 0 };
  const plans: TuftOpPlan[] = [];

  for (const op of orderPatternOps(rawOps.map(raw => expandOpPatternTargets(raw, doc)), doc)) {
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
      runs = orderRuns(all, pos, gun, { chains: keepChains(m) });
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
            { chains: keepChains(m) },
          );
          runs.push(...ring);
          if (ring.length > 0) pos = end(ring[ring.length - 1]);
        }
        const fill = fillShapeRuns(rings, spacing, angle, gun, pos, { link: m.pivotInCloth });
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

/**
 * Order runs that meet end to end as whole chains? For a gun that turns in
 * place, a chain is one plunge; for a stop gun, a curve is posted as arcs
 * right across its chain (stopGunPieces) — split up, its ends come out
 * straight. A free gun that lifts gains neither, and nearest-first travels
 * less, so it keeps that.
 */
const keepChains = (m: TuftMachine): boolean => m.pivotInCloth || m.turn === "stops";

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

/**
 * A chord of a curve turns over its whole length; only a turn into a long
 * straight is done over {@link TURN_SPAN}. Turning over the first stretch of
 * every chord would stop and start A all the way round a curve, and A is an
 * axis to the controller's planner: at 600mm/min, a move that turns A and one
 * that doesn't meet at some 50° in its reckoning, and it slows for that at
 * every chord, on a curve whose XY barely bends. The gun stutters, and it
 * sounds like the line is being cut up.
 *
 * Which is which needs no guess at the drawing. The simplifier leaves a curve's
 * chords no more than {@link SIMPLIFY_TOLERANCE} off it, and a chord L long
 * that far off a circle of radius R turns the gun L/R where L² = 8·tol·R, so
 * turn × length = 8·tol radians·mm whatever the radius. More than that (with
 * room for a curve that tightens) is a real kink, with a long way to run: the
 * gun would point off the line for most of it.
 */
const CURVE_TURN_LENGTH = ((8 * SIMPLIFY_TOLERANCE * 180) / Math.PI) * 1.25;

/**
 * Arcs are fitted to the planner's points, which are the drawing simplified to
 * {@link SIMPLIFY_TOLERANCE}: a chord of that polyline can sit that far inside
 * the curve it came from, so the fit has to allow the same, plus a little for
 * the rising-Y snap.
 */
const ARC_TOLERANCE = SIMPLIFY_TOLERANCE * 1.25;

/** Where the posted program has left the gun, carried from run to run. */
interface GunState {
  /** The needle is in the cloth (and the gun running) at `at`. */
  inCloth: boolean;
  at: Vec2 | null;
  /** The A the gun was last sent to, in the planner's frame. */
  a: number | null;
  /** The planner's angle as this machine's A word, written. */
  word: (a: number) => string;
}

/**
 * A free gun whose range spans more than a half turn can point one way at two
 * A values, and the planner picks one per run without knowing where the gun
 * will be standing. Turning in place, the needle is in the cloth, so take the
 * run at whichever of them is nearest — shifting the whole run by full turns,
 * and only if all of it stays in range — rather than spin it 270° in the cloth.
 */
function nearestTurn(run: TuftRun, from: number, m: TuftMachine): TuftRun {
  if (m.turn !== "free") return run;
  let best = run;
  let bestTurn = Math.abs(run.a[0] - from);
  for (const k of [-2, -1, 1, 2]) {
    const a = run.a.map((v) => v + 360 * k);
    if (a.some((v) => v < m.aMin - 1e-9 || v > m.aMax + 1e-9)) continue;
    const turn = Math.abs(a[0] - from);
    if (turn < bestTurn - 1e-9) {
      bestTurn = turn;
      best = { pts: run.pts, a };
    }
  }
  return best;
}

/** Points closer than this are the same place in the program, which is written to 0.001mm. */
const SAME_POINT = 5e-4;

/**
 * May the arc from `from` round (cx, cy) be stitched with the gun held at `a`?
 * The fit only knows the points it was given; the arc between them turns
 * further than any of their chords did — at each end by half the angle one
 * chord spans — so the gun's reach is asked again of the arc's own tangents,
 * and on an up-only machine the arc must not crest inside itself.
 */
function arcStitchable(m: TuftMachine, a: number, from: Vec2, mv: Arc): boolean {
  const tangent = (p: Vec2): Vec2 => {
    const rx = p.x - mv.cx;
    const ry = p.y - mv.cy;
    const l = Math.hypot(rx, ry) || 1;
    return mv.cw ? { x: ry / l, y: -rx / l } : { x: -ry / l, y: rx / l };
  };
  for (const p of [from, mv.to]) {
    const t = tangent(p);
    if (!gunAlignedWith(m, a, t.x, t.y, -ARC_MARGIN)) return false;
  }
  return !m.yUpOnly || arcDip(from, mv) <= ARC_Y_DIP;
}

/**
 * How far an arc comes back down below the highest point it has reached
 * before its end, mm. A curve stitched upward can still pass over the very
 * top of a circle or start just short of its very bottom; the dip there is
 * thousandths of a millimetre, and walking the arc measures it.
 */
function arcDip(from: Vec2, c: Arc): number {
  const r = Math.hypot(from.x - c.cx, from.y - c.cy);
  const t0 = Math.atan2(from.y - c.cy, from.x - c.cx);
  let sweep = Math.atan2(c.to.y - c.cy, c.to.x - c.cx) - t0;
  if (c.cw) while (sweep > 0) sweep -= 2 * Math.PI;
  else while (sweep < 0) sweep += 2 * Math.PI;
  const steps = Math.min(4096, Math.max(16, Math.ceil((Math.abs(sweep) * r) / 0.1)));
  let top = from.y;
  let dip = 0;
  for (let k = 1; k <= steps; k++) {
    const y = k === steps ? c.to.y : c.cy + r * Math.sin(t0 + (sweep * k) / steps);
    if (y > top) top = y;
    else dip = Math.max(dip, top - y);
  }
  return dip;
}

/**
 * The most an arc may dip on a machine whose Y only climbs, mm: the 0.001mm
 * a program is written to. Smaller than any coordinate can say, and inside
 * what the pre-flight allows for rounding; anything more and the stretch is
 * posted as the planner's straight, rising chords instead.
 */
const ARC_Y_DIP = 0.001;

/**
 * How far inside the gun's reach an arc's end tangents must stay, degrees.
 * The arc is fitted to unrounded points and posted to 0.001mm; one planned
 * right at the edge of the reach would read back a hair past it.
 */
const ARC_MARGIN = 0.25;

/**
 * How far an arc's end may sit off the circle its start and I/J describe, mm,
 * read back as POSTED — every number rounded to 0.001mm. GRBL and grblHAL
 * refuse an arc whose end misses its circle by more than 0.005mm (and 0.1% of
 * the radius) with error 33, which stops the job with the needle in the cloth;
 * this keeps well inside that.
 */
const ARC_END_ON_CIRCLE = 0.002;

/**
 * The G2/G3 line for the arc from `p` to `q` round (cx, cy), or null when the
 * controller would not draw that arc: its end, as posted, off its circle.
 */
function arcLine(p: Vec2, q: Vec2, c: FitMove & { kind: "arc" }): string | null {
  const r3 = (v: number): number => Number(n(v));
  const I = r3(c.cx - p.x);
  const J = r3(c.cy - p.y);
  const cx = r3(p.x) + I;
  const cy = r3(p.y) + J;
  // An arc that ends where it starts is a whole circle to the controller.
  if (r3(p.x) === r3(q.x) && r3(p.y) === r3(q.y)) return null;
  const r0 = Math.hypot(r3(p.x) - cx, r3(p.y) - cy);
  const r1 = Math.hypot(r3(q.x) - cx, r3(q.y) - cy);
  if (Math.abs(r1 - r0) > ARC_END_ON_CIRCLE) return null;
  return `${c.cw ? "G2" : "G3"} X${n(q.x)} Y${n(q.y)} I${n(I)} J${n(J)}`;
}

/** A fitted arc: its centre, its sense, and the point it ends at. */
type Arc = FitMove & { kind: "arc" };

/**
 * What a stop gun stitches between two turns: the moves, already written, and
 * where they start and end. Pieces replace the planner's runs for posting —
 * the same stitches, but with each turn moved off the polyline's corner and
 * onto the curve itself (see {@link stopGunPieces}).
 */
interface Piece {
  start: Vec2;
  end: Vec2;
  a: number;
  moves: string[];
}

/** Degrees → radians. */
const RAD = Math.PI / 180;

/**
 * The points along an arc where a stop gun changes angle, or null when they
 * aren't all on it in order. Each turn goes where the curve's own direction
 * crosses halfway between the two angles — where the drawing says the turn
 * is — rather than at whichever corner of the simplified polyline the planner
 * happened to switch at. A turn there leaves every piece of the curve within
 * half a gap of its gun angle, so the whole curve posts as arcs; turning at
 * the polyline's corner leaves the true curve a degree or two past the angle
 * at each end, and those ends had to be straight.
 */
function turnsOnArc(from: Vec2, c: Arc, turns: { from: number; to: number }[]): Vec2[] | null {
  const ang = (p: Vec2): number => Math.atan2(p.y - c.cy, p.x - c.cx);
  const r = Math.hypot(from.x - c.cx, from.y - c.cy);
  const t0 = ang(from);
  // How far along the arc an angle on the circle is, radians in travel order.
  const along = (t: number): number => {
    const d = c.cw ? t0 - t : t - t0;
    return ((d % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
  };
  const sweep = along(ang(c.to));
  const out: Vec2[] = [];
  let last = -1;
  for (const tr of turns) {
    // The direction halfway between the two angles, and the point of the
    // circle whose tangent points that way: a quarter turn back from it.
    const mid = (tr.from + turnBetween(tr.from, tr.to) / 2) * RAD;
    const t = mid + (c.cw ? Math.PI / 2 : -Math.PI / 2);
    let u = along(t);
    // A turn that falls on the arc's own start or end — a line running into
    // an arc already at the halfway direction — turns at that point: an arc
    // split there would be a piece of no length, and G2/G3 back to its own
    // start is a whole circle to the controller.
    if (u * r < MIN_ARC_PIECE || (2 * Math.PI - u) * r < MIN_ARC_PIECE) u = 0;
    else if (Math.abs(sweep - u) * r < MIN_ARC_PIECE) u = sweep;
    if (u > sweep || (last >= 0 && (u - last) * r < MIN_ARC_PIECE)) return null;
    last = u;
    out.push(u === 0 ? from : u === sweep ? c.to : { x: c.cx + r * Math.cos(t), y: c.cy + r * Math.sin(t) });
  }
  return out;
}

/** The shortest arc a turn may leave either side of it, mm; nearer an end, it turns at the end. */
const MIN_ARC_PIECE = 0.01;

/**
 * Post a run of stop-gun runs that meet end to end — the stretches the
 * planner cut one curve into, a different gun angle each — as pieces.
 *
 * The chain's points are fitted as one path, so an arc may run across several
 * of the planner's turns. Each such arc is split where its direction crosses
 * halfway between the angles either side (see {@link turnsOnArc}), and every
 * piece of it is asked again whether the gun can hold its angle round it and
 * whether the controller will draw it. Where any answer is no, that stretch
 * falls back to the planner's own points as straight moves, turning at its
 * corners as before — so the fallback is always the program that was proven.
 */
function stopGunPieces(chain: TuftRun[], m: TuftMachine): Piece[] {
  const P: Vec2[] = [chain[0].pts[0]];
  const segA: number[] = [];
  for (const r of chain)
    for (let i = 1; i < r.pts.length; i++) {
      P.push(r.pts[i]);
      segA.push(r.a[0]);
    }

  const pieces: Piece[] = [];
  /** Carry on at `a` from `p`: the same piece, or a new one after a turn. */
  const at = (p: Vec2, a: number): Piece => {
    const last = pieces[pieces.length - 1];
    if (last && last.a === a) return last;
    const next: Piece = { start: p, end: p, a, moves: [] };
    pieces.push(next);
    return next;
  };
  const line = (i: number): void => {
    const pc = at(P[i - 1], segA[i - 1]);
    pc.moves.push(`G1 X${n(P[i].x)} Y${n(P[i].y)}`);
    pc.end = P[i];
  };
  /**
   * The arc from P[i] to P[j] round `c`, split at the gun's turns, as
   * [from, to, angle, line] pieces — or null if any piece can't be posted.
   */
  const split = (i: number, j: number, c: Arc): [Vec2, Vec2, number, string][] | null => {
    const turns: { from: number; to: number }[] = [];
    for (let s = i + 1; s < j; s++) if (segA[s] !== segA[s - 1]) turns.push({ from: segA[s - 1], to: segA[s] });
    const turnAt = turnsOnArc(P[i], c, turns);
    if (!turnAt) return null;
    const stops = [P[i], ...turnAt, P[j]];
    const angles = [segA[i], ...turns.map((t) => t.to)];
    const out: [Vec2, Vec2, number, string][] = [];
    for (let k = 0; k + 1 < stops.length; k++) {
      // A turn moved onto the arc's start or end leaves nothing before or
      // after it: no move, just the turn.
      if (stops[k] === stops[k + 1]) continue;
      const piece: Arc = { ...c, to: stops[k + 1] };
      const posted = arcStitchable(m, angles[k], stops[k], piece) ? arcLine(stops[k], stops[k + 1], piece) : null;
      if (!posted) return null;
      out.push([stops[k], stops[k + 1], angles[k], posted]);
    }
    return out;
  };
  const post = (arcs: [Vec2, Vec2, number, string][]): void => {
    for (const [from, to, a, move] of arcs) {
      const pc = at(from, a);
      pc.moves.push(move);
      pc.end = to;
    }
  };

  /**
   * The points P[i]..P[j] as one arc, fitted afresh so that it passes exactly
   * through both ends — the whole fit's circle only passes exactly through
   * ITS ends, so an arc between two inner points on that circle would end off
   * it — then split at the gun's turns. Null if they aren't one arc.
   */
  const refit = (i: number, j: number): [Vec2, Vec2, number, string][] | null => {
    if (j - i < 3) return null;
    const fit = fitArcs(P.slice(i, j + 1), { tolMM: ARC_TOLERANCE });
    return fit.length === 1 && fit[0].kind === "arc" ? split(i, j, fit[0]) : null;
  };

  let k = 0;
  for (const mv of fitArcs(P, { tolMM: ARC_TOLERANCE })) {
    const to = P.indexOf(mv.to, k + 1);
    if (mv.kind !== "arc") {
      line(to);
      k = to;
      continue;
    }
    const whole = split(k, to, mv);
    if (whole) {
      post(whole);
      k = to;
      continue;
    }
    // The curve bends past the gun's reach — or dips — only at an end, where
    // it turns further than the chord that was stitchable. Keep that end's
    // chord straight, the failing end only if one will do, both if not.
    const head = refit(k, to - 1);
    const tail = head ? null : refit(k + 1, to);
    const both = head || tail ? null : refit(k + 1, to - 1);
    if (head) {
      post(head);
      line(to);
    } else if (tail) {
      line(k + 1);
      post(tail);
    } else if (both) {
      line(k + 1);
      post(both);
      line(to);
    } else {
      for (let i = k + 1; i <= to; i++) line(i);
    }
    k = to;
  }
  return pieces;
}

/**
 * A toolpath's runs as a stop gun posts them: each chain of runs that meet end
 * to end becomes pieces (see {@link stopGunPieces}).
 */
function stopGunProgram(runs: TuftRun[], m: TuftMachine): Piece[] {
  const out: Piece[] = [];
  let chain: TuftRun[] = [];
  const flush = (): void => {
    if (chain.length > 0) out.push(...stopGunPieces(chain, m));
    chain = [];
  };
  for (const r of runs) {
    const prev = chain[chain.length - 1];
    if (prev) {
      const e = prev.pts[prev.pts.length - 1];
      if (Math.hypot(r.pts[0].x - e.x, r.pts[0].y - e.y) > SAME_POINT) flush();
    }
    chain.push(r);
  }
  flush();
  return out;
}

/**
 * Is there a wait after the gun stops? Only with a gun-off command to wait
 * after, and only one that survives being written to 0.001s: `G4 P0` is no
 * wait at all.
 */
const waitsAfterGunOff = (m: TuftMachine): boolean =>
  blockLines(m.gunOff).length > 0 && n(m.gunOffDelay) !== "0";

/** Stop the gun, and give it the moment it was given to run down. */
function gunStop(lines: string[], m: TuftMachine): void {
  lines.push(...blockLines(m.gunOff));
  // A gun that runs on for a moment after it is switched off — one that stops
  // itself with its needle and blade clear — gets that moment before Z or A moves.
  if (waitsAfterGunOff(m)) lines.push(`G4 P${n(m.gunOffDelay)}`);
}

/** Start the gun, and let it reach speed. */
function gunStart(lines: string[], m: TuftMachine): void {
  const gunOn = blockLines(m.gunOn);
  lines.push(...gunOn);
  if (gunOn.length > 0 && n(m.gunDelay) !== "0") lines.push(`G4 P${n(m.gunDelay)}`);
}

/**
 * Does a turn in place stop the gun? Only if it can be started again after: a
 * Gun off with no Gun on would leave the rest of the run stitched with the gun
 * stopped, and a gun run by hand has nothing to send.
 */
const stopsGunToTurn = (m: TuftMachine): boolean =>
  m.stopGunToTurn && blockLines(m.gunOn).length > 0 && blockLines(m.gunOff).length > 0;

/** A move of A alone: at the speed set for it, or the controller's rapid. */
const turnMove = (a: number, m: TuftMachine, st: GunState): string =>
  m.turnFeed > 0 ? `G1 A${st.word(a)} F${n(m.turnFeed)}` : `G0 A${st.word(a)}`;

/** Take the needle out, if it is in. */
function liftOut(lines: string[], m: TuftMachine, st: GunState): void {
  if (!st.inCloth) return;
  gunStop(lines, m);
  lines.push(`G0 Z${n(m.clearZ)}`);
  st.inCloth = false;
}

/**
 * Post one run: reach its start (turning in place, or out, across and in),
 * then stitch it. A stop gun's run arrives with its moves already written
 * (`moves`, from {@link stopGunProgram}); a free gun's are written here.
 */
function emitRun(
  lines: string[],
  planned: TuftRun,
  m: TuftMachine,
  feed: number,
  st: GunState,
  moves: string[] = [],
): void {
  const s = planned.pts[0];
  const here =
    m.pivotInCloth &&
    st.inCloth &&
    st.at !== null &&
    st.a !== null &&
    Math.hypot(s.x - st.at.x, s.y - st.at.y) <= SAME_POINT;
  const near = here ? nearestTurn(planned, st.a as number, m) : planned;
  // At most a half turn in the cloth (see MAX_TURN_IN_PLACE); a bigger one is
  // made with the needle out, as it would be without turning in place.
  const pivots = here && Math.abs(near.a[0] - (st.a as number)) <= MAX_TURN_IN_PLACE + 1e-9;
  const run = pivots ? near : planned;
  const a0 = run.a[0];
  if (pivots) {
    // The last run ended right here: turn where the gun stands, needle in,
    // instead of lifting out to turn and coming back in. A link between fill
    // rows can sit at the angle the row before it held; then there is nothing
    // to turn, the gun is left running, and the stitching just carries on.
    if (Math.abs(a0 - (st.a as number)) > 1e-9) {
      const stop = stopsGunToTurn(m);
      if (stop) gunStop(lines, m);
      lines.push(`${turnMove(a0, m, st)} ; turn in place`);
      if (stop) gunStart(lines, m);
    }
  } else {
    const wasAt = st.a;
    liftOut(lines, m, st);
    if (m.turnFeed > 0) {
      // Across first, then the turn at its own speed: together in one rapid,
      // the turn would take whatever speed the travel left it.
      lines.push(`G0 X${n(s.x)} Y${n(s.y)}`);
      if (wasAt === null || Math.abs(a0 - wasAt) > 1e-9) lines.push(turnMove(a0, m, st));
    } else {
      lines.push(`G0 X${n(s.x)} Y${n(s.y)} A${st.word(a0)}`);
    }
    lines.push(`G1 Z${n(m.workZ)} F${n(m.plungeFeed)}`);
    gunStart(lines, m);
    st.inCloth = true;
  }

  if (m.turn === "stops") {
    // F rides on the first stitch of every run: the plunge left the needle-in
    // speed modal, and after a turn in place it costs nothing to say it again.
    lines.push(...moves.map((mv, i) => (i === 0 ? `${mv} F${n(feed)}` : mv)));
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
        lines.push(`G1 X${n(to.x)} Y${n(to.y)} A${st.word(ai)} F${n(feed / Math.max(len, 1e-6))}`);
      };
      const turn = Math.abs(ai - held);
      if (turn > SMALL_TURN && L > 2 * TURN_SPAN && turn * L > CURVE_TURN_LENGTH) {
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
  st.at = run.pts[run.pts.length - 1];
  st.a = run.a[run.a.length - 1];
}

function describeTurning(m: TuftMachine): string {
  if (m.turn === "free")
    return (
      `turns freely from A${n(m.aMin)} to A${n(m.aMax)} while stitching, ` +
      `${m.pivotInCloth ? "stops" : "lifts"} to turn corners sharper than ${n(m.liftAngle)}deg`
    );
  const stops = `A${formatStops(m.stops).replace(/, /g, ", A")}`;
  return m.pivotInCloth
    ? `turns to ${stops}, in place with the needle in where one stitch meets the next`
    : `turns to ${stops} with the needle out`;
}

export function generateTuftGCode(
  rawOps: CAMOperation[],
  doc: CADDocument,
  opts: TuftGCodeOptions = {},
): string {
  if (rawOps.length === 0) return "; No toolpaths\nM30\n";
  // `machine` is what the settings say, for anything written as this machine's
  // numbers; `m` is the planner's frame, for everything else.
  const machine = sanitizeTuftMachine(opts.machine);
  const m = plannerFrame(machine);
  const word = (a: number): string => n(machine.aZeroLeft ? flipA(a) : a);
  checkPatternExport(rawOps, doc);
  const plans = planTuftOps(rawOps, doc, machine);
  const foot = stockFootprint(doc);

  const xLabel = { left: "Left", center: "Center", right: "Right" }[doc.origin.x];
  const yLabel = { front: "Front (bottom)", center: "Center", back: "Back (top)" }[doc.origin.y];
  const md = doc.metadata ?? {};
  const lines: string[] = ["; RapidCAM generated G-code - https://rapidcam.app"];
  if (md.job?.trim()) lines.push(`; Job: ${md.job.trim()}`);
  if (md.revision?.trim()) lines.push(`; Revision: ${md.revision.trim()}`);
  if (md.notes?.trim()) lines.push(`; Notes: ${md.notes.trim()}`);
  lines.push(
    "; Tufting machine: X across, Y up, Z needle in/out, A gun angle",
    machine.aZeroLeft
      ? "; A0 = gun travels toward -X, A90 = up, A180 = toward +X; + turns clockwise seen from the gun side"
      : "; A0 = gun travels toward +X, A90 = up; + turns counter-clockwise seen from the gun side",
    `; Gun ${describeTurning(machine)}`,
    ...(m.yUpOnly ? ["; Y only moves up while the needle is in the cloth"] : []),
    ...(m.mirror ? ["; Mirrored left-right: tufted from the back of the cloth"] : []),
    `; Needle in at Z${n(m.workZ)}, out at Z${n(m.clearZ)}`,
    ...(waitsAfterGunOff(m) ? [`; Gun off, then wait ${n(m.gunOffDelay)}s before the needle lifts`] : []),
    ...(m.pivotInCloth && stopsGunToTurn(m) ? ["; Gun stops for each turn in place"] : []),
    ...(m.turnFeed > 0 ? [`; Gun turns at ${n(m.turnFeed)}deg/min on its own`] : []),
    ...(machine.yarnChange === "m6" ? ["; Yarn changes are T/M6 tool changes, yarns numbered in order"] : []),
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
  // The arcs are written for the XY plane; a custom block that changes it
  // would have the controller read every one of them as something else.
  if (start.length > 0) lines.push("; --- custom start ---", ...start, "G17 ; XY plane, for the arcs");
  lines.push(`G0 Z${n(m.clearZ)} ; needle out`, "");

  let stitched = false;
  let yarn = 1;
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
    // A toolpath is a yarn. With a pause, the first is loaded before the
    // program starts and every later one stops for the operator to change it.
    // With M6 the first is selected too: a changer has to be told which yarn
    // it starts with. Unticking "stop to change yarn" keeps the same yarn, and
    // with it the same T number.
    const change = op.tuftPause !== false || !stitched;
    if (machine.yarnChange === "m6") {
      if (change) {
        if (stitched) yarn++;
        lines.push(`T${yarn} M6 ; yarn ${yarn} for "${oneLine(op.name)}"`);
      }
    } else if (stitched && change) {
      const tc = doc.toolChangePosition;
      if (tc) lines.push(`G0 X${n(tc.x)} Y${n(tc.y)} ; yarn change position`);
      lines.push(`M0 ; change yarn for "${oneLine(op.name)}", then cycle start`);
    }
    // A toolpath ends with the needle out: the next one starts with a yarn
    // change, and a turn in place never reaches across that.
    const st: GunState = { inCloth: false, at: null, a: null, word };
    const feed = Math.max(1, op.feedrate);
    if (m.turn === "stops") {
      for (const pc of stopGunProgram(runs, m))
        emitRun(lines, { pts: [pc.start, pc.end], a: [pc.a] }, m, feed, st, pc.moves);
    } else {
      for (const run of runs) emitRun(lines, run, m, feed, st);
    }
    liftOut(lines, m, st);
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
  keepCommentsOnOneLine(lines);
  insertTimeEstimateComment(lines, { motion: null });
  return toAsciiGcode(lines.join("\n"));
}
