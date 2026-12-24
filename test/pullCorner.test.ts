/**
 * A corner between lines goes where it is pulled, and what is level or upright in the
 * outline stays so. See solver/pullCorner.ts for why it used to be stuck.
 */

import { describe, expect, it } from "vitest";
import type { Vec2 } from "../src/core/vec2";
import { makeConstraint } from "../src/model/constraints";
import { makeDimension } from "../src/model/dimensions";
import { CADDocument } from "../src/model/document";
import { CircleEntity, LineEntity, PolylineEntity, RectEntity } from "../src/model/entities";
import { solve } from "../src/solver/solver";

const CORNERS: Vec2[] = [
  { x: 100, y: 100 },
  { x: 300, y: 100 },
  { x: 300, y: 220 },
  { x: 100, y: 220 },
];
const newDoc = () => new CADDocument({ width: 900, height: 700 }, "mm");
/** To a hundredth: the pull on what can't follow leaves a few thousandths behind. */
const round = (v: number) => Math.round(v * 100) / 100 + 0;
const at = (p: Vec2) => [p.x, p.y].map(round);
const box = (e: { bounds(): { min: Vec2; max: Vec2 } }) => {
  const b = e.bounds();
  return [b.min.x, b.min.y, b.max.x - b.min.x, b.max.y - b.min.y].map(round);
};

const join = (doc: CADDocument, a: [string, string], b: [string, string]) =>
  doc.addConstraint(
    makeConstraint("coincident", {
      points: [a, b].map(([entityId, key]) => ({ entityId, key })),
    }),
  );
const on = (doc: CADDocument, id: string, key: string, line: string) =>
  doc.addConstraint(
    makeConstraint("pointOnLine", { points: [{ entityId: id, key }], entities: [line] }),
  );

/** bottom, right, top and left, joined at the corners. */
function fourLines(doc = newDoc()) {
  const sides = CORNERS.map(
    (p, i) => doc.add(new LineEntity({ ...p }, { ...CORNERS[(i + 1) % 4] })) as LineEntity,
  );
  sides.forEach((l, i) => {
    doc.addConstraint(makeConstraint(i % 2 ? "vertical" : "horizontal", { entities: [l.id] }));
    join(doc, [l.id, "b"], [sides[(i + 1) % 4].id, "a"]);
  });
  const outline = () => sides.map((l) => at(l.a));
  const pull = (side: number, end: "a" | "b", x: number, y: number) =>
    solve(doc, new Map([[`${sides[side].id}:${end}`, { x, y }]]));
  return { doc, sides, outline, pull };
}

