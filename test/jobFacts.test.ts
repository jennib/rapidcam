import { describe, expect, test } from "vitest";
import { generateGCode, type GCodeOptions } from "../src/cam/gcode";
import { type JobFacts, jobFacts } from "../src/cam/jobFacts";
import { buildLintContext } from "../src/cam/lint";
import { DEFAULTS } from "../src/cam/types";
import type { CAMOperation } from "../src/cam/types";
import { CADDocument } from "../src/model/document";
import { CircleEntity, PolylineEntity } from "../src/model/entities";

/**
 * What the person at the machine needs to know, read back from the finished
 * program: which bits, in what order, whether the program stops for each, how
 * deep it goes and how far past the board it reaches.
 *
 * Read from the PROGRAM on purpose. A summary made from the toolpath settings
 * would agree with the drawing even when the program does something else.
 */

function op(over: Partial<CAMOperation>): CAMOperation {
  return {
    ...DEFAULTS,
    id: "op1",
    name: "Cut",
    type: "profile",
    entityIds: [],
    side: "on",
    toolType: "end-mill",
    toolNumber: 1,
    diameter: 6,
    depth: -3,
    stepdown: 3,
    safeZ: 5,
    ...over,
  } as CAMOperation;
}

/** 100 x 80 x 12 board, zero at its front left corner, on top. */
function board(): CADDocument {
  const doc = new CADDocument({ width: 100, height: 80 });
  doc.stockThickness = 12;
  doc.origin = { x: "left", y: "front", z: "top" };
  return doc;
}

function rect(doc: CADDocument, x: number, y: number, w: number, h: number): string {
  const corners = [
    { x, y },
    { x: x + w, y },
    { x: x + w, y: y + h },
    { x, y: y + h },
  ];
  return doc.add(new PolylineEntity(corners, true)).id;
}

function facts(doc: CADDocument, ops: CAMOperation[], opts: GCodeOptions = {}): JobFacts {
  doc.operations = ops;
  return jobFacts(generateGCode(ops, doc, opts), buildLintContext(doc));
}

describe("the bits, in the order they go in", () => {
  test("one bit: loaded before the start, with every toolpath it cuts", () => {
    const doc = board();
    const id = rect(doc, 20, 20, 40, 30);
    const f = facts(doc, [
      op({ id: "a", name: "Groove", entityIds: [id] }),
      op({ id: "b", name: "Outline", entityIds: [id], side: "outside" }),
    ]);
    expect(f.bits).toHaveLength(1);
    expect(f.bits[0]).toMatchObject({ tool: 1, diameter: 6, change: "first", ops: ["Groove", "Outline"] });
  });

  test("a change by hand stops the program; with pausing off it does not", () => {
    const doc = board();
    const id = rect(doc, 20, 20, 40, 30);
    const ops = [
      op({ id: "a", name: "Groove", entityIds: [id] }),
      op({ id: "b", name: "Fine", entityIds: [id], toolNumber: 2, diameter: 3 }),
    ];
    expect(facts(doc, ops).bits.map((b) => [b.tool, b.diameter, b.change])).toEqual([
      [1, 6, "first"],
      [2, 3, "stops"],
    ]);
    expect(facts(doc, ops, { pauseAtManualToolChange: false }).bits[1].change).toBe("runs-on");
  });

  test("a pause of someone's own before the change is not this change's pause", () => {
    const doc = board();
    const id = rect(doc, 20, 20, 40, 30);
    const ops = [
      op({ id: "a", name: "Groove", entityIds: [id] }),
      op({ id: "b", name: "Fine", entityIds: [id], toolNumber: 2, diameter: 3 }),
    ];
    const f = facts(doc, ops, { pauseAtManualToolChange: false, customStart: "M0" });
    expect(f.bits[1].change).toBe("runs-on");
  });

  test("a tool changer loads every bit itself, the first one too", () => {
    const doc = board();
    const id = rect(doc, 20, 20, 40, 30);
    const f = facts(
      doc,
      [
        op({ id: "a", name: "Groove", entityIds: [id] }),
        op({ id: "b", name: "Fine", entityIds: [id], toolNumber: 2, diameter: 3 }),
      ],
      { hasToolChanger: true },
    );
    expect(f.bits.map((b) => b.change)).toEqual(["changer", "changer"]);
  });

  test("a bit that comes back is loaded twice, and is listed twice", () => {
    const doc = board();
    const id = rect(doc, 20, 20, 40, 30);
    const f = facts(doc, [
      op({ id: "a", name: "A", entityIds: [id] }),
      op({ id: "b", name: "B", entityIds: [id], toolNumber: 2, diameter: 3 }),
      op({ id: "c", name: "C", entityIds: [id] }),
    ]);
    expect(f.bits.map((b) => [b.tool, b.ops])).toEqual([
      [1, ["A"]],
      [2, ["B"]],
      [1, ["C"]],
    ]);
  });

  test("a drag knife under the same number is still another load", () => {
    const doc = board();
    const id = rect(doc, 20, 20, 40, 30);
    const f = facts(doc, [
      op({ id: "a", name: "Cut", entityIds: [id] }),
      op({ id: "b", name: "Score", type: "drag-knife", entityIds: [id], depth: -0.5 }),
    ]);
    expect(f.bits.map((b) => b.kind)).toEqual(["end-mill", "drag-knife"]);
    expect(f.bits[1].change).toBe("stops");
  });

  test("names the kind of bit and its angle", () => {
    const doc = board();
    const id = rect(doc, 20, 20, 40, 30);
    const hole = new CircleEntity({ x: 80, y: 60 }, 2.5);
    doc.add(hole);
    const f = facts(doc, [
      op({ id: "a", name: "V", type: "engrave", entityIds: [id], toolType: "v-bit", vAngle: 90, depth: -1 }),
      op({ id: "b", name: "D", type: "drill", entityIds: [hole.id], toolType: "drill", toolNumber: 2, diameter: 5 }),
      op({ id: "c", name: "B", type: "engrave", entityIds: [id], toolType: "ball-nose", toolNumber: 3, diameter: 3 }),
    ]);
    expect(f.bits.map((b) => [b.kind, b.angle])).toEqual([
      ["v-bit", 90],
      ["drill", 118],
      ["ball-nose", undefined],
    ]);
  });

  test("a name with quotes and a T-number in it changes nothing", () => {
    const doc = board();
    const id = rect(doc, 20, 20, 40, 30);
    const f = facts(doc, [op({ name: 'Slot "T9 ⌀50mm" wide', entityIds: [id] })]);
    expect(f.bits).toHaveLength(1);
    expect(f.bits[0]).toMatchObject({ tool: 1, diameter: 6, ops: ['Slot "T9 dia 50mm" wide'] });
  });

  test("says how deep each bit goes, which is how far it has to stick out", () => {
    const doc = board();
    const id = rect(doc, 20, 20, 40, 30);
    const f = facts(doc, [
      op({ id: "a", name: "A", entityIds: [id], depth: -12.4 }),
      op({ id: "b", name: "B", entityIds: [id], toolNumber: 2, diameter: 3, depth: -2 }),
    ]);
    expect(f.bits.map((b) => b.depth)).toEqual([12.4, 2]);
  });
});

