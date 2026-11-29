/**
 * Lead-in / Lead-out section (profile ops only).
 */
import type { CADDocument } from "../../../../model/document";
import { CAM_TERMS } from "../../../../cam/camTerms";
import type { LeadType } from "../../../../cam/types";
import type { OpState } from "../opDialogState";
import { attachDisclosure, dSection, dField, markAdvanced, paramRow } from "../dialogDom";
import { t } from "../../../../i18n";

export function buildLeadSection(
  doc: CADDocument,
  state: OpState,
): { root: HTMLElement; update: () => void } {
  const leadSec = dSection(t("toolpath.leadTitle"));
  const leadTypes: [LeadType, string][] = [
    ["none", t("toolpath.leadNone")],
    ["linear", t("toolpath.leadLinear")],
    ["arc", t("toolpath.leadArc")],
  ];

  const makeLeadSelect = (get: () => string, set: (v: LeadType) => void) => {
    const sel = document.createElement("select");
    sel.className = "unit";
    for (const [v, l] of leadTypes) {
      const o = document.createElement("option");
      o.value = v;
      o.textContent = l;
      sel.appendChild(o);
    }
    sel.value = get();
    sel.addEventListener("change", () => {
      set(sel.value as LeadType);
      update();
    });
    return sel;
  };

  const liSel = makeLeadSelect(
    () => state.leadInType,
    (v) => {
      state.leadInType = v;
    },
  );
  // Every row here is advanced: both leads default to None, so on a default
  // profile this section is four controls saying "off" twice. The section
  // header stays visible with its own "Show 2 more" link rather than the
  // section vanishing — someone looking for a lead-in can still find where it
  // lives.
  leadSec.appendChild(markAdvanced(dField(t("toolpath.leadIn"), liSel, CAM_TERMS.leadIn)));
  const liLenRow = paramRow(
    doc,
    state,
    "leadInLen",
    t("toolpath.leadInLength", { unit: doc.displayUnit }),
    () => state.leadInLen,
    (v) => {
      state.leadInLen = v;
    },
    "len",
  );
  leadSec.appendChild(markAdvanced(liLenRow.el));

  const loSel = makeLeadSelect(
    () => state.leadOutType,
    (v) => {
      state.leadOutType = v;
    },
  );
  leadSec.appendChild(markAdvanced(dField(t("toolpath.leadOut"), loSel, CAM_TERMS.leadOut)));
  const loLenRow = paramRow(
    doc,
    state,
    "leadOutLen",
    t("toolpath.leadOutLength", { unit: doc.displayUnit }),
    () => state.leadOutLen,
    (v) => {
      state.leadOutLen = v;
    },
    "len",
  );
  leadSec.appendChild(markAdvanced(loLenRow.el));

  const update = () => {
    // A lead comes in from the waste side; on the line there is no waste side,
    // and the emitter posts none.
    const isProfile = state.combo.startsWith("profile") && state.combo !== "profile-on";
    leadSec.style.display = isProfile ? "" : "none";
    liLenRow.el.style.display = isProfile && state.leadInType !== "none" ? "" : "none";
    loLenRow.el.style.display = isProfile && state.leadOutType !== "none" ? "" : "none";
    disclosure.refresh();
  };

  const disclosure = attachDisclosure(leadSec, "lead");
  update();
  return { root: leadSec, update };
}
