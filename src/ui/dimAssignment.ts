/**
 * `name=value` typed into a dimension: create the variable and bind the dimension
 * to it, as Fusion does. Shared by the two places a dimension value can be typed,
 * the on-canvas editor and the properties panel.
 */

import { evalExpr, validateExpr, type VarMap } from "../core/expr";
import { tidyNumbers, type Unit } from "../core/units";
import { t } from "../i18n";
import { type DimensionType, dimensionAccepts } from "../model/dimensions";
import { isValidName } from "../model/variables";
import { isInDegrees, parseDimensionValue } from "./dimensionValue";

/** A variable to create in the same edit as the dimension that names it. */
export interface NewDimVariable {
  name: string;
  /**
   * Raw input, stored as typed: a bare number stays in the display unit. A number
   * of degrees is the exception, see {@link degreesAsVariable}.
   */
  expr: string;
}

export type DimAssignment =
  | ({ ok: true; value: number } & NewDimVariable)
  | { ok: false; error: string };

/**
 * A number of degrees, written so the variable is worth that number. A variable
 * has no angle kind: a bare 30 in an inch drawing is 30 inches, so 762. In
 * brackets it is a formula, whose numbers are taken as they stand.
 */
const degreesAsVariable = (degrees: number, displayUnit: Unit): string =>
  displayUnit === "mm" ? `${degrees}` : `(${degrees})`;

/**
 * Read `raw` as an assignment to a dimension of type `type`. Returns null when it
 * has no `=`, so the caller falls through to its ordinary number and formula handling.
 *
 * `vars` includes the built-in keywords. A name already in it is refused:
 * redefining a variable would move every other dimension using it, and a user
 * variable silently overrides a built-in such as `stock`.
 */
export function parseDimAssignment(
  raw: string,
  displayUnit: Unit,
  vars: VarMap,
  type: DimensionType = "distance",
): DimAssignment | null {
  const eq = raw.indexOf("=");
  if (eq < 0) return null;

  const name = raw.slice(0, eq).trim();
  if (!isValidName(name)) return { ok: false, error: t("appMsgs.dimVarBadName") };
  if (vars.has(name)) return { ok: false, error: t("appMsgs.dimVarExists", { name }) };

  // The same clean-up the Variables panel applies to a value it stores.
  let expr = tidyNumbers(raw.slice(eq + 1).trim());
  if (!expr) return { ok: false, error: t("appMsgs.dimVarNoValue") };

  // A plain number first, as evaluateVariables does: a length is in the display
  // unit, and only a formula's bare numbers are millimetres.
  const typed = parseDimensionValue(type, expr, displayUnit);
  if (typed !== null && isInDegrees(type)) expr = degreesAsVariable(typed, displayUnit);
  const value = typed ?? evalExpr(expr, vars);
  if (value === null) {
    return { ok: false, error: validateExpr(expr, vars) ?? t("appMsgs.dimVarNoValue") };
  }
  if (!dimensionAccepts(type, value)) return { ok: false, error: t("appMsgs.dimVarNotPositive") };
  return { ok: true, name, expr, value };
}
