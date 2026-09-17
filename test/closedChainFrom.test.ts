import { describe, expect, it } from "vitest";
import { chainOpenCurvesIntoLoops, closedChainFrom, collectClosedLoops } from "../src/cam/loops";
import { signedArea } from "../src/cam/offset";
import { CADDocument } from "../src/model/document";
import {
  ArcEntity,
  BezierEntity,
  type Entity,
  LineEntity,
  PolylineEntity,
} from "../src/model/entities";

/**
 * `closedChainFrom` against `chainOpenCurvesIntoLoops`.
 *
 * Two walks of one idea — one builds every chain in the document, the other
 * finds the smallest ring through a single pick — and the second exists because
 * the first is quadratic and the offset tool asks on every click. Two
 * implementations of one answer is the drift hazard this codebase keeps paying
 * for, and a shape whose offset followed a different ring from the one CAM cuts
 * is the drawing-and-program-disagree failure that matters most.
 *
 * So the first block below holds them to each other on ordinary geometry:
 * wherever the whole-document walk puts an entity in a ring, the pick-walk
 * finds the same pieces and the same boundary.
 *
 * They now share one implementation of "the smallest ring through a segment",
 * asked here for one segment instead of for all of them, so the second block
 * pins the shapes that implementation has opinions about — the ones that used
 * to make a greedy walk answer nothing, or answer differently depending which
 * edge you clicked.
 */

/** The whole-document walk's answer for one entity: its ring, or null. */
function loopContaining(ents: Entity[], id: string) {
  return chainOpenCurvesIntoLoops(ents).loops.find((l) => l.ids.includes(id)) ?? null;
}

function box(doc: CADDocument, x: number, y: number, w: number, h: number): void {
  const c = [
    { x, y },
    { x: x + w, y },
    { x: x + w, y: y + h },
    { x, y: y + h },
  ];
  for (let i = 0; i < 4; i++) doc.add(new LineEntity(c[i], c[(i + 1) % 4]));
}

const CASES: Record<string, () => CADDocument> = {
  "a box of four lines": () => {
    const d = new CADDocument({ width: 400, height: 400 });
    box(d, 0, 0, 100, 60);
    return d;
  },
  "a filleted box — lines and arcs": () => {
    const d = new CADDocument({ width: 400, height: 400 });
    const r = 10;
    d.add(new LineEntity({ x: r, y: 0 }, { x: 100 - r, y: 0 }));
    d.add(new ArcEntity({ x: 100 - r, y: r }, r, -Math.PI / 2, 0));
    d.add(new LineEntity({ x: 100, y: r }, { x: 100, y: 60 - r }));
    d.add(new ArcEntity({ x: 100 - r, y: 60 - r }, r, 0, Math.PI / 2));
    d.add(new LineEntity({ x: 100 - r, y: 60 }, { x: r, y: 60 }));
    d.add(new ArcEntity({ x: r, y: 60 - r }, r, Math.PI / 2, Math.PI));
    d.add(new LineEntity({ x: 0, y: 60 - r }, { x: 0, y: r }));
    d.add(new ArcEntity({ x: r, y: r }, r, Math.PI, (3 * Math.PI) / 2));
    return d;
  },
  "two separate rings": () => {
    const d = new CADDocument({ width: 400, height: 400 });
    box(d, 0, 0, 100, 60);
    box(d, 200, 0, 50, 50);
    return d;
  },
  "a ring beside loose lines that chain to nothing": () => {
    const d = new CADDocument({ width: 400, height: 400 });
    box(d, 0, 0, 100, 60);
    for (let i = 0; i < 6; i++) d.add(new LineEntity({ x: 200, y: i * 10 }, { x: 240, y: i * 10 }));
    return d;
  },
  "an OPEN chain — three sides of a box": () => {
    const d = new CADDocument({ width: 400, height: 400 });
    d.add(new LineEntity({ x: 0, y: 0 }, { x: 100, y: 0 }));
    d.add(new LineEntity({ x: 100, y: 0 }, { x: 100, y: 60 }));
    d.add(new LineEntity({ x: 100, y: 60 }, { x: 0, y: 60 }));
    return d;
  },
  "a ring mixing a line, a bezier and an open polyline": () => {
    const d = new CADDocument({ width: 400, height: 400 });
    d.add(new LineEntity({ x: 0, y: 0 }, { x: 100, y: 0 }));
    d.add(
      new BezierEntity({ x: 100, y: 0 }, { x: 140, y: 20 }, { x: 140, y: 40 }, { x: 100, y: 60 }),
    );
    d.add(
      new PolylineEntity(
        [
          { x: 100, y: 60 },
          { x: 50, y: 80 },
          { x: 0, y: 60 },
        ],
        false,
      ),
    );
    d.add(new LineEntity({ x: 0, y: 60 }, { x: 0, y: 0 }));
    return d;
  },
  "a nested ring inside another": () => {
    const d = new CADDocument({ width: 400, height: 400 });
    box(d, 0, 0, 100, 60);
    box(d, 20, 20, 20, 20);
    return d;
  },
};

