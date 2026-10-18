/**
 * Shared DOM builders, layout helpers, and unit formatting for the Add/Edit Toolpath dialog.
 */
import { builtinContext, type CADDocument, type LayerDef } from "../../../model/document";
import { StorageKeys } from "../../../core/storageKeys";
import { formatLength, formatFeed, toMM, parseLength, type Unit } from "../../../core/units";
import { evalExpr } from "../../../core/expr";
import { clampOpParam, varMap } from "../../../model/variables";
import { ContextMenu } from "../../contextMenu";
import { varPickerEntries } from "../../propertiesBar";
import { opLayerId } from "../../../cam/types";
import { uiScaleFactor } from "../../overlayPlacement";
import { t, tPlural } from "../../../i18n";
import { CAM_TERMS } from "../../../cam/camTerms";

export function dSection(title: string): HTMLElement {
  const sec = document.createElement("div");
  sec.className = "tp-dialog-section";
  const h = document.createElement("div");
  h.className = "tp-dialog-section-title";
  h.textContent = title;
  sec.appendChild(h);
  return sec;
}

export function dField(label: string, control: HTMLElement, help?: string): HTMLElement {
  const g = document.createElement("div");
  g.className = "tp-field";
  const l = document.createElement("label");
  l.textContent = label;
  g.appendChild(l);
  g.appendChild(control);
  if (help) g.title = termTip(help);
  return g;
}

/**
 * A field row whose picker has long option names. The label sits above the picker, so the
 * picker gets the full dialog width. Side by side it gets about 190px, and the German
 * "Die Opferplatte — die Maschine muss leer sein" needs about 320px, so it was cut off.
 * The New Project dialog uses the same layout (`npd-stacked`).
 */
export function dStackedField(label: string, control: HTMLElement, help?: string): HTMLElement {
  const g = dField(label, control, help);
  g.classList.add("tp-stacked");
  return g;
}

/**
 * A glossary tooltip in the reader's language. Callers pass the English
 * `CAM_TERMS.<key>` (the drift guard in test/camTerms.test.ts reads those
 * references), and the matching `camTerms.<key>` translation is shown; any
 * other text passes through unchanged.
 */
export function termTip(help: string): string {
  const termKey = Object.keys(CAM_TERMS).find(
    (k) => CAM_TERMS[k as keyof typeof CAM_TERMS] === help,
  );
  return termKey ? t(`camTerms.${termKey}`) : help;
}

/**
 * Mark a field row as advanced: hidden until the user asks for all settings.
 *
 * The flag is an ATTRIBUTE, and the hiding is done by a stylesheet rule on the
 * dialog (`.tp-dialog:not(.tp-show-all) [data-adv]`), deliberately NOT by
 * `style.display`. Every section already drives `style.display` on these same
 * rows to gate them by op type — `cutSection.update()` alone sets it on ~25
 * rows — so a disclosure that also wrote inline display would be overwritten by
 * the next `update()` call and flicker back into view. Two independent reasons a
 * row can be hidden need two independent mechanisms; the inline one says "this
 * op type has no such setting", this one says "you asked for the short form".
 *
 * `!important` is what makes the two compose in the right order: a row the op
 * type hides stays hidden either way, and a row the op type shows is still
 * suppressed while the short form is on.
 */
export function markAdvanced<T extends HTMLElement>(el: T): T {
  el.setAttribute("data-adv", "");
  return el;
}

/**
 * Sections whose advanced rows the user last left expanded.
 *
 * Private windows and blocked site data throw on access, and a corrupt entry is
 * as likely as a missing one; every path here falls back to "nothing expanded",
 * which is the short form — safe, because every row is one click away either
 * way.
 */
function openSections(): Set<string> {
  try {
    const raw = localStorage.getItem(StorageKeys.toolpathOpenSections);
    if (!raw) return new Set();
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? new Set(parsed.filter((v) => typeof v === "string")) : new Set();
  } catch {
    return new Set();
  }
}

