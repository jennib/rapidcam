/**
 * Reverse — flipping a path's traversal direction in place.
 *
 * The invariant worth holding: where the model has stable point ids (a
 * polyline's `vertexIds`, a curve's node ids), reversal must keep each id on the
 * same physical point, so constraints and dimensions follow the geometry rather
 * than being silently re-pointed. The rest — a line, an arc, a single cubic —
 * has no such ids, and reversing one swaps its named endpoints.
 */
import { describe, expect, it } from "vitest";
import { CADDocument } from "../src/model/document";
import {
  ArcEntity,
  BezierEntity,
  CircleEntity,
  LineEntity,
  PolyBezierEntity,
  PolylineEntity,
} from "../src/model/entities";
import { bezierNode } from "../src/model/polyBezier";
import { reverseSelected } from "../src/tools/reverseCommand";

describe("reverse", () => {
  it("swaps a line's endpoints", () => {
    const doc = new CADDocument({ width: 400, height: 300 });
    const l = doc.add(new LineEntity({ x: 0, y: 0 }, { x: 40, y: 0 })) as LineEntity;
    l.selected = true;
    expect(reverseSelected(doc).why).toBeNull();
    expect(l.a).toEqual({ x: 40, y: 0 });
    expect(l.b).toEqual({ x: 0, y: 0 });
  });

  it("swaps an arc's start and end angles", () => {
    const doc = new CADDocument({ width: 400, height: 300 });
    const a = doc.add(new ArcEntity({ x: 0, y: 0 }, 20, 0, Math.PI / 2)) as ArcEntity;
    a.selected = true;
    expect(reverseSelected(doc).why).toBeNull();
    expect(a.startAngle).toBeCloseTo(Math.PI / 2, 9);
    expect(a.endAngle).toBeCloseTo(0, 9);
  });

  it("swaps a single cubic's control points", () => {
    const doc = new CADDocument({ width: 400, height: 300 });
    const b = doc.add(
      new BezierEntity({ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 30, y: 0 }, { x: 40, y: 0 }),
    ) as BezierEntity;
    b.selected = true;
    expect(reverseSelected(doc).why).toBeNull();
    expect(b.p0).toEqual({ x: 40, y: 0 });
    expect(b.p1).toEqual({ x: 30, y: 0 });
    expect(b.p2).toEqual({ x: 10, y: 0 });
    expect(b.p3).toEqual({ x: 0, y: 0 });
  });

  it("reverses a polyline keeping each vertex on its own id", () => {
    const doc = new CADDocument({ width: 400, height: 300 });
    const pl = doc.add(
      new PolylineEntity(
        [
          { x: 0, y: 0 },
          { x: 40, y: 0 },
          { x: 40, y: 20 },
        ],
        false,
      ),
    ) as PolylineEntity;
    const before = pl.getPoint("v1"); // vertex 1 sits at (40,0)
    pl.selected = true;

    expect(reverseSelected(doc).why).toBeNull();
    expect(pl.points[0]).toEqual({ x: 40, y: 20 });
    expect(pl.points[2]).toEqual({ x: 0, y: 0 });
    // Vertex id 1 still names the SAME physical point after the flip.
    expect(pl.getPoint("v1")).toEqual(before);
  });

  it("reverses a curve without moving a pixel", () => {
    const doc = new CADDocument({ width: 400, height: 300 });
    const n0 = bezierNode("0", { x: 0, y: 0 }, false);
    const n1 = bezierNode("1", { x: 60, y: 40 }, true);
    const n2 = bezierNode("2", { x: 120, y: 0 }, false);
    n0.outH = { x: 20, y: 0 };
    n1.inH = { x: 40, y: 40 };
    n1.outH = { x: 80, y: 40 };
    n2.inH = { x: 100, y: 0 };
    const pb = doc.add(new PolyBezierEntity([n0, n1, n2], false)) as PolyBezierEntity;
    const before = pb.outlinePoints(0.02);
    pb.selected = true;

    expect(reverseSelected(doc).why).toBeNull();
    // The traversal flipped: it now starts where it used to end.
    const after = pb.outlinePoints(0.02);
    expect(after[0]).toEqual(before[before.length - 1]);
    expect(after[after.length - 1]).toEqual(before[0]);

    // And reversing again restores it exactly.
    expect(reverseSelected(doc).why).toBeNull();
    expect(pb.outlinePoints(0.02)).toEqual(before);
  });

  it("refuses when nothing selected can be reversed", () => {
    const doc = new CADDocument({ width: 400, height: 300 });
    const c = doc.add(new CircleEntity({ x: 0, y: 0 }, 10)) as CircleEntity;
    c.selected = true;
    const out = reverseSelected(doc);
    expect(out.reversed).toBe(0);
    expect(out.why).toMatch(/line, arc, curve or polyline/i);
  });
});
