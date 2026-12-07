/**
 * Stitch phase 4 — the tiled-milling dialog.
 *
 * Lets the user pick a machine-bed (tile) size, a registration style, and an
 * output format, previewing the tile grid live on the canvas, then exports one
 * G-code file per tile (as a zip or separate downloads).
 */

import { parseProgram, unsupportedMotions } from "../cam/gcodeMotion";
import { formatThumbnailBlocks, insertThumbnailBlock } from "../cam/gcodeThumbnail";
import { fitLineLength } from "../cam/lineLength";
import type { RegistrationMode } from "../cam/registration";
import { type StitchGCodeOptions, stitchGCode } from "../cam/stitch";
import { markKeepOut } from "../cam/stitchKeepOut";
import { programCutBounds } from "../cam/tileClip";
import { planTiles, type StitchPlan } from "../cam/tiling";
import { getEmbedGcodeThumbnails } from "../core/prefs";
import { StorageKeys } from "../core/storageKeys";
import type { Vec2 } from "../core/vec2";
import { t, tPlural } from "../i18n";
import { serializeDoc } from "../io/fileio";
import { renderGcodeThumbnails } from "../io/gcodeThumbnailRender";
import { zipStore } from "../io/zip";
import type { CADDocument } from "../model/document";
import { resolveOrigin } from "../model/document";
import type { Bounds } from "../model/entities";
import { toast } from "../ui/toast";
import type { StitchPreview } from "../view/overlay";
import { makeDialogDraggable } from "./dialogDrag";
import { registerModal } from "./modal";

const STORE_KEY = StorageKeys.stitchSettings;

interface Settings {
  tileW: number;
  tileH: number;
  registration: RegistrationMode;
  output: "zip" | "files";
  /** Waste stock (mm) past the outermost cut that the tiles may reach, for marks. */
  margin: number;
}

function loadSettings(): Settings {
  try {
    const s = JSON.parse(localStorage.getItem(STORE_KEY) ?? "");
    if (s && s.tileW > 0 && s.tileH > 0)
      return { ...s, margin: Math.max(0, Number(s.margin) || 0) };
  } catch {
    /* ignore */
  }
  return { tileW: 200, tileH: 200, registration: "none", output: "zip", margin: 0 };
}

export interface StitchDialogParams {
  /** Full generated G-code for the whole job (work coordinates). */
  gcode: string;
  doc: CADDocument;
  /** Base filename for the tiles (no extension). */
  baseName: string;
  /** Push tile-grid + feature markers to the canvas overlay (null clears). */
  onPreview: (p: StitchPreview | null) => void;
}

function row(label: string, control: HTMLElement): HTMLElement {
  const r = document.createElement("label");
  r.style.cssText =
    "display:flex;align-items:center;justify-content:space-between;gap:12px;margin:8px 0;font-size:13px;color:var(--text);";
  const l = document.createElement("span");
  l.textContent = label;
  r.append(l, control);
  return r;
}

