/**
 * Does the posted program cut a thread that a screw goes into?
 *
 * Nothing on screen can show it: a wrong path makes a hole that looks the same. So
 * these read the G-code back with the pre-flight's own reader, walk the cutter along
 * it, and rebuild the groove it leaves in the wall from scratch. None of the
 * arithmetic in `src/cam/thread.ts` is used to judge the result.
 */
import { describe, expect, it } from "vitest";
import { parseMoves } from "../src/cam/moveStream";
import {
  middleFeed,
  planThread,
  THREAD_SIZES,
  type ThreadCut,
  type ThreadCutter,
  type ThreadPlan,
  threadMoves,
} from "../src/cam/thread";

const FEEDS = { feedrate: 300, plungeRate: 100, safeZ: 5 };
const TAN30 = 1 / Math.sqrt(3);
const CX = 20;
const CY = 30;

const cutFor = (d: number, pitch: number, hole: number, over: Partial<ThreadCut> = {}): ThreadCut => ({
  diameter: d,
  pitch,
  hole,
  hand: "right",
  depth: 6 * pitch,
  larger: 0,
  passes: 3,
  springPass: true,
  ...over,
});

/** A cutter that fits the hole, with a tooth a little deeper than the thread needs. */
const cutterFor = (pitch: number, hole: number, tipFlat = 0): ThreadCutter => ({
  diameter: hole * 0.9,
  tipFlat,
  neckDiameter: hole * 0.9 - 1.8 * pitch,
  reach: 60,
});

function planned(cut: ThreadCut, c: ThreadCutter): ThreadPlan {
  const plan = planThread(cut, c);
  if ("problem" in plan) throw new Error(`refused: ${plan.problem}`);
  return plan;
}

const program = (cut: ThreadCut, c: ThreadCutter, plan = planned(cut, c)): string =>
  threadMoves(CX, CY, cut, c, plan, FEEDS, 0, 0, 0).join("\n");

interface At {
  x: number;
  y: number;
  z: number;
}

/** Everywhere the end of the tool goes while it feeds, about a degree apart. */
function walk(gcode: string): At[] {
  const out: At[] = [];
  for (const m of parseMoves(gcode, 0)) {
    if (m.motion === 0) continue;
    if (m.motion === 1) {
      out.push({ x: m.x - CX, y: m.y - CY, z: m.z });
      continue;
    }
    expect(m.motion, "every turn goes anticlockwise").toBe(3);
    const cx = m.px + (m.i ?? 0);
    const cy = m.py + (m.j ?? 0);
    const r = Math.hypot(m.px - cx, m.py - cy);
    // An arc whose ends are not the same distance from its centre is refused by a controller.
    expect(Math.abs(Math.hypot(m.x - cx, m.y - cy) - r)).toBeLessThan(0.002);
    const a0 = Math.atan2(m.py - cy, m.px - cx);
    let sweep = Math.atan2(m.y - cy, m.x - cx) - a0;
    while (sweep <= 1e-6) sweep += 2 * Math.PI;
    const steps = Math.ceil(sweep / (Math.PI / 180));
    for (let i = 0; i <= steps; i++) {
      const a = a0 + (sweep * i) / steps;
      out.push({ x: cx + r * Math.cos(a) - CX, y: cy + r * Math.sin(a) - CY, z: m.pz + ((m.z - m.pz) * i) / steps });
    }
  }
  return out;
}

/** The slots cut in the wall, seen up the line at `angle` and `radius`: [bottom, top] of each, lowest first. */
function slots(path: At[], c: ThreadCutter, radius: number, angle = 0): [number, number][] {
  const px = radius * Math.cos(angle);
  const py = radius * Math.sin(angle);
  const R = c.diameter / 2;
  // The tooth is a V on the neck, from the very end of the tool upwards.
  const middle = c.tipFlat / 2 + (R - c.neckDiameter / 2) * TAN30;
  const cuts: [number, number][] = [];
  for (const p of path) {
    const d = Math.hypot(p.x - px, p.y - py);
    if (d > R) continue;
    const h = c.tipFlat / 2 + (R - d) * TAN30;
    cuts.push([p.z + middle - h, p.z + middle + h]);
  }
  cuts.sort((a, b) => a[0] - b[0]);
  const out: [number, number][] = [];
  for (const [lo, hi] of cuts) {
    const top = out[out.length - 1];
    if (top && lo <= top[1]) top[1] = Math.max(top[1], hi);
    else out.push([lo, hi]);
  }
  return out;
}

