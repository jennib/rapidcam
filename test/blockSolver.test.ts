import { describe, expect, test } from "vitest";
import { dist } from "../src/core/vec2";
import { makeConstraint } from "../src/model/constraints";
import { makeDimension } from "../src/model/dimensions";
import { CADDocument, ORIGIN_ENTITY_ID } from "../src/model/document";
import { CircleEntity, LineEntity } from "../src/model/entities";
import { constraintJacobianRankChange, solve } from "../src/solver/solver";
import { moveSelectionBy, planFitSelectionToStock } from "../src/tools/stockPlacement";

/**
 * Phase 1 solver core: a rigid block collapses its members' DOFs into one
 * (tx, ty, θ) transform. The solver moves that transform, and the members are
 * re-projected from their frozen local offsets — so a group of many entities
 * behaves as one rigid body and the members can never be pulled apart.
 */

/** Two lines forming an L at (0,0)-(10,0)-(10,10), grouped as a rigid block. */
function blockDoc(): { doc: CADDocument; a: LineEntity; b: LineEntity } {
  const doc = new CADDocument({ width: 300, height: 200 }, "mm");
  const a = doc.add(new LineEntity({ x: 0, y: 0 }, { x: 10, y: 0 }));
  const b = doc.add(new LineEntity({ x: 10, y: 0 }, { x: 10, y: 10 }));
  doc.groups.push({
    id: "blk-1",
    name: "",
    entityIds: [a.id, b.id],
    rigid: true,
    origin: { x: 5, y: 5 },
    angle: 0,
  });
  return { doc, a, b };
}

describe("rigid block solve", () => {
  test("stock transforms respect a fixed member even before the solver runs", () => {
    const { doc, a, b } = blockDoc();
    a.selected = b.selected = true;
    doc.addConstraint(makeConstraint("fixed", { entities: [a.id] }));
    moveSelectionBy(doc, { x: 15, y: 20 });
    expect(doc.groups[0].origin).toEqual({ x: 5, y: 5 });
    expect(a.a).toEqual({ x: 0, y: 0 });
    expect(b.b).toEqual({ x: 10, y: 10 });
    expect(planFitSelectionToStock(doc, 0)).toBeNull();
    expect(doc.isMovable(b)).toBe(false);
    doc.groups[0].rigid = false;
    expect(doc.isMovable(b)).toBe(true);
    expect(doc.isMovable(a)).toBe(false);
  });

  test("a block translates as a rigid body under a cross-boundary dimension", () => {
    const { doc, a, b } = blockDoc();
    doc.addDimension(
      makeDimension("horizontal", {
        points: [
          { entityId: ORIGIN_ENTITY_ID, key: "p" },
          { entityId: a.id, key: "a" },
        ],
        value: 50,
        offset: 0,
      }),
    );

    const res = solve(doc);
    expect(res.converged).toBe(true);

    // The block moved to satisfy the dimension...
    expect(a.a.x).toBeCloseTo(50, 3);
    // ...and the members kept their exact relative distances (the rigidity
    // invariant): a stays 10 long, b's far end stays √200 from a's near end.
    expect(dist(a.b, a.a)).toBeCloseTo(10, 5);
    expect(dist(b.b, a.a)).toBeCloseTo(Math.hypot(10, 10), 5);
  });

  test("a 400-member block collapses to 3 solver DOFs", () => {
    const doc = new CADDocument({ width: 2000, height: 2000 }, "mm");
    const ids: string[] = [];
    for (let i = 0; i < 400; i++) {
      const l = doc.add(new LineEntity({ x: i * 5, y: 0 }, { x: i * 5 + 4, y: 0 }));
      ids.push(l.id);
    }
    doc.groups.push({
      id: "blk",
      name: "",
      entityIds: ids,
      rigid: true,
      origin: { x: 1000, y: 0 },
      angle: 0,
    });

    const res = solve(doc);
    // 400 loose lines would be 1600 variables; a block is exactly 3 (tx, ty, θ).
    expect(res.variables).toBe(3);
  });

  test("the rank guard treats a block as 3 DOFs, not per-member", () => {
    const { doc, a } = blockDoc();
    const circle = doc.add(new CircleEntity({ x: 50, y: 50 }, 5));
    const extras = [
      makeConstraint("coincident", {
        points: [
          { entityId: a.id, key: "a" },
          { entityId: circle.id, key: "c" },
        ],
      }),
    ];

    const { variables } = constraintJacobianRankChange(doc, extras);
    // block (3) + circle (3) = 6, not 2 loose lines (8) + circle (3) = 11.
    expect(variables).toBe(6);
  });

  test("a fixed member freezes the whole block", () => {
    const { doc, a } = blockDoc();
    doc.addConstraint(makeConstraint("fixed", { entities: [a.id] }));
    doc.addDimension(
      makeDimension("horizontal", {
        points: [
          { entityId: ORIGIN_ENTITY_ID, key: "p" },
          { entityId: a.id, key: "a" },
        ],
        value: 50,
        offset: 0,
      }),
    );

    const res = solve(doc);
    // The block is frozen, so the dimension can't be satisfied.
    expect(res.converged).toBe(false);
    expect(a.a.x).toBeCloseTo(0, 6);
    expect(a.a.y).toBeCloseTo(0, 6);
  });
});
