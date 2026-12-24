import { describe, expect, test } from "vitest";
import { makeConstraint } from "../src/model/constraints";
import { CADDocument } from "../src/model/document";
import { LineEntity } from "../src/model/entities";
import { solve } from "../src/solver/solver";
import { SolveCoordinator, type SolveSinks } from "../src/shell/solveCoordinator";
import { buildReuleaux, pinReuleaux, sizeReuleaux, widthAt } from "./support/reuleaux";

/**
 * "Under-constrained · N free" counts INDEPENDENT constraints, not constraints.
 *
 * The count was variables minus equations. Equations that repeat one another
 * each looked like they removed a freedom, so a Reuleaux triangle — three arcs,
 * the third implied by the other two — read "2 free" with three free (x, y,
 * size), then "1 free" with two, and the dimension tool refused to size a shape
 * that still needed it. Driven in the app, 2026-10-10: the sketch only said
 * "Fully constrained" at the end, because that verdict comes from a rank-based
 * pass the number did not share.
 */

describe("the free count ignores a constraint that says nothing new", () => {
  test("the fixture really is redundant — the old formula would read one short", () => {
    // Without this the assertions below could pass for a document that had no
    // redundancy at all, and prove nothing about rank.
    const { doc } = buildReuleaux();
    const res = solve(doc);
    expect(res.variables - res.equations, "equations outnumber what they pin by one").toBe(2);
    expect(res.converged).toBe(true);
  });

  test("a bare Reuleaux triangle has three freedoms: x, y and size", () => {
    expect(solve(buildReuleaux().doc).dof).toBe(3);
  });

  test("sizing it leaves two, and pinning the apex leaves none", () => {
    const r = buildReuleaux();
    sizeReuleaux(r, 80);
    expect(solve(r.doc).dof).toBe(2);
    pinReuleaux(r);
    const res = solve(r.doc);
    expect(res.dof).toBe(0);
    expect(res.converged).toBe(true);
    // The geometry the count describes is a real constant-width curve.
    for (let d = 0; d < 180; d += 7.5) expect(widthAt(r, d)).toBeCloseTo(80, 3);
  });

  test("a size removes exactly one freedom", () => {
    const r = buildReuleaux();
    const bare = solve(r.doc).dof;
    sizeReuleaux(r, 80);
    expect(bare - solve(r.doc).dof).toBe(1);
  });

  test("the count holds on geometry that carries solver residue, not just on tidy numbers", () => {
    // The first cut took the rank of the solver's own forward-difference Jacobian
    // with a 1e-9 pivot tolerance. The redundant row leaves a pivot of ~7e-8 there
    // — noise, counted as independent — and whether it shows depends on the
    // numbers: the tidy 0/60/120/180 degree fixture read right, and a sketch that
    // had been sized and nudged read "2 free" where 3 were. Measured: that
    // version was wrong on 22 of these 27 states. A drawn sketch is never tidy.
    const wrong: string[] = [];
    for (const width of [80, 63.7, 41.3, 100.123, 25, 120, 55.55, 90.9, 33.3]) {
      for (const shift of [0, 3.37, -11.2]) {
        const r = buildReuleaux();
        sizeReuleaux(r, width);
        solve(r.doc);
        r.doc.dimensions = []; // keep the solved numbers, drop what pinned the size
        for (const l of r.lines) {
          l.a = { x: l.a.x + shift, y: l.a.y + shift / 3 };
          l.b = { x: l.b.x + shift, y: l.b.y + shift / 3 };
        }
        const dof = solve(r.doc).dof;
        if (dof !== 3) wrong.push(`width ${width}, shifted ${shift}: ${dof} free`);
      }
    }
    expect(wrong).toEqual([]);
  });

  test("a sketch with no redundancy counts exactly as before", () => {
    // Positive control: a horizontal line is 4 variables, 1 equation, 3 free.
    const doc = new CADDocument({ width: 200, height: 100 });
    const l = doc.add(new LineEntity({ x: 0, y: 0 }, { x: 50, y: 7 })) as LineEntity;
    doc.addConstraint(makeConstraint("horizontal", { entities: [l.id] }));
    const res = solve(doc);
    expect(res.dof).toBe(3);
    expect(res.variables - res.equations).toBe(3);
  });

  test("the same equation twice is one constraint", () => {
    const doc = new CADDocument({ width: 200, height: 100 });
    const l = doc.add(new LineEntity({ x: 0, y: 0 }, { x: 50, y: 7 })) as LineEntity;
    doc.addConstraint(makeConstraint("horizontal", { entities: [l.id] }));
    doc.addConstraint(makeConstraint("horizontal", { entities: [l.id] }));
    expect(solve(doc).dof).toBe(3);
  });
});

describe("the figure the app publishes", () => {
  function sinks() {
    const shown: number[] = [];
    const s: SolveSinks = {
      publishEntityStatus: () => {},
      publishSolveStatus: (res) => {
        if (res) shown.push(res.dof);
      },
      publishPatternStaleness: () => {},
      publishDetachedDimensions: () => {},
      partsOutgrown: () => {},
      shapesStranded: () => {},
      partProblems: () => {},
      requestRender: () => {},
      pushHistory: () => {},
    };
    return { s, shown };
  }

  test("SolveCoordinator.dof is the rank-based count tools read", () => {
    const { doc } = buildReuleaux();
    const c = new SolveCoordinator(doc, sinks().s);
    c.run();
    expect(c.dof).toBe(3);
  });

  test("a drag publishes the last committed count, not its own cheaper one", () => {
    const r = buildReuleaux();
    const { s, shown } = sinks();
    const c = new SolveCoordinator(r.doc, s);
    c.run();
    const committed = shown[shown.length - 1];
    expect(committed).toBe(3);

    c.run(new Map([[`${r.lines[0].id}:a`, { x: 101, y: 100 }]]));
    expect(shown[shown.length - 1], "mid-drag figure must not jump to the equation count").toBe(committed);
  });
});
