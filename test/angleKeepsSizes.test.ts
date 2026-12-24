// @vitest-environment happy-dom
/**
 * Changing an angle turns a shape; it does not stretch it.
 *
 * Each step of a solve is a straight line and a turn is not, so the solver paid
 * for a turn in size: a loose 50 mm line whose angle dimension went from 0 to 90
 * came out 107 mm long, and a 6 mm wide slot sent to 200 closed up altogether.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Vec2 } from "../src/core/vec2";
import { makeConstraint } from "../src/model/constraints";
import { type Dimension, makeDimension } from "../src/model/dimensions";
import { CADDocument } from "../src/model/document";
import { ArcEntity, CircleEntity, LineEntity, PolylineEntity } from "../src/model/entities";
import { makeVariable } from "../src/model/variables";
import { SolveCoordinator, type SolveSinks } from "../src/shell/solveCoordinator";
import { solve, solveConverged } from "../src/solver/solver";
import { turnFirst } from "../src/solver/turnFirst";
import { SlotTool } from "../src/tools/slotTool";
import type { ToolContext } from "../src/tools/tool";
import { PropertiesBar } from "../src/ui/propertiesBar";

// The real thing, counted.
vi.mock("../src/solver/turnFirst", async (original) => {
  const real = await original<typeof import("../src/solver/turnFirst")>();
  return { ...real, turnFirst: vi.fn(real.turnFirst) };
});

afterEach(() => {
  document.body.innerHTML = "";
});

const DEG = Math.PI / 180;
const at = (x: number, y: number): Vec2 => ({ x, y });
const polar = (p: Vec2, deg: number, L: number): Vec2 =>
  at(p.x + L * Math.cos(deg * DEG), p.y + L * Math.sin(deg * DEG));
const direction = (l: { a: Vec2; b: Vec2 }) => Math.atan2(l.b.y - l.a.y, l.b.x - l.a.x) / DEG;
const newDoc = () => new CADDocument({ width: 600, height: 600 }, "mm");
const line = (doc: CADDocument, a: Vec2, b: Vec2) => doc.add(new LineEntity(a, b)) as LineEntity;
const join = (doc: CADDocument, p: [string, string], q: [string, string]) =>
  doc.addConstraint(
    makeConstraint("coincident", { points: [p, q].map(([entityId, key]) => ({ entityId, key })) }),
  );
/** Lines through `pts`, each joined to the next; back to the first when `closed`. */
function chain(doc: CADDocument, pts: Vec2[], closed = false): LineEntity[] {
  const n = closed ? pts.length : pts.length - 1;
  const lines = Array.from({ length: n }, (_, i) => line(doc, pts[i], pts[(i + 1) % pts.length]));
  for (let i = 0; i < (closed ? n : n - 1); i++)
    join(doc, [lines[i].id, "b"], [lines[(i + 1) % n].id, "a"]);
  return lines;
}
const settles = (doc: CADDocument) => expect(solveConverged(solve(doc))).toBe(true);

/** An angle dimension at what it measures now, solved, as the Dimension tool leaves it. */
function angleX(doc: CADDocument, l: LineEntity): Dimension {
  const d = makeDimension("angle-x", { entities: [l.id], value: direction(l), offset: 10 });
  doc.dimensions.push(d);
  settles(doc);
  return d;
}
function angleBetween(doc: CADDocument, p: string, q: string, deg: number): Dimension {
  const d = makeDimension("angle", { entities: [p, q], value: deg * DEG, offset: 10 });
  doc.dimensions.push(d);
  settles(doc);
  return d;
}
function lengthOf(doc: CADDocument, l: LineEntity, value = l.length): Dimension {
  const points = ["a", "b"].map((key) => ({ entityId: l.id, key }));
  const d = makeDimension("distance", { points, value, offset: 5 });
  doc.dimensions.push(d);
  return d;
}
const expectAlong = (l: LineEntity, deg: number) =>
  expect(Math.cos((direction(l) - deg) * DEG)).toBeCloseTo(1, 8);
/** The angle between two directions, 0 to 180. */
const between = (p: number, q: number) => {
  const d = (((p - q) % 360) + 360) % 360;
  return d > 180 ? 360 - d : d;
};
/** The angle at the corner where `p` ends and `q` starts, 0 to 180. */
const corner = (p: LineEntity, q: LineEntity) => between(direction(p) + 180, direction(q));

