import { nextFreeToolNumber } from "../cam/toolLibrary";
import {
  assignImportNumbers,
  type CheckedImportItem,
  isAlreadyInLibrary,
  type SkippedRecord,
} from "../cam/toolImportCheck";
import type { ToolDef, ToolType } from "../cam/types";
import { formatLength, type Unit } from "../core/units";
import { t, tPlural } from "../i18n";
import { createToolDefFromImport, type FusionImportItem } from "../io/fusionToolsImport";
import { registerModal } from "./modal";
import { getToolTypeLabel } from "./modelLabels";

export interface ToolImportDialogOptions {
  filename: string;
  items: FusionImportItem[];
  currentLibrary: ToolDef[];
  unit: Unit;
  onImport: (importedTools: ToolDef[]) => void;
  /** The plugin that read the file, named in the title. Absent for the built-in Fusion import. */
  source?: string;
  /** Records the plugin returned that failed the check, with the reason. */
  skipped?: SkippedRecord[];
  /** Skipped records beyond those listed, counted only. */
  moreSkipped?: number;
}

export function openToolImportDialog(opts: ToolImportDialogOptions): void {
  const { filename, items, currentLibrary, onImport } = opts;

  document.getElementById("tlib-import-backdrop")?.remove();

  const backdrop = document.createElement("div");
  backdrop.id = "tlib-import-backdrop";
  backdrop.className = "tp-backdrop";

  const dialog = document.createElement("div");
  dialog.className = "tp-dialog tlib-import-dialog";
  dialog.style.cssText =
    "width:min(760px, 94vw); height:min(680px, 88vh); display:flex; flex-direction:column;";
  backdrop.appendChild(dialog);

  // Close handler
  let settled = false;
  const close = () => {
    if (settled) return;
    settled = true;
    unregister();
    backdrop.remove();
  };
  const unregister = registerModal(backdrop, close);
  backdrop.addEventListener("click", (e) => {
    if (e.target === backdrop) close();
  });
  dialog.addEventListener("click", (e) => e.stopPropagation());

  // Header
  const hdr = document.createElement("div");
  hdr.className = "tp-dialog-header";
  const titleEl = document.createElement("h3");
  titleEl.textContent = opts.source
    ? t("toolImport.titleFrom", { filename, source: opts.source })
    : t("toolImport.title", { filename });
  hdr.appendChild(titleEl);

  const closeBtn = document.createElement("button");
  closeBtn.className = "tp-dialog-close";
  closeBtn.innerHTML = "&#x2715;";
  closeBtn.addEventListener("click", close);
  hdr.appendChild(closeBtn);
  dialog.appendChild(hdr);

  // Body
  const body = document.createElement("div");
  body.className = "tp-dialog-body tlib-import-body";
  body.style.cssText =
    "flex:1 1 auto; display:flex; flex-direction:column; padding:12px 16px; gap:10px; overflow:hidden;";
  dialog.appendChild(body);

  // Filter & Search State
  let searchQuery = "";
  let selectedTypeFilter: "all" | ToolType = "all";
  const selectedIndices = new Set<number>();
  // Pre-select all by default, except tools the library already has: those are
  // shown, marked, and start unticked, so "Import" never quietly adds a copy.
  const inLibrary = items.map((it) => isAlreadyInLibrary(it, currentLibrary));
  for (let i = 0; i < items.length; i++) {
    if (!inLibrary[i]) selectedIndices.add(i);
  }

  // Count by type
  const typeCounts: Record<string, number> = { all: items.length };
  for (const it of items) {
    typeCounts[it.toolType] = (typeCounts[it.toolType] || 0) + 1;
  }

  // Search & Type Filter Toolbar
  const filterToolbar = document.createElement("div");
  filterToolbar.className = "tlib-import-toolbar";
  filterToolbar.style.cssText = "display:flex; flex-direction:column; gap:8px; flex:0 0 auto;";

  const searchRow = document.createElement("div");
  searchRow.style.cssText = "display:flex; gap:8px; align-items:center;";

  const searchInput = document.createElement("input");
  searchInput.type = "text";
  searchInput.placeholder = t("toolImport.searchPlaceholder");
  searchInput.className = "tp-input tlib-import-search";
  searchInput.style.cssText =
    "flex:1 1 auto; padding:6px 10px; font-size:12px; background:var(--panel); border:1px solid var(--border); border-radius:4px; color:var(--text);";
  searchRow.appendChild(searchInput);

  filterToolbar.appendChild(searchRow);

  // Filter Chips Row
  const chipsRow = document.createElement("div");
  chipsRow.style.cssText = "display:flex; gap:6px; flex-wrap:wrap; align-items:center;";

  const allFilterOptions: Array<{ key: "all" | ToolType; label: string }> = [
    { key: "all", label: t("toolImport.chipAll", { n: typeCounts.all || 0 }) },
    { key: "end-mill", label: t("toolImport.chipEndMill", { n: typeCounts["end-mill"] || 0 }) },
    { key: "v-bit", label: t("toolImport.chipVBit", { n: typeCounts["v-bit"] || 0 }) },
    { key: "ball-nose", label: t("toolImport.chipBallNose", { n: typeCounts["ball-nose"] || 0 }) },
    {
      key: "tapered-ball-nose",
      label: t("toolImport.chipTapered", { n: typeCounts["tapered-ball-nose"] || 0 }),
    },
    { key: "drill", label: t("toolImport.chipDrill", { n: typeCounts.drill || 0 }) },
  ];
  const typesToFilter = allFilterOptions.filter(
    (t) => t.key === "all" || (typeCounts[t.key] ?? 0) > 0,
  );

  const chipButtons: HTMLButtonElement[] = [];
  for (const t of typesToFilter) {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = `btn tlib-filter-chip ${selectedTypeFilter === t.key ? "active" : ""}`;
    chip.style.cssText =
      "padding:3px 8px; font-size:11px; border-radius:12px; border:1px solid var(--border); background:var(--bg-subtle); color:var(--text); cursor:pointer;";
    if (selectedTypeFilter === t.key) {
      chip.style.background = "var(--accent-dim)";
      chip.style.borderColor = "var(--accent)";
      chip.style.color = "#fff";
    }
    chip.textContent = t.label;
    chip.addEventListener("click", () => {
      selectedTypeFilter = t.key;
      for (const btn of chipButtons) {
        btn.style.background = "var(--bg-subtle)";
        btn.style.borderColor = "var(--border)";
        btn.style.color = "var(--text)";
      }
      chip.style.background = "var(--accent-dim)";
      chip.style.borderColor = "var(--accent)";
      chip.style.color = "#fff";
      renderList();
    });
    chipButtons.push(chip);
    chipsRow.appendChild(chip);
  }
  filterToolbar.appendChild(chipsRow);

  // Selection Action Row
  const selectionActionRow = document.createElement("div");
  selectionActionRow.style.cssText =
    "display:flex; justify-content:space-between; align-items:center; font-size:12px; padding:2px 0;";

  const selBtns = document.createElement("div");
  selBtns.style.cssText = "display:flex; gap:8px;";

  const selectAllBtn = document.createElement("button");
  selectAllBtn.type = "button";
  selectAllBtn.className = "btn";
  selectAllBtn.style.cssText = "padding:2px 8px; font-size:11px;";
  selectAllBtn.textContent = t("toolImport.selectFiltered");
  selectAllBtn.addEventListener("click", () => {
    const visible = getVisibleIndices();
    for (const idx of visible) selectedIndices.add(idx);
    renderList();
  });
  selBtns.appendChild(selectAllBtn);

  const deselectAllBtn = document.createElement("button");
  deselectAllBtn.type = "button";
  deselectAllBtn.className = "btn";
  deselectAllBtn.style.cssText = "padding:2px 8px; font-size:11px;";
  deselectAllBtn.textContent = t("toolImport.deselectAll");
  deselectAllBtn.addEventListener("click", () => {
    selectedIndices.clear();
    renderList();
  });
  selBtns.appendChild(deselectAllBtn);

  selectionActionRow.appendChild(selBtns);

  const countBadge = document.createElement("span");
  countBadge.style.cssText =
    "color:var(--text-dim); font-size:12px; font-variant-numeric:tabular-nums;";
  selectionActionRow.appendChild(countBadge);

  filterToolbar.appendChild(selectionActionRow);
  body.appendChild(filterToolbar);

  // Options row
  const optionsRow = document.createElement("div");
  optionsRow.style.cssText =
    "display:flex; gap:16px; flex-wrap:wrap; font-size:12px; color:var(--text); padding:6px 0; border-top:1px solid var(--border); border-bottom:1px solid var(--border);";

  const autoNumLabel = document.createElement("label");
  autoNumLabel.style.cssText = "display:flex; align-items:center; gap:6px; cursor:pointer;";
  const autoNumCheck = document.createElement("input");
  autoNumCheck.type = "checkbox";
  autoNumCheck.checked = true;
  autoNumLabel.appendChild(autoNumCheck);
  const nextStart = nextFreeToolNumber(currentLibrary);
  const autoNumSpan = document.createElement("span");
  autoNumSpan.textContent = t("toolImport.autoAssignNumbers", { start: nextStart });
  autoNumLabel.appendChild(autoNumSpan);
  optionsRow.appendChild(autoNumLabel);

  body.appendChild(optionsRow);

  // What the plugin returned that RapidCAM refused, and why.
  const skipped = opts.skipped ?? [];
  const skippedTotal = skipped.length + (opts.moreSkipped ?? 0);
  if (skippedTotal > 0) {
    const det = document.createElement("details");
    det.className = "tlib-import-skipped";
    det.style.cssText = "font-size:12px; color:var(--text-dim);";
    const sum = document.createElement("summary");
    sum.style.cursor = "pointer";
    sum.textContent = tPlural("toolImport.skipped", skippedTotal);
    det.appendChild(sum);
    const ul = document.createElement("ul");
    ul.style.cssText = "margin:4px 0; padding-left:18px; max-height:120px; overflow-y:auto;";
    for (const sk of skipped) {
      const li = document.createElement("li");
      li.textContent = t("toolImport.skippedRow", {
        row: sk.index + 1,
        name: sk.name ?? "—",
        reason: sk.reason,
      });
      ul.appendChild(li);
    }
    if (opts.moreSkipped) {
      const li = document.createElement("li");
      li.textContent = t("toolImport.skippedMore", { n: opts.moreSkipped });
      ul.appendChild(li);
    }
    det.appendChild(ul);
    body.appendChild(det);
  }

  // Table / List Container
  const listContainer = document.createElement("div");
  listContainer.className = "tlib-import-list";
  listContainer.style.cssText =
    "flex:1 1 auto; overflow-y:auto; border:1px solid var(--border); border-radius:4px; background:var(--panel);";
  body.appendChild(listContainer);

  // Helper to filter items
  function getVisibleIndices(): number[] {
    const q = searchQuery.toLowerCase().trim();
    const indices: number[] = [];
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      if (selectedTypeFilter !== "all" && it.toolType !== selectedTypeFilter) {
        continue;
      }
      if (q) {
        const match =
          it.name.toLowerCase().includes(q) ||
          (it.productId?.toLowerCase().includes(q) ?? false) ||
          it.toolType.toLowerCase().includes(q) ||
          formatLength(it.diameter, it.unit).toLowerCase().includes(q) ||
          (it.vendor?.toLowerCase().includes(q) ?? false);
        if (!match) continue;
      }
      indices.push(i);
    }
    return indices;
  }

  const renderList = () => {
    listContainer.innerHTML = "";
    const visible = getVisibleIndices();
    countBadge.textContent = t("toolImport.toolsSelected", {
      selected: selectedIndices.size,
      total: items.length,
    });
    importBtn.textContent = tPlural("toolImport.importSelected", selectedIndices.size);
    importBtn.disabled = selectedIndices.size === 0;

    if (visible.length === 0) {
      const empty = document.createElement("div");
      empty.style.cssText =
        "padding:24px; text-align:center; color:var(--text-dim); font-size:12px; font-style:italic;";
      empty.textContent = t("toolImport.noMatches");
      listContainer.appendChild(empty);
      return;
    }

    const table = document.createElement("table");
    table.style.cssText = "width:100%; border-collapse:collapse; font-size:12px; text-align:left;";

    // Header row
    const thead = document.createElement("thead");
    thead.style.cssText =
      "position:sticky; top:0; background:var(--bg-subtle); border-bottom:1px solid var(--border); z-index:1;";
    const htr = document.createElement("tr");

    const thCheck = document.createElement("th");
    thCheck.style.cssText = "padding:6px 8px; width:28px;";
    const masterCheck = document.createElement("input");
    masterCheck.type = "checkbox";
    masterCheck.checked = visible.length > 0 && visible.every((idx) => selectedIndices.has(idx));
    masterCheck.addEventListener("change", () => {
      if (masterCheck.checked) {
        for (const idx of visible) selectedIndices.add(idx);
      } else {
        for (const idx of visible) selectedIndices.delete(idx);
      }
      renderList();
    });
    thCheck.appendChild(masterCheck);
    htr.appendChild(thCheck);

    const thName = document.createElement("th");
    thName.style.cssText = "padding:6px 8px;";
    thName.textContent = t("toolImport.colDescription");
    htr.appendChild(thName);

    const thType = document.createElement("th");
    thType.style.cssText = "padding:6px 8px; width:110px;";
    thType.textContent = t("toolImport.colType");
    htr.appendChild(thType);

    const thDiam = document.createElement("th");
    thDiam.style.cssText = "padding:6px 8px; width:90px;";
    thDiam.textContent = t("toolImport.colDiameter");
    htr.appendChild(thDiam);

    const thDetails = document.createElement("th");
    thDetails.style.cssText = "padding:6px 8px; width:130px;";
    thDetails.textContent = t("toolImport.colDetails");
    htr.appendChild(thDetails);

    thead.appendChild(htr);
    table.appendChild(thead);

    // Body rows
    const tbody = document.createElement("tbody");
    for (const idx of visible) {
      const it = items[idx];
      const isSelected = selectedIndices.has(idx);

      const tr = document.createElement("tr");
      tr.style.cssText = `border-bottom:1px solid var(--border); cursor:pointer; background:${isSelected ? "color-mix(in srgb, var(--accent) 8%, transparent)" : "transparent"};`;
      tr.addEventListener("click", (e) => {
        if ((e.target as HTMLElement).tagName.toLowerCase() === "input") return;
        if (selectedIndices.has(idx)) selectedIndices.delete(idx);
        else selectedIndices.add(idx);
        renderList();
      });

      // Checkbox cell
      const tdCheck = document.createElement("td");
      tdCheck.style.cssText = "padding:6px 8px; text-align:center;";
      const chk = document.createElement("input");
      chk.type = "checkbox";
      chk.checked = isSelected;
      chk.addEventListener("change", () => {
        if (chk.checked) selectedIndices.add(idx);
        else selectedIndices.delete(idx);
        renderList();
      });
      tdCheck.appendChild(chk);
      tr.appendChild(tdCheck);

      // Name cell
      const tdName = document.createElement("td");
      tdName.style.cssText = "padding:6px 8px; font-weight:500;";
      tdName.textContent = it.name;
      if (inLibrary[idx]) {
        tr.dataset.inLibrary = "true";
        const dup = document.createElement("span");
        dup.className = "tlib-import-dup";
        dup.style.cssText = "margin-left:6px; font-size:10px; font-weight:400; color:var(--text-dim);";
        dup.textContent = t("toolImport.alreadyInLibrary");
        tdName.appendChild(dup);
      }
      tr.appendChild(tdName);

      // Type cell
      const tdType = document.createElement("td");
      tdType.style.cssText = "padding:6px 8px;";
      const badge = document.createElement("span");
      badge.className = `tlib-type-badge tlib-badge-${it.toolType}`;
      badge.style.cssText =
        "display:inline-block; padding:2px 6px; font-size:10px; border-radius:3px; background:var(--bg-subtle); border:1px solid var(--border);";
      badge.textContent = getToolTypeLabel(it.toolType);
      tdType.appendChild(badge);
      tr.appendChild(tdType);

      // Diameter cell
      const tdDiam = document.createElement("td");
      tdDiam.style.cssText = "padding:6px 8px; font-variant-numeric:tabular-nums;";
      tdDiam.textContent = formatLength(it.diameter, it.unit);
      tr.appendChild(tdDiam);

      // Details cell
      const tdDetails = document.createElement("td");
      tdDetails.style.cssText = "padding:6px 8px; color:var(--text-dim); font-size:11px;";
      const detailsList: string[] = [];
      if (it.vAngle !== undefined && it.vAngle > 0) {
        detailsList.push(`${it.vAngle}°`);
      }
      if (it.tipDiameter !== undefined && it.tipDiameter > 0) {
        detailsList.push(t("toolImport.tip", { d: formatLength(it.tipDiameter, it.unit) }));
      }
      if (it.tipAngle !== undefined && it.tipAngle > 0) {
        detailsList.push(t("toolImport.tipAngle", { angle: it.tipAngle }));
      }
      if (it.flutes) {
        detailsList.push(`${it.flutes}F`);
      }
      const checked = it as Partial<CheckedImportItem>;
      if (checked.note) detailsList.push(checked.note);
      if (checked.defaulted?.length) detailsList.push(t("toolImport.defaultFeeds"));
      tdDetails.textContent = detailsList.join(", ") || "—";
      tr.appendChild(tdDetails);

      tbody.appendChild(tr);
    }
    table.appendChild(tbody);
    listContainer.appendChild(table);
  };

  searchInput.addEventListener("input", () => {
    searchQuery = searchInput.value;
    renderList();
  });

  // Footer
  const ftr = document.createElement("div");
  ftr.className = "tp-dialog-footer";
  ftr.style.cssText =
    "display:flex; justify-content:flex-end; gap:8px; padding:10px 16px; border-top:1px solid var(--border); flex:0 0 auto;";

  const cancelBtn = document.createElement("button");
  cancelBtn.className = "btn";
  cancelBtn.textContent = t("common.cancel");
  cancelBtn.addEventListener("click", close);
  ftr.appendChild(cancelBtn);

  const importBtn = document.createElement("button");
  importBtn.className = "btn tp-apply-btn";
  importBtn.textContent = tPlural("toolImport.importSelected", selectedIndices.size);
  importBtn.addEventListener("click", () => {
    if (selectedIndices.size === 0) return;

    const toImportList: FusionImportItem[] = [];
    for (let i = 0; i < items.length; i++) {
      if (selectedIndices.has(i)) {
        toImportList.push(items[i]);
      }
    }

    // Never a number the library (or an earlier tool in this import) already has.
    const numbers = assignImportNumbers(toImportList, currentLibrary, autoNumCheck.checked);
    const generatedToolDefs: ToolDef[] = toImportList.map((item, i) => {
      const def = createToolDefFromImport(item, numbers[i]);
      if (numbers[i] === undefined) delete def.number;
      return def;
    });

    onImport(generatedToolDefs);
    close();
  });
  ftr.appendChild(importBtn);
  dialog.appendChild(ftr);

  document.body.appendChild(backdrop);
  renderList();
  searchInput.focus();
}
