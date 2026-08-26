import { describe, expect, test } from "vitest";
import { CADDocument } from "../src/model/document";
import { CircleEntity, LineEntity, PolylineEntity } from "../src/model/entities";
import { constraintJacobianRankChange } from "../src/solver/solver";
import { planCenter } from "../src/tools/centerCommand";

/**
 * `constraintJacobianRankChange` answers "does adding these constraints add
 * rank, and is there room for it". The answer is local to the constraint graph
 * component the extras touch, so the guard must not build a finite-difference
 * Jacobian over the WHOLE document — a group of many unrelated polylines made
 * that O(n²) and hung the Align command.
 */

/** A circle selected to centre inside a 4-line rectangle (like the Rectangle tool). */
function centeredSelection(): CADDocument {
  const doc = new CADDocument({ width: 2000, height: 2000 }, "mm");
  const circle = doc.add(new CircleEntity({ x: 500, y: 500 }, 20));
  const lines = [
    doc.add(new LineEntity({ x: 0, y: 0 }, { x: 120, y: 0 })),
    doc.add(new LineEntity({ x: 120, y: 0 }, { x: 120, y: 60 })),
    doc.add(new LineEntity({ x: 120, y: 60 }, { x: 0, y: 60 })),
    doc.add(new LineEntity({ x: 0, y: 60 }, { x: 0, y: 0 })),
  ];
  circle.selected = true;
  for (const l of lines) l.selected = true;
  return doc;
}

describe("constraintJacobianRankChange", () => {
  test("the rank change is local to the components the extras touch", () => {
    const doc = centeredSelection();
    const plan = planCenter(doc, "both");
    if (!plan.ok) throw new Error(plan.reason);

    const small = constraintJacobianRankChange(doc, plan.constraints);
    expect(small.rankWith - small.rankWithout).toBeGreaterThan(0);
    // Circle + the two reference lines, not the whole document.
    expect(small.variables).toBeLessThan(50);

    // Piling on unrelated polylines must not change the answer: they are
    // separate subsystems and contribute nothing to the local rank.
    for (let i = 0; i < 500; i++) {
      doc.add(
        new PolylineEntity(
          [
            { x: i * 3, y: 1000 + (i % 5) * 2 },
            { x: i * 3 + 4, y: 1000 + (i % 5) * 2 + 3 },
            { x: i * 3 + 8, y: 1000 + (i % 5) * 2 },
          ],
          false,
        ),
      );
    }

    const big = constraintJacobianRankChange(doc, plan.constraints);
    expect(big.variables).toBe(small.variables);
    expect(big.rankWith - big.rankWithout).toBe(small.rankWith - small.rankWithout);
  });

  test("a duplicate center constraint is redundant (adds no rank)", () => {
    const doc = centeredSelection();
    const plan = planCenter(doc, "both");
    if (!plan.ok) throw new Error(plan.reason);

    for (const c of plan.constraints) doc.addConstraint(c);
    const again = planCenter(doc, "both");
    if (!again.ok) throw new Error(again.reason);

    const { rankWithout, rankWith } = constraintJacobianRankChange(doc, again.constraints);
    expect(rankWith - rankWithout).toBe(0);
  });
});
