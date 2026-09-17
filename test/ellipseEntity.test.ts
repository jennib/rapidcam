// @vitest-environment happy-dom

/**
 * The ellipse as a real, parametric entity (#243).
 *
 * It was a 64-gon on every path in: DXF `ELLIPSE` tessellated, SVG `<ellipse>`
 * was first dropped and then approximated, and nothing could draw one at all.
 * The point of a persisted type is that Rx, Ry and the angle stay editable and
 * survive a round trip — so that is what this asserts, rather than merely that
 * the class exists.
 */

import { describe, expect, it } from "vitest";
import { CADDocument } from "../src/model/document";
import { EllipseEntity, PolylineEntity } from "../src/model/entities";
import { importSvg } from "../src/io/svgImport";
import { exportSvg } from "../src/io/svgExport";
import { importDxf } from "../src/io/dxfImport";
import { exportDxf } from "../src/io/dxfExport";
import { signedArea } from "../src/cam/offset";

const TAU = Math.PI * 2;

describe("EllipseEntity geometry", () => {
  it("bounds the ROTATED shape, not its circumscribed box", () => {
    // At 45° a 30×10 ellipse has half-extents hypot(30cos45, 10sin45) ≈ 22.36
    // on both axes. Rotating the rx/ry box's corners instead would give 28.28 —
    // a selection rectangle visibly larger than the shape.
    const e = new EllipseEntity({ x: 0, y: 0 }, 30, 10, Math.PI / 4);
    const b = e.bounds();
    expect(b.max.x - b.min.x).toBeCloseTo(2 * Math.hypot(30 * Math.SQRT1_2, 10 * Math.SQRT1_2), 3);
    expect(b.max.y).toBeCloseTo(-b.min.y, 9);
  });

  it("is exactly a circle's bounds when the axes are equal", () => {
    // A control on the formula above: at rx === ry the angle cannot matter.
    for (const ang of [0, 0.3, 1.1, 2.9]) {
      const b = new EllipseEntity({ x: 5, y: 7 }, 12, 12, ang).bounds();
      expect(b.max.x - b.min.x).toBeCloseTo(24, 6);
      expect(b.max.y - b.min.y).toBeCloseTo(24, 6);
    }
  });

  it("outlines an area of pi*rx*ry", () => {
    const e = new EllipseEntity({ x: 10, y: 10 }, 25, 12, 0.7);
    expect(Math.abs(signedArea(e.outlinePoints(0.01)))).toBeCloseTo(Math.PI * 25 * 12, 0);
  });

  it("tessellates finer when asked, and the area converges upward", () => {
    // A polygon inscribed in an ellipse always UNDER-states its area, so a
    // tighter tolerance must get closer from below. This is what stops the
    // tolerance argument being decorative.
    const e = new EllipseEntity({ x: 0, y: 0 }, 40, 25, 0);
    const coarse = Math.abs(signedArea(e.outlinePoints(1)));
    const fine = Math.abs(signedArea(e.outlinePoints(0.005)));
    const exact = Math.PI * 40 * 25;
    expect(coarse).toBeLessThan(fine);
    expect(fine).toBeLessThanOrEqual(exact + 1e-6);
    expect(fine).toBeCloseTo(exact, 0);
  });

  it("puts its snap points on the axis ends, following the rotation", () => {
    const e = new EllipseEntity({ x: 0, y: 0 }, 10, 4, Math.PI / 2);
    const quads = e.snapPoints().filter((s) => s.kind === "quadrant");
    expect(quads).toHaveLength(4);
    // rx now runs along +Y, so its end is (0, 10) — not (10, 0).
    expect(quads.some((q) => Math.abs(q.pos.x) < 1e-9 && Math.abs(q.pos.y - 10) < 1e-9)).toBe(true);
    expect(quads.some((q) => Math.abs(q.pos.x + 4) < 1e-9 && Math.abs(q.pos.y) < 1e-9)).toBe(true);
  });

  it("measures distance to the curve, zero on it and positive off it", () => {
    const e = new EllipseEntity({ x: 0, y: 0 }, 20, 10, 0);
    expect(e.distanceTo({ x: 20, y: 0 })).toBeLessThan(0.05);
    expect(e.distanceTo({ x: 0, y: 10 })).toBeLessThan(0.05);
    expect(e.distanceTo({ x: 0, y: 0 })).toBeCloseTo(10, 1); // the centre is 10 from the rim
  });
});

describe(".rcam round trip", () => {
  it("restores centre, both semi-axes and the angle", () => {
    const doc = new CADDocument({ width: 200, height: 200 });
    doc.add(new EllipseEntity({ x: 30, y: 40 }, 18, 7, 1.0472));

    const back = new CADDocument({ width: 10, height: 10 });
    back.restore(doc.snapshot());
    const e = back.entities.find((x): x is EllipseEntity => x instanceof EllipseEntity);

    expect(e).toBeDefined();
    expect(e?.center).toEqual({ x: 30, y: 40 });
    expect(e?.rx).toBeCloseTo(18, 9);
    expect(e?.ry).toBeCloseTo(7, 9);
    expect(e?.angle).toBeCloseTo(1.0472, 9);
  });

  it("omits `angle` when it is zero, so an axis-aligned ellipse stays byte-stable", () => {
    // The merge driver depends on a re-save being byte-identical; a field that
    // appeared out of nowhere would churn every file containing an ellipse.
    const doc = new CADDocument({ width: 200, height: 200 });
    doc.add(new EllipseEntity({ x: 10, y: 10 }, 5, 3, 0));
    const snap = doc.snapshot().entities.find((e) => e.type === "ellipse");
    expect(snap).toBeDefined();
    expect("angle" in (snap as object)).toBe(false);
  });
});

