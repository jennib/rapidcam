/**
 * Drag knife section: everything a Drag Knife toolpath asks for, in one place.
 *
 * A knife replaces the Tool and Cut sections outright rather than hiding rows
 * in them: it has no diameter, no spindle speed, no stepdown, no start depth,
 * no coolant, and nothing a tool-library cutter could fill in. What it does
 * have — the blade offset, the corner tolerance and the swivel depth — means
 * nothing to any other type. So the type switch swaps sections (see
 * opDialog.ts updateAllSections), the way a tufting job swaps in its own.
 */
import { CAM_TERMS } from "../../../../cam/camTerms";
import type { CADDocument } from "../../../../model/document";
import { t } from "../../../../i18n";
import { dSection, paramRow } from "../dialogDom";
import type { OpState } from "../opDialogState";

export function buildDragKnifeSection(
  doc: CADDocument,
  state: OpState,
): { root: HTMLElement; update: () => void } {
  const sec = dSection(t("dragKnife.title"));
  const u = doc.displayUnit;

  const note = document.createElement("div");
  note.className = "tp-type-pairs";
  note.dataset.testid = "drag-knife-note";
  note.textContent = t("dragKnife.note");
  sec.appendChild(note);

  const rows = [
    paramRow(
      doc,
      state,
      "toolNumber",
      t("toolpath.toolNumber"),
      () => state.toolNumber,
      (v) => {
        state.toolNumber = v;
      },
      undefined,
      { help: CAM_TERMS.toolNumber },
    ),
    paramRow(
      doc,
      state,
      "dragKnifeOffset",
      t("dragKnife.offset", { unit: u }),
      () => state.dragKnifeOffset,
      (v) => {
        state.dragKnifeOffset = v;
      },
      "len",
      { help: CAM_TERMS.dragKnifeOffset },
    ),
    paramRow(
      doc,
      state,
      "depth",
      t("toolpath.depth", { unit: u }),
      () => state.dragKnifeDepth,
      (v) => {
        state.dragKnifeDepth = v;
      },
      "len",
      { help: CAM_TERMS.dragKnifeDepth },
    ),
    paramRow(
      doc,
      state,
      "dragKnifeSwivelDepth",
      t("dragKnife.swivelDepth", { unit: u }),
      () => state.dragKnifeSwivelDepth,
      (v) => {
        state.dragKnifeSwivelDepth = v;
      },
      "len",
      { help: CAM_TERMS.dragKnifeSwivelDepth },
    ),
    paramRow(
      doc,
      state,
      "dragKnifeAngle",
      t("dragKnife.angle"),
      () => state.dragKnifeAngle,
      (v) => {
        state.dragKnifeAngle = v;
      },
      undefined,
      { help: CAM_TERMS.dragKnifeAngle },
    ),
    paramRow(
      doc,
      state,
      "feedrate",
      t("toolpath.feedrate", { unit: u }),
      () => state.feedrate,
      (v) => {
        state.feedrate = v;
      },
      "feed",
      { help: CAM_TERMS.feedRate },
    ),
    paramRow(
      doc,
      state,
      "plungeRate",
      t("toolpath.plungerate", { unit: u }),
      () => state.plungeRate,
      (v) => {
        state.plungeRate = v;
      },
      "feed",
      { help: CAM_TERMS.plungeRate },
    ),
    paramRow(
      doc,
      state,
      "safeZ",
      t("toolpath.safeZ", { unit: u }),
      () => state.safeZ,
      (v) => {
        state.safeZ = v;
      },
      "len",
      { help: CAM_TERMS.safeZ },
    ),
  ];
  for (const r of rows) sec.appendChild(r.el);

  const update = (): void => {
    // The feed, plunge, tool number and retract are shared with the Tool
    // section; a value typed there before the type was switched shows here.
    for (const r of rows) r.syncView();
  };
  update();
  return { root: sec, update };
}
