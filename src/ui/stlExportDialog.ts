/**
 * Dialog for exporting the 3D cut simulation as a binary STL file.
 *
 * Provides visual card options and SVG illustrations explaining:
 * - Scope: Part only (scrap and tabs removed) vs. Full workpiece (entire stock blank)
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

const SVGNS = "http://www.w3.org/2000/svg";

/** Create an SVG element with attributes and optional inline styles. */
function svgNode<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | number> = {},
  style = "",
): SVGElementTagNameMap[K] {
  const el = document.createElementNS(SVGNS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    el.setAttribute(k, String(v));
  }
  if (style) el.setAttribute("style", style);
  return el;
}

/**
 * Diagram for "Part Only" export scope:
 * Shows an isolated 3D solid part on the print bed with the discarded waste frame dashed/faded.
 */
function createPartOnlySvg(): SVGSVGElement {
  const svg = svgNode("svg", {
    viewBox: "0 0 112 70",
    width: "112",
    height: "70",
    class: "stl-diagram-svg",
  });

  // Faded dashed outer stock frame (ghosted / discarded)
  const ghostStockTop = svgNode("polygon", {
    points: "56,8 102,30 56,52 10,30",
    fill: "none",
    stroke: "var(--text, #888)",
    "stroke-width": "1",
    "stroke-dasharray": "2.5 2.5",
    opacity: "0.28",
  });
  const ghostStockLeft = svgNode("polygon", {
    points: "10,30 56,52 56,60 10,38",
    fill: "none",
    stroke: "var(--text, #888)",
    "stroke-width": "1",
    "stroke-dasharray": "2.5 2.5",
    opacity: "0.2",
  });
  const ghostStockRight = svgNode("polygon", {
    points: "56,52 102,30 102,38 56,60",
    fill: "none",
    stroke: "var(--text, #888)",
    "stroke-width": "1",
    "stroke-dasharray": "2.5 2.5",
    opacity: "0.2",
  });
  svg.append(ghostStockTop, ghostStockLeft, ghostStockRight);

  // Print bed base grid hint
  const bedLine = svgNode("line", {
    x1: "28",
    y1: "54",
    x2: "84",
    y2: "54",
    stroke: "var(--border, #444)",
    "stroke-width": "1",
    "stroke-linecap": "round",
    opacity: "0.6",
  });
  svg.appendChild(bedLine);

  // Solid Part - Shaded 3D Body
  // Left vertical face
  const partLeft = svgNode("polygon", {
    points: "32,36 56,48 56,58 32,46",
    fill: "var(--accent-hover, #2457b2)",
    stroke: "var(--accent, #4fa3ff)",
    "stroke-width": "1.2",
    "stroke-linejoin": "round",
  });
  // Right vertical face
  const partRight = svgNode("polygon", {
    points: "56,48 80,36 80,46 56,58",
    fill: "var(--accent, #1d4590)",
    stroke: "var(--accent, #4fa3ff)",
    "stroke-width": "1.2",
    "stroke-linejoin": "round",
  });
  // Top Face
  const partTop = svgNode("polygon", {
    points: "56,24 80,36 56,48 32,36",
    fill: "var(--accent, #4fa3ff)",
    stroke: "var(--accent, #7bbbff)",
    "stroke-width": "1.2",
    "stroke-linejoin": "round",
  });

  // Inner pocket recess on the part top
  const pocket = svgNode("polygon", {
    points: "56,31 68,37 56,43 44,37",
    fill: "var(--panel-2, #1a2333)",
    stroke: "var(--accent, #7bbbff)",
    "stroke-width": "1",
    opacity: "0.9",
  });

  // "3D Print" badge/check
  const badge = svgNode("g", { transform: "translate(86, 12)" });
  const badgeBg = svgNode("circle", { r: "7", fill: "var(--success, #22c55e)" });
  const check = svgNode("path", {
    d: "M-3,0 L-1,2.5 L3.5,-2",
    fill: "none",
    stroke: "#fff",
    "stroke-width": "1.4",
    "stroke-linecap": "round",
    "stroke-linejoin": "round",
  });
  badge.append(badgeBg, check);

  svg.append(partLeft, partRight, partTop, pocket, badge);
  return svg;
}

/**
 * Diagram for "Full Workpiece" export scope:
 * Shows the full stock blank with cut channel groove and standing holding tabs intact.
 */
