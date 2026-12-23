/**
 * A solve changes what it was asked to change, and turns nothing on the way.
 *
 * The solver damped each variable by its own weight in the equations, so a
 * point's x and y were held differently, by how the sketch happened to lie to the
 * axes. Whatever the constraints left free went on turning it: a 50 mm line at
 * 29° dimensioned to 40 came out at 19°, to 5 it did not solve at all, and making
 * two 40 mm lines parallel left them 26 and 21 long.
 *
 * The property behind all of it: turn a sketch, solve, turn it back, and it is
 * the sketch solved as it was.
 */
import { describe, expect, it } from "vitest";
import type { Vec2 } from "../src/core/vec2";
import { type ConstraintType, makeConstraint } from "../src/model/constraints";
import { makeDimension } from "../src/model/dimensions";
import { CADDocument } from "../src/model/document";
import { LineEntity } from "../src/model/entities";
import { solve, solveConverged } from "../src/solver/solver";

const DEG = Math.PI / 180;
const polar = (p: Vec2, deg: number, L: number): Vec2 => ({
  x: p.x + L * Math.cos(deg * DEG),
  y: p.y + L * Math.sin(deg * DEG),
});
const direction = (l: LineEntity) => Math.atan2(l.b.y - l.a.y, l.b.x - l.a.x) / DEG;

function sketch(...lines: LineEntity[]): CADDocument {
  const doc = new CADDocument({ width: 400, height: 400 }, "mm");
  for (const l of lines) doc.add(l);
  return doc;
}
const lengthOf = (l: LineEntity, value: number) =>
  makeDimension("distance", {
    points: [
      { entityId: l.id, key: "a" },
      { entityId: l.id, key: "b" },
    ],
    value,
    offset: 0,
  });

describe("a length on a sloped line", () => {
  it.each([
    [29, 40],
    [29, 5],
    [29, 200],
    [3, 40],
    [87, 10],
    [126, 300],
    [-61, 45],
  ])("at %d°, 50 mm to %d: same direction, same middle", (deg, value) => {
    const l = new LineEntity({ x: 100, y: 100 }, polar({ x: 100, y: 100 }, deg, 50));
    const mid = { x: (l.a.x + l.b.x) / 2, y: (l.a.y + l.b.y) / 2 };
    const doc = sketch(l);
    doc.dimensions.push(lengthOf(l, value));
    expect(solveConverged(solve(doc))).toBe(true);
    expect(l.length).toBeCloseTo(value, 3);
    expect(direction(l)).toBeCloseTo(deg, 2);
    expect((l.a.x + l.b.x) / 2).toBeCloseTo(mid.x, 2);
    expect((l.a.y + l.b.y) / 2).toBeCloseTo(mid.y, 2);
  });
});

describe("two loose lines", () => {
  const pair = (type: ConstraintType, d1: number, L1: number, d2: number, L2: number) => {
    const p = new LineEntity({ x: 50, y: 50 }, polar({ x: 50, y: 50 }, d1, L1));
    const q = new LineEntity({ x: 150, y: 80 }, polar({ x: 150, y: 80 }, d2, L2));
    const doc = sketch(p, q);
    doc.addConstraint(makeConstraint(type, { entities: [p.id, q.id] }));
    solve(doc);
    return { p, q };
  };

  it("made parallel, each turns halfway and stays about as long", () => {
    const { p, q } = pair("parallel", 0, 40, 10, 40);
    expect(direction(p)).toBeCloseTo(5, 1);
    expect(direction(q)).toBeCloseTo(5, 1);
    for (const l of [p, q]) expect(Math.abs(l.length - 40)).toBeLessThan(0.5); // was 37.6 and 55.1
  });

  it("made equal, neither turns", () => {
    const { p, q } = pair("equal", 25, 40, 70, 60);
    expect(p.length).toBeCloseTo(50, 2);
    expect(q.length).toBeCloseTo(50, 2);
    expect(direction(p)).toBeCloseTo(25, 2);
    expect(direction(q)).toBeCloseTo(70, 2);
  });
});

it("a turned sketch solves to the turned answer", () => {
  // An L of three lines, joined, with one length and one right angle to settle.
  const corners = [
    { x: 0, y: 0 },
    { x: 60, y: 4 },
    { x: 55, y: 45 },
    { x: 10, y: 70 },
  ];
  const solved = (deg: number): Vec2[] => {
    const turn = (p: Vec2, by: number) => polar(polar({ x: 0, y: 0 }, by, p.x), by + 90, p.y);
    const pts = corners.map((p) => turn(p, deg));
    const lines = [0, 1, 2].map((i) => new LineEntity(pts[i], pts[i + 1]));
    const doc = sketch(...lines);
    for (const i of [0, 1])
      doc.addConstraint(
        makeConstraint("coincident", {
          points: [
            { entityId: lines[i].id, key: "b" },
            { entityId: lines[i + 1].id, key: "a" },
          ],
        }),
      );
    doc.addConstraint(makeConstraint("perpendicular", { entities: [lines[0].id, lines[1].id] }));
    doc.dimensions.push(lengthOf(lines[0], 80));
    expect(solveConverged(solve(doc))).toBe(true);
    return lines.flatMap((l) => [turn(l.a, -deg), turn(l.b, -deg)]);
  };
  const flat = solved(0);
  for (const deg of [17, 45, 118, 200]) {
    solved(deg).forEach((p, i) => {
      expect(p.x).toBeCloseTo(flat[i].x, 2);
      expect(p.y).toBeCloseTo(flat[i].y, 2);
    });
  }
});
