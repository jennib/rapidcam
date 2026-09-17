/**
 * A body snap must HOLD the point on the body, not merely drop it there.
 *
 * The curve snaps (#240, PR #250) landed without this, and that was worse than
 * it sounds. Before them a circle's rim did not snap at all, so a point near it
 * looked loose — because it was. Snapping without constraining put the point
 * *exactly* on the rim, with a marker, attached to nothing: "the position was a
 * coincidence of numbers, so the first edit left it behind — the drawing looked
 * parametric and was not", which is the user report behind
 * `test/snapAutoConstrain.test.ts`.
 *
 * The constraint is chosen from the ENTITY, not from the snap kind, so the same
 * rule covers the crossing path and the body path and there is one answer to
 * "what holds a point on this thing".
 */

import { describe, expect, it } from "vitest";
import { CADDocument } from "../src/model/document";
import {
  ArcEntity,
  BezierEntity,
  CircleEntity,
  LineEntity,
  PolylineEntity,
  RectEntity,
} from "../src/model/entities";
import { constraintsForSnap } from "../src/tools/lineTool";
import { SnapEngine } from "../src/input/snapping";
import { Viewport } from "../src/view/viewport";
import { resolveLineGeom } from "../src/model/constraints";
import { solve } from "../src/solver/solver";

function rig() {
  const doc = new CADDocument({ width: 400, height: 400 });
  doc.stockRect = null;
  const view = new Viewport();
  view.scale = 4; // see test/onCurveSnap.test.ts — at scale 1 the band is 10mm
  view.width = 1200;
  view.height = 900;
  const snapEngine = new SnapEngine();
  snapEngine.gridEnabled = false;
  // A partial ToolContext — `doc` is all constraintsForSnap touches.
  const ctx: any = { doc };
  const at = (p: { x: number; y: number }) =>
    snapEngine.resolve(view.worldToScreen(p), view, doc).snap;
  return { doc, ctx, at };
}

/** The constraints `autoJoin` would add for a body snap at `p`. */
function constraintsAt(
  rigged: ReturnType<typeof rig>,
  p: { x: number; y: number },
  newId: string,
): { kind: string | undefined; types: string[]; targets: (string | undefined)[] } {
  const snap = rigged.at(p);
  const cons = constraintsForSnap(rigged.ctx, newId, "b", snap);
  return {
    kind: snap?.kind,
    types: cons.map((c) => c.type),
    targets: cons.map((c) => c.entities[0]),
  };
}

