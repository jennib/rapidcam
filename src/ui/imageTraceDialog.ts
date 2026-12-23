/**
 * Interactive dialog for vector contour / outline tracing on images and depth maps.
 *
 * Provides a real-time visual preview with threshold, smoothing tolerance,
 * topological mode (outer silhouette vs all contours), and noise filtering controls.
 * On commit, places closed PolylineEntity loop(s) into the CADDocument.
 *
 * ## Why this surface thresholds, and STL import does not
 *
 * An imported model's true silhouette is `Heightfield.coverage` — the cells a
 * triangle covered — and STL import traces exactly that. It is not available
 * here: the mesh is rasterised and thrown away at import, and coverage is
 * deliberately not persisted with the pixels. All this dialog has are the height
 * bytes, where `> 0` means "above the base plane", not "part of the model".
 *
 * That distinction is invisible until it isn't: on a model that fills its own
 * bounding box every cell passes, and the "silhouette" is the image's bounding
 * rectangle — a plausible-looking loop that is not the part. {@link coverageWarn}
 * measures it and says so, because the preview alone does not give it away.
 */

import {
  defaultSmoothingTolMM,
  isDarkSubject,
  subjectThreshold,
  suggestThreshold,
  type TracedLoop,
  traceImageOutline,
} from "../cam/imageTrace";
import type { CAMOperation } from "../cam/types";
import { getImageEntry } from "../core/imageManager";
import { formatLength, formatLengthWithUnit, parseLength } from "../core/units";
import { loadLibrary } from "../cam/toolLibrary";
import { assignToolNumbers, buildOp } from "../generators/suggestOps";
import { t, tPlural } from "../i18n";
import type { CADDocument } from "../model/document";
import { PolylineEntity, type RasterImageEntity } from "../model/entities";
import { registerModal } from "./modal";
import { toast } from "./toast";

export interface ImageTraceDialogOptions {
  /** The picture to trace. With `importing` it is not in the document, and stays out. */
  entity: RasterImageEntity;
  /**
   * The picture was just imported to be traced: only its outlines are placed. Its
   * width can be set here, because there is no picture on the canvas to resize and
   * an outline of a real object is only useful at its real size.
   */
  importing?: boolean;
  doc: CADDocument;
  /**
   * The host's undo checkpoint. History lives on ProjectManager, not on the
   * document, so every edit surface is handed the same one — PropertiesBar takes
   * it in its constructor, an EditCommand reads it off its context.
   */
  pushHistory: () => void;
  onTraced?: (polylines: PolylineEntity[]) => void;
}

/**
 * How much of the image the outer loops enclose. At ~everything, the threshold
 * selected the whole frame and the "outline" is its bounding rectangle.
 */
function coverageWarn(loops: TracedLoop[], widthMM: number, heightMM: number): string | null {
  const outer = loops.filter((l) => l.isOuter);
  if (outer.length !== 1) return null;
  const frame = widthMM * heightMM;
  if (!(frame > 0) || outer[0].areaMM2 < frame * 0.99) return null;
  return t("imageTrace.wholeFrame");
}

