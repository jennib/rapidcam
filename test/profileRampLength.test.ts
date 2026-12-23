/**
 * How LONG a profile takes to go down. The entry used to spread every stepdown
 * over at least one whole lap of the outline, whatever the ramp angle said, and
 * then cut the level lap: two trips round a 2 m cabinet panel for each pass. The
 * ramp is now as long as the angle needs and no longer, and it ends where the
 * lap starts, so the lap itself levels it.
 *
 * Read back from the posted program, move by move.
 * Run with: npx vitest run test/profileRampLength.test.ts
 */
import { expect, test } from "vitest";
import { generateGCode } from "../src/cam/gcode";
import type { CAMOperation } from "../src/cam/types";
import { CADDocument } from "../src/model/document";
import { CircleEntity, type Entity, RectEntity } from "../src/model/entities";

const T = 19;
interface Move {
  g: number;
  from: [number, number, number];
  to: [number, number, number];
  /** Length in the plane, along the arc for an arc. */
  xy: number;
  f: number;
}

function moves(g: string): Move[] {
  let [x, y, z, f] = [0, 0, 50, 0];
  const out: Move[] = [];
  for (const line of g.split("\n")) {
    const m = /^G([0-3]) /.exec(line);
    if (!m) continue;
    const w = (k: string): number | undefined => {
      const r = new RegExp(` ${k}(-?[\\d.]+)`).exec(line);
      return r ? Number(r[1]) : undefined;
    };
    const to: [number, number, number] = [w("X") ?? x, w("Y") ?? y, w("Z") ?? z];
    f = w("F") ?? f;
    let xy = Math.hypot(to[0] - x, to[1] - y);
    const code = Number(m[1]);
    if (code >= 2) {
      const [i, j] = [w("I") ?? 0, w("J") ?? 0];
      const a0 = Math.atan2(-j, -i);
      const a1 = Math.atan2(to[1] - (y + j), to[0] - (x + i));
      let sweep = code === 2 ? a0 - a1 : a1 - a0;
      while (sweep <= 1e-4) sweep += 2 * Math.PI;
      while (sweep > 2 * Math.PI + 1e-4) sweep -= 2 * Math.PI;
      xy = Math.hypot(i, j) * sweep;
    }
    out.push({ g: code, from: [x, y, z], to, xy, f });
    [x, y, z] = to;
  }
  return out;
}

const isRamp = (m: Move) => m.g !== 0 && m.xy > 1e-6 && m.to[2] < m.from[2] - 1e-9;
const isLevel = (m: Move) => m.g !== 0 && m.xy > 1e-6 && Math.abs(m.to[2] - m.from[2]) < 1e-9;
const sum = (ms: Move[]) => ms.reduce((s, m) => s + m.xy, 0);

function program(shape: () => Entity, extra: Partial<CAMOperation> = {}): Move[] {
  const doc = new CADDocument({ width: 1000, height: 1000 });
  doc.stockThickness = T;
  const e = doc.add(shape());
  const op = {
    id: "p",
    name: "p",
    type: "profile",
    side: "outside",
    entityIds: [e.id],
    diameter: 6,
    depth: -T,
    stepdown: 6,
    feedrate: 3000,
    plungeRate: 1000,
    spindleSpeed: 18000,
    safeZ: 5,
    ...extra,
  } as CAMOperation;
  doc.operations = [op];
  return moves(generateGCode([op], doc));
}

const panel = () => new RectEntity({ x: 100, y: 100 }, { x: 700, y: 500 });
/** The cutter's own path round the panel: the outline grown by its radius. */
const PANEL_LAP = 2 * (606 + 406);
const disc = () => new CircleEntity({ x: 400, y: 400 }, 200);
const DISC_LAP = 2 * Math.PI * 203;
const PASSES = [6, 6, 6, 1]; // 19 mm at a 6 mm stepdown
const slope = (depth: number, deg: number) => depth / Math.tan((deg * Math.PI) / 180);

