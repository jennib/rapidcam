// @vitest-environment happy-dom

/**
 * A polybezier through SVG and DXF, and back (#248).
 *
 * The claim this file exists to hold honest is one the source makes in three
 * places — `model/polyBezier.ts`, `io/svgExport.ts` and the format guide:
 *
 *   **the geometry survives a round trip exactly, and so does the grouping.**
 *
 * Since #257 the GROUPING survives as well: import folds a run of `C` commands
 * back into one chain. What must NOT change is the curve itself — a chain that
 * came back as a flattened polyline, or with its handles shifted, would be a
 * different claim entirely and would make the sentence above a lie. That is
 * still what the measurements below are for.
 *
 * So this measures the SHAPE, by sampling both sides and comparing point sets.
 * Counting entities would pass while the curve was quietly re-cut; the two
 * export paths are separate code from the two importers and can each look right
 * on their own.
 */

import { describe, expect, it } from "vitest";
import { CADDocument } from "../src/model/document";
import { BezierEntity, PolyBezierEntity, type Entity } from "../src/model/entities";
import { bezierNode } from "../src/model/polyBezier";
import { exportSvg } from "../src/io/svgExport";
import { exportDxf } from "../src/io/dxfExport";
import { importSvg } from "../src/io/svgImport";
import { importDxf } from "../src/io/dxfImport";
import { distToSegment, flattenBezier } from "../src/core/geom";
import type { Vec2 } from "../src/core/vec2";

/** A three-node S with every handle pulled well clear of its knot. */
function chain(closed = false): PolyBezierEntity {
  const a = bezierNode("a", { x: 20, y: 30 }, true);
  const b = bezierNode("b", { x: 90, y: 80 }, true);
  const c = bezierNode("c", { x: 160, y: 25 }, true);
  a.outH = { x: 45, y: 70 };
  a.inH = { x: -5, y: -10 };
  b.inH = { x: 60, y: 95 };
  b.outH = { x: 120, y: 65 };
  c.inH = { x: 135, y: 5 };
  c.outH = { x: 185, y: 45 };
  return new PolyBezierEntity([a, b, c], closed);
}

function docWith(e: Entity): CADDocument {
  const doc = new CADDocument({ width: 300, height: 200 });
  doc.add(e);
  return doc;
}

/**
 * Each imported entity's outline, as a list of POLYLINES.
 *
 * One list per entity, not one merged cloud: the chain arrives as several
 * entities, and joining their point lists end to end would invent a segment
 * between the end of one and the start of the next.
 */
function outlines(entities: Entity[], tol = 0.02): Vec2[][] {
  const out: Vec2[][] = [];
  for (const e of entities) {
    if (e.id === "__origin__") continue;
    // BezierEntity has NO `outlinePoints` — it is a single cubic and flattens
    // through `flattenBezier`. A first draft only looked for the method, got an
    // empty list back from an SVG import (which returns nothing BUT beziers),
    // and one of the two directions passed over zero points: a max over an
    // empty set is 0, and 0 is less than any tolerance. The non-empty check in
    // `sameCurve` is there because of this.
    if (e instanceof BezierEntity) {
      out.push(flattenBezier(e.p0, e.p1, e.p2, e.p3, tol));
      continue;
    }
    const any = e as unknown as { outlinePoints?: (t: number) => Vec2[] };
    if (typeof any.outlinePoints === "function") {
      const pts = any.outlinePoints(tol);
      if (pts.length > 1) out.push(pts);
    }
  }
  return out;
}

/**
 * Assert that `back` traces `src`'s curve, both ways, to within `tolMM`.
 *
 * Both directions, because each catches what the other cannot: imported-onto-
 * original alone passes if the import dropped a whole segment, and
 * original-onto-imported alone passes if it invented one. The emptiness checks
 * are not ceremony — see the note in `outlines`.
 */
function sameCurve(src: PolyBezierEntity, back: Entity[], tolMM: number): void {
  const there = src.outlinePoints(0.02);
  const here = outlines(back);
  expect(there.length, "the source curve flattened to nothing").toBeGreaterThan(10);
  expect(here.length, "nothing came back with any geometry on it").toBeGreaterThan(0);
  expect(here.flat().length, "the imported entities flattened to nothing").toBeGreaterThan(10);
  expect(maxDeviation(here.flat(), asLine(there))).toBeLessThan(tolMM);
  expect(maxDeviation(there, here)).toBeLessThan(tolMM);
}