function slot(): CADDocument {
  const doc = newDoc();
  const ctx = {
    doc,
    pushHistory() {},
    solve: () => solve(doc),
    requestRender() {},
    closeTypeToDraw() {},
  } as unknown as ToolContext;
  const tool = new SlotTool() as unknown as {
    createSlot(c1: Vec2, c2: Vec2, r: number, ctx: ToolContext): void;
  };
  tool.createSlot(at(250, 250), at(300, 250), 3, ctx);
  return doc;
}
const sides = (doc: CADDocument) =>
  doc.entities.filter((e): e is LineEntity => e instanceof LineEntity);
const caps = (doc: CADDocument) =>
  doc.entities.filter((e): e is ArcEntity => e instanceof ArcEntity);
function expectSlotAt(doc: CADDocument, deg: number): void {
  for (const s of sides(doc)) {
    expect(s.length).toBeCloseTo(50, 3);
    expectAlong(s, deg);
  }
  for (const c of caps(doc)) {
    expect(c.radius).toBeCloseTo(3, 3);
    const sweep = ((((c.endAngle - c.startAngle) / DEG) % 360) + 360) % 360;
    expect(sweep).toBeCloseTo(180, 2);
  }
}

const TURNS = [10, 30, 90, 179, 180, 200, 270, 350, 380];

describe("an Angle to X dimension", () => {
  it.each(TURNS)("0° to %d°: a loose line keeps its length and its start", (deg) => {
    const doc = newDoc();
    const l = line(doc, at(100, 100), at(150, 100));
    angleX(doc, l).value = deg;
    settles(doc);
    expect(l.length).toBeCloseTo(50, 3);
    expectAlong(l, deg);
    expect(l.a.x).toBeCloseTo(100, 3);
    expect(l.a.y).toBeCloseTo(100, 3);
  });

  it.each(TURNS)("0° to %d°: a slot keeps its length and width", (deg) => {
    const doc = slot();
    angleX(doc, sides(doc)[0]).value = deg;
    settles(doc);
    expectSlotAt(doc, deg);
  });

  it("turned again and again, nothing creeps", () => {
    const doc = slot();
    const d = angleX(doc, sides(doc)[0]);
    for (let deg = 25; deg < 1000; deg += 25) {
      d.value = deg;
      settles(doc);
    }
    expectSlotAt(doc, 975);
  });

  it("with the far end locked, the line turns about that end", () => {
    const doc = newDoc();
    const l = line(doc, at(100, 100), at(150, 100));
    const points = [{ entityId: l.id, key: "b" }];
    doc.addConstraint(makeConstraint("fixedPoint", { points, params: [150, 100] }));
    angleX(doc, l).value = 120;
    settles(doc);
    expect(l.length).toBeCloseTo(50, 3);
    expectAlong(l, 120);
    expect(l.b.x).toBeCloseTo(150, 3);
  });

  it.each([20, 90, 200])("to %d° in an open chain: what hangs off the end is carried", (deg) => {
    const doc = newDoc();
    const ls = chain(doc, [at(100, 100), at(150, 100), at(150, 130), at(190, 160)]);
    const hole = doc.add(new CircleEntity(at(190, 160), 4)) as CircleEntity;
    join(doc, [ls[2].id, "b"], [hole.id, "c"]);
    angleX(doc, ls[0]).value = deg;
    settles(doc);
    for (const [i, L] of [50, 30, 50].entries()) expect(ls[i].length).toBeCloseTo(L, 3);
    expectAlong(ls[0], deg);
    // Nothing asked this one to turn.
    expectAlong(ls[1], 90);
    expect(hole.radius).toBeCloseTo(4, 6);
    expect(hole.center.x).toBeCloseTo(ls[2].b.x, 3);
  });

  it.each([20, 90, 150, 200])("to %d°: a triangle held by its lengths turns whole", (deg) => {
    const doc = newDoc();
    const ls = chain(doc, [at(200, 200), at(260, 200), at(220, 240)], true);
    const was = ls.map((l) => l.length);
    for (const l of ls) lengthOf(doc, l);
    angleX(doc, ls[0]).value = deg;
    settles(doc);
    for (const [i, l] of ls.entries()) expect(l.length).toBeCloseTo(was[i], 3);
    expectAlong(ls[0], deg);
    // Not turned inside out.
    expectAlong(ls[1], deg + 135);
  });

  it("on one edge of a plain outline, that edge turns and the far one stays", () => {
    const doc = newDoc();
    const ls = chain(doc, [at(100, 100), at(160, 100), at(160, 140), at(100, 140)], true);
    angleX(doc, ls[0]).value = 20;
    settles(doc);
    for (const [i, L] of [60, null, 60, 40].entries())
      if (L !== null) expect(ls[i].length).toBeCloseTo(L, 3);
    expectAlong(ls[0], 20);
    expectAlong(ls[2], 180);
  });

  it("a length changed in the same step still gets its value", () => {
    const doc = newDoc();
    const l = line(doc, at(100, 100), at(150, 100));
    const L = lengthOf(doc, l);
    angleX(doc, l).value = 90;
    L.value = 80;
    settles(doc);
    expect(l.length).toBeCloseTo(80, 3);
    expectAlong(l, 90);
  });

  it("a turn the sketch can't take is still a conflict", () => {
    const doc = slot();
    const d = angleX(doc, sides(doc)[0]);
    doc.addConstraint(makeConstraint("horizontal", { entities: [sides(doc)[1].id] }));
    d.value = 40;
    expect(solveConverged(solve(doc))).toBe(false);
  });

  it("a conflict somewhere else in the drawing doesn't stop it", () => {
    const doc = newDoc();
    const other = line(doc, at(300, 300), at(340, 300));
    lengthOf(doc, other, 40);
    lengthOf(doc, other, 70);
    const l = line(doc, at(100, 100), at(150, 100));
    doc.dimensions.push(makeDimension("angle-x", { entities: [l.id], value: 90, offset: 10 }));
    solve(doc);
    expect(l.length).toBeCloseTo(50, 3);
    expectAlong(l, 90);
  });
});

