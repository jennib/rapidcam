// @vitest-environment happy-dom

import { describe, expect, it } from "vitest";
import { importSvg } from "../src/io/svgImport";
import {
  ArcEntity,
  CircleEntity,
  LineEntity,
  type PolyBezierEntity,
  PolylineEntity,
  RectEntity,
  type Entity,
} from "../src/model/entities";
import type { Vec2 } from "../src/core/vec2";
import { collectClosedLoops } from "../src/cam/loops";

/**
 * SVG `transform=` and the viewBox origin.
 *
 * Both were dropped on the floor. A real logo — 104 `<path>` elements, each
 * carrying `matrix(-1,-0,-0,1,120.62,102.30)` and not a `<g>` anywhere —
 * imported mirrored and 216 mm off in Y, and the importer said nothing: the
 * only warning it had fired on `<g transform=…>`, and this file had no groups.
 *
 * The tests below assert where geometry LANDS. A transform that is parsed and
 * then applied to the wrong space still produces plausible-looking entities,
 * so several of these compare a transformed import against the same drawing
 * imported untransformed — the mirror cases in particular, where "it moved"
 * and "it moved the right way" are easy to confuse.
 */

/** A 100×100 mm document, 1 user unit = 1 mm, so world mm = (x, 100 − y). */
function parse(body: string, root = 'width="100mm" height="100mm" viewBox="0 0 100 100"'): Entity[] {
  return importSvg(`<svg xmlns="http://www.w3.org/2000/svg" ${root}>${body}</svg>`).entities;
}

function onlyLine(ents: Entity[]): LineEntity {
  expect(ents).toHaveLength(1);
  expect(ents[0]).toBeInstanceOf(LineEntity);
  return ents[0] as LineEntity;
}

function xy(p: Vec2): [number, number] {
  return [Number(p.x.toFixed(6)), Number(p.y.toFixed(6))];
}

describe("SVG transform= on shape elements", () => {
  it("mirrors a path that carries a mirroring matrix", () => {
    // The untransformed control: the same `d`, read straight.
    const plain = onlyLine(parse(`<path d="M10,10 L30,10"/>`));
    expect(xy(plain.a)).toEqual([10, 90]);
    expect(xy(plain.b)).toEqual([30, 90]);

    // matrix(-1,0,0,1,100,0) is x ↦ 100 − x: the mirror in the file that
    // started this. Y must NOT move.
    const flipped = onlyLine(parse(`<path transform="matrix(-1,0,0,1,100,0)" d="M10,10 L30,10"/>`));
    expect(xy(flipped.a)).toEqual([90, 90]);
    expect(xy(flipped.b)).toEqual([70, 90]);
  });

  it("honours a transform on every shape, not only on <g>", () => {
    for (const body of [
      `<line transform="translate(5,0)" x1="10" y1="10" x2="30" y2="10"/>`,
      `<polyline transform="translate(5,0)" points="10,10 30,10"/>`,
      `<path transform="translate(5,0)" d="M10,10 L30,10"/>`,
    ]) {
      const ents = parse(body);
      expect(ents).toHaveLength(1);
      const b = ents[0].bounds();
      expect(xy(b.min)).toEqual([15, 90]);
      expect(xy(b.max)).toEqual([35, 90]);
    }
  });

  it("composes a group transform with the child's own", () => {
    const l = onlyLine(
      parse(`<g transform="translate(10,0)"><path transform="translate(0,5)" d="M0,0 L10,0"/></g>`),
    );
    // (0,0) → child +(0,5) → group +(10,0) → user (10,5) → world (10, 95).
    expect(xy(l.a)).toEqual([10, 95]);
    expect(xy(l.b)).toEqual([20, 95]);
  });

  it("applies the list left to right, outermost first", () => {
    // translate then rotate means the rotation happens inside the translated
    // frame: (10,0) rotates to (0,10), then shifts to (100,10).
    const l = onlyLine(parse(`<path transform="translate(100,0) rotate(90)" d="M10,0 L20,0"/>`));
    expect(xy(l.a)).toEqual([100, 90]);
    expect(xy(l.b)).toEqual([100, 80]);
  });

  it("rotates about a centre when rotate() is given one", () => {
    const l = onlyLine(parse(`<path transform="rotate(90,50,50)" d="M50,50 L60,50"/>`));
    // The centre is fixed; the arm swings to (50,60) in user space.
    expect(xy(l.a)).toEqual([50, 50]);
    expect(xy(l.b)).toEqual([50, 40]);
  });
});

