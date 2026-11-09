/**
 * A tufting user's A limit switch is on the left, and gSender reads homing there
 * as the axis minimum, so every homing ended with a hand jog to the other side.
 * "A0 points: Left" makes the program's A0 the switch: A0 left, A90 up, A180 right.
 *
 * What must hold is physical: read off the posted program, the gun still points
 * the way it travels. Everything else about the program stays as it was.
 */

import { describe, expect, it } from "vitest";
import { generateTuftGCode } from "../src/cam/tuftgcode";
import { lintTuftProgram } from "../src/cam/tufting/tuftLint";
import { plannerFrame, sanitizeTuftMachine, type TuftMachine, turnBetween } from "../src/cam/tufting/tuftMachine";
import type { CAMOperation } from "../src/cam/types";
import { CADDocument } from "../src/model/document";
import { CircleEntity, LineEntity, PolylineEntity, RectEntity } from "../src/model/entities";

function tuftOp(over: Partial<CAMOperation> = {}): CAMOperation {
  return {
    id: "op1",
    name: "Red",
    type: "tuft-line",
    entityIds: [],
    side: "outside",
    toolType: "end-mill",
    toolNumber: 1,
    diameter: 4,
    feedrate: 600,
    plungeRate: 300,
    spindleSpeed: 0,
    safeZ: 5,
    depth: -3,
    stepdown: 1.5,
    stepover: 0.4,
    ...over,
  };
}

function busy(): { doc: CADDocument; ops: CAMOperation[] } {
  const doc = new CADDocument({ width: 400, height: 300 });
  doc.machineKind = "tufting";
  doc.origin = { x: "left", y: "front", z: "top" };
  doc.add(new CircleEntity({ x: 100, y: 100 }, 40, "C"));
  doc.add(new RectEntity({ x: 200, y: 50 }, { x: 330, y: 140 }, "R"));
  doc.add(
    new PolylineEntity(
      [
        { x: 30, y: 200 },
        { x: 60, y: 260 },
        { x: 90, y: 210 },
      ],
      false,
      "P",
    ),
  );
  return { doc, ops: [tuftOp({ entityIds: ["C", "R", "P"] })] };
}

const GUNS: Partial<TuftMachine>[] = [
  {},
  { pivotInCloth: false },
  { turnFeed: 1800 },
  { turn: "free", aMin: 0, aMax: 180, liftAngle: 30 },
  { turn: "free", aMin: -10, aMax: 190, liftAngle: 15, turnFeed: 1800 },
  { yUpOnly: false, mirror: false },
];

const lintOf = (g: string, m: Partial<TuftMachine>) =>
  lintTuftProgram(g, { bounds: { xMin: 0, xMax: 400, yMin: 0, yMax: 300 }, machine: sanitizeTuftMachine(m) });
const codes = (g: string, m: Partial<TuftMachine>) => lintOf(g, m).map((f) => f.code);
const motion = (g: string): string[] => g.split("\n").filter((l) => /^G[0-3]\b/.test(l));
const aWord = (l: string): number | null => {
  const r = /\bA(-?[\d.]+)/.exec(l.split(";")[0]);
  return r ? Number(r[1]) : null;
};

