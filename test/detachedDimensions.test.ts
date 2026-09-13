import { describe, it, expect } from "vitest";
import { CADDocument, docGeo, STOCK_ENTITY_ID } from "../src/model/document";
import { RectEntity, CircleEntity } from "../src/model/entities";
import { applyRotate } from "../src/core/transform";
import { detachedDimensions } from "../src/model/dimensions";
import { detachedDimensionLabel } from "../src/ui/statusBar";
import { solve } from "../src/solver/solver";
import type { Dimension } from "../src/model/dimensions";

/**
 * A dimension can lose its anchor without losing the entity it names.
 *
 * Driven in the app first, which is the only reason this is written the way it
 * is: draw a 40x20 rectangle, dimension its width, pick Rotate, drag a corner
 * handle round by 45 degrees. The rectangle becomes a polyline, the 40mm
 * dimension DISAPPEARS FROM THE CANVAS, and the status bar reads
 * "Under-constrained · 8 free" — 8 being the polyline's four points, i.e. the
 * driving dimension holding back not one of them. The dimension is still in the
 * document and still in the saved file.
 *
 * Why nothing caught it: `applyRotate` cannot hold an axis-aligned RectEntity
 * at 45 degrees, so it rebuilds the shape as a PolylineEntity **reusing the
 * same id**. `pruneReferences` asks only whether the id still exists, so the
 * dimension survives; `readPoint` then asks the polyline for `bl`, catches the
 * throw, and returns null; `dimensionResiduals` skips a null measurement. Every
 * layer behaves exactly as written and the dimension quietly stops existing.
 *
 * This is the third shape of the same bug class. [[image-dimension-orphan-bug]]
 * was a dimension pointing at a DELETED entity (fixed by pruning);
 * [[unreadable-dimension-nan-solve]] was a dimension whose TYPE this build
 * can't read (fixed by reporting it on load). Neither covers a live id with a
 * dead key, which is why it needs its own guard.
 */

function rectDoc() {
  const doc = new CADDocument({ width: 400, height: 300 });
  const r = new RectEntity({ x: 0, y: 0 }, { x: 40, y: 20 });
  doc.add(r);
  return { doc, r };
}

function widthDim(entityId: string, a = "bl", b = "br"): Dimension {
  return {
    id: "d1",
    type: "horizontal",
    points: [
      { entityId, key: a },
      { entityId, key: b },
    ],
    entities: [],
    value: 40,
    driving: true,
    offset: -12,
  };
}

/** The rotate exactly as the Rotate tool performs it, replacement callback and all. */
function rotate(doc: CADDocument, angle: number): void {
  applyRotate(
    doc.entities.filter((e) => e.type !== "point"),
    20,
    10,
    angle,
    (oldE, newE) => {
      const i = doc.entities.findIndex((x) => x.id === oldE.id);
      if (i >= 0) doc.entities[i] = newE;
    },
  );
}

const detached = (doc: CADDocument) => detachedDimensions(doc.dimensions, docGeo(doc));

