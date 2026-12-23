/**
 * "Cut this part again…": one part of the job as a program of its own.
 *
 * A part comes out wrong (a tab let go, a knot, a slip) and the rest are fine.
 * The way to replace it was to delete everything else, redraw the stock round
 * it and hope Undo brought the job back. Here the drawing is not touched: the
 * part is exported from a copy that holds only it, on a piece just big enough,
 * zeroed on that piece (cam/nest/nestSheets.ts, partDocument), through the same
 * preview and pre-flight as any export.
 *
 * What the person has to get right is the piece they put on the machine, so
 * that is what the dialog says: its size, which way the grain goes, and where
 * zero is.
 */

import { defaultSpacing } from "../cam/nest/nestDoc";
import { partDocument, partPiece, sheetRects } from "../cam/nest/nestSheets";
import { opFace } from "../cam/flip";
import type { PartInfo, PartRow } from "../cam/parts";
import { formatLength, parseLength } from "../core/units";
import { gapsFor } from "../generators/placeOnStock";
import { t } from "../i18n";
import type { CADDocument } from "../model/document";
import { CamExportService } from "./camBar/camExportService";
import { partRowName } from "./cutList";
import { registerModal } from "./modal";

export interface CutPartDeps {
  doc: CADDocument;
  row: PartRow;
  /** The one to start on; the selected one, or the first, when not given. */
  part?: PartInfo;
  projectName?: () => string;
}

/** Room for the cut to go round the part: what an insert leaves at the stock's edge, or the cut's width. */
const defaultRoom = (doc: CADDocument): number => Math.max(gapsFor(doc).edge, defaultSpacing(doc));

/** 1-based sheet the part lies on, for a job nested on several. */
function sheetOf(doc: CADDocument, part: PartInfo): number | null {
  const rects = sheetRects(doc);
  if (rects.length < 2) return null;
  const { x, y, width, height } = partPiece(part, 0);
  const c = { x: x + width / 2, y: y + height / 2 };
  const k = rects.findIndex(
    (r) => c.x >= r.x && c.x <= r.x + r.width && c.y >= r.y && c.y <= r.y + r.height,
  );
  return k < 0 ? null : k + 1;
}

/** Which way the piece's own grain has to lie on the machine. Null when the part has none. */
function grainText(part: PartInfo): string | null {
  if (!part.grain) return null;
  const along = (part.angle * 180) / Math.PI + (part.grain === "width" ? 90 : 0);
  const deg = Math.round((((along % 180) + 180) % 180) * 10) / 10;
  if (deg === 0 || deg === 180) return t("parts.cutGrainX");
  if (deg === 90) return t("parts.cutGrainY");
  return t("parts.cutGrainAngle", { angle: deg });
}

const X_NAMES = { left: "originLeft", center: "originCenter", right: "originRight" } as const;
const Y_NAMES = { front: "originFront", center: "originCenter", back: "originBack" } as const;