describe("SVG path data under a transform", () => {
  it("turns a relative delta with the matrix, not with a scale factor", () => {
    // `l 0,10` is straight down the page. Under rotate(90) it must come out
    // horizontal. The old parser added `dy * scaleY` to the world point, which
    // kept it vertical no matter what the transform said.
    const l = onlyLine(parse(`<path transform="rotate(90)" d="M10,0 l0,10"/>`));
    expect(xy(l.a)).toEqual([0, 90]);
    expect(xy(l.b)).toEqual([-10, 90]);
  });

  it("resolves H and V in user space", () => {
    // H is an absolute user-space X. Under the mirror it must land at 100 − 30,
    // not at 30 — the old absX() multiplied by a scale that knew no transform.
    const h = onlyLine(parse(`<path transform="matrix(-1,0,0,1,100,0)" d="M10,10 H30"/>`));
    expect(xy(h.a)).toEqual([90, 90]);
    expect(xy(h.b)).toEqual([70, 90]);

    // V under the same mirror moves only in Y, and X stays where H put it.
    const v = onlyLine(parse(`<path transform="matrix(-1,0,0,1,100,0)" d="M10,10 V30"/>`));
    expect(xy(v.a)).toEqual([90, 90]);
    expect(xy(v.b)).toEqual([90, 70]);
  });

  it("closes a subpath back to the transformed start", () => {
    const ents = parse(`<path transform="translate(5,5)" d="M0,0 L10,0 L10,10 Z"/>`);
    expect(ents).toHaveLength(1);
    const poly = ents[0] as PolylineEntity;
    expect(poly).toBeInstanceOf(PolylineEntity);
    expect(poly.closed).toBe(true);
    // Three corners, not four. `closed` already joins the last point to the
    // first, so repeating the start as a fourth point is a zero-length segment,
    // which this used to assert.
    expect(poly.points.map(xy)).toEqual([
      [5, 95],
      [15, 95],
      [15, 85],
    ]);
  });

  it("does not close a polyline that is only part of its subpath", () => {
    // The Z here closes the SUBPATH — the run of Ls back to M0,0. Marking the
    // trailing run closed instead joins (30,10) to (10,10): a chord straight
    // across the shape. A logo import came in with 58 of them, one slashed
    // through every glyph that mixed a curve with a straight.
    const ents = parse(`<path d="M0,0 C5,5 5,5 10,10 L30,10 L30,0 Z"/>`);
    const polys = ents.filter((e): e is PolylineEntity => e instanceof PolylineEntity);
    expect(polys).toHaveLength(1);
    expect(polys[0].closed).toBe(false);
    // ...and it carries Z's closing leg back to the subpath start as real
    // geometry, so the contour is still closed end to end.
    expect(polys[0].points.map(xy)).toEqual([
      [10, 90],
      [30, 90],
      [30, 100],
      [0, 100],
    ]);
  });

  it("folds a run of cubics into ONE chain (#257)", () => {
    // The thing #257 is about. Three C commands used to arrive as three
    // unrelated BezierEntities: impossible to select as one object, and with
    // nothing holding the joints together when either side was edited.
    const ents = parse(
      `<path d="M0,0 C10,0 20,10 30,10 C40,10 50,20 60,20 C70,20 80,10 90,10"/>`,
    );
    const drawn = ents.filter((e) => e.id !== "__origin__");
    expect(drawn).toHaveLength(1);
    const pb = drawn[0] as PolyBezierEntity;
    expect(pb.type).toBe("polybezier");
    expect(pb.segmentCount()).toBe(3);
    expect(pb.nodes).toHaveLength(4); // knots SHARED, not four separate pairs
  });

  it("still imports a lone cubic as a plain bezier", () => {
    // A one-segment chain would be a heavier way to say the same thing, and
    // every file written before this expects a BezierEntity here.
    const ents = parse(`<path d="M0,0 C10,0 20,10 30,10"/>`);
    const drawn = ents.filter((e) => e.id !== "__origin__");
    expect(drawn).toHaveLength(1);
    expect(drawn[0].type).toBe("bezier");
  });

  it("breaks the chain where a straight segment interrupts it", () => {
    // Curves and lines cannot share an entity, so a run ends where the other
    // begins — the same discipline the polyline run has always kept.
    const ents = parse(`<path d="M0,0 C10,0 20,10 30,10 L50,10 C60,10 70,20 80,20"/>`);
    const drawn = ents.filter((e) => e.id !== "__origin__");
    expect(drawn.map((e) => e.type)).toEqual(["bezier", "line", "bezier"]);
  });

  it("marks a joint smooth only when the handles really are in line", () => {
    // An S command is collinear by definition; a C run may or may not be.
    // Calling every joint smooth would make the flag disagree with the shape.
    const smooth = parse(`<path d="M0,0 C10,0 20,10 30,10 S50,20 60,20"/>`);
    const pbS = smooth.find((e) => e.type === "polybezier") as PolyBezierEntity;
    expect(pbS.nodes[1].smooth, "an S joint came in as a corner").toBe(true);

    // A deliberate kink: the two handles either side of (30,10) point the
    // same way rather than opposite ways.
    const kinked = parse(`<path d="M0,0 C10,0 20,10 30,10 C20,30 70,20 80,20"/>`);
    const pbK = kinked.find((e) => e.type === "polybezier") as PolyBezierEntity;
    expect(pbK.nodes[1].smooth, "a kink came in as a smooth joint").toBe(false);
  });

  it("closes a subpath made only of curves, as one closed chain", () => {
    // The concern here has always been a GAP: no polyline run is pending at the
    // Z, so the closing line was once dropped outright and the contour came in
    // open. It was then fixed by appending a separate LineEntity.
    //
    // Since #257 the cubics fold into a chain, so Z closes the chain itself and
    // the closing leg is its own last segment — one closed entity instead of
    // two curves and a line. Better for the same reason the fix existed: the
    // contour is closed end to end, and now CAM gets it as a single loop rather
    // than three pieces to chain up.
    const ents = parse(`<path d="M0,0 C5,5 5,5 10,10 C20,20 20,20 30,30 Z"/>`);
    const drawn = ents.filter((e) => e.id !== "__origin__");
    expect(drawn).toHaveLength(1);
    const pb = drawn[0] as PolyBezierEntity;
    expect(pb.type).toBe("polybezier");
    expect(pb.closed, "the contour came back open").toBe(true);
    expect(pb.knotPoints().map(xy)).toEqual([
      [0, 100],
      [10, 90],
      [30, 70],
    ]);
    // The claim that matters, measured rather than inferred from the flag.
    expect(collectClosedLoops(ents), "CAM saw no closed loop").toHaveLength(1);
  });

  it("drops the return-to-start leg most exporters write before Z", () => {
    // `L0,0 Z` — the closing leg spelled out, then Z on top of it. Every path in
    // the logo that prompted this is shaped this way; keeping both leaves a
    // zero-length segment in the contour.
    const ents = parse(`<path d="M0,0 L10,0 L10,10 L0,0 Z"/>`);
    const poly = ents[0] as PolylineEntity;
    expect(poly.closed).toBe(true);
    expect(poly.points).toHaveLength(3);
  });

  it("mirrors a curve to the mirror image of the untransformed curve", () => {
    const d = "M10,20 C15,30 25,30 30,20 S45,5 50,20";
    const plain = parse(`<path d="${d}"/>`);
    const flipped = parse(`<path transform="matrix(-1,0,0,1,100,0)" d="${d}"/>`);
    expect(flipped).toHaveLength(plain.length);
    for (let i = 0; i < plain.length; i++) {
      const a = plain[i].bounds();
      const b = flipped[i].bounds();
      // X reflects about 50; Y is untouched. Comparing the pair catches a
      // transform applied to the wrong space, which still moves the geometry.
      expect(b.min.x).toBeCloseTo(100 - a.max.x, 9);
      expect(b.max.x).toBeCloseTo(100 - a.min.x, 9);
      expect(b.min.y).toBeCloseTo(a.min.y, 9);
      expect(b.max.y).toBeCloseTo(a.max.y, 9);
    }
  });
});

