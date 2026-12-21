/**
 * Tabs/bridges section (profile ops only).
 */
import type { CADDocument } from "../../../../model/document";
import type { OpDialogEvents, OpState } from "../opDialogState";
import { effectiveToolDiameter } from "../opDialogState";
import { dSection, dField, lenU, paramRow } from "../dialogDom";
import { CAM_TERMS } from "../../../../cam/camTerms";
import { DEFAULT_STANDING_TAB, standingTabWidth, tabWidthFor } from "../../../../cam/tabs";
import { t } from "../../../../i18n";

export function buildTabsSection(
  doc: CADDocument,
  state: OpState,
  events: OpDialogEvents,
): { root: HTMLElement; update: () => void } {
  const tabsSec = dSection(t("toolpath.tabsTitle"));

  const tabEnabledWrap = document.createElement("div");
  tabEnabledWrap.style.cssText = "display:flex;align-items:center;gap:8px;margin-bottom:6px;";
  const tabEnabledCb = document.createElement("input");
  tabEnabledCb.type = "checkbox";
  tabEnabledCb.checked = state.tabsEnabled;
  const tabEnabledLbl = document.createElement("label");
  tabEnabledLbl.textContent = t("toolpath.enableTabs");
  tabEnabledLbl.style.cssText = "font-size:12px;cursor:pointer;";
  tabEnabledLbl.addEventListener("click", () => {
    tabEnabledCb.click();
  });
  tabEnabledWrap.appendChild(tabEnabledCb);
  tabEnabledWrap.appendChild(tabEnabledLbl);
  tabsSec.appendChild(tabEnabledWrap);

  /**
   * What the tab width actually LEAVES, beside the field that sets it.
   *
   * Tab width is the span the toolpath rides over, and the cutter takes its own
   * diameter out of that (see cam/tabs.standingTabWidth), so the number typed
   * here is not the tab you get — a ⌀6mm end mill and the 4mm width this app used
   * to default to leave nothing at all. Nothing downstream can say so in time:
   * the op summary, the emitted bridge moves and the 3-D preview all agree the
   * tabs are there, right up until the part comes loose on the last pass. The
   * pre-flight `tab-width-under-tool` lint is the backstop; this is the surface
   * that stops the mistake being made, and it confirms rather than nags once the
   * width is fine.
   */
  const tabWidthHint = document.createElement("div");
  tabWidthHint.setAttribute("data-testid", "tab-width-hint");
  tabWidthHint.style.cssText = "font-size:11px;padding:3px 0 4px 0;display:none;";

  const updateTabWidthHint = (): void => {
    if (!state.tabsEnabled || tabsSec.style.display === "none") {
      tabWidthHint.style.display = "none";
      return;
    }
    const dia = effectiveToolDiameter(doc, state);
    const standing = standingTabWidth(state.tabWidth, dia);
    tabWidthHint.style.display = "";
    if (standing > 0) {
      tabWidthHint.style.color = "var(--accent)";
      tabWidthHint.textContent =
        t("toolpath.tabLeaves", { tab: lenU(standing, doc), d: lenU(dia, doc) });
    } else {
      tabWidthHint.style.color = "var(--danger,#e05555)";
      tabWidthHint.textContent =
        t("toolpath.tabGone", {
          d: lenU(dia, doc),
          min: lenU(tabWidthFor(dia), doc),
          standing: lenU(DEFAULT_STANDING_TAB, doc),
        });
    }
  };

  const tabStrategySel = document.createElement("select");
  tabStrategySel.className = "unit";
  for (const [v, l] of [
    ["count", t("toolpath.tabsByCount")],
    ["spacing", t("toolpath.tabsBySpacing")],
  ] as const) {
    const o = document.createElement("option");
    o.value = v;
    o.textContent = l;
    tabStrategySel.appendChild(o);
  }
  tabStrategySel.value = state.tabStrategy;
  const tabStrategyRow = dField(t("toolpath.tabsBy"), tabStrategySel, CAM_TERMS.tabs);

  const tabCountRow = paramRow(
    doc,
    state,
    "tabCount",
    t("toolpath.tabCount"),
    () => state.tabCount,
    (v) => {
      state.tabCount = v;
    },
    undefined,
    { help: CAM_TERMS.tabCount },
  );
  const tabSpacingRow = paramRow(
    doc,
    state,
    "tabSpacing",
    t("toolpath.tabSpacing", { unit: doc.displayUnit }),
    () => state.tabSpacing,
    (v) => {
      state.tabSpacing = v;
    },
    "len",
    { help: CAM_TERMS.tabSpacing },
  );
  const tabWidthRow = paramRow(
    doc,
    state,
    "tabWidth",
    t("toolpath.tabWidth", { unit: doc.displayUnit }),
    () => state.tabWidth,
    (v) => {
      state.tabWidth = v;
    },
    "len",
    { onChange: () => updateTabWidthHint(), help: CAM_TERMS.tabs },
  );
  const tabHeightRow = paramRow(
    doc,
    state,
    "tabHeight",
    t("toolpath.tabHeight", { unit: doc.displayUnit }),
    () => state.tabHeight,
    (v) => {
      state.tabHeight = v;
    },
    "len",
    { help: CAM_TERMS.tabHeight },
  );
  /**
   * Cut the tabs off on the machine (TabDef.removePass): one more lap, like a
   * finishing pass, that does not lift over the tabs.
   *
   * The note under it is the point of the row, and it is visible text, not a
   * tooltip: this lap is where the part comes loose, and the user has to have
   * screwed or taped it down before the machine gets there. A part freed with
   * nothing holding it is the one thing tabs exist to prevent.
   */
  const tabRemoveCb = document.createElement("input");
  tabRemoveCb.type = "checkbox";
  tabRemoveCb.className = "settings-checkbox";
  tabRemoveCb.checked = state.tabRemovePass;
  tabRemoveCb.setAttribute("data-testid", "tab-remove-pass");
  const tabRemoveRow = dField(t("toolpath.tabRemovePass"), tabRemoveCb, CAM_TERMS.tabRemovePass);
  const tabRemoveNote = document.createElement("div");
  tabRemoveNote.setAttribute("data-testid", "tab-remove-note");
  tabRemoveNote.style.cssText = "font-size:11px;padding:3px 0 4px 0;color:var(--warn);";
  tabRemoveNote.textContent = t("toolpath.tabRemoveNote");

  tabsSec.appendChild(tabStrategyRow);
  tabsSec.appendChild(tabCountRow.el);
  tabsSec.appendChild(tabSpacingRow.el);
  tabsSec.appendChild(tabWidthRow.el);
  tabsSec.appendChild(tabWidthHint);
  tabsSec.appendChild(tabHeightRow.el);
  tabsSec.appendChild(tabRemoveRow);
  tabsSec.appendChild(tabRemoveNote);

  const update = () => {
    const isProfile =
      state.combo === "profile-outside" ||
      state.combo === "profile-inside" ||
      state.combo === "profile-on";
    tabsSec.style.display = isProfile ? "" : "none";
    const fieldsOn = isProfile && state.tabsEnabled;
    const byCount = state.tabStrategy !== "spacing";
    tabStrategyRow.style.display = fieldsOn ? "" : "none";
    tabCountRow.el.style.display = fieldsOn && byCount ? "" : "none";
    tabSpacingRow.el.style.display = fieldsOn && !byCount ? "" : "none";
    tabWidthRow.el.style.display = fieldsOn ? "" : "none";
    tabHeightRow.el.style.display = fieldsOn ? "" : "none";
    tabRemoveRow.style.display = fieldsOn ? "" : "none";
    tabRemoveNote.style.display = fieldsOn && state.tabRemovePass ? "" : "none";
    updateTabWidthHint();
  };
  tabStrategySel.addEventListener("change", () => {
    state.tabStrategy = tabStrategySel.value as "count" | "spacing";
    update();
  });
  update();

  tabEnabledCb.addEventListener("change", () => {
    state.tabsEnabled = tabEnabledCb.checked;
    update();
  });
  tabRemoveCb.addEventListener("change", () => {
    state.tabRemovePass = tabRemoveCb.checked;
    update();
  });

  // The bit changed (diameter typed, or a library tool loaded). The hint is
  // geometry off that bit, so it has to follow — swapping a ⌀3mm cutter for a
  // ⌀12mm one turns a working tab width into one that leaves nothing, and
  // without this the readout would still be describing the old tool.
  events.onCutGeometryChanged(() => updateTabWidthHint());
  events.onToolTypeChanged(() => updateTabWidthHint());

  return { root: tabsSec, update };
}