const mid = ([lo, hi]: [number, number]): number => (lo + hi) / 2;
/** Full turns only: not the runs in and out at the two ends. */
const inThread = (all: [number, number][], cut: ThreadCut): [number, number][] =>
  all.filter((s) => mid(s) > -cut.depth - 1e-3 && mid(s) < -cut.pitch / 2);
const pitchRadius = (cut: ThreadCut): number => (cut.diameter - 0.6495190528 * cut.pitch) / 2;

const CASES = THREAD_SIZES.flatMap((s) =>
  (["right", "left"] as const).flatMap((hand) =>
    [0, s.pitch / 8].map((flat) => ({ name: `${s.label}, ${hand}-hand, ${flat ? "standard" : "sharp"} tip`, s, hand, flat })),
  ),
);

describe("the thread the program cuts", () => {
  it.each(CASES)("$name: a screw goes in, and is not loose", ({ s, hand, flat }) => {
    const cut = cutFor(s.diameter, s.pitch, s.hole, { hand });
    const c = cutterFor(s.pitch, s.hole, flat);
    const path = walk(program(cut, c));
    const r2 = pitchRadius(cut);

    for (const angle of [0, 1, 2.5, 4]) {
      const found = inThread(slots(path, c, r2, angle), cut);
      expect(found.length).toBeGreaterThanOrEqual(5);
      // The fit: half a pitch wide where the standard says so, written here as a
      // difference in diameter. The groove's own beginning, at the very bottom, is a
      // touch narrow; every turn above it is right.
      const off = found.map(([lo, hi]) => (hi - lo - s.pitch / 2) / TAN30);
      const begins = mid(found[0]) < -cut.depth + 0.05 * s.pitch;
      off.forEach((d, i) => {
        // A sharp tooth is held to the size. One as blunt as the standard's has to go
        // further out to clear the screw, and is looser, inside the 0.1 of a pitch that
        // is the least a normal fit allows.
        expect(d).toBeGreaterThan(begins && i === 0 ? -0.02 * s.pitch : -0.004);
        expect(d).toBeLessThan(flat ? 0.1 * s.pitch : 0.004);
      });
      for (let i = begins ? 2 : 1; i < found.length; i++)
        expect(mid(found[i]) - mid(found[i - 1])).toBeCloseTo(s.pitch, 2);
    }

    // Every part of the screw's own ridge has room, out to its outside diameter.
    for (const part of [0, 0.25, 0.5, 0.75, 1]) {
      // Posted to a thousandth, so the outside diameter itself is on a rounding edge.
      const radius = r2 + (cut.diameter / 2 - 0.001 - r2) * part;
      const ridge = s.pitch / 2 - 2 * (radius - r2) * TAN30;
      const found = inThread(slots(path, c, radius, 1), cut);
      expect(found.length).toBeGreaterThanOrEqual(5);
      for (const [lo, hi] of found) expect(hi - lo).toBeGreaterThan(ridge - 0.02 * s.pitch * TAN30);
    }

    // And metal is left between the turns at the hole's own wall.
    const wall = inThread(slots(path, c, s.hole / 2, 1), cut);
    expect(wall.length).toBeGreaterThanOrEqual(5);
  });

  it.each(["right", "left"] as const)("winds the way a %s-hand screw does", (hand) => {
    const cut = cutFor(6, 1, 5, { hand });
    const c = cutterFor(1, 5);
    const path = walk(program(cut, c));
    const from = mid(inThread(slots(path, c, pitchRadius(cut), 0), cut)[2]);
    const quarterTurn = slots(path, c, pitchRadius(cut), Math.PI / 2).map(mid);
    // Going round anticlockwise seen from above, a right-hand thread climbs.
    const to = from + (hand === "right" ? 0.25 : -0.25);
    expect(Math.min(...quarterTurn.map((z) => Math.abs(z - to)))).toBeLessThan(0.005);
  });

  it("cuts full thread from the surface to the depth asked for, and no lower than it says", () => {
    const cut = cutFor(6, 1, 5, { depth: 9.3 });
    const c = cutterFor(1, 5);
    const plan = planned(cut, c);
    const path = walk(program(cut, c, plan));
    for (const angle of [0, 1.5, 3, 4.5]) {
      const all = slots(path, c, pitchRadius(cut), angle).map(mid);
      expect(Math.min(...all)).toBeLessThan(-cut.depth + cut.pitch);
      expect(Math.max(...all)).toBeGreaterThan(-cut.pitch / 2);
    }
    expect(Math.min(...path.map((p) => p.z))).toBeCloseTo(plan.lowest, 2);
  });

  it("the passes before the last, and the way in and out, leave nothing the last would not", () => {
    for (const s of THREAD_SIZES) {
      const cut = cutFor(s.diameter, s.pitch, s.hole, { passes: 5 });
      const c = cutterFor(s.pitch, s.hole);
      const once = cutFor(s.diameter, s.pitch, s.hole, { passes: 1, springPass: false });
      for (const radius of [s.hole / 2, pitchRadius(cut)]) {
        const all = inThread(slots(walk(program(cut, c)), c, radius, 2), cut);
        const last = inThread(slots(walk(program(once, c)), c, radius, 2), cut);
        expect(all.length).toBe(last.length);
        all.forEach(([lo, hi], i) => {
          expect(lo).toBeCloseTo(last[i][0], 2);
          expect(hi).toBeCloseTo(last[i][1], 2);
        });
      }
    }
  });

  it("run again larger, it follows the same groove and opens it by what was asked", () => {
    const cut = cutFor(4, 0.7, 3.3);
    const c = cutterFor(0.7, 3.3);
    const r2 = pitchRadius(cut);
    const first = inThread(slots(walk(program(cut, c)), c, r2, 1), cut);
    const again = inThread(slots(walk(program({ ...cut, larger: 0.1 }, c)), c, r2, 1), cut);
    expect(again.length).toBe(first.length);
    again.forEach((s, i) => {
      expect(mid(s)).toBeCloseTo(mid(first[i]), 2);
      const width = s[1] - s[0] - (first[i][1] - first[i][0]);
      expect(width / TAN30).toBeGreaterThan(0.09);
      expect(width / TAN30).toBeLessThan(0.105);
    });
  });

  it("control: the obvious path, thread minus cutter, is caught as too tight for the screw", () => {
    const cut = cutFor(4, 0.7, 3.3, { springPass: false, passes: 1 });
    const c: ThreadCutter = { diameter: 3, tipFlat: 0, neckDiameter: 1.8, reach: 18 };
    const obvious = { ...planned(cut, c), radii: [(4 - 3) / 2] };
    const found = inThread(slots(walk(program(cut, c, obvious)), c, pitchRadius(cut), 1), cut);
    expect(found.length).toBeGreaterThanOrEqual(5);
    for (const [lo, hi] of found) expect(hi - lo).toBeLessThan(0.7 / 2 - 0.04);
  });
});

