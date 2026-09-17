/**
 * Exploding a curve chain (#decompose) — one line per straight run, one
 * BezierEntity per curved segment, and the knot anchors follow onto the parts.
 *
 * The claim worth holding honest is exactness: the parts must trace the
 * original with no refit, because an explode that moved the curve would be a
 * silent shape change — the one thing the Explode history is about.
 */
import { describe, expect, it } from "vitest";
import { CADDocument, docGeo } from "../src/model/document";
import { BezierEntity, LineEntity, PolyBezierEntity } from "../src/model/entities";
import { bezierNode, nodeKey } from "../src/model/polyBezier";
import { explodeSelected } from "../src/tools/explodeCommand";
import { dimensionMeasure, type Dimension } from "../src/model/dimensions";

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

describe("exploding a curve chain", () => {
  it("turns a plain-click chain into one line per segment", () => {
    const doc = new CADDocument({ width: 400, height: 300 });
    const pb = doc.add(
      new PolyBezierEntity(
        [
          bezierNode("1", { x: 0, y: 0 }, false),
          bezierNode("2", { x: 50, y: 0 }, false),
          bezierNode("3", { x: 50, y: 40 }, false),
        ],
        false,
      ),
    ) as PolyBezierEntity;
    pb.selected = true;

    expect(explodeSelected(doc).why).toBeNull();
    expect(doc.entities.filter((e) => e instanceof PolyBezierEntity)).toHaveLength(0);
    const lines = doc.entities.filter((e): e is LineEntity => e instanceof LineEntity);
    expect(lines).toHaveLength(2);
  });

  it("turns a curved segment into a BezierEntity with the same control points", () => {
    const doc = new CADDocument({ width: 400, height: 300 });
    const a = bezierNode("a", { x: 0, y: 0 }, false);
    a.outH = { x: 20, y: 0 };
    const b = bezierNode("b", { x: 60, y: 0 }, false);
    b.inH = { x: 40, y: 0 };
    const pb = doc.add(new PolyBezierEntity([a, b], false)) as PolyBezierEntity;
    pb.selected = true;

    expect(explodeSelected(doc).why).toBeNull();
    const bez = doc.entities.find((e): e is BezierEntity => e instanceof BezierEntity)!;
    expect(bez.p0).toEqual({ x: 0, y: 0 });
    expect(bez.p1).toEqual({ x: 20, y: 0 });
    expect(bez.p2).toEqual({ x: 40, y: 0 });
    expect(bez.p3).toEqual({ x: 60, y: 0 });
  });

  it("the parts carry the exact control points of each segment", () => {
    // An S-curve: two curved segments. Exploding must not move a pixel, because
    // each segment is read straight off the chain rather than re-derived.
    const doc = new CADDocument({ width: 400, height: 300 });
    const n0 = bezierNode("0", { x: 0, y: 0 }, false);
    const n1 = bezierNode("1", { x: 60, y: 40 }, true);
    const n2 = bezierNode("2", { x: 120, y: 0 }, false);
    n0.outH = { x: 20, y: 0 };
    n1.inH = { x: 40, y: 40 };
    n1.outH = { x: 80, y: 40 };
    n2.inH = { x: 100, y: 0 };
    const pb = doc.add(new PolyBezierEntity([n0, n1, n2], false)) as PolyBezierEntity;
    const s0 = pb.segment(0)!;
    const s1 = pb.segment(1)!;
    pb.selected = true;

    explodeSelected(doc);

    const beziers = doc.entities.filter((e): e is BezierEntity => e instanceof BezierEntity);
    expect(beziers).toHaveLength(2);
    const segs = beziers.map((e) => [e.p0, e.p1, e.p2, e.p3]);
    expect(segs).toContainEqual(s0);
    expect(segs).toContainEqual(s1);
  });

  it("carries a knot dimension onto the parts", () => {
    const doc = new CADDocument({ width: 400, height: 300 });
    const a = bezierNode("a", { x: 0, y: 0 }, false);
    a.outH = { x: 20, y: 0 };
    const b = bezierNode("b", { x: 60, y: 0 }, false);
    b.inH = { x: 40, y: 0 };
    const pb = doc.add(new PolyBezierEntity([a, b], false)) as PolyBezierEntity;
    doc.dimensions.push(
      widthDim([
        [pb.id, nodeKey("a")],
        [pb.id, nodeKey("b")],
      ]),
    );
    expect(measure(doc), "control: 60 before the explode").toBe(60);
    pb.selected = true;

    expect(explodeSelected(doc).why).toBeNull();
    expect(doc.dimensions).toHaveLength(1);
    expect(measure(doc), "and it still measures the same span").toBe(60);
  });
});