/**
 * The farthest any point of `pts` sits from the nearest POLYLINE in `ref`.
 *
 * Point-to-SEGMENT, not point-to-point. A first draft measured to the nearest
 * vertex and reported 3.8mm of "error" on a DXF round trip that was actually
 * exact — the DXF importer returns a spline as a polyline at its own fixed
 * resolution, so the original curve's samples fall BETWEEN imported vertices
 * and that distance measures chord spacing, not shape.
 */
function maxDeviation(pts: Vec2[], ref: Vec2[][]): number {
  let worst = 0;
  for (const p of pts) {
    let best = Number.POSITIVE_INFINITY;
    for (const line of ref) {
      for (let i = 0; i < line.length - 1; i++) {
        best = Math.min(best, distToSegment(p, line[i], line[i + 1]));
      }
    }
    worst = Math.max(worst, best);
  }
  return worst;
}

/** The original curve as the single polyline it is, for the same measure. */
const asLine = (pts: Vec2[]): Vec2[][] => [pts];

describe("SVG", () => {
  it("writes the chain as ONE path of cubics, not a flattened polyline", () => {
    const svg = exportSvg(docWith(chain())).svg;
    const paths = [...svg.matchAll(/<path d="([^"]+)"/g)].map((m) => m[1]);
    const ours = paths.filter((d) => d.includes("C"));
    expect(ours).toHaveLength(1);
    // Two segments for three open nodes, and no line commands between them.
    expect((ours[0].match(/C/g) ?? []).length).toBe(2);
    expect(ours[0]).not.toMatch(/[Ll]\s/);
  });

  it("closes a closed chain with Z and one more cubic", () => {
    const svg = exportSvg(docWith(chain(true))).svg;
    const d = [...svg.matchAll(/<path d="([^"]+)"/g)].map((m) => m[1]).find((x) => x.includes("C"));
    expect(d).toBeTruthy();
    expect((d!.match(/C/g) ?? []).length).toBe(3);
    expect(d!.trim().endsWith("Z")).toBe(true);
  });

  it("brings the same CURVE back, to within a flattening chord", () => {
    const src = chain();
    const svg = exportSvg(docWith(src)).svg;
    const back = importSvg(svg).entities;
    expect(back.length).toBeGreaterThan(0);

    sameCurve(src, back, 0.05);
  });

  it("comes back as ONE chain — the grouping survives too (#257)", () => {
    // This used to pin the opposite, as a known limitation: import made a
    // BezierEntity per cubic, so a curve exported as one object returned as
    // several. #257 folded the run back into a chain, and the test that had
    // pinned the limitation is what said so.
    const back = importSvg(exportSvg(docWith(chain())).svg).entities;
    const drawn = back.filter((e) => e.id !== "__origin__");
    expect(drawn).toHaveLength(1);
    expect(drawn[0].type).toBe("polybezier");
    expect((drawn[0] as PolyBezierEntity).nodes).toHaveLength(3); // the knots it went out with
  });
});

describe("DXF", () => {
  it("writes one SPLINE per segment, each a clamped cubic", () => {
    const dxf = exportDxf(docWith(chain())).dxf;
    const splines = (dxf.match(/^SPLINE$/gm) ?? []).length;
    expect(splines).toBe(2);
  });

  it("brings the same CURVE back, within the importer's own tessellation", () => {
    const src = chain();
    const dxf = exportDxf(docWith(src)).dxf;
    const back = importDxf(dxf).entities;
    expect(back.length).toBeGreaterThan(0);

    // Looser than SVG on purpose and for a stated reason: the DXF importer
    // tessellates a SPLINE to a polyline at its own fixed resolution, so the
    // returned geometry is chords across the curve rather than the curve. The
    // bound is the sagitta of those chords, not slop — a real shift would be
    // whole millimetres on a curve this size.
    sameCurve(src, back, 0.6);
  });
});