describe("closedChainFrom agrees with the whole-document walk", () => {
  for (const [name, build] of Object.entries(CASES)) {
    it(name, () => {
      const ents = build().entities;
      let checked = 0;
      let rings = 0;
      for (const e of ents) {
        const want = loopContaining(ents, e.id);
        const got = closedChainFrom(ents, e.id);
        checked++;
        if (want === null) {
          expect(got, `${name}: found a ring the whole-document walk does not`).toBeNull();
          continue;
        }
        rings++;
        expect(got, `${name}: missed the ring ${e.id} is in`).not.toBeNull();
        // Same pieces. Order and direction are each walk's own business; which
        // ENTITIES make the ring is the shared answer.
        expect([...(got as { ids: string[] }).ids].sort()).toEqual([...want.ids].sort());
        // And the same boundary, which is what the offset actually follows.
        const g = got as { verts: { x: number; y: number }[] };
        expect(Math.abs(signedArea(g.verts))).toBeCloseTo(Math.abs(signedArea(want.verts)), 6);
        expect(g.verts.length).toBe(want.verts.length);
      }
      // Positive control: this case really did exercise the comparison rather
      // than skipping every entity.
      expect(checked, "no entities were compared").toBeGreaterThan(0);
      // The __origin__ point and any non-curve entity legitimately find no
      // ring; only the ring cases below assert one was actually found.
      if (name !== "an OPEN chain — three sides of a box") {
        expect(rings, "no ring was found in a document that has one").toBeGreaterThan(0);
      } else {
        expect(rings, "an open chain must not produce a ring").toBe(0);
      }
    });
  }
});

describe("closedChainFrom on its own terms", () => {
  it("returns null for an id that is not in the document", () => {
    const d = new CADDocument({ width: 400, height: 400 });
    box(d, 0, 0, 100, 60);
    expect(closedChainFrom(d.entities, "nope")).toBeNull();
  });

  it("finds the ring through endpoints that only nearly meet", () => {
    // Chaining is by proximity, not by identity — an imported outline's corners
    // rarely land on the same float twice.
    const d = new CADDocument({ width: 400, height: 400 });
    const e = 1e-5; // inside EPS (1e-4)
    d.add(new LineEntity({ x: 0, y: 0 }, { x: 100, y: e }));
    d.add(new LineEntity({ x: 100, y: 0 }, { x: 100, y: 60 }));
    d.add(new LineEntity({ x: 100 + e, y: 60 }, { x: 0, y: 60 }));
    d.add(new LineEntity({ x: e, y: 60 - e }, { x: 0, y: 0 }));
    const got = closedChainFrom(d.entities, d.entities[1].id);
    expect(got?.ids).toHaveLength(4);
  });

  it("does not chain through a gap wider than EPS", () => {
    const d = new CADDocument({ width: 400, height: 400 });
    d.add(new LineEntity({ x: 0, y: 0 }, { x: 100, y: 0 }));
    d.add(new LineEntity({ x: 100, y: 0 }, { x: 100, y: 60 }));
    d.add(new LineEntity({ x: 100, y: 60 }, { x: 0, y: 60 }));
    d.add(new LineEntity({ x: 0, y: 60 }, { x: 0, y: 0.01 })); // 0.01mm short
    expect(closedChainFrom(d.entities, d.entities[1].id)).toBeNull();
  });
});

