/**
 * How the properties panel shows, reads and labels a number.
 *
 * Shared infrastructure for the panel's field builders — a free function rather
 * than a method, because the only thing it ever needed from the panel was
 * `doc.displayUnit`. That is what lets the section modules use it without
 * reaching back into `PropertiesBar`.
 */

import {
  type FormulaNames,
  shownFormula,
  typedFormula,
  typedLength,
} from "../../core/inchFormula";
import { formatLength, type Unit } from "../../core/units";

export interface LengthCodec {
  isLength: boolean;
  /** The trailing unit label: the document's unit for a length, else as declared. */
  label: string | null;
  /** Internal mm -> display text. Only meaningful when `isLength`. */
  show(mm: number): string;
  /** Display text -> internal mm, or null when unreadable. Only when `isLength`. */
  read(raw: string): number | null;
  /** A stored formula -> what the field shows. Not a length: unchanged. */
  showFormula(expr: string, names: FormulaNames): string;
  /** A typed formula -> what to store. Not a length: unchanged. */
  readFormula(raw: string, names: FormulaNames): string;
}

/**
 * How a field declared as `unit` shows, reads and labels its numbers.
 *
 * The one fact four builders each used to answer for themselves. `numRow`,
 * `bindingRow`, `hiddenDimRow` and `lengthField` all carried their own copy of
 *
 *     const du = this.doc.displayUnit;
 *     const isLen = unit === "mm";
 *     isLen ? formatLength(v, du, decimals) : ...
 *     isLen ? parseLength(raw, du) : ...
 *     const unitLabel = isLen ? du : unit;
 *
 * and they had already drifted. The three row builders hardcoded
 * `decimals = 3`, overriding `DEFAULT_PRECISION` ({ mm: 2, in: 3 });
 * `lengthField` did not. In an INCH document all four agree by coincidence,
 * which is why it survived — but a millimetre document showed
 * `CIRCLE/Cx = 25.400` directly above `BOUNDING BOX/X = 12.70`, and the design
 * tree (on `formatLengthWithUnit`, no override) already said `30.00 mm` where
 * this panel said `30.000`.
 *
 * `decimals` stays OPTIONAL rather than becoming a different hardcoded
 * constant. Undefined means "the document's convention", which is what the
 * status bar and the design tree use; a field that genuinely needs finer
 * resolution asks for it, and at least one quantity in this app does — arc
 * tolerance is clamped at a 0.001mm floor, which `DEFAULT_PRECISION` would
 * render as "0.000".
 *
 * Only the LENGTH half lives here. What a non-length does with its number
 * legitimately differs per builder — `bindingRow` divides by a `scale` to get
 * degrees out of radians, which is where the angle double-conversion bug hid —
 * so those stay where they are rather than being forced together.
 */
export function lengthCodec(
  displayUnit: Unit,
  unit: string | null,
  decimals?: number,
): LengthCodec {
  const isLength = unit === "mm";
  return {
    isLength,
    label: isLength ? displayUnit : unit,
    show: (mm) => formatLength(mm, displayUnit, decimals),
    read: (raw) => typedLength(raw, displayUnit),
    showFormula: (expr, names) => (isLength ? shownFormula(expr, displayUnit, names) : expr),
    readFormula: (raw, names) => (isLength ? typedFormula(raw, displayUnit, names) : raw),
  };
}
