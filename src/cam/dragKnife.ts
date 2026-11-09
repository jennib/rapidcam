/**
 * Drag knife: cutting vinyl, card, leather or gasket sheet with a passive swivel
 * knife (a Donek-style holder) clamped in the router's collet, spindle OFF.
 *
 * ## Why the drawn line is not the posted line
 *
 * A drag knife's blade tip sits a small distance — the blade OFFSET, typically
 * 0.25–1.5 mm — behind the holder's axis, and the blade swivels freely so the
 * tip trails wherever the holder is dragged. Feed the holder along the drawn
 * line and the tip cuts a line that lags it: corners come out rounded and
 * short. So the program moves the HOLDER on a path built so that the TIP lands
 * on the drawing. This is the convention every drag-knife post follows —
 * FreeCAD's DragKnife dressup, Vectric's Drag Knife toolpath, the Fusion add-in:
 *
 * - **Offset forward.** On a straight cut the holder runs `offset` AHEAD of the
 *   tip, along the direction of travel: holder = tip + offset·direction. Each
 *   segment therefore ends `offset` past its corner (FreeCAD's "extension").
 * - **Swivel at sharp corners.** With the tip parked on the corner, the holder
 *   swings round it on an arc of radius `offset`, from the old direction to the
 *   new one, the short way round. The holder moves at right angles to the blade
 *   the whole way, so the tip does not move: it pivots on the corner, and the
 *   new segment starts with the blade already pointing along it. The knife is
 *   lifted to the shallower SWIVEL DEPTH for the turn — still touching the
 *   material, which it needs to turn, but not scoring it (Vectric's "swivel
 *   depth", FreeCAD's "pivot height").
 * - **Gentle turns need no swivel.** A turn smaller than the TOLERANCE ANGLE
 *   (Vectric's name) is cut without lifting: the holder steps across to the new
 *   direction at depth, or — for the slight turns between the points of a
 *   flattened curve — moves straight to the bisector, so a curve posts as a
 *   smooth path rather than a stop at every point ({@link smoothTurnDeg}).
 *   Curves are flattened finely enough for that, and never coarser than
 *   {@link DRAG_KNIFE_ARC_STEP_DEG} per point, so a small fillet never reads as
 *   a row of corners.
 *
 * ## Where the blade points before the first cut
 *
 * Vectric's convention: the blade is assumed to point along +X when the knife
 * is loaded. From then on the program knows where it points — each cut leaves
 * it along that cut's last direction — and every cut starts with a swivel from
 * there to its own first direction, made like any corner.
 *
 * An assumption can be off (the blade nudged in the air between cuts), so each
 * cut also starts with a LEAD-IN ({@link DRAG_KNIFE_LEAD_IN_OFFSETS}), in which
 * a misaligned blade drags itself straight before the drawing starts. On a closed shape the lead-in is the end of the shape itself, cut
 * again, so it marks nothing that is not on the drawing — and it doubles as the
 * overcut that makes sure the shape lets go where it closes. A closed shape
 * starts at its sharpest corner, where the seam hides. An open line has nothing
 * before its start, so its lead-in runs on along the line's own direction: a
 * short slit before the first point, the cost of starting aligned.
 *
 * Pure geometry plus its G-code; `cam/gcode.ts` calls it, owns the spindle
 * (kept OFF for a knife) and the program around it.
 */

import type { Vec2 } from "../core/vec2";
import type { CADDocument } from "../model/document";
import { type DrawnPath, opLinePaths } from "./linePaths";
import { n, X, Y, Z } from "./postprocessors/base";
import { type CAMOperation, DEFAULTS } from "./types";

/**
 * Lead-in length, in blade offsets. An open line's lead-in is a slit off the
 * drawing, so it is kept short; a closed shape's runs on the shape itself and
 * costs nothing but time, so it is long enough to straighten a blade that came
 * down well out of line. Measured in test/dragKnife.test.ts.
 */
