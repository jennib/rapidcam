/**
 * Joining curves (#join-curves) — two curve runs become ONE chain without
 * flattening a cubic into a polyline, and the knot anchors follow onto it.
 *
 * The two invariants worth holding: (1) a curve joined with anything stays a
 * curve, and each segment's control points survive exactly; (2) an arc or
 * circle is refused rather than approximated, because flattening one would be a
 * silent shape change.
 */
import { describe, expect, it } from "vitest";
import { CADDocument, docGeo } from "../src/model/document";
import { ArcEntity, BezierEntity, LineEntity, PolyBezierEntity, type PolylineEntity } from "../src/model/entities";
import { bezierNode, nodeKey } from "../src/model/polyBezier";
import { joinSelected } from "../src/tools/joinCommand";
import { dimensionMeasure, type Dimension } from "../src/model/dimensions";
import type { Vec2 } from "../src/core/vec2";
const P = (x: number, y: number): Vec2 => ({ x, y });

const widthDim = (refs: [string, string][], value = 60): Dimension => ({
  id: "d1",
  type: "horizontal",
  points: refs.map(([entityId, key]) => ({ entityId, key })),
  entities: [],
  value,
  driving: false,
  offset: -12,
});

const measure = (doc: CADDocument) =>
  doc.dimensions[0] ? dimensionMeasure(doc.dimensions[0], docGeo(doc)) : null;

/** A single upward-bowing segment, added to `doc`. Both ends use ids "a"/"b". */
function curve(doc: CADDocument, from: Vec2, to: Vec2): PolyBezierEntity {
  const a = bezierNode("a", from, false);
  const b = bezierNode("b", to, false);
  const mx = (from.x + to.x) / 2;
  a.outH = { x: mx, y: from.y - 20 };
  b.inH = { x: mx, y: to.y - 20 };
  return doc.add(new PolyBezierEntity([a, b], false)) as PolyBezierEntity;
}

