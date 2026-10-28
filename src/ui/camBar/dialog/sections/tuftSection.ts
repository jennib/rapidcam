/**
 * Tufting section: what a tufting toolpath — one yarn — asks for. The stitch
 * speed for both types; row spacing, direction and outline for a fill; and the
 * stop to change yarn before it.
 *
 * Everything else a tufting job needs (how far the needle goes in, how the gun
 * turns, how it is switched) is the MACHINE's, in Machine Settings, so this
 * section is short on purpose.
 */
import { CAM_TERMS } from "../../../../cam/camTerms";
import type { CADDocument } from "../../../../model/document";
import { t } from "../../../../i18n";
import { TUFT_FILL_DIRECTIONS, tuftFillDirection } from "../../tuftLabels";
import { dField, dSection, paramRow } from "../dialogDom";
import type { OpState } from "../opDialogState";

export function buildTuftSection(
  doc: CADDocument,
  state: OpState,
): { root: HTMLElement; update: () => void } {
  const sec = dSection(t("tufting.toolpathTitle"));

  const feed = paramRow(
    doc,
    state,
    "feedrate",
    t("tufting.stitchSpeed", { unit: doc.displayUnit }),
    () => state.feedrate,
    (v) => {
      state.feedrate = v;
    },
    "feed",
    { help: CAM_TERMS.tuftStitchSpeed },
  );
  sec.appendChild(feed.el);

  const spacing = paramRow(
    doc,
    state,
    "tuftRowSpacing",
    t("tufting.rowSpacing", { unit: doc.displayUnit }),
    () => state.tuftRowSpacing,
    (v) => {
      state.tuftRowSpacing = v;
    },
    "len",
    { help: CAM_TERMS.tuftRowSpacing },
  );
  sec.appendChild(spacing.el);

  const dirSel = document.createElement("select");
  dirSel.className = "dim";
  dirSel.dataset.testid = "tuft-fill-direction";
  for (const d of TUFT_FILL_DIRECTIONS) {
    const o = document.createElement("option");
    o.value = String(d.angle);
    o.textContent = t(d.key);
    dirSel.appendChild(o);
  }
  // An angle from a file that the list doesn't offer keeps its own option, so
  // opening and applying the dialog never quietly turns it into another.
  const listed = tuftFillDirection(state.tuftFillAngle);
  if (!listed) {
    const o = document.createElement("option");
    o.value = String(state.tuftFillAngle);
    o.textContent = `${state.tuftFillAngle}°`;
    dirSel.appendChild(o);
  }
  dirSel.value = String(listed ? listed.angle : state.tuftFillAngle);
  dirSel.addEventListener("change", () => {
    state.tuftFillAngle = Number(dirSel.value);
  });
  const dirRow = dField(t("tufting.fillDirection"), dirSel, CAM_TERMS.tuftFillDirection);
  sec.appendChild(dirRow);

  const outlineChk = document.createElement("input");
  outlineChk.type = "checkbox";
  outlineChk.className = "settings-checkbox";
  outlineChk.checked = state.tuftOutline;
  outlineChk.addEventListener("change", () => {
    state.tuftOutline = outlineChk.checked;
  });
  const outlineRow = dField(t("tufting.outlineFirst"), outlineChk, CAM_TERMS.tuftOutline);
  sec.appendChild(outlineRow);

  const pauseChk = document.createElement("input");
  pauseChk.type = "checkbox";
  pauseChk.className = "settings-checkbox";
  pauseChk.checked = state.tuftPause;
  pauseChk.addEventListener("change", () => {
    state.tuftPause = pauseChk.checked;
  });
  sec.appendChild(dField(t("tufting.pauseBefore"), pauseChk, CAM_TERMS.tuftPause));

  const update = (): void => {
    feed.syncView();
    spacing.syncView();
    const fill = state.combo === "tuft-fill";
    for (const el of [spacing.el, dirRow, outlineRow]) el.style.display = fill ? "" : "none";
  };
  update();
  return { root: sec, update };
}