describe("how the tool gets in and out", () => {
  it.each(["right", "left"] as const)("only goes straight up or down in the middle of the hole (%s-hand)", (hand) => {
    const moves = parseMoves(program(cutFor(6, 1, 5, { hand }), cutterFor(1, 5)), 0);
    let vertical = 0;
    for (const m of moves.slice(2)) {
      if (m.motion > 1) continue;
      vertical++;
      expect(m.x).toBeCloseTo(CX, 3);
      expect(m.y).toBeCloseTo(CY, 3);
      expect(Math.hypot(m.x - m.px, m.y - m.py)).toBeLessThan(1e-6);
    }
    expect(vertical).toBeGreaterThan(4);
  });

  it("goes down at the plunge feed, in case the hole was never made", () => {
    const down = parseMoves(program(cutFor(6, 1, 5), cutterFor(1, 5)), 0).filter((m) => m.motion < 2 && m.z < m.pz && m.z < 0);
    expect(down.length).toBeGreaterThan(0);
    for (const m of down) expect([m.motion, m.f]).toEqual([1, FEEDS.plungeRate]);
  });

  it("the neck never touches the hole", () => {
    for (const s of THREAD_SIZES) {
      const c = cutterFor(s.pitch, s.hole);
      const out = Math.max(...walk(program(cutFor(s.diameter, s.pitch, s.hole), c)).map((p) => Math.hypot(p.x, p.y)));
      expect(out + c.neckDiameter / 2).toBeLessThan(s.hole / 2);
    }
  });

  it("the cutting edge, not the tool's middle, moves at the feed that was set", () => {
    const cut = cutFor(4, 0.7, 3.3, { passes: 1, springPass: false });
    const c: ThreadCutter = { diameter: 3, tipFlat: 0, neckDiameter: 1.8, reach: 18 };
    const turn = parseMoves(program(cut, c), 0).filter((m) => m.motion === 3)[1];
    const r = Math.abs(turn.i ?? 0);
    expect((turn.f * (r + 1.5)) / r).toBeCloseTo(FEEDS.feedrate, 0);
    // About 3.7 times slower than the number typed, for this cutter in this hole.
    expect(FEEDS.feedrate / middleFeed(FEEDS.feedrate, r, 3)).toBeCloseTo(3.7, 1);
  });
});

