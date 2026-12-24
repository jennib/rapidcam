/**
 * Put the selection on the stock: align it to a stock edge, centre it on the
 * blank, or scale it to fit the blank with a margin.
 *
 * Every router-tier CAM program has this — Vectric's "Align to material",
 * Carbide Create's align-to-stock, LightBurn's "Move to page" — because an
 * imported DXF lands wherever the source CAD drew it, which is rarely on your
 * blank. The Properties panel used to offer "Fit to canvas" and "Center", but
 * both measured from the SHEET (`doc.canvas`), not the material. The sheet is
 * only a drawing frame with room for clamps around the blank, so "Center" put
 * the part in the middle of the sheet — off-centre on the stock — and "Fit"
 * scaled it to a sheet bigger than the stock, over the edge of the material.
 *
 * Everything here measures from {@link stockBox}, per the rule that anything
 * physical measures from the blank.
 *
 * Planning is pure so the maths can be tested without a DOM; the caller pushes
 * history, applies, and solves.
 */

import { applyScale, selectionBounds, singleBlockOf, translateBlock } from "../core/transform";
import type { Vec2 } from "../core/vec2";
import { noteFeatureTranslation } from "../generators/index";
import { type CADDocument, type StockRect, stockBox } from "../model/document";
import type { Bounds } from "../model/entities";
import { carriedAlong } from "../solver/placeFirst";

/**
 * Default breathing room for Fit & Center, in mm.
 *
 * A round number in whichever unit the user is working in — 10mm, or half an
 * inch — rather than one constant converted into an awkward one. Converting a
 * flat 10mm gave an inch document "0.394", which reads like a measurement
 * rather than a default. The arrow-key nudge already picks its step this way
 * (`displayUnit === "in" ? 1.27 : 1`, i.e. 0.05in), so this follows the app's
 * own convention rather than inventing one.
 */
export function defaultStockMarginMM(unit: string): number {
  return unit === "in" ? 12.7 : 10; // 0.5 in
}

/** Which stock edge (or centreline) the selection's bounding box goes to. */
export type StockAlign = "left" | "right" | "top" | "bottom" | "centerH" | "centerV" | "center";

/** Every alignment, in the order the panel shows them. */
export const STOCK_ALIGNS: readonly StockAlign[] = [
  "left",
  "right",
  "top",
  "bottom",
  "centerH",
  "centerV",
];

/**
 * How far `b` must move so its edge (or centre) meets the stock's.
 *
 * Y is up, as everywhere in the document: "top" is the stock's far edge,
 * `max.y`, the same convention the Align section's own ⇧ uses.
 */
export function stockAlignDelta(b: Bounds, stock: StockRect, mode: StockAlign): Vec2 {
  const sx0 = stock.x;
  const sy0 = stock.y;
  const sx1 = stock.x + stock.width;
  const sy1 = stock.y + stock.height;
  const cx = (sx0 + sx1) / 2 - (b.min.x + b.max.x) / 2;
  const cy = (sy0 + sy1) / 2 - (b.min.y + b.max.y) / 2;
  switch (mode) {
    case "left":
      return { x: sx0 - b.min.x, y: 0 };
    case "right":
      return { x: sx1 - b.max.x, y: 0 };
    case "bottom":
      return { x: 0, y: sy0 - b.min.y };
    case "top":
      return { x: 0, y: sy1 - b.max.y };
    case "centerH":
      return { x: cx, y: 0 };
    case "centerV":
      return { x: 0, y: cy };
    case "center":
      return { x: cx, y: cy };
  }
}

export interface FitPlan {
  /** Uniform scale about `bounds.min`. */
  scale: number;
  /** Translation applied after the scale. */
  d: Vec2;
  bounds: Bounds;
}

/**
 * Uniform scale + move that makes `b` as large as fits inside the stock less
 * `margin` on every side, centred on it. Null when there is nothing to fit (a
 * zero-width or zero-height selection would need an infinite scale) or the
 * margin leaves no room.
 *
 * Uniform on purpose: a DXF stretched to the blank's aspect ratio is a
 * different part.
 */
export function planFitToStock(b: Bounds, stock: StockRect, margin: number): FitPlan | null {
  const w = b.max.x - b.min.x;
  const h = b.max.y - b.min.y;
  if (!(w > 0) || !(h > 0)) return null;
  const availW = stock.width - 2 * margin;
  const availH = stock.height - 2 * margin;
  if (!(availW > 0) || !(availH > 0)) return null;
  const scale = Math.min(availW / w, availH / h);
  // Scaling about b.min keeps b.min fixed, so the scaled centre is here:
  const cx = b.min.x + (w * scale) / 2;
  const cy = b.min.y + (h * scale) / 2;
  return {
    scale,
    d: { x: stock.x + stock.width / 2 - cx, y: stock.y + stock.height / 2 - cy },
    bounds: b,
  };
}

/**
 * Translate the selection by `d` the way a drag or an arrow-key nudge does:
 * a rigid block moves as a block, a whole generated feature records the move
 * in its offset so the next regenerate does not put it back, and geometry tied
 * to the selection by a position constraint comes along.
 *
 * A plain `ent.translate` over the selection — what the old Center button did —
 * gets the first DXF right and quietly gets the others wrong: a generated box
 * jumps back on regenerate, and a coincident neighbour is left behind for the
 * solver to drag the part back to.
 */
export function moveSelectionBy(doc: CADDocument, d: Vec2): void {
  if (d.x === 0 && d.y === 0) return;
  const block = singleBlockOf(doc.selected, doc);
  if (block) {
    translateBlock(block, doc, d);
    return;
  }
  const moving = doc.selected.filter((e) => doc.isMovable(e));
  for (const e of moving) e.translate(d);
  noteFeatureTranslation(doc, moving, d);
  for (const e of carriedAlong(doc, moving)) e.translate(d);
}

/** Below this the selection is already there; moving would only add an undo step. */
const EPS = 1e-9;

/**
 * How far the selection must move to meet the stock, or null when nothing is
 * selected or it is already there. Plan first, then push history: an undo step
 * that undoes nothing reads as a broken Undo.
 */
export function planAlignSelectionToStock(doc: CADDocument, mode: StockAlign): Vec2 | null {
  const b = selectionBounds(doc.selected);
  if (!b) return null;
  const d = stockAlignDelta(b, stockBox(doc), mode);
  return Math.abs(d.x) < EPS && Math.abs(d.y) < EPS ? null : d;
}

/** Plan for the current selection, or null when there is nothing to fit. */
export function planFitSelectionToStock(doc: CADDocument, margin: number): FitPlan | null {
  const b = selectionBounds(doc.selected);
  return b ? planFitToStock(b, stockBox(doc), margin) : null;
}

/** Apply a {@link planFitSelectionToStock} plan. */
export function applyFitPlan(doc: CADDocument, plan: FitPlan): void {
  applyScale(doc.selected, plan.bounds.min.x, plan.bounds.min.y, plan.scale, plan.scale);
  moveSelectionBy(doc, plan.d);
}

/** Does `b` share any area with the stock? Used to tell an importer the drawing missed the blank. */
export function overlapsStock(b: Bounds, stock: StockRect): boolean {
  return (
    b.max.x > stock.x &&
    b.min.x < stock.x + stock.width &&
    b.max.y > stock.y &&
    b.min.y < stock.y + stock.height
  );
}
