/**
 * Cutting an inside screw thread with a single-point thread mill.
 *
 * The cutter is a small 60° tooth on a thinner neck. It goes down the middle of a
 * hole that is already there, out to the wall, and round and up at one pitch a
 * turn. `cam/threadOp.ts` makes a toolpath of it and `cam/threadLint.ts` stands in
 * front of it; the app offers it only with the switch in `core/threadSwitch.ts` on.
 *
 * ## Why the path is not "thread diameter minus cutter diameter"
 *
 * A screw fits by its FLANKS, so what has to be right is the groove's width half
 * way down the thread (at the pitch diameter, where it is half a pitch). Two things
 * move it, each a good part of the whole allowance of a normal fit, 0.12 mm on M4:
 *
 * - **The tooth's tip.** A standard groove has a flat floor an eighth of a pitch
 *   wide. A thread mill sold to cut several pitches comes to a sharper point, and
 *   run out to the nominal diameter it leaves M4 about 0.15 mm too tight.
 * - **The climb.** The cutter is nearly as wide as the hole, so it is still cutting
 *   beside itself while it rises, and carves the groove wider than its tooth: about
 *   0.04 mm too loose on M4.
 *
 * So {@link threadPathRadius} solves for the radius whose real groove
 * ({@link grooveWidth}) is right. `test/threadMilling.test.ts` rebuilds the thread
 * from the posted G-code with its own arithmetic and holds it to that.
 */

import { n, X, Y, Z } from "./postprocessors/base";

const TAN30 = Math.tan(Math.PI / 6);

/** Clearance the cutter and its neck must keep from the wall, mm on the radius. */
export const THREAD_CLEARANCE = 0.05;

/**
 * How much larger than the standard a thread may come out, in pitches on the
 * diameter, when the tooth is blunt. A normal fit allows 0.10 to 0.17 of a pitch.
 */
const MAX_LOOSE = 0.1;

/** How far above the surface the tool stops its rapid, mm. */
const APPROACH = 0.5;

export interface ThreadSize {
  /** Saved with a toolpath one day: never rename, only add. */
  id: string;
  label: string;
  /** Major diameter, mm: the size the thread is called by. */
  diameter: number;
  pitch: number;
  /** The hole to make first, mm: the ordinary tap drill. */
  hole: number;
}

const inch = (v: number): number => v * 25.4;
const metric = (d: number, pitch: number, hole: number): ThreadSize => ({
  id: `M${d}`,
  label: `M${d} x ${pitch}`,
  diameter: d,
  pitch,
  hole,
});
const unified = (name: string, d: number, tpi: number, hole: number): ThreadSize => ({
  id: `${name}-${tpi}`,
  label: `${name}-${tpi}`,
  diameter: inch(d),
  pitch: 25.4 / tpi,
  hole: inch(hole),
});

/** The sizes makers use, with the tap drill the usual tap charts give. */
export const THREAD_SIZES: readonly ThreadSize[] = [
  metric(4, 0.7, 3.3),
  metric(5, 0.8, 4.2),
  metric(6, 1, 5),
  metric(8, 1.25, 6.8),
  metric(10, 1.5, 8.5),
  metric(12, 1.75, 10.2),
  unified("#8", 0.164, 32, 0.136),
  unified("#10", 0.19, 24, 0.1495),
  unified("#10", 0.19, 32, 0.159),
  unified("1/4", 0.25, 20, 0.201),
  unified("5/16", 0.3125, 18, 0.257),
  unified("3/8", 0.375, 16, 0.3125),
  unified("1/2", 0.5, 13, 27 / 64),
];

export interface ThreadCutter {
  /** Across the tooth, tip to tip, mm. */
  diameter: number;
  /** Width of the flat at the tooth's tip, mm; 0 = comes to a point. */
  tipFlat: number;
  /** The neck behind the tooth, mm across. */
  neckDiameter: number;
  /** How deep the end of the tool can go before the thicker shank reaches the surface, mm. */
  reach: number;
}

export interface ThreadCut {
  /** Major diameter and pitch, mm. */
  diameter: number;
  pitch: number;
  hand: "right" | "left";
  /** The hole that is already there, mm across. */
  hole: number;
  /** Full thread from the surface down to here, mm, positive. */
  depth: number;
  /** Cut larger by this much on the diameter, mm: for a screw that is too tight. */
  larger: number;
  /** How many steps out to the full thread. */
  passes: number;
  /** Go round once more at full size, to take off what the cutter bent away from. */
  springPass: boolean;
}

