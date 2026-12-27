/**
 * The Finger Joint tool's form — Vectric's Finger Joint panel, floating beside
 * the canvas so the joints it edits stay in view (a peek dialog, as Stitch's).
 *
 * The form always holds ONE set of settings. With joints selected it shows the
 * first one's and an edit applies to all of them; with none selected it holds
 * the settings the next joint is made with. Either way the values are
 * remembered, so the tool opens on what was used last (as Vectric's does).
 */

import { StorageKeys } from "../core/storageKeys";
import { formatLengthFine, parseLength, type Unit } from "../core/units";
import { t, tPlural } from "../i18n";
import {
  defaultJointSettings,
  FINGER_FILLETS,
  type FingerFillet,
  type FingerJointSettings,
  jointSettingsOf,
} from "../model/fingerJoint";
import { makeDialogDraggable } from "./dialogDrag";
import { uiScaleFactor } from "./overlayPlacement";

/** Gap kept below the panel, and the least height it shrinks to (header, a row, footer). */
const FIT_MARGIN = 12;
const FIT_MIN_H = 200;

export type FingerJointAction = "swap" | "reverse" | "bake" | "remove" | "cutOut" | "close";

export interface FingerJointPanelHost {
  unit(): Unit;
  stockThickness(): number;
  /** The project's joint clearance, which the allowance can follow. */
  fitAllowance(): number;
  /** The form was edited: these are its settings now. */
  onChange(settings: FingerJointSettings): void;
  onAction(action: FingerJointAction): void;
}

/** Marks remembered settings whose relief radius cannot be the old 1.5 mm default. */
const SAVED_VERSION = 2;

/** The remembered settings, or the defaults for this unit, sheet and project clearance. */
export function loadJointSettings(unit: Unit, stock: number, fit: number): FingerJointSettings {
  const s = rememberedJointSettings(unit, stock);
  if (s.allowanceFromProject) s.allowance = fit;
  return s;
}

function rememberedJointSettings(unit: Unit, stock: number): FingerJointSettings {
  // Following the project is the form's default for someone new to the tool,
  // and ONLY the form's: `defaultJointSettings` stays a plain typed allowance,
  // because code that spreads it and sets `allowance` means that number.
  const d = defaultJointSettings(unit === "in" ? "in" : "mm", stock);
  try {
    const raw = JSON.parse(localStorage.getItem(StorageKeys.fingerJointSettings) ?? "null");
    if (raw && typeof raw === "object") {
      const s = { ...d };
      for (const k of ["fingerW", "gapW", "borderW", "allowance", "depthA", "depthB", "filletR"] as const) {
        if (typeof raw[k] === "number" && Number.isFinite(raw[k]) && raw[k] >= 0) s[k] = raw[k];
      }
      if (typeof raw.depthFromSheet === "boolean") s.depthFromSheet = raw.depthFromSheet;
      // Remembered from before the switch existed: the allowance was typed, keep it.
      s.allowanceFromProject = raw.allowanceFromProject === true;
      // Remembered from before SAVED_VERSION: a relief of 1.5 is the old default, which
      // is too tight for a 1/8" bit. The whole form is stored on any change, so it is
      // there without anyone having typed it.
      if (raw.version !== SAVED_VERSION && raw.filletR === 1.5) s.filletR = d.filletR;
      if (FINGER_FILLETS.includes(raw.fillet)) s.fillet = raw.fillet;
      if (s.depthFromSheet) s.depthA = s.depthB = stock;
      return s;
    }
  } catch {
    /* private mode or a corrupt entry: the defaults */
  }
  return { ...d, allowanceFromProject: true };
}

export function saveJointSettings(s: FingerJointSettings): void {
  try {
    localStorage.setItem(StorageKeys.fingerJointSettings, JSON.stringify({ ...jointSettingsOf(s), version: SAVED_VERSION }));
  } catch {
    /* ignore */
  }
}

type LengthKey = "fingerW" | "gapW" | "borderW" | "allowance" | "depthA" | "depthB" | "filletR";

