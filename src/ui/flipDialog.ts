/**
 * Flip — the double-sided machining setup dialog.
 *
 * Configures `doc.flip`: the flip direction, registration (dowel pins), and pin
 * geometry, previewing the flip axis and pin holes live on the canvas. It does
 * NOT export — the operator assigns each toolpath a Top/Bottom face in its own
 * dialog, and "Generate G-code" then produces the side-A and side-B programs
 * (see cam/flip.ts and camBar's generate()).
 */

import type { CADDocument, FlipSettings } from "../model/document";
import { type Box, defaultPins, defaultFlipSettings, pinsSymmetric, stockBox } from "../cam/flip";
import { formatLengthFine, parseLength, type Unit } from "../core/units";
import type { FlipPreview } from "../view/overlay";
import type { Vec2 } from "../core/vec2";
import { registerModal } from "./modal";
import { onLocaleChange, t } from "../i18n";

export interface FlipDialogParams {
  doc: CADDocument;
  /** Capture undo state before committing the change. */
  pushHistory?: () => void;
  /** Push flip axis + pin markers to the canvas overlay (null clears). */
  onPreview: (p: FlipPreview | null) => void;
  /** Called after the setup is committed, to refresh the toolpath list (face badges). */
  onDone: () => void;
}

function row(label: string, control: HTMLElement): { el: HTMLElement; labelEl: HTMLElement } {
  const r = document.createElement("label");
  r.style.cssText =
    "display:flex;align-items:center;justify-content:space-between;gap:12px;margin:8px 0;font-size:13px;color:var(--text);";
  const l = document.createElement("span");
  l.textContent = label;
  r.append(l, control);
  return { el: r, labelEl: l };
}

/** A length in the project's unit. Text, not a number box: it takes 1/4 and 6mm too. */
function lengthInput(mm: number, unit: Unit): HTMLInputElement {
  const i = document.createElement("input");
  i.type = "text";
  i.inputMode = "decimal";
  i.value = String(Number(formatLengthFine(mm, unit)));
  i.style.cssText = "width:90px;padding:4px 6px;";
  return i;
}

/** How far in from the stock's edge the pin nearest to one is, along the flip axis. */
function pinInset(pins: readonly Vec2[], axis: "h" | "v", stock: Box): number {
  return Math.min(
    ...pins.map((p) =>
      axis === "h"
        ? Math.min(p.y - stock.y, stock.y + stock.height - p.y)
        : Math.min(p.x - stock.x, stock.x + stock.width - p.x),
    ),
  );
}

function select<T extends string>(options: [T, string][], value: T): HTMLSelectElement {
  const s = document.createElement("select");
  s.style.cssText = "padding:4px 6px;";
  for (const [v, label] of options) {
    const o = document.createElement("option");
    o.value = v;
    o.textContent = label;
    if (v === value) o.selected = true;
    s.appendChild(o);
  }
  return s;
}