export type ThreadProblem =
  /** A size, depth or count that is not a usable number. */
  | "bad-size"
  /** The cutter does not go down the hole. */
  | "cutter-too-wide"
  /** The tooth is too blunt for this pitch: deep enough to clear the screw, its groove is too wide. */
  | "tip-too-wide"
  /** The neck would rub on the hole before the tooth was fully in. */
  | "neck-rubs"
  /** The thread is deeper than the cutter reaches. */
  | "too-deep"
  /** The hole is so wide that less than half a thread would be left to hold a screw. */
  | "hole-too-wide";

export interface ThreadPlan {
  /** Radius the tool's middle goes round at on each pass, mm, growing. */
  radii: number[];
  turns: number;
  /** Lowest point any part of the tool gets to, mm below the surface (negative). */
  lowest: number;
}

/** The thread's pitch diameter: where groove and ridge are equally wide. */
export const pitchDiameter = (diameter: number, pitch: number): number =>
  diameter - ((3 * Math.sqrt(3)) / 8) * pitch;

/** Middle of the tooth above the very end of the tool, mm: half the tooth's height at the neck. */
function toothOffset(c: ThreadCutter): number {
  return c.tipFlat / 2 + ((c.diameter - c.neckDiameter) / 2) * TAN30;
}

/** Lowest point any part of the tool gets to, mm below the surface (negative). */
export function threadLowest(cut: Pick<ThreadCut, "depth" | "pitch">, c: ThreadCutter): number {
  return -(cut.depth + cut.pitch / 4 + toothOffset(c));
}

/**
 * How wide the groove really is, at `radius` from the hole's middle, when the
 * cutter's own middle goes round at `path` and climbs one `pitch` a turn, mm.
 *
 * The tooth passes a given spot on the wall squarely once a turn, and that alone
 * would leave its own shape. But it also touches that spot shortly before and after,
 * a little lower and a little higher, so this takes the widest of all of them.
 */
export function grooveWidth(
  radius: number,
  path: number,
  c: Pick<ThreadCutter, "diameter" | "tipFlat">,
  pitch: number,
): number {
  const R = c.diameter / 2;
  const half = (turn: number): number => {
    const from = Math.sqrt(radius * radius + path * path - 2 * radius * path * Math.cos(turn));
    return from > R
      ? -Infinity
      : c.tipFlat / 2 + (R - from) * TAN30 + (pitch * turn) / (2 * Math.PI);
  };
  let best = half(0);
  if (best === -Infinity) return 0;
  const STEPS = 720;
  let at = 0;
  for (let i = 1; i <= STEPS; i++) {
    const w = half((i / STEPS) * Math.PI);
    if (w > best) {
      best = w;
      at = i;
    }
  }
  // Between the two neighbours of the best sample, so the answer is not a step's worth out.
  let lo = (Math.max(0, at - 1) / STEPS) * Math.PI;
  let hi = (Math.min(STEPS, at + 1) / STEPS) * Math.PI;
  for (let i = 0; i < 40; i++) {
    const a = lo + (hi - lo) / 3;
    const b = hi - (hi - lo) / 3;
    if (half(a) < half(b)) lo = a;
    else hi = b;
  }
  return 2 * Math.max(best, half((lo + hi) / 2));
}

/**
 * The radius the tool's middle goes round at for a full thread, mm: where the groove
 * is as wide as it should be, or further out if its floor would not clear the screw
 * there. That happens with a tooth about as blunt as the standard's own.
 */
export function threadPathRadius(
  cut: Pick<ThreadCut, "diameter" | "pitch" | "larger">,
  c: Pick<ThreadCutter, "diameter" | "tipFlat">,
): number {
  const at = pitchDiameter(cut.diameter, cut.pitch) / 2;
  const want = cut.pitch / 2;
  // Square on, the tooth alone is wide enough here; the climb only ever adds to it.
  let hi = at + (want - c.tipFlat) / (2 * TAN30) - c.diameter / 2;
  let lo = Math.max(0, at - c.diameter / 2);
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2;
    if (grooveWidth(at, mid, c, cut.pitch) < want) lo = mid;
    else hi = mid;
  }
  return Math.max((lo + hi) / 2, (cut.diameter - c.diameter) / 2) + cut.larger / 2;
}

