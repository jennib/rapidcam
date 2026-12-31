/**
 * The solve WIRING, which used to be untestable.
 *
 * This sequence — evaluate, solve, recompute status, recompute staleness,
 * report health, publish, render — lived inside `App`, a class that needs a
 * canvas and a DOM to construct. So 1500+ green tests could not see it, and did
 * not: changing stock thickness silently failed to re-drive anything bound to
 * `stock`. These tests exist because `SolveCoordinator` can now be built with
 * plain recording functions in place of the UI.
 *
 * The drag path is the subtle one. A pinned solve must NOT commit: it is not the
 * document's real state, it happens 60× a second, and treating it as committed
 * would report transient non-convergence as a quality signal and recompute
 * pattern staleness against half-dragged geometry.
 */
import { describe, it, expect } from "vitest";
import { CADDocument } from "../src/model/document";
import { CircleEntity, LineEntity, RectEntity } from "../src/model/entities";
import { createLinearPattern } from "../src/model/patternEngine";
import { makeConstraint } from "../src/model/constraints";
import { SolveCoordinator, type SolveSinks } from "../src/shell/solveCoordinator";
import type { EntityStatusMap } from "../src/solver/solver";

/** A sinks implementation that records instead of drawing. */
function recordingSinks() {
  const calls = {
    entityStatus: [] as EntityStatusMap[],
    solveStatus: [] as { converged: boolean | null; anyUnderDefined: boolean }[],
    staleness: [] as { ids: Set<string>; count: number; blocked: number }[],
    detached: [] as number[],
    outgrown: [] as string[][][],
    stranded: [] as string[][],
    problems: [] as string[][],
    renders: 0,
    historyPushes: 0,
  };
  const sinks: SolveSinks = {
    publishEntityStatus: (s) => calls.entityStatus.push(s),
    publishSolveStatus: (res, anyUnderDefined) =>
      calls.solveStatus.push({ converged: res?.converged ?? null, anyUnderDefined }),
    publishPatternStaleness: (ids, count, blocked) => calls.staleness.push({ ids, count, blocked }),
    publishDetachedDimensions: (count) => calls.detached.push(count),
    partsOutgrown: (parts) => calls.outgrown.push(parts),
    shapesStranded: (ids) => calls.stranded.push(ids),
    partProblems: (ids) => calls.problems.push(ids),
    requestRender: () => {
      calls.renders++;
    },
    pushHistory: () => {
      calls.historyPushes++;
    },
  };
  return { sinks, calls };
}

function docWithLine(): { doc: CADDocument; lineId: string } {
  const doc = new CADDocument({ width: 200, height: 200 });
  const line = doc.add(new LineEntity({ x: 0, y: 0 }, { x: 50, y: 0 }));
  return { doc, lineId: line.id };
}

describe("SolveCoordinator — committed solves", () => {
  it("publishes status, verdict, staleness and a render", () => {
    const { doc } = docWithLine();
    const { sinks, calls } = recordingSinks();
    new SolveCoordinator(doc, sinks).run();

    expect(calls.entityStatus).toHaveLength(1);
    expect(calls.solveStatus).toHaveLength(1);
    expect(calls.staleness).toHaveLength(1);
    expect(calls.renders).toBe(1);
  });

  it("publishes the detached-dimension count, and it is zero on a healthy document", () => {
    // The control for the case below. A count that is never anything but zero
    // would pass that one on its own.
    const { doc } = docWithLine();
    const { sinks, calls } = recordingSinks();
    new SolveCoordinator(doc, sinks).run();
    expect(calls.detached).toEqual([0]);
  });

  it("publishes a detached dimension, which the solve verdict cannot express", () => {
    // A dimension naming a point its entity does not have. The solve converges
    // — the dimension contributes no residual — so this count is the only thing
    // that can tell the status bar anything is wrong. See
    // test/detachedDimensions.test.ts for how a real edit produces one.
    const { doc, lineId } = docWithLine();
    doc.dimensions.push({
      id: "d1",
      type: "horizontal",
      points: [
        { entityId: lineId, key: "a" },
        { entityId: lineId, key: "no-such-point" },
      ],
      entities: [],
      value: 50,
      driving: true,
      offset: -10,
    });
    const { sinks, calls } = recordingSinks();
    new SolveCoordinator(doc, sinks).run();

    expect(calls.detached).toEqual([1]);
    expect(calls.solveStatus[0].converged, "the solve itself is content").toBe(true);
  });

  it("reports a loose line as under-defined, so the status bar matches the blue geometry", () => {
    const { doc } = docWithLine();
    const { sinks, calls } = recordingSinks();
    new SolveCoordinator(doc, sinks).run();
    expect(calls.solveStatus[0].anyUnderDefined).toBe(true);
  });

  it("reports a fully-fixed line as NOT under-defined", () => {
    const { doc, lineId } = docWithLine();
    doc.addConstraint(makeConstraint("fixed", { entities: [lineId] }));
    const { sinks, calls } = recordingSinks();
    new SolveCoordinator(doc, sinks).run();
    // Positive control for the assertion above: if this also read `true`, the
    // under-defined check would be passing for a reason unrelated to DOF.
    expect(calls.solveStatus[0].anyUnderDefined).toBe(false);
  });

  it("exposes DOF only after a solve — Infinity before, finite after", () => {
    const { doc } = docWithLine();
    const { sinks } = recordingSinks();
    const c = new SolveCoordinator(doc, sinks);
    expect(c.dof).toBe(Infinity);
    expect(c.result).toBeNull();
    c.run();
    expect(c.dof).toBeLessThan(Infinity);
    expect(c.result).not.toBeNull();
  });
});

