/**
 * G-code run-time estimator.
 *
 * Parses a generated program and sums the motion time. It reads the *output* of
 * {@link ./gcode} and {@link ./lasergcode} rather than the toolpaths, so a single
 * estimator covers mill, laser, and rotary jobs and always agrees with what was
 * actually posted.
 *
 * Two models, chosen by whether the caller knows how the machine moves:
 *
 *  - **Constant feed** (no {@link MachineMotion}): linear/arc feed moves at their
 *    modal feed rate, rapids at one fixed rate. A *ballpark* — acceleration is
 *    not modelled, so a program with many tiny moves or direction reversals runs
 *    slower on real hardware.
 *  - **Machine motion** (a {@link MachineMotion} with anything set): per-axis
 *    speed limits, and — when an acceleration is given — a look-ahead planner
 *    shaped like GRBL's, so corners and reversals cost what they cost. See
 *    {@link planChain} for what it does and does not model.
 *
 * Both share one scanner ({@link scanMoves}), so they cannot disagree about what
 * the program says; only what they do with each move differs.
 *
 * Scope / assumptions (this estimates OUR G-code, not arbitrary G-code):
 *  - Absolute distance mode (G90) — the app never emits G91.
 *  - Arc centres are incremental I/J (GRBL default), the only form emitted.
 *  - G94 units/min feed by default; G93 inverse-time (rotary) is honoured — an
 *    inverse-time move takes 1/F minutes regardless of length.
 *  - Dwell (G4 P, in seconds — the GRBL and LinuxCNC reading) is counted, as
 *    working time: the tufting post waits for its gun to reach speed before
 *    every run, and on a fill that is hundreds of waits. Tool-change pauses
 *    depend on the operator and are not counted.
 */

import { wordMap } from "./gcodeWords";

/** Default rapid (G0) traverse rate, mm/min, when the caller doesn't supply one. */
export const DEFAULT_RAPID_RATE = 3000;

/**
 * Junction deviation (mm) the planner assumes — GRBL's own default (`$11`). It
 * sets how fast a corner may be taken: a larger value rounds corners off more.
 * Deliberately a constant rather than a setting: it is a controller-tuning knob
 * almost nobody has looked at, and asking for it would make the other three
 * numbers harder to fill in.
 */
export const JUNCTION_DEVIATION = 0.01;

/**
 * How the machine actually moves, from its owner. Every field is optional and an
 * absent one means "not told" — never a guess. All three are controller
 * settings, quoted in mm whatever unit the drawing uses (GRBL `$110`–`$112`,
 * `$120`).
 */
export interface MachineMotion {
  /** Fastest X/Y axis speed, mm/min. */
  rapidXY?: number;
  /** Fastest Z axis speed, mm/min — usually well below XY on a router. */
  rapidZ?: number;
  /** Acceleration, mm/s². Without it, corners and reversals cost nothing. */
  accel?: number;
}

export interface TimeEstimateOptions {
  /** Rapid (G0) rate in mm/min. Default {@link DEFAULT_RAPID_RATE}. */
  rapidRate?: number;
  /** The machine's real speeds; absent / empty = the constant-feed ballpark. */
  motion?: MachineMotion | null;
}

export interface TimeEstimate {
  /** Total run time, seconds. */
  seconds: number;
  /** Time in cutting moves (G1/G2/G3), seconds. */
  cutSeconds: number;
  /** Time in rapid moves (G0), seconds. */
  rapidSeconds: number;
}

type V3 = [number, number, number];

/** Swept angle (0, 2π] from `a0` to `a1` in the given direction (+1 = CCW/G3). */
function sweptAngle(a0: number, a1: number, ccw: boolean): number {
  let d = ccw ? a1 - a0 : a0 - a1;
  const TWO_PI = 2 * Math.PI;
  while (d <= 1e-9) d += TWO_PI; // a full-circle arc (start==end) reads as 2π
  return d;
}

function unit(dx: number, dy: number, dz: number): V3 {
  const l = Math.hypot(dx, dy, dz);
  return l > 0 ? [dx / l, dy / l, dz / l] : [0, 0, 0];
}