/** Work out the passes, or say what is wrong with this cutter, hole and thread. */
export function planThread(cut: ThreadCut, c: ThreadCutter): ThreadPlan | { problem: ThreadProblem } {
  const lengths = [cut.diameter, cut.pitch, cut.hole, cut.depth, c.diameter, c.neckDiameter, c.reach];
  const pitchDia = pitchDiameter(cut.diameter, cut.pitch);
  if (
    !lengths.every((v) => Number.isFinite(v) && v > 0) ||
    !Number.isFinite(cut.larger) ||
    !(Number.isFinite(c.tipFlat) && c.tipFlat >= 0) ||
    !(Number.isInteger(cut.passes) && cut.passes >= 1 && cut.passes <= 50) ||
    c.neckDiameter >= c.diameter ||
    pitchDia <= 0
  )
    return { problem: "bad-size" };

  const toolR = c.diameter / 2;
  const holeR = cut.hole / 2;
  if (toolR + THREAD_CLEARANCE > holeR) return { problem: "cutter-too-wide" };
  if (cut.hole >= pitchDia) return { problem: "hole-too-wide" };
  if (c.tipFlat >= cut.pitch / 2) return { problem: "tip-too-wide" };
  const full = threadPathRadius(cut, c);
  const looser = (grooveWidth(pitchDia / 2, full - cut.larger / 2, c, cut.pitch) - cut.pitch / 2) / TAN30;
  if (looser > MAX_LOOSE * cut.pitch) return { problem: "tip-too-wide" };
  if (full + c.neckDiameter / 2 + THREAD_CLEARANCE > holeR) return { problem: "neck-rubs" };

  // Up past the surface until the tooth is clear of it, in whole turns, so every
  // pass and every later run starts at the same height and the same side.
  const clear = grooveWidth(holeR, full, c, cut.pitch) / 2;
  const turns = Math.max(1, Math.ceil((cut.depth + clear) / cut.pitch));
  const lowest = threadLowest(cut, c);
  if (-lowest > c.reach) return { problem: "too-deep" };

  // The deeper a pointed tooth goes the wider it cuts, so equal steps would leave
  // the last one the most metal. These take about the same amount each.
  const touch = holeR - toolR;
  const radii = Array.from(
    { length: cut.passes },
    (_, i) => touch + (full - touch) * Math.sqrt((i + 1) / cut.passes),
  );
  if (cut.springPass) radii.push(full);
  return { radii, turns, lowest };
}

/** Speeds and heights, mm and mm/min. `feedrate` is how fast the cutting EDGE goes. */
export interface ThreadFeeds {
  feedrate: number;
  plungeRate: number;
  safeZ: number;
}

/**
 * The feed to post for the tool's middle so that the edge moves at `feed`. Going
 * round inside a small hole the edge travels much further than the middle: 3.7
 * times as far for M4 with a 3 mm cutter.
 */
export function middleFeed(feed: number, path: number, cutterDiameter: number): number {
  return (feed * path) / (path + cutterDiameter / 2);
}

/**
 * The moves for one threaded hole about (cx, cy), from safe Z back to safe Z.
 *
 * The tool goes round anticlockwise, which with a normal spindle is climb cutting
 * inside a hole; so a right-hand thread is cut from the bottom up and a left-hand
 * one from the top down. It eases in and out over half a turn and rises or falls
 * with the thread as it does, so the way in stays inside the groove. It goes up and
 * down only in the middle of the hole: lifting at the wall would tear out every turn.
 */
export function threadMoves(
  cx: number,
  cy: number,
  cut: ThreadCut,
  c: ThreadCutter,
  plan: ThreadPlan,
  feeds: ThreadFeeds,
  ox: number,
  oy: number,
  zOff: number,
): string[] {
  const offset = toothOffset(c);
  /** Z word for the end of the tool when the tooth is at `z`. */
  const at = (z: number): string => Z(z - offset, zOff);
  const up = cut.hand === "right" ? 1 : -1;
  const first = up > 0 ? -cut.depth : -cut.depth + plan.turns * cut.pitch;
  const last = first + up * plan.turns * cut.pitch;
  const ease = (up * cut.pitch) / 4;

  const out = [
    `G0 Z${Z(feeds.safeZ, zOff)}`,
    `G0 X${X(cx, ox)} Y${Y(cy, oy)}`,
    `G0 Z${Z(Math.max(APPROACH, first - ease - offset), zOff)}`,
  ];
  for (const r of plan.radii) {
    const round = n(middleFeed(feeds.feedrate, r, c.diameter));
    const easing = n(middleFeed(feeds.feedrate, r / 2, c.diameter));
    // Down (or back) the middle at a cutting feed, not a rapid: if the hole was never
    // made, the tool meets solid material here.
    out.push(`G1 Z${at(first - ease)} F${n(feeds.plungeRate)}`);
    out.push(`G3 X${X(cx + r, ox)} Y${Y(cy, oy)} I${n(r / 2)} J0 Z${at(first)} F${easing}`);
    for (let t = 1; t <= plan.turns; t++) {
      const z = at(first + up * t * cut.pitch);
      out.push(`G3 X${X(cx + r, ox)} Y${Y(cy, oy)} I${n(-r)} J0 Z${z} F${round}`);
    }
    out.push(`G3 X${X(cx, ox)} Y${Y(cy, oy)} I${n(-r / 2)} J0 Z${at(last + ease)} F${easing}`);
  }
  out.push(`G0 Z${Z(feeds.safeZ, zOff)}`);
  return out;
}
