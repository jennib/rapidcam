/**
 * PolyBezierEntity — the entity built on the geometry, and what it promises the
 * rest of the app (#248).
 *
 * `test/polyBezierGeometry.test.ts` tests the module underneath. This file
 * tests the three things only the ENTITY can get wrong:
 *
 *  1. Smoothness survives the entity API. The invariant lives in `setPoint`,
 *     which is what a drag, the solver and a paste all write through — so a
 *     handle moved by any of them must turn its partner without the caller
 *     knowing anything about it.
 *  2. The three point lists mean different things. Knots are solver DOFs and
 *     constrainable; handles are draggable and NEITHER. Collapsing that
 *     distinction is how you get a constraint that looks attached and never
 *     resolves — or a solver whose Jacobian is built from variables that move
 *     each other.
 *  3. It round-trips. A variable-length array payload is a first for this
 *     format, and `File → Open` does not schema-check it.
 */

import { describe, expect, it } from "vitest";
import { CADDocument, ORIGIN_ENTITY_ID } from "../src/model/document";
import { makeDimension } from "../src/model/dimensions";
import { computeSourceSnapshot } from "../src/model/patterns";
import { solve } from "../src/solver/solver";
import { LineEntity, PolyBezierEntity } from "../src/model/entities";
import { bezierNode, handleKey, nodeKey, type BezierNode } from "../src/model/polyBezier";

/** A two-node S with both handles pulled out horizontally, node "a" smooth. */
function chain(closed = false): PolyBezierEntity {
  const a = bezierNode("a", { x: 0, y: 0 }, true);
  const b = bezierNode("b", { x: 100, y: 0 }, true);
  a.outH = { x: 30, y: 40 };
  a.inH = { x: -30, y: -40 };
  b.inH = { x: 70, y: -40 };
  b.outH = { x: 130, y: 40 };
  return new PolyBezierEntity([a, b], closed);
}

/** Angle of `h` seen from `p`, for collinearity checks. */
const bearing = (p: { x: number; y: number }, h: { x: number; y: number }) =>
  Math.atan2(h.y - p.y, h.x - p.x);

describe("the entity copies its nodes rather than aliasing them", () => {
  it("does not let the caller's array keep editing the entity", () => {
    // The pen tool builds nodes and hands them over, then clears its own list.
    // Aliasing would let a cancelled gesture keep re-shaping a committed curve.
    const src: BezierNode[] = [bezierNode("a", { x: 0, y: 0 }), bezierNode("b", { x: 10, y: 0 })];
    const e = new PolyBezierEntity(src, false);
    src[0].pos.x = 999;
    src[0].smooth = false;
    expect(e.nodes[0].pos.x).toBe(0);
  });

  it("carries every node through duplicate, which copy/paste uses", () => {
    const e = chain(true);
    const c = e.duplicate();
    expect(c.closed).toBe(true);
    expect(c.nodes.map((n) => n.id)).toEqual(["a", "b"]);
    expect(c.nodes[0].outH).toEqual({ x: 30, y: 40 });
    expect(c.nodes[0].smooth).toBe(true);
    c.nodes[0].pos.x = 42;
    expect(e.nodes[0].pos.x, "the duplicate shares nodes with its original").toBe(0);
  });
});