describe("SVG round trip", () => {
  const importOne = (svg: string) =>
    importSvg(svg).entities.find((e): e is EllipseEntity => e instanceof EllipseEntity);

  it("reads an <ellipse> exactly", () => {
    const e = importOne(
      `<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="100mm" viewBox="0 0 100 100"><ellipse cx="50" cy="50" rx="30" ry="15"/></svg>`,
    );
    expect(e?.rx).toBeCloseTo(30, 6);
    expect(e?.ry).toBeCloseTo(15, 6);
  });

  it("survives export and re-import, angle included", () => {
    // Export and import are written separately and could each be plausible
    // while disagreeing — a sign flip on the angle would look right in
    // isolation on both sides. Only the round trip catches that.
    const doc = new CADDocument({ width: 200, height: 200 });
    doc.add(new EllipseEntity({ x: 60, y: 80 }, 25, 11, 0.6));

    const { svg } = exportSvg(doc);
    expect(svg).toContain("<ellipse");
    const back = importOne(svg);

    expect(back).toBeDefined();
    expect(back?.rx).toBeCloseTo(25, 3);
    expect(back?.ry).toBeCloseTo(11, 3);
    expect(back?.center.x).toBeCloseTo(60, 3);
    expect(back?.center.y).toBeCloseTo(80, 3);
    // Direction, taken mod π — an ellipse at θ and at θ+π are the same shape.
    const d = ((back?.angle ?? 0) - 0.6) % Math.PI;
    expect(Math.min(Math.abs(d), Math.PI - Math.abs(d))).toBeLessThan(1e-3);
  });
});

describe("DXF round trip", () => {
  it("writes ELLIPSE and reads it back as one, not as a polyline", () => {
    const doc = new CADDocument({ width: 200, height: 200 });
    doc.add(new EllipseEntity({ x: 40, y: 30 }, 20, 8, 0.4));

    const dxf = exportDxf(doc).dxf;
    expect(dxf).toContain("ELLIPSE");

    const { entities } = importDxf(dxf, { mmPerUnit: 1 });
    const e = entities.find((x): x is EllipseEntity => x instanceof EllipseEntity);
    expect(e, "a full ELLIPSE should come back as an entity, not a 64-gon").toBeDefined();
    expect(entities.some((x) => x instanceof PolylineEntity)).toBe(false);

    expect(e?.rx).toBeCloseTo(20, 3);
    expect(e?.ry).toBeCloseTo(8, 3);
    const d = ((e?.angle ?? 0) - 0.4) % Math.PI;
    expect(Math.min(Math.abs(d), Math.PI - Math.abs(d))).toBeLessThan(1e-3);
  });

  it("writes the LONGER semi-axis as the major one, whichever it is", () => {
    // DXF's ratio (code 40) is minor/major and readers assume it is <= 1. An
    // ellipse taller than it is wide has to be described a quarter-turn round,
    // and getting that wrong produces a shape rotated by 90° on re-import —
    // which is why this asserts the SHAPE that comes back, not the codes.
    const doc = new CADDocument({ width: 200, height: 200 });
    doc.add(new EllipseEntity({ x: 40, y: 30 }, 6, 22, 0)); // ry is the long one

    const { entities } = importDxf(exportDxf(doc).dxf, { mmPerUnit: 1 });
    const e = entities.find((x): x is EllipseEntity => x instanceof EllipseEntity);
    expect(e).toBeDefined();
    // Whichever way round it is described, the drawn shape must be 12 wide and
    // 44 tall.
    const b = (e as EllipseEntity).bounds();
    expect(b.max.x - b.min.x).toBeCloseTo(12, 2);
    expect(b.max.y - b.min.y).toBeCloseTo(44, 2);
  });

  it("still tessellates a partial elliptical arc, and says so", () => {
    // The deliberate limit: EllipseEntity is closed, so a sweep cannot be one.
    const dxf = [
      "0",
      "SECTION",
      "2",
      "ENTITIES",
      "0",
      "ELLIPSE",
      "10",
      "0",
      "20",
      "0",
      "11",
      "20",
      "21",
      "0",
      "40",
      "0.5",
      "41",
      "0",
      "42",
      String(TAU / 4),
      "0",
      "ENDSEC",
      "0",
      "EOF",
    ].join("\n");
    const res = importDxf(dxf, { mmPerUnit: 1 });
    expect(res.entities.some((x) => x instanceof PolylineEntity)).toBe(true);
    expect(res.entities.some((x) => x instanceof EllipseEntity)).toBe(false);
    expect(res.warnings.join(" ")).toMatch(/elliptical arc/i);
  });
});