function createFullWorkpieceSvg(): SVGSVGElement {
  const svg = svgNode("svg", {
    viewBox: "0 0 112 70",
    width: "112",
    height: "70",
    class: "stl-diagram-svg",
  });

  // Solid outer stock blank (front-left and front-right faces)
  const stockLeft = svgNode("polygon", {
    points: "10,30 56,52 56,62 10,40",
    fill: "var(--panel-3, #22262c)",
    stroke: "var(--text, #777)",
    "stroke-width": "1.2",
    "stroke-linejoin": "round",
  });
  const stockRight = svgNode("polygon", {
    points: "56,52 102,30 102,40 56,62",
    fill: "var(--panel-2, #181b20)",
    stroke: "var(--text, #777)",
    "stroke-width": "1.2",
    "stroke-linejoin": "round",
  });
  // Top face of stock
  const stockTop = svgNode("polygon", {
    points: "56,8 102,30 56,52 10,30",
    fill: "var(--panel-1, #2e333d)",
    stroke: "var(--text, #888)",
    "stroke-width": "1.2",
    "stroke-linejoin": "round",
  });
  svg.append(stockLeft, stockRight, stockTop);

  // Through-cut trench channel (outer profile slot)
  const trench = svgNode("polygon", {
    points: "56,20 86,34 56,48 26,34",
    fill: "var(--bg, #111418)",
    stroke: "var(--accent, #4fa3ff)",
    "stroke-width": "1",
    "stroke-dasharray": "2 2",
    opacity: "0.85",
  });
  svg.appendChild(trench);

  // Center island (Part inside stock)
  const innerIsland = svgNode("polygon", {
    points: "56,25 76,34 56,43 36,34",
    fill: "var(--accent, #4fa3ff)",
    stroke: "var(--accent, #7bbbff)",
    "stroke-width": "1.1",
    "stroke-linejoin": "round",
  });
  svg.appendChild(innerIsland);

  // Holding tabs (bridges crossing the trench)
  // Left tab bridge
  const tabLeft = svgNode("polygon", {
    points: "30,32 37,35 34,37 27,34",
    fill: "var(--panel-1, #2e333d)",
    stroke: "var(--accent, #7bbbff)",
    "stroke-width": "1",
  });
  // Right tab bridge
  const tabRight = svgNode("polygon", {
    points: "82,32 85,34 78,37 75,35",
    fill: "var(--panel-1, #2e333d)",
    stroke: "var(--accent, #7bbbff)",
    "stroke-width": "1",
  });
  svg.append(tabLeft, tabRight);

  return svg;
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
  dialog.style.maxWidth = "520px";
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

  // Scope selection title
  const scopeSection = document.createElement("div");
  scopeSection.style.marginTop = "14px";

  const scopeLabel = document.createElement("div");
  scopeLabel.textContent = "Export Scope:";
  scopeLabel.style.fontWeight = "600";
  scopeLabel.style.fontSize = "13px";
  scopeLabel.style.marginBottom = "8px";
  scopeSection.appendChild(scopeLabel);

  // Visual Card Selector Grid
  const cardsContainer = document.createElement("div");
  cardsContainer.style.display = "flex";
  cardsContainer.style.flexDirection = "column";
  cardsContainer.style.gap = "10px";

  const cards: { el: HTMLElement; value: "part_only" | "full_stock"; radio: HTMLInputElement }[] =
    [];

  const updateCardStyles = () => {
    for (const c of cards) {
      const isSelected = c.value === scope;
      c.radio.checked = isSelected;
      c.el.style.borderColor = isSelected ? "var(--accent, #4fa3ff)" : "var(--border, #333)";
      c.el.style.backgroundColor = isSelected
        ? "var(--accent-subtle, rgba(79, 163, 255, 0.08))"
        : "var(--panel-1, rgba(255, 255, 255, 0.02))";
      c.el.style.boxShadow = isSelected ? "0 0 0 1px var(--accent, #4fa3ff)" : "none";
    }
  };

  const createOptionCard = (
    value: "part_only" | "full_stock",
    title: string,
    desc: string,
    svgDiagram: SVGSVGElement,
  ): HTMLElement => {
    const card = document.createElement("div");
    card.style.display = "flex";
    card.style.alignItems = "center";
    card.style.justifyContent = "space-between";
    card.style.padding = "10px 12px";
    card.style.borderRadius = "6px";
    card.style.border = "1px solid var(--border, #333)";
    card.style.cursor = "pointer";
    card.style.transition = "all 0.15s ease";
    card.style.gap = "12px";

    const leftCol = document.createElement("div");
    leftCol.style.display = "flex";
    leftCol.style.alignItems = "flex-start";
    leftCol.style.gap = "10px";
    leftCol.style.flex = "1 1 auto";

    const radio = document.createElement("input");
    radio.type = "radio";
    radio.name = "stl-scope";
    radio.value = value;
    radio.style.marginTop = "3px";
    radio.style.cursor = "pointer";

    const textWrap = document.createElement("div");
    const titleEl = document.createElement("div");
    titleEl.textContent = title;
    titleEl.style.fontWeight = "600";
    titleEl.style.fontSize = "13px";
    titleEl.style.color = "var(--text, #eee)";

    const descEl = document.createElement("div");
    descEl.textContent = desc;
    descEl.style.fontSize = "11px";
    descEl.style.color = "var(--text-muted, #aaa)";
    descEl.style.marginTop = "3px";
    descEl.style.lineHeight = "1.4";

    textWrap.append(titleEl, descEl);
    leftCol.append(radio, textWrap);

    // Right column: SVG Illustration
    const rightCol = document.createElement("div");
    rightCol.style.flex = "0 0 auto";
    rightCol.style.display = "flex";
    rightCol.style.alignItems = "center";
    rightCol.style.justifyContent = "center";
    rightCol.style.background = "var(--bg, #111418)";
    rightCol.style.borderRadius = "4px";
    rightCol.style.border = "1px solid var(--border, #2a2e36)";
    rightCol.style.padding = "2px";
    rightCol.appendChild(svgDiagram);

    card.append(leftCol, rightCol);

    const onSelect = () => {
      scope = value;
      if (value === "part_only") {
        tabsCheckbox.checked = true;
        cutoffTabs = true;
      } else {
        tabsCheckbox.checked = false;
        cutoffTabs = false;
      }
      updateCardStyles();
    };

    card.addEventListener("click", onSelect);
    radio.addEventListener("change", onSelect);

    cards.push({ el: card, value, radio });
    return card;
  };

  const cardPartOnly = createOptionCard(
    "part_only",
    "Part only (isolate for 3D printing)",
    "Discards the outer scrap frame and severs holding tabs so the finished part detaches cleanly.",
    createPartOnlySvg(),
  );

  const cardFullStock = createOptionCard(
    "full_stock",
    "Full workpiece (as simulated)",
    "Keeps the entire rectangular blank including cut grooves, holding tabs, and outer waste frame.",
    createFullWorkpieceSvg(),
  );

  cardsContainer.append(cardPartOnly, cardFullStock);
  scopeSection.appendChild(cardsContainer);
  body.appendChild(scopeSection);

  // Tabs option checkbox
  const tabsRow = document.createElement("div");
  tabsRow.style.marginTop = "14px";
  tabsRow.style.padding = "8px 12px";
  tabsRow.style.borderRadius = "6px";
  tabsRow.style.background = "var(--bg-subtle, rgba(255,255,255,0.03))";
  tabsRow.style.border = "1px solid var(--border, #333)";
  tabsRow.style.display = "flex";
  tabsRow.style.alignItems = "center";
  tabsRow.style.gap = "10px";

  const tabsCheckbox = document.createElement("input");
  tabsCheckbox.type = "checkbox";
  tabsCheckbox.id = "stl-cutoff-tabs";
  tabsCheckbox.checked = true;
  tabsCheckbox.style.cursor = "pointer";
  tabsCheckbox.addEventListener("change", () => {
    cutoffTabs = tabsCheckbox.checked;
  });

  const tabsLabelWrap = document.createElement("div");
  tabsLabelWrap.style.display = "flex";
  tabsLabelWrap.style.flexDirection = "column";

  const tabsLabel = document.createElement("label");
  tabsLabel.htmlFor = "stl-cutoff-tabs";
  tabsLabel.textContent = "Cut off holding tabs (sever part from frame)";
  tabsLabel.style.cursor = "pointer";
  tabsLabel.style.fontSize = "12px";
  tabsLabel.style.fontWeight = "500";

  const tabsSubLabel = document.createElement("span");
  tabsSubLabel.textContent = "Disables tab bridges during export so profile cuts go all the way through.";
  tabsSubLabel.style.fontSize = "11px";
  tabsSubLabel.style.color = "var(--text-muted, #888)";

  tabsLabelWrap.append(tabsLabel, tabsSubLabel);
  tabsRow.append(tabsCheckbox, tabsLabelWrap);
  body.appendChild(tabsRow);

  // Job dimension summary info box
  const summaryBox = document.createElement("div");
  summaryBox.style.marginTop = "14px";
  summaryBox.style.padding = "10px 12px";
  summaryBox.style.borderRadius = "6px";
  summaryBox.style.background = "var(--bg-subtle, rgba(255,255,255,0.03))";
  summaryBox.style.border = "1px solid var(--border, #333)";
  summaryBox.style.fontSize = "12px";
  summaryBox.style.lineHeight = "1.5";

  const dimX = formatLength(doc.canvas.width, unit);
  const dimY = formatLength(doc.canvas.height, unit);
  const dimT = formatLength(doc.stockThickness, unit);

  summaryBox.innerHTML = `
    <div style="display:flex; justify-content:space-between; margin-bottom:4px;">
      <span style="opacity:0.75;">Stock Dimensions:</span>
      <span style="font-family:var(--font-mono, monospace); font-weight:600;">${dimX} × ${dimY}</span>
    </div>
    <div style="display:flex; justify-content:space-between; margin-bottom:4px;">
      <span style="opacity:0.75;">Stock Thickness:</span>
      <span style="font-family:var(--font-mono, monospace); font-weight:600;">${dimT}</span>
    </div>
    <div style="display:flex; justify-content:space-between;">
      <span style="opacity:0.75;">Format:</span>
      <span style="font-family:var(--font-mono, monospace); color:var(--accent, #4fa3ff); font-weight:600;">Watertight Binary STL</span>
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
  updateCardStyles();
  exportBtn.focus();
}