export const DRAG_KNIFE_LEAD_IN_OFFSETS = { open: 3, closed: 6 } as const;

/**
 * The cut depth a NEW knife toolpath starts at, mm. A cutter's default (−3)
 * would drive a vinyl knife through the backing and into the spoilboard.
 */
export const DRAG_KNIFE_SEED_DEPTH = -0.2;

/** The coarsest a circle or arc is flattened for a knife, degrees per point. */
export const DRAG_KNIFE_ARC_STEP_DEG = 5;

/**
 * How far, mm, the tip may stray from the line where the holder takes a gentle
 * turn in one move (see {@link smoothTurnDeg}).
 */
export const DRAG_KNIFE_SMOOTH_TOLERANCE = 0.02;

/**
 * The largest turn, degrees, the holder takes in ONE move to a point on the
 * bisector of the two directions — rather than running on to the corner + offset
 * and then stepping sideways onto the new direction, which is exact but posts a
 * tiny move at right angles to the cut. On a flattened curve that is a junction
 * the controller all but stops for at every point: 144 stops per lap of a
 * circle. The one-move form puts the holder `offset · sin(turn / 2)` off the
 * exact path, so it is taken only where that stays inside
 * {@link DRAG_KNIFE_SMOOTH_TOLERANCE}; curves are flattened at most this finely
 * (see {@link dragKnifeTipTracks}) so they always qualify.
 */
export function smoothTurnDeg(offset: number): number {
  if (offset <= DRAG_KNIFE_SMOOTH_TOLERANCE) return 180;
  return (2 * Math.asin(DRAG_KNIFE_SMOOTH_TOLERANCE / offset) * 180) / Math.PI;
}

/**
 * No swivel below this turn, whatever the setting: a swivel through ~0° is an
 * arc whose start and end coincide, which a controller reads as a FULL circle.
 */
const MIN_SWIVEL_DEG = 1;

/** Points closer than this are the same point, mm. */
const SAME = 1e-6;

/** The blade's offset behind the holder axis, mm. Never negative. */
export function dragKnifeOffset(op: Pick<CAMOperation, "dragKnifeOffset">): number {
  const v = op.dragKnifeOffset ?? DEFAULTS.dragKnifeOffset;
  return Number.isFinite(v) ? Math.max(0, v) : DEFAULTS.dragKnifeOffset;
}

/** Turns at least this sharp, degrees, get a swivel. */
export function dragKnifeAngle(op: Pick<CAMOperation, "dragKnifeAngle">): number {
  const v = op.dragKnifeAngle ?? DEFAULTS.dragKnifeAngle;
  return Number.isFinite(v) ? Math.min(180, Math.max(MIN_SWIVEL_DEG, v)) : DEFAULTS.dragKnifeAngle;
}

/** The cutting depth, mm below the surface (negative). */
export function dragKnifeCutZ(op: Pick<CAMOperation, "depth">): number {
  return -Math.abs(op.depth);
}

/**
 * The depth the knife swivels at, mm (negative or 0): never deeper than the cut
 * and never above the surface — a knife lifted clear has nothing to turn it.
 */
export function dragKnifeSwivelZ(op: Pick<CAMOperation, "depth" | "dragKnifeSwivelDepth">): number {
  const cut = dragKnifeCutZ(op);
  const raw = op.dragKnifeSwivelDepth ?? DEFAULTS.dragKnifeSwivelDepth;
  const v = Number.isFinite(raw) ? -Math.abs(raw) : DEFAULTS.dragKnifeSwivelDepth;
  return Math.max(cut, Math.min(0, v));
}

