import {
  duplicateToolNumbers,
  loadLibrary,
  nextFreeToolNumber,
  removeTool,
  saveLibrary,
} from "../cam/toolLibrary";
import { TOOL_TYPE_LABELS, type ToolDef, type ToolType } from "../cam/types";
import { StorageKeys } from "../core/storageKeys";
import { formatFeed, formatLength, formatNativeLength, toMM, type Unit } from "../core/units";
import { onLocaleChange, t } from "../i18n";
import { parseFusionTools } from "../io/fusionToolsImport";
import { type ToolImportCheck, ToolImportError } from "../cam/toolImportCheck";
import {
  extensionOf,
  importersFor,
  type PluginToolImporter,
  pluginToolImporters,
  readToolFile,
} from "../plugins/toolImporters";
import { choiceDialog, confirmDialog, registerModal } from "./modal";
import { toast } from "./toast";
import { getToolTypeLabel } from "./modelLabels";
import { buildToolDiagram } from "./toolDiagram";
import { openToolImportDialog } from "./toolImportDialog";

/** The file types the Import button takes: Fusion's, then every installed plugin importer's. */
export function toolImportAccept(): string {
  const exts = new Set(["tools", "json"]);
  for (const r of pluginToolImporters()) for (const e of r.extensions) exts.add(e);
  return [...exts].map((e) => `.${e}`).join(",");
}

/** Which plugin importer reads `filename`: the only one, or the user's pick when several claim it. */
async function pickImporter(filename: string): Promise<PluginToolImporter | null> {
  const found = importersFor(filename);
  if (found.length <= 1) return found[0] ?? null;
  const id = await choiceDialog({
    title: t("toolLibrary.readWithTitle"),
    message: t("toolLibrary.readWith", { ext: extensionOf(filename) }),
    choices: found.map((r, i) => ({ value: r.id, label: `${r.name} (${r.pluginName})`, primary: i === 0 })),
  });
  return found.find((r) => r.id === id) ?? null;
}

/**
 * Open the Tool Library. `pickFile` opens its import file picker straight away
 * (the Plugins menu's "Import tool library" item); call it from a click, which
 * the browser requires before it shows a file picker.
 */
