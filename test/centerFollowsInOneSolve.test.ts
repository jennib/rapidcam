/**
 * A `center` constraint must follow its reference in the SAME solve that moves
 * the reference — because that is the only solve the user gets.
 *
 * `center` is deliberately one-way: the mover follows the reference and can
 * never push it. The mechanism is a per-solve SNAPSHOT of the reference centre,
 * treated as a constant target so the finite-difference Jacobian never couples
 * the residual back to the reference.
 *
 * The snapshot is taken once, at the start of the solve. So when the reference
 * itself moves DURING that solve — which is exactly what editing a driving
 * dimension does — the mover chases where the reference used to be, and only
 * catches up on the next solve. `solver.ts` said "the snapshot refreshes every
 * solve, so moving/resizing the reference re-centres the mover", which is true
 * across solves and false within the one the user triggered.
 *
 * And the app gives you one. `SolveCoordinator.onVariablesChanged()` calls
 * `run()` once, and only runs a second time if a pattern or feature regenerated
 * — so for a plain dimension edit on plain geometry the lag is what you see on
 * screen: type 160, watch the recess stay where it was.
 *
 * Worse, nothing reported it. The DOF check reads the LIVE residual while the
 * solver reads the snapshot, and the two disagree precisely while the reference
 * is in motion — so the sketch said `dof=0`, "fully constrained", every entity
 * `defined`, while the recess provably was not following. A false "fully
 * constrained" is the dangerous half: `parametric-plan` warns that spare
 * freedom gets spent the wrong way, but there you can at least SEE the spare
 * freedom. Here there is none to be suspicious of.
 *
 * Measured before the fix, lid 120 -> 160 with the recess centred:
 *
 *     solve 1   lid 160   recess centre 90    <- stale, reference's OLD centre
 *     solve 2   lid 160   recess centre 110   <- catches up
 *
 * The fix iterates the snapshot to a fixed point instead of taking it once.
 */
import { describe, expect, it } from "vitest";
import { makeConstraint } from "../src/model/constraints";
import { makeDimension } from "../src/model/dimensions";
import { CADDocument } from "../src/model/document";
import { RectEntity } from "../src/model/entities";
import { solve } from "../src/solver/solver";

const X0 = 15;
const Y0 = 15;
const LID_W = 120;
const LID_H = 80;
const WALL = 15;

/**
 * A lid pinned by one corner, sized by two dimensions, with a recess centred on
 * it — the enclosure-lid example reduced to the parts that matter.
 *
 * `linkKind` picks how the recess is tied to the lid, so the same geometry can
 * be driven through the constraint under test and through the one already known
 * to land in a single solve.
 */
function lidWithCentredRecess(linkKind: "center" | "midpoint"): {
  doc: CADDocument;
  lid: RectEntity;
  recess: RectEntity;
} {
  const doc = new CADDocument({ width: 220, height: 140 }, "mm");
  const lid = new RectEntity({ x: X0, y: Y0 }, { x: X0 + LID_W, y: Y0 + LID_H }, "ent-lid");
  const recess = new RectEntity(
    { x: X0 + WALL, y: Y0 + WALL },
    { x: X0 + LID_W - WALL, y: Y0 + LID_H - WALL },
    "ent-recess",
  );
  doc.add(lid);
  doc.add(recess);

  doc.addConstraint(
    makeConstraint("fixedPoint", {
      points: [{ entityId: lid.id, key: "bl" }],
      params: [X0, Y0],
    }),
  );

  if (linkKind === "center") {
    doc.addConstraint(
      makeConstraint("center", {
        points: [
          { entityId: recess.id, key: "center" },
          { entityId: lid.id, key: "bl" },
          { entityId: lid.id, key: "tr" },
        ],
      }),
    );
  } else {
    doc.addConstraint(
      makeConstraint("midpoint", {
        points: [
          { entityId: recess.id, key: "center" },
          { entityId: lid.id, key: "bl" },
          { entityId: lid.id, key: "tr" },
        ],
      }),
    );
  }

  // The lid is sized by dimensions; the recess is sized by its own, so the only
  // thing tying its POSITION to the lid is the link under test.
  const dims = [
    makeDimension("horizontal", {
      points: [
        { entityId: lid.id, key: "bl" },
        { entityId: lid.id, key: "br" },
      ],
      value: LID_W,
      offset: -10,
    }),
    makeDimension("vertical", {
      points: [
        { entityId: lid.id, key: "bl" },
        { entityId: lid.id, key: "tl" },
      ],
      value: LID_H,
      offset: -10,
    }),
    makeDimension("horizontal", {
      points: [
        { entityId: recess.id, key: "bl" },
        { entityId: recess.id, key: "br" },
      ],
      value: LID_W - 2 * WALL,
      offset: 6,
    }),
    makeDimension("vertical", {
      points: [
        { entityId: recess.id, key: "bl" },
        { entityId: recess.id, key: "tl" },
      ],
      value: LID_H - 2 * WALL,
      offset: 6,
    }),
  ];
  for (const d of dims) doc.addDimension(d);

  return { doc, lid, recess };
}