const sub = (a: Vec2, b: Vec2): Vec2 => ({ x: a.x - b.x, y: a.y - b.y });
const add = (a: Vec2, b: Vec2): Vec2 => ({ x: a.x + b.x, y: a.y + b.y });
const mul = (a: Vec2, k: number): Vec2 => ({ x: a.x * k, y: a.y * k });
const len = (a: Vec2): number => Math.hypot(a.x, a.y);
const unit = (a: Vec2): Vec2 => mul(a, 1 / len(a));
const same = (a: Vec2, b: Vec2): boolean => len(sub(a, b)) <= SAME;

/** The turn from direction `u` to direction `v`, degrees, 0–180. */
export function turnDeg(u: Vec2, v: Vec2): number {
  return (Math.abs(Math.atan2(u.x * v.y - u.y * v.x, u.x * v.x + u.y * v.y)) * 180) / Math.PI;
}

/** Points with consecutive duplicates (and a closed shape's repeated first point) removed. */
function distinct(pts: readonly Vec2[], closed: boolean): Vec2[] {
  const out: Vec2[] = [];
  for (const p of pts) if (out.length === 0 || !same(out[out.length - 1], p)) out.push(p);
  if (closed) while (out.length > 1 && same(out[0], out[out.length - 1])) out.pop();
  return out;
}

/**
 * What the blade TIP should cut for one drawn line, lead-in included, as an
 * open track in cutting order. Null when there is nothing to cut.
 */
export function knifeTipTrack(
  path: DrawnPath,
  offset: number,
  angleDeg: number,
): Vec2[] | null {
  const closed = path.closed && distinct(path.pts, true).length >= 3;
  const pts = distinct(path.pts, closed);
  if (pts.length < 2) return null;
  if (!closed) {
    const lead = DRAG_KNIFE_LEAD_IN_OFFSETS.open * offset;
    if (lead <= SAME) return pts;
    const d0 = unit(sub(pts[1], pts[0]));
    return [sub(pts[0], mul(d0, lead)), ...pts];
  }

  // Start at the sharpest corner, if there is one worth the name.
  const m = pts.length;
  let start = 0;
  let sharpest = 0;
  for (let i = 0; i < m; i++) {
    const a = turnDeg(sub(pts[i], pts[(i - 1 + m) % m]), sub(pts[(i + 1) % m], pts[i]));
    if (a > sharpest + 1e-9) {
      sharpest = a;
      start = i;
    }
  }
  if (sharpest < angleDeg) start = 0;
  const q = [...pts.slice(start), ...pts.slice(0, start)];

  // The lead-in: the last `lead` mm of the shape, walked back from its start.
  // Never back past q[1], so a tiny shape's lead-in is at most the shape.
  const tail: Vec2[] = [];
  let need = DRAG_KNIFE_LEAD_IN_OFFSETS.closed * offset;
  let at = q[0];
  for (let i = m - 1; i >= 1 && need > SAME; i--) {
    const seg = len(sub(at, q[i]));
    if (seg >= need) {
      tail.unshift(add(at, mul(unit(sub(q[i], at)), need)));
      need = 0;
    } else {
      tail.unshift(q[i]);
      need -= seg;
    }
    at = q[i];
  }
  return distinct([...tail, ...q, q[0]], false);
}

/** One holder move, design mm. Z is implied: see {@link KnifePass}. */
export type KnifeMove =
  /** A straight move at the current depth. */
  | { kind: "feed"; to: Vec2 }
  /** An arc about `center` (the tip, parked on a corner) — the blade turns, the tip does not move. */
  | { kind: "swivel"; to: Vec2; center: Vec2; ccw: boolean }
  /** Up to the swivel depth. */
  | { kind: "lift" }
  /** Down to the cutting depth. */
  | { kind: "plunge" };

/**
 * One cut: the holder comes down at `start` to the SWIVEL depth, then runs
 * `moves` in order. The first moves turn the blade from where it pointed to the
 * track's first direction; a `plunge` follows, and the cut itself.
 */
