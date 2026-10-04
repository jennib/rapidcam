/**
 * The run-time estimate when the machine's real speeds are known.
 *
 * Every expected number below is worked out by hand from the physics — a
 * trapezoid of speed against distance — rather than read back from the code, so
 * these fail if the planner is wrong, not merely if it changes. The constants:
 * a 6000 mm/min feed is 100 mm/s, and an acceleration of 1000 mm/s² takes 0.1 s
 * and 5 mm to reach it.
 *
 * `timeEstimate.test.ts` is the other half: it never passes a motion, so it
 * holds "unset behaves exactly as it always did".
 */

import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { postRcamText, registerBundledFonts } from "../cli/core";
import {
  DEFAULT_RAPID_RATE,
  estimateGCodeTime,
  type MachineMotion,
} from "../src/cam/timeEstimate";

const here = dirname(fileURLToPath(import.meta.url));
const A = 1000; // mm/s²
const est = (g: string, motion: MachineMotion) => estimateGCodeTime(g, { motion });

describe("acceleration: one block", () => {
  test("a block long enough to cruise: L/v + v/a", () => {
    // 100 mm at 100 mm/s: 5 mm up, 5 mm down, 90 mm cruising.
    const e = est("G1 X100 F6000", { accel: A });
    expect(e.cutSeconds).toBeCloseTo(0.1 + 0.1 + 90 / 100, 6); // 1.1 s
    expect(e.rapidSeconds).toBe(0);
  });

  test("a block too short to reach cruise is a triangle: 2·√(L/a)", () => {
    // 1 mm can only reach √(a·L) ≈ 31.6 mm/s before it has to brake.
    expect(est("G1 X1 F6000", { accel: A }).cutSeconds).toBeCloseTo(2 * Math.sqrt(1 / A), 6);
  });

  test("a diagonal block speeds up harder: each axis only supplies its share", () => {
    // 3-4-5 again. Y carries 0.8 of the path, so the path may accelerate at
    // 1000 / 0.8 = 1250 mm/s²: 4 mm up, 4 mm down, 42 mm cruising — and faster
    // than 50 mm straight along one axis, which would take 0.6 s.
    const e = est("G1 X30 Y40 F6000", { accel: A });
    expect(e.cutSeconds).toBeCloseTo((2 * 100) / 1250 + 42 / 100, 6); // 0.58 s
    expect(e.cutSeconds).toBeLessThan(est("G1 X50 F6000", { accel: A }).cutSeconds);
  });

  test("a full circle, as one arc, costs only its own start and stop", () => {
    // Arc length 2π·10; a block that starts and ends at rest. The M5 keeps the
    // preceding rapid out of it so the circle is judged alone.
    const g = "G0 X10 Y0\nM5\nG2 X10 Y0 I-10 J0 F6000";
    const e = est(g, { accel: A });
    expect(e.cutSeconds).toBeCloseTo((2 * Math.PI * 10) / 100 + 0.1, 5);
    // ...and the rapid beside it: 10 mm at the fixed 50 mm/s, 1.25 mm each way.
    expect(e.rapidSeconds).toBeCloseTo(0.05 + 0.05 + 7.5 / 50, 6); // 0.25 s
  });
});