describe("a body snap constrains the point to the body", () => {
  it("holds a point on a circle's rim", () => {
    const r = rig();
    const c = r.doc.add(new CircleEntity({ x: 100, y: 100 }, 50));
    const line = r.doc.add(new LineEntity({ x: 250, y: 250 }, { x: 0, y: 0 }));
    const a = Math.PI / 6; // no quadrant here
    const got = constraintsAt(r, { x: 100 + 50 * Math.cos(a), y: 100 + 50 * Math.sin(a) }, line.id);

    expect(got.kind).toBe("nearest");
    expect(got.types).toEqual(["pointOnCircle"]);
    expect(got.targets).toEqual([c.id]);
  });

  it("holds a point on an arc's rim", () => {
    const r = rig();
    const arc = r.doc.add(new ArcEntity({ x: 100, y: 100 }, 50, 0, Math.PI / 2));
    const line = r.doc.add(new LineEntity({ x: 250, y: 250 }, { x: 0, y: 0 }));
    const a = (20 * Math.PI) / 180; // inside the sweep, off the midpoint
    const got = constraintsAt(r, { x: 100 + 50 * Math.cos(a), y: 100 + 50 * Math.sin(a) }, line.id);

    expect(got.kind).toBe("nearest");
    expect(got.types).toEqual(["pointOnArc"]);
    expect(got.targets).toEqual([arc.id]);
  });

  it("still holds a point on a polyline segment, keyed so it resolves", () => {
    const r = rig();
    const pl = r.doc.add(
      new PolylineEntity(
        [
          { x: 0, y: 200 },
          { x: 100, y: 200 },
          { x: 100, y: 260 },
        ],
        false,
      ),
    );
    const line = r.doc.add(new LineEntity({ x: 250, y: 20 }, { x: 0, y: 0 }));
    const got = constraintsAt(r, { x: 25, y: 200 }, line.id);

    expect(got.kind).toBe("pointOnLine");
    expect(got.types).toEqual(["pointOnLine"]);
    expect(got.targets).toEqual([`${pl.id}#${pl.vertexIds[0]}`]);

    // and the target is not merely well-formed — it resolves.
    const geo = (id: string) => r.doc.entities.find((e) => e.id === id);
    expect(resolveLineGeom(geo, got.targets[0] as string)).not.toBeNull();
  });

  it("still holds a point on a rectangle edge", () => {
    const r = rig();
    const rect = r.doc.add(new RectEntity({ x: 200, y: 0 }, { x: 300, y: 80 }));
    const line = r.doc.add(new LineEntity({ x: 250, y: 250 }, { x: 0, y: 0 }));
    const got = constraintsAt(r, { x: 225, y: 0 }, line.id);

    expect(got.types).toEqual(["pointOnLine"]);
    expect(got.targets).toEqual([`${rect.id}#mid_b`]);
  });

  it("gives a bezier nothing, because no constraint can hold a point on one", () => {
    const r = rig();
    r.doc.add(
      new BezierEntity({ x: 0, y: 0 }, { x: 20, y: 40 }, { x: 60, y: 40 }, { x: 80, y: 0 }),
    );
    const line = r.doc.add(new LineEntity({ x: 250, y: 250 }, { x: 0, y: 0 }));
    const got = constraintsAt(r, { x: 40, y: 30 }, line.id);

    // The snap still works — it just cannot promise to hold it. An inert
    // constraint would be worse: it reads as holding the point while holding
    // nothing, which is the failure a bare rectangle id used to cause.
    expect(got.kind).toBe("nearest");
    expect(got.types).toEqual([]);
  });
});

describe("the constraint actually survives an edit", () => {
  it("carries the endpoint when the circle it sits on moves", () => {
    // The whole point. A `pointOnCircle` that the solver ignores would satisfy
    // every assertion above and still leave the drawing non-parametric.
    const r = rig();
    const c = r.doc.add(new CircleEntity({ x: 100, y: 100 }, 50));
    const line = r.doc.add(new LineEntity({ x: 250, y: 250 }, { x: 0, y: 0 }));
    const a = Math.PI / 6;
    const onRim = { x: 100 + 50 * Math.cos(a), y: 100 + 50 * Math.sin(a) };

    // Resolve the snap BEFORE moving the endpoint there, which is the order a
    // tool works in: the cursor is snapped, then the geometry is built. Doing
    // it the other way puts the line's own endpoint `b` on the rim first, so
    // the engine finds that exact point and returns `endpoint` — and `autoJoin`
    // then builds a `coincident` of the line to itself. Three fixtures in this
    // change failed this way; a probe must sit clear of every exact point.
    const snap = r.at(onRim);
    line.b = { ...onRim };

    for (const con of constraintsForSnap(r.ctx, line.id, "b", snap)) {
      r.doc.addConstraint(con);
    }
    expect(r.doc.constraints.map((x) => x.type)).toEqual(["pointOnCircle"]);

    // Move the circle out from under the point and let the solver settle.
    c.center = { x: 160, y: 140 };
    solve(r.doc);

    const d = Math.hypot(line.b.x - c.center.x, line.b.y - c.center.y);
    expect(d, "the endpoint should still be on the rim after the circle moved").toBeCloseTo(
      c.radius,
      3,
    );
  });
});