describe("smoothness holds through setPoint, whoever writes", () => {
  it("turns the opposite handle when one is moved on a smooth node", () => {
    const e = chain();
    e.setPoint(handleKey("a", "out"), { x: 0, y: 50 }); // swing the out-handle north
    const n = e.nodes[0];
    const d = Math.abs(Math.abs(bearing(n.pos, n.inH) - bearing(n.pos, n.outH)) - Math.PI);
    expect(d).toBeLessThan(1e-9);
  });

  it("leaves a CORNER node's other handle exactly where it was", () => {
    const e = chain();
    e.nodes[0].smooth = false;
    const before = { ...e.nodes[0].inH };
    e.setPoint(handleKey("a", "out"), { x: 0, y: 50 });
    expect(e.nodes[0].inH).toEqual(before);
  });

  it("moves a knot WITH its handles, so the tangents at it are unchanged", () => {
    // Not "the curve translates" — moving one end of a segment necessarily
    // re-shapes it, and a first draft of this test asserted otherwise and
    // failed for the right reason. What must hold is that the handles travel
    // with the knot, so the curve still LEAVES it in the same direction at the
    // same strength: the alternative is a knot drag that flattens the curve as
    // it goes, because the handles stay behind.
    const e = chain();
    const rel = (n: (typeof e.nodes)[number]) => ({
      inD: { x: n.inH.x - n.pos.x, y: n.inH.y - n.pos.y },
      outD: { x: n.outH.x - n.pos.x, y: n.outH.y - n.pos.y },
    });
    const before = rel(e.nodes[0]);
    e.setPoint(nodeKey("a"), { x: 10, y: 5 });
    expect(e.nodes[0].outH).toEqual({ x: 40, y: 45 });
    expect(e.nodes[0].inH).toEqual({ x: -20, y: -35 });
    expect(rel(e.nodes[0])).toEqual(before);
    // The far knot did NOT come along — only the one that was grabbed.
    expect(e.nodes[1].pos).toEqual({ x: 100, y: 0 });
  });

  it("ignores a key that names no node of this entity", () => {
    // A stale PointRef from a deleted node, or a polyline's `v3`, must not
    // land on some node by accident.
    const e = chain();
    const before = JSON.stringify(e.nodes);
    e.setPoint("v3", { x: 7, y: 7 });
    e.setPoint(nodeKey("nope"), { x: 7, y: 7 });
    expect(JSON.stringify(e.nodes)).toBe(before);
  });
});

describe("the three point lists say three different things", () => {
  it("offers the knots as solver DOFs and the handles as neither", () => {
    const e = chain();
    expect(e.dofPoints().map((p) => p.key)).toEqual([nodeKey("a"), nodeKey("b")]);
    expect(e.dragOnlyPoints().map((p) => p.key)).toEqual([
      handleKey("a", "in"),
      handleKey("a", "out"),
      handleKey("b", "in"),
      handleKey("b", "out"),
    ]);
  });

  it("keeps handles OUT of pickablePoints, so nothing can constrain one", () => {
    // Ctrl+click point selection and the dimension tool both read
    // pickablePoints. A constraint anchored to a handle would name a point the
    // solver has no variable for: it would look attached and never resolve.
    const e = chain();
    const pickable = e.pickablePoints().map((p) => p.key);
    expect(pickable).toEqual([nodeKey("a"), nodeKey("b")]);
    for (const k of pickable) expect(k.endsWith(".in") || k.endsWith(".out")).toBe(false);
  });

  it("reports each handle at the position getPoint gives for it", () => {
    // The drag reads a position from one list and writes through getPoint /
    // setPoint; a mismatch makes the grip jump on the first pixel of a drag.
    const e = chain();
    for (const p of [...e.dofPoints(), ...e.dragOnlyPoints()]) {
      expect(e.getPoint(p.key)).toEqual(p.pos);
    }
  });

  it("snaps at knots and segment midpoints, never at a handle", () => {
    const e = chain();
    const snaps = e.snapPoints();
    expect(snaps.filter((s) => s.kind === "vertex")).toHaveLength(2);
    expect(snaps.filter((s) => s.kind === "midpoint")).toHaveLength(1);
    // Both handles are well off the curve (y = ±40 at the control points, and a
    // cubic never reaches them), so none of the snap points can be one.
    for (const s of snaps) {
      for (const n of e.nodes) {
        expect(Math.hypot(s.pos.x - n.outH.x, s.pos.y - n.outH.y)).toBeGreaterThan(1e-6);
      }
    }
  });
});

