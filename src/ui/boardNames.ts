/** What boards and their sheets are called on screen. */

import { formatLength } from "../core/units";
import { t } from "../i18n";
import type { Board, CADDocument } from "../model/document";

/** A length without trailing zeros: `6`, not `6.00`. */
const plain = (doc: CADDocument, mm: number): string =>
  String(Number(formatLength(mm, doc.displayUnit)));

/** "Stock, 12 mm" or "6 mm board", with its formula name when two are as thick. */
export function boardName(doc: CADDocument, board: Board | null): string {
  const unit = doc.displayUnit;
  if (!board) return t("boards.stock", { thickness: plain(doc, doc.stockThickness), unit });
  const name = t("boards.name", { thickness: plain(doc, board.thickness), unit });
  const twins = doc.boards.filter((b) => Math.abs(b.thickness - board.thickness) < 0.01).length > 1;
  return twins ? `${name} (${board.id})` : name;
}

/** What sheet `n` is called when the sheets are not all as thick. */
export const sheetName = (doc: CADDocument, n: number, of: number, thickness: number): string =>
  doc.boards.length > 0
    ? t("nest.sheetLabelThick", { n, of, thickness: plain(doc, thickness), unit: doc.displayUnit })
    : t("nest.sheetLabel", { n, of });