describe("joining curves", () => {
  it("joins two curves into one chain, keeping each segment's control points", () => {
    const doc = new CADDocument({ width: 400, height: 300 });
    const A = curve(doc, { x: 0, y: 0 }, { x: 60, y: 0 });
    const B = curve(doc, { x: 60, y: 0 }, { x: 120, y: 40 });
    A.selected = B.selected = true;

    expect(joinSelected(doc).why).toBeNull();
    const pbs = doc.entities.filter((e): e is PolyBezierEntity => e instanceof PolyBezierEntity);
    expect(pbs).toHaveLength(1);
    expect(pbs[0].closed).toBe(false);
    expect(pbs[0].nodes).toHaveLength(3);
    // Both pieces called their nodes "a"/"b"; the merge must not alias them.
    expect(new Set(pbs[0].nodes.map((n) => n.id)).size).toBe(3);
    expect(pbs[0].segment(0)).toEqual(A.segment(0));
    expect(pbs[0].segment(1)).toEqual(B.segment(0));
  });

  it("keeps the bend of curves drawn with the Bezier tool, whichever way they run", () => {
    for (const turned of [false, true]) {
      const doc = new CADDocument({ width: 400, height: 300 });
      const A = doc.add(new BezierEntity(P(0, 0), P(10, 30), P(50, 30), P(60, 0)));
      const B = turned
        ? new BezierEntity(P(120, 40), P(110, 70), P(70, -20), P(60, 0))
        : new BezierEntity(P(60, 0), P(70, -20), P(110, 70), P(120, 40));
      doc.add(B);
      A.selected = B.selected = true;
      expect(joinSelected(doc).why).toBeNull();
      const pb = doc.entities.find((e): e is PolyBezierEntity => e instanceof PolyBezierEntity)!;
      expect(pb.segment(0)).toEqual([P(0, 0), P(10, 30), P(50, 30), P(60, 0)]);
      expect(pb.segment(1)).toEqual([P(60, 0), P(70, -20), P(110, 70), P(120, 40)]);
    }
  });

  it("keeps the bend of the curve that closes the shape", () => {
    const doc = new CADDocument({ width: 400, height: 300 });
    const A = curve(doc, { x: 0, y: 0 }, { x: 60, y: 0 });
    const B = curve(doc, { x: 60, y: 0 }, { x: 0, y: 0 });
    B.nodes[0].outH = { x: 50, y: 40 };
    B.nodes[1].inH = { x: 10, y: 40 };
    A.selected = B.selected = true;
    expect(joinSelected(doc).why).toBeNull();
    const pb = doc.entities.find((e): e is PolyBezierEntity => e instanceof PolyBezierEntity)!;
    expect(pb.closed).toBe(true);
    expect(pb.nodes).toHaveLength(2);
    expect(pb.segment(0)).toEqual(A.segment(0));
    expect(pb.segment(1)).toEqual(B.segment(0));
  });

  it("carries a line onto a curve as a straight run", () => {
    const doc = new CADDocument({ width: 400, height: 300 });
    const A = curve(doc, { x: 0, y: 0 }, { x: 60, y: 0 });
    const L = doc.add(new LineEntity({ x: 60, y: 0 }, { x: 120, y: 0 })) as LineEntity;
    A.selected = L.selected = true;

    expect(joinSelected(doc).why).toBeNull();
    const pb = doc.entities.find((e): e is PolyBezierEntity => e instanceof PolyBezierEntity)!;
    expect(pb.nodes).toHaveLength(3);
    const seg = pb.segment(1)!;
    expect(seg[0]).toEqual({ x: 60, y: 0 });
    expect(seg[3]).toEqual({ x: 120, y: 0 });
    // A straight run is a degenerate cubic: both handles on their knots.
    expect(seg[1]).toEqual(seg[0]);
    expect(seg[2]).toEqual(seg[3]);
  });

  it("refuses an arc rather than flattening it into a curve", () => {
    const doc = new CADDocument({ width: 400, height: 300 });
    const A = curve(doc, { x: 0, y: 0 }, { x: 60, y: 0 });
    const arc = doc.add(new ArcEntity({ x: 90, y: 0 }, 30, 0, Math.PI)) as ArcEntity;
    A.selected = arc.selected = true;

    const out = joinSelected(doc);
    expect(out.joined).toBe(0);
    expect(out.why).toMatch(/arc or circle/i);
  });

  it("carries a knot dimension onto the joined chain", () => {
    const doc = new CADDocument({ width: 400, height: 300 });
    const a = bezierNode("a", { x: 0, y: 0 }, false);
    const b = bezierNode("b", { x: 60, y: 0 }, false);
    a.outH = { x: 30, y: -20 };
    b.inH = { x: 30, y: -20 };
    const A = doc.add(new PolyBezierEntity([a, b], false)) as PolyBezierEntity;
    const L = doc.add(new LineEntity({ x: 60, y: 0 }, { x: 120, y: 0 })) as LineEntity;
    doc.dimensions.push(
      widthDim([
        [A.id, nodeKey("a")],
        [A.id, nodeKey("b")],
      ]),
    );
    expect(measure(doc), "control: 60 before the join").toBe(60);
    A.selected = L.selected = true;

    expect(joinSelected(doc).why).toBeNull();
    expect(doc.dimensions).toHaveLength(1);
    expect(measure(doc), "and it still measures the same span").toBe(60);
  });
});

describe("a closed outline with a loose line at its corner", () => {
  it.each([false, true])("closes, and leaves the line alone (curved: %s)", (curved) => {
    const doc = new CADDocument({ width: 400, height: 300 });
    const c = [P(0, 0), P(50, 0), P(50, 50), P(0, 50)];
    c.forEach((p, i) => {
      const q = c[(i + 1) % 4];
      doc.add(curved && i === 0 ? new BezierEntity(p, P(10, -9), P(40, -9), q) : new LineEntity(p, q));
    });
    const loose = doc.add(new LineEntity(P(0, 0), P(-40, -40)));
    for (const e of doc.entities) e.selected = true;
    joinSelected(doc);
    const [outline] = doc.entities.filter((e) => e.type !== "point" && e !== loose);
    expect((outline as PolylineEntity | PolyBezierEntity).closed).toBe(true);
    expect(doc.entities).toContain(loose);
  });
});