describe("acceleration: corners", () => {
  test("two collinear moves cost the same as one — which is why curves stay fast", () => {
    const split = est("G1 X10 F6000\nG1 X20", { accel: A }).cutSeconds;
    const whole = est("G1 X20 F6000", { accel: A }).cutSeconds;
    expect(split).toBeCloseTo(whole, 9);
  });

  test("a line that runs tangent into an arc and out again has no corner", () => {
    // Quarter circles of r = 10 that continue the line's heading, in both
    // directions. If the arc's entry/exit tangent had the wrong sign (CW vs CCW)
    // this would read as a 90° turn at each end and cost real time. It is one
    // smooth path, so it takes exactly what a straight line of the same length does.
    const len = 10 + (Math.PI * 10) / 2 + 10;
    const straight = est(`G1 X${len} F6000`, { accel: A }).cutSeconds;
    const ccw = est("G1 X10 F6000\nG3 X20 Y10 I0 J10\nG1 Y20", { accel: A }).cutSeconds;
    const cw = est("G1 X10 F6000\nG2 X20 Y-10 I0 J-10\nG1 Y-20", { accel: A }).cutSeconds;
    expect(ccw).toBeCloseTo(straight, 6);
    expect(cw).toBeCloseTo(straight, 6);
    // ...and a quarter circle that leaves the line at 90° (heading +X, then +Y)
    // is a corner, so it takes longer than the same length run straight.
    expect(est("G1 X10 F6000\nG3 X0 Y10 I-10 J0", { accel: A }).cutSeconds).toBeGreaterThan(
      est(`G1 X${10 + (Math.PI * 10) / 2} F6000`, { accel: A }).cutSeconds,
    );
  });

  test("where a straight move is split must not change its time", () => {
    // The same 50.5 mm line cut into two. A short tail leaves the long block no
    // room to brake, so it has to start braking early (the backward pass); a short
    // head means the long block cannot have reached speed (the forward pass).
    // Physically it is one trajectory whichever way it is written down.
    const whole = est("G1 X50.5 F6000", { accel: A }).cutSeconds;
    const shortTail = est("G1 X50 F6000\nG1 X50.5", { accel: A }).cutSeconds;
    const shortHead = est("G1 X0.5 F6000\nG1 X50.5", { accel: A }).cutSeconds;
    expect(shortTail).toBeCloseTo(whole, 6);
    expect(shortHead).toBeCloseTo(whole, 6);
  });

  test("a thousand tiny collinear chords cost the same as the line they make", () => {
    const chords = ["G1 X0.1 F6000", ...Array.from({ length: 999 }, (_, i) => `G1 X${(i + 2) / 10}`)];
    expect(est(chords.join("\n"), { accel: A }).cutSeconds).toBeCloseTo(
      est("G1 X100 F6000", { accel: A }).cutSeconds,
      6,
    );
  });

  test("doubling back stops completely: it costs one extra v/a", () => {
    // Out 20 mm and back 20 mm versus 40 mm straight on: the turn adds a full
    // stop and restart, v/a = 0.1 s.
    const there = est("G1 X20 F6000\nG1 X0", { accel: A }).cutSeconds;
    const straight = est("G1 X40 F6000", { accel: A }).cutSeconds;
    expect(there - straight).toBeCloseTo(100 / A, 6);
  });

  test("a 90° corner is taken at the junction-deviation speed, not flat out", () => {
    // Worked by hand: the corner may be taken at 5.8431 mm/s (δ = 0.01), so each
    // 50 mm leg accelerates 0 → 100, cruises, then brakes 100 → 5.8431.
    const e = est("G1 X50 F6000\nG1 Y50", { accel: A });
    expect(e.cutSeconds).toBeCloseTo(2 * (0.1 + (100 - 5.84312) / A + 40.01707 / 100), 3);
    // and it is slower than the same two legs with no corner penalty at all.
    expect(e.cutSeconds).toBeGreaterThan(est("G1 X100 F6000", { accel: A }).cutSeconds);
  });

  test("a spindle or tool word between moves breaks the planning", () => {
    const joined = est("G1 X10 F6000\nG1 X20", { accel: A }).cutSeconds;
    const stopped = est("G1 X10 F6000\nM5\nG1 X20", { accel: A }).cutSeconds;
    expect(stopped).toBeGreaterThan(joined);
    expect(est("G1 X10 F6000\nT2\nG1 X20", { accel: A }).cutSeconds).toBeCloseTo(stopped, 9);
    expect(est("G1 X10 F6000\nS8000\nG1 X20", { accel: A }).cutSeconds).toBeCloseTo(stopped, 9);
  });

  test("an inverse-time (G93) move keeps its fixed 1/F whatever the acceleration", () => {
    expect(est("G93\nG1 X5 A90 F2", { accel: A }).cutSeconds).toBeCloseTo(30, 9);
  });

  test("an inverse-time move isolates its neighbours: they are not planned across it", () => {
    // Two 10 mm moves on the same line either side of a G93 move. If the
    // controller could plan across it they would run straight on; it cannot, so
    // each starts and stops at rest — exactly what each costs on its own.
    const before = "G1 X10 F6000";
    const wrap = "G93\nG1 X15 A90 F2\nG94";
    const after = "G1 X25 F6000";
    const together = est(`${before}\n${wrap}\n${after}`, { accel: A }).cutSeconds;
    // 10 mm from rest to rest at 100 mm/s and 1000 mm/s²: 5 mm up, 5 mm down,
    // nothing left to cruise = 0.1 + 0.1 s. Twice, plus the wrap's own 60/F.
    expect(together).toBeCloseTo(0.2 + 30 + 0.2, 9);
    // The same two moves with no G93 between them do run straight on.
    expect(est("G1 X10 F6000\nG1 X20", { accel: A }).cutSeconds).toBeLessThan(0.4);
  });
});

