/**
 * `name=value` typed into a dimension: create the variable and bind the dimension
 * to it, as Fusion does. Shared by the two places a dimension value can be typed,
 * the on-canvas editor and the properties panel.
 */

import { evalExpr, validateExpr, type VarMap } from "../core/expr";
import { parseLength, type Unit } from "../core/units";
import { t } from "../i18n";
import { isValidName } from "../model/variables";

/** A variable to create in the same edit as the dimension that names it. */
export interface NewDimVariable {
  name: string;
  /** Raw input, stored as typed: a bare number stays in the display unit. */
  expr: string;
}

export type DimAssignment =
  | ({ ok: true; value: number } & NewDimVariable)
  | { ok: false; error: string };

/**
 * Read `raw` as an assignment. Returns null when it has no `=`, so the caller
 * falls through to its ordinary number and formula handling.
 *
 * `vars` includes the built-in keywords. A name already in it is refused:
 * redefining a variable would move every other dimension using it, and a user
 * variable silently overrides a built-in such as `stock`.
 */
export function parseDimAssignment(
  raw: string,
  displayUnit: Unit,
  vars: VarMap,
): DimAssignment | null {
  const eq = raw.indexOf("=");
  if (eq < 0) return null;

  const name = raw.slice(0, eq).trim();
  if (!isValidName(name)) return { ok: false, error: t("appMsgs.dimVarBadName") };
  if (vars.has(name)) return { ok: false, error: t("appMsgs.dimVarExists", { name }) };

  // The same clean-up the Variables panel applies to a value it stores.
  const expr = raw
    .slice(eq + 1)
    .trim()
    .replace(/(\d+),(\d+)/g, "$1.$2")
    .replace(/\b0+(?=[1-9])/g, "");
  if (!expr) return { ok: false, error: t("appMsgs.dimVarNoValue") };

  // parseLength first, as evaluateVariables does: a plain number is in the
  // display unit, and only a formula's bare numbers are millimetres.
  const value = parseLength(expr, displayUnit) ?? evalExpr(expr, vars);
  if (value === null) {
    return { ok: false, error: validateExpr(expr, vars) ?? t("appMsgs.dimVarNoValue") };
  }
  if (value <= 0) return { ok: false, error: t("appMsgs.dimVarNotPositive") };
  return { ok: true, name, expr, value };
}
