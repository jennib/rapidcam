/**
 * The tufting planner against the machine's rules, on pure geometry.
 *
 * Every rule is asserted on the planner's OUTPUT, run by run — "Y never goes
 * down while stitching", "a stop gun holds one angle per run", "every angle is
 * one the gun can reach" — rather than on how the planner got there, so a
 * rewrite of the planner is held to the same promises.
 */

import { describe, expect, it } from "vitest";
import type { Vec2 } from "../src/core/vec2";
import {
  gunOf,
  parseStops,
  sanitizeTuftMachine,
  TUFT_MACHINE_DEFAULTS,
  type TuftMachine,
} from "../src/cam/tufting/tuftMachine";
import {
  clampRunToRisingY,
  emptyNotes,
  fillRows,
  fillShapeRuns,
  orderRuns,
  pathRuns,
  reverseRun,
  simplifyPath,
  type TuftRun,
} from "../src/cam/tufting/tuftPlan";

const machine = (over: Partial<TuftMachine> = {}): TuftMachine =>
  sanitizeTuftMachine({ ...TUFT_MACHINE_DEFAULTS, ...over });
const stopGun = gunOf(machine());
const freeGun = gunOf(machine({ turn: "free", aMin: 0, aMax: 180, liftAngle: 30 }));

const deg = (d: number): Vec2 => ({ x: Math.cos((d * Math.PI) / 180), y: Math.sin((d * Math.PI) / 180) });

function circle(cx: number, cy: number, r: number, n = 96, startDeg = 0): Vec2[] {
  return Array.from({ length: n }, (_, i) => {
    const t = ((startDeg + (360 * i) / n) * Math.PI) / 180;
    return { x: cx + r * Math.cos(t), y: cy + r * Math.sin(t) };
  });
}

const runLength = (r: TuftRun): number => {
  let L = 0;
  for (let i = 1; i < r.pts.length; i++)
    L += Math.hypot(r.pts[i].x - r.pts[i - 1].x, r.pts[i].y - r.pts[i - 1].y);
  return L;
};

/** The rules every run must keep, whatever the planner did to get there. */
function expectRunsKeepRules(runs: TuftRun[], m: TuftMachine): void {
  for (const run of runs) {
    expect(run.pts.length).toBeGreaterThanOrEqual(2);
    expect(run.a.length).toBe(run.pts.length - 1);
    for (let i = 1; i < run.pts.length; i++) {
      if (m.yUpOnly) expect(run.pts[i].y).toBeGreaterThanOrEqual(run.pts[i - 1].y - 1e-6);
    }
    if (m.turn === "stops") {
      for (const a of run.a) expect(m.stops).toContain(a);
      expect(new Set(run.a).size).toBe(1);
    } else {
      for (const a of run.a) {
        expect(a).toBeGreaterThanOrEqual(m.aMin - 1e-9);
        expect(a).toBeLessThanOrEqual(m.aMax + 1e-9);
      }
      for (let i = 1; i < run.a.length; i++)
        expect(Math.abs(run.a[i] - run.a[i - 1])).toBeLessThanOrEqual(m.liftAngle + 1e-9);
    }
  }
}

