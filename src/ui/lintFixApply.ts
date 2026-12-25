/**
 * Applying a pre-flight finding's one-click fix, shared by every box that lists
 * findings: the export preview, the plain pre-flight box, and the box that reviews
 * a file just opened. One place, so the three cannot drift into three different
 * meanings of the same button.
 *
 * The plan itself is headless (`cam/lintFix.ts`); this is the UI half: the name the
 * new toolpath gets, the undo step, and the sentence that says what changed.
 */
import { track } from "../analytics";
import type { LintFix } from "../cam/lint";
import { applyDrillToProfileInside, planDrillTipThrough, planDrillToProfileInside } from "../cam/lintFix";
import { t, tPlural } from "../i18n";
import type { CADDocument } from "../model/document";
import { AUTO_NAME_RE, autoName } from "./camBarHelpers";
import { lintFixLabel } from "./lintMessages";
import { toast } from "./toast";

/** Which box the button was in, for the analytics event. */
export type LintFixSurface = "preview" | "preflight" | "open";

/**
 * Apply a fix to `doc` as one undo step and say what changed. False when it no
 * longer applies (the toolpath was edited after the check ran): nothing is
 * changed then and no undo step is spent, and the toast says so, rather than a
 * button that silently does nothing.
 */
export function applyLintFix(
  doc: CADDocument,
  fix: LintFix,
  where: LintFixSurface,
  pushHistory?: () => void,
): boolean {
  if (fix.kind === "drill-tip-through") return applyTipThrough(doc, fix, where, pushHistory);
  const plan = fix.kind === "drill-to-profile-inside" ? planDrillToProfileInside(doc, fix) : null;
  if (!plan) {
    toast(t("preflight.fixStale"), 4200);
    return false;
  }
  // A drill the owner named keeps its name when the profile replaces it whole:
  // "Screw holes" is still what those holes are. An automatic "Drill 1" is not.
  const name =
    plan.allMoved && !AUTO_NAME_RE.test(plan.drill.name) ? plan.drill.name : autoName("profile-inside", doc);
  pushHistory?.();
  const op = applyDrillToProfileInside(doc, plan, name);
  doc.emitChange();
  track("lint_fix", { kind: fix.kind, where });
  toast(
    tPlural(plan.allMoved ? "preflight.fixedDrillToProfileAll" : "preflight.fixedDrillToProfile", plan.ids.length, {
      from: plan.drill.name,
      to: op.name,
    }),
    4200,
  );
  return true;
}

function applyTipThrough(
  doc: CADDocument,
  fix: LintFix,
  where: LintFixSurface,
  pushHistory?: () => void,
): boolean {
  const op = planDrillTipThrough(doc, fix);
  if (!op) {
    toast(t("preflight.fixStale"), 4200);
    return false;
  }
  pushHistory?.();
  op.drillTipThrough = true;
  doc.emitChange();
  track("lint_fix", { kind: fix.kind, where });
  toast(t("preflight.fixedDrillTip", { name: op.name }), 4200);
  return true;
}

/**
 * One button per fix, for `confirmDialog`'s `actions`. The box's text lists every
 * finding, so with more than one button each names the toolpath it is for, the way
 * the finding's own sentence opens.
 */
export function lintFixActions(
  fixes: LintFix[],
  doc: CADDocument,
  choose: (fix: LintFix) => void,
): { label: string; run: () => void }[] {
  return fixes.map((fix) => {
    const label = lintFixLabel({ fix }) ?? "";
    const name = doc.operations.find((o) => o.id === fix.opId)?.name;
    return {
      label: fixes.length > 1 && name !== undefined ? t("preflight.fixFor", { name, label }) : label,
      run: () => choose(fix),
    };
  });
}