export class FingerJointPanel {
  readonly el: HTMLElement;
  private s: FingerJointSettings;
  private inputs = new Map<LengthKey, HTMLInputElement>();
  private fromSheet: HTMLInputElement;
  private fromProject: HTMLInputElement;
  private filletSel: HTMLSelectElement;
  private status: HTMLElement;
  private actions = new Map<FingerJointAction, HTMLButtonElement>();
  private cutOut: HTMLButtonElement;
  private cutOutNote: HTMLElement;

  constructor(
    private host: FingerJointPanelHost,
    initial: FingerJointSettings,
  ) {
    this.s = jointSettingsOf(initial);
    const dialog = document.createElement("div");
    dialog.className = "tp-dialog fj-panel";
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-label", t("fingerJoint.title"));
    dialog.style.cssText = "position:fixed;right:16px;top:96px;width:300px;z-index:50;";
    this.el = dialog;

    const hdr = document.createElement("div");
    hdr.className = "tp-dialog-header";
    const h = document.createElement("h3");
    h.textContent = t("fingerJoint.title");
    hdr.appendChild(h);
    dialog.appendChild(hdr);
    makeDialogDraggable(dialog, hdr, () => this.fit());

    const body = document.createElement("div");
    body.className = "tp-dialog-body";
    body.style.cssText = "font-size:13px;";
    dialog.appendChild(body);

    this.status = document.createElement("div");
    this.status.setAttribute("data-testid", "fj-status");
    this.status.setAttribute("role", "status");
    this.status.style.cssText = "margin:0 0 8px;line-height:1.4;min-height:36px;color:var(--text);";
    body.appendChild(this.status);

    body.append(
      this.lengthRow("fingerW", t("fingerJoint.fingerWidth"), t("fingerJoint.fingerWidthTip")),
      this.lengthRow("gapW", t("fingerJoint.gapWidth"), t("fingerJoint.gapWidthTip")),
      this.lengthRow("borderW", t("fingerJoint.borderWidth"), t("fingerJoint.borderWidthTip")),
    );
    // The allowance can follow the project's joint clearance, as the depths
    // follow the material thickness.
    this.fromProject = document.createElement("input");
    this.fromProject.type = "checkbox";
    this.fromProject.setAttribute("data-testid", "fj-from-project");
    this.fromProject.addEventListener("change", () => {
      this.s.allowanceFromProject = this.fromProject.checked;
      if (this.s.allowanceFromProject) this.s.allowance = this.host.fitAllowance();
      this.refresh();
      this.emit();
    });
    const projectRow = document.createElement("label");
    projectRow.style.cssText = "display:flex;align-items:center;gap:6px;margin:10px 0 4px;";
    projectRow.append(this.fromProject, document.createTextNode(t("fingerJoint.allowanceFromProject")));
    body.append(
      projectRow,
      this.lengthRow("allowance", t("fingerJoint.allowance"), t("fingerJoint.allowanceTip")),
    );

    this.fromSheet = document.createElement("input");
    this.fromSheet.type = "checkbox";
    this.fromSheet.setAttribute("data-testid", "fj-from-sheet");
    this.fromSheet.addEventListener("change", () => {
      this.s.depthFromSheet = this.fromSheet.checked;
      if (this.s.depthFromSheet) this.s.depthA = this.s.depthB = this.host.stockThickness();
      this.refresh();
      this.emit();
    });
    const sheetRow = document.createElement("label");
    sheetRow.style.cssText = "display:flex;align-items:center;gap:6px;margin:10px 0 4px;";
    sheetRow.append(this.fromSheet, document.createTextNode(t("fingerJoint.depthFromSheet")));
    body.append(
      sheetRow,
      this.lengthRow("depthA", t("fingerJoint.depthA"), t("fingerJoint.depthATip")),
      this.lengthRow("depthB", t("fingerJoint.depthB"), t("fingerJoint.depthBTip")),
    );

    this.filletSel = document.createElement("select");
    this.filletSel.setAttribute("data-testid", "fj-fillet");
    this.filletSel.style.cssText = "padding:3px 4px;";
    const names: Record<FingerFillet, string> = {
      none: t("fingerJoint.reliefNone"),
      dogbone: t("fingerJoint.reliefDogbone"),
      "tbone-base": t("fingerJoint.reliefTboneBase"),
      "tbone-finger": t("fingerJoint.reliefTboneFinger"),
    };
    for (const f of FINGER_FILLETS) {
      const o = document.createElement("option");
      o.value = f;
      o.textContent = names[f];
      this.filletSel.appendChild(o);
    }
    this.filletSel.addEventListener("change", () => {
      this.s.fillet = this.filletSel.value as FingerFillet;
      this.refresh();
      this.emit();
    });
    body.append(
      this.row(t("fingerJoint.relief"), this.filletSel, t("fingerJoint.reliefTip")),
      this.lengthRow("filletR", t("fingerJoint.reliefRadius"), t("fingerJoint.reliefRadiusTip")),
    );

    // The buttons sit in the footer, which never scrolls: on a short window
    // the settings scroll and Swap, Bake, Remove and Done stay in reach.
    const acts = document.createElement("div");
    acts.style.cssText = "display:flex;flex-wrap:wrap;gap:6px;flex:1 1 auto;";
    for (const [a, label, tip] of [
      ["swap", t("fingerJoint.swapSides"), t("fingerJoint.swapSidesTip")],
      ["reverse", t("fingerJoint.reverse"), t("fingerJoint.reverseTip")],
      ["bake", t("fingerJoint.bake"), t("fingerJoint.bakeTip")],
      ["remove", t("fingerJoint.remove"), ""],
    ] as const) {
      const b = document.createElement("button");
      b.className = "btn";
      b.textContent = label;
      if (tip) b.title = tip;
      b.setAttribute("data-testid", `fj-${a}`);
      b.addEventListener("click", () => this.host.onAction(a));
      this.actions.set(a, b);
      acts.appendChild(b);
    }

    const ftr = document.createElement("div");
    ftr.className = "tp-dialog-footer";
    ftr.style.cssText = "flex-wrap:wrap;align-items:flex-end;";
    // What comes after the joint, on a line of its own above what changes it.
    this.cutOut = document.createElement("button");
    this.cutOut.className = "btn";
    this.cutOut.style.cssText = "flex:1 1 100%;";
    this.cutOut.title = t("fingerJoint.cutOutTip");
    this.cutOut.setAttribute("data-testid", "fj-cutOut");
    this.cutOut.addEventListener("click", () => this.host.onAction("cutOut"));
    this.cutOutNote = document.createElement("div");
    this.cutOutNote.style.cssText = "flex:1 1 100%;font-size:12px;line-height:1.35;color:var(--text-dim);";
    this.cutOutNote.setAttribute("data-testid", "fj-cutOut-note");
    ftr.append(this.cutOut, this.cutOutNote);
    ftr.appendChild(acts);
    const close = document.createElement("button");
    close.className = "btn tp-apply-btn";
    close.textContent = t("fingerJoint.done");
    close.addEventListener("click", () => this.host.onAction("close"));
    ftr.appendChild(close);
    dialog.appendChild(ftr);

    // Keys typed in the form are the form's: the canvas's single-key tool
    // shortcuts and Delete must not fire while a width is being typed.
    dialog.addEventListener("keydown", (e) => {
      if (e.key === "Escape") return; // let Esc reach the tool (deselect / close)
      e.stopPropagation();
    });

    this.refresh();
    this.setSelected(0);
    this.setCutOut(null);
    document.body.appendChild(dialog);
    window.addEventListener("resize", this.onResize);
    this.fit();
  }

