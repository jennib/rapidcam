/**
 * A CNC tufting machine, and the one question the planner asks of it: which way
 * can the gun face?
 *
 * The machine this was designed from (a modified AK Duo on a grblHAL gantry):
 *
 *   - X runs left ↔ right across a vertical frame of stretched cloth.
 *   - Y runs up ↔ down, and while the needle is in the cloth it may only go UP.
 *   - Z moves the gun into the cloth to stitch and back out to travel.
 *   - A turns the gun so it points the way it travels. Some angles are blocked
 *     by the machine's own frame, so the gun turns only within a set range.
 *     It was first described as turning only out of the cloth; its owner then
 *     reported it can turn on the spot with the needle in, from the last
 *     point it sewed — hence `pivotInCloth`, a setting either way.
 *
 * Those two rules — "Y only goes up" and "A only reaches some angles" — are the
 * whole difficulty, and they are really one rule seen twice: a tufting gun can
 * only travel the way it points, so the angles it can reach ARE the directions
 * a stitch can run in. Every routine here answers that question for a given
 * direction of travel, and nothing else in the planner needs to know which
 * kind of gun it is driving.
 *
 * Machine configuration, so it lives with the machine, not the design (see
 * SETTINGS_MODEL.md): it arrives at the generator as an option and is never
 * written into a `.rcam`.
 */

/** How the gun turns: to a fixed set of angles, or freely within a range. */
export type TuftTurnMode = "stops" | "free";

export interface TuftMachine {
  /**
   * Z with the needle at working depth: the gun's foot pressed against the
   * cloth. Absolute, in the machine's own sign — the planner never assumes
   * which way "into the cloth" is, it only moves between this and `clearZ`.
   */
  workZ: number;
  /** Z with the needle clear of the cloth, for travelling and turning. */
  clearZ: number;
  /** Feed for pushing the needle into the cloth, mm/min. */
  plungeFeed: number;
  /** How the gun turns. */
  turn: TuftTurnMode;
  /**
   * The machine's A0 points left instead of right: A0 travels toward -X, A90 up,
   * A180 toward +X, positive clockwise seen from the gun's side. For a machine
   * whose A limit switch is on the left, so homing lands on A0 without a jog.
   * Only the A words change (see {@link plannerFrame}); `stops`, `aMin` and
   * `aMax` stay the numbers this machine's A reads.
   */
  aZeroLeft: boolean;
  /**
   * `turn: "stops"` — the angles the gun can be set to, in degrees. A0 means
   * the gun travels toward +X (right), A90 up (+Y), A180 left; positive is
   * counter-clockwise as seen from the gun's side of the cloth (`aZeroLeft`
   * reverses that). A line is stitched with the gun at the nearest stop; the gun
   * only turns while it is out of the cloth.
   */
  stops: number[];
  /** `turn: "free"` — lowest angle the gun can reach, degrees (same convention as `stops`). */
  aMin: number;
  /** `turn: "free"` — highest angle the gun can reach, degrees. */
  aMax: number;
  /**
   * `turn: "free"` — the gun turns while it stitches through curves and gentle
   * bends, and lifts out of the cloth to turn at a corner sharper than this
   * (degrees). The tangential-knife convention.
   */
  liftAngle: number;
  /**
   * Where one run ends and the next starts at the same point, turn the gun
   * there with the needle still in the cloth, instead of lifting out, turning
   * and going back in. Only a pure turn: XY stands still while A moves. Off =
   * the needle comes out for every turn the gun can't make while stitching.
   */
  pivotInCloth: boolean;
  /**
   * Stop the gun for a turn in place and start it again after. A gun left
   * running punches the same spot for the whole turn. Needs both a Gun on and
   * a Gun off command: with either blank there is no way to stop it and start
   * it again, and the turn is posted without.
   */
  stopGunToTurn: boolean;
  /**
   * How fast the gun turns when it turns on its own, degrees a minute: in place,
   * and at the start of a run with the needle out. 0 = as fast as the controller
   * rapids A.
   */
  turnFeed: number;
  /** Y may only move up while the needle is in the cloth. */
  yUpOnly: boolean;
  /**
   * Mirror the design left ↔ right. A rug is tufted from its BACK — the pile
   * comes out on the far side of the cloth — so a design drawn the way the
   * finished rug should look has to be stitched mirrored, or lettering comes
   * out backwards.
   */
  mirror: boolean;
  /** G-code that starts the gun (one or more lines). Empty = the gun is run by hand. */
  gunOn: string;
  /** G-code that stops the gun. */
  gunOff: string;
  /** Seconds to wait after starting the gun before it moves. */
  gunDelay: number;
  /**
   * Seconds to wait after stopping the gun before the needle lifts. A gun
   * coasts to a stop; one with a needle and a scissor working in turn has to
   * come to rest with both out of the cloth, or lifting Z drags the cloth with
   * it. 0 = lift straight away.
   */
  gunOffDelay: number;
  /**
   * How the program asks for the next yarn. `pause`: an M0 before every
   * toolpath but the first, for the operator to rethread and press cycle start.
   * `m6`: `T<n> M6`, numbering the yarns 1, 2, 3… in order, for a controller
   * that runs its own tool-change routine (a macro, a second gun). The first
   * yarn is selected too, as a mill posts its first tool: a changer has to be
   * told which one to start with.
   */
  yarnChange: TuftYarnChange;
}

