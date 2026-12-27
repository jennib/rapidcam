/**
 * What pre-flight holds one side of a two-sided job to.
 *
 * Each side is a program of its own, cut from its own face, so it is checked against its
 * own toolpaths. Checked against the whole drawing, a pocket in the bottom counted as
 * material already gone from the top: a cut that starts too deep on this side was let
 * through because of a pocket on the other, and a good one was reported as cutting air.
 */

import type { CADDocument } from "../model/document";
import { buildSideB, cloneDoc, flipUsesPins, opFace, pinOpName } from "./flip";
import { buildLintContext, type LintContext } from "./lint";
import { nameInProgram } from "./postprocessors/base";

/** The {@link LintContext} of side "a" (the top, as drawn) or "b" (the bottom, mirrored). */
export function flipLintContext(
  doc: CADDocument,
  side: "a" | "b",
  opts: Parameters<typeof buildLintContext>[1] = {},
): LintContext {
  const face = side === "a" ? "top" : "bottom";
  const cut = (side === "b" && buildSideB(doc)?.doc) || cloneDoc(doc);
  cut.operations = cut.operations.filter((op) => opFace(op) === face);
  const ctx = buildLintContext(cut, opts);
  return {
    ...ctx,
    job: doc,
    // Clamps are bolted to the table: they do not turn over with the part.
    fixtures: buildLintContext(doc, opts).fixtures,
    ...(side === "a" ? { pointAllowance: withPins(ctx.pointAllowance, doc) } : {}),
  };
}

/**
 * The pin holes go into the spoilboard on purpose. They alone: allowed to the whole
 * program, it would excuse a pocket cut that much too deep.
 */
function withPins(
  allowance: ReadonlyMap<string, number> | undefined,
  doc: CADDocument,
): Map<string, number> {
  const out = new Map(allowance);
  if (doc.flip && flipUsesPins(doc)) {
    const name = nameInProgram(pinOpName(doc.flip));
    // Two toolpaths of one name share the smaller, as in pointAllowances.
    out.set(name, Math.min(out.get(name) ?? Infinity, doc.flip.pinDepth));
  }
  return out;
}