  private readonly onResize = (): void => this.fit();

  /**
   * Fit the panel between its own top edge and the bottom of the window. The
   * stylesheet's cap is the window height less a margin, which only fits a
   * dialog that starts at the top; this one starts under the toolbars, so its
   * footer — Done and the joint buttons — ran off the bottom of a laptop
   * screen. Recomputed on open, on resize and while it is dragged. Positions
   * are in the panel's pre-zoom space, as in dialogDrag.
   */
  fit(): void {
    const z = uiScaleFactor();
    const top = this.el.getBoundingClientRect().top / z;
    const winH = window.innerHeight / z;
    this.el.style.maxHeight = `${Math.max(FIT_MIN_H, winH - top - FIT_MARGIN)}px`;
  }

  get settings(): FingerJointSettings {
    return jointSettingsOf(this.s);
  }

  /** Show these settings (the selected joint's), without reporting a change. */
  setSettings(s: FingerJointSettings): void {
    this.s = jointSettingsOf(s);
    this.refresh();
  }

  setStatus(text: string, warn = false): void {
    this.status.textContent = text;
    this.status.style.color = warn ? "var(--warn)" : "var(--text)";
  }

  /** How many joints are selected: the joint actions need one. */
  setSelected(n: number): void {
    for (const [a, b] of this.actions) if (a !== "close") b.disabled = n === 0;
  }

