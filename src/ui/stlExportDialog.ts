/**
 * Dialog for exporting the 3D cut simulation as a binary STL file.
 *
 * Allows configuring:
 * - Scope: Part only (scrap removed) vs. Full workpiece (entire stock blank)
 * - Tabs: Cut off holding tabs vs. keep tabs attached
 */

import type { CAMOperation } from "../cam/types";
import type { CADDocument } from "../model/document";
import { formatLength } from "../core/units";
import { registerModal } from "./modal";
import type { StlExportOptions } from "../io/stlExport";

export interface StlExportDialogOptions {
  doc: CADDocument;
  ops: CAMOperation[];
  onExport: (options: StlExportOptions) => void;
}

export function openStlExportDialog(opts: StlExportDialogOptions): void {
  document.getElementById("stl-export-backdrop")?.remove();

  const { doc, onExport } = opts;
  const unit = doc.displayUnit;

  let scope: "part_only" | "full_stock" = "part_only";
  let cutoffTabs = true;

  const backdrop = document.createElement("div");
  backdrop.id = "stl-export-backdrop";
  backdrop.className = "tp-backdrop";

  let unregister: () => void = () => {};
  const close = () => {
    unregister();
    backdrop.remove();
  };

  backdrop.addEventListener("click", (e) => {
    if (e.target === backdrop) close();
  });

  const dialog = document.createElement("div");
  dialog.className = "tp-dialog npd-dialog";
  dialog.style.maxWidth = "480px";
  dialog.addEventListener("click", (e) => e.stopPropagation());
  backdrop.appendChild(dialog);

  // Header
  const hdr = document.createElement("div");
  hdr.className = "tp-dialog-header";
  const titleEl = document.createElement("h3");
  titleEl.textContent = "Export 3D Mesh (STL)";
  hdr.appendChild(titleEl);
  dialog.appendChild(hdr);

  // Body
  const body = document.createElement("div");
  body.className = "tp-dialog-body";
  dialog.appendChild(body);

  const note = document.createElement("p");
  note.className = "post-settings-note";
  note.textContent =
    "Export a watertight 3D solid model of the simulated workpiece for 3D printer slicers " +
    "(Bambu Studio, PrusaSlicer, OrcaSlicer, Cura) or 3D CAD import.";
  body.appendChild(note);

  // Scope selection
  const scopeGroup = document.createElement("div");
  scopeGroup.className = "tp-field";
  scopeGroup.style.display = "flex";
  scopeGroup.style.flexDirection = "column";
  scopeGroup.style.gap = "8px";
  scopeGroup.style.marginTop = "12px";

  const scopeLabel = document.createElement("label");
  scopeLabel.textContent = "Export Scope:";
  scopeLabel.style.fontWeight = "600";
  scopeGroup.appendChild(scopeLabel);

  const makeRadio = (
    value: "part_only" | "full_stock",
    label: string,
    desc: string,
    checked: boolean,
  ): HTMLElement => {
    const row = document.createElement("label");
    row.style.display = "flex";
    row.style.alignItems = "flex-start";
    row.style.gap = "8px";
    row.style.cursor = "pointer";
    row.style.fontSize = "13px";

    const radio = document.createElement("input");
    radio.type = "radio";
    radio.name = "stl-scope";
    radio.value = value;
    radio.checked = checked;
    radio.style.marginTop = "2px";

    const textWrap = document.createElement("div");
    const title = document.createElement("div");
    title.textContent = label;
    title.style.fontWeight = "500";

    const subtitle = document.createElement("div");
    subtitle.textContent = desc;
    subtitle.style.fontSize = "11px";
    subtitle.style.opacity = "0.7";
    subtitle.style.marginTop = "2px";

    textWrap.append(title, subtitle);
    row.append(radio, textWrap);

    radio.addEventListener("change", () => {
      if (radio.checked) {
        scope = value;
        if (value === "part_only") {
          tabsCheckbox.checked = true;
          cutoffTabs = true;
        } else {
          tabsCheckbox.checked = false;
          cutoffTabs = false;
        }
      }
    });

    return row;
  };

  const radioPartOnly = makeRadio(
    "part_only",
    "Part only (isolate for 3D printing)",
    "Discards the outer waste frame and isolates the finished part.",
    true,
  );

  const radioFullStock = makeRadio(
    "full_stock",
    "Full workpiece (as simulated)",
    "Keeps the entire stock blank including cut grooves and outer frame.",
    false,
  );

  scopeGroup.append(radioPartOnly, radioFullStock);
  body.appendChild(scopeGroup);

  // Tabs option checkbox
  const tabsRow = document.createElement("div");
  tabsRow.className = "tp-field";
  tabsRow.style.marginTop = "14px";
  tabsRow.style.display = "flex";
  tabsRow.style.alignItems = "center";
  tabsRow.style.gap = "8px";

  const tabsCheckbox = document.createElement("input");
  tabsCheckbox.type = "checkbox";
  tabsCheckbox.id = "stl-cutoff-tabs";
  tabsCheckbox.checked = true;
  tabsCheckbox.addEventListener("change", () => {
    cutoffTabs = tabsCheckbox.checked;
  });

  const tabsLabel = document.createElement("label");
  tabsLabel.htmlFor = "stl-cutoff-tabs";
  tabsLabel.textContent = "Cut off holding tabs (sever part from frame)";
  tabsLabel.style.cursor = "pointer";
  tabsLabel.style.fontSize = "13px";

  tabsRow.append(tabsCheckbox, tabsLabel);
  body.appendChild(tabsRow);

  // Job dimension summary info box
  const summaryBox = document.createElement("div");
  summaryBox.style.marginTop = "16px";
  summaryBox.style.padding = "10px 12px";
  summaryBox.style.borderRadius = "4px";
  summaryBox.style.background = "var(--bg-subtle, rgba(255,255,255,0.04))";
  summaryBox.style.border = "1px solid var(--border, #333)";
  summaryBox.style.fontSize = "12px";
  summaryBox.style.lineHeight = "1.5";

  const dimX = formatLength(doc.canvas.width, unit);
  const dimY = formatLength(doc.canvas.height, unit);
  const dimT = formatLength(doc.stockThickness, unit);

  summaryBox.innerHTML = `
    <div style="display:flex; justify-content:space-between; margin-bottom:4px;">
      <span style="opacity:0.75;">Stock Size:</span>
      <span style="font-family:var(--font-mono, monospace); font-weight:600;">${dimX} × ${dimY}</span>
    </div>
    <div style="display:flex; justify-content:space-between; margin-bottom:4px;">
      <span style="opacity:0.75;">Thickness:</span>
      <span style="font-family:var(--font-mono, monospace); font-weight:600;">${dimT}</span>
    </div>
    <div style="display:flex; justify-content:space-between;">
      <span style="opacity:0.75;">Format:</span>
      <span style="font-family:var(--font-mono, monospace); color:var(--accent, #4fa3ff);">Watertight Binary STL</span>
    </div>
  `;
  body.appendChild(summaryBox);

  // Footer Buttons
  const ftr = document.createElement("div");
  ftr.className = "tp-dialog-footer";

  const cancelBtn = document.createElement("button");
  cancelBtn.className = "btn";
  cancelBtn.textContent = "Cancel";
  cancelBtn.addEventListener("click", close);

  const exportBtn = document.createElement("button");
  exportBtn.className = "btn tp-apply-btn";
  exportBtn.textContent = "Export STL";
  exportBtn.addEventListener("click", () => {
    close();
    onExport({
      scope,
      cutoffTabs,
    });
  });

  ftr.append(cancelBtn, exportBtn);
  dialog.appendChild(ftr);

  document.body.appendChild(backdrop);
  unregister = registerModal(backdrop, close);
  exportBtn.focus();
}