/** The driving width dimension, found by the points it spans. */
function widthDim(doc: CADDocument, entId: string) {
  const d = doc.dimensions.find(
    (dim) => dim.type === "horizontal" && dim.points?.[0]?.entityId === entId,
  );
  if (!d) throw new Error(`no width dimension on ${entId}`);
  return d;
}

describe("a `center` constraint follows in the solve that moves its reference", () => {
  it("re-centres the mover when the driving dimension is edited ONCE", () => {
    const { doc, lid, recess } = lidWithCentredRecess("center");
    solve(doc); // settle at the authored size

    widthDim(doc, lid.id).value = 160;
    const res = solve(doc); // the ONE solve an edit gets

    expect(res.converged).toBe(true);
    const lidCentreX = (lid.getPoint("bl").x + lid.getPoint("tr").x) / 2;
    expect(lid.getPoint("tr").x - lid.getPoint("bl").x).toBeCloseTo(160, 3);
    expect(recess.getPoint("center").x).toBeCloseTo(lidCentreX, 3);
  });

  /**
   * The control that says the test above measures a LAG and not a broken setup:
   * before the fix this one passed while the one above failed. Without it, a
   * `center` that never followed at all would read the same way.
   */
  it("has caught up by the second solve (the pre-fix behaviour)", () => {
    const { doc, lid, recess } = lidWithCentredRecess("center");
    solve(doc);

    widthDim(doc, lid.id).value = 160;
    solve(doc);
    solve(doc);

    const lidCentreX = (lid.getPoint("bl").x + lid.getPoint("tr").x) / 2;
    expect(recess.getPoint("center").x).toBeCloseTo(lidCentreX, 3);
  });

  /**
   * Positive control on the harness itself: `midpoint` is an ordinary two-sided
   * residual and has always landed in one solve. If this ever fails, the fault
   * is in the fixture, not in `center`.
   */
  it("`midpoint` lands in one solve, as it always has", () => {
    const { doc, lid, recess } = lidWithCentredRecess("midpoint");
    solve(doc);

    widthDim(doc, lid.id).value = 160;
    solve(doc);

    const lidCentreX = (lid.getPoint("bl").x + lid.getPoint("tr").x) / 2;
    expect(recess.getPoint("center").x).toBeCloseTo(lidCentreX, 3);
  });

  /**
   * `center` must stay ONE-WAY. The whole reason for the snapshot is that the
   * mover can never push the reference around, and a fixed-point iteration
   * could plausibly reintroduce exactly that coupling — so pin it: move the
   * MOVER's own size and the lid must not budge.
   */
  it("stays one-way: resizing the mover never moves the reference", () => {
    const { doc, lid, recess } = lidWithCentredRecess("center");
    solve(doc);
    const lidBefore = { ...lid.getPoint("bl") };
    const lidTrBefore = { ...lid.getPoint("tr") };

    widthDim(doc, recess.id).value = 40;
    solve(doc);

    expect(lid.getPoint("bl").x).toBeCloseTo(lidBefore.x, 6);
    expect(lid.getPoint("bl").y).toBeCloseTo(lidBefore.y, 6);
    expect(lid.getPoint("tr").x).toBeCloseTo(lidTrBefore.x, 6);
    expect(lid.getPoint("tr").y).toBeCloseTo(lidTrBefore.y, 6);
    // ...and the mover is still centred on it.
    expect(recess.getPoint("center").x).toBeCloseTo((lidBefore.x + lidTrBefore.x) / 2, 3);
  });
});