describe("how deep, and how far past the board", () => {
  test("a cut that stays inside: nothing past any edge, wood left below", () => {
    const doc = board();
    const f = facts(doc, [op({ entityIds: [rect(doc, 20, 20, 40, 30)] })]);
    expect(f.depth).toBe(3);
    expect(f.below).toBe(-9);
    expect(f.past).toEqual({ left: 0, right: 0, front: 0, back: 0 });
  });

  test("a cut right through reaches into the board underneath", () => {
    const doc = board();
    const f = facts(doc, [op({ entityIds: [rect(doc, 20, 20, 40, 30)], depth: -12.3 })]);
    expect(f.below).toBeCloseTo(0.3, 6);
  });

  test("the reach is the edge of the bit, not its centre", () => {
    const doc = board();
    // 2 mm in from the left edge, cut on the line with a 6 mm bit: 1 mm past it.
    const f = facts(doc, [op({ entityIds: [rect(doc, 2, 20, 40, 30)] })]);
    expect(f.past).toEqual({ left: 1, right: 0, front: 0, back: 0 });
  });

  test("follows an arc out, not only its end points", () => {
    const doc = board();
    // Touches all of front and back: r 40 in an 80 mm board, bit 3 past each.
    const c = new CircleEntity({ x: 50, y: 40 }, 40);
    doc.add(c);
    const f = facts(doc, [op({ entityIds: [c.id] })]);
    expect(f.past!.front).toBeCloseTo(3, 2);
    expect(f.past!.back).toBeCloseTo(3, 2);
    expect(f.past!.left).toBe(0);
    expect(f.past!.right).toBe(0);
  });

  test("moving over the edge in the air is not a cut", () => {
    const doc = board();
    doc.toolChangePosition = { x: -50, y: -50 };
    const id = rect(doc, 20, 20, 40, 30);
    const f = facts(doc, [
      op({ id: "a", name: "A", entityIds: [id] }),
      op({ id: "b", name: "B", entityIds: [id], toolNumber: 2, diameter: 3 }),
    ]);
    expect(f.past).toEqual({ left: 0, right: 0, front: 0, back: 0 });
  });

  test.each([
    ["left", "front", "top"],
    ["center", "center", "top"],
    ["right", "back", "bed"],
  ] as const)("does not depend on where zero is: %s %s %s", (x, y, z) => {
    const doc = board();
    doc.origin = { x, y, z };
    const f = facts(doc, [op({ entityIds: [rect(doc, 2, 20, 40, 30)], depth: -12.3 })]);
    expect(f.depth).toBeCloseTo(12.3, 6);
    expect(f.below).toBeCloseTo(0.3, 6);
    expect(f.past!.left).toBeCloseTo(1, 6);
    expect(f.past!.right).toBe(0);
  });

  test("a board that sits somewhere on a bigger sheet is measured from itself", () => {
    const doc = board();
    doc.canvas = { width: 300, height: 300 };
    doc.stockRect = { x: 100, y: 100, width: 100, height: 80 };
    const f = facts(doc, [op({ entityIds: [rect(doc, 102, 120, 40, 30)] })]);
    expect(f.past).toEqual({ left: 1, right: 0, front: 0, back: 0 });
  });

  test("a program that cuts nothing has no depth and no reach", () => {
    const doc = board();
    const f = facts(doc, [op({ entityIds: [] })]);
    expect(f.depth).toBe(0);
    expect(f.past).toEqual({ left: 0, right: 0, front: 0, back: 0 });
  });
});