function numberInput(value: number, min = 1): HTMLInputElement {
  const i = document.createElement("input");
  i.type = "number";
  i.min = String(min);
  i.step = "1";
  i.value = String(value);
  i.style.cssText = "width:90px;padding:4px 6px;";
  return i;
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

function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

/** The embedded `; thumbnail begin … end` block for a document, or "". */
async function thumbnailBlock(doc: CADDocument): Promise<string> {
  if (!getEmbedGcodeThumbnails()) return "";
  try {
    const payloads = await renderGcodeThumbnails(serializeDoc(doc, "thumbnail"));
    return payloads && payloads.length > 0 ? formatThumbnailBlocks(payloads) : "";
  } catch {
    return "";
  }
}

export function openStitchDialog(params: StitchDialogParams): void {
  const { gcode, doc, baseName, onPreview } = params;

  const program = parseProgram(gcode);
  const cutBounds = programCutBounds(program);
  if (!cutBounds) {
    toast(t("stitch.noToolpaths"));
    return;
  }
  const unsupported = unsupportedMotions(gcode);
  // Where a registration mark must not go: the part and every cut (cam/stitchKeepOut).
  const keep = markKeepOut(doc, program);

  // Work → canvas: emitted X = canvasX − origin, so canvasX = workX + origin.
  const { ox, oy } = resolveOrigin(doc);
  const toCanvas = (p: Vec2): Vec2 => ({ x: p.x + ox, y: p.y + oy });
  const rectToCanvas = (r: Bounds): Bounds => ({ min: toCanvas(r.min), max: toCanvas(r.max) });

  const s = loadSettings();

  // A peek backdrop, not a dimmed one: the tile grid is drawn on the canvas
  // behind this dialog, and a centred modal over a dark scrim hid exactly the
  // thing it was previewing. Peek leaves the canvas visible and pannable, docks
  // the dialog to the right, and the header drags it out of the way.
  const backdrop = document.createElement("div");
  backdrop.className = "tp-backdrop tp-backdrop--peek";
  const dialog = document.createElement("div");
  dialog.className = "tp-dialog";
  dialog.style.width = "380px";
  dialog.addEventListener("click", (e) => e.stopPropagation());
  backdrop.appendChild(dialog);

  const hdr = document.createElement("div");
  hdr.className = "tp-dialog-header";
  const h = document.createElement("h3");
  h.textContent = t("stitch.title");
  hdr.appendChild(h);
  dialog.appendChild(hdr);
  makeDialogDraggable(dialog, hdr);

  const body = document.createElement("div");
  body.className = "tp-dialog-body";
  dialog.appendChild(body);

  const wIn = numberInput(s.tileW);
  const hIn = numberInput(s.tileH);
  const regSel = select<RegistrationMode>(
    [
      ["none", t("stitch.regNone")],
      ["holes", t("stitch.regHoles")],
      ["crosshairs", t("stitch.regCrosshairs")],
      ["both", t("stitch.regBoth")],
    ],
    s.registration,
  );
  const outSel = select<"zip" | "files">(
    [
      ["zip", t("stitch.outZip")],
      ["files", t("stitch.outFiles")],
    ],
    s.output,
  );

  const marginIn = numberInput(s.margin, 0);
  const marginRow = row(t("stitch.markMargin"), marginIn);
  marginRow.title = t("stitch.markMarginTip");

  body.append(
    row(t("stitch.bedWidth"), wIn),
    row(t("stitch.bedHeight"), hIn),
    row(t("stitch.registration"), regSel),
    marginRow,
    row(t("stitch.output"), outSel),
  );

  const summary = document.createElement("div");
  summary.style.cssText = "margin-top:10px;font-size:13px;color:var(--text);min-height:20px;";
  body.appendChild(summary);

  // Seams left with no registration mark: said here, before export, not discovered at the machine.
  const markWarn = document.createElement("div");
  markWarn.style.cssText = "margin-top:8px;font-size:12px;color:var(--warn);line-height:1.4;";
  body.appendChild(markWarn);

  if (unsupported.length) {
    const warn = document.createElement("div");
    warn.style.cssText = "margin-top:8px;font-size:12px;color:var(--warn);line-height:1.4;";
    warn.textContent = t("stitch.unsupported", { list: unsupported.join(", ") });
    body.appendChild(warn);
  }

  const ftr = document.createElement("div");
  ftr.className = "tp-dialog-footer";
  const cancelBtn = document.createElement("button");
  cancelBtn.className = "btn";
  cancelBtn.textContent = t("common.cancel");
  const exportBtn = document.createElement("button");
  exportBtn.className = "btn tp-apply-btn";
  exportBtn.textContent = t("stitch.exportTiles");
  ftr.append(cancelBtn, exportBtn);
  dialog.appendChild(ftr);

  const read = () => ({
    tileW: Number(wIn.value),
    tileH: Number(hIn.value),
    registration: regSel.value as RegistrationMode,
    output: outSel.value as "zip" | "files",
    margin: Math.max(0, Number(marginIn.value) || 0),
  });

  /**
   * The ONE set of options the preview plans with and the export cuts with, so
   * the marks on the canvas are the marks in the files. The keep-out and the
   * waste margin only apply when there are marks to place.
   */
  const optionsFor = (v: Settings): StitchGCodeOptions => ({
    tileW: v.tileW,
    tileH: v.tileH,
    name: baseName,
    registration: v.registration,
    ...(v.registration === "none"
      ? {}
      : {
          toolpathMargin: v.margin,
          featureBlocked: keep.blocked,
          featureEndClearance: keep.clearance,
        }),
  });

  const update = () => {
    const v = read();
    marginRow.style.display = v.registration === "none" ? "none" : "flex";
    markWarn.textContent = "";
    if (!(v.tileW > 0) || !(v.tileH > 0)) {
      summary.textContent = t("stitch.enterBed");
      onPreview(null);
      exportBtn.disabled = true;
      return;
    }
    const plan = planTiles(cutBounds, optionsFor(v));
    onPreview({
      tiles: plan.tiles.map((t) => rectToCanvas(t.rect)),
      features: v.registration === "none" ? [] : plan.features.map(toCanvas),
    });
    summary.textContent =
      plan.tiles.length === 1
        ? t("stitch.fits")
        : t("stitch.tilesGrid", { n: plan.tiles.length, cols: plan.cols, rows: plan.rows });
    const bareSeams = (p: StitchPlan) =>
      p.seams.filter((seam) => seam.features.length === 0).length;
    const bare = bareSeams(plan);
    if (v.registration !== "none" && bare > 0) {
      let text = tPlural("stitch.seamsNoMark", bare, { total: plan.seams.length });
      // Suggest a waste margin only when it would actually help: a seam whose
      // two ends are both inside the job, over the part, has no waste at any margin.
      if (v.margin < keep.marginHint) {
        const after = bareSeams(
          planTiles(cutBounds, optionsFor({ ...v, margin: keep.marginHint })),
        );
        if (after === 0) text += ` ${t("stitch.markMarginAll", { margin: keep.marginHint })}`;
        else if (after < bare)
          text += ` ${tPlural("stitch.markMarginSome", after, { margin: keep.marginHint })}`;
      }
      markWarn.textContent = text;
    }
    exportBtn.disabled = unsupported.length > 0;
  };

  for (const el of [wIn, hIn, regSel, marginIn, outSel]) el.addEventListener("input", update);

  let settled = false;
  const finish = () => {
    if (settled) return;
    settled = true;
    onPreview(null);
    dispose();
    backdrop.remove();
  };
  const dispose = registerModal(backdrop, finish);
  backdrop.addEventListener("click", (e) => {
    if (e.target === backdrop) finish();
  });
  cancelBtn.addEventListener("click", finish);

  exportBtn.addEventListener("click", async () => {
    const v = read();
    localStorage.setItem(STORE_KEY, JSON.stringify(v));
    const res = stitchGCode(gcode, optionsFor(v));
    if (res.tiles.length === 0) {
      toast(res.warnings[0] ?? t("stitch.nothingToTile"));
      return;
    }
    const block = await thumbnailBlock(doc);
    const tiles = res.tiles.map((t) => ({
      ...t,
      gcode: fitLineLength(insertThumbnailBlock(t.gcode, block)),
    }));
    if (v.output === "zip") {
      const bytes = zipStore(tiles.map((t) => ({ name: `${t.name}.nc`, data: t.gcode })));
      downloadBlob(
        new Blob([bytes as BlobPart], { type: "application/zip" }),
        `${baseName}_tiles.zip`,
      );
    } else {
      for (const t of tiles)
        downloadBlob(new Blob([t.gcode], { type: "text/plain" }), `${t.name}.nc`);
    }
    const tileWarn = tiles.some((t) => t.warnings.length) ? t("stitch.zWarn") : "";
    toast(tPlural("stitch.exported", tiles.length, { warn: tileWarn }));
    finish();
  });

  document.body.appendChild(backdrop);
  update();
  // Synchronously — a deferred focus steals typed input (see ui/modal.ts).
  wIn.focus();
}