export function openImageTraceDialog(opts: ImageTraceDialogOptions): void {
  const { entity, doc, pushHistory, onTraced, importing = false } = opts;
  const imgEntry = getImageEntry(entity.imageId);
  if (!imgEntry) {
    toast(t("imageTrace.notLoaded"), 4000);
    return;
  }

  document.getElementById("trace-dialog-backdrop")?.remove();

  const isHeightfield = Boolean(imgEntry.heightfield);
  let mode: "outer" | "all" = "outer";
  // A tool on a board or a drawing on paper is dark on light; assuming the reverse
  // traced the picture's own frame. Heights have no such ground to read.
  let invert = !isHeightfield && isDarkSubject(imgEntry.gray, imgEntry.width, imgEntry.height);
  const autoThreshold = (): number =>
    isHeightfield ? suggestThreshold(imgEntry.gray, true) : subjectThreshold(imgEntry.gray, invert);
  let threshold = autoThreshold();
  let clearanceMM = 0;
  // Both defaults are sized against the PIXEL, because both are answers about
  // the pixel grid: a tolerance under half a cell cannot remove a single stair
  // step, and a speck smaller than a few cells is sampling noise, not a feature.
  // Every readout below is a LENGTH, and this dialog printed all of them in raw
  // millimetres with "mm" welded on, whatever unit the document was set to. It
  // was written the day AFTER the units sweep recorded in the cam-dialog-units
  // work, and imports nothing from core/units — the exact shape that sweep
  // exists to stop recurring.
  const du = doc.displayUnit;
  // Held in pixels and turned into lengths on use, so they follow a new picture width.
  const pitchMM = (): number => defaultSmoothingTolMM(entity.widthMM, imgEntry.width);
  let smoothCells = 1;
  let speckCells = isHeightfield ? 2 : 4;

  const backdrop = document.createElement("div");
  backdrop.id = "trace-dialog-backdrop";
  backdrop.className = "tp-backdrop";

  let unregister: () => void = () => {};
  const close = () => {
    if (pending !== null) clearTimeout(pending);
    pending = null;
    unregister();
    backdrop.remove();
  };
  backdrop.addEventListener("click", (e) => {
    if (e.target === backdrop) close();
  });

  const dialog = document.createElement("div");
  dialog.className = "tp-dialog npd-dialog";
  dialog.style.maxWidth = "480px";
  dialog.addEventListener("click", (e) => e.stopPropagation());
  backdrop.appendChild(dialog);

  // --- Header ---
  const hdr = document.createElement("div");
  hdr.className = "tp-dialog-header";
  const titleEl = document.createElement("h3");
  titleEl.textContent = isHeightfield ? t("imageTrace.titleModel") : t("imageTrace.titleImage");
  hdr.appendChild(titleEl);
  dialog.appendChild(hdr);

  // --- Body ---
  const body = document.createElement("div");
  body.className = "tp-dialog-body";
  dialog.appendChild(body);

  const note = document.createElement("p");
  note.className = "post-settings-note";
  note.textContent = isHeightfield ? t("imageTrace.noteModel") : t("imageTrace.noteImage");
  body.appendChild(note);

  // --- Preview Canvas ---
  const preview = document.createElement("canvas");
  preview.style.display = "block";
  preview.style.margin = "0 auto 12px";
  preview.style.maxWidth = "320px";
  preview.style.maxHeight = "220px";
  preview.style.width = "auto";
  preview.style.height = "auto";
  preview.style.background = "#111";
  preview.style.borderRadius = "4px";
  preview.style.border = "1px solid var(--border, #333)";
  body.appendChild(preview);

  const pctx = preview.getContext("2d")!;
  let currentLoops: TracedLoop[] = [];

  // --- Stats readout ---
  const statsEl = document.createElement("div");
  statsEl.style.cssText =
    "font-size:12px; color:var(--accent, #4fa3ff); margin-bottom:12px; text-align:center; font-family:var(--font-mono, monospace);";
  body.appendChild(statsEl);

  // --- Controls ---
  const makeRow = (label: string, control: HTMLElement): HTMLElement => {
    const wrap = document.createElement("div");
    wrap.className = "tp-field";
    wrap.style.marginBottom = "8px";
    const l = document.createElement("label");
    l.textContent = label;
    l.style.minWidth = "120px";
    wrap.append(l, control);
    body.appendChild(wrap);
    return wrap;
  };

  // 0. Size and clearance: the two lengths that decide whether the object fits.
  const lengthRow = (
    label: string,
    key: string,
    value: () => number,
    set: (mm: number) => void,
    ok: (mm: number) => boolean,
    gloss: () => string,
  ): (() => void) => {
    const wrap = document.createElement("div");
    wrap.style.cssText = "display:flex; align-items:center; gap:8px; flex:1;";
    const input = document.createElement("input");
    input.type = "text";
    input.dataset.trace = key;
    input.style.cssText = "width:80px; flex:none;";
    input.setAttribute("aria-label", label);
    const hint = document.createElement("span");
    hint.style.cssText = "font-size:12px; opacity:0.75;";
    const show = (): void => {
      input.value = formatLength(value(), du);
      hint.textContent = gloss();
    };
    // Reads the box if it was edited. Enter places without the field losing focus, so
    // `change` alone would trace the old number.
    const commit = (): void => {
      if (input.value === formatLength(value(), du)) return;
      const mm = parseLength(input.value, du);
      if (mm !== null && Number.isFinite(mm) && ok(mm)) {
        set(mm);
        updateTrace();
      }
      show();
    };
    input.addEventListener("change", commit);
    show();
    wrap.append(input, hint);
    makeRow(label, wrap);
    return commit;
  };
  const commits: (() => void)[] = [];
  if (importing) {
    commits.push(
      lengthRow(
        `${t("imageTrace.pictureWidth")} (${du})`,
        "width",
        () => entity.widthMM,
        (mm) => {
          // About its middle, which is the middle of the stock.
          const k = mm / entity.widthMM;
          entity.position = {
            x: entity.position.x + (entity.widthMM * (1 - k)) / 2,
            y: entity.position.y + (entity.heightMM * (1 - k)) / 2,
          };
          entity.widthMM = mm;
          entity.heightMM *= k;
          smShow();
          nsShow();
        },
        (mm) => mm > 0,
        () => t("imageTrace.pictureHeight", { h: formatLengthWithUnit(entity.heightMM, du) }),
      ),
    );
  }
  if (!isHeightfield) {
    commits.push(
      lengthRow(
        `${t("imageTrace.clearance")} (${du})`,
        "clearance",
        () => clearanceMM,
        (mm) => {
          clearanceMM = mm;
        },
        (mm) => mm >= 0,
        () => t("imageTrace.clearanceHint"),
      ),
    );
  }

  // 1. Threshold slider
  const thWrap = document.createElement("div");
  thWrap.style.cssText = "display:flex; align-items:center; gap:8px; flex:1;";
  const thInput = document.createElement("input");
  thInput.type = "range";
  thInput.min = "0";
  thInput.max = "255";
  thInput.value = String(threshold);
  thInput.style.flex = "1";
  const thVal = document.createElement("span");
  thVal.style.cssText =
    "min-width:32px; text-align:right; font-family:var(--font-mono, monospace);";
  thVal.textContent = String(threshold);

  const autoBtn = document.createElement("button");
  autoBtn.className = "btn";
  autoBtn.style.padding = "2px 8px";
  autoBtn.style.fontSize = "11px";
  autoBtn.textContent = t("imageTrace.autoBtn");
  autoBtn.title = t("imageTrace.autoBtnTip");
  autoBtn.addEventListener("click", () => {
    threshold = autoThreshold();
    thInput.value = String(threshold);
    thVal.textContent = String(threshold);
    updateTrace();
  });

  thInput.addEventListener("input", () => {
    threshold = parseInt(thInput.value, 10);
    thVal.textContent = String(threshold);
    scheduleTrace();
  });
  thWrap.append(thInput, thVal, autoBtn);
  makeRow(t("imageTrace.threshold"), thWrap);

  // 2. Mode select
  const modeSel = document.createElement("select");
  modeSel.style.flex = "1";
  // Built rather than `new Option()`, which not every DOM has.
  for (const [value, label] of [
    ["outer", t("imageTrace.modeOuter")],
    ["all", t("imageTrace.modeAll")],
  ]) {
    const o = document.createElement("option");
    o.value = value;
    o.textContent = label;
    modeSel.appendChild(o);
  }
  modeSel.value = mode;
  modeSel.addEventListener("change", () => {
    mode = modeSel.value as "outer" | "all";
    updateTrace();
  });
  makeRow(t("imageTrace.mode"), modeSel);

  // 3. Smoothing tolerance slider (0.02mm to 1.0mm)
  const smWrap = document.createElement("div");
  smWrap.style.cssText = "display:flex; align-items:center; gap:8px; flex:1;";
  // Stepped in PERCENT OF A PIXEL, shown in mm. A fixed 0.02–1.00 mm range spans
  // the useful settings at one resolution only: at the 0.30 mm/sample a 305 mm
  // model imports at, everything below 0.15 mm is a dead zone where the slider
  // provably changes nothing, and that dead zone contained the old default.
  const smInput = document.createElement("input");
  smInput.type = "range";
  smInput.min = "25";
  smInput.max = "800";
  smInput.step = "5";
  smInput.value = "100";
  smInput.style.flex = "1";
  const smVal = document.createElement("span");
  smVal.style.cssText =
    "min-width:52px; text-align:right; font-family:var(--font-mono, monospace);";
  const smShow = (): void => {
    smVal.textContent = formatLengthWithUnit(smoothCells * pitchMM(), du);
  };
  smShow();

  smInput.addEventListener("input", () => {
    smoothCells = parseInt(smInput.value, 10) / 100;
    smShow();
    scheduleTrace();
  });
  smWrap.append(smInput, smVal);
  makeRow(t("imageTrace.smoothing"), smWrap);

  // 3b. Noise filter, as the smallest feature to KEEP — a length, which is what a
  // user can measure on the part, rather than the mm² the filter works in.
  const nsWrap = document.createElement("div");
  nsWrap.style.cssText = "display:flex; align-items:center; gap:8px; flex:1;";
  const nsInput = document.createElement("input");
  nsInput.type = "range";
  nsInput.min = "0";
  nsInput.max = "30";
  nsInput.value = String(speckCells);
  nsInput.style.flex = "1";
  const nsVal = document.createElement("span");
  nsVal.style.cssText =
    "min-width:52px; text-align:right; font-family:var(--font-mono, monospace);";
  const nsShow = (): void => {
    nsVal.textContent =
      speckCells === 0 ? "off" : formatLengthWithUnit(speckCells * pitchMM(), du);
  };
  nsShow();
  nsInput.addEventListener("input", () => {
    speckCells = parseInt(nsInput.value, 10);
    nsShow();
    scheduleTrace();
  });
  nsWrap.append(nsInput, nsVal);
  makeRow(t("imageTrace.ignoreSpecks"), nsWrap);

  // 4. Invert checkbox
  const invRow = document.createElement("div");
  invRow.style.cssText = "display:flex; flex-direction:column; gap:6px; flex:1; margin-top:4px;";
  const invLabel = document.createElement("label");
  invLabel.style.cssText =
    "display:flex; align-items:center; gap:6px; font-size:12px; cursor:pointer;";
  const invCb = document.createElement("input");
  invCb.type = "checkbox";
  invCb.checked = invert;
  invCb.addEventListener("change", () => {
    invert = invCb.checked;
    updateTrace();
  });
  invLabel.append(invCb, document.createTextNode(t(isHeightfield ? "imageTrace.invertDark" : "imageTrace.darkSubject")));
  invRow.appendChild(invLabel);

  // 5. The cutout toolpath.
  //
  // The trace already ends by saying "Ready for Profile (outside) cutout!" and
  // then leaves the user to go and find Add Toolpath. This finishes the job.
  //
  // Defaulted ON only for an imported model in outer mode — the STL part-off
  // workflow this exists for. Tracing a photograph for its vectors is a
  // different intent (a logo outline is usually going to be engraved, or
  // pocketed, or nothing at all), so that case keeps behaving exactly as it did
  // and the box is there to be ticked.
  let wantCutout = isHeightfield;
  const cutLabel = document.createElement("label");
  cutLabel.style.cssText = invLabel.style.cssText;
  const cutCb = document.createElement("input");
  cutCb.type = "checkbox";
  cutCb.addEventListener("change", () => {
    wantCutout = cutCb.checked;
  });
  cutLabel.append(cutCb, document.createTextNode(t("imageTrace.alsoCutOut")));
  invRow.appendChild(cutLabel);

  /**
   * A cutout is the OUTER silhouette. In "all contours" mode the holes come
   * through as loops too, and cutting those to the outside as well parts off
   * every island — a different part, silently. So the option is withdrawn there
   * rather than quietly meaning something else.
   *
   * The tick is remembered separately from the live checkbox (the same shape the
   * STL import dialog uses for its own withdrawn option), so looking at the
   * other mode and coming back does not silently drop the toolpath.
   */
  const syncCutout = (): void => {
    const ok = mode === "outer";
    cutCb.disabled = !ok;
    cutCb.checked = ok && wantCutout;
    cutLabel.style.opacity = ok ? "1" : "0.5";
    cutLabel.title = ok ? "" : t("imageTrace.cutoutTip");
  };
  modeSel.addEventListener("change", syncCutout);
  syncCutout();

  makeRow(t("imageTrace.options"), invRow);

  // --- Render & Trace Engine ---
  /**
   * Coalesce the slider storm. A retrace is a full pass over the buffer plus a
   * full `createImageData`, measured at ~500 ms on a 600×400 photo, and a dragged
   * range input fires `input` on every pixel of travel. Undebounced, the dialog
   * locks up on exactly the images the threshold control exists for.
   */
  let pending: ReturnType<typeof setTimeout> | null = null;
  const scheduleTrace = (): void => {
    if (pending !== null) clearTimeout(pending);
    pending = setTimeout(() => {
      pending = null;
      updateTrace();
    }, 80);
  };

  const updateTrace = (): void => {
    if (pending !== null) clearTimeout(pending);
    pending = null;
    currentLoops = traceImageOutline(
      imgEntry.gray,
      imgEntry.width,
      imgEntry.height,
      {
        position: entity.position,
        widthMM: entity.widthMM,
        heightMM: entity.heightMM,
        angle: entity.angle,
        flipX: entity.flipX,
        flipY: entity.flipY,
      },
      {
        threshold,
        invert,
        mode,
        smoothTolMM: smoothCells * pitchMM(),
        minAreaMM2: (speckCells * pitchMM()) ** 2,
        clearanceMM,
      },
    );

    // Update stats
    const totalVertices = currentLoops.reduce((sum, l) => sum + l.points.length, 0);
    const warn = coverageWarn(currentLoops, entity.widthMM, entity.heightMM);
    if (currentLoops.length === 0) {
      statsEl.textContent = t("imageTrace.noContoursWarn");
      statsEl.style.color = "var(--warn, #e6a23c)";
    } else if (warn) {
      statsEl.textContent = t("imageTrace.warning", { warn });
      statsEl.style.color = "var(--warn, #e6a23c)";
    } else {
      let extent = "";
      // All of them together: with three tools in the photo, the first one's size
      // read as the size of the lot.
      const pts = currentLoops.filter((l) => l.isOuter).flatMap((l) => l.points);
      if (pts.length > 0) {
        const xs = pts.map((p) => p.x);
        const ys = pts.map((p) => p.y);
        // Eyeballing precision (1dp mm, 2dp in) rather than formatLength's
        // padding: this is a sanity check on a traced outline, so a plain
        // "305.0 × 210.0 mm" must not become "305.00 × 210.00". The same
        // call importScaleDialog's preview makes, for the same reason.
        const p = du === "in" ? 2 : 1;
        const span = (v: number[]): number =>
          v.reduce((m, n) => Math.max(m, n), -Infinity) - v.reduce((m, n) => Math.min(m, n), Infinity);
        const w = span(xs);
        const h = span(ys);
        extent = ` · ${formatLength(w, du, p)} × ${formatLength(h, du, p)} ${du}`;
      }
      statsEl.textContent =
        tPlural("imageTrace.loops", currentLoops.length) +
        t("imageTrace.vertices", { n: totalVertices }) +
        extent;
      statsEl.style.color = "var(--accent, #4fa3ff)";
    }

    // Redraw preview
    preview.width = imgEntry.width;
    preview.height = imgEntry.height;

    // Draw background image
    const imgData = pctx.createImageData(imgEntry.width, imgEntry.height);
    const d = imgData.data;
    for (let i = 0; i < imgEntry.gray.length; i++) {
      const g = imgEntry.gray[i];
      d[i * 4] = g;
      d[i * 4 + 1] = g;
      d[i * 4 + 2] = g;
      d[i * 4 + 3] = 255;
    }
    pctx.putImageData(imgData, 0, 0);

    // Overlay traced vector paths
    if (currentLoops.length > 0) {
      pctx.save();
      // Map world coords back to preview image pixel space
      const cosA = Math.cos(entity.angle);
      const sinA = Math.sin(entity.angle);

      const worldToPix = (wx: number, wy: number): { x: number; y: number } => {
        // Inverse transform
        const dx = wx - entity.position.x;
        const dy = wy - entity.position.y;
        const lx = dx * cosA + dy * sinA;
        const ly = -dx * sinA + dy * cosA;

        let u = lx / entity.widthMM;
        let v = ly / entity.heightMM;
        if (entity.flipX) u = 1 - u;
        if (entity.flipY) v = 1 - v;

        const px = u * imgEntry.width;
        const py = (1 - v) * imgEntry.height;
        return { x: px, y: py };
      };

      for (const loop of currentLoops) {
        if (loop.points.length < 2) continue;

        pctx.beginPath();
        const start = worldToPix(loop.points[0].x, loop.points[0].y);
        pctx.moveTo(start.x, start.y);
        for (let i = 1; i < loop.points.length; i++) {
          const pt = worldToPix(loop.points[i].x, loop.points[i].y);
          pctx.lineTo(pt.x, pt.y);
        }
        pctx.closePath();

        pctx.strokeStyle = loop.isOuter ? "#00f0ff" : "#ff3366";
        pctx.lineWidth = Math.max(1.5, imgEntry.width / 300);
        pctx.stroke();

        // Fill overlay with subtle tint
        pctx.fillStyle = loop.isOuter ? "rgba(0, 240, 255, 0.15)" : "rgba(255, 51, 102, 0.15)";
        pctx.fill();
      }
      pctx.restore();
    }
  };

  // --- Footer ---
  const ftr = document.createElement("div");
  ftr.className = "tp-dialog-footer";

  const cancel = document.createElement("button");
  cancel.className = "btn";
  cancel.textContent = t("common.cancel");
  cancel.addEventListener("click", () => close());

  const place = document.createElement("button");
  place.className = "btn tp-apply-btn";
  place.textContent = t("imageTrace.tracePlace");
  place.addEventListener("click", () => {
    for (const commit of commits) commit();
    if (pending !== null) updateTrace();
    if (currentLoops.length === 0) {
      toast(t("imageTrace.nothingToPlace"), 3000);
      return;
    }

    pushHistory();
    const createdPolylines: PolylineEntity[] = [];

    // `doc.add` puts the entity on the active layer itself — assigning layerId
    // first duplicates that rule in a second place, where it can drift from it.
    for (const loop of currentLoops) {
      createdPolylines.push(doc.add(new PolylineEntity(loop.points, true)));
    }

    // The cutout op is built AFTER the polylines are on the document — it cuts
    // them by id, and buildOp seeds against live geometry. Same history step as
    // the geometry, so one undo takes both (the generator commit precedent).
    let cutout: CAMOperation | null = null;
    if (cutCb.checked) {
      // A bit from the user's library, numbered against the job already there.
      const library = loadLibrary();
      cutout = buildOp(
        doc,
        { name: "Cutout — Profile (outside)", kind: "profile-outside", depth: "through" },
        createdPolylines.map((p) => p.id),
        { library },
      );
      if (cutout) {
        assignToolNumbers(doc, [cutout], library);
        doc.operations.push(cutout);
      }
    }

    // Leave the traced outlines selected, so the next click is Add Toolpath.
    doc.clearSelection();
    for (const poly of createdPolylines) poly.selected = true;
    doc.emitChange();

    close();
    onTraced?.(createdPolylines);

    toast(
      cutout
        ? tPlural("imageTrace.placedWithCutout", createdPolylines.length)
        : tPlural("imageTrace.placed", createdPolylines.length),
      6000,
    );
  });

  ftr.append(cancel, place);
  dialog.appendChild(ftr);

  backdrop.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" || document.activeElement === cancel) return;
    // Enter on a focused button would click it as well, after the dialog is gone.
    e.preventDefault();
    place.click();
  });

  updateTrace();
  unregister = registerModal(backdrop, close);
  document.body.appendChild(backdrop);
}