describe("which way the gun can face", () => {
  it("a stop gun snaps a line to the nearest stop it can reach", () => {
    expect(stopGun.face(1, 0, null)).toBe(0);
    expect(stopGun.face(0, 1, null)).toBe(90);
    expect(stopGun.face(-1, 0, null)).toBe(180);
    expect(stopGun.face(1, 1, null)).toBe(45);
    expect(stopGun.face(-1, 1, null)).toBe(135);
    const d16 = deg(16);
    expect(stopGun.face(d16.x, d16.y, null)).toBe(0);
    const d26 = deg(26);
    expect(stopGun.face(d26.x, d26.y, null)).toBe(45);
  });

  it("refuses every downward direction while Y may only go up", () => {
    for (const d of [-80, -45, -10, 190, 225, 270, 315]) {
      const v = deg(d);
      expect(stopGun.face(v.x, v.y, null)).toBeNull();
      expect(freeGun.face(v.x, v.y, null)).toBeNull();
    }
  });

  it("an end stop reaches outward only as far as it reaches inward", () => {
    const g = gunOf(machine({ yUpOnly: false }));
    const d = deg(-10);
    expect(g.face(d.x, d.y, null)).toBe(0); // 10° below the 0° stop: within its 22.5°
    const down = deg(270);
    expect(g.face(down.x, down.y, null)).toBeNull(); // not claimed by 0° or 180°
  });

  it("no stop claims a line more than 45° off it, however wide the gap", () => {
    const g = gunOf(machine({ stops: [0, 180] }));
    expect(g.face(0, 1, null)).toBeNull(); // 90° from both
    const d40 = deg(40);
    expect(g.face(d40.x, d40.y, null)).toBe(0);
  });

  it("holds the current stop until the line is clearly nearer the next (hysteresis)", () => {
    const d24 = deg(24);
    expect(stopGun.face(d24.x, d24.y, null)).toBe(45);
    expect(stopGun.face(d24.x, d24.y, 0)).toBe(0); // 24° from 0: inside 22.5 + 3
    const d20 = deg(20);
    expect(stopGun.face(d20.x, d20.y, 45)).toBe(45); // 25° from 45: still inside 22.5 + 3
    const d19 = deg(19);
    expect(stopGun.face(d19.x, d19.y, 45)).toBe(0); // 26°: past it, so switch
  });

  it("a free gun points straight along the line, within its range", () => {
    expect(freeGun.face(0, 1, null)).toBeCloseTo(90);
    expect(freeGun.face(-1, 0, null)).toBeCloseTo(180);
    expect(freeGun.turnsWhileStitching(10, 35)).toBe(true);
    expect(freeGun.turnsWhileStitching(10, 45)).toBe(false);
    const narrow = gunOf(machine({ turn: "free", aMin: 30, aMax: 150 }));
    expect(narrow.face(1, 0, null)).toBeNull();
    expect(narrow.face(1, 1, null)).toBeCloseTo(45);
  });

  it("reads a typed stop list, ignoring junk", () => {
    expect(parseStops("0, 45,90 ;135  180,")).toEqual([0, 45, 90, 135, 180]);
    expect(parseStops("90, x, 0, 90")).toEqual([0, 90]);
    expect(sanitizeTuftMachine({ stops: "" }).stops).toEqual(TUFT_MACHINE_DEFAULTS.stops);
  });
});

describe("a line becomes runs the machine can stitch", () => {
  it("a circle on a stop gun: two halves, each climbing, one stop per run", () => {
    const notes = emptyNotes();
    const runs = pathRuns({ pts: circle(50, 50, 20), closed: true }, stopGun, notes);
    expectRunsKeepRules(runs, machine());
    expect(notes.unreachableMM).toBe(0);
    // Each half of the circle sweeps 0→180°, which five stops cut into five.
    expect(runs.length).toBe(10);
    const total = runs.reduce((s, r) => s + runLength(r), 0);
    expect(total).toBeGreaterThan(2 * Math.PI * 20 * 0.99);
    expect(total).toBeLessThan(2 * Math.PI * 20 * 1.01);
  });

  it("a circle on a free gun: two runs, bottom to top, wherever the drawing started", () => {
    for (const start of [0, 37, 90, 200, 270]) {
      const runs = pathRuns({ pts: circle(0, 0, 20, 96, start), closed: true }, freeGun, emptyNotes());
      expectRunsKeepRules(runs, machine({ turn: "free" }));
      expect(runs.length).toBe(2);
      // From the lowest vertex the simplifier kept to the highest.
      for (const r of runs) {
        expect(r.pts[0].y).toBeLessThan(-19.5);
        expect(r.pts[r.pts.length - 1].y).toBeGreaterThan(19.5);
      }
    }
  });

  it("a rectangle is four runs, the left side stitched upward", () => {
    const rect = [
      { x: 0, y: 0 },
      { x: 40, y: 0 },
      { x: 40, y: 20 },
      { x: 0, y: 20 },
    ];
    const runs = pathRuns({ pts: rect, closed: true }, stopGun, emptyNotes());
    expectRunsKeepRules(runs, machine());
    expect(runs.length).toBe(4);
    const left = runs.find((r) => r.pts.every((p) => p.x === 0));
    expect(left?.pts[0]).toEqual({ x: 0, y: 0 });
    expect(left?.a[0]).toBe(90);
  });

  it("a line drawn downward is stitched from its lower end", () => {
    const runs = pathRuns(
      {
        pts: [
          { x: 0, y: 10 },
          { x: 10, y: 0 },
        ],
        closed: false,
      },
      stopGun,
      emptyNotes(),
    );
    expect(runs).toHaveLength(1);
    expect(runs[0].pts[0]).toEqual({ x: 10, y: 0 });
    expect(runs[0].a[0]).toBe(135);
  });

  it("a zig-zag splits at every turn and every leg climbs", () => {
    const zig: Vec2[] = [];
    for (let i = 0; i <= 8; i++) zig.push({ x: i * 10, y: i % 2 === 0 ? 0 : 10 });
    const runs = pathRuns({ pts: zig, closed: false }, stopGun, emptyNotes());
    expectRunsKeepRules(runs, machine());
    expect(runs).toHaveLength(8);
    expect(runs.map((r) => r.a[0])).toEqual([45, 135, 45, 135, 45, 135, 45, 135]);
  });

  it("a direction the gun can't face is reported and left out, never stitched", () => {
    const gun = gunOf(machine({ turn: "free", aMin: 0, aMax: 90 }));
    const notes = emptyNotes();
    const runs = pathRuns(
      {
        pts: [
          { x: 10, y: 0 },
          { x: 0, y: 10 },
        ],
        closed: false,
      },
      gun,
      notes,
    );
    expect(runs).toHaveLength(0);
    expect(notes.unreachableMM).toBeCloseTo(Math.hypot(10, 10));
  });

  it("drops detail too fine to matter and keeps the corners", () => {
    const wobble: Vec2[] = [];
    for (let i = 0; i <= 100; i++) wobble.push({ x: i, y: (i % 2) * 0.01 });
    wobble.push({ x: 100, y: 50 });
    const s = simplifyPath(wobble, false);
    expect(s).toEqual([
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 100, y: 50 },
    ]);
  });
});

