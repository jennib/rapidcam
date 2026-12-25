import {
  duplicateToolNumbers,
  loadLibrary,
  moveTools,
  nextFreeToolNumber,
  removeTools,
  saveLibrary,
} from "../cam/toolLibrary";
import { TOOL_TYPE_LABELS, type ToolDef, type ToolType } from "../cam/types";
import { StorageKeys } from "../core/storageKeys";
import { threadsOn } from "../core/threadSwitch";
import {
  formatFeed,
  formatLength,
  formatNativeLength,
  parseLength,
  parseNumberOrFraction,
  toMM,
  type Unit,
} from "../core/units";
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
  // The selection, for delete and move. `selectedId` is the one tool the editor
  // shows and the anchor a Shift-click extends from; it is always in here.
  // Click selects one, Ctrl/Cmd-click toggles, Shift-click selects a range —
  // the convention of every file list (Explorer, Finder, Fusion's tool library).
  let selection = new Set<string>(selectedId ? [selectedId] : []);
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
          selectOnly(importedDefs[0].id);
          selection = new Set(importedDefs.map((d) => d.id));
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
    // A hidden tool stays out of a delete or a move: what you see is what you act on.
    const visible = new Set(visibleTools().map((x) => x.id));
    for (const id of [...selection]) if (!visible.has(id)) selection.delete(id);
    if (selectedId && !selection.has(selectedId)) {
      saveCurrentEdit();
      selectOnly([...selection][0] ?? null);
    }
    render();
  });
  sidebarHeader.appendChild(searchInp);
  sidebar.appendChild(sidebarHeader);

  const listEl = document.createElement("div");
  listEl.className = "tlib-list";
  listEl.style.flex = "1 1 auto";
  listEl.style.overflowY = "auto";
  listEl.tabIndex = 0;
  listEl.setAttribute("role", "listbox");
  listEl.setAttribute("aria-multiselectable", "true");
  listEl.addEventListener("keydown", (e) => {
    if (e.target !== listEl) return;
    if (e.key === "Delete" || e.key === "Backspace") {
      e.preventDefault();
      void deleteSelected();
    } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "a") {
      e.preventDefault();
      for (const x of visibleTools()) selection.add(x.id);
      render();
    }
  });
  // A drop below the last row moves to the end.
  listEl.addEventListener("dragover", (e) => {
    if (!dragging) return;
    e.preventDefault();
    e.stopPropagation();
  });
  listEl.addEventListener("drop", (e) => {
    if (!dragging) return;
    e.preventDefault();
    e.stopPropagation();
    dropOn(null);
  });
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
    selectOnly(newId);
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
  // Driven by the Import button; on its own it showed as a raw "Choose File"
  // control squeezed into the footer.
  fileInput.hidden = true;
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

  /** Make `id` the only selected tool and the one in the editor. */
  function selectOnly(id: string | null): void {
    const def = id ? tools.find((x) => x.id === id) : undefined;
    selectedId = def ? def.id : null;
    selection = new Set(def ? [def.id] : []);
    currentEdit = def ? JSON.parse(JSON.stringify(def)) : null;
  }

  function visibleTools(): ToolDef[] {
    if (!filterText) return tools;
    return tools.filter((x) => {
      const nameMatch = x.name.toLowerCase().includes(filterText);
      const typeMatch =
        x.toolType.toLowerCase().includes(filterText) ||
        getToolTypeLabel(x.toolType).toLowerCase().includes(filterText) ||
        TOOL_TYPE_LABELS[x.toolType].toLowerCase().includes(filterText);
      const numMatch = x.number !== undefined && String(x.number) === filterText;
      const diamMatch = formatLength(x.diameter, tu(x)).toLowerCase().includes(filterText);
      return nameMatch || typeMatch || numMatch || diamMatch;
    });
  }

  /** Click on a row: plain = select it, Ctrl/Cmd = toggle it, Shift = range from the anchor. */
  const onItemClick = (id: string, e: MouseEvent) => {
    saveCurrentEdit();
    const visible = visibleTools();
    if (e.shiftKey && selectedId) {
      const a = visible.findIndex((x) => x.id === selectedId);
      const b = visible.findIndex((x) => x.id === id);
      if (a >= 0 && b >= 0) {
        const [lo, hi] = a < b ? [a, b] : [b, a];
        if (!(e.ctrlKey || e.metaKey)) selection.clear();
        for (const x of visible.slice(lo, hi + 1)) selection.add(x.id);
        selection.add(selectedId); // the anchor stays the edited tool
        render();
        return;
      }
    }
    if (e.ctrlKey || e.metaKey) {
      if (selection.has(id) && selection.size > 1) {
        selection.delete(id);
        if (selectedId === id) {
          const next = [...selection][0];
          selectedId = next;
          currentEdit = JSON.parse(JSON.stringify(tools.find((x) => x.id === next)!));
        }
      } else if (!selection.has(id)) {
        selection.add(id);
        selectedId = id;
        currentEdit = JSON.parse(JSON.stringify(tools.find((x) => x.id === id)!));
      }
      render();
      return;
    }
    selectOnly(id);
    render();
  };

  /** Selected ids in list order. */
  const selectedInOrder = () => tools.filter((x) => selection.has(x.id)).map((x) => x.id);

  const deleteSelected = async () => {
    const ids = selectedInOrder();
    if (ids.length === 0) return;
    const first = tools.find((x) => x.id === ids[0])!;
    const many = ids.length > 1;
    const ok = await confirmDialog({
      title: many ? t("toolLibrary.deleteManyConfirmTitle") : t("toolLibrary.deleteConfirmTitle"),
      message: many
        ? t("toolLibrary.deleteManyConfirmMessage", { count: ids.length })
        : t("toolLibrary.deleteConfirmMessage", { name: first.name }),
      confirmLabel: many ? t("toolLibrary.deleteMany", { count: ids.length }) : t("common.delete"),
      danger: true,
    });
    if (!ok) return;
    saveCurrentEdit();
    // Select what takes the first deleted tool's place, as a file list does,
    // rather than jumping back to the top.
    const at = tools.findIndex((x) => x.id === ids[0]);
    removeTools(ids);
    tools = loadLibrary();
    selectOnly(tools[Math.min(at, tools.length - 1)]?.id ?? null);
    render();
    listEl.focus();
  };

  /** Move the selection one place up (-1) or down (+1), past the next unselected tool. */
  const moveSelected = (dir: -1 | 1) => {
    saveCurrentEdit();
    const ids = selectedInOrder();
    if (ids.length === 0) return;
    const rest = tools.filter((x) => !selection.has(x.id));
    const firstAt = tools.findIndex((x) => selection.has(x.id));
    // How many unselected tools sit above the first selected one.
    const above = tools.slice(0, firstAt).filter((x) => !selection.has(x.id)).length;
    const target = dir < 0 ? above - 1 : above + 1;
    if (target < 0 || target > rest.length) return;
    tools = moveTools(tools, ids, rest[target]?.id ?? null);
    saveLibrary(tools);
    render();
  };

  /** Ids being dragged within the list (null when no row drag is in progress). */
  let dragging: string[] | null = null;
  const dropOn = (beforeId: string | null) => {
    if (!dragging) return;
    saveCurrentEdit();
    tools = moveTools(tools, dragging, beforeId);
    saveLibrary(tools);
    dragging = null;
    render();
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

    const filteredTools = visibleTools();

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
      item.dataset.toolId = tDef.id;
      item.title = t("toolLibrary.listTip");

      if (selection.has(tDef.id)) {
        item.classList.add("selected");
        item.setAttribute("aria-selected", "true");
        item.style.background = "var(--accent-dim)";
        item.style.color = "#fff";
        // The tool in the editor reads strongest; the rest of a selection a step back.
        if (tDef.id !== selectedId) item.style.opacity = "0.8";
      } else {
        item.addEventListener("mouseover", () => {
          item.style.background = "var(--panel-2)";
        });
        item.addEventListener("mouseout", () => {
          item.style.background = "transparent";
        });
      }
      item.addEventListener("click", (e) => onItemClick(tDef.id, e));

      // Drag to reorder. Dragging a selected row carries the whole selection.
      item.draggable = true;
      item.addEventListener("dragstart", (e) => {
        saveCurrentEdit();
        dragging = selection.has(tDef.id) ? selectedInOrder() : [tDef.id];
        // Firefox starts no drag without data; the ids travel in `dragging`.
        e.dataTransfer?.setData("text/plain", tDef.name);
        if (e.dataTransfer) e.dataTransfer.effectAllowed = "move";
      });
      item.addEventListener("dragend", () => {
        dragging = null;
        item.style.boxShadow = "";
      });
      // Below the row's middle drops AFTER it; above, before it.
      const dropTarget = (e: DragEvent): string | null => {
        const r = item.getBoundingClientRect();
        if (r.height > 0 && e.clientY > r.top + r.height / 2) {
          const at = tools.findIndex((x) => x.id === tDef.id);
          return tools[at + 1]?.id ?? null;
        }
        return tDef.id;
      };
      item.addEventListener("dragover", (e) => {
        if (!dragging) return; // a file dragged in: the dialog's import handles it
        e.preventDefault();
        e.stopPropagation();
        if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
        item.style.boxShadow =
          dropTarget(e) === tDef.id ? "inset 0 2px 0 var(--accent)" : "inset 0 -2px 0 var(--accent)";
      });
      item.addEventListener("dragleave", () => {
        item.style.boxShadow = "";
      });
      item.addEventListener("drop", (e) => {
        if (!dragging) return;
        e.preventDefault();
        e.stopPropagation();
        dropOn(dropTarget(e));
      });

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
    const count = selection.size;

    // Header actions: move the selection, delete it.
    const headerRow = document.createElement("div");
    headerRow.style.display = "flex";
    headerRow.style.justifyContent = "flex-end";
    headerRow.style.gap = "6px";
    headerRow.style.marginBottom = "4px";

    const ordered = selectedInOrder();
    const firstAt = tools.findIndex((x) => x.id === ordered[0]);
    const lastAt = tools.findIndex((x) => x.id === ordered[ordered.length - 1]);
    const contiguous = lastAt - firstAt + 1 === ordered.length;
    // A filtered list hides where "up" goes, so moving waits for the filter to clear.
    const canMove = !filterText;
    const moveBtn = (dir: -1 | 1) => {
      const b = document.createElement("button");
      b.className = "btn";
      b.dataset.testid = dir < 0 ? "tlib-move-up" : "tlib-move-down";
      b.textContent = dir < 0 ? "↑" : "↓";
      const label = dir < 0 ? t("toolLibrary.moveUp") : t("toolLibrary.moveDown");
      b.title = canMove ? label : t("toolLibrary.moveFiltered");
      b.setAttribute("aria-label", label);
      // At an end of the list only when the selection is one solid block there.
      const atEnd = dir < 0 ? firstAt === 0 : lastAt === tools.length - 1;
      b.disabled = !canMove || (atEnd && contiguous);
      b.addEventListener("click", () => moveSelected(dir));
      return b;
    };
    headerRow.appendChild(moveBtn(-1));
    headerRow.appendChild(moveBtn(1));

    const delBtn = document.createElement("button");
    delBtn.className = "btn";
    delBtn.dataset.testid = "tlib-delete";
    delBtn.textContent = count > 1 ? t("toolLibrary.deleteMany", { count }) : t("toolLibrary.deleteTool");
    delBtn.title = t("toolLibrary.deleteTip");
    delBtn.style.color = "var(--danger)";
    delBtn.addEventListener("click", () => void deleteSelected());
    headerRow.appendChild(delBtn);
    editorWrap.appendChild(headerRow);

    if (count > 1) {
      // Several tools: nothing to edit as one, so say what is selected and stop.
      const multi = document.createElement("div");
      multi.dataset.testid = "tlib-multi";
      multi.style.cssText = "color:var(--text-dim);font-size:12px;line-height:1.5";
      multi.textContent = t("toolLibrary.selectedCount", { count });
      const list = document.createElement("ul");
      list.style.cssText = "margin:6px 0 0;padding-left:18px;color:var(--text)";
      for (const id of ordered) {
        const li = document.createElement("li");
        li.textContent = tools.find((x) => x.id === id)?.name ?? id;
        list.appendChild(li);
      }
      multi.appendChild(list);
      editorWrap.appendChild(multi);
      return;
    }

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
    const savedName = tDef.name;
    nameInp.addEventListener("input", () => {
      tDef.name = nameInp.value;
      renderList();
    });
    // A blank name leaves an empty row nobody can find; put the old one back.
    nameInp.addEventListener("change", () => {
      if (nameInp.value.trim() === "") {
        nameInp.value = savedName;
        tDef.name = savedName;
        renderList();
      }
    });
    editorWrap.appendChild(makeField(t("toolLibrary.name"), nameInp));

    // Tool number. Its own input rather than `numField` below: blank has to mean
    // unassigned, and it is a whole number. A text box, for the same reason as
    // the others: a number input reads "abc" or "1/8" as "", which used to
    // UNASSIGN the tool without a word.
    const numInp = document.createElement("input");
    numInp.type = "text";
    numInp.inputMode = "numeric";
    numInp.autocomplete = "off";
    numInp.className = "dim";
    numInp.dataset.testid = "tlib-number";
    numInp.placeholder = t("toolLibrary.unassigned");
    numInp.value = typeof tDef.number === "number" ? String(tDef.number) : "";
    numInp.title = t("toolLibrary.toolNumberTip");
    const numFieldEl = makeField(t("toolLibrary.toolNumber"), numInp);
    const commitNumber = () => {
      const raw = numInp.value.trim();
      numFieldEl.querySelector(".tlib-field-error")?.remove();
      if (raw !== "" && (!/^\d+$/.test(raw) || parseInt(raw, 10) < 1)) {
        numInp.setAttribute("aria-invalid", "true");
        const err = document.createElement("div");
        err.className = "tlib-field-error";
        err.setAttribute("role", "alert");
        err.textContent = t("toolLibrary.invalidToolNumber", { value: raw });
        numFieldEl.appendChild(err);
        return;
      }
      const v = raw === "" ? undefined : parseInt(raw, 10);
      numInp.removeAttribute("aria-invalid");
      tDef.number = v;
      // Write through before re-rendering: the sidebar reads `tools`, not the
      // edit copy, so a badge or a duplicate flag would otherwise lag a click.
      saveCurrentEdit();
      render();
    };
    numInp.addEventListener("change", commitNumber);
    editorWrap.appendChild(numFieldEl);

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
    const threads = threadsOn() || tools.some((x) => x.toolType === "thread-mill");
    for (const [v] of Object.entries(TOOL_TYPE_LABELS) as [ToolType, string][]) {
      if (v === "thread-mill" && !threads) continue;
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
    //
    // Every field says what it accepts. A value outside that range is refused
    // with a message, never stored: a zero diameter or feed, a negative safe Z, a
    // 200° V angle all used to be taken silently and only met again in the post
    // or the preview — or at the machine.
    type FieldOpts = {
      live?: boolean;
      conv?: "len" | "feed";
      /** Smallest allowed value, in the STORED unit (mm, mm/min, rpm, degrees). */
      min?: number;
      /** `min` itself is not allowed (must be greater). */
      minExclusive?: boolean;
      /** Largest allowed value, exclusive. */
      maxExclusive?: number;
      /** Blank clears the field (`clear` is called) instead of being an error. */
      clear?: () => void;
      testid?: string;
    };
    const numField = (
      label: string,
      get: () => number | undefined,
      set: (v: number) => void,
      opts: FieldOpts = {},
    ) => {
      const { live = false, conv: unitConv } = opts;
      // Text, not type=number: a number input cannot hold 1/8 or 1/8", and what
      // it did with them depended on the browser — read as "" (the old value
      // silently stayed) or, through parseFloat, as 1.
      const inp = document.createElement("input");
      inp.type = "text";
      inp.inputMode = "decimal";
      inp.autocomplete = "off";
      inp.spellcheck = false;
      inp.className = "dim";
      if (opts.testid) inp.dataset.testid = opts.testid;
      if (opts.clear) inp.placeholder = t("toolLibrary.notSet");

      const toView = (v: number): string =>
        unitConv === "feed"
          ? feedView(v, tuVal)
          : unitConv === "len"
            ? lenView(v, tuVal)
            : String(v);
      // The stored value for what is typed, or null if it cannot be read. A length
      // takes a unit and a fraction (1/8, 1/8", 3 1/4in, 3.175mm) through the same
      // reader as every length box in the editor; anything else takes a plain
      // number or a fraction, in the field's own unit.
      const read = (raw: string): number | null => {
        if (unitConv === "len") return parseLength(raw, tuVal);
        const v = parseNumberOrFraction(raw.trim().replace(/(\d),(\d)/g, "$1.$2"));
        return v === null ? null : unitConv ? toMM(v, tuVal) : v;
      };
      const inRange = (v: number): boolean => {
        if (!Number.isFinite(v)) return false;
        if (opts.min !== undefined && (opts.minExclusive ? v <= opts.min : v < opts.min)) return false;
        if (opts.maxExclusive !== undefined && v >= opts.maxExclusive) return false;
        return true;
      };
      /** What the field accepts, said in the field's own unit. */
      const rangeText = (): string => {
        const shown = (v: number) => (unitConv ? toView(v).replace(/\.?0+$/, "") : String(v));
        if (opts.min !== undefined && opts.maxExclusive !== undefined)
          return t("toolLibrary.rangeBetween", { min: shown(opts.min), max: shown(opts.maxExclusive) });
        if (opts.min !== undefined)
          return opts.minExclusive
            ? t("toolLibrary.rangeAbove", { min: shown(opts.min) })
            : t("toolLibrary.rangeAtLeast", { min: shown(opts.min) });
        return "";
      };

      const current = get();
      inp.value = current !== undefined ? toView(current) : "";

      const field = makeField(label, inp);
      const showError = (message: string | null) => {
        field.querySelector(".tlib-field-error")?.remove();
        if (message === null) {
          inp.removeAttribute("aria-invalid");
          return;
        }
        inp.setAttribute("aria-invalid", "true");
        const err = document.createElement("div");
        err.className = "tlib-field-error";
        err.setAttribute("role", "alert");
        err.textContent = message;
        field.appendChild(err);
      };

      inp.addEventListener("change", () => {
        const raw = inp.value.trim();
        if (raw === "" && opts.clear) {
          showError(null);
          opts.clear();
          return;
        }
        const v = read(raw);
        // Say so and keep the text, so it can be fixed; the tool is unchanged.
        if (v === null || !Number.isFinite(v)) {
          showError(
            unitConv === "len"
              ? t("toolLibrary.invalidLength", { value: raw })
              : t("toolLibrary.invalidNumber", { value: raw }),
          );
          return;
        }
        if (!inRange(v)) {
          showError(t("toolLibrary.outOfRange", { value: raw, range: rangeText() }));
          return;
        }
        showError(null);
        set(v);
        // Show what it was read as: 1/8" in a mm tool becomes 3.18.
        const now = get();
        if (now !== undefined) inp.value = toView(now);
        if (live) redrawDiagram();
      });
      if (live)
        inp.addEventListener("input", () => {
          const v = read(inp.value);
          if (v !== null && inRange(v)) {
            set(v);
            redrawDiagram();
          }
        });
      return field;
    };

    editorWrap.appendChild(
      numField(
        t("toolLibrary.diameter", { unit: tuVal }),
        () => tDef.diameter,
        (v) => {
          tDef.diameter = v;
          renderList();
        },
        { live: true, conv: "len", min: 0, minExclusive: true },
      ),
    );
    // How many cutting edges. Optional, like the stepdown: blank is "not said",
    // and a material's published numbers reach an end mill only when it is said
    // (cam/materials.ts), since a single flute on the two-flute row takes twice
    // the chip it was tested at.
    editorWrap.appendChild(
      numField(
        t("toolLibrary.flutes"),
        () => tDef.flutes,
        (v) => {
          tDef.flutes = Math.round(v);
        },
        {
          min: 1,
          maxExclusive: 21,
          testid: "tlib-flutes",
          clear: () => {
            delete tDef.flutes;
          },
        },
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
          // An included angle: 0 is a needle, 180 is flat. Neither cuts a V.
          { live: true, min: 0, minExclusive: true, maxExclusive: 180 },
        ),
      );
      editorWrap.appendChild(
        numField(
          t("toolLibrary.tipDiameter", { unit: tuVal }),
          () => tDef.tipDiameter,
          (v) => {
            tDef.tipDiameter = v;
          },
          // 0 is a sharp tip, which is a real V-bit.
          { live: true, conv: "len", min: 0 },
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
          { live: true, min: 0, minExclusive: true, maxExclusive: 180 },
        ),
      );
    }

    if (tDef.toolType === "thread-mill") {
      for (const key of ["neckDiameter", "reach", "tipFlat"] as const)
        editorWrap.appendChild(
          numField(
            t(`toolpath.${key}`, { unit: tuVal }),
            () => tDef[key],
            (v) => {
              tDef[key] = v;
            },
            // A tooth can come to a point; a neck and a reach have to be something.
            { live: true, conv: "len", min: 0, minExclusive: key !== "tipFlat", testid: `tlib-${key}` },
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
        // 0 is allowed, as the format allows it: a drag knife or a hand-started spindle.
        { min: 0 },
      ),
    );
    editorWrap.appendChild(
      numField(
        t("toolLibrary.feedrate", { unit: tuVal }),
        () => tDef.feedrate,
        (v) => {
          tDef.feedrate = v;
        },
        { conv: "feed", min: 0, minExclusive: true },
      ),
    );
    editorWrap.appendChild(
      numField(
        t("toolLibrary.plungeRate", { unit: tuVal }),
        () => tDef.plungeRate,
        (v) => {
          tDef.plungeRate = v;
        },
        { conv: "feed", min: 0, minExclusive: true },
      ),
    );
    // Pass depth, carried into a toolpath when this tool is loaded into it, as
    // Vectric's and Fusion's tool databases do. Optional: blank leaves the
    // toolpath's own step down alone.
    editorWrap.appendChild(
      numField(
        t("toolLibrary.stepdown", { unit: tuVal }),
        () => tDef.stepdown,
        (v) => {
          tDef.stepdown = v;
        },
        {
          conv: "len",
          min: 0,
          minExclusive: true,
          testid: "tlib-stepdown",
          clear: () => {
            delete tDef.stepdown;
          },
        },
      ),
    );
    editorWrap.appendChild(
      numField(
        t("toolLibrary.safeZ", { unit: tuVal }),
        () => tDef.safeZ,
        (v) => {
          tDef.safeZ = v;
        },
        // Above the stock top: a retract at or below it drags the cutter through the work.
        { conv: "len", min: 0, minExclusive: true },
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
