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
import { lintTuftProgram } from "../src/cam/tufting/tuftLint";
import { sanitizeTuftMachine, type TuftMachine } from "../src/cam/tufting/tuftMachine";
import type { CAMOperation } from "../src/cam/types";
import { applyFile, serializeDoc } from "../src/io/fileio";
import { CADDocument } from "../src/model/document";
import { CircleEntity, LineEntity, PolylineEntity, RectEntity } from "../src/model/entities";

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
    const op = tuftOp({ entityIds: ["R"], tuftRowSpacing: 5 });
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
    const g2 = generateTuftGCode([tuftOp({ entityIds: ["R"], tuftOutline: false })], doc, { machine: m });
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
      tuftFillAngle: 0,
      tuftOutline: false,
      tuftPause: false,
    };
    const back = new CADDocument({ width: 1, height: 1 });
    applyFile(back, JSON.parse(JSON.stringify(serializeDoc(doc, "Rug"))));
    expect(back.machineKind).toBe("tufting");
    expect(back.operations[0]).toMatchObject({
      type: "tuft-fill",
      tuftRowSpacing: 3.5,
      tuftFillAngle: 0,
      tuftOutline: false,
      tuftPause: false,
    });
  });
});