function setSectionOpen(key: string, open: boolean): void {
  const s = openSections();
  if (open) s.add(key);
  else s.delete(key);
  try {
    localStorage.setItem(StorageKeys.toolpathOpenSections, JSON.stringify([...s]));
  } catch {
    // Ignore — the class on the section still applies for this session.
  }
}

export interface DisclosureHandle {
  /**
   * Re-count the advanced rows this op type actually has and re-label the link,
   * hiding it entirely when there are none. Call from the section's `update()`:
   * which rows are gated in or out changes with the op type, and a link that
   * reveals nothing is worse than no link at all.
   */
  refresh: () => void;
}

/**
 * Give a section an in-place disclosure for its {@link markAdvanced} rows.
 *
 * Per section, at the foot of the section, rather than one switch for the whole
 * dialog. A single "Show all settings" was the first thing built here and it was
 * wrong in a way worth recording: it is a lever with no locality — you tick it
 * in the footer and rows appear somewhere above, possibly scrolled off-screen,
 * with nothing to say what appeared or where. It also answers the wrong
 * question. Nobody wants "all of it"; they want the one row they came for, and
 * the section it lives in is the clue they already have. Fusion, Vectric and
 * LightBurn all disclose per section for this reason.
 *
 * The link must be appended LAST, so call this after the section's rows are in.
 */
export function attachDisclosure(section: HTMLElement, key: string): DisclosureHandle {
  const link = document.createElement("button");
  link.type = "button";
  link.className = "tp-disclosure";
  link.dataset.disclosure = key;

  let open = openSections().has(key);

  /**
   * Advanced rows this op type actually shows. A row the op type has gated out
   * carries an inline `display:none` and is not counted — the alternative is a
   * chamfer offering "Show 4 more" and revealing one.
   */
  const liveAdvanced = (): HTMLElement[] =>
    [...section.querySelectorAll<HTMLElement>("[data-adv]")].filter(
      (el) => el.style.display !== "none",
    );

  const refresh = () => {
    const n = liveAdvanced().length;
    link.style.display = n === 0 ? "none" : "";
    link.textContent = open ? t("toolpath.showFewer") : tPlural("toolpath.showMore", n, { n });
    link.title = open
      ? t("toolpath.hideAdvancedTip")
      : t("toolpath.showAdvancedTip");
  };

  const apply = () => {
    section.classList.toggle("tp-section-open", open);
    refresh();
  };

  link.addEventListener("click", () => {
    open = !open;
    setSectionOpen(key, open);
    apply();
  });

  section.appendChild(link);
  apply();
  return { refresh };
}

export function lenU(mm: number, doc: CADDocument): string {
  const du = doc.displayUnit;
  return `${formatLength(mm, du)}${du}`;
}

export function feedU(mmPerMin: number, doc: CADDocument): string {
  return `${formatFeed(mmPerMin, doc.displayUnit)} ${doc.displayUnit}/min`;
}

export function beamLayer(
  doc: CADDocument,
  entityIds: readonly string[] | undefined,
  overridden: boolean | undefined,
): LayerDef | null {
  if (!doc.isLaser || overridden) return null;
  const id = opLayerId(entityIds, doc.entities);
  if (id === null) return null;
  const layer = doc.layers.find((l) => l.id === id);
  return layer?.laser ? layer : null;
}

export const getBeamLayer = beamLayer;

const fxMenu = new ContextMenu();

export function isPlainNumber(s: string): boolean {
  const trimmed = s.trim();
  if (trimmed === "") return false;
  return Number.isFinite(parseFloat(trimmed)) && !Number.isNaN(Number(trimmed));
}

export function attachVarAutocomplete(
  doc: CADDocument,
  input: HTMLInputElement,
  container: HTMLElement,
): void {
  const names = [...varMap(doc.variables, builtinContext(doc)).keys()];
  if (names.length === 0) return;
  const dl = document.createElement("datalist");
  dl.id = `_camv-${Math.random().toString(36).slice(2)}`;
  for (const name of names) {
    const opt = document.createElement("option");
    opt.value = name;
    dl.appendChild(opt);
  }
  container.appendChild(dl);
  input.setAttribute("list", dl.id);
}