describe("SolveCoordinator — a drag (pinned) solve must not commit", () => {
  it("leaves the committed result and DOF untouched", () => {
    const { doc, lineId } = docWithLine();
    const { sinks } = recordingSinks();
    const c = new SolveCoordinator(doc, sinks);
    c.run();
    const committed = c.result;
    const dof = c.dof;

    c.run(new Map([[`${lineId}:a`, { x: 5, y: 5 }]]));

    expect(c.result).toBe(committed);
    expect(c.dof).toBe(dof);
  });

  it("does not recompute pattern staleness mid-drag", () => {
    const { doc, lineId } = docWithLine();
    const { sinks, calls } = recordingSinks();
    const c = new SolveCoordinator(doc, sinks);
    c.run();
    expect(calls.staleness).toHaveLength(1);

    c.run(new Map([[`${lineId}:a`, { x: 5, y: 5 }]]));
    expect(calls.staleness).toHaveLength(1); // still 1 — the drag added none
  });

  it("still publishes a verdict and renders, so the screen keeps up", () => {
    const { doc, lineId } = docWithLine();
    const { sinks, calls } = recordingSinks();
    const c = new SolveCoordinator(doc, sinks);
    c.run();

    c.run(new Map([[`${lineId}:a`, { x: 5, y: 5 }]]));
    expect(calls.solveStatus).toHaveLength(2);
    expect(calls.renders).toBe(2);
  });

  it("re-publishes the SAME status map object mid-drag, not a fresh one", () => {
    const { doc, lineId } = docWithLine();
    const { sinks, calls } = recordingSinks();
    const c = new SolveCoordinator(doc, sinks);
    c.run();
    c.run(new Map([[`${lineId}:a`, { x: 5, y: 5 }]]));
    // Identity, not equality: the design tree diffs by reference to skip work,
    // and the renderer assigns over itself. A fresh map each frame would defeat
    // both and answer against half-dragged geometry.
    expect(calls.entityStatus[1]).toBe(calls.entityStatus[0]);
  });
});