const dot = (a: V3, b: V3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const maxAbs = (v: V3): number => Math.max(Math.abs(v[0]), Math.abs(v[1]), Math.abs(v[2]));

/** One resolved move. The scanner reuses a single object, so a consumer that
 *  keeps a move past its callback must copy what it needs. */
interface ScanMove {
  motion: 0 | 1 | 2 | 3;
  /** Path length, mm, including any helical Z. */
  len: number;
  /** The modal feed, as written (mm/min, or 1/min under G93). */
  feed: number;
  /** G93 was active. */
  inverse: boolean;
  /** Unit tangent entering / leaving the move. Only filled when asked for. */
  ein: V3;
  eout: V3;
}

/**
 * Walk a program once, resolving each move's modal state, length and (when
 * `wantTangents`) end tangents. `onStop` fires for any line that makes a real
 * controller finish what it has queued before going on — a spindle or tool word
 * — because motion planned across one is not planned at all.
 */
function scanMoves(
  gcode: string,
  wantTangents: boolean,
  onMove: (m: ScanMove) => void,
  onStop: () => void,
  onDwell: (seconds: number) => void = () => {},
): void {
  let x = 0;
  let y = 0;
  let z = 0;
  let feed = 0; // mm/min (G94) or inverse-time 1/min (G93)
  let motion: 0 | 1 | 2 | 3 | null = null;
  let inverseTime = false; // G93
  const m: ScanMove = {
    motion: 0,
    len: 0,
    feed: 0,
    inverse: false,
    ein: [0, 0, 0],
    eout: [0, 0, 0],
  };

  for (const raw of gcode.split("\n")) {
    const w = wordMap(raw);
    if (w.size === 0) continue;

    // GRBL empties its planner before it changes the spindle or the tool, so no
    // junction speed carries across one. M (spindle/coolant/tool change), T, and
    // an S word on its own all qualify.
    if (w.has("M") || w.has("T") || w.has("S")) onStop();

    // A dwell finishes everything queued, then waits. Not modal, and not motion.
    if (w.get("G") === 4) {
      onStop();
      const p = w.get("P");
      if (p !== undefined && p > 0 && Number.isFinite(p)) onDwell(p);
      continue;
    }

    // Modal G-words: motion mode + feed mode. A line may restate G90/G17/etc. too.
    if (w.has("G")) {
      const g = w.get("G")!;
      if (g === 0 || g === 1 || g === 2 || g === 3) motion = g;
      else if (g === 93) inverseTime = true;
      else if (g === 94) inverseTime = false;
    }
    if (w.has("F")) feed = w.get("F")!;

    const hasMove = w.has("X") || w.has("Y") || w.has("Z") || w.has("I") || w.has("J");
    if (motion === null || !hasMove) continue;

    const nx = w.has("X") ? w.get("X")! : x;
    const ny = w.has("Y") ? w.get("Y")! : y;
    const nz = w.has("Z") ? w.get("Z")! : z;

    let dist: number;
    if (motion === 2 || motion === 3) {
      // Arc: centre is incremental (I,J) from the current point.
      const cx = x + (w.get("I") ?? 0);
      const cy = y + (w.get("J") ?? 0);
      const r = Math.hypot(x - cx, y - cy);
      const closed = Math.hypot(nx - x, ny - y) < 1e-6;
      const sweep = closed
        ? 2 * Math.PI
        : sweptAngle(Math.atan2(y - cy, x - cx), Math.atan2(ny - cy, nx - cx), motion === 3);
      const arcXY = r * sweep;
      dist = Math.hypot(arcXY, nz - z); // include any helical Z component
      if (wantTangents) {
        const ccw = motion === 3;
        const tan = (px: number, py: number): [number, number] => {
          const rx = px - cx;
          const ry = py - cy;
          const l = Math.hypot(rx, ry) || 1;
          return ccw ? [-ry / l, rx / l] : [ry / l, -rx / l];
        };
        const [t0x, t0y] = tan(x, y);
        const [t1x, t1y] = tan(nx, ny);
        // A helix climbs as it turns: split the tangent between XY and Z by how
        // much of the path length each accounts for.
        const sXY = dist > 0 ? arcXY / dist : 1;
        const sZ = dist > 0 ? (nz - z) / dist : 0;
        m.ein = unit(t0x * sXY, t0y * sXY, sZ);
        m.eout = unit(t1x * sXY, t1y * sXY, sZ);
      }
    } else {
      dist = Math.hypot(nx - x, ny - y, nz - z);
      if (wantTangents) {
        const u = unit(nx - x, ny - y, nz - z);
        m.ein = u;
        m.eout = u;
      }
    }

    m.motion = motion;
    m.len = dist;
    m.feed = feed;
    m.inverse = inverseTime;
    onMove(m);

    x = nx;
    y = ny;
    z = nz;
  }
}

/** A usable setting: present, finite and positive. Anything else is "not told". */
const given = (n: number | undefined): n is number =>
  n !== undefined && n > 0 && Number.isFinite(n);

/** True when the caller told us anything about how the machine moves. */
function hasMotion(motion: MachineMotion | null | undefined): motion is MachineMotion {
  return !!motion && (given(motion.rapidXY) || given(motion.rapidZ) || given(motion.accel));
}

/**
 * Estimate the run time of a G-code program. Unknown/non-motion lines (comments,
 * G21/G90, M-codes, S/T words) are skipped. Returns all-zero for empty input.
 *
 * With no {@link MachineMotion} this is the constant-feed ballpark, exactly as it
 * always was; with one it uses the machine's own speeds.
 */
export function estimateGCodeTime(gcode: string, opts: TimeEstimateOptions = {}): TimeEstimate {
  const rapidRate = opts.rapidRate && opts.rapidRate > 0 ? opts.rapidRate : DEFAULT_RAPID_RATE;
  if (hasMotion(opts.motion)) return estimateWithMotion(gcode, rapidRate, opts.motion);

  let cutMin = 0;
  let rapidMin = 0;
  scanMoves(
    gcode,
    false,
    (m) => {
      if (m.motion === 0) {
        rapidMin += m.len / rapidRate;
      } else if (m.inverse) {
        // G93: the move takes 1/F minutes, independent of length.
        if (m.feed > 0) cutMin += 1 / m.feed;
      } else if (m.feed > 0) {
        cutMin += m.len / m.feed;
      }
    },
    () => {},
    (seconds) => {
      cutMin += seconds / 60;
    },
  );

  const cutSeconds = cutMin * 60;
  const rapidSeconds = rapidMin * 60;
  return { seconds: cutSeconds + rapidSeconds, cutSeconds, rapidSeconds };
}

/** A move reduced to what the planner needs. Speeds are mm/s. */
interface Block {
  len: number;
  /** The speed this block wants to cruise at. */
  vnom: number;
  ein: V3;
  eout: V3;
  /** An arc's direction turns throughout it, so no axis-share boost applies. */
  arc: boolean;
  rapid: boolean;
}

function estimateWithMotion(
  gcode: string,
  rapidRate: number,
  motion: MachineMotion,
): TimeEstimate {
  const xy = given(motion.rapidXY) ? motion.rapidXY / 60 : undefined; // mm/s
  const zr = given(motion.rapidZ) ? motion.rapidZ / 60 : undefined;
  const accel = given(motion.accel) ? motion.accel : undefined;
  const legacyRapid = rapidRate / 60;

  // No axis may exceed its own limit, so a move's path speed is the tightest of
  // (limit ÷ that axis's share of the direction) — which is how a diagonal rapid
  // ends up faster than either axis alone, and a Z-only one as slow as Z is.
  const axisCap = (u: V3, xyLimit: number, zLimit: number): number => {
    let cap = Number.POSITIVE_INFINITY;
    if (Math.abs(u[0]) > 1e-9) cap = Math.min(cap, xyLimit / Math.abs(u[0]));
    if (Math.abs(u[1]) > 1e-9) cap = Math.min(cap, xyLimit / Math.abs(u[1]));
    if (Math.abs(u[2]) > 1e-9) cap = Math.min(cap, zLimit / Math.abs(u[2]));
    return cap;
  };
  const rapidSpeed = (u: V3): number =>
    // Neither rapid limit given: keep the single fixed path speed, so setting only
    // an acceleration changes nothing about how rapids were already timed.
    xy === undefined && zr === undefined
      ? legacyRapid
      : axisCap(u, xy ?? legacyRapid, zr ?? legacyRapid);
  // A feed move is capped only by limits the user actually gave.
  const feedCap = (u: V3): number =>
    axisCap(u, xy ?? Number.POSITIVE_INFINITY, zr ?? Number.POSITIVE_INFINITY);

  let cut = 0;
  let rapid = 0;
  // Only an acceleration makes neighbouring moves depend on each other, so only
  // then are they gathered into a run to be planned together.
  let chain: Block[] = [];
  const flush = (): void => {
    if (chain.length === 0) return;
    const seconds = planChain(chain, accel!);
    for (let i = 0; i < chain.length; i++) {
      if (chain[i].rapid) rapid += seconds[i];
      else cut += seconds[i];
    }
    chain = [];
  };

  scanMoves(
    gcode,
    true, // the axis caps need each move's direction, with or without acceleration
    (m) => {
      if (m.inverse && m.motion !== 0) {
        // G93 (rotary wrap): fixed 1/F, and it neither joins nor is joined by its
        // neighbours' planning.
        if (accel !== undefined) flush();
        if (m.feed > 0) cut += 60 / m.feed;
        return;
      }
      if (!(m.len > 1e-9)) return;
      let vnom: number;
      if (m.motion === 0) {
        vnom = rapidSpeed(m.ein);
      } else {
        const f = m.feed > 0 ? m.feed / 60 : 0;
        vnom = Math.min(f, m.motion === 1 ? feedCap(m.ein) : Number.POSITIVE_INFINITY);
      }
      if (!(vnom > 0) || !Number.isFinite(vnom)) return;
      if (accel === undefined) {
        const s = m.len / vnom;
        if (m.motion === 0) rapid += s;
        else cut += s;
        return;
      }
      // `ein`/`eout` are fresh arrays per move (never mutated afterwards), so
      // holding them past this callback is safe.
      chain.push({
        len: m.len,
        vnom,
        ein: m.ein,
        eout: m.eout,
        arc: m.motion === 2 || m.motion === 3,
        rapid: m.motion === 0,
      });
    },
    () => {
      if (accel !== undefined) flush();
    },
    (seconds) => {
      cut += seconds;
    },
  );
  if (accel !== undefined) flush();

  return { seconds: cut + rapid, cutSeconds: cut, rapidSeconds: rapid };
}

/**
 * Per-block seconds for a run of moves the controller plans together.
 *
 * Shaped like GRBL's planner, because that is the controller this app mostly
 * posts to: each corner has a maximum safe speed set by how sharp it is
 * (junction deviation); the run starts and ends at rest; and each block's entry
 * and exit speeds are then limited by what it can accelerate to and brake from
 * in its own length — a backward pass for braking, a forward pass for speeding up.
 *
 *  - Collinear moves have no corner, so the thousands of tiny chords of a curve
 *    cost nothing extra. An **arc is one block**: only its two ends have a
 *    junction, never the points inside it.
 *  - A 180° reversal stops completely, which is what a raster's row ends are.
 *
 * What it does NOT model, so the estimate stays optimistic in these cases:
 *  - A real controller plans over a bounded buffer (15–128 blocks), so a long
 *    run of tiny moves cannot all be looked ahead at once and runs slower.
 *  - One acceleration serves every axis; GRBL has one per axis.
 *  - Controllers that blend paths differently (LinuxCNC's G64) do not behave like
 *    this, though it is a better ballpark for them than no acceleration at all.
 */
function planChain(chain: Block[], accel: number): number[] {
  const n = chain.length;
  // How fast this block can speed up along its own path: an axis only has to
  // supply its share of the direction, so a diagonal move accelerates harder.
  const pathAccel = chain.map((b) => (b.arc ? accel : accel / Math.max(maxAbs(b.ein), 1e-9)));

  // v[i] is the speed entering block i (v[n] is the speed leaving the last one).
  const v = new Float64Array(n + 1); // starts and ends at rest
  for (let i = 1; i < n; i++) {
    v[i] = Math.min(
      junctionSpeed(chain[i - 1].eout, chain[i].ein, accel),
      chain[i - 1].vnom,
      chain[i].vnom,
    );
  }
  for (let i = n - 1; i >= 0; i--) {
    v[i] = Math.min(v[i], Math.sqrt(v[i + 1] ** 2 + 2 * pathAccel[i] * chain[i].len));
  }
  for (let i = 0; i < n; i++) {
    v[i + 1] = Math.min(v[i + 1], Math.sqrt(v[i] ** 2 + 2 * pathAccel[i] * chain[i].len));
  }

  const out = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    out[i] = blockSeconds(v[i], v[i + 1], chain[i].vnom, pathAccel[i], chain[i].len);
  }
  return out;
}

