import { expect, test } from "vitest";
import { generateGCode } from "../src/cam/gcode";
import { parseProgram } from "../src/cam/gcodeMotion";
import { type CAMOperation, DEFAULTS } from "../src/cam/types";
import { CADDocument } from "../src/model/document";
import { PolylineEntity } from "../src/model/entities";

/**
 * Drawing a pocket somewhere else on the sheet must move the cut and change nothing else.
 *
 * The step from one ring of an offset pocket to the outermost one ends on the line that
 * bounds the cutter, and whether it "crossed" that line came down to rounding. In one place
 * the cutter stepped across; in another it lifted, ramped in again and went round once more.
 */
const L = [
  [0, 0],
  [30, 0],
  [30, 20],
  [15, 20],
  [15, 36],
  [0, 36],
];

function program(dx: number, dy: number, turn: number) {
  const doc = new CADDocument({ width: 300, height: 300 }, "mm");
  doc.stockThickness = 12;
  const pts = L.map(([x, y]) => ({
    x: 100 + dx + x * Math.cos(turn) - y * Math.sin(turn),
    y: 100 + dy + x * Math.sin(turn) + y * Math.cos(turn),
  }));
  const id = doc.add(new PolylineEntity(pts, true)).id;
  doc.operations.push({
    ...DEFAULTS,
    ...{ id: "o", name: "Pocket", type: "pocket", side: "inside", entityIds: [id] },
    ...{ diameter: 6, depth: -3, stepdown: 3, pocketStrategy: "offset" },
  } as CAMOperation);
  const moves = parseProgram(generateGCode(doc.operations, doc)).events.filter(
    (e) => e.kind === "move",
  );
  return { moves: moves.length, lifts: moves.filter((e) => e.z === DEFAULTS.safeZ).length };
}

test("an offset pocket is cut the same way wherever it is drawn", () => {
  for (const turn of [0.4, 1.1, 2, 2.9]) {
    const here = program(0, 0, turn);
    expect(here.moves).toBeGreaterThan(20);
    for (let k = 1; k <= 12; k++)
      expect(program(k * 7.13, k * 3.77, turn), `turned ${turn}, move ${k}`).toEqual(here);
  }
});
