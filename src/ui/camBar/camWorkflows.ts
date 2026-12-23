/**
 * CAM High-Level Workflows.
 * Encapsulates modal dialog workflows that generate or mutate CAM operations and geometry.
 */

import { timeStamp } from "../../cam/exportName";
import { type GCodeOptions, generateGCode } from "../../cam/gcode";
import { onSeveralSheets } from "../../cam/nest/nestSheets";
import { isPluginPost } from "../../cam/postprocessors/controllers";
import { buildJobFromLayers, type LayerSkip } from "../../cam/laserJob";
import { generateMaterialTest } from "../../cam/materialTest";
import { loadLibrary } from "../../cam/toolLibrary";
import type { CAMOperation } from "../../cam/types";
import { suggestDrawingOps } from "../../generators/drawingSuggest";
import { t, tPlural } from "../../i18n";
import type { CADDocument } from "../../model/document";
import { uniqueId } from "../../model/ids";
import type { FlipPreview, StitchPreview } from "../../view/overlay";
import { openFlipDialog } from "../flipDialog";
import { openMaterialTestDialog } from "../materialTestDialog";
import { confirmDialog } from "../modal";
import { openStitchDialog } from "../stitchDialog";
import { openSuggestToolpathsDialog } from "../suggestToolpathsDialog";
import { openImageTuftDialog } from "../imageTuftDialog";
import { toast } from "../toast";

export interface CamWorkflowContext {
  doc: CADDocument;
  pushHistory?: () => void;
  renderOps: () => void;
}

export async function toolpathsFromLayersWorkflow(ctx: CamWorkflowContext): Promise<void> {
  const { doc, pushHistory, renderOps } = ctx;
  const { operations, skipped } = buildJobFromLayers(doc);

  if (operations.length === 0) {
    const why = skipped.length
      ? skipped
          .map((s) => t("layerJob.skipItem", { layer: s.layer, why: skipReason(s) }))
          .join("; ")
      : t("layerJob.noJobType");
    // Names the control in words rather than by drawing its glyph inline: the
    // button is a drawn bolt now, and a sentence that reproduces an emoji only
    // points at the right button for as long as the button IS that emoji.
    toast(t("layerJob.nothingToBuild", { why }), 4200);
    return;
  }

  if (doc.operations.length > 0) {
    const ok = await confirmDialog({
      title: t("layerJob.rebuildTitle"),
      message: tPlural("layerJob.rebuildMessage", doc.operations.length, {
        built: operations.length,
        names: operations.map((o: CAMOperation) => o.name).join(", "),
      }),
      confirmLabel: t("layerJob.rebuild"),
      danger: true,
    });
    if (!ok) return;
  }

  pushHistory?.();
  doc.operations = operations;
  doc.emitChange();
  renderOps();

  const note = skipped.length
    ? t("layerJob.skippedNote", {
        list: skipped
          .map((s) => t("layerJob.skipItem", { layer: s.layer, why: skipReason(s) }))
          .join("; "),
      })
    : "";
  toast(tPlural("layerJob.built", operations.length, { note }), skipped.length ? 4200 : 2600);
}

/** A skipped layer's reason in the reader's language. */
function skipReason(s: LayerSkip): string {
  return s.code === "wrongKind"
    ? t(`layerJob.wrongKind_${s.kind ?? "cut"}`)
    : t(`layerJob.${s.code}`);
}

/**
 * CAM ▸ Suggest Toolpaths: propose operations for the shapes that have none, show
 * the shapes the rules could not place, and add only what the user keeps ticked.
 * Mill only — the button is hidden on a laser, whose job comes from its layers.
 */
export function suggestToolpathsWorkflow(ctx: CamWorkflowContext): void {
  const { doc, pushHistory, renderOps } = ctx;
  // Your own tools, so the proposals cut with bits you have (cam/toolPick.ts).
  const suggestions = suggestDrawingOps(doc, loadLibrary());
  if (suggestions.ops.length === 0 && suggestions.skipped.length === 0) {
    toast(t("cam.suggestNothing"), 4200);
    return;
  }
  openSuggestToolpathsDialog(doc, suggestions, (chosen) => {
    pushHistory?.();
    for (const op of chosen) doc.operations.push(op);
    doc.emitChange();
    renderOps();
    toast(t("cam.suggestAdded", { n: String(chosen.length) }), 2600);
  });
}

/**
 * CAM ▸ Image to Tufting: a picture becomes one layer and one Tuft Fill per
 * yarn. Tufting only — the button is hidden on every other machine.
 */
export function imageToTuftingWorkflow(ctx: CamWorkflowContext): void {
  const { doc, pushHistory, renderOps } = ctx;
  openImageTuftDialog({ doc, pushHistory, onDone: () => renderOps() });
}

export function runMaterialTestWorkflow(ctx: CamWorkflowContext): void {
  const { doc, pushHistory, renderOps } = ctx;
  openMaterialTestDialog((cfg) => {
    // Place the grid so it (and its left/bottom labels) sit in positive space.
    const ts = Math.max(2, Math.min(cfg.cellSize * 0.4, 6));
    const origin = { x: ts * 3.2 + 5, y: ts + cfg.cellSize * 0.15 + 5 };
    const { entities, operations } = generateMaterialTest({ ...cfg, origin });
    if (entities.length === 0) return;

    pushHistory?.();
    for (const e of entities) {
      e.layerId = doc.activeLayerId;
      doc.entities.push(e);
    }
    doc.groups.push({
      id: uniqueId("grp"),
      name: "Material Test",
      entityIds: entities.map((e) => e.id),
    });
    for (const op of operations) doc.operations.push(op);
    doc.emitChange();
    renderOps();
  });
}

export function openFlipWorkflow(
  ctx: CamWorkflowContext,
  onFlipPreview?: (p: FlipPreview | null) => void,
): void {
  const { doc, pushHistory, renderOps } = ctx;
  if (doc.machineKind !== "mill") {
    toast(t("layerJob.flipMillOnly"));
    return;
  }
  openFlipDialog({
    doc,
    pushHistory,
    onPreview: (p) => onFlipPreview?.(p),
    onDone: () => renderOps(),
  });
}

export function openStitchWorkflow(
  doc: CADDocument,
  gcodeOpts: GCodeOptions,
  projectName: string,
  onStitchPreview?: (p: StitchPreview | null) => void,
): void {
  if (doc.operations.length === 0) {
    toast(t("layerJob.nothingToTile"));
    return;
  }
  if (doc.machineKind !== "mill") {
    toast(t("layerJob.stitchMillOnly"));
    return;
  }
  if (onSeveralSheets(doc)) {
    toast(t("layerJob.stitchOneSheet"), 6000);
    return;
  }
  // Tiling cuts the GRBL program into pieces; a post plugin's program would be a different file.
  if (isPluginPost(gcodeOpts.postProcessor ?? "")) {
    toast(t("layerJob.stitchNoPluginPost"), 6000);
    return;
  }
  const gcode = generateGCode(doc.operations, doc, gcodeOpts);
  openStitchDialog({
    gcode,
    doc,
    baseName: `${projectName}_tiles_${timeStamp()}`,
    onPreview: (p) => onStitchPreview?.(p),
  });
}