export interface KnifePass {
  start: Vec2;
  /** The track the tip is meant to cut, lead-in included. */
  tip: Vec2[];
  moves: KnifeMove[];
  /** Where the blade points when the cut ends — the next cut's starting assumption. */
  endDir: Vec2;
}

/**
 * The holder's moves that make the tip cut `tip`, for a blade pointing along
 * `blade` (a unit vector) when it comes down.
 */
export function planKnifePass(tip: Vec2[], offset: number, angleDeg: number, blade: Vec2): KnifePass {
  const dirs: Vec2[] = [];
  for (let i = 0; i + 1 < tip.length; i++) dirs.push(unit(sub(tip[i + 1], tip[i])));
  const o = offset;
  const smooth = Math.min(angleDeg, smoothTurnDeg(o));
  const holderAt = (p: Vec2, d: Vec2): Vec2 => add(p, mul(d, o));
  const swivelOrStep = (moves: KnifeMove[], corner: Vec2, from: Vec2, to: Vec2, lift: boolean): void => {
    if (o <= SAME) return;
    const turn = turnDeg(from, to);
    const target = holderAt(corner, to);
    if (turn >= angleDeg) {
      const cross = from.x * to.y - from.y * to.x;
      if (lift) moves.push({ kind: "lift" });
      // Exactly reversed has no short way round; either is right.
      moves.push({ kind: "swivel", to: target, center: corner, ccw: cross >= 0 });
      if (lift) moves.push({ kind: "plunge" });
    } else if (!same(holderAt(corner, from), target)) {
      moves.push({ kind: "feed", to: target });
    }
  };

  const start = holderAt(tip[0], blade);
  const moves: KnifeMove[] = [];
  // Already at the swivel depth: turn, then go down.
  swivelOrStep(moves, tip[0], blade, dirs[0], false);
  moves.push({ kind: "plunge" });
  for (let i = 0; i < dirs.length; i++) {
    const next = i + 1 < dirs.length ? dirs[i + 1] : null;
    // A slight turn — a point on a flattened curve — in one move to the
    // bisector; see smoothTurnDeg for why, and for the bound on what it costs.
    if (next && o > SAME && turnDeg(dirs[i], next) <= smooth) {
      const bis = add(dirs[i], next);
      moves.push({ kind: "feed", to: holderAt(tip[i + 1], len(bis) > SAME ? unit(bis) : next) });
      continue;
    }
    moves.push({ kind: "feed", to: holderAt(tip[i + 1], dirs[i]) });
    if (next) swivelOrStep(moves, tip[i + 1], dirs[i], next, true);
  }
  return { start, tip, moves, endDir: dirs[dirs.length - 1] };
}

/** The blade direction the program assumes when a knife is loaded: +X (Vectric's). */
export const BLADE_LOADED: Readonly<Vec2> = Object.freeze({ x: 1, y: 0 });

/** Where the blade points, carried from one knife toolpath to the next. */
export interface BladeState {
  dir: Vec2;
}

/**
 * The tip tracks for a set of drawn lines, in cutting order: nearest next from
 * `from`, an open line taken from whichever end is closer.
 */
function orderedTracks(
  paths: DrawnPath[],
  offset: number,
  angleDeg: number,
  from: Vec2,
): Vec2[][] {
  const left = paths.filter((p) => distinct(p.pts, p.closed).length >= 2);
  const out: Vec2[][] = [];
  let at = from;
  while (left.length > 0) {
    let best = -1;
    let bestD = Infinity;
    let bestTrack: Vec2[] | null = null;
    for (let i = 0; i < left.length; i++) {
      const p = left[i];
      const ways = p.closed ? [p] : [p, { pts: [...p.pts].reverse(), closed: false }];
      for (const w of ways) {
        const track = knifeTipTrack(w, offset, angleDeg);
        if (!track) continue;
        const d = len(sub(track[0], at));
        if (d < bestD) {
          bestD = d;
          best = i;
          bestTrack = track;
        }
      }
    }
    if (best < 0 || !bestTrack) break;
    left.splice(best, 1);
    out.push(bestTrack);
    at = bestTrack[bestTrack.length - 1];
  }
  return out;
}

