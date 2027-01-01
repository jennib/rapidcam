/**
 * A dimension's value as text, and back.
 *
 * Shared by the two places a value can be typed, the editor on the canvas and the
 * Value box in Properties. Each had its own copy that knew one angular type, so
 * the types stored in degrees were read as lengths: 30 typed in an inch drawing
 * was stored as 762.
 */

import { evalExpr, type VarMap } from "../core/expr";
import { dashedInches, shownFormula, typedFormula } from "../core/inchFormula";
import {
  formatAngle,
  formatLength,
  parseAngle,
  parseLength,
  parseNumberOrFraction,
  type Unit,
} from "../core/units";
import { DEGREE_DIMENSION_TYPES, type DimensionType } from "../model/dimensions";

/** Whether a dimension of this type holds degrees, whatever unit the drawing is in. */
export const isInDegrees = (type: DimensionType): boolean => DEGREE_DIMENSION_TYPES.includes(type);

/** Whether plain numbers in a sum typed for this dimension are inches. */
const sumsInInches = (type: DimensionType, displayUnit: Unit): boolean =>
  displayUnit === "in" && type !== "angle" && !isInDegrees(type);

/**
 * A dimension's formula as it is offered for editing. In an inch drawing its bare
 * numbers are shown with the millimetres they are: typed back in, they would be inches.
 */
export function formatDimensionFormula(
  type: DimensionType,
  expr: string,
  displayUnit: Unit,
  vars: VarMap,
  scalars: ReadonlySet<string>,
): string {
  return sumsInInches(type, displayUnit) ? shownFormula(expr, "in", { vars, scalars }) : expr;
}

/** The value as it is offered for editing: `45.00°`, or a length in the drawing's unit. */
export function formatDimensionValue(
  type: DimensionType,
  value: number,
  displayUnit: Unit,
): string {
  if (type === "angle") return formatAngle(value);
  // `|| 0` so a line a hair below level does not read "-0.00°".
  if (isInDegrees(type)) return `${(Math.round(value * 100) / 100 || 0).toFixed(2)}°`;
  return formatLength(value, displayUnit);
}

/**
 * Read a typed number into what the dimension stores. Null when it is not a plain
 * number, which for every type but "angle" leaves it to be tried as a formula.
 */
export function parseDimensionValue(
  type: DimensionType,
  raw: string,
  displayUnit: Unit,
): number | null {
  if (type === "angle") return parseAngle(raw);
  if (!isInDegrees(type)) return parseLength(raw, displayUnit);

  const s = raw
    .trim()
    .toLowerCase()
    .replace(/(\d+),(\d+)/g, "$1.$2");
  if (s.endsWith("rad")) {
    const radians = parseAngle(s);
    return radians === null ? null : (radians * 180) / Math.PI;
  }
  return parseNumberOrFraction(s.replace(/\s*(?:°|deg)$/, ""));
}

/**
 * Read what was typed for a dimension, a number or a formula. `value` is null when it
 * is neither. `text` is what to store when it is a `formula`, or to check for a mistake.
 *
 * In an inch drawing the numbers in a sum are inches, written into `text` as such:
 * bare ones in a stored formula are millimetres.
 */
export function readDimension(
  type: DimensionType,
  raw: string,
  displayUnit: Unit,
  vars: VarMap,
  scalars: ReadonlySet<string>,
): { value: number | null; text: string; formula: boolean } {
  const inches = sumsInInches(type, displayUnit);
  const typed = inches ? dashedInches(raw) : raw;
  const value = parseDimensionValue(type, typed, displayUnit);
  if (value !== null || type === "angle") return { value, text: typed, formula: false };
  const text = inches ? typedFormula(typed, "in", { vars, scalars }) : typed;
  return { value: evalExpr(text, vars), text, formula: true };
}