describe("per-axis rapid limits", () => {
  test("a Z-only rapid is as slow as Z is", () => {
    // 600 mm/min = 10 mm/s.
    expect(est("G0 Z-10", { rapidZ: 600 }).rapidSeconds).toBeCloseTo(1, 9);
  });

  test("a diagonal rapid is faster than either axis alone: no axis exceeds its limit", () => {
    // 3-4-5: 50 mm path with X at 0.6 and Y at 0.8 of it. Y reaches 100 mm/s
    // first, so the path runs at 100 / 0.8 = 125 mm/s.
    expect(est("G0 X30 Y40", { rapidXY: 6000 }).rapidSeconds).toBeCloseTo(50 / 125, 9);
  });

  test("a move that climbs while it travels waits on Z", () => {
    // 30 across, 40 down: Z (10 mm/s, share 0.8) is the bottleneck at 12.5 mm/s.
    expect(est("G0 X30 Z-40", { rapidXY: 6000, rapidZ: 600 }).rapidSeconds).toBeCloseTo(
      50 / 12.5,
      9,
    );
  });

  test("a limit that was not given falls back to the default rapid rate", () => {
    // Only XY set: a Z-only rapid still moves at DEFAULT_RAPID_RATE.
    expect(est("G0 Z-10", { rapidXY: 6000 }).rapidSeconds).toBeCloseTo(
      10 / (DEFAULT_RAPID_RATE / 60),
      9,
    );
  });

  test("setting only an acceleration leaves rapids timed as they always were", () => {
    // An effectively infinite acceleration: nothing left but the cruise.
    expect(est("G0 X60", { accel: 1e12 }).rapidSeconds).toBeCloseTo(
      60 / (DEFAULT_RAPID_RATE / 60),
      6,
    );
  });

  test("a feed move is held to a limit the machine was told about", () => {
    // 3000 mm/min down Z wants 50 mm/s; Z can only do 10.
    expect(est("G1 Z-10 F3000", { rapidZ: 600 }).cutSeconds).toBeCloseTo(1, 9);
    // With nothing known about Z, the feed is taken at its word.
    expect(est("G1 Z-10 F3000", { accel: 1e12 }).cutSeconds).toBeCloseTo(10 / 50, 6);
  });
});