export function openCutPartDialog(deps: CutPartDeps): void {
  const { doc, row } = deps;
  const unit = doc.displayUnit;
  const name = partRowName(row);
  const selected = new Set(doc.selected.map((e) => e.id));
  // One picked out of several on the drawing is the one meant; all of them is not a pick.
  const picked = row.parts.filter((p) => p.outlineIds.every((id) => selected.has(id)));
  let part =
    row.parts.find((p) => p.outlineIds[0] === deps.part?.outlineIds[0]) ??
    (picked.length === 1 ? picked[0] : row.parts[0]);

  // Clear, not dimmed: the part is marked on the drawing behind it.
  const backdrop = document.createElement("div");
  backdrop.className = "tp-backdrop tp-backdrop--peek";
  backdrop.style.pointerEvents = "auto";
  const dialog = document.createElement("div");
  dialog.className = "tp-dialog cut-part-dialog";
  dialog.style.width = "380px";
  dialog.addEventListener("click", (e) => e.stopPropagation());
  backdrop.appendChild(dialog);

  const hdr = document.createElement("div");
  hdr.className = "tp-dialog-header";
  const h = document.createElement("h3");
  h.textContent = t("parts.cutTitle", { name });
  hdr.appendChild(h);
  const body = document.createElement("div");
  body.className = "tp-dialog-body";
  const ftr = document.createElement("div");
  ftr.className = "tp-dialog-footer";
  dialog.append(hdr, body, ftr);

  const field = (label: string, control: HTMLElement, hint: string): HTMLElement => {
    const wrap = document.createElement("div");
    wrap.style.cssText = "margin-bottom:10px;";
    const line = document.createElement("label");
    line.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:12px;";
    const text = document.createElement("span");
    text.textContent = label;
    line.append(text, control);
    const small = document.createElement("div");
    small.style.cssText = "font-size:12px;color:var(--text-dim);margin-top:2px;line-height:1.35;";
    small.textContent = hint;
    wrap.append(line, small);
    return wrap;
  };

  if (row.parts.length > 1) {
    const which = document.createElement("select");
    which.className = "cut-part-which";
    which.style.cssText = "padding:4px 6px;";
    row.parts.forEach((p, i) => {
      const o = document.createElement("option");
      o.value = String(i);
      const sheet = sheetOf(doc, p);
      const at = { n: i + 1, count: row.parts.length };
      o.textContent =
        sheet === null ? t("parts.cutNth", at) : t("parts.cutNthSheet", { ...at, sheet });
      which.appendChild(o);
    });
    which.value = String(row.parts.indexOf(part));
    which.addEventListener("change", () => {
      part = row.parts[Number(which.value)];
      refresh();
    });
    body.appendChild(field(t("parts.cutWhich"), which, t("parts.cutWhichHint")));
  }

  const room = document.createElement("input");
  room.type = "text";
  room.inputMode = "decimal";
  room.className = "cut-part-room";
  room.value = formatLength(defaultRoom(doc), unit);
  room.style.cssText = "width:100px;padding:4px 6px;";
  body.appendChild(field(t("parts.cutRoom", { unit }), room, t("parts.cutRoomHint")));

  const piece = document.createElement("div");
  piece.className = "cut-part-piece";
  piece.style.cssText = "line-height:1.5;";
  const status = document.createElement("div");
  status.className = "cut-part-status";
  status.setAttribute("role", "status");
  status.style.cssText =
    "margin-top:8px;font-size:12px;color:var(--warn);min-height:16px;line-height:1.4;";
  body.append(piece, status);

  const cancelBtn = document.createElement("button");
  cancelBtn.className = "btn";
  cancelBtn.textContent = t("common.cancel");
  const goBtn = document.createElement("button");
  goBtn.className = "btn tp-apply-btn";
  goBtn.textContent = t("cam.generateGcode");
  ftr.append(cancelBtn, goBtn);

  const typedRoom = (): number | null => {
    const mm = parseLength(room.value, unit);
    return mm !== null && Number.isFinite(mm) && mm >= 0 ? mm : null;
  };

  /** Why this part cannot be cut on its own, or null. */
  const refusal = (copy: CADDocument): string | null => {
    if (copy.operations.length === 0) return t("parts.cutNoToolpath");
    const pair =
      copy.operations.some((op) => op.type === "inlay") ||
      (copy.flip && copy.operations.some((op) => opFace(op) === "bottom"));
    return pair ? t("parts.cutNoPairs") : null;
  };

  /** Which part, and what it can be cut from. */
  const refresh = (): void => {
    // Shaded, not only outlined: every part already has a toolpath line round it.
    doc.toolpathHighlightIds = new Set(part.outlineIds);
    doc.regionPickFills = [[...part.outline, ...part.holes]];
    doc.emitViewChange();
    const r = typedRoom();
    const why = r === null ? t("parts.cutBadRoom") : refusal(partDocument(doc, part, r));
    status.textContent = why ?? "";
    goBtn.disabled = why !== null;
    piece.replaceChildren();
    if (r === null) return;
    const { width, height } = partPiece(part, r);
    const len = (mm: number) => formatLength(mm, unit);
    for (const text of [
      t("parts.cutPiece", {
        w: len(width),
        h: len(height),
        thickness: len(doc.stockThickness),
        unit,
      }),
      grainText(part),
      t("parts.cutZero", {
        x: t(`projectSettings.${X_NAMES[doc.origin.x]}`),
        y: t(`projectSettings.${Y_NAMES[doc.origin.y]}`),
      }),
    ]) {
      if (!text) continue;
      const line = document.createElement("div");
      line.textContent = text;
      piece.appendChild(line);
    }
  };

  let settled = false;
  const finish = (): void => {
    if (settled) return;
    settled = true;
    dispose();
    backdrop.remove();
    doc.toolpathHighlightIds = null;
    doc.regionPickFills = null;
    doc.emitViewChange();
  };
  const dispose = registerModal(backdrop, finish);
  backdrop.addEventListener("click", (e) => {
    if (e.target === backdrop) finish();
  });
  cancelBtn.addEventListener("click", finish);
  room.addEventListener("input", refresh);
  const go = (): void => {
    const r = typedRoom();
    if (r === null || goBtn.disabled) return;
    const copy = partDocument(doc, part, r);
    finish();
    void new CamExportService({
      doc: copy,
      getProjectName: deps.projectName,
      copyOf: { drawing: doc, scope: name },
    }).generate();
  };
  goBtn.addEventListener("click", go);
  room.addEventListener("keydown", (e) => {
    if (e.key === "Enter") go();
  });

  document.body.appendChild(backdrop);
  refresh();
  goBtn.focus();
}
