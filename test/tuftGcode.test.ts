/**
 * Tufting programs, end to end: a document in, G-code out, and the pre-flight
 * reading that G-code back.
 *
 * The planner's own tests (tuftPlan.test.ts) prove its runs keep the machine's
 * rules. These prove the PROGRAM does — by parsing what was posted with the
 * pre-flight, which knows nothing about the planner — and that the pre-flight
 * can see a broken rule at all: each check is shown firing on a hand-broken
 * program first, so a clean result on a real one is evidence, not silence.
 */

import { describe, expect, it } from "vitest";
import { generateGCode } from "../src/cam/gcode";
import { buildLintContext, lintGCode } from "../src/cam/lint";
import { generateTuftGCode, planTuftOps } from "../src/cam/tuftgcode";
import { estimateGCodeTime } from "../src/cam/timeEstimate";
import { lintTuftProgram } from "../src/cam/tufting/tuftLint";
import { sanitizeTuftMachine, type TuftMachine, turnBetween } from "../src/cam/tufting/tuftMachine";
import type { CAMOperation } from "../src/cam/types";
import { applyFile, serializeDoc } from "../src/io/fileio";
import { CADDocument, stockFootprint } from "../src/model/document";
import { ArcEntity, CircleEntity, EllipseEntity, LineEntity, PolylineEntity, RectEntity } from "../src/model/entities";

function tuftDoc(): CADDocument {
  const doc = new CADDocument({ width: 400, height: 300 });
  doc.machineKind = "tufting";
  doc.origin = { x: "left", y: "front", z: "top" };
  return doc;
}

function tuftOp(over: Partial<CAMOperation>): CAMOperation {
  return {
    id: "op1",
    name: "Red",
    type: "tuft-fill",
    entityIds: [],
    side: "outside",
    toolType: "end-mill",
    toolNumber: 1,
    diameter: 4,
    feedrate: 1200,
    plungeRate: 300,
    spindleSpeed: 0,
    safeZ: 5,
    depth: -3,
    stepdown: 1.5,
    stepover: 0.4,
    ...over,
  };
}

const lines = (g: string): string[] => g.split("\n");
const motion = (g: string): string[] => lines(g).filter((l) => /^G[0-3]\b/.test(l));
const bounds = { xMin: 0, xMax: 400, yMin: 0, yMax: 300 };
const lintClean = (g: string, m: Partial<TuftMachine> = {}) =>
  lintTuftProgram(g, { bounds, machine: sanitizeTuftMachine(m) });

/** A design with a bit of everything the planner has to handle. */
function busyDoc(): { doc: CADDocument; ops: CAMOperation[] } {
  const doc = tuftDoc();
  doc.add(new CircleEntity({ x: 100, y: 100 }, 40, "C1"));
  doc.add(new CircleEntity({ x: 100, y: 100 }, 15, "C2")); // a hole in C1
  doc.add(new RectEntity({ x: 200, y: 50 }, { x: 330, y: 140 }, "R1"));
  doc.add(new LineEntity({ x: 220, y: 250 }, { x: 360, y: 180 }, "L1")); // runs DOWN as drawn
  // Gently downhill: within reach of the 0° stop, so only the up-only rule
  // keeps it from being stitched as drawn. (Found by deleting that rule: the
  // suite stayed green until this line existed.)
  doc.add(new LineEntity({ x: 20, y: 150 }, { x: 180, y: 130 }, "L2"));
  doc.add(
    new PolylineEntity(
      [
        { x: 30, y: 200 },
        { x: 60, y: 260 },
        { x: 90, y: 210 },
        { x: 120, y: 270 },
        { x: 150, y: 205 },
      ],
      false,
      "P1",
    ),
  );
  const ops = [
    tuftOp({ id: "f1", name: "Blue", type: "tuft-fill", entityIds: ["C1", "C2"] }),
    tuftOp({ id: "f2", name: "Gold", type: "tuft-fill", entityIds: ["R1"], tuftFillAngle: 0 }),
    tuftOp({ id: "l1", name: "Black", type: "tuft-line", entityIds: ["L1", "L2", "P1", "R1"] }),
  ];
  doc.operations.push(...ops);
  return { doc, ops };
}

describe("the pre-flight can see each broken rule (controls)", () => {
  const head = "G21\nG90\nG0 Z15\nG0 X10 Y10 A90\nG1 Z-2 F500\n";
  it("a rapid with the needle in", () => {
    const f = lintClean(`${head}G0 X20 Y30\n`);
    expect(f.map((x) => x.code)).toContain("tuft-rapid-in-cloth");
  });
  it("a stitch that moves down", () => {
    const f = lintClean(`${head}G1 X10 Y5 F1000\n`);
    expect(f.map((x) => x.code)).toContain("tuft-y-down");
    // …which is fine on a machine whose Y may go down, with its gun facing down.
    const down = "G21\nG90\nG0 Z15\nG0 X10 Y10 A270\nG1 Z-2 F500\nG1 X10 Y5 F1000\n";
    expect(lintClean(down, { yUpOnly: false, stops: [0, 90, 180, 270] })).toEqual([]);
  });
  it("a turn with the needle in", () => {
    const f = lintClean(`${head}G1 X10 Y20 A135 F1000\n`);
    expect(f.map((x) => x.code)).toContain("tuft-turn-in-cloth");
  });
  it("a stitch running a different way from the gun", () => {
    const f = lintClean(`${head}G1 X60 Y10 F1000\n`); // A90, but travelling +X
    expect(f.map((x) => x.code)).toEqual(["tuft-gun-misaligned"]);
    // Within the stop's reach is aligned enough: 20° off a 90° stop.
    const x = (10 + 50 * Math.tan((20 * Math.PI) / 180)).toFixed(3);
    expect(lintClean(`${head}G1 X${x} Y60 F1000\n`)).toEqual([]);
  });
  it("an angle the gun can't reach", () => {
    const f = lintClean("G0 Z15\nG0 X10 Y10 A60\n");
    expect(f.map((x) => x.code)).toEqual(["tuft-angle-unreachable"]);
  });
  it("a stitch outside the frame", () => {
    const f = lintClean(`${head}G1 X10 Y400 F1000\n`);
    expect(f.map((x) => x.code)).toContain("tuft-outside-frame");
  });
  it("travel with the needle out is none of those", () => {
    expect(lintClean(`${head}G1 X10 Y30 F1000\nG0 Z15\nG0 X300 Y5 A0\n`)).toEqual([]);
  });
});