/**
 * Fastest speed (mm/s) a corner can be taken at, GRBL's formula: the sharper the
 * turn the slower, down to zero for a full reversal, and unlimited for a straight
 * continuation. `a` is the acceleration the corner may use.
 */
function junctionSpeed(exit: V3, entry: V3, a: number): number {
  const cosTheta = -dot(exit, entry);
  if (cosTheta > 0.999999) return 0; // doubling back
  if (cosTheta < -0.999999) return Number.POSITIVE_INFINITY; // straight on
  // GRBL scales the acceleration to the corner's own direction (the vector that
  // bisects the turn), not the path's.
  const jv = unit(exit[0] - entry[0], exit[1] - entry[1], exit[2] - entry[2]);
  const aj = a / Math.max(maxAbs(jv), 1e-9);
  const s = Math.sqrt(0.5 * (1 - cosTheta));
  return Math.sqrt((aj * JUNCTION_DEVIATION * s) / (1 - s));
}

/**
 * Seconds for one block entering at `vin`, leaving at `vout`, wanting to cruise at
 * `vnom`: speed up, hold, brake — or, when the block is too short to reach cruise,
 * speed up to a peak and brake straight away.
 */
function blockSeconds(vin: number, vout: number, vnom: number, a: number, len: number): number {
  const up = (vnom * vnom - vin * vin) / (2 * a);
  const down = (vnom * vnom - vout * vout) / (2 * a);
  if (up + down <= len) {
    return (vnom - vin) / a + (vnom - vout) / a + (len - up - down) / vnom;
  }
  const peak = Math.sqrt((2 * a * len + vin * vin + vout * vout) / 2);
  return (peak - vin) / a + (peak - vout) / a;
}