/**
 * What a Drag Knife toolpath's tip cuts, lead-ins included, in cutting order
 * from `from` (the work origin, where the program starts) — and what it had to
 * skip. The one answer both the program and the 3-D preview are built from.
 */
export function dragKnifeTipTracks(
  op: CAMOperation,
  doc: CADDocument,
  from: Vec2,
): { tracks: Vec2[][]; notes: string[] } {
  const { paths, notes } = opLinePaths(op, doc, {
    follower: "a drag knife",
    // Fine enough that every point of a curve is a turn the holder takes in
    // one move, never a stop (smoothTurnDeg); never under half a degree.
    maxArcStepDeg: Math.max(0.5, Math.min(DRAG_KNIFE_ARC_STEP_DEG, smoothTurnDeg(dragKnifeOffset(op)))),
  });
  return { tracks: orderedTracks(paths, dragKnifeOffset(op), dragKnifeAngle(op), from), notes };
}

/**
 * The body of a Drag Knife toolpath: every line it names, cut with the holder
 * offset and swivelled so the tip follows the drawing. `blade` is read for the
 * first cut and left pointing where the last one ended.
 */
export function dragKnifeGcode(
  op: CAMOperation,
  doc: CADDocument,
  ox: number,
  oy: number,
  zOff: number,
  blade: BladeState,
): string[] {
  if (doc.isRotary)
    return ["; NOTE: a drag knife cuts flat sheet — it has no meaning on a rotary job — skipped"];

  const offset = dragKnifeOffset(op);
  const angle = dragKnifeAngle(op);
  const cutZ = dragKnifeCutZ(op);
  const swZ = dragKnifeSwivelZ(op);
  const feed = n(op.feedrate);
  const plunge = n(op.plungeRate);

  const { tracks, notes } = dragKnifeTipTracks(op, doc, { x: ox, y: oy });
  const lines: string[] = notes.map((s) => `; NOTE: ${s}`);
  lines.push(
    `; Drag knife: blade offset ${n(offset)}mm · swivel at corners over ${n(angle)}° at Z${n(swZ)} · ` +
      `cut at Z${n(cutZ)} · spindle off`,
  );

  if (tracks.length === 0) return lines;

  for (const track of tracks) {
    const pass = planKnifePass(track, offset, angle, blade.dir);
    let f = "";
    const fw = (want: string): string => {
      if (f === want) return "";
      f = want;
      return ` F${want}`;
    };
    let at = pass.start;
    let z = swZ;
    lines.push(`G0 Z${Z(op.safeZ, zOff)}`);
    lines.push(`G0 X${X(at.x, ox)} Y${Y(at.y, oy)}`);
    lines.push(`G1 Z${Z(swZ, zOff)}${fw(plunge)}`);
    for (const mv of pass.moves) {
      if (mv.kind === "lift" || mv.kind === "plunge") {
        const target = mv.kind === "lift" ? swZ : cutZ;
        if (target !== z) lines.push(`G1 Z${Z(target, zOff)}${fw(plunge)}`);
        z = target;
      } else if (mv.kind === "feed") {
        lines.push(`G1 X${X(mv.to.x, ox)} Y${Y(mv.to.y, oy)}${fw(feed)}`);
        at = mv.to;
      } else {
        const c = sub(mv.center, at);
        lines.push(
          `${mv.ccw ? "G3" : "G2"} X${X(mv.to.x, ox)} Y${Y(mv.to.y, oy)} I${n(c.x)} J${n(c.y)}${fw(feed)}`,
        );
        at = mv.to;
      }
    }
    blade.dir = pass.endDir;
  }
  lines.push(`G0 Z${Z(op.safeZ, zOff)}`);
  return lines;
}