describe("ordering", () => {
  it("takes the nearest start next, and stitches a level run from its nearer end", () => {
    const level: TuftRun = {
      pts: [
        { x: 0, y: 0 },
        { x: 50, y: 0 },
      ],
      a: [0],
    };
    const climb: TuftRun = {
      pts: [
        { x: 60, y: 0 },
        { x: 60, y: 30 },
      ],
      a: [90],
    };
    const out = orderRuns([climb, level], { x: 52, y: 0 }, stopGun);
    expect(out[0].pts[0]).toEqual({ x: 50, y: 0 }); // the level run, reversed
    expect(out[0].a[0]).toBe(180);
    expect(out[1]).toBe(climb);
  });

  it("never reverses a climb", () => {
    const climb: TuftRun = {
      pts: [
        { x: 0, y: 0 },
        { x: 0, y: 30 },
      ],
      a: [90],
    };
    expect(reverseRun(climb, stopGun)).toBeNull();
  });
});

describe("filling a shape", () => {
  const square = [
    { x: 0, y: 0 },
    { x: 10, y: 0 },
    { x: 10, y: 10 },
    { x: 0, y: 10 },
  ];
  const hole = [
    { x: 4, y: 4 },
    { x: 6, y: 4 },
    { x: 6, y: 6 },
    { x: 4, y: 6 },
  ];

  it("lays rows a spacing apart, half a spacing in from the edge", () => {
    const rows = fillRows([square], 2, 90);
    expect(rows).toHaveLength(5);
    const xs = rows.map((r) => r[0][0].x).sort((a, b) => a - b);
    for (const [i, x] of xs.entries()) expect(x).toBeCloseTo(1 + 2 * i);
    for (const r of rows) {
      expect(r[0][0].y).toBeCloseTo(0);
      expect(r[0][1].y).toBeCloseTo(10);
    }
  });

  it("centres the rows, so a shape that isn't a whole number of spacings wide is inset evenly", () => {
    const wide = [
      { x: 0, y: 0 },
      { x: 50, y: 0 },
      { x: 50, y: 10 },
      { x: 0, y: 10 },
    ];
    const xs = fillRows([wide], 4, 90)
      .map((r) => r[0][0].x)
      .sort((a, b) => a - b);
    expect(xs[0]).toBeCloseTo(50 - xs[xs.length - 1]);
    for (let i = 1; i < xs.length; i++) expect(xs[i] - xs[i - 1]).toBeCloseTo(4);
  });

  it("leaves a hole empty: rows through it come in two pieces", () => {
    const rows = fillRows([square, hole], 2, 90);
    const through = rows.find((r) => Math.abs(r[0][0].x - 5) < 1e-6);
    expect(through).toHaveLength(2);
    expect(through?.[0][1].y).toBeCloseTo(4);
    expect(through?.[1][0].y).toBeCloseTo(6);
  });

  it("rows that climb all run up — the gun travels back down between them", () => {
    const { runs, refused } = fillShapeRuns([square, hole], 2, 90, stopGun, { x: 0, y: 0 });
    expect(refused).toBeNull();
    expectRunsKeepRules(runs, machine());
    for (const r of runs) {
      expect(r.a[0]).toBe(90);
      expect(r.pts[1].y).toBeGreaterThan(r.pts[0].y);
    }
    expect(runs.length).toBe(6); // 5 rows, the middle one in two pieces
  });

  it("rows across alternate direction, starting at the nearer corner", () => {
    const { runs } = fillShapeRuns([square], 2, 0, stopGun, { x: 10, y: 10 });
    expectRunsKeepRules(runs, machine());
    expect(runs.map((r) => r.a[0])).toEqual([180, 0, 180, 0, 180]);
    expect(runs[0].pts[0].x).toBeCloseTo(10);
    expect(runs[0].pts[0].y).toBeCloseTo(9);
  });

  it("refuses rows the gun can't face, rather than stitching them anyway", () => {
    const gun = gunOf(machine({ turn: "free", aMin: 0, aMax: 60 }));
    const { runs, refused } = fillShapeRuns([square], 2, 90, gun, { x: 0, y: 0 });
    expect(refused).toBe("direction");
    expect(runs).toHaveLength(0);
  });
});

