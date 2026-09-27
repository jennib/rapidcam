/**
 * V-carve inlay fit section — the four numbers that make a plug seat in a
 * pocket, plus the radial-clearance readout (the glue gap the part actually
 * feels, which is what a Vectric user thinks in).
 */

import { minimumMaleBoard, radialClearance } from "../../../../cam/inlay";
import type { CADDocument } from "../../../../model/document";
import { dSection, lenU, paramRow } from "../dialogDom";
import type { OpDialogEvents, OpState } from "../opDialogState";
import { t } from "../../../../i18n";

export interface InlaySectionController {
  root: HTMLElement;
  update: () => void;
}

export function buildInlaySection(
  doc: CADDocument,
  state: OpState,
  events: OpDialogEvents,
): InlaySectionController {
  const du = doc.displayUnit;
  const sec = dSection(t("toolpath.inlayTitle"));

  // The radial clearance is what the glue gap actually IS between the parts — a
  // Vectric user thinks in this number, so it reads out beside the gap.
  const clearance = document.createElement("div");
  clearance.style.cssText = "font-size:11px;color:var(--accent);padding:2px 0 6px 0;";

  // The plug's board is NOT the pocket's board: the male clears a field around
  // the design, so it needs `inlayMargin` more on every side and enough
  // thickness to take pocket + saw allowance. The document models one stock, so
  // nothing downstream can check board B — saying the number is what we can do.
  const boardNote = document.createElement("div");
  boardNote.style.cssText = "font-size:11px;color:var(--muted);padding:0 0 6px 0;";

  const updateClearance = (): void => {
    const r = radialClearance(state.glueGap, state.vAngle);
    clearance.textContent = t("toolpath.inlayClearance", {
      gap: `${state.glueGap}${du}`,
      angle: state.vAngle,
      space: lenU(r, doc),
    });

    const min = minimumMaleBoard(state.entityIds, doc, {
      pocketDepth: state.pocketDepth,
      sawAllowance: state.sawAllowance,
      inlayMargin: state.inlayMargin,
    });
    boardNote.textContent = min
      ? t("toolpath.inlayBoardNote", {
          w: lenU(min.widthMM, doc),
          h: lenU(min.heightMM, doc),
          t: lenU(min.thicknessMM, doc),
        })
      : "";
    boardNote.style.display = min ? "" : "none";
  };

  const pocketRow = paramRow(
    doc,
    state,
    "pocketDepth",
    t("toolpath.pocketDepth", { unit: du }),
    () => state.pocketDepth,
    (v) => {
      state.pocketDepth = v;
    },
    "len",
  );

  const glueRow = paramRow(
    doc,
    state,
    "glueGap",
    t("toolpath.glueGap", { unit: du }),
    () => state.glueGap,
    (v) => {
      state.glueGap = v;
      updateClearance();
    },
    "len",
    { onChange: updateClearance },
  );

  const sawRow = paramRow(
    doc,
    state,
    "sawAllowance",
    t("toolpath.sawAllowance", { unit: du }),
    () => state.sawAllowance,
    (v) => {
      state.sawAllowance = v;
    },
    "len",
  );

  const marginRow = paramRow(
    doc,
    state,
    "inlayMargin",
    t("toolpath.inlayMargin", { unit: du }),
    () => state.inlayMargin,
    (v) => {
      state.inlayMargin = v;
    },
    "len",
  );

  sec.appendChild(pocketRow.el);
  sec.appendChild(glueRow.el);
  sec.appendChild(clearance);
  sec.appendChild(sawRow.el);
  sec.appendChild(marginRow.el);
  sec.appendChild(boardNote);

  // The readout depends on the V-bit angle chosen in the tool section, so it
  // refreshes when that changes too.
  events.onCutGeometryChanged(updateClearance);
  updateClearance();

  const update = (): void => {
    sec.style.display = state.combo === "inlay" ? "" : "none";
    if (state.combo === "inlay") updateClearance();
  };

  return { root: sec, update };
}