describe("what 'not told' means", () => {
  const prog = ["G0 X50 Y20", "G1 Z-3 F300", "G1 X100 F1200", "G1 Y60", "G0 Z5"].join("\n");
  const today = estimateGCodeTime(prog);

  test.each([
    ["null", null],
    ["empty", {}],
    ["zero", { rapidXY: 0, rapidZ: 0, accel: 0 }],
    ["negative", { rapidXY: -5, accel: -1 }],
    ["NaN", { rapidXY: Number.NaN, accel: Number.NaN }],
    ["Infinity", { rapidZ: Number.POSITIVE_INFINITY }],
  ])("%s motion is exactly today's estimate", (_label, motion) => {
    expect(estimateGCodeTime(prog, { motion })).toEqual(today);
  });
});

describe("perturbation: change one input, the answer must move the right way", () => {
  // A program with every shape the planner cares about: rapids, plunges, a
  // corner, a reversal and an arc.
  const prog = [
    "G0 Z5",
    "G0 X10 Y10",
    "G1 Z-2 F300",
    "G1 X60 F2400",
    "G1 Y40",
    "G1 X10",
    "G3 X10 Y10 I0 J-15",
    "G0 Z5",
  ].join("\n");
  const base: MachineMotion = { rapidXY: 6000, rapidZ: 1500 };

  test("a higher acceleration never takes longer", () => {
    let prev = Number.POSITIVE_INFINITY;
    for (const accel of [25, 50, 100, 250, 500, 1000, 5000]) {
      const s = est(prog, { ...base, accel }).seconds;
      expect(s, `accel ${accel}`).toBeLessThanOrEqual(prev + 1e-9);
      prev = s;
    }
  });

  test("adding acceleration never makes the same program faster", () => {
    const without = est(prog, base).seconds;
    for (const accel of [50, 200, 1000]) {
      expect(est(prog, { ...base, accel }).seconds, `accel ${accel}`).toBeGreaterThanOrEqual(
        without - 1e-9,
      );
    }
  });

  test("a faster rapid never takes longer", () => {
    expect(est(prog, { ...base, rapidXY: 12000 }).seconds).toBeLessThanOrEqual(
      est(prog, base).seconds,
    );
    expect(est(prog, { ...base, rapidZ: 3000 }).seconds).toBeLessThanOrEqual(
      est(prog, base).seconds,
    );
  });

  test("cut and rapid time add up to the total", () => {
    const e = est(prog, { ...base, accel: 200 });
    expect(e.cutSeconds + e.rapidSeconds).toBeCloseTo(e.seconds, 9);
  });
});

describe("on the shipped examples", () => {
  // The real programs, not a hand-built one: acceleration can only ever add time
  // to a program, whatever shapes it contains. A planner that ever made a real
  // job FASTER than constant speed would be inventing time it does not have.
  registerBundledFonts();
  const dir = join(here, "..", "examples");
  const mill = readdirSync(dir)
    .filter((f) => f.endsWith(".rcam"))
    .filter((f) => (JSON.parse(readFileSync(join(dir, f), "utf8")).machineKind ?? "mill") === "mill");

  test("the corpus is real", () => {
    expect(mill.length).toBeGreaterThan(8);
  });

  test("acceleration never makes an example faster, and slows at least one", () => {
    const motion: MachineMotion = { rapidXY: 6000, rapidZ: 1500 };
    let slowed = 0;
    for (const f of mill) {
      let programs: ReturnType<typeof postRcamText>["programs"];
      try {
        programs = postRcamText(readFileSync(join(dir, f), "utf8"), f, {
          postProcessor: "grbl",
        }).programs;
      } catch {
        continue; // a drawing with no toolpaths has nothing to post
      }
      for (const p of programs) {
        const flat = estimateGCodeTime(p.gcode, { motion }).seconds;
        const planned = estimateGCodeTime(p.gcode, { motion: { ...motion, accel: 200 } }).seconds;
        expect(planned, `${f} ${p.name}`).toBeGreaterThanOrEqual(flat - 1e-6);
        if (planned > flat * 1.01) slowed++;
      }
    }
    expect(slowed, "no example was slowed — the planner is doing nothing").toBeGreaterThan(0);
  });
});