describe("a dimension whose anchor key no longer resolves", () => {
  it("is detected after a rectangle is rotated off-axis", () => {
    const { doc, r } = rectDoc();
    doc.dimensions.push(widthDim(r.id));

    // The control, and it is the load-bearing half: the SAME document, the same
    // dimension, before the rotate. Without it this test passes just as well
    // against a detector that flags everything.
    expect(detached(doc), "a dimension on its own rectangle is attached").toHaveLength(0);

    rotate(doc, Math.PI / 4);

    expect(doc.entities.some((e) => e.type === "polyline")).toBe(true);
    expect(doc.dimensions, "the dimension is kept, not pruned").toHaveLength(1);
    expect(detached(doc).map((d) => d.id)).toEqual(["d1"]);
  });

  it("is invisible to the solve verdict, which is what makes it worth reporting", () => {
    // The reason this needs its own status line rather than riding on the solve
    // result: the solve is not wrong. It converges, cleanly, having quietly
    // dropped an equation. A user watching only the solve readout sees a
    // drawing get LESS constrained and the status bar say nothing about it.
    const { doc, r } = rectDoc();
    doc.dimensions.push(widthDim(r.id));

    const before = solve(doc);
    rotate(doc, Math.PI / 4);
    const after = solve(doc);

    expect(before.equations).toBe(1);
    expect(after.equations, "the driving dimension stops contributing").toBe(0);
    expect(after.converged, "and the solve is perfectly happy about it").toBe(true);
    expect(after.residualNorm).toBe(0);
  });

  it("does NOT fire on a quarter-turn, which keeps the rectangle a rectangle", () => {
    // applyRotate has an axis-aligned branch: at a multiple of 90 degrees the
    // corners swap places and the RectEntity survives with its keys. A detector
    // that flagged this would be reporting a dimension that is working.
    const { doc, r } = rectDoc();
    doc.dimensions.push(widthDim(r.id));

    rotate(doc, Math.PI / 2);

    expect(doc.entities.some((e) => e.type === "rectangle")).toBe(true);
    expect(detached(doc)).toHaveLength(0);
  });

  it("never counts a dimension that names its subject through `entities`", () => {
    // A radius or diameter dimension carries no points at all — it names one
    // circle in `entities`. `points.some(...)` on an empty array is false, so
    // this passes today by construction; it is here because the obvious
    // "does anything fail to resolve" spelling would report every radius
    // dimension in every document as detached.
    const doc = new CADDocument({ width: 400, height: 300 });
    const c = new CircleEntity({ x: 0, y: 0 }, 10);
    doc.add(c);
    doc.dimensions.push({
      id: "r1",
      type: "radius",
      points: [],
      entities: [c.id],
      value: 10,
      driving: true,
      offset: 0,
    });

    expect(detached(doc)).toHaveLength(0);
  });

  it("never counts a stock-anchored dimension", () => {
    // The stock is not in `doc.entities` — it is resolved on demand by docGeo —
    // and this exact asymmetry has bitten the neighbouring code twice: the
    // comment in `pruneReferences` records a stock-anchored dimension being
    // "silently destroyed the next time any unrelated entity was deleted". A
    // detector that walked `doc.entities` instead of `Geo` would revive that
    // bug as a permanent false warning.
    const doc = new CADDocument({ width: 400, height: 300 });
    doc.stockRect = { x: 0, y: 0, width: 120, height: 100 };
    doc.dimensions.push(widthDim(STOCK_ENTITY_ID));

    expect(docGeo(doc)(STOCK_ENTITY_ID), "control: the stock resolves at all").toBeTruthy();
    expect(detached(doc)).toHaveLength(0);
  });
});

describe("detachedDimensionLabel", () => {
  it("says nothing when every dimension is attached", () => {
    expect(detachedDimensionLabel(0).text).toBe("");
    expect(detachedDimensionLabel(0).tooltip).toBe("");
    expect(detachedDimensionLabel(-1).text).toBe("");
  });

  it("keeps the bar text short and puts the explanation in the tooltip", () => {
    // The first version put the whole sentence in the bar; driving the app
    // showed it wrapping to two lines and squashing the readouts either side.
    // The length cap is the actual requirement, so it is the actual assertion.
    const one = detachedDimensionLabel(1);
    expect(one.text).toContain("1 dimension");
    expect(one.text.length, `too long for the status bar: ${one.text}`).toBeLessThanOrEqual(28);
    expect(one.tooltip).toMatch(/undo/i);
    expect(one.tooltip.length, "the tooltip is where the explanation goes").toBeGreaterThan(
      one.text.length,
    );
  });

  it("reads correctly at more than one", () => {
    const two = detachedDimensionLabel(2);
    expect(two.text).toContain("2 dimensions");
    // The singular-pronoun trap next door: patternStatusLabel says "the panel
    // it fills was deleted" and reads wrong the moment there are two. Neither
    // half of this one may acquire it.
    expect(two.text).not.toMatch(/\bit\b/);
    expect(two.tooltip).toContain("these dimensions are");
    expect(two.tooltip).not.toMatch(/\bthis dimension\b/);
  });
});
