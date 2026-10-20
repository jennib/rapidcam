/**
 * What if the stock were thicker or thinner? The drawing check, run on copies.
 *
 * Changing the stock is the perturbation the notes found the most defects with:
 * an operation whose depth is written as a number instead of following the stock
 * stays right for the stock it was drawn on and is wrong for any other. The copy
 * is made the way the app makes one (save, then load), the stock is changed, the
 * operation expressions are re-resolved the way the solver does it, and the
 * copy's program is checked. The document the user has open is never touched.
 */
import { generateGCode } from "./gcode";
import { CADDocument, builtinContext } from "../model/document";
import { evaluateAll } from "../model/variables";
import { applyFile, serializeDoc } from "../io/fileio";
import { type CheckRow, type DrawingCheckSummary, checkProgram, summarize } from "./drawingCheck";

export interface WhatIfResult {
  /** The stock thickness the copy was checked at, in mm. */
  thickness: number;
  summary: DrawingCheckSummary;
}

/** A copy of `doc` with its stock thickness changed and its operations re-resolved. */
export function documentWithStock(doc: CADDocument, thickness: number): CADDocument {
  const copy = new CADDocument({ width: doc.canvas.width, height: doc.canvas.height });
  applyFile(copy, serializeDoc(doc, "what-if"));
  copy.stockThickness = thickness;
  evaluateAll(copy.variables, copy.dimensions, copy.displayUnit, builtinContext(copy), copy.operations);
  return copy;
}

/**
 * The thicknesses a what-if tries: 20% thicker and 20% thinner than the stock is
 * now, to 0.1 mm. Both sides, because a number that is right for one is often
 * wrong for the other.
 */
export function whatIfThicknesses(current: number): number[] {
  const round = (v: number): number => Math.round(v * 10) / 10;
  return [round(current * 1.2), round(current * 0.8)].filter((v) => v > 0 && v !== current);
}

/**
 * A profile that goes through the stock it was drawn on, but whose depth is a
 * frozen number, stops going through a thicker stock: the part stays attached.
 * The check cannot see that, because the drawing says the same depth. Only the
 * what-if can, by comparing the two. Tabbed profiles count the same: their tabs
 * are measured from the stock bottom, so a floor short of it is still a web. A
 * depth written as a formula of the stock follows the stock and is left alone.
 */
function frozenThroughRows(base: CADDocument, copy: CADDocument, thickness: number): CheckRow[] {
  const rows: CheckRow[] = [];
  for (const o of copy.operations) {
    const b = base.operations.find((x) => x.id === o.id);
    if (!b || o.type !== "profile") continue;
    if (o.paramExprs?.depth) continue;
    const throughAtBase = b.depth <= -base.stockThickness + 0.01;
    const throughAtCopy = o.depth <= -thickness + 0.01;
    if (throughAtBase && !throughAtCopy) {
      rows.push({
        op: o.name,
        kind: "through",
        programValue: o.depth,
        designValue: thickness,
        entityIds: o.entityIds,
      });
    }
  }
  return rows;
}

/** Check the document at each thickness, using `generate` to make each copy's program. */
export function whatIfStock(
  doc: CADDocument,
  thicknesses: number[],
  generate: (copy: CADDocument) => string,
): WhatIfResult[] {
  return thicknesses.map((thickness) => {
    const copy = documentWithStock(doc, thickness);
    const summary = summarize(checkProgram(copy, generate(copy)));
    summary.findings.push(...frozenThroughRows(doc, copy, thickness));
    return { thickness, summary };
  });
}

/** The default generator for a what-if: the same program the export would post. */
export function generateForWhatIf(copy: CADDocument, opts: Parameters<typeof generateGCode>[2]): string {
  return generateGCode(copy.operations, copy, opts);
}
