/**
 * Lead-in / Lead-out section (profile ops only).
 */
import type { CADDocument } from "../../../../model/document";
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
    ["none", "None"],
    ["linear", "Linear"],
    ["arc", "Arc (90°)"],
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
  leadSec.appendChild(markAdvanced(dField("Lead-in", liSel)));
  const liLenRow = paramRow(
    doc,
    state,
    "leadInLen",
    `Lead-in length (${doc.displayUnit})`,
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
  leadSec.appendChild(markAdvanced(dField("Lead-out", loSel)));
  const loLenRow = paramRow(
    doc,
    state,
    "leadOutLen",
    `Lead-out length (${doc.displayUnit})`,
    () => state.leadOutLen,
    (v) => {
      state.leadOutLen = v;
    },
    "len",
  );
  leadSec.appendChild(markAdvanced(loLenRow.el));

  const update = () => {
    const isProfile = state.combo.startsWith("profile");
    leadSec.style.display = isProfile ? "" : "none";
    liLenRow.el.style.display = isProfile && state.leadInType !== "none" ? "" : "none";
    loLenRow.el.style.display = isProfile && state.leadOutType !== "none" ? "" : "none";
    disclosure.refresh();
  };

  const disclosure = attachDisclosure(leadSec, "lead");
  update();
  return { root: leadSec, update };
}