describe("A0 pointing left", () => {
  it("posts every A word as its mirror, and not one other thing differently", () => {
    for (const gun of GUNS) {
      const { doc, ops } = busy();
      const what = JSON.stringify(gun);
      const right = motion(generateTuftGCode(ops, doc, { machine: gun }));
      const left = motion(generateTuftGCode(ops, doc, { machine: { ...gun, aZeroLeft: true } }));
      expect(left.length, what).toBe(right.length);
      let words = 0;
      for (const [i, l] of right.entries()) {
        const a = aWord(l);
        if (a === null) {
          expect(left[i], what).toBe(l);
          continue;
        }
        words++;
        expect(aWord(left[i]), `${what}: ${l}`).toBeCloseTo(180 - a, 3);
        // The same line once the A word is out of it.
        const strip = (s: string): string => s.replace(/\bA-?[\d.]+/, "A");
        expect(strip(left[i]), what).toBe(strip(l));
      }
      expect(words, what).toBeGreaterThan(3); // control: there were A words to mirror
    }
  });

  it("points the gun the way it travels, read off the program: left is A0, right is A180", () => {
    const doc = new CADDocument({ width: 400, height: 300 });
    doc.machineKind = "tufting";
    doc.origin = { x: "left", y: "front", z: "top" };
    doc.add(new LineEntity({ x: 50, y: 50 }, { x: 50, y: 150 }, "U"));
    doc.add(
      new PolylineEntity(
        [
          { x: 100, y: 100 },
          { x: 200, y: 100 },
          { x: 100, y: 180 },
        ],
        false,
        "Z",
      ),
    );
    const m: Partial<TuftMachine> = { aZeroLeft: true, mirror: false, pivotInCloth: false, stops: [0, 45, 90, 135, 180] };
    const body = generateTuftGCode([tuftOp({ entityIds: ["U", "Z"] })], doc, { machine: m }).split("\n");
    let x = 0;
    let y = 0;
    let a = 0;
    let checked = 0;
    for (const l of body) {
      if (!/^G[01]\b/.test(l)) continue;
      const w = (c: string): number | null => {
        const r = new RegExp(`\\b${c}(-?[\\d.]+)`).exec(l);
        return r ? Number(r[1]) : null;
      };
      const nx = w("X") ?? x;
      const ny = w("Y") ?? y;
      a = w("A") ?? a;
      if (/^G1 X/.test(l)) {
        const dir = (Math.atan2(ny - y, nx - x) * 180) / Math.PI;
        // In this machine's terms, travelling at `dir` is A = 180 - dir.
        expect(Math.abs(turnBetween(180 - dir, a)), l).toBeLessThanOrEqual(45.01);
        // Plainly: heading right must not be near A0, nor heading left near A180.
        if (Math.abs(ny - y) < 1e-6) expect(a, l).toBe(nx > x ? 180 : 0);
        checked++;
      }
      x = nx;
      y = ny;
    }
    expect(checked).toBeGreaterThan(2);
  });

  it("the pre-flight reads the posted program clean, and the other reference's program as broken", () => {
    for (const gun of GUNS) {
      const { doc, ops } = busy();
      const what = JSON.stringify(gun);
      const left = { ...gun, aZeroLeft: true };
      const g = generateTuftGCode(ops, doc, { machine: left });
      expect(lintOf(g, left), what).toEqual([]);
    }
    // Control: without translating the words, the same program breaks the rule,
    // so a clean result above is the pre-flight reading the setting, not silence.
    const { doc, ops } = busy();
    const g = generateTuftGCode(ops, doc, { machine: { aZeroLeft: true } });
    expect(codes(g, {})).toContain("tuft-gun-misaligned");
    const right = generateTuftGCode(ops, doc);
    expect(codes(right, { aZeroLeft: true })).toContain("tuft-gun-misaligned");
  });

  it("reads gun angles and ranges as this machine's own numbers", () => {
    const doc = new CADDocument({ width: 400, height: 300 });
    doc.machineKind = "tufting";
    doc.origin = { x: "left", y: "front", z: "top" };
    doc.add(new LineEntity({ x: 200, y: 50 }, { x: 150, y: 100 }, "UL")); // up and to the left
    doc.add(new LineEntity({ x: 250, y: 50 }, { x: 300, y: 100 }, "UR")); // up and to the right
    const op = (id: string) => tuftOp({ entityIds: [id] });
    // This machine's A only reaches 0..90: that is left to up, so up-right is out of reach.
    const m: Partial<TuftMachine> = { aZeroLeft: true, mirror: false, turn: "free", aMin: 0, aMax: 90 };
    const upLeft = generateTuftGCode([op("UL")], doc, { machine: m });
    expect(upLeft).not.toContain("; NOTE:");
    expect(motion(upLeft).find((l) => l.startsWith("G0 X"))).toMatch(/\bA45\b/);
    expect(lintOf(upLeft, m)).toEqual([]);
    const upRight = generateTuftGCode([op("UR")], doc, { machine: m });
    expect(upRight).toContain("can't face");
    // The header says the numbers as they were typed, and which way A runs.
    expect(upLeft).toContain("turns freely from A0 to A90");
    expect(upLeft).toContain("; A0 = gun travels toward -X, A90 = up, A180 = toward +X");
  });

  it("reports an angle out of reach in the machine's numbers, not the planner's", () => {
    const m: Partial<TuftMachine> = { aZeroLeft: true, stops: [0, 90, 180] };
    const f = lintOf("G21\nG90\nG0 X10 Y10 A30\n", m).find((x) => x.code === "tuft-angle-unreachable");
    expect(f?.message).toContain("A30");
  });

  it("is off to start with: the same bytes as a machine that never heard of it", () => {
    const { doc, ops } = busy();
    expect(generateTuftGCode(ops, doc, { machine: { aZeroLeft: false } })).toBe(generateTuftGCode(ops, doc));
    expect(sanitizeTuftMachine({}).aZeroLeft).toBe(false);
    expect(sanitizeTuftMachine({ aZeroLeft: "yes" }).aZeroLeft).toBe(false);
    expect(sanitizeTuftMachine({ aZeroLeft: true }).aZeroLeft).toBe(true);
  });

  it("the planner's frame can be asked for twice", () => {
    const once = plannerFrame(sanitizeTuftMachine({ aZeroLeft: true, turn: "free", aMin: 0, aMax: 90, stops: [0, 30] }));
    expect(once).toMatchObject({ aMin: 90, aMax: 180, stops: [150, 180], aZeroLeft: false });
    expect(plannerFrame(once)).toEqual(once);
  });
});
