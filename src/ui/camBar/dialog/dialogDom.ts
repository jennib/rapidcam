/**
 * Shared DOM builders, layout helpers, and unit formatting for the Add/Edit Toolpath dialog.
 */
import {
  builtinContext,
  type CADDocument,
  formulaNames,
  type LayerDef,
} from "../../../model/document";
import { StorageKeys } from "../../../core/storageKeys";
import { formatLength, formatFeed, toMM, parseLength, type Unit } from "../../../core/units";
import { evalExpr } from "../../../core/expr";
import { shownFormula, typedFormula, typedLength } from "../../../core/inchFormula";
import { clampOpParam, varMap } from "../../../model/variables";
import { ContextMenu } from "../../contextMenu";
import { varPickerEntries } from "../../propertiesBar";
import { opLayerId } from "../../../cam/types";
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

  // A feed is a length a minute, so its unit works as a length's does.
  const showExpr = (expr: string): string =>
    unitConv ? shownFormula(expr, getUnit(), formulaNames(doc)) : expr;

  const syncView = () => {
    const expr = state.paramExprs[paramKey];
    if (expr !== undefined) {
      inp.value = showExpr(expr);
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
      const len = unitConv ? typedLength(trimmed, getUnit()) : null;
      if (len !== null) {
        delete state.paramExprs[paramKey];
        commitNumber(len);
      } else if (isPlainNumber(trimmed)) {
        delete state.paramExprs[paramKey];
        const raw = toModel(parseFloat(trimmed));
        commitNumber(raw);
      } else {
        const names = formulaNames(doc);
        const formula = unitConv ? typedFormula(trimmed, getUnit(), names) : trimmed;
        state.paramExprs[paramKey] = formula;
        const ev = evalExpr(formula, names.vars);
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
    // Enter on a formula nobody touched: stored as it was, not as it is shown.
    const expr = state.paramExprs[paramKey];
    if (expr !== undefined && raw === showExpr(expr)) return;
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

/** The form's frame: its title, a close button, and the part that scrolls. */
export function buildFormShell(
  isNew: boolean,
  onClose: () => void,
): { form: HTMLElement; body: HTMLElement } {
  const form = document.createElement("div");
  form.className = "tp-dialog tp-toolpath-dialog";

  const header = document.createElement("div");
  header.className = "tp-dialog-header";
  const title = document.createElement("h3");
  title.textContent = isNew ? t("toolpath.addTitle") : t("toolpath.editTitle");
  header.appendChild(title);
  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "tp-dialog-close";
  closeBtn.innerHTML = "&#x2715;";
  closeBtn.title = t("common.cancel");
  closeBtn.setAttribute("aria-label", t("common.cancel"));
  closeBtn.addEventListener("click", () => onClose());
  header.appendChild(closeBtn);
  form.appendChild(header);

  const body = document.createElement("div");
  body.className = "tp-dialog-body";
  form.appendChild(body);
  return { form, body };
}