describe("what it refuses", () => {
  // Harvey Tool 761426, a real M4 single-form thread mill: 3 mm across, 1.8 mm neck.
  const m4: ThreadCutter = { diameter: 3, tipFlat: 0, neckDiameter: 1.8, reach: 18 };
  const why = (cut: ThreadCut, c: ThreadCutter): string => {
    const plan = planThread(cut, c);
    return "problem" in plan ? plan.problem : "fine";
  };

  it("that M4 cutter cuts M4", () => {
    expect(why(cutFor(4, 0.7, 3.3), m4)).toBe("fine");
  });

  it.each([
    ["cutter-too-wide", cutFor(4, 0.7, 3.05), m4],
    ["hole-too-wide", cutFor(4, 0.7, 3.6), m4],
    ["tip-too-wide", cutFor(4, 0.7, 3.3), { ...m4, tipFlat: 0.2 }],
    ["neck-rubs", cutFor(8, 1.25, 6.8), m4],
    ["too-deep", cutFor(4, 0.7, 3.3, { depth: 17.8 }), m4],
    ["bad-size", cutFor(4, 0.7, 3.3, { depth: 0 }), m4],
    ["bad-size", cutFor(4, Number.NaN, 3.3), m4],
    ["bad-size", cutFor(4, 0.7, 3.3, { passes: 0 }), m4],
    ["bad-size", cutFor(4, 0.7, 3.3), { ...m4, neckDiameter: 3 }],
  ] as const)("%s", (problem, cut, c) => {
    expect(why(cut, c)).toBe(problem);
  });

  it("every size has its hole between the screw's root and its pitch diameter", () => {
    for (const s of THREAD_SIZES) {
      expect(s.hole, s.label).toBeGreaterThan(s.diameter - 1.0825 * s.pitch);
      expect(s.hole, s.label).toBeLessThan(s.diameter - 0.6495 * s.pitch);
    }
    expect(new Set(THREAD_SIZES.map((s) => s.id)).size).toBe(THREAD_SIZES.length);
  });
});