export interface ParamRowOptions {
  placeholder?: string;
  title?: string;
  onChange?: (v: number) => void;
  onFork?: () => void;
  /** Plain-English definition, shown as a tooltip on the field row. */
  help?: string;
  /** Unit for length/feed display & entry; a getter lets rows follow a tool loaded later. Defaults to the document's display unit. */
  unit?: Unit | (() => Unit);
}

export interface ParamRowHandle {
  el: HTMLElement;
  inp: HTMLInputElement;
  badge: HTMLSpanElement;
  setValue: (exprOrVal: string | number) => void;
  updateBadge: () => void;
  syncView: () => void;
}

/**
 * An interactive CAM dialog property row with parametric expression support,
 * variable autocomplete, and dynamic ƒx formula indicator.
 */
export function paramRow(
  doc: CADDocument,
  state: { paramExprs: Record<string, string> },
  paramKey: string,
  label: string,
  get: () => number,
  set: (v: number) => void,
  unitConv?: "len" | "feed",
  opts?: ParamRowOptions,
): ParamRowHandle {
  const inp = document.createElement("input");
  inp.type = "text";
  inp.className = "dim";
  if (opts?.placeholder) inp.placeholder = opts.placeholder;
  if (opts?.title) inp.title = opts.title;

  const getUnit = (): Unit => {
    const u = opts?.unit;
    return (typeof u === "function" ? u() : u) ?? doc.displayUnit;
  };

  const toView = (v: number): string =>
    unitConv === "feed"
      ? formatFeed(v, getUnit())
      : unitConv === "len"
        ? formatLength(v, getUnit())
        : String(v);
  const toModel = (v: number) => (unitConv ? toMM(v, getUnit()) : v);

  const badge = document.createElement("span");
  badge.className = "tp-fx-badge";
  badge.style.cssText =
    "cursor:pointer;font-style:italic;padding:0 4px;user-select:none;flex:0 0 auto;";

  const updateBadge = () => {
    const expr = state.paramExprs[paramKey];
    if (expr !== undefined && expr.trim() !== "") {
      const vm = varMap(doc.variables, builtinContext(doc));
      const len = unitConv === "len" ? parseLength(expr, getUnit()) : null;
      const ev = len ?? evalExpr(expr, vm);
      const broken = ev === null || !Number.isFinite(ev);
      badge.textContent = broken ? "broken" : "ƒx";
      badge.style.color = broken ? "var(--danger,#e05555)" : "var(--accent,#5b9)";
      badge.style.opacity = "0.95";
      badge.title = broken
        ? t("toolpath.brokenFormula", { expr })
        : t("toolpath.formulaBound", { expr });
    } else {
      badge.textContent = "ƒx";
      badge.style.color = "var(--text-dim,#8b909c)";
      badge.style.opacity = "0.45";
      badge.title = t("toolpath.formulaTip");
    }
  };

  const syncView = () => {
    const expr = state.paramExprs[paramKey];
    if (expr !== undefined) {
      inp.value = expr;
    } else {
      inp.value = toView(get());
    }
    updateBadge();
  };

  /**
   * Clamp through the shared CAM param table, so a value typed here lands on the
   * exact number `applyOpParam` would produce for the same field on the next
   * solve — a row and its expression can never disagree.
   */
  const commitNumber = (raw: number) => {
    const num = clampOpParam(paramKey, raw);
    if (num === null) return;
    set(num);
    opts?.onChange?.(num);
  };

  const setValue = (exprOrVal: string | number) => {
    if (typeof exprOrVal === "number") {
      delete state.paramExprs[paramKey];
      commitNumber(exprOrVal);
    } else {
      const trimmed = exprOrVal.trim();
      const len = unitConv === "len" ? parseLength(trimmed, getUnit()) : null;
      if (len !== null) {
        delete state.paramExprs[paramKey];
        commitNumber(len);
      } else if (isPlainNumber(trimmed)) {
        delete state.paramExprs[paramKey];
        const raw = toModel(parseFloat(trimmed));
        commitNumber(raw);
      } else {
        state.paramExprs[paramKey] = trimmed;
        const ev = evalExpr(trimmed, varMap(doc.variables, builtinContext(doc)));
        if (ev !== null) commitNumber(ev);
      }
    }
    syncView();
  };

  badge.addEventListener("click", () => {
    const expr = state.paramExprs[paramKey];
    if (expr !== undefined) {
      delete state.paramExprs[paramKey];
      syncView();
      opts?.onChange?.(get());
    } else {
      const rect = badge.getBoundingClientRect();
      const entries = varPickerEntries(doc.variables, (name) => {
        setValue(name);
        inp.focus();
      });
      fxMenu.show(rect.left, rect.bottom + 2, entries);
    }
  });

  const commit = () => {
    opts?.onFork?.();
    const raw = inp.value.trim();
    if (raw === "") {
      syncView();
      return;
    }
    setValue(raw);
  };

  inp.addEventListener("change", commit);
  inp.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      commit();
      inp.blur();
    }
  });

  syncView();

  const wrap = document.createElement("div");
  wrap.style.cssText = "display:flex;align-items:center;gap:4px;flex:1 1 auto;width:0;";
  wrap.appendChild(inp);
  wrap.appendChild(badge);

  attachVarAutocomplete(doc, inp, wrap);

  const el = dField(label, wrap, opts?.help);
  return { el, inp, badge, setValue, updateBadge, syncView };
}