describe("SVG arcs under a transform", () => {
  /** The arc's own midpoint — where a wrong sweep shows up. */
  function arcMid(a: ArcEntity): Vec2 {
    const t = (a.startAngle + a.endAngle) / 2;
    return { x: a.center.x + a.radius * Math.cos(t), y: a.center.y + a.radius * Math.sin(t) };
  }

  it("keeps a mirrored circular arc an arc, and mirrors its bulge", () => {
    const d = "M10,50 A10,10 0 0 1 20,40";
    const plain = parse(`<path d="${d}"/>`);
    const flipped = parse(`<path transform="matrix(-1,0,0,1,100,0)" d="${d}"/>`);

    expect(plain).toHaveLength(1);
    expect(flipped).toHaveLength(1);
    const a = plain[0] as ArcEntity;
    const b = flipped[0] as ArcEntity;
    expect(a).toBeInstanceOf(ArcEntity);
    // A mirror is a similarity, so this must NOT degrade to a polyline.
    expect(b).toBeInstanceOf(ArcEntity);

    expect(b.radius).toBeCloseTo(a.radius, 9);
    expect(b.center.x).toBeCloseTo(100 - a.center.x, 9);
    expect(b.center.y).toBeCloseTo(a.center.y, 9);

    // The sweep is the part a sign error gets wrong: the mirrored arc must
    // bulge to the mirrored side, not to the same side.
    const ma = arcMid(a);
    const mb = arcMid(b);
    expect(mb.x).toBeCloseTo(100 - ma.x, 9);
    expect(mb.y).toBeCloseTo(ma.y, 9);
  });

  it("scales an arc's radius by a uniform scale", () => {
    const plain = parse(`<path d="M10,50 A10,10 0 0 1 20,40"/>`)[0] as ArcEntity;
    const big = parse(`<path transform="scale(2)" d="M10,50 A10,10 0 0 1 20,40"/>`)[0] as ArcEntity;
    expect(big).toBeInstanceOf(ArcEntity);
    expect(big.radius).toBeCloseTo(plain.radius * 2, 9);
  });
});