/** How a yarn change is posted: an M0 pause, or a T/M6 tool change. */
export type TuftYarnChange = "pause" | "m6";

/**
 * The defaults are the machine described above: five stops a quarter-turn
 * apart across the top half, Y up only, a spindle-relay gun. Z is zeroed with
 * the gun's foot touching the cloth, like touching off a cutter on the stock.
 */
export const TUFT_MACHINE_DEFAULTS: Readonly<TuftMachine> = Object.freeze({
  workZ: -2,
  clearZ: 15,
  plungeFeed: 500,
  turn: "stops",
  aZeroLeft: false,
  stops: [0, 45, 90, 135, 180],
  aMin: 0,
  aMax: 180,
  liftAngle: 30,
  // A tufting user's machine (AK Duo, grblHAL): "the needle doesn't need to
  // retract to change angle if it starts from the last sewn point".
  pivotInCloth: true,
  // A tufting user's machine, on video: left running, the gun keeps sewing for
  // the whole turn. Profiles saved before this existed stay as they were (see
  // getTuftMachine).
  stopGunToTurn: true,
  // Zero, so a turn is the rapid it always was until someone asks otherwise.
  turnFeed: 0,
  yUpOnly: true,
  mirror: true,
  gunOn: "M3 S1000",
  gunOff: "M5",
  gunDelay: 0.5,
  // Zero, so a program posted before this setting existed posts the same.
  gunOffDelay: 0,
  yarnChange: "pause",
});

const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/**
 * Read a stop list as typed — "0, 45, 90, 135, 180" — into sorted, de-duplicated
 * degrees. Anything that isn't a number is dropped rather than refused, so a
 * stray trailing comma costs nothing; an empty result is the caller's to reject.
 */
export function parseStops(text: string): number[] {
  const out: number[] = [];
  for (const tok of text.split(/[\s,;]+/)) {
    if (tok === "") continue;
    const v = Number(tok);
    if (Number.isFinite(v) && v >= -360 && v <= 360) out.push(v);
  }
  return [...new Set(out)].sort((a, b) => a - b);
}

/** A stop list the way a person types it back. */
export function formatStops(stops: readonly number[]): string {
  return stops.map((s) => String(s)).join(", ");
}

/**
 * Settings fit to plan with: every field present and in range. Stored settings
 * come from localStorage, which can hold anything — an older shape, a hand edit
 * — so the planner never reads them raw.
 *
 * Nothing here guesses at intent beyond "this cannot be used": a reversed Z
 * pair is somebody's machine, not a typo, and stays as it is.
 */