describe("inside a rigid block", () => {
  it("turns its handles with the block, not just its knots", () => {
    // A rigid body carries ALL of its geometry. `blockModel` captured and
    // reprojected `dofPoints` only, and a polybezier's handles are not among
    // them — so each knot landed in the right rotated place while `setPoint`
    // merely TRANSLATED its handles along, leaving the curve in position with
    // its bulges pointing the way they did before the block turned.
    //
    // `BezierEntity` never had this problem because its p1/p2 ARE dofPoints,
    // which is exactly why the new list needed finding rather than assuming.
    const doc = new CADDocument({ width: 400, height: 400 }, "mm");
    const a = bezierNode("a", { x: 0, y: 0 }, true);
    const b = bezierNode("b", { x: 40, y: 0 }, true);
    a.outH = { x: 10, y: 20 };
    a.inH = { x: -10, y: -20 };
    b.inH = { x: 30, y: 20 };
    b.outH = { x: 50, y: -20 };
    const pb = doc.add(new PolyBezierEntity([a, b], false)) as PolyBezierEntity;
    const ln = doc.add(new LineEntity({ x: 0, y: 0 }, { x: 0, y: 30 })) as LineEntity;
    doc.groups.push({
      id: "blk",
      name: "",
      entityIds: [pb.id, ln.id],
      rigid: true,
      origin: { x: 0, y: 0 },
      angle: 0,
    });

    const before = { x: 10, y: 20 }; // node a's out-handle, relative to its knot
    // Two dimensions on the OTHER member that the block can only meet by
    // turning: pin the free end of a vertical 30mm line onto the +X axis.
    doc.addDimension(
      makeDimension("horizontal", {
        points: [
          { entityId: ORIGIN_ENTITY_ID, key: "p" },
          { entityId: ln.id, key: "b" },
        ],
        value: 30,
        offset: 0,
      }),
    );
    doc.addDimension(
      makeDimension("vertical", {
        points: [
          { entityId: ORIGIN_ENTITY_ID, key: "p" },
          { entityId: ln.id, key: "b" },
        ],
        value: 0,
        offset: 0,
      }),
    );
    expect(solve(doc).converged).toBe(true);

    const turned = doc.groups[0].angle ?? 0;
    expect(Math.abs(turned), "the block never turned, so this proves nothing").toBeGreaterThan(
      0.02,
    );

    const n = pb.nodes[0];
    const rel = { x: n.outH.x - n.pos.x, y: n.outH.y - n.pos.y };
    const want = {
      x: before.x * Math.cos(turned) - before.y * Math.sin(turned),
      y: before.x * Math.sin(turned) + before.y * Math.cos(turned),
    };
    expect(rel.x).toBeCloseTo(want.x, 3);
    expect(rel.y).toBeCloseTo(want.y, 3);
    // Length is preserved either way, so it is the DIRECTION that is the test —
    // asserted above — and this only guards against a handle being dropped.
    expect(Math.hypot(rel.x, rel.y)).toBeCloseTo(Math.hypot(before.x, before.y), 3);
  });
});

describe("as a pattern source", () => {
  it("is stale when a HANDLE moves, not only when a knot does", () => {
    // `computeSourceSnapshot` hashes the source's points to decide whether the
    // copies are out of date. It read `dofPoints` only — so re-shaping a curve
    // by dragging a handle, which moves no knot at all, left every copy showing
    // the old shape with nothing saying the pattern was stale.
    const e = chain();
    const entities = [e];
    const base = computeSourceSnapshot(entities, [e.id]);

    // A control first: moving a KNOT must change the hash. If it did not, the
    // handle assertion below would be measuring a broken hash, not a fixed one.
    const moved = e.duplicate();
    moved.setPoint(nodeKey("a"), { x: 5, y: 5 });
    expect(computeSourceSnapshot([moved], [moved.id])).not.toBe(
      computeSourceSnapshot([e.duplicate()], [e.id]),
    );

    e.setPoint(handleKey("a", "out"), { x: 10, y: 70 });
    expect(computeSourceSnapshot(entities, [e.id])).not.toBe(base);
  });
});