it("raises a run's points so Y never drops, by no more than the dip it removes", () => {
  const run: TuftRun = {
    pts: [
      { x: 0, y: 5 },
      { x: 10, y: 5 - 5e-7 },
      { x: 20, y: 5 + 1e-3 },
    ],
    a: [0, 0],
  };
  const c = clampRunToRisingY(run);
  expect(c.pts[1].y).toBe(5);
  expect(c.pts[2].y).toBe(5 + 1e-3);
  expect(c.pts[0]).toBe(run.pts[0]);
});

it("leaves a real drop alone, so the pre-flight sees it rather than a flattened line", () => {
  const run: TuftRun = {
    pts: [
      { x: 0, y: 150 },
      { x: 160, y: 130 },
    ],
    a: [0],
  };
  expect(clampRunToRisingY(run).pts[1].y).toBe(130);
});

/**
 * A gun that turns in place stitches any two runs that meet end to end
 * without lifting, so the planner both joins fill rows by a short stitch
 * along the edge and keeps a line's runs together when it orders them. Each
 * promise is asserted on the output — every stitched point inside the shape,
 * every break counted — rather than on how the planner chose.
 */
describe("joining runs for a gun that turns in place", () => {
  /** Where consecutive runs don't meet: one lift each. */
  const breaks = (runs: TuftRun[]): number => {
    let n = 0;
    for (let k = 1; k < runs.length; k++) {
      const p = runs[k - 1].pts[runs[k - 1].pts.length - 1];
      const q = runs[k].pts[0];
      if (Math.hypot(p.x - q.x, p.y - q.y) > 1e-6) n++;
    }
    return n;
  };
  /** Even-odd inside, or on an edge (row ends and links sit exactly on one). */
  const insideOrOn = (rings: Vec2[][], p: Vec2): boolean => {
    let inside = false;
    for (const r of rings)
      for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
        const a = r[j];
        const b = r[i];
        const l = Math.hypot(b.x - a.x, b.y - a.y);
        const t = ((p.x - a.x) * (b.x - a.x) + (p.y - a.y) * (b.y - a.y)) / (l * l);
        const c = { x: a.x + (b.x - a.x) * Math.max(0, Math.min(1, t)), y: a.y + (b.y - a.y) * Math.max(0, Math.min(1, t)) };
        if (Math.hypot(p.x - c.x, p.y - c.y) < 1e-6) return true;
        if (a.y <= p.y !== b.y <= p.y && p.x < a.x + ((p.y - a.y) * (b.x - a.x)) / (b.y - a.y)) inside = !inside;
      }
    return inside;
  };
  const expectAllInside = (rings: Vec2[][], runs: TuftRun[]): void => {
    for (const r of runs)
      for (let i = 1; i < r.pts.length; i++)
        for (const f of [0.1, 0.5, 0.9]) {
          const p = {
            x: r.pts[i - 1].x + (r.pts[i].x - r.pts[i - 1].x) * f,
            y: r.pts[i - 1].y + (r.pts[i].y - r.pts[i - 1].y) * f,
          };
          expect(insideOrOn(rings, p), `stitch through (${p.x.toFixed(2)}, ${p.y.toFixed(2)})`).toBe(true);
        }
  };

  const disc = circle(100, 100, 50, 240);
  // A U: two arms joined along the bottom. A row through both arms comes in
  // two pieces, and the straight link between them would cross the notch.
  const U = [
    { x: 0, y: 0 },
    { x: 60, y: 0 },
    { x: 60, y: 60 },
    { x: 40, y: 60 },
    { x: 40, y: 20 },
    { x: 20, y: 20 },
    { x: 20, y: 60 },
    { x: 0, y: 60 },
  ];
  const frame = [
    { x: 0, y: 0 },
    { x: 60, y: 0 },
    { x: 60, y: 60 },
    { x: 0, y: 60 },
  ];
  const window = [
    { x: 20, y: 20 },
    { x: 40, y: 20 },
    { x: 40, y: 40 },
    { x: 20, y: 40 },
  ];

  it("fills a round shape with rows across in one pass", () => {
    const { runs } = fillShapeRuns([disc], 4, 0, stopGun, { x: 100, y: 200 }, { link: true });
    expectRunsKeepRules(runs, machine());
    expectAllInside([disc], runs);
    expect(breaks(runs)).toBe(0);
    // …from the bottom up: every link climbs, so the rows can't be taken downward.
    expect(runs[0].pts[0].y).toBeLessThan(runs[runs.length - 1].pts[0].y);
  });

  it("fills a rug-sized circle in one pass too: the link limit grows with the shape", () => {
    // 600mm across at 4mm rows: near the top the row ends step ~25mm apart.
    const rug = circle(400, 400, 300, 720);
    const { runs } = fillShapeRuns([rug], 4, 0, stopGun, { x: 400, y: 0 }, { link: true });
    expectAllInside([rug], runs);
    expect(breaks(runs)).toBe(0);
  });

  it("without it, every row is its own run", () => {
    const { runs } = fillShapeRuns([disc], 4, 0, stopGun, { x: 100, y: 200 });
    expect(breaks(runs)).toBe(runs.length - 1);
  });

  it("never links across a dent or a hole, and every stitch stays inside", () => {
    for (const rings of [[U], [frame, window]]) {
      const linked = fillShapeRuns(rings, 4, 0, stopGun, { x: 0, y: 0 }, { link: true }).runs;
      const plain = fillShapeRuns(rings, 4, 0, stopGun, { x: 0, y: 0 }).runs;
      expectRunsKeepRules(linked, machine());
      expectAllInside(rings, linked);
      // Fewer lifts than without links, but not none: the arms need their own.
      expect(breaks(linked)).toBeGreaterThan(0);
      expect(breaks(linked)).toBeLessThan(breaks(plain));
    }
  });

  it("never links rows that climb: the link would have to come back down", () => {
    const linked = fillShapeRuns([disc], 4, 90, stopGun, { x: 0, y: 0 }, { link: true }).runs;
    const plain = fillShapeRuns([disc], 4, 90, stopGun, { x: 0, y: 0 }).runs;
    expect(linked).toEqual(plain);
  });

  it("orders a line's runs as one chain, so a circle is two halves, not five hops", () => {
    const runs = pathRuns({ pts: circle(50, 50, 20, 96, 37), closed: true }, stopGun, emptyNotes());
    expect(runs.length).toBe(10);
    // From the top: plain nearest-first jumps into the other half's middle.
    const from = { x: 50, y: 75 };
    const chained = orderRuns(runs, from, stopGun, { chains: true });
    expect(chained).toHaveLength(10);
    expectRunsKeepRules(chained, machine());
    expect(breaks(chained)).toBe(1);
    expect(breaks(orderRuns(runs, from, stopGun))).toBeGreaterThan(1);
  });

  it("fills a rectangle in one pass, linking along both sides", () => {
    // Found by mutation: the links up the right-hand side lie exactly on the
    // edge, which even-odd alone called outside, so every other row lifted.
    const { runs } = fillShapeRuns([frame], 4, 0, stopGun, { x: 0, y: 0 }, { link: true });
    expectRunsKeepRules(runs, machine());
    expect(breaks(runs)).toBe(0);
  });

  /** The links in a fill: the runs that are not rows, i.e. not level. */
  const links = (runs: TuftRun[]): TuftRun[] => runs.filter((r) => Math.abs(r.pts[1].y - r.pts[0].y) > 1e-6);

  it("refuses a link that leaves the shape through a notch narrower than a long link", () => {
    // 8mm wide, so the length limit (3 spacings, 12mm) doesn't refuse the
    // link across it: only the inside test does.
    const notched = [
      { x: 0, y: 0 },
      { x: 60, y: 0 },
      { x: 60, y: 60 },
      { x: 34, y: 60 },
      { x: 34, y: 20 },
      { x: 26, y: 20 },
      { x: 26, y: 60 },
      { x: 0, y: 60 },
    ];
    const { runs } = fillShapeRuns([notched], 4, 0, stopGun, { x: 0, y: 0 }, { link: true });
    expectAllInside([notched], runs);
    expect(breaks(runs)).toBeGreaterThan(0);
  });

  it("refuses a link that a thin spike of the edge crosses between the points it samples", () => {
    // Take a link from the plain disc, then push a needle-thin spike in from
    // the edge across it at 62% of the way along — between the 50% and 75%
    // points the inside test samples, so only the crossing test sees it.
    const plain = fillShapeRuns([disc], 4, 0, stopGun, { x: 100, y: 0 }, { link: true }).runs;
    const target = links(plain).find((r) => r.pts[0].x > 100 && Math.abs(r.pts[0].y - 100) < 20);
    expect(target).toBeDefined();
    const [p, q] = (target as TuftRun).pts;
    const hit = { x: p.x + (q.x - p.x) * 0.62, y: p.y + (q.y - p.y) * 0.62 };
    const th = Math.atan2(hit.y - 100, hit.x - 100);
    const inner = Math.hypot(hit.x - 100, hit.y - 100) - 0.5;
    const d = 0.002;
    const spiked = [
      ...disc.filter((v) => Math.atan2(v.y - 100, v.x - 100) < th - d),
      { x: 100 + 50 * Math.cos(th - d), y: 100 + 50 * Math.sin(th - d) },
      { x: 100 + inner * Math.cos(th), y: 100 + inner * Math.sin(th) },
      { x: 100 + 50 * Math.cos(th + d), y: 100 + 50 * Math.sin(th + d) },
      ...disc.filter((v) => Math.atan2(v.y - 100, v.x - 100) > th + d),
    ].sort((u, v) => Math.atan2(u.y - 100, u.x - 100) - Math.atan2(v.y - 100, v.x - 100));
    const { runs } = fillShapeRuns([spiked], 4, 0, stopGun, { x: 100, y: 0 }, { link: true });
    // The planner may route round it — linking that pair of rows on the other
    // side is as good — but no stitch may cross the edge.
    const o = (u: Vec2, v: Vec2, w: Vec2): number => (v.x - u.x) * (w.y - u.y) - (v.y - u.y) * (w.x - u.x);
    const crossed: string[] = [];
    for (const r of links(runs))
      for (let i = 0, j = spiked.length - 1; i < spiked.length; j = i++) {
        const [a, b] = [spiked[j], spiked[i]];
        const [s, e] = r.pts;
        if (o(s, e, a) * o(s, e, b) < -1e-12 && o(a, b, s) * o(a, b, e) < -1e-12)
          crossed.push(`(${s.x.toFixed(1)},${s.y.toFixed(1)})→(${e.x.toFixed(1)},${e.y.toFixed(1)})`);
      }
    expect(crossed).toEqual([]);
    // …and the spike really did sit across a link the plain disc stitched.
    const o2 = (a: Vec2, b: Vec2): boolean => o(p, q, a) * o(p, q, b) < 0 && o(a, b, p) * o(a, b, q) < 0;
    expect(spiked.some((v, i) => o2(spiked[(i + spiked.length - 1) % spiked.length], v))).toBe(true);
  });

  it("lifts rather than stitch a long link up a shallow edge", () => {
    // A 4° slope: consecutive rows end ~57mm apart along it, past the 8-spacing
    // (32mm) limit. At 10° (~23mm) the same wedge would link all the way up.
    const wedge = [
      { x: 0, y: 0 },
      { x: 400, y: 0 },
      { x: 400, y: 400 * Math.tan((4 * Math.PI) / 180) },
    ];
    const { runs } = fillShapeRuns([wedge], 4, 0, stopGun, { x: 0, y: 0 }, { link: true });
    for (const l of links(runs)) expect(runLength(l)).toBeLessThanOrEqual(32 + 1e-9);
    expect(breaks(runs)).toBeGreaterThan(0);
  });
});