export function sanitizeTuftMachine(raw: unknown): TuftMachine {
  const r = (raw && typeof raw === "object" ? raw : {}) as Partial<Record<keyof TuftMachine, unknown>>;
  const d = TUFT_MACHINE_DEFAULTS;
  const num = (v: unknown, def: number): number => (finite(v) ? v : def);

  const workZ = num(r.workZ, d.workZ);
  let clearZ = num(r.clearZ, d.clearZ);
  // Equal Z positions would stitch and travel at the same height: dragging the
  // needle across the cloth between shapes. Fall back rather than post that.
  if (Math.abs(clearZ - workZ) < 0.01) clearZ = workZ + (d.clearZ - d.workZ);

  const stops = Array.isArray(r.stops)
    ? parseStops(r.stops.filter(finite).join(","))
    : typeof r.stops === "string"
      ? parseStops(r.stops)
      : [];

  let aMin = num(r.aMin, d.aMin);
  let aMax = num(r.aMax, d.aMax);
  if (aMax < aMin) [aMin, aMax] = [aMax, aMin];
  // A range of a full turn or more is "anywhere"; more than that adds nothing
  // and would make the same direction reachable at two A values.
  if (aMax - aMin > 360) aMax = aMin + 360;
  if (aMax - aMin < 1e-6) aMax = aMin + 1;

  return {
    workZ,
    clearZ,
    plungeFeed: Math.max(1, num(r.plungeFeed, d.plungeFeed)),
    turn: r.turn === "free" ? "free" : "stops",
    aZeroLeft: r.aZeroLeft === true,
    stops: stops.length > 0 ? stops : [...d.stops],
    aMin,
    aMax,
    liftAngle: Math.min(180, Math.max(1, num(r.liftAngle, d.liftAngle))),
    pivotInCloth: typeof r.pivotInCloth === "boolean" ? r.pivotInCloth : d.pivotInCloth,
    stopGunToTurn: typeof r.stopGunToTurn === "boolean" ? r.stopGunToTurn : d.stopGunToTurn,
    turnFeed: Math.max(0, num(r.turnFeed, d.turnFeed)),
    yUpOnly: typeof r.yUpOnly === "boolean" ? r.yUpOnly : d.yUpOnly,
    mirror: typeof r.mirror === "boolean" ? r.mirror : d.mirror,
    gunOn: typeof r.gunOn === "string" ? r.gunOn : d.gunOn,
    gunOff: typeof r.gunOff === "string" ? r.gunOff : d.gunOff,
    gunDelay: Math.max(0, Math.min(30, num(r.gunDelay, d.gunDelay))),
    gunOffDelay: Math.max(0, Math.min(30, num(r.gunOffDelay, d.gunOffDelay))),
    yarnChange: r.yarnChange === "m6" ? "m6" : "pause",
  };
}

/**
 * An `aZeroLeft` machine's A word ↔ the planner's angle; each is the other's
 * mirror, so this one function goes both ways.
 */
export const flipA = (a: number): number => 180 - a;

/**
 * The machine as the planner reckons it: A0 toward +X, whatever the machine's A
 * reads. Everything between the settings and the program plans in this frame,
 * and only the A words written and read back are translated. Reads as an ordinary
 * machine, so asking twice changes nothing.
 */
export function plannerFrame(m: TuftMachine): TuftMachine {
  if (!m.aZeroLeft) return m;
  return {
    ...m,
    aZeroLeft: false,
    stops: m.stops.map(flipA).sort((p, q) => p - q),
    aMin: flipA(m.aMax),
    aMax: flipA(m.aMin),
  };
}

// --- directions ---------------------------------------------------------------

const DEG = 180 / Math.PI;

