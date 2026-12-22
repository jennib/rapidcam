/**
 * Re-nest parts on sheets — the dialog.
 *
 * For the job that arrives nested for a sheet the machine cannot take (a 4×8
 * layout on a 2×4 router): pick the sheet you can cut, the gap the bit needs,
 * and the parts are packed by their true outlines onto as many sheets of that
 * size as it takes. One Undo puts everything back.
 *
 * The heavy lifting is in cam/nest/; this file is the form and the run.
 */

import {
  defaultSpacing,
  applyNest,
  nestItemsOf,
  partsMovedRigidly,
  scanParts,
} from "../cam/nest/nestDoc";
import { type NestResult, nestParts, verifyNest } from "../cam/nest/nestEngine";
import { layoutFor, setNestSheets } from "../cam/nest/nestSheets";
import { getBed } from "../core/prefs";
import { StorageKeys } from "../core/storageKeys";
import { formatLength, parseLength } from "../core/units";
import { regenerateStockPlacedFeatures } from "../generators/index";
import { t, tPlural } from "../i18n";
import { type CADDocument, stockBox } from "../model/document";
import { busyOff, busyOn, nextPaint } from "./busy";
import { registerModal } from "./modal";
import { toast } from "./toast";

/** Clear space between sheets on the canvas, mm. Just enough to read them apart. */
const SHEET_GAP = 50;

export interface RenestDeps {
  doc: CADDocument;
  pushHistory(): void;
  undo(): void;
  solve(): void;
}

interface Saved {
  sheetW: number;
  sheetH: number;
  margin: number;
  keepGrain: boolean;
  useHoles: boolean;
}

function loadSaved(): Partial<Saved> {
  try {
    return JSON.parse(localStorage.getItem(StorageKeys.nestSettings) ?? "{}") ?? {};
  } catch {
    return {};
  }
}

/** Common panels, mm: 2×2, 2×4, 4×4 and 4×8 feet. */
const PRESETS: [string, number, number][] = [
  ["2 × 2 ft", 609.6, 609.6],
  ["2 × 4 ft", 1219.2, 609.6],
  ["4 × 4 ft", 1219.2, 1219.2],
  ["4 × 8 ft", 2438.4, 1219.2],
];

function field(label: string, control: HTMLElement, hint?: string): HTMLElement {
  const wrap = document.createElement("div");
  wrap.style.cssText = "margin:8px 0;";
  const r = document.createElement("label");
  r.style.cssText =
    "display:flex;align-items:center;justify-content:space-between;gap:12px;font-size:13px;color:var(--text);";
  const l = document.createElement("span");
  l.textContent = label;
  r.append(l, control);
  wrap.appendChild(r);
  if (hint) {
    const h = document.createElement("div");
    h.style.cssText = "font-size:12px;color:var(--text-dim);margin-top:2px;line-height:1.35;";
    h.textContent = hint;
    wrap.appendChild(h);
  }
  return wrap;
}

function checkbox(
  label: string,
  checked: boolean,
  hint?: string,
): { el: HTMLElement; input: HTMLInputElement } {
  const wrap = document.createElement("div");
  wrap.style.cssText = "margin:8px 0;";
  const r = document.createElement("label");
  r.style.cssText = "display:flex;align-items:center;gap:8px;font-size:13px;color:var(--text);";
  const input = document.createElement("input");
  input.type = "checkbox";
  input.checked = checked;
  const span = document.createElement("span");
  span.textContent = label;
  r.append(input, span);
  wrap.appendChild(r);
  if (hint) {
    const h = document.createElement("div");
    h.style.cssText = "font-size:12px;color:var(--text-dim);margin:2px 0 0 24px;line-height:1.35;";
    h.textContent = hint;
    wrap.appendChild(h);
  }
  return { el: wrap, input };
}

function textInput(value: string): HTMLInputElement {
  const i = document.createElement("input");
  i.type = "text";
  i.inputMode = "decimal";
  i.value = value;
  i.style.cssText = "width:100px;padding:4px 6px;";
  return i;
}

