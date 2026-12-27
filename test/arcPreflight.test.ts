/**
 * The pre-flight checks follow an arc the way the tool does.
 *
 * They used to read a move's two ENDS. A full circle ends where it starts, so to
 * the clamp, stock and bed checks a circular outline was a tool standing still on
 * the circle's east side: a clamp on its west side was driven into with a clean
 * pre-flight. The programs below come from the real generator, and each hazard has
 * a control beside it, so a check that simply flagged every arc would fail too.
 */
import { describe, expect, test } from "vitest";
import { fixtureHits } from "../src/cam/fixtureLift";
import { generateGCode } from "../src/cam/gcode";
import { buildLintContext, lintGCode } from "../src/cam/lint";
import { arcPath, farPoints, parseMoves } from "../src/cam/moveStream";
import type { CAMOperation } from "../src/cam/types";
import { CADDocument } from "../src/model/document";
import { CircleEntity, RectEntity } from "../src/model/entities";

const CIRCLE = { x: 100, y: 100, r: 40 };
/** Outside the circle by the cutter's radius: where the tool's centre runs. */
const PATH_R = CIRCLE.r + 3;
const ROOMY = { x: 0, y: 0, width: 300, height: 300 };

function job(stock: { x: number; y: number; width: number; height: number }) {
  const doc = new CADDocument({ width: 300, height: 300 });
  doc.stockRect = stock;
  const c = doc.add(new CircleEntity({ x: CIRCLE.x, y: CIRCLE.y }, CIRCLE.r));
  const op = {
    id: "op",
    name: "disc",
    type: "profile",
    side: "outside",
    entityIds: [c.id],
    toolType: "end-mill",
    toolNumber: 1,
    diameter: 6,
    feedrate: 1000,
    plungeRate: 300,
    spindleSpeed: 18000,
    safeZ: 20, // over the clamps, so that only the cut can hit one
    depth: -3,
    stepdown: 3,
    stepover: 0.4,
  } as CAMOperation;
  doc.operations = [op];
  return { doc, op };
}

function clamp(doc: CADDocument, x0: number, y0: number, x1: number, y1: number): void {
  doc.layers.push({
    id: "clamps",
    name: "Clamps",
    color: "#e05a5a",
    visible: true,
    locked: false,
    fixture: true,
    fixtureHeight: 12,
  });
  doc.add(new RectEntity({ x: x0, y: y0 }, { x: x1, y: y1 })).layerId = "clamps";
}

function check(
  { doc, op }: ReturnType<typeof job>,
  bed: { width: number; height: number } | null = null,
) {
  const gcode = generateGCode([op], doc);
  // The premise: this really is posted as an arc, not as chords.
  expect(gcode).toMatch(/^G[23] /m);
  return lintGCode(gcode, buildLintContext(doc, { bed }));
}
const codes = (f: ReturnType<typeof check>) => f.map((x) => x.code);

describe("a clamp under a circular outline", () => {
  const { x, y } = CIRCLE;
  const R = PATH_R;
  const D = R * Math.SQRT1_2;
  test.each([
    ["west", x - R, y],
    ["north", x, y + R],
    ["south", x, y - R],
    ["north-west", x - D, y + D],
  ])("is reported on the %s side", (_side, cx, cy) => {
    const j = job(ROOMY);
    clamp(j.doc, cx - 5, cy - 5, cx + 5, cy + 5);
    const f = check(j).find((q) => q.code === "fixture-collision");
    expect(f?.severity).toBe("error");
    expect(f?.i18nKey).toBe("fixture-collision-cuts");
  });

  test("is not reported in the middle of the circle", () => {
    const j = job(ROOMY);
    clamp(j.doc, x - 15, y - 15, x + 15, y + 15);
    expect(codes(check(j))).not.toContain("fixture-collision");
  });

  test("is not reported in the corner of the circle's box, which the tool never enters", () => {
    const j = job(ROOMY);
    clamp(j.doc, x - R, y + R - 9, x - R + 9, y + R);
    expect(codes(check(j))).not.toContain("fixture-collision");
  });
});

describe("a circular outline past the stock's edge", () => {
  test("is reported, at the place it leaves", () => {
    // The west 20 mm of the circle hangs off the board; its start does not.
    const f = check(job({ x: 80, y: 0, width: 220, height: 300 })).find(
      (q) => q.code === "out-of-bounds",
    );
    expect(f?.severity).toBe("error");
    expect(Number(f?.params?.x)).toBeLessThan(Number(f?.params?.xMin));
  });

  test("is fine when the part is flush with the edge", () => {
    const flush = { x: CIRCLE.x - CIRCLE.r, y: CIRCLE.y - CIRCLE.r, width: 80, height: 80 };
    expect(codes(check(job(flush)))).not.toContain("out-of-bounds");
  });
});

describe("the travel a circular outline needs", () => {
  test("counts the whole circle", () => {
    // Zero is the stock's corner, so the path reaches Y143. Its ends are both at Y100.
    const code = "exceeds-machine-travel";
    expect(codes(check(job(ROOMY), { width: 300, height: 120 }))).toContain(code);
    expect(codes(check(job(ROOMY), { width: 300, height: 144 }))).not.toContain(code);
  });
});

describe("following an arc", () => {
  const box = (p: { x: number; y: number }[]) => [
    Math.min(...p.map((q) => q.x)),
    Math.max(...p.map((q) => q.x)),
    Math.min(...p.map((q) => q.y)),
    Math.max(...p.map((q) => q.y)),
  ];

  test.each([
    ["a full circle", "G2 X10 Y0 I-10 J0", [-10, 10, -10, 10]],
    ["a full circle given one end word", "G3 X10 I-10", [-10, 10, -10, 10]],
    ["a quarter, counter-clockwise", "G3 X0 Y10 I-10 J0", [0, 10, 0, 10]],
    ["the other three quarters", "G2 X0 Y10 I-10 J0", [-10, 10, -10, 10]],
    ["a half, clockwise", "G2 X-10 Y0 I-10 J0", [-10, 10, -10, 0]],
    ["a line", "G1 X0 Y10", [0, 10, 0, 10]],
  ])("%s", (_name, line, want) => {
    const m = parseMoves(`G0 X10 Y0\n${line}`, 0)[1];
    const start = { x: m.px, y: m.py };
    for (const got of [box([start, ...farPoints(m)]), box([start, ...arcPath(m)])]) {
      for (let i = 0; i < 4; i++) expect(Math.abs(got[i] - want[i])).toBeLessThan(0.01);
    }
  });

  test("it is the bow that hits a clamp, not the chord", () => {
    const moves = parseMoves("G0 X10 Y0 Z-1\nG3 X-10 Y0 I-10 J0 F500", 0).slice(1);
    const at = (x: number, y: number) => [
      {
        poly: [
          { x: x - 1, y: y - 1 },
          { x: x + 1, y: y - 1 },
          { x: x + 1, y: y + 1 },
          { x: x - 1, y: y + 1 },
        ],
        height: 5,
      },
    ];
    expect(fixtureHits(moves, at(0, 10), 0)).toHaveLength(1);
    expect(fixtureHits(moves, at(0, 0), 0)).toHaveLength(0);
  });
});
