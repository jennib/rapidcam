/**
 * Characterization tests for Join, written BEFORE changing it.
 *
 * Join had no tests of any kind. These pin the behaviour as it stands — not as
 * it ought to be — so that adding a refusal message is provably a change to
 * what Join SAYS and not to what it DOES.
 */
import { describe, expect, it } from "vitest";
import { CADDocument } from "../src/model/document";
import { ArcEntity, CircleEntity, LineEntity, PolylineEntity } from "../src/model/entities";
import { joinSelected } from "../src/tools/joinCommand";

function doc(): CADDocument {
  return new CADDocument({ width: 200, height: 200 });
}
const polys = (d: CADDocument) =>
  d.entities.filter((e): e is PolylineEntity => e instanceof PolylineEntity);

describe("Join, as it behaves today", () => {
  it("chains two lines that share an endpoint into one open polyline", () => {
    const d = doc();
    d.add(new LineEntity({ x: 0, y: 0 }, { x: 50, y: 0 })).selected = true;
    d.add(new LineEntity({ x: 50, y: 0 }, { x: 50, y: 40 })).selected = true;

    joinSelected(d);
    expect(polys(d)).toHaveLength(1);
    expect(polys(d)[0].closed).toBe(false);
    expect(polys(d)[0].points).toHaveLength(3);
    expect(d.entities.filter((e) => e instanceof LineEntity)).toHaveLength(0);
  });

  it("closes the polyline when the chain returns to its start", () => {
    const d = doc();
    for (const [a, b] of [
      [
        { x: 0, y: 0 },
        { x: 40, y: 0 },
      ],
      [
        { x: 40, y: 0 },
        { x: 40, y: 40 },
      ],
      [
        { x: 40, y: 40 },
        { x: 0, y: 0 },
      ],
    ] as const) {
      d.add(new LineEntity(a, b)).selected = true;
    }
    joinSelected(d);
    expect(polys(d)).toHaveLength(1);
    expect(polys(d)[0].closed).toBe(true);
    // The duplicated closing point is dropped.
    expect(polys(d)[0].points).toHaveLength(3);
  });

  it("leaves lines alone when their ends do not meet", () => {
    const d = doc();
    d.add(new LineEntity({ x: 0, y: 0 }, { x: 50, y: 0 })).selected = true;
    d.add(new LineEntity({ x: 60, y: 0 }, { x: 60, y: 40 })).selected = true;

    joinSelected(d);
    expect(polys(d)).toHaveLength(0);
    expect(d.entities.filter((e) => e instanceof LineEntity)).toHaveLength(2);
  });

  it("does nothing with a selection nothing can be made of", () => {
    const d = doc();
    d.add(new CircleEntity({ x: 20, y: 20 }, 10)).selected = true;
    d.add(new CircleEntity({ x: 60, y: 20 }, 10)).selected = true;

    joinSelected(d);
    expect(polys(d)).toHaveLength(0);
    expect(d.entities.filter((e) => e instanceof CircleEntity)).toHaveLength(2);
  });

  it("takes arcs into the chain, not just lines", () => {
    const d = doc();
    d.add(new LineEntity({ x: 0, y: 0 }, { x: 50, y: 0 })).selected = true;
    d.add(new ArcEntity({ x: 50, y: 10 }, 10, -Math.PI / 2, 0)).selected = true;
    joinSelected(d);
    expect(polys(d)).toHaveLength(1);
  });

  it("carries the layer of the first segment in the chain", () => {
    const d = doc();
    const a = d.add(new LineEntity({ x: 0, y: 0 }, { x: 50, y: 0 }));
    a.layerId = "layer-0";
    a.selected = true;
    d.add(new LineEntity({ x: 50, y: 0 }, { x: 50, y: 40 })).selected = true;
    joinSelected(d);
    expect(polys(d)[0].layerId).toBe("layer-0");
  });
});

describe("Join says why it did nothing", () => {
  // The defect this shares with fillet, chamfer, extend and explode: the
  // command runs, the drawing does not change, and nothing explains it. The
  // two causes need different words because they need different fixes.
  it("blames the GAP when the geometry was joinable but apart", () => {
    const d = doc();
    d.add(new LineEntity({ x: 0, y: 0 }, { x: 50, y: 0 })).selected = true;
    d.add(new LineEntity({ x: 60, y: 0 }, { x: 60, y: 40 })).selected = true;

    const r = joinSelected(d);
    expect(r.joined).toBe(0);
    expect(r.why).toMatch(/ends don't meet/i);
  });

  it("blames the SELECTION when nothing in it has ends to chain", () => {
    const d = doc();
    d.add(new CircleEntity({ x: 20, y: 20 }, 10)).selected = true;
    d.add(new CircleEntity({ x: 60, y: 20 }, 10)).selected = true;

    expect(joinSelected(d).why).toMatch(/only lines, arcs and polylines/i);
  });

  it("asks for a selection when there isn't one", () => {
    expect(joinSelected(doc()).why).toMatch(/select two or more/i);
  });

  it("stays silent when it worked — the positive control", () => {
    const d = doc();
    d.add(new LineEntity({ x: 0, y: 0 }, { x: 50, y: 0 })).selected = true;
    d.add(new LineEntity({ x: 50, y: 0 }, { x: 50, y: 40 })).selected = true;
    const r = joinSelected(d);
    expect(r.why).toBeNull();
    expect(r.joined).toBe(1);
  });
});