describe("SolveCoordinator — variables and regeneration", () => {
  it("a variable change re-solves and emits one document change", () => {
    const { doc } = docWithLine();
    const { sinks, calls } = recordingSinks();
    let changes = 0;
    doc.onChange(() => changes++);

    new SolveCoordinator(doc, sinks).onVariablesChanged();

    expect(calls.solveStatus.length).toBeGreaterThanOrEqual(1);
    expect(changes).toBe(1);
  });

  it("does not re-enter when a regeneration emits its own change", () => {
    const { doc } = docWithLine();
    const { sinks, calls } = recordingSinks();
    const c = new SolveCoordinator(doc, sinks);
    // Re-entrancy is the failure this guards: a regen's emitChange calling back
    // into onVariablesChanged would recurse. Drive that from the listener.
    let depth = 0;
    let maxDepth = 0;
    doc.onChange(() => {
      depth++;
      maxDepth = Math.max(maxDepth, depth);
      if (depth < 3) c.onVariablesChanged();
      depth--;
    });

    c.onVariablesChanged();
    expect(maxDepth).toBeLessThanOrEqual(3);
    expect(calls.renders).toBeGreaterThan(0);
  });

  it("regenerateStale does nothing — and opens no undo step — when nothing is stale", () => {
    const { doc } = docWithLine();
    const { sinks, calls } = recordingSinks();
    const c = new SolveCoordinator(doc, sinks);
    c.run();
    const rendersBefore = calls.renders;

    c.regenerateStale();

    expect(c.staleCount).toBe(0);
    expect(calls.historyPushes).toBe(0);
    expect(calls.renders).toBe(rendersBefore);
  });

  it.each([true,false])("keeps a linked endpoint on its master when the adjoining line is fixed=%s", fixed => {
    const doc = new CADDocument({width:200,height:200});
    const master = doc.add(new LineEntity({x:0,y:0},{x:10,y:0}));
    const pattern = createLinearPattern(doc,[master.id],{countX:2,countY:1,spacingX:30,spacingY:0});
    const copy = pattern.instanceIds[0][0];
    const line = doc.add(new LineEntity({x:40,y:0},{x:60,y:0}));
    doc.addConstraint(makeConstraint("coincident",{points:[{entityId:copy,key:"b"},{entityId:line.id,key:"a"}]}));
    if (fixed) doc.addConstraint(makeConstraint("fixed",{entities:[line.id]}));
    const c = new SolveCoordinator(doc, recordingSinks().sinks);
    master.b.x = 20;
    c.run();
    expect((doc.entities.find(e=>e.id===copy) as LineEntity).b.x).toBe(50);
    expect(line.a.x).toBeCloseTo(fixed ? 40 : 50, 4);
    expect(c.result?.converged).toBe(!fixed);
  });

  it("a committed master move refreshes copies without a second undo step", () => {
    const doc = new CADDocument({ width: 200, height: 200 });
    const src = doc.add(new LineEntity({ x: 0, y: 0 }, { x: 50, y: 0 }));
    const pat = createLinearPattern(doc, [src.id], { countX: 1, countY: 2, spacingX: 0, spacingY: 20 });
    const id = pat.instanceIds[0][0];
    src.translate({ x: 10, y: 5 });

    const { sinks, calls } = recordingSinks();
    const c = new SolveCoordinator(doc, sinks);
    c.run();

    expect(c.staleCount).toBe(0);
    expect(calls.staleness.at(-1)?.count).toBe(0);
    expect(doc.entities.find(e => e.id === id)?.bounds().min).toEqual({x: 10, y: 25});
    expect(calls.historyPushes).toBe(0);
  });
});

describe("staleness of a pattern confined to a panel", () => {
  /** A 5-wide pattern culled by a panel that only admits three copies. */
  function bounded() {
    const doc = new CADDocument({ width: 500, height: 500 });
    const src = doc.add(new CircleEntity({ x: 0, y: 0 }, 4));
    const panel = doc.add(new RectEntity({ x: -10, y: -10 }, { x: 75, y: 10 }));
    const pat = createLinearPattern(
      doc,
      [src.id],
      { countX: 5, countY: 1, spacingX: 30, spacingY: 30 },
      panel.id,
    );
    return { doc, pat, panel };
  }

  // The coordinator used to compute source-staleness with its OWN copy of the
  // hash, which did not include the boundary. So moving the panel changed what
  // the pattern should contain while the status bar said nothing was stale.
  // It now asks the engine, which is the single definition.
  it("automatically re-culls copies after a panel move", () => {
    const { doc, panel } = bounded();
    const { sinks, calls } = recordingSinks();
    const co = new SolveCoordinator(doc, sinks);

    co.run();
    expect(co.staleCount).toBe(0);

    panel.translate({ x: 40, y: 0 });
    co.run();
    expect(co.staleCount).toBe(0);
    expect(calls.staleness.at(-1)?.count).toBe(0);
    expect(doc.patterns[0].instanceKeys).toEqual(["0,2", "0,3"]);
  });

  it("counts a deleted panel as blocked, separately from stale", () => {
    const { doc, pat } = bounded();
    const { sinks, calls } = recordingSinks();
    const co = new SolveCoordinator(doc, sinks);

    co.run();
    expect(co.blockedCount).toBe(0);

    doc.remove(pat.boundaryId!);
    co.run();
    expect(co.blockedCount).toBe(1);
    expect(calls.staleness[calls.staleness.length - 1].blocked).toBe(1);
  });
});