/**
 * Compute the estimate for a program held as header+body `lines` and splice an
 * "; Estimated run time" comment into the header (just before the `G21` setup
 * line, else at the top). Mutates `lines` in place. The comment is inert, so a
 * later re-estimate of the same program is unaffected.
 */
export function insertTimeEstimateComment(lines: string[], opts?: TimeEstimateOptions): void {
  const e = estimateGCodeTime(lines.join("\n"), opts);
  if (!(e.seconds > 0)) return; // nothing moved (e.g. "; No toolpaths")
  const comment = `; Estimated run time: ${formatDuration(e.seconds)} (cut ${formatDuration(
    e.cutSeconds,
  )}, rapid ${formatDuration(e.rapidSeconds)})`;
  const at = lines.findIndex((l) => /^\s*G21\b/.test(l));
  if (at >= 0) lines.splice(at, 0, comment);
  else lines.unshift(comment);
}

/**
 * Human-readable duration: "45 s", "12 min", "1 h 23 min". Rounds to whole
 * seconds under a minute, whole minutes under an hour, and h + min above.
 */
export function formatDuration(seconds: number): string {
  if (!(seconds > 0)) return "0 s";
  const s = Math.round(seconds);
  if (s < 60) return `${s} s`;
  const totalMin = Math.round(seconds / 60);
  if (totalMin < 60) return `${totalMin} min`;
  const h = Math.floor(totalMin / 60);
  const min = totalMin % 60;
  return min ? `${h} h ${min} min` : `${h} h`;
}
