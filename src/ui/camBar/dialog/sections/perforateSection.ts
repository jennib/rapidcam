/**
 * Perforate section (laser profile/cut ops only) — the beam analogue of the
 * mill's tabs/bridges section, but a beam has no Z to lift over a bridge, so
 * the control asks for gaps rather than a tab height.
 */
import type { CADDocument } from "../../../../model/document";
import type { OpDialogEvents, OpState } from "../opDialogState";
import { dSection, dField, paramRow } from "../dialogDom";
import { CAM_TERMS } from "../../../../cam/camTerms";
import { t } from "../../../../i18n";

export function buildPerforateSection(
  doc: CADDocument,
  state: OpState,
  _events: OpDialogEvents,
): { root: HTMLElement; update: () => void } {
  const sec = dSection(t("toolpath.perforateTitle"));

  const enabledWrap = document.createElement("div");
  enabledWrap.style.cssText = "display:flex;align-items:center;gap:8px;margin-bottom:6px;";
  const enabledCb = document.createElement("input");
  enabledCb.type = "checkbox";
  enabledCb.checked = state.perforateEnabled;
  const enabledLbl = document.createElement("label");
  enabledLbl.textContent = t("toolpath.enablePerforate");
  enabledLbl.style.cssText = "font-size:12px;cursor:pointer;";
  enabledLbl.addEventListener("click", () => {
    enabledCb.click();
  });
  enabledWrap.append(enabledCb, enabledLbl);
  sec.appendChild(enabledWrap);

  const strategySel = document.createElement("select");
  strategySel.className = "unit";
  for (const [v, l] of [
    ["count", t("toolpath.perforateByCount")],
    ["spacing", t("toolpath.perforateBySpacing")],
  ] as const) {
    const o = document.createElement("option");
    o.value = v;
    o.textContent = l;
    strategySel.appendChild(o);
  }
  strategySel.value = state.perforateStrategy;
  const strategyRow = dField(t("toolpath.perforateBy"), strategySel, CAM_TERMS.perforate);

  const countRow = paramRow(
    doc,
    state,
    "perforateCount",
    t("toolpath.perforateCount"),
    () => state.perforateCount,
    (v) => {
      state.perforateCount = v;
    },
    undefined,
  );
  const spacingRow = paramRow(
    doc,
    state,
    "perforateSpacing",
    t("toolpath.perforateSpacing", { unit: doc.displayUnit }),
    () => state.perforateSpacing,
    (v) => {
      state.perforateSpacing = v;
    },
    "len",
  );
  const gapWidthRow = paramRow(
    doc,
    state,
    "perforateGapWidth",
    t("toolpath.perforateGapWidth", { unit: doc.displayUnit }),
    () => state.perforateGapWidth,
    (v) => {
      state.perforateGapWidth = v;
    },
    "len",
    { help: CAM_TERMS.perforate },
  );
  sec.appendChild(strategyRow);
  sec.appendChild(countRow.el);
  sec.appendChild(spacingRow.el);
  sec.appendChild(gapWidthRow.el);

  const update = () => {
    const isCut = state.combo === "profile-outside" || state.combo === "profile-inside";
    sec.style.display = isCut ? "" : "none";
    const fieldsOn = isCut && state.perforateEnabled;
    const byCount = state.perforateStrategy !== "spacing";
    strategyRow.style.display = fieldsOn ? "" : "none";
    countRow.el.style.display = fieldsOn && byCount ? "" : "none";
    spacingRow.el.style.display = fieldsOn && !byCount ? "" : "none";
    gapWidthRow.el.style.display = fieldsOn ? "" : "none";
  };
  strategySel.addEventListener("change", () => {
    state.perforateStrategy = strategySel.value as "count" | "spacing";
    update();
  });
  update();

  enabledCb.addEventListener("change", () => {
    state.perforateEnabled = enabledCb.checked;
    update();
  });

  return { root: sec, update };
}