export function openFlipDialog(params: FlipDialogParams): void {
  const { doc, onPreview, onDone } = params;

  // Working copy — the live doc.flip is written only on Save.
  const base: FlipSettings = doc.flip
    ? { ...doc.flip, pins: doc.flip.pins.map((p) => ({ ...p })) }
    : defaultFlipSettings(doc);
  let enabled = doc.flip != null;
  const unit = doc.displayUnit;
  const stock = stockBox(doc);
  const placed = pinInset(base.pins, base.axis, stock);
  // Pins that still line up on this stock are left where they are, wherever that is, until
  // the inset or the direction is changed: opening this and pressing Save moves nothing.
  const pinsHold =
    base.pins.length > 0 && placed > 0 && pinsSymmetric(base.pins, base.axis, stock);
  const inset = pinsHold ? placed : pinInset(defaultPins(stock, base.axis), base.axis, stock);

  const backdrop = document.createElement("div");
  backdrop.className = "tp-backdrop";
  const dialog = document.createElement("div");
  dialog.className = "tp-dialog";
  dialog.style.width = "420px";
  dialog.addEventListener("click", (e) => e.stopPropagation());
  backdrop.appendChild(dialog);

  const hdr = document.createElement("div");
  hdr.className = "tp-dialog-header";
  const h = document.createElement("h3");
  h.textContent = t("flip.title");
  hdr.appendChild(h);
  dialog.appendChild(hdr);

  const body = document.createElement("div");
  body.className = "tp-dialog-body";
  dialog.appendChild(body);

  const enableChk = document.createElement("input");
  enableChk.type = "checkbox";
  enableChk.className = "settings-checkbox";
  enableChk.checked = enabled;

  const axisSel = select<"h" | "v">(
    [
      ["h", t("flip.dirHorizontal")],
      ["v", t("flip.dirVertical")],
    ],
    base.axis,
  );
  const regSel = select<"pins" | "none">(
    [
      ["pins", t("flip.regPins")],
      ["none", t("flip.regNone")],
    ],
    base.registration,
  );
  const diaIn = lengthInput(base.pinDiameter, unit);
  const depthIn = lengthInput(base.pinDepth, unit);
  const insetIn = lengthInput(inset, unit);
  /** What a field says, in mm; what it was opened with when untouched or not a length. */
  const read = (input: HTMLInputElement, was: number): number =>
    input.value === input.defaultValue ? was : (parseLength(input.value, unit) ?? was);
  for (const i of [diaIn, depthIn, insetIn]) i.defaultValue = i.value;

  const pinRows = document.createElement("div");
  const diaRow = row(t("flip.pinDiameter", { unit: doc.displayUnit }), diaIn);
  const depthRow = row(t("flip.pinDepth", { unit: doc.displayUnit }), depthIn);
  const insetRow = row(t("flip.pinInset", { unit: doc.displayUnit }), insetIn);
  pinRows.append(diaRow.el, depthRow.el, insetRow.el);

  const enableRow = row(t("flip.enable"), enableChk);
  const axisRow = row(t("flip.direction"), axisSel);
  const regRow = row(t("flip.registration"), regSel);

  body.append(
    enableRow.el,
    axisRow.el,
    regRow.el,
    pinRows,
  );

  const note = document.createElement("div");
  note.style.cssText = "margin-top:10px;font-size:12px;color:var(--text-dim);line-height:1.5;";
  note.innerHTML = t("flip.note");
  body.appendChild(note);

  const warn = document.createElement("div");
  warn.style.cssText =
    "margin-top:8px;font-size:12px;color:#e5a13a;line-height:1.4;min-height:16px;";
  body.appendChild(warn);

  const ftr = document.createElement("div");
  ftr.className = "tp-dialog-footer";
  const cancelBtn = document.createElement("button");
  cancelBtn.className = "btn";
  cancelBtn.textContent = t("common.cancel");
  const saveBtn = document.createElement("button");
  saveBtn.className = "btn tp-apply-btn";
  saveBtn.textContent = t("common.save");
  ftr.append(cancelBtn, saveBtn);
  dialog.appendChild(ftr);

  const working = (): FlipSettings => {
    const axis = axisSel.value as "h" | "v";
    const untouched = axis === base.axis && insetIn.value === insetIn.defaultValue;
    const pins =
      pinsHold && untouched
        ? base.pins.map((p) => ({ ...p }))
        : defaultPins(stock, axis, Math.max(0, read(insetIn, inset)));
    return {
      axis,
      registration: regSel.value as "pins" | "none",
      pinDiameter: Math.max(0.1, read(diaIn, base.pinDiameter)),
      pinDepth: Math.max(0, read(depthIn, base.pinDepth)),
      pins: regSel.value === "pins" ? pins : [],
    };
  };

  // The stock's centreline, which is what the part is turned over about.
  const axisLine = (axis: "h" | "v"): { a: Vec2; b: Vec2 } => {
    const cx = stock.x + stock.width / 2;
    const cy = stock.y + stock.height / 2;
    return axis === "h"
      ? { a: { x: cx, y: stock.y }, b: { x: cx, y: stock.y + stock.height } }
      : { a: { x: stock.x, y: cy }, b: { x: stock.x + stock.width, y: cy } };
  };

  const update = (): void => {
    enabled = enableChk.checked;
    const showPins = enabled && regSel.value === "pins";
    pinRows.style.display = enabled ? "" : "none";
    // "flex", not "": these rows get `display:flex` inline from row(), and setting "" would DELETE
    // it, leaving a plain inline <label> (the three pin fields ran together as text).
    diaRow.el.style.display = showPins ? "flex" : "none";
    depthRow.el.style.display = showPins ? "flex" : "none";
    insetRow.el.style.display = showPins ? "flex" : "none";
    axisSel.disabled = !enabled;
    regSel.disabled = !enabled;
    if (!enabled) {
      onPreview(null);
      warn.textContent = "";
      return;
    }
    const w = working();
    onPreview({ axis: axisLine(w.axis), pins: w.pins });
    warn.textContent = w.registration === "pins" && w.pins.length === 0 ? t("flip.noPins") : "";
  };

  const relabel = () => {
    h.textContent = t("flip.title");
    enableRow.labelEl.textContent = t("flip.enable");
    axisRow.labelEl.textContent = t("flip.direction");
    if (axisSel.options[0]) axisSel.options[0].textContent = t("flip.dirHorizontal");
    if (axisSel.options[1]) axisSel.options[1].textContent = t("flip.dirVertical");
    regRow.labelEl.textContent = t("flip.registration");
    if (regSel.options[0]) regSel.options[0].textContent = t("flip.regPins");
    if (regSel.options[1]) regSel.options[1].textContent = t("flip.regNone");
    diaRow.labelEl.textContent = t("flip.pinDiameter", { unit: doc.displayUnit });
    depthRow.labelEl.textContent = t("flip.pinDepth", { unit: doc.displayUnit });
    insetRow.labelEl.textContent = t("flip.pinInset", { unit: doc.displayUnit });
    note.innerHTML = t("flip.note");
    cancelBtn.textContent = t("common.cancel");
    saveBtn.textContent = t("common.save");
    update();
  };
  const unsubLocale = onLocaleChange(() => relabel());

  for (const el of [axisSel, regSel, diaIn, depthIn, insetIn]) el.addEventListener("input", update);
  enableChk.addEventListener("change", update);

  let settled = false;
  const finish = (): void => {
    if (settled) return;
    settled = true;
    unsubLocale();
    onPreview(null);
    dispose();
    backdrop.remove();
  };
  const dispose = registerModal(backdrop, finish);
  backdrop.addEventListener("click", (e) => {
    if (e.target === backdrop) finish();
  });
  cancelBtn.addEventListener("click", finish);

  saveBtn.addEventListener("click", () => {
    params.pushHistory?.();
    doc.flip = enableChk.checked ? working() : null;
    doc.emitChange();
    onDone();
    finish();
  });

  document.body.appendChild(backdrop);
  update();
  // Synchronously — a deferred focus steals typed input (see ui/modal.ts).
  enableChk.focus();
}
