import { expect, test } from "vitest";
import { makeConstraint } from "../src/model/constraints";
import { makeDimension } from "../src/model/dimensions";
import { CADDocument } from "../src/model/document";
import { RectEntity } from "../src/model/entities";
import { solve } from "../src/solver/solver";

/**
 * A correct sketch must not be reported as conflicting just for being large.
 *
 * `converged` was `norm(constraintVec()) < 1e-4`, and a Euclidean norm grows with
 * √(equation count). Per-constraint accuracy after a solve is constant — measured
 * at 3.6e-5 mm on a width and 7.2e-5 mm on a pin, identical from 1 to 400
 * rectangles — so the sum crossed the fixed threshold at around two panels and
 * every larger document reported "Over-constrained / conflicting" while being
 * geometrically perfect.
 *
 * What made it reachable rather than theoretical: one variable driving several
 * parts changes several dimension VALUES in one solve, which is the whole point
 * of variables. A single dimension edit moves one value and stayed under the old
 * threshold, which is why no shipped example ever tripped it — none drove two
 * entities from one variable.
 *
 * The scale sweep is the regression. The conflicting case below is the control:
 * without it this file would pass just as well against `converged: true`.
 */

/** `n` independent pinned rectangles, each sized by a width and height dimension. */
function panels(n: number, width: number): CADDocument {
  const doc = new CADDocument({ width: 600, height: 40 * n + 80 });
  for (let i = 0; i < n; i++) {
    const y = 20 + i * 40;
    const r = doc.add(new RectEntity({ x: 20, y }, { x: 20 + width, y: y + 20 }));
    doc.addConstraint(
      makeConstraint("fixedPoint", { points: [{ entityId: r.id, key: "bl" }], params: [20, y] }),
    );
    doc.addDimension(
      makeDimension("horizontal", {
        points: [
          { entityId: r.id, key: "bl" },
          { entityId: r.id, key: "br" },
        ],
        value: width,
        offset: -9,
      }),
    );
    doc.addDimension(
      makeDimension("vertical", {
        points: [
          { entityId: r.id, key: "bl" },
          { entityId: r.id, key: "tl" },
        ],
        value: 20,
        offset: -9,
      }),
    );
  }
  return doc;
}

/** Retarget every width dimension at once — what editing one variable does. */
function resizeAll(doc: CADDocument, to: number): void {
  for (const d of doc.dimensions) if (d.type === "horizontal") d.value = to;
}

test("a consistent sketch stays converged however many entities resize at once", () => {
  for (const n of [1, 2, 25, 100, 400]) {
    const doc = panels(n, 180);
    resizeAll(doc, 240); // one variable, every panel
    const res = solve(doc);
    expect(res.converged, `${n} panels reported not converged`).toBe(true);
    // The geometry was never in doubt — assert it anyway, so a future "fix" that
    // reports success by loosening everything cannot pass this file.
    for (const e of doc.entities) {
      if (e instanceof RectEntity) expect(e.p1.x - e.p0.x).toBeCloseTo(240, 3);
    }
  }
});

test("the residual norm still grows with size, so the fix is the TEST not the solve", () => {
  // Guards the actual mechanism. If a later change made the norm size-independent
  // some other way, the sweep above would pass for a different reason and this
  // file would stop describing the bug it was written for.
  // The retarget is what leaves a residual at all: built at their target size
  // the panels solve exactly and every norm is 0, which would make this pass
  // against nothing.
  const run = (n: number) => {
    const doc = panels(n, 180);
    resizeAll(doc, 240);
    return solve(doc);
  };
  const small = run(2);
  const big = run(400);
  expect(small.residualNorm).toBeGreaterThan(0);
  expect(big.residualNorm).toBeGreaterThan(small.residualNorm);
  expect(big.converged).toBe(true);
});

test("a genuinely contradictory sketch is still reported as not converged", () => {
  // The control. Every assertion above is that something reports SUCCESS, and
  // `converged: true` would satisfy all of them.
  const doc = new CADDocument({ width: 300, height: 200 });
  const r = doc.add(new RectEntity({ x: 20, y: 20 }, { x: 200, y: 100 }));
  doc.addConstraint(
    makeConstraint("fixedPoint", { points: [{ entityId: r.id, key: "bl" }], params: [20, 20] }),
  );
  // Two driving widths that cannot both hold.
  for (const value of [180, 60]) {
    doc.addDimension(
      makeDimension("horizontal", {
        points: [
          { entityId: r.id, key: "bl" },
          { entityId: r.id, key: "br" },
        ],
        value,
        offset: -9,
      }),
    );
  }
  expect(solve(doc).converged).toBe(false);
});