export function openRenestDialog(deps: RenestDeps): void {
  const { doc } = deps;
  if (doc.isRotary || doc.isTufting) {
    toast(t("nest.flatOnly"));
    return;
  }
  const unit = doc.displayUnit;
  const scan = scanParts(doc);
  const saved = loadSaved();
  const bed = getBed();
  const stock = stockBox(doc);
  const startW = saved.sheetW ?? bed?.width ?? stock.width;
  const startH = saved.sheetH ?? bed?.height ?? stock.height;
  const spacing0 = defaultSpacing(doc);
  const fromOps = doc.operations.some((op) => op.type === "profile");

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
  h.textContent = t("nest.title");
  hdr.appendChild(h);
  dialog.appendChild(hdr);

  const body = document.createElement("div");
  body.className = "tp-dialog-body";
  dialog.appendChild(body);

  const found = document.createElement("div");
  found.style.cssText = "font-size:13px;color:var(--text);line-height:1.4;margin-bottom:4px;";
  found.textContent =
    scan.parts.length === 0
      ? t("nest.noParts")
      : tPlural("nest.found", scan.parts.length) +
        (scan.sheetOutline.length > 0 ? ` ${t("nest.oldSheetIgnored")}` : "");
  body.appendChild(found);

  const preset = document.createElement("select");
  preset.style.cssText = "padding:4px 6px;";
  const options: [string, string, number, number][] = [["custom", t("nest.presetCustom"), 0, 0]];
  if (bed) options.push(["bed", t("nest.presetBed"), bed.width, bed.height]);
  options.push(["stock", t("nest.presetStock"), stock.width, stock.height]);
  for (const [name, w, hh] of PRESETS) options.push([name, name, w, hh]);
  for (const [value, label] of options) {
    const o = document.createElement("option");
    o.value = value;
    o.textContent = label;
    preset.appendChild(o);
  }
  const wIn = textInput(formatLength(startW, unit));
  const hIn = textInput(formatLength(startH, unit));
  const gapIn = textInput(formatLength(spacing0, unit));
  const marginIn = textInput(formatLength(saved.margin ?? 10, unit));
  const grain = checkbox(t("nest.keepGrain"), saved.keepGrain ?? false, t("nest.keepGrainHint"));
  const holes = checkbox(t("nest.useHoles"), saved.useHoles ?? false, t("nest.useHolesHint"));
  const matchPreset = () => {
    const w = parseLength(wIn.value, unit);
    const hh = parseLength(hIn.value, unit);
    const hit = options.find(
      ([v, , ow, oh]) =>
        v !== "custom" &&
        w !== null &&
        hh !== null &&
        Math.abs(ow - w) < 0.05 &&
        Math.abs(oh - hh) < 0.05,
    );
    preset.value = hit ? hit[0] : "custom";
  };
  preset.addEventListener("change", () => {
    const o = options.find(([v]) => v === preset.value);
    if (!o || o[0] === "custom") return;
    wIn.value = formatLength(o[2], unit);
    hIn.value = formatLength(o[3], unit);
  });
  wIn.addEventListener("input", matchPreset);
  hIn.addEventListener("input", matchPreset);
  matchPreset();

  body.append(
    field(t("nest.sheetPreset"), preset),
    field(t("nest.sheetW", { unit }), wIn),
    field(t("nest.sheetH", { unit }), hIn),
    field(
      t("nest.spacing", { unit }),
      gapIn,
      fromOps
        ? t("nest.spacingFromOps", { gap: formatLength(spacing0, unit), unit })
        : t("nest.spacingAssumed"),
    ),
    field(t("nest.margin", { unit }), marginIn, t("nest.marginHint")),
    grain.el,
    holes.el,
  );

  const status = document.createElement("div");
  status.style.cssText =
    "margin-top:8px;font-size:12px;color:var(--warn);min-height:16px;line-height:1.4;";
  body.appendChild(status);

  const ftr = document.createElement("div");
  ftr.className = "tp-dialog-footer";
  const cancelBtn = document.createElement("button");
  cancelBtn.className = "btn";
  cancelBtn.textContent = t("common.cancel");
  const goBtn = document.createElement("button");
  goBtn.className = "btn tp-apply-btn";
  goBtn.textContent = t("nest.go");
  goBtn.disabled = scan.parts.length === 0;
  ftr.append(cancelBtn, goBtn);
  dialog.appendChild(ftr);

  let settled = false;
  const finish = () => {
    if (settled) return;
    settled = true;
    dispose();
    backdrop.remove();
  };
  const dispose = registerModal(backdrop, finish);
  backdrop.addEventListener("click", (e) => {
    if (e.target === backdrop) finish();
  });
  cancelBtn.addEventListener("click", finish);

  goBtn.addEventListener("click", async () => {
    const sheetW = parseLength(wIn.value, unit);
    const sheetH = parseLength(hIn.value, unit);
    const spacing = parseLength(gapIn.value, unit);
    const margin = parseLength(marginIn.value, unit);
    if (
      !(sheetW && sheetW > 0 && sheetH && sheetH > 0) ||
      spacing === null ||
      spacing < 0 ||
      margin === null ||
      margin < 0
    ) {
      status.textContent = t("nest.badInput");
      return;
    }
    localStorage.setItem(
      StorageKeys.nestSettings,
      JSON.stringify({
        sheetW,
        sheetH,
        margin,
        keepGrain: grain.input.checked,
        useHoles: holes.input.checked,
      } satisfies Saved),
    );
    const opts = {
      sheetW,
      sheetH,
      spacing,
      margin,
      rotations: grain.input.checked ? [0, 180] : [0, 90, 180, 270],
      useHoles: holes.input.checked,
    };
    goBtn.disabled = true;
    busyOn(t("nest.working"));
    await nextPaint();
    try {
      const items = nestItemsOf(scan, doc);
      const res = nestParts(items, opts);
      if (res.placements.length === 0) {
        // "No part fits" is untrue when they would, turned: say what stopped them.
        status.textContent =
          res.fitsTurned.length > 0
            ? leftOverNotes(res, grain.input.checked).join(" ")
            : t("nest.noneFit");
        return;
      }
      // The engine's own guarantee, checked again with exact geometry before
      // anything moves. A failure here is a bug, and cutting it would be scrap.
      if (verifyNest(items, res.placements, opts).length > 0) {
        status.textContent = t("nest.verifyFailed");
        return;
      }
      deps.pushHistory();
      const layout = layoutFor({ x: stock.x, y: stock.y }, sheetW, sheetH, SHEET_GAP);
      const report = applyNest(doc, scan, res.placements, layout);
      setNestSheets(doc, layout, res.sheets);
      // A clamp grips the stock's edge, and that has just moved.
      regenerateStockPlacedFeatures(doc);
      deps.solve();
      if (!partsMovedRigidly(doc, report.expected)) {
        deps.undo();
        status.textContent = t("nest.bent");
        return;
      }
      doc.emitChange();
      const notes: string[] = [
        tPlural("nest.done", res.placements.length, {
          sheets: tPlural("nest.sheets", res.sheets),
          w: formatLength(sheetW, unit),
          h: formatLength(sheetH, unit),
          unit,
        }),
      ];
      notes.push(...leftOverNotes(res, grain.input.checked));
      const removed = report.removedConstraints + report.removedDimensions;
      if (removed > 0) notes.push(tPlural("nest.removedLinks", removed));
      if (report.removedPatterns > 0)
        notes.push(tPlural("nest.removedPatterns", report.removedPatterns));
      if (report.keptSize > 0) notes.push(tPlural("nest.keptSize", report.keptSize));
      const left = scan.loose.length - scan.workholding.length;
      if (left > 0) notes.push(tPlural("nest.looseStay", left));
      toast(notes.join(" "), 9000);
      finish();
    } finally {
      busyOff();
      goBtn.disabled = scan.parts.length === 0;
    }
  });

  document.body.appendChild(backdrop);
  wIn.focus();
}

/**
 * Why parts were left where they were. A part that would fit TURNED is not
 * "bigger than the sheet": a 900 × 250 panel drawn upright on a 1219 × 610
 * sheet fits lying down, and "Keep grain direction" is what forbids that. Told
 * it was too big, the user goes looking for a bigger sheet they don't need.
 * With grain lock off, the only other thing that refuses a part a quarter-turn
 * is a pattern on it that can't follow one.
 */
export function leftOverNotes(
  res: Pick<NestResult, "tooBig" | "fitsTurned" | "overflow">,
  keepGrain: boolean,
): string[] {
  const notes: string[] = [];
  const turned = res.fitsTurned.length;
  if (turned > 0)
    notes.push(tPlural(keepGrain ? "nest.leftOverGrain" : "nest.leftOverPattern", turned));
  const left = res.tooBig.length - turned + res.overflow.length;
  if (left > 0) notes.push(tPlural("nest.leftOver", left));
  return notes;
}