describe("the shapes a greedy walk could not answer", () => {
  /** A box of four lines, plus whatever else the case adds. */
  function boxDoc(): CADDocument {
    const d = new CADDocument({ width: 400, height: 400 });
    box(d, 0, 0, 100, 60);
    return d;
  }
  const lines = (d: CADDocument) => d.entities.filter((e) => e instanceof LineEntity);

  it("finds a ring with a SPUR at a corner — and so does CAM now (GH #228)", () => {
    // A box with one line touching a corner. This used to defeat the greedy
    // walk entirely: `collectClosedLoops` returned NOTHING, so the box could
    // not be region-picked or profiled at all. Both walks find it now, which is
    // the whole of #228.
    const d = boxDoc();
    d.add(new LineEntity({ x: 0, y: 0 }, { x: -40, y: -40 }));

    expect(collectClosedLoops(d.entities), "GH #228: the box CAM could not see").toHaveLength(1);
    expect(chainOpenCurvesIntoLoops(d.entities).loops).toHaveLength(1);

    // Every one of the four sides finds it — including the two at the spurred
    // corner, where the greedy walk took the spur and dead-ended, so whether
    // the tool worked depended on which edge you clicked.
    for (const e of lines(d).slice(0, 4)) {
      const got = closedChainFrom(d.entities, e.id);
      expect(got?.ids, `picking ${e.id} lost the ring`).toHaveLength(4);
    }
    // The spur itself is in no ring.
    expect(closedChainFrom(d.entities, lines(d)[4].id)).toBeNull();
  });

  it("a braced box is TWO faces, not one and not none", () => {
    // A diagonal between two corners. The greedy walk found nothing at all;
    // claiming the brace for the first face found only one of them. An interior
    // edge borders two faces, and both have to be pickable.
    const d = boxDoc();
    d.add(new LineEntity({ x: 0, y: 0 }, { x: 100, y: 60 }, "diag"));

    const loops = collectClosedLoops(d.entities);
    expect(loops).toHaveLength(2);
    expect(
      loops.every((l) => l.ids.includes("diag")),
      "both faces use the brace",
    ).toBe(true);
    // Two halves of a 100x60 box: each is half its area.
    for (const l of loops) expect(Math.abs(signedArea(l.verts))).toBeCloseTo(3000, 6);
  });

  it("gives the SAME ring from every side, not one that depends on where you clicked", () => {
    // Two boxes sharing an edge: there is a four-segment ring and an
    // eight-segment one around both. Smallest-through-the-pick answers the same
    // way every time; a depth-first walk gave 4 from some sides and 8 from
    // others.
    const d = new CADDocument({ width: 400, height: 400 });
    box(d, 0, 0, 100, 60);
    box(d, 100, 0, 100, 60);
    const sizes = new Set<number>();
    for (const e of lines(d)) {
      const got = closedChainFrom(d.entities, e.id);
      if (got) sizes.add(got.ids.length);
    }
    expect([...sizes]).toEqual([4]);
  });

  it("looks past a DUPLICATED edge instead of stopping on the shape it encloses", () => {
    // A line lying on its own twin closes on it, enclosing nothing. Stopping
    // there answered "no ring" for an edge that plainly has one, so the twin is
    // set aside and the search runs again.
    const d = boxDoc();
    const dup = d.add(new LineEntity({ x: 0, y: 0 }, { x: 100, y: 0 }, "dup"));
    expect(closedChainFrom(d.entities, dup.id)?.ids).toHaveLength(4);
    // And the duplicate does not make CAM see the same outline twice.
    expect(collectClosedLoops(d.entities)).toHaveLength(1);
  });

  it("two lines that are nothing BUT each other still enclose nothing", () => {
    // The positive control for the test above: with no third way round, a
    // zero-area pair is all there is, and null is the honest answer.
    const d = new CADDocument({ width: 400, height: 400 });
    const a = d.add(new LineEntity({ x: 0, y: 0 }, { x: 100, y: 0 }));
    d.add(new LineEntity({ x: 100, y: 0 }, { x: 0, y: 0 }));
    expect(closedChainFrom(d.entities, a.id)).toBeNull();
  });

  it("is not defeated by a junction mid-ring — an open tail off a corner", () => {
    const d = boxDoc();
    d.add(new LineEntity({ x: 100, y: 0 }, { x: 160, y: 0 }));
    d.add(new LineEntity({ x: 160, y: 0 }, { x: 160, y: 60 }));
    for (const e of lines(d).slice(0, 4))
      expect(closedChainFrom(d.entities, e.id)?.ids, `picking ${e.id}`).toHaveLength(4);
  });
});