  /**
   * Offer to cut out this many parts, or name the toolpaths that already do, or
   * neither (`null`: no joint picked, or none that can be cut).
   */
  setCutOut(offer: { parts: number; cutBy: string[] } | null): void {
    const parts = offer?.parts ?? 0;
    this.cutOut.style.display = parts > 0 ? "" : "none";
    if (parts > 0) this.cutOut.textContent = tPlural("fingerJoint.cutOut", parts, { n: parts });
    const done = !!offer && parts === 0;
    this.cutOutNote.style.display = done ? "" : "none";
    this.cutOutNote.textContent = done ? t("fingerJoint.cutOutBy", { names: offer.cutBy.join(", ") }) : "";
  }

  close(): void {
    window.removeEventListener("resize", this.onResize);
    this.el.remove();
  }

  private emit(): void {
    saveJointSettings(this.s);
    this.host.onChange(this.settings);
  }

  private row(label: string, control: HTMLElement, gloss: string): HTMLElement {
    const wrap = document.createElement("div");
    wrap.style.cssText = "margin:6px 0;";
    const r = document.createElement("label");
    r.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:8px;";
    const l = document.createElement("span");
    l.textContent = label;
    r.append(l, control);
    wrap.appendChild(r);
    if (gloss) {
      // The plain-words gloss sits BESIDE the control, not in a tooltip.
      const g = document.createElement("div");
      g.textContent = gloss;
      g.style.cssText = "font-size:11px;color:var(--text-dim, #8b909c);line-height:1.3;margin-top:2px;";
      wrap.appendChild(g);
    }
    return wrap;
  }

  private lengthRow(key: LengthKey, label: string, gloss: string): HTMLElement {
    const i = document.createElement("input");
    i.type = "text";
    i.inputMode = "decimal";
    i.style.cssText = "width:80px;padding:3px 6px;text-align:right;";
    i.setAttribute("data-testid", `fj-${key}`);
    i.setAttribute("aria-label", label);
    const commit = () => {
      // Enter in a field nobody typed in. What it shows may be rounded, so it is not read back.
      if (i.value === formatLengthFine(this.s[key], this.host.unit())) return;
      const v = parseLength(i.value, this.host.unit());
      // Allowance and a relief radius may be 0; a finger, gap or depth may not.
      const min0 = key === "allowance" || key === "filletR" || key === "borderW";
      if (v === null || !Number.isFinite(v) || v < 0 || (!min0 && v === 0)) {
        this.refresh(); // put the last good value back
        return;
      }
      if (Math.abs(v - this.s[key]) < 1e-9) return;
      this.s[key] = v;
      this.emit();
    };
    i.addEventListener("change", commit);
    i.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        commit();
        // Enter is "done typing": give the keys back to the canvas, so the next
        // Delete or Esc reaches the tool instead of this field.
        i.blur();
      }
    });
    this.inputs.set(key, i);
    return this.row(label, i, gloss);
  }

  private refresh(): void {
    const unit = this.host.unit();
    for (const [k, i] of this.inputs) {
      if (document.activeElement !== i) i.value = formatLengthFine(this.s[k], unit);
    }
    this.fromSheet.checked = this.s.depthFromSheet;
    this.fromProject.checked = this.s.allowanceFromProject === true;
    this.inputs.get("allowance")!.disabled = this.s.allowanceFromProject === true;
    this.inputs.get("depthA")!.disabled = this.s.depthFromSheet;
    this.inputs.get("depthB")!.disabled = this.s.depthFromSheet;
    this.filletSel.value = this.s.fillet;
    this.inputs.get("filletR")!.disabled = this.s.fillet === "none";
  }
}