/** A rectangle in window pixels: the visual pixels `getBoundingClientRect` reports. */
export interface DialogBox {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** Area two boxes share; zero when they only touch or do not meet. */
export function overlapArea(a: DialogBox, b: DialogBox): number {
  const w = Math.min(a.right, b.right) - Math.max(a.left, b.left);
  const h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
  return w > 0 && h > 0 ? w * h : 0;
}

/**
 * The left edge a dialog should take so it covers as little of the drawing as
 * it can, while the user picks shapes from that drawing.
 *
 * Keeps `current` when that already clears the drawing. Otherwise it tries each
 * of `sides` (the edges a dialog docks to) and takes the one covering least. Ties
 * keep the earlier candidate, so a drawing far from the dialog moves nothing. A
 * drawing wider than the free space on both sides stays partly covered whichever
 * side wins: moving cannot clear that case, only getting out of the way can.
 */
export function clearDialogLeft(
  current: number,
  dialog: { width: number; top: number; bottom: number },
  drawing: DialogBox | null,
  sides: readonly number[],
): number {
  if (!drawing) return current;
  const coverAt = (left: number) =>
    overlapArea({ left, right: left + dialog.width, top: dialog.top, bottom: dialog.bottom }, drawing);
  let best = current;
  let bestCover = coverAt(current);
  for (const left of sides) {
    if (bestCover === 0) break;
    const cover = coverAt(left);
    if (cover < bestCover) {
      best = left;
      bestCover = cover;
    }
  }
  return best;
}

/** Backdrop + draggable dialog frame (header, close, body). */
/**
 * Schema version for the remembered dialog position. Bump when a change makes
 * previously-saved positions actively wrong rather than merely stale — restoring
 * one then hides the new behaviour behind a localStorage entry the user cannot
 * see. Bumped to 1 when the dialog gained full-window height.
 */
const POS_VERSION = 1;

/**
 * Width of the toolpath dialog. style.css sets the same width on `.tp-toolpath-dialog`; keep
 * the two in step. It is exported so the position tests measure the dialog at its real width.
 */
export const TOOLPATH_DIALOG_WIDTH = 440;

export function buildDialogShell(
  isNew: boolean,
  onClose: () => void,
  drawing?: () => DialogBox | null,
): { backdrop: HTMLElement; dialog: HTMLElement; body: HTMLElement } {
  const backdrop = document.createElement("div");
  backdrop.id = "tp-dialog-backdrop";
  backdrop.className = "tp-backdrop";
  backdrop.style.pointerEvents = "none";
  backdrop.style.background = "none";

  const dialog = document.createElement("div");
  dialog.className = "tp-dialog tp-toolpath-dialog";
  dialog.style.pointerEvents = "auto";
  dialog.addEventListener("click", (e) => e.stopPropagation());
  backdrop.appendChild(dialog);

  // Position: restore the last dragged position; otherwise default to the right
  // side of the screen (just left of the right-hand panel). Once the user drags
  // it, that position is remembered (localStorage) and wins on the next open.
  const DIALOG_W = TOOLPATH_DIALOG_WIDTH;
  /** Gap kept between the dialog and the window edges. */
  const MARGIN = 12;
  /** Below this the dialog is unusable, so it stops shrinking and overflows instead. */
  const MIN_H = 220;
  const applyPos = (left: number, top: number) => {
    // `left`/`top` are in the dialog's OWN space, but the window is measured in
    // visual pixels, and this element carries the interface-size zoom. Without
    // dividing, a 130% app clamps against a window it thinks is 30% larger than
    // it is and sizes the dialog past the bottom of the screen — measured at
    // 1075px tall in an 851px window. See ui/overlayPlacement.ts.
    const z = uiScaleFactor();
    const winW = window.innerWidth / z;
    const winH = window.innerHeight / z;
    const maxLeft = Math.max(0, winW - 100);
    const maxTop = Math.max(0, winH - 50);
    const t = Math.max(0, Math.min(top, maxTop));
    dialog.style.position = "absolute";
    dialog.style.margin = "0";
    dialog.style.left = `${Math.max(0, Math.min(left, maxLeft))}px`;
    dialog.style.top = `${t}px`;
    // Height follows the position rather than a fixed fraction of the viewport.
    // A constant `max-height: 82vh` (the CSS fallback) wasted whatever space was
    // left below the dialog, which was most of it once the default top sat under
    // the toolbars — and dragging the dialog upward gained nothing. This way the
    // dialog always fills to the bottom of the window from wherever it sits.
    dialog.style.maxHeight = `${Math.max(MIN_H, winH - t - MARGIN)}px`;
  };

  let positioned = false;
  let start = { left: 0, top: MARGIN };
  const storedPos = localStorage.getItem(StorageKeys.toolpathDialogPosition);
  if (storedPos) {
    try {
      const { left, top, v } = JSON.parse(storedPos);
      const lVal = parseFloat(left);
      const tVal = parseFloat(top);
      // Positions saved before POS_VERSION are ignored ONCE. They were chosen
      // against a dialog that defaulted below the toolbars and was capped at
      // 82vh, so restoring one reinstates exactly the low, short placement this
      // change exists to remove — and the user has no way to know a stale
      // localStorage entry is why the new default never appears. The next drag
      // saves at the current version and is honoured from then on.
      if (v === POS_VERSION && !Number.isNaN(lVal) && !Number.isNaN(tVal)) {
        start = { left: lVal, top: tVal };
        positioned = true;
      }
    } catch {
      // Ignore malformed localStorage data
    }
  }
  // The default docks to the right panel. Its edge is measured in window pixels,
  // so it is divided into dialog space like everything else here.
  const z = uiScaleFactor();
  const rp = document.getElementById("right-panel")?.getBoundingClientRect();
  const rightDefault = (rp ? rp.left : window.innerWidth) / z - DIALOG_W - 16;
  // The left side starts past the tool palette, which sits at the window's left
  // edge. A dialog over it hides every tool while it is open.
  const palette = document.getElementById("toolpalette")?.getBoundingClientRect();
  const leftDefault = (palette ? palette.right / z : 0) + MARGIN;
  if (!positioned) {
    // Top of the WINDOW, not top of the right panel. Aligning with the panel put
    // the dialog below the constraint and align toolbars and cost it their
    // height for nothing: those bars are empty at this x, so the dialog sat low
    // and short while the space above it went unused. This dialog is the tallest
    // in the app and the one that actually needs the room.
    start = { left: rightDefault, top: MARGIN };
  }
  // The user picks shapes from the drawing with this open, so keep it off them.
  const box = drawing?.() ?? null;
  const drawingDialog = box && {
    left: box.left / z,
    right: box.right / z,
    top: box.top / z,
    bottom: box.bottom / z,
  };
  const dialogBox = { width: DIALOG_W, top: start.top, bottom: window.innerHeight / z - MARGIN };
  let left = clearDialogLeft(start.left, dialogBox, drawingDialog, [rightDefault, leftDefault]);
  // The palette wins over a stored position: a dialog that covers it leaves the
  // tools unreachable, so it moves past the palette instead.
  if (palette) {
    const paletteDialog = {
      left: palette.left / z,
      right: palette.right / z,
      top: palette.top / z,
      bottom: palette.bottom / z,
    };
    const overPalette = overlapArea(
      { left, right: left + DIALOG_W, top: dialogBox.top, bottom: dialogBox.bottom },
      paletteDialog,
    );
    if (overPalette > 0) left = leftDefault;
  }
  applyPos(left, start.top);

  // Re-clamp on window resize so the dialog can't strand off-screen when the
  // viewport shrinks. Self-removes on the first resize after any close path
  // (the backdrop is gone), so it needs no explicit teardown hook.
  const onResize = () => {
    if (!backdrop.isConnected) {
      window.removeEventListener("resize", onResize);
      return;
    }
    applyPos(parseFloat(dialog.style.left) || 0, parseFloat(dialog.style.top) || 0);
  };
  window.addEventListener("resize", onResize);

  const dheader = document.createElement("div");
  dheader.className = "tp-dialog-header";
  dheader.style.cursor = "move";

  let isDragging = false,
    startX = 0,
    startY = 0,
    startLeft = 0,
    startTop = 0;
  const onMouseMove = (e: MouseEvent) => {
    if (!isDragging) return;
    // Pointer deltas are visual pixels; `left`/`top` are in the dialog's own
    // pre-zoom space. Undivided, the dialog outruns the cursor at 130%.
    const z = uiScaleFactor();
    dialog.style.left = `${startLeft + (e.clientX - startX) / z}px`;
    dialog.style.top = `${startTop + (e.clientY - startY) / z}px`;
  };
  const onMouseUp = () => {
    isDragging = false;
    document.removeEventListener("mousemove", onMouseMove);
    document.removeEventListener("mouseup", onMouseUp);
    localStorage.setItem(
      StorageKeys.toolpathDialogPosition,
      JSON.stringify({
        v: POS_VERSION,
        left: dialog.style.left,
        top: dialog.style.top,
      }),
    );
  };
  dheader.addEventListener("mousedown", (e) => {
    if ((e.target as HTMLElement).closest(".tp-dialog-close")) return;
    isDragging = true;
    startX = e.clientX;
    startY = e.clientY;
    const rect = dialog.getBoundingClientRect();
    startLeft = rect.left;
    startTop = rect.top;
    dialog.style.position = "absolute";
    dialog.style.margin = "0";
    dialog.style.left = `${startLeft}px`;
    dialog.style.top = `${startTop}px`;
    document.addEventListener("mousemove", onMouseMove);
    document.addEventListener("mouseup", onMouseUp);
  });

  const dtitle = document.createElement("h3");
  dtitle.textContent = isNew ? t("toolpath.addTitle") : t("toolpath.editTitle");
  dtitle.style.userSelect = "none";
  dheader.appendChild(dtitle);
  const closeBtn = document.createElement("button");
  closeBtn.className = "tp-dialog-close";
  closeBtn.innerHTML = "&#x2715;";
  closeBtn.addEventListener("click", () => onClose());
  dheader.appendChild(closeBtn);
  dialog.appendChild(dheader);

  const body = document.createElement("div");
  body.className = "tp-dialog-body";
  dialog.appendChild(body);

  return { backdrop, dialog, body };
}