describe("an angle between two lines", () => {
  // Corner at (200,200), arms 60 and 40 long, 90° apart.
  const vee = () => {
    const doc = newDoc();
    const ls = chain(doc, [at(260, 200), at(200, 200), at(200, 240)]);
    return { doc, ls, d: angleBetween(doc, ls[0].id, ls[1].id, 90) };
  };

  it.each([5, 30, 60, 120, 175])("90° to %d°: both keep their length, the first stays", (deg) => {
    const { doc, ls, d } = vee();
    d.value = deg * DEG;
    settles(doc);
    expect(ls[0].length).toBeCloseTo(60, 3);
    expect(ls[1].length).toBeCloseTo(40, 3);
    expect(corner(ls[0], ls[1])).toBeCloseTo(deg, 2);
    expectAlong(ls[0], 180);
    expect(ls[1].b.y).toBeGreaterThan(200); // still on the same side of it
  });

  it("when the second line's direction is held, the first turns instead", () => {
    const { doc, ls, d } = vee();
    doc.addConstraint(makeConstraint("vertical", { entities: [ls[1].id] }));
    d.value = 150 * DEG;
    settles(doc);
    expect(ls[0].length).toBeCloseTo(60, 3);
    expect(ls[1].length).toBeCloseTo(40, 3);
    expectAlong(ls[1], 90);
    expect(corner(ls[0], ls[1])).toBeCloseTo(150, 2);
    expect(Math.hypot(ls[1].a.x - 200, ls[1].a.y - 200)).toBeLessThan(1e-3); // it never moved
  });

  it("between a loose arm and an outline, the arm turns and the outline stays", () => {
    const doc = newDoc();
    const ls = chain(doc, [at(100, 100), at(160, 100), at(160, 140), at(100, 140)], true);
    const arm = line(doc, at(100, 100), at(60, 60));
    join(doc, [arm.id, "a"], [ls[0].id, "a"]);
    angleBetween(doc, arm.id, ls[0].id, 135).value = 60 * DEG;
    settles(doc);
    expect(arm.length).toBeCloseTo(Math.hypot(40, 40), 3);
    for (const [i, l] of ls.entries()) {
      expect(l.length).toBeCloseTo([60, 40, 60, 40][i], 3);
      expectAlong(l, 90 * i);
    }
  });

  it("when the second line is locked at both ends, the first turns instead", () => {
    const { doc, ls, d } = vee();
    for (const [key, y] of [
      ["a", 200],
      ["b", 240],
    ] as const) {
      const points = [{ entityId: ls[1].id, key }];
      doc.addConstraint(makeConstraint("fixedPoint", { points, params: [200, y] }));
    }
    d.value = 150 * DEG;
    settles(doc);
    expect(ls[0].length).toBeCloseTo(60, 3);
    expect(ls[1].length).toBeCloseTo(40, 3);
    expect(corner(ls[0], ls[1])).toBeCloseTo(150, 2);
  });

  it("between lines that don't touch, where turning about the near end gives the wrong side", () => {
    const doc = newDoc();
    const p = line(doc, at(200, 200), at(250, 200));
    const q = line(doc, at(240, 190), at(280, 230));
    angleBetween(doc, p.id, q.id, 135).value = 30 * DEG;
    settles(doc);
    expect(p.length).toBeCloseTo(50, 3);
    expect(q.length).toBeCloseTo(Math.hypot(40, 40), 3);
  });

  it.each([20, 70, 140])("between lines that don't touch, 45° to %d°", (deg) => {
    const doc = newDoc();
    const p = line(doc, at(200, 200), at(250, 200));
    const q = line(doc, polar(at(190, 205), 45, 10), polar(at(190, 205), 45, 60));
    angleBetween(doc, p.id, q.id, 45).value = deg * DEG;
    settles(doc);
    expect(p.length).toBeCloseTo(50, 3);
    expect(q.length).toBeCloseTo(50, 3);
    expectAlong(p, 0);
    expect(Math.abs(direction(q))).toBeCloseTo(deg, 2);
  });

  it.each([30, 150])("at a corner of an outline, 90° to %d°: its sides keep their length", (deg) => {
    const doc = newDoc();
    const ls = chain(doc, [at(100, 100), at(160, 100), at(160, 140), at(100, 140)], true);
    angleBetween(doc, ls[0].id, ls[1].id, 90).value = deg * DEG;
    settles(doc);
    expect(corner(ls[0], ls[1])).toBeCloseTo(deg, 2);
    expect(ls[0].length).toBeCloseTo(60, 3);
    expect(ls[1].length).toBeCloseTo(40, 3);
    expect(ls[3].length).toBeCloseTo(40, 3);
  });

  it.each([60, 170])("between two stiff triangles, 90° to %d°: one turns whole", (deg) => {
    const doc = newDoc();
    const p = chain(doc, [at(200, 200), at(260, 200), at(240, 170)], true);
    const q = chain(doc, [at(200, 200), at(200, 250), at(170, 240)], true);
    join(doc, [p[0].id, "a"], [q[0].id, "a"]);
    const was = [...p, ...q].map((l) => l.length);
    for (const l of [...p, ...q]) lengthOf(doc, l);
    angleBetween(doc, p[0].id, q[0].id, 90).value = deg * DEG;
    settles(doc);
    for (const [i, l] of [...p, ...q].entries()) expect(l.length).toBeCloseTo(was[i], 3);
    expect(between(direction(p[0]), direction(q[0]))).toBeCloseTo(deg, 2);
    // Neither is turned inside out.
    for (const [a, b] of [p, q]) {
      const bend = Math.sin((direction(b) - direction(a)) * DEG);
      expect(Math.sign(bend)).toBe(a === p[0] ? -1 : 1);
    }
  });

  it.each([30, 150])("between two sides of an open polyline, 90° to %d°", (deg) => {
    const doc = newDoc();
    const pts = [at(260, 200), at(200, 200), at(200, 240), at(230, 260)];
    const p = doc.add(new PolylineEntity(pts)) as PolylineEntity;
    angleBetween(doc, `${p.id}#0`, `${p.id}#1`, 90).value = deg * DEG;
    settles(doc);
    const seg = (i: number) =>
      Math.hypot(p.points[i + 1].x - p.points[i].x, p.points[i + 1].y - p.points[i].y);
    expect(seg(0)).toBeCloseTo(60, 3);
    expect(seg(1)).toBeCloseTo(40, 3);
    expect(seg(2)).toBeCloseTo(Math.hypot(30, 20), 3);
  });

  it.each([60, 130])("across a rounded corner, 90° to %d°: sides and radius keep", (deg) => {
    const doc = newDoc();
    const p = line(doc, at(260, 200), at(210, 200));
    const q = line(doc, at(200, 210), at(200, 250));
    const arc = doc.add(new ArcEntity(at(210, 210), 10, Math.PI, 1.5 * Math.PI)) as ArcEntity;
    for (const [l, key, end] of [
      [p, "b", "end"],
      [q, "a", "start"],
    ] as const) {
      join(doc, [l.id, key], [arc.id, end]);
      const points = [
        { entityId: l.id, key },
        { entityId: arc.id, key: end },
      ];
      doc.addConstraint(makeConstraint("tangent", { entities: [l.id, arc.id], points }));
    }
    angleBetween(doc, p.id, q.id, 90).value = deg * DEG;
    settles(doc);
    expect(corner(p, q)).toBeCloseTo(deg, 2);
    expect(p.length).toBeCloseTo(50, 3);
    expect(q.length).toBeCloseTo(40, 3);
    expect(arc.radius).toBeCloseTo(10, 3);

    // And when one of the sizes changes in the same step, the others still keep.
    const L = lengthOf(doc, p);
    settles(doc);
    doc.dimensions[0].value = 100 * DEG;
    L.value = 70;
    settles(doc);
    expect(p.length).toBeCloseTo(70, 3);
    expect(q.length).toBeCloseTo(40, 3);
    expect(arc.radius).toBeCloseTo(10, 3);
  });
});