describe("a tufting program", () => {
  it("is routed by machine type and keeps every rule", () => {
    const { doc, ops } = busyDoc();
    const g = generateGCode(ops, doc);
    expect(g).toContain("; Tufting machine: X across, Y up, Z needle in/out, A gun angle");
    expect(lintClean(g)).toEqual([]);
    // The first motion is the needle coming out, before anything moves sideways.
    expect(motion(g)[0]).toBe("G0 Z15 ; needle out");
    // Never a mill word: no spindle speed per tool, no tool change, no depth ladder.
    expect(g).not.toMatch(/\bM6\b|\bT\d/);
  });

  it("stitches a run as: travel and turn, needle in, gun on, stitch, gun off, needle out", () => {
    const doc = tuftDoc();
    doc.add(new LineEntity({ x: 10, y: 10 }, { x: 10, y: 60 }, "L"));
    const g = generateTuftGCode([tuftOp({ type: "tuft-line", entityIds: ["L"] })], doc, {
      machine: { mirror: false },
    });
    const body = lines(g);
    const at = body.indexOf("G0 X10 Y10 A90");
    expect(at).toBeGreaterThan(0);
    expect(body.slice(at, at + 7)).toEqual([
      "G0 X10 Y10 A90",
      "G1 Z-2 F500",
      "M3 S1000",
      "G4 P0.5",
      "G1 X10 Y60 F1200",
      "M5",
      "G0 Z15",
    ]);
  });

  it("mirrors left-right for tufting from the back, about the frame's centre", () => {
    const doc = tuftDoc();
    doc.add(new LineEntity({ x: 10, y: 10 }, { x: 10, y: 60 }, "L"));
    const op = tuftOp({ type: "tuft-line", entityIds: ["L"] });
    expect(generateTuftGCode([op], doc)).toContain("G0 X390 Y10 A90");
    expect(generateTuftGCode([op], doc, { machine: { mirror: false } })).toContain(
      "G0 X10 Y10 A90",
    );
  });

  it("a mirrored diagonal turns the other way", () => {
    const doc = tuftDoc();
    doc.add(new LineEntity({ x: 10, y: 10 }, { x: 60, y: 60 }, "L"));
    const op = tuftOp({ type: "tuft-line", entityIds: ["L"] });
    expect(generateTuftGCode([op], doc)).toMatch(/G0 X390 Y10 A135/);
    expect(generateTuftGCode([op], doc, { machine: { mirror: false } })).toMatch(/G0 X10 Y10 A45/);
  });

  it("stops to change yarn between toolpaths, never before the first", () => {
    const { doc, ops } = busyDoc();
    const g = generateTuftGCode(ops, doc);
    const m0 = lines(g).filter((l) => l.startsWith("M0"));
    expect(m0).toEqual([
      'M0 ; change yarn for "Gold", then cycle start',
      'M0 ; change yarn for "Black", then cycle start',
    ]);
    const noPause = ops.map((o) => ({ ...o, tuftPause: false }));
    expect(generateTuftGCode(noPause, doc)).not.toMatch(/^M0/m);
  });

  describe("yarn change as a tool change (M6)", () => {
    const m6 = { machine: { yarnChange: "m6" as const } };

    it("numbers the yarns in order, the first included, and never pauses", () => {
      const { doc, ops } = busyDoc();
      const g = generateTuftGCode(ops, doc, m6);
      expect(lines(g).filter((l) => /^T\d/.test(l))).toEqual([
        'T1 M6 ; yarn 1 for "Blue"',
        'T2 M6 ; yarn 2 for "Gold"',
        'T3 M6 ; yarn 3 for "Black"',
      ]);
      expect(g).not.toMatch(/^M0/m);
      expect(g).toContain("; Yarn changes are T/M6 tool changes");
    });

    it("selects each yarn before that toolpath stitches, with the needle out", () => {
      const { doc, ops } = busyDoc();
      const g = lines(generateTuftGCode(ops, doc, m6));
      for (const [yarn, name] of [[1, "Blue"], [2, "Gold"], [3, "Black"]] as const) {
        const header = g.findIndex((l) => l.startsWith("; ---") && l.includes(`"${name}"`));
        const tc = g.indexOf(`T${yarn} M6 ; yarn ${yarn} for "${name}"`);
        const firstMove = g.findIndex((l, i) => i > header && /^G[0-3]\b/.test(l));
        expect(header).toBeGreaterThan(-1);
        expect(tc).toBeGreaterThan(header);
        expect(tc).toBeLessThan(firstMove);
        // Every toolpath ends needle out and gun off: the last Z before the
        // change is the clearance height.
        const lastZ = g.slice(0, tc).reverse().find((l) => /\bZ-?[\d.]+/.test(l));
        expect(lastZ).toMatch(/Z15\b/);
      }
    });

    it("keeps the yarn, and its number, where Stop to change yarn is unticked", () => {
      const { doc, ops } = busyDoc();
      const same = ops.map((o) => (o.name === "Gold" ? { ...o, tuftPause: false } : o));
      expect(lines(generateTuftGCode(same, doc, m6)).filter((l) => /^T\d/.test(l))).toEqual([
        'T1 M6 ; yarn 1 for "Blue"',
        'T2 M6 ; yarn 2 for "Black"',
      ]);
    });

    it("leaves moving to a change position to the controller's routine", () => {
      const { doc, ops } = busyDoc();
      doc.toolChangePosition = { x: 5, y: 290 };
      expect(generateTuftGCode(ops, doc, m6)).not.toContain("yarn change position");
    });

    it("passes the pre-flight", () => {
      const { doc, ops } = busyDoc();
      expect(lintClean(generateTuftGCode(ops, doc, m6), { yarnChange: "m6" })).toEqual([]);
    });

    it("is off unless asked for", () => {
      expect(sanitizeTuftMachine({}).yarnChange).toBe("pause");
      expect(sanitizeTuftMachine({ yarnChange: "M6" }).yarnChange).toBe("pause");
      expect(sanitizeTuftMachine({ yarnChange: "m6" }).yarnChange).toBe("m6");
      const { doc, ops } = busyDoc();
      expect(generateTuftGCode(ops, doc)).not.toMatch(/M6/);
    });
  });

  it("parks at the yarn change position when one is set", () => {
    const { doc, ops } = busyDoc();
    doc.toolChangePosition = { x: 5, y: 290 };
    const g = lines(generateTuftGCode(ops, doc));
    const at = g.indexOf('M0 ; change yarn for "Gold", then cycle start');
    expect(g[at - 1]).toBe("G0 X5 Y290 ; yarn change position");
  });

  it("a fill outlines its shape first unless told not to", () => {
    const doc = tuftDoc();
    doc.add(new RectEntity({ x: 0, y: 0 }, { x: 40, y: 20 }, "R"));
    const op = tuftOp({ entityIds: ["R"], tuftRowSpacing: 5, tuftFillAngle: 90 });
    const [withOutline] = planTuftOps([op], doc, { mirror: false });
    const [without] = planTuftOps([{ ...op, tuftOutline: false }], doc, { mirror: false });
    expect(withOutline.runs.length - without.runs.length).toBe(4); // four sides
    expect(without.runs.length).toBe(8); // 40mm / 5mm rows, each climbing
    for (const r of without.runs) expect(r.a[0]).toBe(90);
  });

  it("a free-turning gun turns while stitching under inverse-time feed", () => {
    const { doc, ops } = busyDoc();
    const m: Partial<TuftMachine> = { turn: "free", aMin: 0, aMax: 180, liftAngle: 30 };
    const g = generateTuftGCode(ops, doc, { machine: m });
    expect(g).toMatch(/^G93$/m);
    expect(g).toMatch(/^G94$/m);
    expect(lintClean(g, m)).toEqual([]);
    // Fewer runs than a stop gun on the same circles: it doesn't lift every 45°.
    const freeRuns = planTuftOps(ops, doc, m).reduce((s, p) => s + p.runs.length, 0);
    const stopRuns = planTuftOps(ops, doc).reduce((s, p) => s + p.runs.length, 0);
    expect(freeRuns).toBeLessThan(stopRuns);
  });

  it("keeps the rules under perturbation: one input changed at a time", () => {
    const variants: Partial<TuftMachine>[] = [
      {},
      { mirror: false },
      { stops: [0, 90, 180] },
      { stops: [0, 30, 60, 90, 120, 150, 180] },
      { turn: "free", aMin: -10, aMax: 190, liftAngle: 15 },
      { workZ: 20, clearZ: 0 }, // a machine whose Z goes +ve into the cloth
    ];
    for (const m of variants) {
      const { doc, ops } = busyDoc();
      expect(lintClean(generateTuftGCode(ops, doc, { machine: m }), m)).toEqual([]);
    }
    for (const angle of [0, 45, 90, 135]) {
      const { doc, ops } = busyDoc();
      const tilted = ops.map((o) => (o.type === "tuft-fill" ? { ...o, tuftFillAngle: angle } : o));
      expect(lintClean(generateTuftGCode(tilted, doc))).toEqual([]);
    }
  });

  it("the full pre-flight flags a shape off the frame", () => {
    const { doc, ops } = busyDoc();
    const ctx = buildLintContext(doc);
    expect(lintGCode(generateGCode(ops, doc), ctx)).toEqual([]);
    doc.add(new CircleEntity({ x: 390, y: 150 }, 30, "OFF"));
    const off = [...ops, tuftOp({ id: "o", name: "Off", type: "tuft-line", entityIds: ["OFF"] })];
    doc.operations = off;
    const codes = lintGCode(generateGCode(off, doc), buildLintContext(doc)).map((f) => f.code);
    expect(codes).toContain("tuft-outside-frame");
  });

  it("says what it skipped", () => {
    const doc = tuftDoc();
    doc.add(new LineEntity({ x: 10, y: 10 }, { x: 50, y: 10 }, "OPEN"));
    const g = generateTuftGCode([tuftOp({ entityIds: ["OPEN"] })], doc);
    expect(g).toContain("; NOTE: 1 shape skipped — a fill needs a closed outline".replace("—", "-"));
    const m: Partial<TuftMachine> = { turn: "free", aMin: 0, aMax: 60 };
    doc.add(new RectEntity({ x: 100, y: 100 }, { x: 150, y: 150 }, "R"));
    const g2 = generateTuftGCode([tuftOp({ entityIds: ["R"], tuftOutline: false, tuftFillAngle: 90 })], doc, {
      machine: m,
    });
    expect(g2).toMatch(/NOTE: rows running at 90deg can't be tufted/);
  });
});

describe("tufting next to the other machine types", () => {
  it("a mill toolpath in a tufting document is skipped and reported", () => {
    const { doc, ops } = busyDoc();
    const profile = tuftOp({ id: "p", name: "Cutout", type: "profile", entityIds: ["R1"] });
    doc.operations = [...ops, profile];
    const g = generateGCode(doc.operations, doc);
    expect(g).toContain("; NOTE: profile is not a tufting toolpath - skipped");
    const codes = lintGCode(g, buildLintContext(doc)).map((f) => f.code);
    expect(codes).toContain("non-tufting-toolpath");
  });

  it("a tufting toolpath in a mill document is skipped and reported, never cut", () => {
    const { doc, ops } = busyDoc();
    doc.machineKind = "mill";
    const g = generateGCode(ops, doc);
    expect(g).toContain("NOTE: tufting toolpath");
    expect(g).not.toMatch(/^G1 X/m);
    const codes = lintGCode(g, buildLintContext(doc)).map((f) => f.code);
    expect(codes).toContain("tufting-toolpath-on-other-machine");
  });

  it("the tufting fields survive save and reopen", () => {
    const { doc } = busyDoc();
    doc.operations[0] = {
      ...doc.operations[0],
      tuftRowSpacing: 3.5,
      tuftFillAngle: 45,
      tuftOutline: false,
      tuftPause: false,
    };
    const back = new CADDocument({ width: 1, height: 1 });
    applyFile(back, JSON.parse(JSON.stringify(serializeDoc(doc, "Rug"))));
    expect(back.machineKind).toBe("tufting");
    expect(back.operations[0]).toMatchObject({
      type: "tuft-fill",
      tuftRowSpacing: 3.5,
      tuftFillAngle: 45,
      tuftOutline: false,
      tuftPause: false,
    });
  });
});

/**
 * A tufting user's report, 2026-10-29: a filled circle took 4.5 minutes, came
 * out of straight segments, and lifted the needle to turn at points where the
 * next stitch started from the last one. These hold the three answers — turn
 * in place, rows joined end to end, curves as arcs — and show the pre-flight
 * can see each new way to get them wrong.
 */
describe("turning in place, and curves as arcs", () => {
  const head = "G21\nG90\nG0 Z15\nG0 X10 Y10 A90\nG1 Z-2 F500\n";
  const codes = (g: string, m: Partial<TuftMachine> = {}) => lintClean(g, m).map((f) => f.code);

  it("controls: a turn on the spot is allowed only to a gun that turns in place", () => {
    expect(codes(`${head}G0 A135\nG1 X0 Y20 F1000\n`, { pivotInCloth: true })).toEqual([]);
    // Off, the same turn is a rapid with the needle in: the needle must come out.
    expect(codes(`${head}G0 A135\n`, { pivotInCloth: false })).toEqual(["tuft-rapid-in-cloth"]);
    // Standing still is the whole permission: a turn that also moves is not one.
    expect(codes(`${head}G0 X12 Y20 A135\n`, { pivotInCloth: true })).toContain("tuft-rapid-in-cloth");
    const f = lintClean(`${head}G1 X0 Y20 A135 F1000\n`, { pivotInCloth: true });
    expect(f.map((x) => x.code)).toEqual(["tuft-turn-in-cloth"]);
    expect(f[0].i18nKey).toBe("tuft-turn-in-cloth-stops-pivot");
  });

  it("controls: an arc is read as the curve it is, not as its chord", () => {
    // Level end to end, so a reader of the chord sees nothing wrong — but the
    // arc crests 1mm above its ends and comes back down.
    const crest = "G21\nG90\nG0 Z15\nG0 X10 Y10 A0\nG1 Z-2 F500\nG2 X30 Y10 I10 J-50 F1000\n";
    expect(codes(crest)).toEqual(["tuft-y-down"]);
    expect(codes(crest, { yUpOnly: false })).toEqual([]);
    // A quarter turn round from heading up to heading left, on a gun held at A90.
    expect(codes(`${head}G3 X0 Y20 I-10 J0 F1000\n`)).toEqual(["tuft-gun-misaligned"]);
    // The same arc's first eighth, which the 90° stop does reach.
    const x = (10 * Math.cos(Math.PI / 8)).toFixed(3);
    const y = (10 + 10 * Math.sin(Math.PI / 8)).toFixed(3);
    expect(codes(`G21\nG90\nG0 Z15\nG0 X10 Y10 A90\nG1 Z-2 F500\nG3 X${x} Y${y} I-10 J0 F1000\n`)).toEqual([]);
  });

  /** The user's job: one filled circle, 100mm across, at the defaults. */
  function filledCircle(): { doc: CADDocument; op: CAMOperation } {
    const doc = tuftDoc();
    doc.add(new CircleEntity({ x: 200, y: 150 }, 50, "C"));
    return { doc, op: tuftOp({ entityIds: ["C"] }) };
  }
  const plunges = (g: string): number => lines(g).filter((l) => l.startsWith("G1 Z-2")).length;

  it("a filled circle turns in place instead of lifting, and takes about half the time", () => {
    const { doc, op } = filledCircle();
    const pivoting = generateTuftGCode([op], doc);
    const lifting = generateTuftGCode([op], doc, { machine: { pivotInCloth: false } });
    expect(lintClean(pivoting)).toEqual([]);
    expect(lintClean(lifting, { pivotInCloth: false })).toEqual([]);
    // Outline: two halves, each a chain of turns. Fill: one pass, bottom to top.
    expect(plunges(pivoting)).toBe(3);
    expect(plunges(lifting)).toBeGreaterThan(20);
    const turns = lines(pivoting).filter((l) => l.endsWith("; turn in place"));
    expect(turns.length).toBeGreaterThan(20);
    for (const t of turns) expect(t).toMatch(/^G0 A-?\d+(\.\d+)? ; turn in place$/);
    expect(lifting).not.toContain("turn in place");
    // Against what the user ran — rows up the frame, a lift for every turn —
    // the same circle now posts in a little over half the time. What is left
    // is mostly the stitching itself, at the toolpath's stitch speed.
    const before = generateTuftGCode([{ ...op, tuftFillAngle: 90 }], doc, { machine: { pivotInCloth: false } });
    const secs = (g: string): number => estimateGCodeTime(g).seconds;
    const running = generateTuftGCode([op], doc, { machine: { stopGunToTurn: false } });
    expect(secs(running)).toBeLessThan(0.6 * secs(before));
    // Stopping the gun for each turn gives some of that back: two turns a row,
    // each with the gun's spin-up. Still well ahead of lifting at every one.
    expect(secs(pivoting)).toBeGreaterThan(secs(running));
    expect(secs(pivoting)).toBeLessThan(0.7 * secs(before));
    expect(secs(pivoting)).toBeLessThan(secs(lifting));
  });

  it("the outline is posted as arcs on the drawn circle; a freely turning gun keeps straight moves", () => {
    const doc = tuftDoc();
    doc.add(new CircleEntity({ x: 200, y: 150 }, 50, "C"));
    const op = tuftOp({ type: "tuft-line", entityIds: ["C"] });
    const g = generateTuftGCode([op], doc);
    expect(lintClean(g)).toEqual([]);
    // Mirrored about the 400mm frame's centre, the circle stays at X200.
    let x = 0;
    let y = 0;
    let arcs = 0;
    for (const l of lines(g)) {
      const w = (c: string): number | undefined => {
        const m = l.match(new RegExp(`${c}(-?[0-9.]+)`));
        return m ? Number(m[1]) : undefined;
      };
      if (/^G[23] /.test(l)) {
        arcs++;
        const cx = x + (w("I") ?? 0);
        const cy = y + (w("J") ?? 0);
        expect(Math.hypot(cx - 200, cy - 150)).toBeLessThan(0.15);
        expect(Math.hypot(x - cx, y - cy)).toBeCloseTo(50, 0);
      }
      if (/^G[0-3] /.test(l)) {
        x = w("X") ?? x;
        y = w("Y") ?? y;
      }
    }
    expect(arcs).toBeGreaterThanOrEqual(8);
    const free: Partial<TuftMachine> = { turn: "free", aMin: 0, aMax: 180, liftAngle: 30 };
    const gFree = generateTuftGCode([op], doc, { machine: free });
    expect(gFree).not.toMatch(/^G[23] /m);
    expect(lintClean(gFree, free)).toEqual([]);
  });

  it("the needle is out before every yarn change: a turn in place never reaches across one", () => {
    const { doc, ops } = busyDoc();
    const body = lines(generateTuftGCode(ops, doc));
    for (const [i, l] of body.entries()) {
      if (!l.startsWith("M0")) continue;
      const before = body.slice(0, i).filter((b) => /^G[0-3] /.test(b));
      expect(before[before.length - 1]).toMatch(/^G0 (X\S+ Y\S+ ; yarn change position|Z15)$/);
    }
  });

  it("keeps the rules with and without turning in place, on every gun", () => {
    const variants: Partial<TuftMachine>[] = [
      { pivotInCloth: false },
      { pivotInCloth: false, turn: "free", aMin: -10, aMax: 190, liftAngle: 15 },
      { pivotInCloth: true, turn: "free", aMin: -10, aMax: 190, liftAngle: 15 },
      { stops: [0, 90, 180] },
      { yUpOnly: false, stops: [0, 45, 90, 135, 180, 225, 270, 315] },
    ];
    for (const m of variants) {
      for (const angle of [0, 90]) {
        const { doc, ops } = busyDoc();
        const tilted = ops.map((o) => (o.type === "tuft-fill" ? { ...o, tuftFillAngle: angle } : o));
        expect(lintClean(generateTuftGCode(tilted, doc, { machine: m }), m), JSON.stringify({ m, angle })).toEqual(
          [],
        );
      }
    }
  });
});

/**
 * What an adversarial review of the change above found, each held by a test
 * that failed before its fix. The first is the one that mattered: an arc
 * between two inner points of a fit kept the fit's centre, so it ended off its
 * circle — GRBL's error 33, a job stopped with the needle in — on ellipses and
 * lettering, never on the circles the first tests used.
 */
describe("arcs the controller will draw, and a pre-flight that reads them", () => {
  const head = "G21\nG90\nG0 Z15\nG0 X10 Y10 A90\nG1 Z-2 F500\n";
  const codes = (g: string, m: Partial<TuftMachine> = {}) => lintClean(g, m).map((f) => f.code);

  /** Every G2/G3 in a program, with its start, read by a parser of its own. */
  function arcs(g: string): { line: string; r0: number; r1: number }[] {
    const out: { line: string; r0: number; r1: number }[] = [];
    let x = 0;
    let y = 0;
    for (const l of lines(g)) {
      if (!/^G[0-3] /.test(l)) continue;
      const w = (c: string): number | undefined => {
        const m = l.match(new RegExp(`${c}(-?[0-9.]+)`));
        return m ? Number(m[1]) : undefined;
      };
      const nx = w("X") ?? x;
      const ny = w("Y") ?? y;
      if (/^G[23] /.test(l)) {
        const cx = x + (w("I") ?? 0);
        const cy = y + (w("J") ?? 0);
        out.push({ line: l, r0: Math.hypot(x - cx, y - cy), r1: Math.hypot(nx - cx, ny - cy) });
      }
      x = nx;
      y = ny;
    }
    return out;
  }

  it("every posted arc ends on its own circle, on ellipses as well as circles", () => {
    const machines: Partial<TuftMachine>[] = [
      {},
      { pivotInCloth: false },
      { stops: [0, 90, 180] },
      { yUpOnly: false, stops: [0, 45, 90, 135, 180, 225, 270, 315] },
    ];
    let posted = 0;
    for (const m of machines)
      for (const [rx, ry, deg] of [
        [40, 25, 0],
        [80, 50, 0],
        [40, 15, 30],
        [100, 40, 0],
        [30, 90, 30],
        [60, 20, 75],
      ]) {
        const doc = tuftDoc();
        doc.add(new EllipseEntity({ x: 200, y: 150 }, rx, ry, (deg * Math.PI) / 180, "E"));
        for (const type of ["tuft-line", "tuft-fill"] as const) {
          const g = generateTuftGCode([tuftOp({ type, entityIds: ["E"] })], doc, { machine: m });
          const what = JSON.stringify({ m, rx, ry, deg, type });
          expect(lintClean(g, m), what).toEqual([]);
          for (const a of arcs(g)) {
            posted++;
            expect(Math.abs(a.r1 - a.r0), `${what} ${a.line}`).toBeLessThanOrEqual(0.005);
          }
        }
      }
    // …and arcs were posted at all, or the check above proved nothing.
    expect(posted).toBeGreaterThan(100);
  });

  it("controls: an arc that ends off its circle, or outside G17 with I/J from its start", () => {
    // The shape the bug posted: an arc from one point round a centre that the
    // end misses by 0.1mm.
    expect(codes(`${head}G3 X0 Y20.1 I-10 J0 F1000\n`)).toContain("tuft-arc-unreadable");
    expect(codes(`${head}G3 X7.071 Y17.071 I-10 J0 F1000\n`)).not.toContain("tuft-arc-unreadable");
    expect(codes(`G18\n${head}G3 X7.071 Y17.071 I-10 J0 F1000\n`)).toContain("tuft-arc-unreadable");
    expect(codes(`G90.1\n${head}G3 X7.071 Y17.071 I-10 J0 F1000\n`)).toContain("tuft-arc-unreadable");
    expect(codes(`${head}G3 X7.071 Y17.071 F1000\n`)).toContain("tuft-arc-unreadable"); // no centre at all
  });

  it("controls: an arc written with R is walked like one written with I/J", () => {
    // A semicircle over the top at A0: it climbs and comes back down.
    const at0 = "G21\nG90\nG0 Z15\nG0 X100 Y100 A0\nG1 Z-2 F500\n";
    const ij = codes(`${at0}G2 X110 Y100 I5 J0 F1000\n`);
    expect(ij).toEqual(expect.arrayContaining(["tuft-y-down", "tuft-gun-misaligned"]));
    expect(codes(`${at0}G2 X110 Y100 R5 F1000\n`)).toEqual(ij);
    // A radius too small to reach both ends is a line the controller refuses.
    expect(codes(`${at0}G2 X110 Y100 R4 F1000\n`)).toContain("tuft-arc-unreadable");
  });

  it("controls: a whole circle with an A word on it is a stitch, not a turn in place", () => {
    const f = codes(`G21\nG90\nG0 Z15\nG0 X100 Y100 A90\nG1 Z-2 F500\nG2 X100 Y100 I5 A45 F1000\n`);
    expect(f).toEqual(expect.arrayContaining(["tuft-y-down", "tuft-turn-in-cloth"]));
  });

  it("controls: a huge arc is a finding, not a hang or a crash", () => {
    const t0 = performance.now();
    expect(() => lintClean(`${head}G3 X10 Y10 I100000 J0 F1000\n`)).not.toThrow();
    expect(performance.now() - t0).toBeLessThan(2000);
  });

  it("controls: a stitch in tiny moves is judged as the line they add up to", () => {
    // 10mm straight across with the gun facing up, in 250 moves of 0.04mm —
    // each too short to say which way it goes on its own.
    const steps = Array.from({ length: 250 }, (_, k) => `G1 X${(10 + 0.04 * (k + 1)).toFixed(3)} Y10 F1000`);
    expect(codes(`${head}${steps.join("\n")}\n`)).toContain("tuft-gun-misaligned");
    // …and 2mm down in steps under the program's own rounding.
    const down = Array.from({ length: 5000 }, (_, k) => `G1 X10 Y${(10 - 0.0004 * (k + 1)).toFixed(4)} F1000`);
    expect(codes(`${head}${down.join("\n")}\n`)).toContain("tuft-y-down");
  });

  it("controls: a stitch off the frame is seen even before the program names a position", () => {
    expect(codes("G21\nG1 Z-2 F500\nG1 X500 Y500 F1000\n")).toContain("tuft-outside-frame");
    expect(codes("G21\nG1 Z-2 F500\nG0 X100 Y100 A90\n")).toContain("tuft-rapid-in-cloth");
  });

  it("re-asserts the XY plane after a custom start block, so a G18 there can't reinterpret the arcs", () => {
    const doc = tuftDoc();
    doc.add(new CircleEntity({ x: 200, y: 150 }, 30, "C"));
    const g = generateTuftGCode([tuftOp({ type: "tuft-line", entityIds: ["C"] })], doc, { customStart: "G18" });
    const body = lines(g);
    expect(body.indexOf("G17 ; XY plane, for the arcs")).toBeGreaterThan(body.indexOf("G18"));
    expect(arcs(g).length).toBeGreaterThan(0);
    expect(lintClean(g)).toEqual([]);
  });

  it("never posts a turn in place that doesn't turn, nor one the long way round", () => {
    const variants: Partial<TuftMachine>[] = [
      {},
      { turn: "free", aMin: -180, aMax: 180, liftAngle: 30, yUpOnly: false },
      { turn: "free", aMin: 0, aMax: 360, liftAngle: 30, yUpOnly: false },
    ];
    for (const m of variants) {
      const { doc, ops } = busyDoc();
      doc.add(new RectEntity({ x: 100, y: 100 }, { x: 250, y: 180 }, "R2"));
      // A filled circle: its links between rows can hold the row's own angle.
      doc.add(new CircleEntity({ x: 320, y: 230 }, 50, "C3"));
      const extra = [
        tuftOp({ id: "r2", type: "tuft-line", entityIds: ["R2"] }),
        tuftOp({ id: "c3", type: "tuft-fill", entityIds: ["C3"] }),
      ];
      const g = generateTuftGCode([...ops, ...extra], doc, { machine: m });
      expect(lintClean(g, m), JSON.stringify(m)).toEqual([]);
      let a: number | null = null;
      for (const l of lines(g)) {
        const w = l.match(/\bA(-?[0-9.]+)/);
        if (!w || !/^G[0-3] /.test(l)) continue;
        const next = Number(w[1]);
        if (l.endsWith("; turn in place")) {
          expect(a, l).not.toBeNull();
          const turn = Math.abs(next - (a as number));
          expect(turn, `${JSON.stringify(m)} ${l}`).toBeGreaterThan(1e-6);
          expect(turn, `${JSON.stringify(m)} ${l}`).toBeLessThanOrEqual(180 + 1e-6);
        }
        a = next;
      }
    }
  });

  it("turns the short way round where a full-turn gun can face one way at two angles", () => {
    // Drawn left then up, and stitched from its far end — nearer where the
    // program starts — so it runs down, then right: A270, then A0, which on a
    // 0..360 gun is also A360, a quarter turn away instead of three quarters.
    // Reversed runs are faced afresh, without knowing what came before; the
    // turn in place is where the nearer angle is chosen.
    const doc = tuftDoc();
    doc.add(
      new PolylineEntity(
        [
          { x: 300, y: 100 },
          { x: 100, y: 100 },
          { x: 100, y: 200 },
        ],
        false,
        "L",
      ),
    );
    const m: Partial<TuftMachine> = { turn: "free", aMin: 0, aMax: 360, liftAngle: 30, yUpOnly: false, mirror: false };
    const g = generateTuftGCode([tuftOp({ type: "tuft-line", entityIds: ["L"] })], doc, { machine: m });
    expect(lintClean(g, m)).toEqual([]);
    expect(lines(g).filter((l) => l.startsWith("G1 Z-2"))).toHaveLength(1);
    expect(g).toContain("G0 X100 Y200 A270");
    expect(g).toContain("G0 A360 ; turn in place");
  });

  it("keeps the rules on the default machine with rows up the frame too", () => {
    // busyDoc's first fill took the default direction, which is now across;
    // pin the other one so the default machine still meets an upright fill.
    const { doc, ops } = busyDoc();
    const up = ops.map((o) => (o.type === "tuft-fill" ? { ...o, tuftFillAngle: 90 } : o));
    expect(lintClean(generateTuftGCode(up, doc))).toEqual([]);
  });
});

/**
 * The second review: the program and its pre-flight disagreed by a rounding.
 * The planner keeps a stitch inside the gun's reach on unrounded points; the
 * program is written to 0.001mm, and a stitch planned right at the edge read
 * back a hair past it — the pre-flight reporting its own rounding as an error
 * on a program the machine would run. And fill rows were linked through turns
 * the gun then refused to make in place.
 */
describe("a program passes its own pre-flight, at the edge of everything", () => {
  const big = (): CADDocument => {
    const doc = new CADDocument({ width: 1000, height: 1000 });
    doc.machineKind = "tufting";
    doc.origin = { x: "left", y: "front", z: "top" };
    return doc;
  };
  const clean = (doc: CADDocument, g: string, m: Partial<TuftMachine>) =>
    lintTuftProgram(g, {
      bounds: { xMin: 0, xMax: stockFootprint(doc).width, yMin: 0, yMax: stockFootprint(doc).height },
      machine: sanitizeTuftMachine(m),
    });

  it("the reviewers' cases: stitches and arcs planned right at the edge of a stop's reach", () => {
    const cases: [string, () => CADDocument, (d: CADDocument) => void, Partial<TuftMachine>][] = [
      ["r150 circle, three stops", big, (d) => d.add(new CircleEntity({ x: 500, y: 500 }, 150, "S")), { stops: [0, 90, 180] }],
      ["r225 circle, three stops", big, (d) => d.add(new CircleEntity({ x: 500, y: 500 }, 225, "S")), { stops: [0, 90, 180] }],
      ["r5 circle, stops 30° apart", tuftDoc, (d) => d.add(new CircleEntity({ x: 200, y: 140 }, 5, "S")), { stops: [0, 30, 60, 90, 120, 150, 180] }],
      ["tilted ellipse, three stops", tuftDoc, (d) => d.add(new EllipseEntity({ x: 200, y: 150 }, 100, 90, 0.5, "S")), { stops: [0, 90, 180] }],
      ["ellipse, default gun", tuftDoc, (d) => d.add(new EllipseEntity({ x: 200, y: 150 }, 80, 60, 0, "S")), {}],
      ["narrow tilted ellipse, default gun", tuftDoc, (d) => d.add(new EllipseEntity({ x: 200, y: 150 }, 10, 25, 0.26, "S")), {}],
    ];
    for (const [name, mk, draw, m] of cases) {
      const doc = mk();
      draw(doc);
      for (const type of ["tuft-line", "tuft-fill"] as const) {
        const g = generateTuftGCode([tuftOp({ type, entityIds: ["S"] })], doc, { machine: m });
        expect(clean(doc, g, m), `${name}, ${type}`).toEqual([]);
      }
    }
  });

  it("links fill rows only where the gun can make both turns in place", () => {
    const eight: Partial<TuftMachine> = { stops: [-135, -90, -45, 0, 45, 90, 135, 180], yUpOnly: false };
    const free: Partial<TuftMachine> = { turn: "free", aMin: -180, aMax: 180, yUpOnly: false };
    // The free gun's outline takes one lift of its own: going round a
    // rectangle turns the gun a whole turn, and a -180..180 range can't.
    for (const [m, angle, most] of [
      [eight, 90, 2],
      [free, 90, 3],
    ] as const) {
      const doc = big();
      doc.add(new RectEntity({ x: 450, y: 450 }, { x: 550, y: 550 }, "S"));
      const g = generateTuftGCode([tuftOp({ entityIds: ["S"], tuftFillAngle: angle })], doc, { machine: m });
      expect(clean(doc, g, m)).toEqual([]);
      const body = lines(g);
      // Outline and fill each one pass: the planner picked the way round the
      // serpentine whose turns fit, rather than link rows it then lifted from.
      // Before the fix: 26 plunges, a link stitched and lifted out of at every row.
      expect(body.filter((l) => l.startsWith("G1 Z-2")).length, JSON.stringify(m)).toBeLessThanOrEqual(most);
    }
  });

  it("controls: what the rounding allowance must not let through", () => {
    const head = "G21\nG90\nG0 Z15\nG0 X10 Y10 A90\nG1 Z-2 F1000\n";
    const codes = (g: string, m: Partial<TuftMachine> = {}) => lintClean(g, m).map((f) => f.code);
    // 1° past the 90° stop's reach (22.5 + 3 hysteresis) over 10mm: far more
    // than any rounding.
    const x = (10 - 10 * Math.tan((26.5 * Math.PI) / 180)).toFixed(3);
    expect(codes(`${head}G1 X${x} Y20 F1000\n`)).toEqual(["tuft-gun-misaligned"]);
    // A free gun wobbling its A on every 0.04mm step still has its direction
    // judged: 8mm straight up with the gun facing +X.
    const free: Partial<TuftMachine> = { turn: "free", aMin: -10, aMax: 190, liftAngle: 30, yUpOnly: false };
    const wobble = Array.from(
      { length: 200 },
      (_, k) => `G1 X100 Y${(100 + 0.04 * (k + 1)).toFixed(3)} A${k % 2} F1000`,
    );
    expect(
      codes(`G21\nG90\nG0 Z15\nG0 X100 Y100 A0\nG1 Z-2 F500\n${wobble.join("\n")}\n`, free),
    ).toContain("tuft-gun-misaligned");
    // X past the frame is outside whatever Y is, known or not.
    expect(codes("G21\nG1 Z-2 F500\nG1 X500 A0 F1200\n")).toContain("tuft-outside-frame");
    // An arc with no X or Y is no arc to GRBL (error 26), not a whole circle.
    expect(codes(`${head.replace("G1 Z-2", "G1 Z15")}G2 I20 A90\n`)).toContain("tuft-arc-unreadable");
  });
});

/**
 * A user asked whether circles are now actually circular. With each run fitted
 * on its own, every change of gun angle left a straight chord at both ends of
 * the runs either side — 8 to 14 straight moves per circle. The turns now sit
 * on the curve, where its own direction is halfway between the two angles.
 */
describe("a circle's outline is arcs, turning where the curve says", () => {
  /** Stitched length posted as arcs and as straight moves, and each turn in place with where it happened. */
  function read(g: string) {
    let x = 0;
    let y = 0;
    let z = 15;
    let a = 0;
    let arcLen = 0;
    let lineLen = 0;
    const turns: { x: number; y: number; from: number; to: number }[] = [];
    for (const l of lines(g)) {
      if (!/^G[0-3] /.test(l)) continue;
      const w = (c: string): number | undefined => {
        const m = l.match(new RegExp(`${c}(-?[0-9.]+)`));
        return m ? Number(m[1]) : undefined;
      };
      const nx = w("X") ?? x;
      const ny = w("Y") ?? y;
      const nz = w("Z") ?? z;
      const na = w("A") ?? a;
      if (l.endsWith("; turn in place")) turns.push({ x, y, from: a, to: na });
      const stitching = z < 0 && nz < 0;
      if (stitching && /^G[23] /.test(l)) {
        const cx = x + (w("I") ?? 0);
        const cy = y + (w("J") ?? 0);
        let sw = Math.atan2(ny - cy, nx - cx) - Math.atan2(y - cy, x - cx);
        if (l.startsWith("G2")) while (sw > 0) sw -= 2 * Math.PI;
        else while (sw < 0) sw += 2 * Math.PI;
        arcLen += Math.abs(sw) * Math.hypot(x - cx, y - cy);
      } else if (stitching && /^G1 /.test(l)) {
        lineLen += Math.hypot(nx - x, ny - y);
      }
      x = nx;
      y = ny;
      z = nz;
      a = na;
    }
    return { share: arcLen / (arcLen + lineLen), turns };
  }

  const circleLine = (r: number, m: Partial<TuftMachine> = {}): string => {
    const doc = tuftDoc();
    doc.add(new CircleEntity({ x: 200, y: 150 }, r, "C"));
    return generateTuftGCode([tuftOp({ type: "tuft-line", entityIds: ["C"] })], doc, { machine: m });
  };

  it("posts nearly all of a circle as arcs, on every common gun", () => {
    for (const m of [{}, { stops: [0, 90, 180] }, { stops: [0, 30, 60, 90, 120, 150, 180] }, { pivotInCloth: false }]) {
      for (const [r, least] of [
        [100, 0.99],
        [50, 0.95],
        [25, 0.95],
      ] as const) {
        const g = circleLine(r, m);
        expect(lintClean(g, m), JSON.stringify({ m, r })).toEqual([]);
        // Was 0.72–0.89 when each run was fitted on its own.
        expect(read(g).share, JSON.stringify({ m, r })).toBeGreaterThanOrEqual(least);
      }
    }
  });

  it("never posts an arc back to its own start where a curve begins at the halfway direction", () => {
    // An arc that starts with its direction at 22.5° — exactly halfway between
    // the 0° and 45° stops — after a line the gun stitched at 0°. The turn
    // falls on the arc's very first point; split there, it was a G3 from that
    // point back to itself, which the controller stitches as a whole circle
    // with the needle in. (A rounded rectangle turned 22.5° has this joint.)
    const d = (deg: number): number => (deg * Math.PI) / 180;
    let arcs = 0;
    for (const sweepDeg of [40, 60, 90])
      for (const lineDeg of [19, 20, 21, 22])
        for (const len of [20, 30]) {
          const doc = tuftDoc();
          const c = { x: 200, y: 150 };
          const start = { x: c.x + 20 * Math.cos(d(-67.5)), y: c.y + 20 * Math.sin(d(-67.5)) };
          const from = { x: start.x - len * Math.cos(d(lineDeg)), y: start.y - len * Math.sin(d(lineDeg)) };
          doc.add(new LineEntity(from, start, "L"));
          doc.add(new ArcEntity(c, 20, d(-67.5), d(-67.5 + sweepDeg), "A"));
          const g = generateTuftGCode([tuftOp({ type: "tuft-line", entityIds: ["L", "A"] })], doc, {
            machine: { mirror: false },
          });
          const what = JSON.stringify({ sweepDeg, lineDeg, len });
          expect(lintClean(g, { mirror: false }), what).toEqual([]);
          let x = 0;
          let y = 0;
          for (const l of lines(g)) {
            if (!/^G[0-3] /.test(l)) continue;
            const nx = Number(l.match(/X(-?[0-9.]+)/)?.[1] ?? x);
            const ny = Number(l.match(/Y(-?[0-9.]+)/)?.[1] ?? y);
            if (/^G[23] /.test(l)) {
              arcs++;
              expect(Math.hypot(nx - x, ny - y), `${what} ${l}`).toBeGreaterThan(0.005);
            }
            x = nx;
            y = ny;
          }
        }
    // The curve is still posted as arcs, or the check above proved nothing.
    expect(arcs).toBeGreaterThan(20);
  });

  it("turns where the circle's own direction is halfway between the two angles", () => {
    const { turns } = read(circleLine(100));
    expect(turns.length).toBeGreaterThanOrEqual(6);
    for (const t of turns) {
      // On the circle (mirrored about the frame's centre, it stays at X200)…
      expect(Math.hypot(t.x - 200, t.y - 150), JSON.stringify(t)).toBeCloseTo(100, 2);
      // …at the point whose tangent — the one the gun was travelling along —
      // bisects the angle it turned from and the one it turned to.
      const radial = Math.atan2(t.y - 150, t.x - 200) * (180 / Math.PI);
      const tangent = [radial + 90, radial - 90].reduce((best, d) =>
        Math.abs(turnBetween(t.from, d)) < Math.abs(turnBetween(t.from, best)) ? d : best,
      );
      const mid = t.from + turnBetween(t.from, t.to) / 2;
      expect(Math.abs(turnBetween(mid, tangent)), JSON.stringify(t)).toBeLessThan(0.1);
    }
  });
});

/**
 * A tufting user's gun has a needle and a scissor working in turn; stopped at
 * the wrong moment, one of them is still through the cloth, and the very next
 * line lifted Z — dragging the cloth with it. A wait after the gun stops lets
 * it come to rest out of the cloth first.
 */
describe("waiting after the gun stops, before the needle lifts", () => {
  it("waits between every gun off and the lift that follows it, on every gun", () => {
    const guns: Partial<TuftMachine>[] = [
      {},
      { pivotInCloth: false },
      { turn: "free", aMin: -10, aMax: 190, liftAngle: 15 },
      { turn: "free", aMin: -10, aMax: 190, liftAngle: 15, pivotInCloth: false },
      // A gun-off of more than one line: the wait comes after all of it.
      { gunOff: "M5\nM9" },
    ];
    for (const gun of guns) {
      const { doc, ops } = busyDoc();
      // Stopping for a turn in place waits too: see tuftTurnAndCurves.test.ts.
      const m: Partial<TuftMachine> = { ...gun, gunOffDelay: 0.8, stopGunToTurn: false };
      const g = generateTuftGCode(ops, doc, { machine: m });
      const what = JSON.stringify(gun);
      expect(lintClean(g, m), what).toEqual([]);
      expect(g, what).toContain("; Gun off, then wait 0.8s before the needle lifts");
      const off = (gun.gunOff ?? "M5").split("\n");
      const body = lines(g);
      let lifts = 0;
      for (const [i, l] of body.entries()) {
        // Every lift out of the cloth — not the first "needle out" of the program.
        if (l !== "G0 Z15") continue;
        lifts++;
        expect(body.slice(i - off.length - 1, i), `${what} before line ${i + 1}`).toEqual([...off, "G4 P0.8"]);
      }
      expect(lifts, what).toBeGreaterThan(5);
      // Each wait is before a lift; none is anywhere else.
      expect(body.filter((l) => l === "G4 P0.8").length, what).toBe(lifts);
    }
  });

  it("posts no wait at all for a delay too short to write", () => {
    const { doc, ops } = busyDoc();
    const g = generateTuftGCode(ops, doc, { machine: { gunOffDelay: 0.0004, gunDelay: 0.0004 } });
    expect(g).not.toMatch(/^G4/m);
    expect(g).not.toContain("then wait");
  });

  it("is off to start with, so a program posts as it did before the setting existed", () => {
    const { doc, ops } = busyDoc();
    const body = lines(generateTuftGCode(ops, doc));
    for (const [i, l] of body.entries()) if (l === "M5") expect(body[i + 1]).not.toMatch(/^G4/);
    expect(sanitizeTuftMachine({}).gunOffDelay).toBe(0);
  });

  it("has nothing to wait for when the gun is switched by hand", () => {
    const { doc, ops } = busyDoc();
    const g = generateTuftGCode(ops, doc, { machine: { gunOn: "", gunOff: "", gunOffDelay: 2 } });
    expect(g).not.toMatch(/^G4/m);
  });

  it("counts the wait in the run time, once per lift", () => {
    const { doc, ops } = busyDoc();
    const secs = (d: number): number =>
      estimateGCodeTime(generateTuftGCode(ops, doc, { machine: { gunOffDelay: d, stopGunToTurn: false } })).seconds;
    const lifts = lines(generateTuftGCode(ops, doc)).filter((l) => l === "G0 Z15").length;
    expect(secs(1) - secs(0)).toBeCloseTo(lifts, 1);
  });

  it("keeps a stored value within reason", () => {
    expect(sanitizeTuftMachine({ gunOffDelay: -3 }).gunOffDelay).toBe(0);
    expect(sanitizeTuftMachine({ gunOffDelay: 500 }).gunOffDelay).toBe(30);
    expect(sanitizeTuftMachine({ gunOffDelay: "1" }).gunOffDelay).toBe(0);
  });
});