/** Signed smallest turn from `from` to `to`, degrees, in (-180, 180]. */
export function turnBetween(from: number, to: number): number {
  let d = (((to - from) % 360) + 360) % 360;
  if (d > 180) d -= 360;
  return d;
}

/**
 * How far a stitch may go DOWN and still count as level, mm. Geometry arrives
 * through transforms and flattening, so a line drawn level is rarely level to
 * the last bit; without a tolerance it would refuse half the horizontal lines
 * in a drawing. The emitter clamps what it lets through, so no program ever
 * moves Y down by even this much while stitching.
 */
export const Y_LEVEL_TOLERANCE = 1e-6;

/**
 * The hysteresis on a stop, degrees. A curve whose direction wanders around
 * the halfway point between two stops would otherwise flip between them on
 * every segment — a lift, a turn and a re-entry each time. Staying on the
 * current stop until the line is clearly closer to the next one costs at most
 * this much extra misalignment.
 */
const STOP_HYSTERESIS = 3;

/** How far a lone stop reaches either side, degrees, when it has no neighbour to share with. */
const LONE_STOP_REACH = 22.5;

/**
 * The furthest any stop reaches, degrees. A gun more than this far off the
 * line it travels along drags the yarn sideways instead of tufting it, so a
 * line no stop gets within this of is reported rather than stitched — which is
 * what keeps a two-stop gun (0° and 180°) from claiming a vertical line at 90°
 * off just because the gap between its stops is that wide.
 */
const MAX_STOP_REACH = 45;

/**
 * What the planner needs from a gun: the A value for travelling along a
 * direction, and whether it may turn between two A values without lifting.
 */
export interface Gun {
  /**
   * The A value to stitch along (dx, dy) with, or null when the gun cannot
   * travel that way. `near` is the gun's current A, when it has one: a stop gun
   * stays on it while the line is close enough (hysteresis), and a free gun
   * picks the representative nearest it when its range allows two.
   */
  face(dx: number, dy: number, near: number | null): number | null;
  /** May the gun turn from `from` to `to` with the needle in the cloth? */
  turnsWhileStitching(from: number, to: number): boolean;
}

interface StopReach {
  a: number;
  /** Degrees the stop reaches clockwise (below `a`). */
  below: number;
  /** Degrees the stop reaches counter-clockwise (above `a`). */
  above: number;
}

/**
 * Each stop serves the directions closer to it than to its neighbours. The two
 * ends of a set that covers only part of a turn — 0° and 180° of the default —
 * reach outward exactly as far as they reach inward, not halfway round the
 * empty side: a 0° stop must not claim a line running straight down just
 * because nothing else does.
 */
function stopReaches(stops: readonly number[]): StopReach[] {
  const norm = stops.map((a) => ({ a, n: ((a % 360) + 360) % 360 })).sort((p, q) => p.n - q.n);
  if (norm.length === 1) return [{ a: norm[0].a, below: LONE_STOP_REACH, above: LONE_STOP_REACH }];
  const gaps = norm.slice(1).map((p, i) => p.n - norm[i].n);
  const wrapGap = 360 - (norm[norm.length - 1].n - norm[0].n);
  // A set that wraps — stops all the way round — shares the wrap gap like any
  // other. One that covers an arc does not.
  const cyclic = wrapGap <= Math.max(...gaps) + 1e-9;
  return norm.map((p, i) => {
    const prevGap = i > 0 ? gaps[i - 1] : cyclic ? wrapGap : gaps[0];
    const nextGap = i < gaps.length ? gaps[i] : cyclic ? wrapGap : gaps[gaps.length - 1];
    return {
      a: p.a,
      below: Math.min(MAX_STOP_REACH, prevGap / 2),
      above: Math.min(MAX_STOP_REACH, nextGap / 2),
    };
  });
}

