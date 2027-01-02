/**
 * What a person typed into a toolpath's number box: a number, or a formula to keep.
 *
 * One reader for the toolpath form and the toolpath list, so that `1/8 + 1/16` is the same
 * depth in both.
 */

import { evalExpr } from "../../core/expr";
import { typedFormula, typedLength } from "../../core/inchFormula";
import { toMM, type Unit } from "../../core/units";
import { type CADDocument, formulaNames } from "../../model/document";

export type TypedParam =
  | { mm: number; expr?: undefined }
  /** `mm` is what the formula comes to now, or null when it cannot be read. */
  | { mm: number | null; expr: string };

export function isPlainNumber(s: string): boolean {
  const trimmed = s.trim();
  if (trimmed === "") return false;
  return Number.isFinite(parseFloat(trimmed)) && !Number.isNaN(Number(trimmed));
}

/** `unit` is the one a bare number is in; null for a count, an angle or a speed, which have none. */
export function readTypedParam(raw: string, doc: CADDocument, unit: Unit | null): TypedParam {
  const text = raw.trim();
  const length = unit ? typedLength(text, unit) : null;
  if (length !== null) return { mm: length };
  if (isPlainNumber(text)) return { mm: unit ? toMM(parseFloat(text), unit) : parseFloat(text) };
  const names = formulaNames(doc);
  const expr = unit ? typedFormula(text, unit, names) : text;
  return { expr, mm: evalExpr(expr, names.vars) };
}