describe("SVG primitives under a transform", () => {
  it("moves and scales a circle, and keeps it a circle when mirrored", () => {
    const scaled = parse(`<circle transform="scale(2)" cx="10" cy="10" r="5"/>`)[0] as CircleEntity;
    expect(scaled).toBeInstanceOf(CircleEntity);
    expect(xy(scaled.center)).toEqual([20, 80]);
    expect(scaled.radius).toBeCloseTo(10, 9);

    const mirrored = parse(
      `<circle transform="matrix(-1,0,0,1,100,0)" cx="10" cy="10" r="5"/>`,
    )[0] as CircleEntity;
    expect(mirrored).toBeInstanceOf(CircleEntity);
    expect(xy(mirrored.center)).toEqual([90, 90]);
    expect(mirrored.radius).toBeCloseTo(5, 9);
  });

  it("approximates a circle squashed into an ellipse rather than dropping it", () => {
    const ents = parse(`<circle transform="scale(2,1)" cx="10" cy="10" r="5"/>`);
    expect(ents).toHaveLength(1);
    const poly = ents[0] as PolylineEntity;
    expect(poly).toBeInstanceOf(PolylineEntity);
    expect(poly.closed).toBe(true);
    const b = poly.bounds();
    // 10 wide in user units becomes 20 across in X and stays 10 in Y.
    expect(b.max.x - b.min.x).toBeCloseTo(20, 6);
    expect(b.max.y - b.min.y).toBeCloseTo(10, 6);
  });

  it("keeps a mirrored rect a rect, with its corners the right way round", () => {
    const r = parse(
      `<rect transform="matrix(-1,0,0,1,100,0)" x="10" y="10" width="20" height="30"/>`,
    )[0] as RectEntity;
    expect(r).toBeInstanceOf(RectEntity);
    const b = r.bounds();
    // X spans 100−30 … 100−10; Y spans 100−40 … 100−10.
    expect(xy(b.min)).toEqual([70, 60]);
    expect(xy(b.max)).toEqual([90, 90]);
  });

  it("holds a rotated rect as a polyline, since RectEntity cannot lean", () => {
    const ents = parse(`<rect transform="rotate(45)" x="0" y="0" width="10" height="10"/>`);
    expect(ents).toHaveLength(1);
    const poly = ents[0] as PolylineEntity;
    expect(poly).toBeInstanceOf(PolylineEntity);
    expect(poly.closed).toBe(true);
    expect(poly.points).toHaveLength(4);
    // A 10×10 square turned 45° spans 10√2 across, not 10 — the number that
    // proves the corners were really turned and not just relabelled.
    const b = poly.bounds();
    expect(b.max.x - b.min.x).toBeCloseTo(Math.SQRT2 * 10, 6);
  });
});

describe("viewBox origin", () => {
  it("slides a non-zero viewBox origin to the document origin", () => {
    // The whole drawing used to arrive offset by (minX, minY): invisible in the
    // `0 0 w h` viewBox every other test uses, and 216 mm out in the file that
    // prompted this one.
    const l = onlyLine(
      parse(`<path d="M20,30 L120,30"/>`, 'width="100mm" height="100mm" viewBox="20 30 100 100"'),
    );
    expect(xy(l.a)).toEqual([0, 100]);
    expect(xy(l.b)).toEqual([100, 100]);
  });

  it("handles a negative viewBox origin", () => {
    const l = onlyLine(
      parse(
        `<path d="M0,-50 L100,-50"/>`,
        'width="100mm" height="100mm" viewBox="0 -50 100 100"',
      ),
    );
    expect(xy(l.a)).toEqual([0, 100]);
    expect(xy(l.b)).toEqual([100, 100]);
  });

  it("scales the origin shift with the unit scale", () => {
    // 200 user units across 100 mm: everything, the origin shift included,
    // halves. A shift applied after the scale would land this at 40, not 20.
    const l = onlyLine(
      parse(`<path d="M80,0 L120,0"/>`, 'width="100mm" height="100mm" viewBox="40 0 200 200"'),
    );
    expect(xy(l.a)).toEqual([20, 100]);
    expect(xy(l.b)).toEqual([40, 100]);
  });
});