describe("pulling a corner of an outline drawn with lines", () => {
  it.each([
    [1, "b"],
    [2, "a"],
  ] as [number, "a" | "b"][])("takes both lines along, whichever of them is held", (side, end) => {
    const d = fourLines();
    expect(d.pull(side, end, 340, 250).converged).toBe(true);
    expect(d.outline()).toEqual([
      [100, 100],
      [340, 100],
      [340, 250],
      [100, 250],
    ]);
  });

  it("frame after frame, and back to where it began", () => {
    const d = fourLines();
    const before = d.outline();
    for (let i = 1; i <= 20; i++) d.pull(1, "b", 300 + 7 * i, 220 - 3 * i);
    expect(d.outline()[2]).toEqual([440, 160]);
    d.pull(1, "b", 300, 220);
    expect(d.outline()).toEqual(before);
  });

  it.each([true, false])("in one polyline, closed: %s", (closed) => {
    const doc = newDoc();
    const p = doc.add(new PolylineEntity(CORNERS.map((c) => ({ ...c })), closed)) as PolylineEntity;
    for (let i = 0; i < (closed ? 4 : 3); i++)
      doc.addConstraint(
        makeConstraint(i % 2 ? "vertical" : "horizontal", {
          entities: [`${p.id}#${p.vertexIds[i]}`],
        }),
      );
    solve(doc, new Map([[`${p.id}:v${p.vertexIds[2]}`, { x: 340, y: 250 }]]));
    expect(p.points.map(at)).toEqual([
      [100, 100],
      [340, 100],
      [340, 250],
      [100, 250],
    ]);
  });

  it("only changes what a dimension leaves open", () => {
    const d = fourLines();
    const [bottom] = d.sides;
    d.doc.addDimension(
      makeDimension("horizontal", {
        points: [
          { entityId: bottom.id, key: "a" },
          { entityId: bottom.id, key: "b" },
        ],
        value: 200,
        offset: 10,
      }),
    );
    for (const [x, y] of [
      [301, 221],
      [302, 224],
      [340, 250],
    ]) {
      d.pull(1, "b", x, y);
      expect(d.outline()).toEqual([
        [100, 100],
        [300, 100],
        [300, y],
        [100, y],
      ]);
    }
  });

  it("does not move a side that is fixed", () => {
    const d = fourLines();
    d.doc.addConstraint(makeConstraint("fixed", { entities: [d.sides[3].id] }));
    d.pull(1, "b", 340, 250);
    expect(d.outline()).toEqual([
      [100, 100],
      [340, 100],
      [340, 220],
      [100, 220],
    ]);
  });

  it("goes sideways too where an upright line meets a sloping one", () => {
    const d = fourLines();
    const slope = d.sides[2];
    d.doc.constraints = d.doc.constraints.filter((c) => c.entities[0] !== slope.id);
    d.pull(1, "b", 340, 250);
    expect(d.outline()).toEqual([
      [100, 100],
      [340, 100],
      [340, 250],
      [100, 220],
    ]);
  });

  it("the free end of a polyline is made longer, and stays level", () => {
    const doc = newDoc();
    const p = doc.add(new PolylineEntity(CORNERS.slice(0, 3).map((c) => ({ ...c })), false));
    const { id, vertexIds } = p as PolylineEntity;
    doc.addConstraint(makeConstraint("horizontal", { entities: [`${id}#${vertexIds[0]}`] }));
    doc.addConstraint(makeConstraint("vertical", { entities: [`${id}#${vertexIds[1]}`] }));
    solve(doc, new Map([[`${id}:v${vertexIds[2]}`, { x: 340, y: 250 }]]));
    expect((p as PolylineEntity).points.map(at)).toEqual([
      [100, 100],
      [300, 100],
      [300, 250],
    ]);
  });

  it("a divider between the sides keeps reaching both", () => {
    const d = fourLines();
    const mid = d.doc.add(new LineEntity({ x: 100, y: 160 }, { x: 300, y: 160 })) as LineEntity;
    d.doc.addConstraint(makeConstraint("horizontal", { entities: [mid.id] }));
    on(d.doc, mid.id, "a", d.sides[3].id);
    on(d.doc, mid.id, "b", d.sides[1].id);
    d.pull(1, "b", 340, 250);
    expect([at(mid.a), at(mid.b)]).toEqual([
      [100, 160],
      [340, 160],
    ]);
    expect(d.outline()[2]).toEqual([340, 250]);
  });

  it("a hole and a slot placed from an edge keep their size and follow it", () => {
    const d = fourLines();
    const hole = d.doc.add(new CircleEntity({ x: 270, y: 160 }, 8)) as CircleEntity;
    const slot = d.doc.add(new RectEntity({ x: 130, y: 120 }, { x: 170, y: 140 })) as RectEntity;
    const place = (line: LineEntity, id: string, key: string, value: number) =>
      d.doc.addDimension(
        makeDimension("point-line-distance", {
          points: [{ entityId: id, key }],
          entities: [line.id],
          value,
          offset: 10,
        }),
      );
    place(d.sides[1], hole.id, "c", 30);
    place(d.sides[2], hole.id, "c", 60);
    place(d.sides[3], slot.id, "mid_l", 30);
    d.pull(1, "b", 340, 250);
    expect(d.outline()[2]).toEqual([340, 250]);
    expect([...at(hole.center), round(hole.radius)]).toEqual([310, 190, 8]);
    expect(box(slot)).toEqual([130, 120, 40, 20]);
  });

  it("the far side stays, even when a hole's dimensions tie it to the near one", () => {
    const d = fourLines();
    const hole = d.doc.add(new CircleEntity({ x: 200, y: 160 }, 8)) as CircleEntity;
    for (const side of [d.sides[1], d.sides[3]])
      d.doc.addDimension(
        makeDimension("point-line-distance", {
          points: [{ entityId: hole.id, key: "c" }],
          entities: [side.id],
          value: 100,
          offset: 10,
        }),
      );
    for (const x of [301, 303, 340]) d.pull(1, "b", x, 250);
    expect(d.outline()).toEqual([
      [100, 100],
      [300, 100],
      [300, 250],
      [100, 250],
    ]);
  });

  it("never pulls another shape it is joined to out of shape", () => {
    const d = fourLines();
    const other = d.doc.add(new RectEntity({ x: 300, y: 20 }, { x: 500, y: 100 })) as RectEntity;
    join(d.doc, [d.sides[1].id, "a"], [other.id, "tl"]);
    d.pull(1, "b", 340, 250);
    expect(box(other)).toEqual([300, 20, 200, 80]);
    expect(d.outline()[2]).toEqual([300, 250]);
  });

  it("does not drag along a side that the corner only rests on", () => {
    const doc = newDoc();
    const wall = doc.add(new LineEntity({ x: 300, y: 50 }, { x: 300, y: 400 })) as LineEntity;
    const shelf = doc.add(new LineEntity({ x: 300, y: 200 }, { x: 500, y: 200 })) as LineEntity;
    const leg = doc.add(new LineEntity({ x: 300, y: 200 }, { x: 300, y: 120 })) as LineEntity;
    doc.addConstraint(makeConstraint("vertical", { entities: [wall.id] }));
    doc.addConstraint(makeConstraint("horizontal", { entities: [shelf.id] }));
    doc.addConstraint(makeConstraint("vertical", { entities: [leg.id] }));
    join(doc, [shelf.id, "a"], [leg.id, "a"]);
    on(doc, shelf.id, "a", wall.id);
    solve(doc, new Map([[`${shelf.id}:a`, { x: 340, y: 230 }]]));
    expect([at(wall.a), at(wall.b)]).toEqual([
      [300, 50],
      [300, 400],
    ]);
    expect(at(shelf.a)).toEqual([300, 230]);
    expect(at(shelf.b)).toEqual([500, 230]);
  });

  it("leaves everything else that can be dragged as it was", () => {
    // A level line on its own is still made longer, not carried off its height.
    const doc = newDoc();
    const l = doc.add(new LineEntity({ x: 100, y: 100 }, { x: 300, y: 100 })) as LineEntity;
    doc.addConstraint(makeConstraint("horizontal", { entities: [l.id] }));
    solve(doc, new Map([[`${l.id}:b`, { x: 340, y: 130 }]]));
    expect([at(l.a), at(l.b)]).toEqual([
      [100, 100],
      [340, 100],
    ]);
  });
});
