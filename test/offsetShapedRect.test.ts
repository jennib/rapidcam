import { describe, expect, it } from "vitest";
import { CADDocument } from "../src/model/document";
import { PolylineEntity, RectEntity } from "../src/model/entities";
import { OffsetTool, commitOffset } from "../src/tools/offsetTool";
import type { ToolContext, ToolPointerEvent } from "../src/tools/tool";
import { Viewport } from "../src/view/viewport";

/**
 * Offsetting a rectangle used to throw its corners away: a filleted or
 * chamfered rectangle offset to a plain rectangle with square corners, so the
 * copy did not follow the shape it was made from.
 *
 * These drive the two properties that matter — the offset copy is the same
 * TREATMENT, and it is everywhere the distance the user asked for.
 */

function docWithRect(
  radius: number,
  type: "round" | "chamfer" | "inverted",
): { doc: CADDocument; rect: RectEntity } {
  const doc = new CADDocument({ width: 400, height: 400 });
  const rect = new RectEntity({ x: 50, y: 50 }, { x: 150, y: 110 });
  rect.cornerRadii = [radius, radius, radius, radius];
  rect.setAllCornerTypes(type);
  doc.add(rect);
  return { doc, rect };
}

function offsetOnce(doc: CADDocument, rect: RectEntity, d: number) {
  commitOffset(rect, d, { doc } as unknown as ToolContext);
  return doc.entities.filter((e) => e.id !== rect.id && e.type !== "point");
}

/** The bottom-left corner's arc, from the boundary the entity actually draws. */
function blArc(r: RectEntity) {
  const arc = r.outlineParts().find((p) => p.kind === "arc");
  if (arc?.kind !== "arc") throw new Error("no corner arc on this rectangle");
  return arc;
}

/** Perpendicular distance from `p` to the infinite line through a→b. */
function distToLine(p: { x: number; y: number }, a: { x: number; y: number }, b: typeof a): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  return Math.abs(-dy * (p.x - a.x) + dx * (p.y - a.y)) / Math.hypot(dx, dy);
}

describe("offsetting a rectangle carries its corner treatment", () => {
  it("a rounded rectangle does not come back square", () => {
    const { doc, rect } = docWithRect(10, "round");
    const [copy] = offsetOnce(doc, rect, 5);

    expect(copy).toBeInstanceOf(RectEntity);
    // The reported bug, stated plainly: the copy was a plain rectangle.
    expect((copy as RectEntity).hasShapedCorners()).toBe(true);
    expect((copy as RectEntity).uniformCornerType()).toBe("round");
  });

  it("a chamfered rectangle does not come back square", () => {
    const { doc, rect } = docWithRect(10, "chamfer");
    const [copy] = offsetOnce(doc, rect, 5);

    expect(copy).toBeInstanceOf(RectEntity);
    expect((copy as RectEntity).hasShapedCorners()).toBe(true);
    expect((copy as RectEntity).uniformCornerType()).toBe("chamfer");
  });

  it("a fillet offsets about the SAME centre, at radius r + d", () => {
    const { doc, rect } = docWithRect(10, "round");
    const before = blArc(rect);
    const [copy] = offsetOnce(doc, rect, 5);
    const after = blArc(copy as RectEntity);

    // This is the whole of "the offset is exact" for a fillet: the arc centre
    // is r in from both edges and the offset moves both edges, so the centre
    // holds still and only the radius grows.
    expect(after.center.x).toBeCloseTo(before.center.x, 9);
    expect(after.center.y).toBeCloseTo(before.center.y, 9);
    expect(after.radius).toBeCloseTo(15, 9);
  });

  it("a chamfer's bevel ends up exactly d away, not 0.707·d", () => {
    const { doc, rect } = docWithRect(10, "chamfer");
    // The bevel is the only 45° run on the boundary; the rest are axis-aligned.
    const bevelOf = (r: RectEntity) => {
      const b = r
        .outlineParts()
        .find(
          (p) =>
            p.kind === "line" &&
            Math.abs(p.b.x - p.a.x) > 1e-9 &&
            Math.abs(p.b.y - p.a.y) > 1e-9,
        );
      if (b?.kind !== "line") throw new Error("no bevel on this rectangle");
      return b;
    };
    const before = bevelOf(rect);
    const [copy] = offsetOnce(doc, rect, 5);
    const after = bevelOf(copy as RectEntity);

    // r + d would put the bevel only d/√2 ≈ 3.54mm out — an offset that is not
    // the distance asked for. The setback has to grow by (2 − √2)·d instead.
    expect(distToLine(after.a, before.a, before.b)).toBeCloseTo(5, 9);
    expect((copy as RectEntity).cornerRadii[0]).toBeCloseTo(10 + 5 * (2 - Math.SQRT2), 9);
  });

  it("offsetting inward past the radius squares the corner off", () => {
    const { doc, rect } = docWithRect(10, "round");
    const [copy] = offsetOnce(doc, rect, -12);

    // The true inward offset of a fillet loses it once the radius is used up:
    // the two offset edges simply meet. Not a negative radius, not a clamp
    // failure — a square corner.
    expect(copy).toBeInstanceOf(RectEntity);
    expect((copy as RectEntity).hasShapedCorners()).toBe(false);
    expect((copy as RectEntity).outlinePoints()).toEqual((copy as RectEntity).corners());
  });

  it("a SQUARE corner stays square — a plain rectangle offsets as it always did", () => {
    const doc = new CADDocument({ width: 400, height: 400 });
    const rect = new RectEntity({ x: 50, y: 50 }, { x: 150, y: 110 });
    doc.add(rect);
    const [copy] = offsetOnce(doc, rect, 5);

    // Miter join, same as every other offset here: the corner does not pick up
    // a radius of d just because the edges moved.
    expect((copy as RectEntity).hasShapedCorners()).toBe(false);
    expect((copy as RectEntity).outlinePoints()).toEqual([
      { x: 45, y: 45 },
      { x: 155, y: 45 },
      { x: 155, y: 115 },
      { x: 45, y: 115 },
    ]);
  });

  it("offsets a chamfer and a fillet on ONE rectangle, each by its own rule", () => {
    // The shape the report was about: a chamfer on one corner, a fillet on
    // another. Each grows by its own factor, so a single whole-shape rule would
    // put one of them at the wrong distance.
    const { doc, rect } = docWithRect(10, "round");
    rect.cornerTypes = ["chamfer", "round", "round", "round"];
    const [copy] = offsetOnce(doc, rect, 5);
    const out = copy as RectEntity;

    expect(out.cornerTypes).toEqual(["chamfer", "round", "round", "round"]);
    expect(out.cornerRadii[0]).toBeCloseTo(10 + 5 * (2 - Math.SQRT2), 9); // bevel
    expect(out.cornerRadii[1]).toBeCloseTo(15, 9); // fillet
    // Drawn as both, not merely stored as both.
    expect(out.outlineParts().filter((p) => p.kind === "arc")).toHaveLength(3);
  });

  it("mixed radii offset per corner, leaving the square ones alone", () => {
    const { doc, rect } = docWithRect(0, "round");
    rect.cornerRadii = [10, 0, 4, 0];
    const [copy] = offsetOnce(doc, rect, 3);

    expect((copy as RectEntity).cornerRadii).toEqual([13, 0, 7, 0]);
  });
});