it.each([10, 60, 85])("a Lock angle whose value goes from 90° to %d°", (deg) => {
  const doc = newDoc();
  const ls = chain(doc, [at(200, 200), at(260, 200), at(260, 240)]);
  const c = makeConstraint("angle", { entities: ls.map((l) => l.id), params: [90 * DEG] });
  doc.addConstraint(c);
  settles(doc);
  c.params = [deg * DEG];
  settles(doc);
  expect(ls[0].length).toBeCloseTo(60, 3);
  expect(ls[1].length).toBeCloseTo(40, 3);
  expect(direction(ls[1]) - direction(ls[0])).toBeCloseTo(deg, 2);
});

describe("every way the value can change", () => {
  it("a variable the dimension's formula uses", () => {
    const doc = slot();
    doc.addVariable(makeVariable("tilt", "10", "mm"));
    angleX(doc, sides(doc)[0]).expr = "tilt * 2";
    const sinks = new Proxy({}, { get: () => () => {} }) as unknown as SolveSinks;
    const c = new SolveCoordinator(doc, sinks);
    for (const [tilt, deg] of [
      ["45", 90],
      ["100", 200],
    ] as const) {
      doc.variables[0].expr = tilt;
      c.onVariablesChanged();
      expect(c.result?.converged).toBe(true);
      expectSlotAt(doc, deg);
    }
  });

  it("typed in Properties, over a dimension you can see", () => {
    const doc = slot();
    const side = sides(doc)[0];
    const d = angleX(doc, side);
    const host = document.createElement("div");
    document.body.appendChild(host);
    const noop = () => {};
    new PropertiesBar(host, doc, noop, () => solve(doc), noop, () => true);
    side.selected = true;
    doc.emitChange();
    const row = [...host.querySelectorAll(".props-row")].find(
      (r) => r.querySelector("span")?.textContent?.trim() === "Angle",
    );
    const input = row!.querySelector("input")!;
    input.value = "200";
    input.dispatchEvent(new Event("change"));
    expect(d.value).toBe(200);
    expectSlotAt(doc, 200);
  });
});

it("a drag moves a dimensioned line smoothly, and letting go moves nothing", () => {
  const doc = newDoc();
  const ls = chain(doc, [at(100, 100), at(150, 100), at(150, 140)]);
  angleX(doc, ls[0]);
  angleBetween(doc, ls[0].id, ls[1].id, 90);
  const points = () => ls.flatMap((l) => [{ ...l.a }, { ...l.b }]);
  const moved = (was: Vec2[]) =>
    Math.max(...points().map((p, i) => Math.hypot(p.x - was[i].x, p.y - was[i].y)));
  vi.mocked(turnFirst).mockClear();
  for (let i = 1; i <= 40; i++) {
    const was = points();
    solve(doc, new Map([[`${ls[1].id}:b`, at(150 + i, 140 + i / 2)]]));
    expect(moved(was)).toBeLessThan(3);
  }
  expect(turnFirst).not.toHaveBeenCalled();
  const was = points();
  settles(doc);
  expect(moved(was)).toBeLessThan(1e-3);
});