describe("persistence", () => {
  it("round-trips nodes, handles, smoothness and the closed flag", () => {
    const doc = new CADDocument({ width: 200, height: 200 });
    const e = chain(true);
    e.nodes[1].smooth = false;
    doc.add(e);

    const back = new CADDocument({ width: 10, height: 10 });
    back.restore(doc.snapshot());
    const pb = back.entities.find((x): x is PolyBezierEntity => x instanceof PolyBezierEntity);
    expect(pb).toBeTruthy();
    expect(pb!.closed).toBe(true);
    expect(pb!.nodes.map((n) => n.id)).toEqual(["a", "b"]);
    expect(pb!.nodes[0].outH).toEqual({ x: 30, y: 40 });
    expect(pb!.nodes[1].inH).toEqual({ x: 70, y: -40 });
    expect(pb!.nodes.map((n) => n.smooth)).toEqual([true, false]);
  });

  it("omits `closed` on an open chain, so the common case stays compact", () => {
    const doc = new CADDocument({ width: 200, height: 200 });
    doc.add(chain(false));
    const snap = doc.snapshot().entities.find((s) => s.type === "polybezier") as object;
    expect("closed" in snap).toBe(false);
  });

  it("survives a file whose nodes are missing, junk, or short a handle", () => {
    // File → Open does not schema-check. A NaN here reaches the solver and
    // takes the whole document with it, silently — the unreadable-dimension
    // story. Each of these must load as something visibly wrong instead.
    const doc = new CADDocument({ width: 200, height: 200 });
    doc.add(chain());
    const snap = doc.snapshot();
    const ent = snap.entities.find((s) => s.type === "polybezier") as unknown as Record<
      string,
      unknown
    >;

    const load = (nodes: unknown): PolyBezierEntity | undefined => {
      ent.nodes = nodes;
      const back = new CADDocument({ width: 10, height: 10 });
      back.restore(structuredClone(snap));
      return back.entities.find((x): x is PolyBezierEntity => x instanceof PolyBezierEntity);
    };

    expect(load("not an array")!.nodes).toHaveLength(0);
    expect(
      load([
        { id: "a", pos: { x: 1, y: 2 } },
        { id: "b", pos: { x: 9, y: 9 } },
      ])!.nodes[0].outH,
    ).toEqual({ x: 1, y: 2 }); // a missing handle falls back to its knot
    expect(load([{ id: "a", pos: { x: 0, y: 0 } }, { pos: { x: 1, y: 1 } }])!.nodes).toHaveLength(
      1,
    );

    // On the handles the segment actually USES. A first draft put the NaN on
    // the first node's IN handle, which an open two-node chain never reads —
    // so the test passed with the guard deleted. Segment 0 is
    // a.pos -> a.outH -> b.inH -> b.pos, and both of those carry one here.
    const nan = load([
      { id: "a", pos: { x: 0, y: 0 }, inH: { x: -5, y: 0 }, outH: { x: Number.NaN, y: 0 } },
      {
        id: "b",
        pos: { x: 10, y: 0 },
        inH: { x: 8, y: Number.POSITIVE_INFINITY },
        outH: { x: 12, y: 0 },
      },
    ]);
    const pts = nan!.outlinePoints(0.05);
    expect(pts.length).toBeGreaterThan(0);
    expect(pts.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y))).toBe(true);
    // A node whose KNOT is unreadable is dropped outright — there is no
    // sensible fallback for a position, and bounds() would go NaN with it.
    const badPos = load([
      { id: "a", pos: { x: Number.NaN, y: 0 } },
      { id: "b", pos: { x: 10, y: 0 } },
    ]);
    expect(badPos!.nodes).toHaveLength(1);
    const bb = badPos!.bounds();
    expect(Number.isFinite(bb.min.x) && Number.isFinite(bb.max.y)).toBe(true);
  });
});