describe("an inverted (cove) corner offsets as a polyline", () => {
  it("follows the cove instead of filling it in", () => {
    const { doc, rect } = docWithRect(10, "inverted");
    const parts = offsetOnce(doc, rect, 5);

    // A cove's arc is centred ON the corner, and the offset rectangle's corner
    // has moved — no RectEntity can hold the result, so it comes back as the
    // general polygon offset does.
    expect(parts).toHaveLength(1);
    const copy = parts[0];
    expect(copy).toBeInstanceOf(PolylineEntity);
    const pts = (copy as PolylineEntity).points;
    expect(pts.length).toBeGreaterThan(4);

    // The source rectangle's own corner sits in the carved-out cove, so it is
    // OUTSIDE the material — and must still be outside after the offset. A
    // plain-rectangle offset (45,45)→(155,115) would swallow it.
    expect(pointInPolygon({ x: 50, y: 50 }, pts)).toBe(false);
    // Positive control: the test above is not passing because the polygon is
    // empty or somewhere else entirely.
    expect(pointInPolygon({ x: 100, y: 80 }, pts)).toBe(true);
  });
});

function pointInPolygon(p: { x: number; y: number }, pts: { x: number; y: number }[]): boolean {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const xi = pts[i].x;
    const yi = pts[i].y;
    const xj = pts[j].x;
    const yj = pts[j].y;
    if (yi > p.y !== yj > p.y && p.x < ((xj - xi) * (p.y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

describe("the offset preview shows what the offset commits", () => {
  it("previews the rounded corners it is about to create", () => {
    const { doc, rect } = docWithRect(10, "round");
    const view = new Viewport();
    view.setSize(600, 400);

    const ctx = {
      doc,
      view,
      requestRender: () => {},
      pushHistory: () => {},
      setHint: () => {},
      openTypeToDraw: () => {},
      closeTypeToDraw: () => {},
    } as unknown as ToolContext;

    const at = (x: number, y: number): ToolPointerEvent =>
      ({
        world: { x, y },
        worldRaw: { x, y },
        screen: { x, y },
        snap: null,
        button: 0,
        shiftKey: false,
        ctrlKey: false,
        altKey: false,
      }) as ToolPointerEvent;

    const tool = new OffsetTool();
    tool.onActivate(ctx);
    tool.onPointerDown(at(100, 50), ctx); // pick: on the bottom edge
    tool.onPointerMove(at(100, 45), ctx); // 5mm outside it

    const previews = tool.getOverlay().previews.filter((p) => p.kind === "polyline");
    expect(previews).toHaveLength(1);
    const preview = previews[0];
    if (preview.kind !== "polyline") throw new Error("expected a polyline preview");
    // Four corners would mean the preview is still drawing a plain rectangle.
    expect(preview.points.length).toBeGreaterThan(4);

    tool.onPointerDown(at(100, 45), ctx); // commit
    const copy = doc.entities.find((e) => e.id !== rect.id && e instanceof RectEntity);
    expect(copy).toBeInstanceOf(RectEntity);

    // Preview and commit are one geometry, not two that agree today.
    expect(preview.points).toEqual((copy as RectEntity).outlinePoints());
  });
});
