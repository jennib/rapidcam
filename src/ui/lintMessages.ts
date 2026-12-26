/**
 * Localized text for the pre-flight linter's findings. `cam/lint.ts`,
 * `cam/machinability.ts` and `cam/laser/laserLinter.ts` are headless (the CLI
 * and MCP server run them too — `test/i18n.test.ts`'s "headless code stays
 * English" pins it), so their `LintFinding.message` stays English and the UI
 * looks each one up here by `i18nKey` (or `code`, when a finding has only one
 * sentence shape), falling back to `message` when the lookup can't fill it in.
 *
 * Mirrors `generatorLabels.ts`'s `noteText()` — same shape, same fallback rule
 * — with two additions:
 *  - a finding can carry TWO independent plural counts (e.g. "N hidden objects
 *    are assigned to M toolpaths"), and `t()`/`tPlural()` only select one form
 *    per call. `params.toolpathCount`, when present, is resolved to its own
 *    word first and spliced in as `{toolpathWord}` before the outer template's
 *    own (single) pluralization runs.
 *  - a finding can aggregate a variable-length list of independent
 *    sub-problems (`items`/`extraItems`) rather than one fixed sentence — each
 *    resolved on its own and joined before it fills the outer template's
 *    `{problems}`/`{extra}` placeholder.
 */

import type { LintFinding, LintFix } from "../cam/lint";
import { isMaterialId } from "../cam/materials";
import { t, tPlural } from "../i18n";
import type { CADDocument } from "../model/document";
import type { FingerJointDef } from "../model/fingerJoint";
import { jointProblem } from "../model/jointProblem";
import { materialLabel } from "./materialLabels";

/**
 * A second, independent plural — resolved before the main template fills in.
 * `toolpathCount` selects a form for `{toolpathWord}` ("toolpath"/"toolpaths")
 * and `{toolpathWillCut}` ("will cut", invariant in English but not in every
 * language: French conjugates on the SUBJECT — how many toolpaths — not on
 * how many shapes they cut, which is what the main template's own `count`
 * tracks instead).
 */
function withToolpathWord(
  params: Record<string, string | number> | undefined,
): Record<string, string | number> | undefined {
  if (!params || typeof params.toolpathCount !== "number") return params;
  return {
    ...params,
    toolpathWord: tPlural("lintFindings._toolpathNoun", params.toolpathCount),
    toolpathWillCut: tPlural("lintFindings._toolpathWillCut", params.toolpathCount),
  };
}

/**
 * The toolpath a move-stream finding names (`params.opName`), as a phrase that
 * slots into the sentence: `, in toolpath "Outline"` in English, its own
 * punctuation and quotes elsewhere. Empty when the move is in no named toolpath,
 * so the template's `{opPhrase}` always has a value.
 */
function withOpPhrase(
  params: Record<string, string | number> | undefined,
): Record<string, string | number> | undefined {
  if (!params) return params;
  const name = typeof params.opName === "string" ? params.opName : "";
  return { ...params, opPhrase: name ? t("lintFindings._inToolpath", { name }) : "" };
}

/** A `materialId` param becomes `material`, the group's name in the reader's language. */
function withMaterialName(
  params: Record<string, string | number> | undefined,
): Record<string, string | number> | undefined {
  if (!params || !isMaterialId(params.materialId)) return params;
  return { ...params, material: materialLabel(params.materialId) };
}

/** A `jointReason` param becomes `reason`, why the joint is not drawn, in the reader's language. */
function withJointReason(
  params: Record<string, string | number> | undefined,
): Record<string, string | number> | undefined {
  if (!params || typeof params.jointReason !== "string") return params;
  return { ...params, reason: t(`fingerJoint.problem.${params.jointReason}` as never, params) };
}

/** "This joint is not drawn: …", for the drawing and the Finger Joint tool. Empty when it is drawn. */
export function jointReasonText(doc: CADDocument, j: FingerJointDef): string {
  const info = jointProblem(doc, j);
  if (!info) return "";
  const { reason, ...sizes } = info;
  return t("fingerJoint.statusProblem", { reason: t(`fingerJoint.problem.${reason}` as never, sizes) });
}

type Item = NonNullable<LintFinding["items"]>[number];

/** One item's own template, under the shared `_items` namespace. */
function itemText(it: Item): string {
  const key = `lintFindings._items.${it.key}`;
  const s = it.count !== undefined ? tPlural(key, it.count, it.params) : t(key, it.params);
  // No English fallback per item (unlike the finding-level one): the source
  // always pairs an item with dictionary entries in the same commit, so a miss
  // here means a typo, not an intentionally-uncovered finding — surfacing the
  // key is more legible for catching that than silently dropping the clause.
  return s;
}

/** `items`, joined for a `{problems}`-shaped placeholder folded into a sentence. */
function resolveItems(items: LintFinding["items"]): string | undefined {
  if (!items || items.length === 0) return undefined;
  return items.map(itemText).join("; ");
}

/** `extraItems`, comma-joined and wrapped as " (…)" for an `{extra}` placeholder — "" when empty. */
function resolveExtraItems(items: LintFinding["extraItems"]): string {
  if (!items || items.length === 0) return "";
  return ` (${items.map(itemText).join(", ")})`;
}

/** A pre-flight finding's message in the reader's language; its English otherwise. */
export function lintMessage(f: LintFinding): string {
  const key = `lintFindings.${f.i18nKey ?? f.code}`;
  let params = withJointReason(withMaterialName(withOpPhrase(withToolpathWord(f.params))));
  const problems = resolveItems(f.items);
  if (problems !== undefined) params = { ...params, problems };
  if (f.extraItems) params = { ...params, extra: resolveExtraItems(f.extraItems) };
  const s = typeof params?.count === "number" ? tPlural(key, params.count, params) : t(key, params);
  return s.startsWith(key) ? f.message : s;
}

/**
 * The label of the button that applies a finding's one-click fix, in the reader's
 * language. Null when the finding offers none.
 */
export function lintFixLabel(f: { fix?: LintFix }): string | null {
  if (!f.fix) return null;
  switch (f.fix.kind) {
    case "drill-to-profile-inside":
      return tPlural("preflight.fixDrillToProfile", f.fix.entityIds.length);
    case "drill-tip-through":
      return t("preflight.fixDrillTip");
  }
}