export function openToolLibraryDialog(unit: Unit, opts: { pickFile?: boolean } = {}): void {
  document.getElementById("tlib-backdrop")?.remove();

  const lenView = (mm: number, u: Unit) => formatLength(mm, u);
  const feedView = (mmPerMin: number, u: Unit) => formatFeed(mmPerMin, u);
  const tu = (t: ToolDef): Unit => t.unit ?? unit;

  let tools = loadLibrary();
  let selectedId: string | null = tools.length > 0 ? tools[0].id : null;
  // Deep copy for editing state
  let currentEdit: ToolDef | null = selectedId
    ? JSON.parse(JSON.stringify(tools.find((t) => t.id === selectedId)!))
    : null;

  const backdrop = document.createElement("div");
  backdrop.id = "tlib-backdrop";
  backdrop.className = "tp-backdrop";
  backdrop.addEventListener("click", (e) => {
    if (e.target === backdrop) close();
  });

  const dialog = document.createElement("div");
  dialog.className = "tp-dialog tlib-dialog";
  dialog.addEventListener("click", (e) => e.stopPropagation());
  backdrop.appendChild(dialog);

  // --- position / size -----------------------------------------------------
  // The library is a working window, not a one-shot prompt: open it full-height
  // (like the toolpath dialog), let it be dragged by its header, and resized
  // from the bottom-right corner. Position and size persist across opens.
  const MARGIN = 12;
  const MIN_W = 420;
  const MIN_H = 240;
  const DEFAULT_W = 760;
  const POS_VERSION = 1;

  const applySize = (w: number, h: number) => {
    const maxW = window.innerWidth - MARGIN * 2;
    const maxH = window.innerHeight - MARGIN * 2;
    dialog.style.width = `${Math.min(Math.max(w, MIN_W), Math.max(MIN_W, maxW))}px`;
    dialog.style.height = `${Math.min(Math.max(h, MIN_H), Math.max(MIN_H, maxH))}px`;
  };
  const applyPos = (left: number, top: number) => {
    // Keep a grab-strip on-screen so the dialog can never be lost entirely.
    const maxLeft = Math.max(0, window.innerWidth - 100);
    const maxTop = Math.max(0, window.innerHeight - 50);
    dialog.style.position = "absolute";
    dialog.style.margin = "0";
    dialog.style.left = `${Math.max(0, Math.min(left, maxLeft))}px`;
    dialog.style.top = `${Math.max(0, Math.min(top, maxTop))}px`;
  };
  const saveState = () => {
    localStorage.setItem(
      StorageKeys.toolLibraryDialogPosition,
      JSON.stringify({
        v: POS_VERSION,
        left: dialog.style.left,
        top: dialog.style.top,
        width: dialog.style.width,
        height: dialog.style.height,
      }),
    );
  };

  let positioned = false;
  const stored = localStorage.getItem(StorageKeys.toolLibraryDialogPosition);
  if (stored) {
    try {
      const s = JSON.parse(stored);
      const w = parseFloat(s.width);
      const h = parseFloat(s.height);
      const l = parseFloat(s.left);
      const t = parseFloat(s.top);
      if (s.v === POS_VERSION && [w, h, l, t].every((n) => Number.isFinite(n))) {
        applySize(w, h);
        applyPos(l, t);
        positioned = true;
      }
    } catch {
      // Ignore malformed localStorage data.
    }
  }
  if (!positioned) {
    applySize(DEFAULT_W, Math.max(MIN_H, window.innerHeight - MARGIN * 2));
    // Dock just left of the right-hand panel, as the toolpath dialog does, so
    // the drawing stays visible while the library is open.
    const rp = document.getElementById("right-panel")?.getBoundingClientRect();
    const rightEdge = rp ? rp.left : window.innerWidth;
    applyPos(rightEdge - DEFAULT_W - 16, MARGIN);
  }

  // Re-clamp on window resize so the dialog can't strand off-screen or grow
  // past the viewport. Self-removes on the first resize after the dialog is
  // closed (backdrop disconnected); also removed explicitly in close().
  const onWinResize = () => {
    if (!backdrop.isConnected) {
      window.removeEventListener("resize", onWinResize);
      return;
    }
    applyPos(parseFloat(dialog.style.left) || 0, parseFloat(dialog.style.top) || 0);
    applySize(
      parseFloat(dialog.style.width) || DEFAULT_W,
      parseFloat(dialog.style.height) || MIN_H,
    );
  };
  window.addEventListener("resize", onWinResize);

  // header
  const hdr = document.createElement("div");
  hdr.className = "tp-dialog-header";
  hdr.style.cursor = "move";
  hdr.style.userSelect = "none";
  const titleEl = document.createElement("h3");
  titleEl.textContent = t("toolLibrary.title");
  titleEl.style.userSelect = "none";
  hdr.appendChild(titleEl);
  const closeBtn = document.createElement("button");
  closeBtn.className = "tp-dialog-close";
  closeBtn.innerHTML = "&#x2715;";
  closeBtn.addEventListener("click", () => close());
  hdr.appendChild(closeBtn);
  dialog.appendChild(hdr);

  // Drag by the header (close button excluded) — the same hand-rolled pointer
  // dance as the toolpath dialog shell, so nothing needs a library here.
  let isDragging = false,
    dragStartX = 0,
    dragStartY = 0,
    dragStartLeft = 0,
    dragStartTop = 0;
  const onDragMove = (e: MouseEvent) => {
    if (!isDragging) return;
    applyPos(dragStartLeft + (e.clientX - dragStartX), dragStartTop + (e.clientY - dragStartY));
  };
  const onDragUp = () => {
    isDragging = false;
    document.removeEventListener("mousemove", onDragMove);
    document.removeEventListener("mouseup", onDragUp);
    saveState();
  };
  hdr.addEventListener("mousedown", (e) => {
    if ((e.target as HTMLElement).closest(".tp-dialog-close")) return;
    isDragging = true;
    dragStartX = e.clientX;
    dragStartY = e.clientY;
    const rect = dialog.getBoundingClientRect();
    dragStartLeft = rect.left;
    dragStartTop = rect.top;
    applyPos(rect.left, rect.top);
    document.addEventListener("mousemove", onDragMove);
    document.addEventListener("mouseup", onDragUp);
  });

  // Resize from the bottom-right corner.
  const resizeHandle = document.createElement("div");
  resizeHandle.className = "tlib-resize-handle";
  resizeHandle.title = t("common.resize");
  resizeHandle.style.cssText =
    "position:absolute;right:0;bottom:0;width:16px;height:16px;cursor:nwse-resize;" +
    "z-index:2;border-right:2px solid var(--text-dim);border-bottom:2px solid var(--text-dim);" +
    "border-bottom-right-radius:8px;";
  dialog.appendChild(resizeHandle);

  let isResizing = false,
    resizeStartX = 0,
    resizeStartY = 0,
    resizeStartW = 0,
    resizeStartH = 0;
  const onResizeMove = (e: MouseEvent) => {
    if (!isResizing) return;
    applySize(resizeStartW + (e.clientX - resizeStartX), resizeStartH + (e.clientY - resizeStartY));
  };
  const onResizeUp = () => {
    isResizing = false;
    document.removeEventListener("mousemove", onResizeMove);
    document.removeEventListener("mouseup", onResizeUp);
    saveState();
  };
  resizeHandle.addEventListener("mousedown", (e) => {
    e.preventDefault();
    e.stopPropagation();
    isResizing = true;
    resizeStartX = e.clientX;
    resizeStartY = e.clientY;
    const rect = dialog.getBoundingClientRect();
    resizeStartW = rect.width;
    resizeStartH = rect.height;
    document.addEventListener("mousemove", onResizeMove);
    document.addEventListener("mouseup", onResizeUp);
  });

  // body (split layout)
  const body = document.createElement("div");
  body.className = "tp-dialog-body tlib-body-split";
  body.style.padding = "0";
  body.style.display = "flex";
  body.style.flexDirection = "row";
  dialog.appendChild(body);

  // Drag & drop file import onto dialog
  dialog.addEventListener("dragover", (e) => {
    e.preventDefault();
    e.stopPropagation();
  });
  dialog.addEventListener("drop", (e) => {
    e.preventDefault();
    e.stopPropagation();
    const file = e.dataTransfer?.files?.[0];
    if (file) void importFile(file);
  });

  /**
   * Read a picked or dropped file and open the import preview. Fusion files are
   * read here; any other extension goes to the plugin importer that claims it.
   * A failure says why: it used to go to the console only.
   */
  const importFile = async (file: File): Promise<void> => {
    const ext = extensionOf(file.name);
    let check: ToolImportCheck | null = null;
    let source: string | undefined;
    try {
      if (ext === "tools" || ext === "json") {
        const items = await parseFusionTools(await file.arrayBuffer());
        if (items.length === 0) throw new ToolImportError(t("toolLibrary.importEmpty"));
        check = { items: items.map((it) => ({ ...it, defaulted: [] })), skipped: [], moreSkipped: 0 };
      } else {
        const importer = await pickImporter(file.name);
        if (!importer) {
          if (importersFor(file.name).length === 0) {
            toast(t("toolLibrary.importNoReader", { ext: ext || "?" }), 6000);
          }
          return;
        }
        source = importer.pluginName;
        check = await readToolFile(importer, { name: file.name, bytes: new Uint8Array(await file.arrayBuffer()) });
      }
    } catch (err) {
      toast(t("toolLibrary.importFailed", { file: file.name, reason: (err as Error).message }), 8000);
      return;
    }
    openToolImportDialog({
      filename: file.name,
      items: check.items,
      currentLibrary: tools,
      unit: unit,
      source,
      skipped: check.skipped,
      moreSkipped: check.moreSkipped,
      onImport: (importedDefs) => {
        saveCurrentEdit();
        for (const def of importedDefs) {
          tools.push(def);
        }
        saveLibrary(tools);
        if (importedDefs.length > 0) {
          selectedId = importedDefs[0].id;
          currentEdit = JSON.parse(JSON.stringify(importedDefs[0]));
        }
        render();
      },
    });
  };

  // sidebar
  const sidebar = document.createElement("div");
  sidebar.className = "tlib-sidebar";
  sidebar.style.width = "220px";
  sidebar.style.borderRight = "1px solid var(--border)";
  sidebar.style.display = "flex";
  sidebar.style.flexDirection = "column";
  sidebar.style.flex = "0 0 auto";
  body.appendChild(sidebar);

  // Search / filter bar at top of sidebar
  let filterText = "";
  const sidebarHeader = document.createElement("div");
  sidebarHeader.className = "tlib-sidebar-header";
  sidebarHeader.style.padding = "6px 8px";
  sidebarHeader.style.borderBottom = "1px solid var(--border)";

  const searchInp = document.createElement("input");
  searchInp.type = "text";
  searchInp.placeholder = t("toolLibrary.filterPlaceholder");
  searchInp.className = "tp-input tlib-search-input";
  searchInp.style.width = "100%";
  searchInp.style.boxSizing = "border-box";
  searchInp.style.padding = "4px 8px";
  searchInp.style.fontSize = "11px";
  searchInp.style.borderRadius = "4px";
  searchInp.style.border = "1px solid var(--border)";
  searchInp.style.background = "var(--panel)";
  searchInp.style.color = "var(--text)";
  searchInp.addEventListener("input", () => {
    filterText = searchInp.value.toLowerCase().trim();
    renderList();
  });
  sidebarHeader.appendChild(searchInp);
  sidebar.appendChild(sidebarHeader);

  const listEl = document.createElement("div");
  listEl.className = "tlib-list";
  listEl.style.flex = "1 1 auto";
  listEl.style.overflowY = "auto";
  sidebar.appendChild(listEl);

  const sidebarFooter = document.createElement("div");
  sidebarFooter.style.padding = "10px";
  sidebarFooter.style.borderTop = "1px solid var(--border)";
  sidebarFooter.style.display = "flex";
  sidebarFooter.style.gap = "6px";
  sidebarFooter.style.flex = "0 0 auto";
  sidebar.appendChild(sidebarFooter);

  const addNewTool = () => {
    saveCurrentEdit(); // save anything currently being edited
    const newId = `tool-${Date.now()}`;
    const newTool: ToolDef = {
      id: newId,
      name: "New Tool",
      number: nextFreeToolNumber(tools),
      toolType: "end-mill",
      diameter: 6.35,
      feedrate: 1000,
      plungeRate: 300,
      spindleSpeed: 18000,
      safeZ: 5,
      unit: unit,
    };
    tools.push(newTool);
    saveLibrary(tools);
    selectedId = newId;
    currentEdit = JSON.parse(JSON.stringify(newTool));
    render();
  };

  const addBtn = document.createElement("button");
  addBtn.className = "cam-add-btn";
  addBtn.style.flex = "1 1 auto";
  addBtn.textContent = t("toolLibrary.newTool");
  addBtn.addEventListener("click", addNewTool);
  sidebarFooter.appendChild(addBtn);

  const importBtn = document.createElement("button");
  importBtn.className = "btn";
  importBtn.style.padding = "6px 10px";
  importBtn.style.fontSize = "12px";
  importBtn.title = t("toolLibrary.importTip");
  importBtn.textContent = t("toolLibrary.import");

  const fileInput = document.createElement("input");
  fileInput.type = "file";
  fileInput.accept = toolImportAccept();
  fileInput.addEventListener("change", () => {
    const file = fileInput.files?.[0];
    fileInput.value = "";
    if (file) void importFile(file);
  });
  importBtn.addEventListener("click", () => {
    fileInput.accept = toolImportAccept();
    fileInput.click();
  });
  sidebarFooter.appendChild(importBtn);
  sidebarFooter.appendChild(fileInput);

  // editor
  const editorWrap = document.createElement("div");
  editorWrap.style.flex = "1 1 auto";
  editorWrap.style.display = "flex";
  editorWrap.style.flexDirection = "column";
  editorWrap.style.overflowY = "auto";
  editorWrap.style.padding = "14px 16px";
  editorWrap.style.gap = "10px";
  body.appendChild(editorWrap);

  const saveCurrentEdit = () => {
    if (!currentEdit || !selectedId) return;
    const idx = tools.findIndex((t) => t.id === selectedId);
    if (idx >= 0) {
      tools[idx] = JSON.parse(JSON.stringify(currentEdit));
      saveLibrary(tools);
    }
  };

  const renderList = () => {
    listEl.innerHTML = "";
    if (tools.length === 0) {
      const empty = document.createElement("div");
      empty.style.padding = "12px";
      empty.style.color = "var(--text-dim)";
      empty.style.fontSize = "12px";
      empty.style.fontStyle = "italic";
      empty.style.textAlign = "center";
      empty.textContent = t("toolLibrary.emptyLibrary");
      listEl.appendChild(empty);
      return;
    }

    const filteredTools = filterText
      ? tools.filter((t) => {
          const nameMatch = t.name.toLowerCase().includes(filterText);
          const typeMatch =
            t.toolType.toLowerCase().includes(filterText) ||
            getToolTypeLabel(t.toolType).toLowerCase().includes(filterText) ||
            TOOL_TYPE_LABELS[t.toolType].toLowerCase().includes(filterText);
          const numMatch = t.number !== undefined && String(t.number) === filterText;
          const diamMatch = formatLength(t.diameter, tu(t)).toLowerCase().includes(filterText);
          return nameMatch || typeMatch || numMatch || diamMatch;
        })
      : tools;

    if (filteredTools.length === 0) {
      const empty = document.createElement("div");
      empty.style.padding = "12px";
      empty.style.color = "var(--text-dim)";
      empty.style.fontSize = "12px";
      empty.style.fontStyle = "italic";
      empty.style.textAlign = "center";
      empty.textContent = t("toolLibrary.noMatch");
      listEl.appendChild(empty);
      return;
    }

    const dupes = new Set(duplicateToolNumbers(tools));
    for (const tDef of filteredTools) {
      const item = document.createElement("div");
      item.className = "tlib-list-item";
      item.style.padding = "8px 12px";
      item.style.cursor = "pointer";
      item.style.borderBottom = "1px solid var(--border)";
      item.style.fontSize = "12px";
      item.style.display = "flex";
      item.style.flexDirection = "column";
      item.style.gap = "2px";

      if (tDef.id === selectedId) {
        item.style.background = "var(--accent-dim)";
        item.style.color = "#fff";
      } else {
        item.addEventListener("mouseover", () => {
          item.style.background = "var(--panel-2)";
        });
        item.addEventListener("mouseout", () => {
          item.style.background = "transparent";
        });
        item.addEventListener("click", () => {
          saveCurrentEdit();
          selectedId = tDef.id;
          currentEdit = JSON.parse(JSON.stringify(tDef));
          render();
        });
      }

      const nameRow = document.createElement("div");
      nameRow.style.display = "flex";
      nameRow.style.alignItems = "baseline";
      nameRow.style.gap = "6px";

      const numSpan = document.createElement("span");
      numSpan.dataset.testid = "tlib-list-number";
      numSpan.style.cssText = "flex:0 0 auto;font-weight:600;font-variant-numeric:tabular-nums;";
      const shared = typeof tDef.number === "number" && dupes.has(tDef.number);
      if (typeof tDef.number === "number") {
        numSpan.textContent = `T${tDef.number}`;
        if (shared && tDef.id !== selectedId) numSpan.style.color = "var(--warn)";
      } else {
        numSpan.textContent = "T–";
        numSpan.style.opacity = "0.5";
      }
      numSpan.title = shared
        ? t("toolLibrary.tipDuplicate", { num: tDef.number ?? "" })
        : typeof tDef.number === "number"
          ? t("toolLibrary.tipLoadsAs", { num: tDef.number })
          : t("toolLibrary.tipNoNumber");
      nameRow.appendChild(numSpan);

      const nameSpan = document.createElement("span");
      nameSpan.style.fontWeight = "600";
      nameSpan.style.flex = "1";
      nameSpan.textContent = tDef.name;
      nameRow.appendChild(nameSpan);

      if (shared) {
        const warn = document.createElement("span");
        warn.dataset.testid = "tlib-list-dupe";
        warn.textContent = t("toolLibrary.duplicateBadge");
        warn.style.cssText = "flex:0 0 auto;";
        if (tDef.id !== selectedId) warn.style.color = "var(--warn)";
        warn.title = t("toolLibrary.tipDuplicate", { num: tDef.number ?? "" });
        nameRow.appendChild(warn);
      }
      item.appendChild(nameRow);

      const descSpan = document.createElement("div");
      descSpan.style.fontSize = "11px";
      descSpan.style.opacity = "0.8";
      descSpan.textContent = `⌀${formatNativeLength(tDef.diameter, tu(tDef))} ${getToolTypeLabel(tDef.toolType)}`;
      item.appendChild(descSpan);

      listEl.appendChild(item);
    }
  };

  const renderEditor = () => {
    editorWrap.innerHTML = "";
    if (!currentEdit) {
      const empty = document.createElement("div");
      empty.style.color = "var(--text-dim)";
      empty.style.fontStyle = "italic";
      empty.textContent = t("toolLibrary.selectTool");
      editorWrap.appendChild(empty);
      return;
    }

    const tDef = currentEdit;
    const tuVal = tu(tDef);

    // Header actions
    const headerRow = document.createElement("div");
    headerRow.style.display = "flex";
    headerRow.style.justifyContent = "flex-end";
    headerRow.style.marginBottom = "4px";

    const delBtn = document.createElement("button");
    delBtn.className = "btn";
    delBtn.textContent = t("toolLibrary.deleteTool");
    delBtn.style.color = "var(--danger)";
    delBtn.addEventListener("click", async () => {
      const ok = await confirmDialog({
        title: t("toolLibrary.deleteConfirmTitle"),
        message: t("toolLibrary.deleteConfirmMessage", { name: tDef.name }),
        confirmLabel: t("common.delete"),
        danger: true,
      });
      if (ok) {
        removeTool(tDef.id);
        tools = loadLibrary();
        selectedId = tools.length > 0 ? tools[0].id : null;
        currentEdit = selectedId ? JSON.parse(JSON.stringify(tools[0])) : null;
        render();
      }
    });
    headerRow.appendChild(delBtn);
    editorWrap.appendChild(headerRow);

    const makeField = (label: string, control: HTMLElement) => {
      const f = document.createElement("div");
      f.className = "tp-field";
      const l = document.createElement("label");
      l.textContent = label;
      f.appendChild(l);
      f.appendChild(control);
      return f;
    };

    // Name
    const nameInp = document.createElement("input");
    nameInp.type = "text";
    nameInp.className = "dim";
    nameInp.value = tDef.name;
    nameInp.addEventListener("input", () => {
      tDef.name = nameInp.value;
      renderList();
    });
    editorWrap.appendChild(makeField(t("toolLibrary.name"), nameInp));

    // Tool number. Its own input rather than `numField` below, because that one
    // cannot express "no number": it writes only on a finite parse, so clearing
    // the box would silently keep the old slot. Blank has to mean unassigned.
    const numInp = document.createElement("input");
    numInp.type = "number";
    numInp.className = "dim";
    numInp.min = "1";
    numInp.step = "1";
    numInp.dataset.testid = "tlib-number";
    numInp.placeholder = t("toolLibrary.unassigned");
    numInp.value = typeof tDef.number === "number" ? String(tDef.number) : "";
    numInp.title = t("toolLibrary.toolNumberTip");
    const commitNumber = () => {
      const raw = numInp.value.trim();
      const v = raw === "" ? undefined : Math.round(parseFloat(raw));
      tDef.number = v !== undefined && Number.isFinite(v) && v >= 1 ? v : undefined;
      // Write through before re-rendering: the sidebar reads `tools`, not the
      // edit copy, so a badge or a duplicate flag would otherwise lag a click.
      saveCurrentEdit();
      render();
    };
    numInp.addEventListener("change", commitNumber);
    editorWrap.appendChild(makeField(t("toolLibrary.toolNumber"), numInp));

    // Sharing a number is the one library mistake that reaches the machine: the
    // post emits a tool change only where the number CHANGES, so the program
    // runs one cutter's pass with the other one fitted, and nothing stops it.
    // Say which tools, not just that something is wrong.
    if (typeof tDef.number === "number") {
      const clashing = tools.filter((o) => o.id !== tDef.id && o.number === tDef.number);
      if (clashing.length > 0) {
        const warn = document.createElement("div");
        warn.dataset.testid = "tlib-number-warning";
        // The shared in-dialog warning block (see style.css) — amber, not the
        // linter's red: nothing is cut yet, so here it is still a rename.
        warn.className = "tlib-number-warning";
        warn.textContent = t("toolLibrary.toolNumberClash", {
          num: tDef.number,
          names: clashing.map((o) => `"${o.name}"`).join(", "),
        });
        editorWrap.appendChild(warn);
      }
    }

    // Type
    const typeSel = document.createElement("select");
    typeSel.className = "unit";
    for (const [v] of Object.entries(TOOL_TYPE_LABELS) as [ToolType, string][]) {
      const o = document.createElement("option");
      o.value = v;
      o.textContent = getToolTypeLabel(v);
      typeSel.appendChild(o);
    }
    typeSel.value = tDef.toolType;
    typeSel.addEventListener("change", () => {
      tDef.toolType = typeSel.value as ToolType;
      render();
    });
    editorWrap.appendChild(makeField(t("toolLibrary.toolType"), typeSel));

    // Native unit: how this tool is entered/displayed. Switching converts the
    // shown numbers (the stored mm values never change — a 6.35mm bit is a 0.25" bit).
    const unitSel = document.createElement("select");
    unitSel.className = "unit";
    for (const u of ["mm", "in"] as Unit[]) {
      const o = document.createElement("option");
      o.value = u;
      o.textContent = u === "in" ? t("toolLibrary.unitImperial") : t("toolLibrary.unitMetric");
      unitSel.appendChild(o);
    }
    unitSel.value = tuVal;
    unitSel.addEventListener("change", () => {
      tDef.unit = unitSel.value as Unit;
      saveCurrentEdit();
      render();
    });
    editorWrap.appendChild(makeField(t("toolLibrary.units"), unitSel));

    // Labelled diagram of the current tool. Rebuilt on type change (full
    // re-render) and redrawn live as the geometry fields are typed.
    const diagramBox = document.createElement("div");
    diagramBox.className = "tlib-diagram";
    diagramBox.style.cssText =
      "background:var(--panel-2);border:1px solid var(--border);border-radius:6px;" +
      "padding:6px 8px 4px;display:flex;flex-direction:column;align-items:center";
    const caption = document.createElement("div");
    caption.textContent = t("toolLibrary.diagramCaption");
    caption.style.cssText = "font-size:10px;color:var(--text-dim);margin-top:2px;text-align:center";
    const redrawDiagram = () => {
      diagramBox.replaceChildren(buildToolDiagram(tDef), caption);
    };
    editorWrap.appendChild(diagramBox);

    // Numeric inputs helper. `live` fields also redraw the diagram as you type.
    const numField = (
      label: string,
      get: () => number | undefined,
      set: (v: number) => void,
      live = false,
      unitConv?: "len" | "feed",
    ) => {
      const inp = document.createElement("input");
      inp.type = "number";
      inp.className = "dim";
      inp.step = "any";

      const toView = (v: number): string =>
        unitConv === "feed"
          ? feedView(v, tuVal)
          : unitConv === "len"
            ? lenView(v, tuVal)
            : String(v);
      const toModel = (v: number) => (unitConv ? toMM(v, tuVal) : v);

      const current = get();
      inp.value = current !== undefined ? toView(current) : "";

      inp.addEventListener("change", () => {
        const v = parseFloat(inp.value);
        if (Number.isFinite(v)) set(toModel(v));
      });
      if (live)
        inp.addEventListener("input", () => {
          const v = parseFloat(inp.value);
          if (Number.isFinite(v)) {
            set(toModel(v));
            redrawDiagram();
          }
        });
      return makeField(label, inp);
    };

    editorWrap.appendChild(
      numField(
        t("toolLibrary.diameter", { unit: tuVal }),
        () => tDef.diameter,
        (v) => {
          tDef.diameter = v;
          renderList();
        },
        true,
        "len",
      ),
    );

    if (tDef.toolType === "v-bit" || tDef.toolType === "tapered-ball-nose") {
      editorWrap.appendChild(
        numField(
          t("toolLibrary.vAngle"),
          () => tDef.vAngle,
          (v) => {
            tDef.vAngle = v;
          },
          true,
        ),
      );
      editorWrap.appendChild(
        numField(
          t("toolLibrary.tipDiameter", { unit: tuVal }),
          () => tDef.tipDiameter,
          (v) => {
            tDef.tipDiameter = v;
          },
          true,
          "len",
        ),
      );
    }
    if (tDef.toolType === "drill") {
      editorWrap.appendChild(
        numField(
          t("toolLibrary.tipAngle"),
          () => tDef.tipAngle,
          (v) => {
            tDef.tipAngle = v;
          },
          true,
        ),
      );
    }

    redrawDiagram();

    editorWrap.appendChild(
      numField(
        t("toolLibrary.spindleSpeed"),
        () => tDef.spindleSpeed,
        (v) => {
          tDef.spindleSpeed = Math.round(v);
        },
      ),
    );
    editorWrap.appendChild(
      numField(
        t("toolLibrary.feedrate", { unit: tuVal }),
        () => tDef.feedrate,
        (v) => {
          tDef.feedrate = v;
        },
        false,
        "feed",
      ),
    );
    editorWrap.appendChild(
      numField(
        t("toolLibrary.plungeRate", { unit: tuVal }),
        () => tDef.plungeRate,
        (v) => {
          tDef.plungeRate = v;
        },
        false,
        "feed",
      ),
    );
    editorWrap.appendChild(
      numField(
        t("toolLibrary.safeZ", { unit: tuVal }),
        () => tDef.safeZ,
        (v) => {
          tDef.safeZ = v;
        },
        false,
        "len",
      ),
    );
  };

  const render = () => {
    renderList();
    renderEditor();
  };

  const relabel = () => {
    titleEl.textContent = t("toolLibrary.title");
    resizeHandle.title = t("common.resize");
    searchInp.placeholder = t("toolLibrary.filterPlaceholder");
    addBtn.textContent = t("toolLibrary.newTool");
    importBtn.title = t("toolLibrary.importTip");
    importBtn.textContent = t("toolLibrary.import");
    render();
  };
  const unsubLocale = onLocaleChange(() => relabel());

  const close = () => {
    saveCurrentEdit();
    unsubLocale();
    unregister();
    window.removeEventListener("resize", onWinResize);
    backdrop.remove();
  };

  const unregister = registerModal(backdrop, close);
  document.body.appendChild(backdrop);
  render();
  if (opts.pickFile) {
    fileInput.accept = toolImportAccept();
    fileInput.click();
  }
}
