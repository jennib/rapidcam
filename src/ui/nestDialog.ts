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

import { defaultSpacing, nestItemsOf, partsMovedRigidly, scanParts } from "../cam/nest/nestDoc";
import { applyBoardNests, type PlacedGroup, partsByBoard } from "../cam/nest/nestBoards";
import { grainTurns, type SheetGrain } from "../cam/parts";
import { type NestResult, nestParts, verifyNest } from "../cam/nest/nestEngine";
import { getBed } from "../core/prefs";
import { StorageKeys } from "../core/storageKeys";
import { formatLength, parseLength } from "../core/units";
import { regenerateStockPlacedFeatures } from "../generators/index";
import { t, tPlural } from "../i18n";
import { type CADDocument, stockBox } from "../model/document";
import { boardName } from "./boardNames";
import { busyOff, busyOn, nextPaint } from "./busy";
import { registerModal } from "./modal";
import { toast } from "./toast";

export interface RenestDeps {
  doc: CADDocument;
  pushHistory(): void;
  undo(): void;
  solve(): void;
  /** The sheet to start with, instead of the last one used. */
  sheet?: { width: number; height: number };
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
  const startW = deps.sheet?.width ?? saved.sheetW ?? bed?.width ?? stock.width;
  const startH = deps.sheet?.height ?? saved.sheetH ?? bed?.height ?? stock.height;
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
  // The parts that say which way their grain runs lie along the sheet's.
  const grained = grainTurns(doc, scan, "x").turns.size;
  const groups = partsByBoard(doc, scan);
  const sheetGrain = document.createElement("select");
  sheetGrain.style.cssText = "padding:4px 6px;";
  for (const [value, label] of [
    ["x", t("nest.grainAcross")],
    ["y", t("nest.grainUp")],
    ["none", t("nest.grainNone")],
  ]) {
    const o = document.createElement("option");
    o.value = value;
    o.textContent = label;
    sheetGrain.appendChild(o);
  }
  // Sheet goods are sold with the grain along the long side, so it follows the
  // size typed until it is set by hand. Plastic and metal sheets have none.
  let grainTouched = doc.material === "plastic" || doc.material === "aluminium";
  if (grainTouched) sheetGrain.value = "none";
  const followLongSide = () => {
    const w = parseLength(wIn.value, unit);
    const hh = parseLength(hIn.value, unit);
    if (!grainTouched && w !== null && hh !== null) sheetGrain.value = hh > w ? "y" : "x";
  };
  sheetGrain.addEventListener("change", () => {
    grainTouched = true;
  });
  const grain = checkbox(
    t("nest.keepGrain"),
    saved.keepGrain ?? false,
    t(grained > 0 ? "nest.keepGrainRestHint" : "nest.keepGrainHint"),
  );
  const allGrained = grained > 0 && grained === scan.parts.length;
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
    followLongSide();
  };
  preset.addEventListener("change", () => {
    const o = options.find(([v]) => v === preset.value);
    if (!o || o[0] === "custom") return;
    wIn.value = formatLength(o[2], unit);
    hIn.value = formatLength(o[3], unit);
    followLongSide();
  });
  wIn.addEventListener("input", matchPreset);
  hIn.addEventListener("input", matchPreset);
  matchPreset();

  body.append(
    field(t("nest.sheetPreset"), preset),
    field(t("nest.sheetW", { unit }), wIn),
    field(
      t("nest.sheetH", { unit }),
      hIn,
      doc.boards.length > 0 ? t("nest.boardsKeepSize") : undefined,
    ),
    field(
      t("nest.spacing", { unit }),
      gapIn,
      fromOps
        ? t("nest.spacingFromOps", { gap: formatLength(spacing0, unit), unit })
        : t("nest.spacingAssumed"),
    ),
    field(t("nest.margin", { unit }), marginIn, t("nest.marginHint")),
    ...(grained > 0
      ? [field(t("nest.sheetGrain"), sheetGrain, tPlural("nest.sheetGrainHint", grained))]
      : []),
    ...(allGrained ? [] : [grain.el]),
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
    goBtn.disabled = true;
    busyOn(t("nest.working"));
    await nextPaint();
    try {
      const keep = !allGrained && grain.input.checked;
      const placed: PlacedGroup[] = [];
      /** What to say about the parts a board has no room for. */
      const leftOver: string[] = [];
      for (const group of groups) {
        const { board } = group;
        if (group.scan.parts.length === 0) continue;
        // The size typed is the stock's. Another board is the size it is.
        const size = board ? { sheetW: board.width, sheetH: board.height } : { sheetW, sheetH };
        const opts = {
          ...size,
          spacing,
          margin,
          rotations: [0, 90, 180, 270],
          useHoles: holes.input.checked,
        };
        const along: GrainRule =
          sheetGrain.value === "none"
            ? { turns: new Map(), skewed: new Set() }
            : grainTurns(
                doc,
                group.scan,
                board
                  ? board.height > board.width
                    ? "y"
                    : "x"
                  : (sheetGrain.value as SheetGrain),
              );
        const limits = new Map<string, readonly number[]>(along.turns);
        if (keep) for (const p of group.scan.parts) if (!limits.has(p.id)) limits.set(p.id, [0, 180]);
        const items = nestItemsOf(group.scan, doc, limits);
        const res = nestParts(items, opts);
        const notes = leftOverNotes(res, keep, along);
        if (board && notes.length > 0) {
          // Set aside, a part would be off its board, and so off its thickness.
          leftOver.push(t("nest.boardLeft", { board: boardName(doc, board) }), ...notes);
          continue;
        }
        // "No part fits" is untrue when they would, turned: say what stopped them.
        if (res.placements.length === 0) {
          leftOver.push(
            ...(res.fitsTurned.length > 0 || along.skewed.size > 0 ? notes : [t("nest.noneFit")]),
          );
          continue;
        }
        leftOver.push(...notes);
        // The engine's own guarantee, checked again with exact geometry before
        // anything moves. A failure here is a bug, and cutting it would be scrap.
        if (verifyNest(items, res.placements, opts).length > 0) {
          status.textContent = t("nest.verifyFailed");
          return;
        }
        placed.push({ ...group, ...size, placements: res.placements, sheets: res.sheets });
      }
      if (placed.length === 0) {
        status.textContent = leftOver.join(" ");
        return;
      }
      deps.pushHistory();
      const report = applyBoardNests(doc, placed);
      // A clamp grips the stock's edge, and that has just moved.
      regenerateStockPlacedFeatures(doc);
      deps.solve();
      if (!partsMovedRigidly(doc, report.expected)) {
        deps.undo();
        status.textContent = t("nest.bent");
        return;
      }
      doc.emitChange();
      const notes: string[] = placed.map((g) =>
        tPlural("nest.done", g.placements.length, {
          sheets: tPlural("nest.sheets", g.sheets),
          w: formatLength(g.sheetW, unit),
          h: formatLength(g.sheetH, unit),
          unit,
        }),
      );
      notes.push(...leftOver);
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

/** Which turns the parts' own grain leaves them, and which it leaves none (cam/parts.ts). */
type GrainRule = ReturnType<typeof grainTurns>;

/**
 * Why parts were left where they were. A part that would fit TURNED is not
 * "bigger than the sheet": a 900 × 250 panel drawn upright on a 1219 × 610
 * sheet fits lying down, and "Keep grain direction" is what forbids that. Told
 * it was too big, the user goes looking for a bigger sheet they don't need.
 * The part's own grain forbids it the same way, and says so. Failing those, the
 * only other thing that refuses a part a quarter-turn is a pattern on it that
 * can't follow one.
 */
export function leftOverNotes(
  res: Pick<NestResult, "tooBig" | "fitsTurned" | "overflow">,
  keepGrain: boolean,
  along?: GrainRule,
): string[] {
  const notes: string[] = [];
  const skewed = res.tooBig.filter((id) => along?.skewed.has(id));
  if (skewed.length > 0) notes.push(tPlural("nest.leftOverSkewed", skewed.length));
  const turned = res.fitsTurned.filter((id) => !skewed.includes(id));
  const own = turned.filter((id) => along?.turns.has(id)).length;
  if (own > 0) notes.push(tPlural("nest.leftOverOwnGrain", own));
  const rest = turned.length - own;
  if (rest > 0) notes.push(tPlural(keepGrain ? "nest.leftOverGrain" : "nest.leftOverPattern", rest));
  const left = res.tooBig.length - turned.length - skewed.length + res.overflow.length;
  if (left > 0) notes.push(tPlural("nest.leftOver", left));
  return notes;
}
