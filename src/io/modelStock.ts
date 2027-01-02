/**
 * The material a 3D model can be carved out of.
 *
 * A model has a real height and a new drawing has a 10 mm board nobody chose, so a
 * first model is often taller than its stock. That was only said at export, one
 * warning among others, after the toolpaths had been made for the wrong board.
 */

import { keepBoardsClear } from "../cam/boards";
import type { CADDocument } from "../model/document";
import { DEFAULT_STOCK_THICKNESS, deriveSheet, stockFootprint } from "../model/document";

/** What is left under a model that is cut out on tabs: as thick as the tabs are. */
export const UNDER_MODEL_MM = 2;

/** Room round a model that is cut out: the bit goes round it, and stays on the board. */
export const ROUND_MODEL_MM = 15;

export interface StockSize {
  width: number;
  height: number;
  thickness: number;
}

export interface ModelSize {
  widthMM: number;
  heightMM: number;
  zRangeMM: number;
}

/** Up to the next whole millimetre, or the next 1/16 inch. */
function roundUp(mm: number, unit: "mm" | "in"): number {
  const step = unit === "in" ? 25.4 / 16 : 1;
  return Math.ceil(mm / step - 1e-6) * step;
}

/**
 * The stock `model` needs, or null when it fits the stock there is. Only ever bigger:
 * a board with room to spare is the user's business. A rotary job's stock is a
 * cylinder and its size is not the model's, so it is left alone.
 *
 * `cutOut`: the part is cut free on tabs. Tabs are what is left at the bottom of the
 * board, and the relief takes away everything above its own floor, so without some
 * board under the model there is nothing for them to be made of.
 */
export function stockForModel(
  doc: CADDocument,
  model: ModelSize,
  cutOut: boolean,
): StockSize | null {
  if (doc.isRotary || doc.isTufting || doc.isLaser) return null;
  const now = stockFootprint(doc);
  const unit = doc.displayUnit;
  const round = cutOut ? ROUND_MODEL_MM * 2 : 0;
  const grow = (have: number, need: number) => (have >= need - 1e-6 ? have : roundUp(need, unit));
  const size: StockSize = {
    width: grow(now.width, model.widthMM + round),
    height: grow(now.height, model.heightMM + round),
    thickness: grow(doc.stockThickness, model.zRangeMM + (cutOut ? UNDER_MODEL_MM : 0)),
  };
  return size.width === now.width && size.height === now.height && size.thickness === doc.stockThickness
    ? null
    : size;
}

/** The board of a drawing nobody has given one: the app's own, in an empty drawing. */
export function stockIsUnchosen(doc: CADDocument): boolean {
  return doc.stockRect === null && doc.stockThickness === DEFAULT_STOCK_THICKNESS;
}

/**
 * Give the drawing that stock, as its Stock boxes would: the corner it is placed by
 * stays put, and boards that are now in its way move clear with what is on them.
 */
export function setStockSize(
  doc: CADDocument,
  size: StockSize,
  bed?: { width: number; height: number } | null,
): void {
  doc.stockThickness = size.thickness;
  const r = doc.stockRect;
  if (!r) {
    // The stock fills the sheet, so the sheet is the size to change.
    doc.canvas = { width: size.width, height: size.height };
    keepBoardsClear(doc);
    return;
  }
  doc.stockRect = { x: r.x, y: r.y, width: size.width, height: size.height };
  const sheet = deriveSheet(doc, bed);
  if (sheet)
    doc.canvas = {
      width: Math.max(sheet.width, doc.canvas.width),
      height: Math.max(sheet.height, doc.canvas.height),
    };
  keepBoardsClear(doc);
}