for (const [name, shape, lap] of [
  ["a panel", panel, PANEL_LAP],
  ["a disc", disc, DISC_LAP],
] as const) {
  test(`${name} ramps over the length its angle needs, then goes round once per pass`, () => {
    for (const deg of [undefined, 3, 45]) {
      const ms = program(shape, { rampAngle: deg });
      expect(Math.abs(sum(ms.filter(isRamp)) - slope(T, deg ?? 10)), `ramp ${deg}`).toBeLessThan(1);
      expect(sum(ms.filter(isLevel)) / lap, `laps ${deg}`).toBeCloseTo(PASSES.length, 1);
    }
  });

  test(`${name}: each level lap starts and finishes where its ramp ended`, () => {
    const ms = program(shape);
    let checked = 0;
    ms.forEach((m, i) => {
      if (!isRamp(m) || (ms[i + 1] && isRamp(ms[i + 1]))) return;
      let j = i + 1;
      while (j < ms.length && isLevel(ms[j])) j++;
      const last = ms[j - 1].to;
      expect(Math.hypot(last[0] - m.to[0], last[1] - m.to[1])).toBeLessThan(0.01);
      expect(sum(ms.slice(i + 1, j)) / lap).toBeCloseTo(1, 2);
      checked++;
    });
    expect(checked).toBe(PASSES.length);
  });

  test(`${name}: a ramp is no steeper than asked and sinks no faster than the plunge rate`, () => {
    for (const deg of [1, 10, 30, 45]) {
      const ms = program(shape, { rampAngle: deg });
      // Coordinates post to a few decimals, so a very short move reads coarse.
      const ramps = ms.filter((m) => isRamp(m) && m.xy > 2);
      if (deg < 45) expect(ramps.length).toBeGreaterThan(0);
      for (const m of ramps) {
        const dz = m.from[2] - m.to[2];
        expect((Math.atan2(dz, m.xy) * 180) / Math.PI).toBeLessThan(deg + 0.1);
        expect((m.f * dz) / Math.hypot(dz, m.xy)).toBeLessThan(1010);
        expect(m.f).toBeLessThanOrEqual(3000);
      }
      for (const m of ms.filter(isLevel)) expect(m.f, "the lap cuts at the feed").toBe(3000);
    }
  });
}

test("a ramp longer than the outline goes round as often as it needs", () => {
  const tiny = () => new RectEntity({ x: 100, y: 100 }, { x: 109, y: 109 });
  const ms = program(tiny, { rampAngle: 1 });
  expect(sum(ms.filter(isRamp)) / slope(T, 1)).toBeCloseTo(1, 1);
});

test("the ramp leaves the tabs standing", () => {
  const tabs = { enabled: true, count: 12, width: 40, height: 3 };
  for (const deg of [undefined, 1, 45]) {
    const ms = program(panel, { rampAngle: deg, tabs });
    expect(ms.filter(isRamp).length).toBeGreaterThan(0);
    for (const m of ms.filter(isRamp)) expect(m.to[2]).toBeGreaterThanOrEqual(-T + 3 - 1e-6);
    // Control: the tabs are there, twelve of them, ridden over at their tops.
    const tops = ms.filter((m) => isLevel(m) && Math.abs(m.to[2] + T - 3) < 1e-6);
    expect(tops.length).toBeGreaterThanOrEqual(12);
  }
});

test("a ramp starts at the start depth, not at the top of the board", () => {
  for (const shape of [panel, disc]) {
    const ramps = program(shape, { startDepth: -4 }).filter(isRamp);
    expect(ramps[0].from[2]).toBeCloseTo(-4, 6);
    expect(Math.abs(sum(ramps) - slope(T - 4, 10))).toBeLessThan(1);
  }
});

test("the finishing lap still plunges into the slot already cut", () => {
  for (const shape of [panel, disc]) {
    const ms = program(shape, { finishPass: true, finishAllowance: 0.3 });
    expect(Math.abs(sum(ms.filter(isRamp)) - slope(T, 10))).toBeLessThan(1);
    const down = ms.filter((m) => m.g === 1 && m.xy < 1e-6 && m.to[2] < m.from[2]).at(-1);
    expect(down?.to[2]).toBeCloseTo(-T, 6);
  }
});