function stopGun(stops: readonly number[], yUpOnly: boolean): Gun {
  const reaches = stopReaches(stops);
  const fits = (r: StopReach, dir: number, slack: number): number | null => {
    const d = turnBetween(r.a, dir);
    return d >= -r.below - slack - 1e-9 && d <= r.above + slack + 1e-9 ? Math.abs(d) : null;
  };
  return {
    face(dx, dy, near) {
      if (yUpOnly && dy < -Y_LEVEL_TOLERANCE) return null;
      if (Math.hypot(dx, dy) < 1e-12) return null;
      const dir = Math.atan2(dy, dx) * DEG;
      if (near !== null) {
        const cur = reaches.find((r) => r.a === near);
        if (cur && fits(cur, dir, STOP_HYSTERESIS) !== null) return near;
      }
      let best: number | null = null;
      let bestDev = Infinity;
      for (const r of reaches) {
        const dev = fits(r, dir, 0);
        if (dev !== null && dev < bestDev) {
          bestDev = dev;
          best = r.a;
        }
      }
      return best;
    },
    turnsWhileStitching: (from, to) => from === to,
  };
}

function freeGun(aMin: number, aMax: number, liftAngle: number, yUpOnly: boolean): Gun {
  return {
    face(dx, dy, near) {
      if (yUpOnly && dy < -Y_LEVEL_TOLERANCE) return null;
      if (Math.hypot(dx, dy) < 1e-12) return null;
      const dir = Math.atan2(dy, dx) * DEG;
      // Every A that points this way and that the gun can reach. A range under
      // a full turn has at most one; a full turn has two at its seam.
      const kLo = Math.ceil((aMin - 1e-6 - dir) / 360);
      const kHi = Math.floor((aMax + 1e-6 - dir) / 360);
      let best: number | null = null;
      for (let k = kLo; k <= kHi; k++) {
        const a = Math.min(aMax, Math.max(aMin, dir + 360 * k));
        if (best === null || (near !== null && Math.abs(a - near) < Math.abs(best - near))) best = a;
      }
      return best;
    },
    turnsWhileStitching: (from, to) => Math.abs(to - from) <= liftAngle + 1e-9,
  };
}

/** The gun a set of machine settings describes. */
export function gunOf(m: TuftMachine): Gun {
  return m.turn === "free"
    ? freeGun(m.aMin, m.aMax, m.liftAngle, m.yUpOnly)
    : stopGun(m.stops, m.yUpOnly);
}

/**
 * How far a free gun may point off the line it stitches and still count as
 * aligned, degrees — room for coordinates rounded to 0.001mm, nothing more.
 */
const FREE_ALIGN_TOLERANCE = 2;

/**
 * May a gun at angle `a` stitch along (dx, dy)? The pre-flight's question,
 * asked of every stitch in a posted program: a stop gun within its stop's
 * reach (plus the hysteresis the planner is allowed), a free gun pointing
 * along the line.
 *
 * `slack` widens the reach by that many degrees, or narrows it when negative:
 * the pre-flight allows for the 0.001mm a posted coordinate is rounded to,
 * and the emitter keeps an arc that far inside before it trusts it to read
 * back as aligned.
 */
export function gunAlignedWith(m: TuftMachine, a: number, dx: number, dy: number, slack = 0): boolean {
  if (Math.hypot(dx, dy) < 1e-9) return true;
  const dir = Math.atan2(dy, dx) * DEG;
  const d = turnBetween(a, dir);
  if (m.turn === "free") return Math.abs(d) <= FREE_ALIGN_TOLERANCE + slack;
  const r = stopReaches(m.stops).find((s) => s.a === a);
  if (!r) return false;
  const e = 1e-6 + slack;
  return d >= -r.below - STOP_HYSTERESIS - e && d <= r.above + STOP_HYSTERESIS + e;
}

/** Every A value the program may command, as [lowest, highest] — for the pre-flight range check. */
export function aRange(m: TuftMachine): [number, number] {
  if (m.turn === "free") return [m.aMin, m.aMax];
  return [Math.min(...m.stops), Math.max(...m.stops)];
}
