/**
 * Interactive dialog for vector contour / outline tracing on images and depth maps.
 *
 * Provides a real-time visual preview with threshold, smoothing tolerance,
 * topological mode (outer silhouette vs all contours), and noise filtering controls.
 * On commit, places closed PolylineEntity loop(s) into the CADDocument.
 */

import { type TracedLoop, suggestThreshold, traceImageOutline } from "../cam/imageTrace";
import { getImageEntry } from "../core/imageManager";
import type { CADDocument } from "../model/document";
import { PolylineEntity, type RasterImageEntity } from "../model/entities";
import { registerModal } from "./modal";
import { toast } from "./toast";

export interface ImageTraceDialogOptions {
  entity: RasterImageEntity;
  doc: CADDocument;
  onTraced?: (polylines: PolylineEntity[]) => void;
}

export function openImageTraceDialog(opts: ImageTraceDialogOptions): void {
  const { entity, doc, onTraced } = opts;
  const imgEntry = getImageEntry(entity.imageId);
  if (!imgEntry) {
    toast("Image pixels are not loaded.", 4000);
    return;
  }

  document.getElementById("trace-dialog-backdrop")?.remove();

  const isHeightfield = Boolean(imgEntry.heightfield);
  let threshold = isHeightfield ? 1 : suggestThreshold(imgEntry.gray, false);
  let mode: "outer" | "all" = "outer";
  let invert = false;
  let smoothTolMM = 0.1;
  let minAreaMM2 = isHeightfield ? 0.5 : 1.0;

  const backdrop = document.createElement("div");
  backdrop.id = "trace-dialog-backdrop";
  backdrop.className = "tp-backdrop";

  let unregister: () => void = () => {};
  const close = () => {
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
  titleEl.textContent = isHeightfield ? "Trace Model Silhouette / Outline" : "Trace Image Outline";
  hdr.appendChild(titleEl);
  dialog.appendChild(hdr);

  // --- Body ---
  const body = document.createElement("div");
  body.className = "tp-dialog-body";
  dialog.appendChild(body);

  const note = document.createElement("p");
  note.className = "post-settings-note";
  note.textContent = isHeightfield
    ? "Extracts a smooth closed 2D vector outline along the perimeter of the 3D relief model, ready for a 2.5D Profile Cutout."
    : "Converts the image boundaries or luminance threshold into 2D vector polylines for profile cutting or engraving.";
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
  thVal.style.cssText = "min-width:32px; text-align:right; font-family:var(--font-mono, monospace);";
  thVal.textContent = String(threshold);

  const autoBtn = document.createElement("button");
  autoBtn.className = "btn";
  autoBtn.style.padding = "2px 8px";
  autoBtn.style.fontSize = "11px";
  autoBtn.textContent = "Auto";
  autoBtn.title = "Calculate optimal threshold";
  autoBtn.addEventListener("click", () => {
    threshold = suggestThreshold(imgEntry.gray, isHeightfield);
    thInput.value = String(threshold);
    thVal.textContent = String(threshold);
    updateTrace();
  });

  thInput.addEventListener("input", () => {
    threshold = parseInt(thInput.value, 10);
    thVal.textContent = String(threshold);
    updateTrace();
  });
  thWrap.append(thInput, thVal, autoBtn);
  makeRow("Threshold", thWrap);

  // 2. Mode select
  const modeSel = document.createElement("select");
  modeSel.style.flex = "1";
  modeSel.appendChild(new Option("Outer Silhouette Only (Cutout)", "outer"));
  modeSel.appendChild(new Option("All Contours (Perimeter + Holes)", "all"));
  modeSel.value = mode;
  modeSel.addEventListener("change", () => {
    mode = modeSel.value as "outer" | "all";
    updateTrace();
  });
  makeRow("Mode", modeSel);

  // 3. Smoothing tolerance slider (0.02mm to 1.0mm)
  const smWrap = document.createElement("div");
  smWrap.style.cssText = "display:flex; align-items:center; gap:8px; flex:1;";
  const smInput = document.createElement("input");
  smInput.type = "range";
  smInput.min = "2";
  smInput.max = "100";
  smInput.value = String(Math.round(smoothTolMM * 100));
  smInput.style.flex = "1";
  const smVal = document.createElement("span");
  smVal.style.cssText = "min-width:45px; text-align:right; font-family:var(--font-mono, monospace);";
  smVal.textContent = `${smoothTolMM.toFixed(2)} mm`;

  smInput.addEventListener("input", () => {
    smoothTolMM = parseInt(smInput.value, 10) / 100;
    smVal.textContent = `${smoothTolMM.toFixed(2)} mm`;
    updateTrace();
  });
  smWrap.append(smInput, smVal);
  makeRow("Smoothing", smWrap);

  // 4. Invert checkbox
  const invRow = document.createElement("div");
  invRow.style.cssText = "display:flex; align-items:center; gap:16px; margin-top:4px;";
  const invLabel = document.createElement("label");
  invLabel.style.cssText = "display:flex; align-items:center; gap:6px; font-size:12px; cursor:pointer;";
  const invCb = document.createElement("input");
  invCb.type = "checkbox";
  invCb.checked = invert;
  invCb.addEventListener("change", () => {
    invert = invCb.checked;
    updateTrace();
  });
  invLabel.append(invCb, document.createTextNode("Invert (Dark Subject)"));
  invRow.appendChild(invLabel);
  makeRow("Options", invRow);

  // --- Render & Trace Engine ---
  const updateTrace = (): void => {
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
        smoothTolMM,
        minAreaMM2,
      },
    );

    // Update stats
    const totalVertices = currentLoops.reduce((sum, l) => sum + l.points.length, 0);
    if (currentLoops.length === 0) {
      statsEl.textContent = "⚠ No contours found at this threshold.";
      statsEl.style.color = "var(--warn, #e6a23c)";
    } else {
      statsEl.textContent = `✓ ${currentLoops.length} closed loop${currentLoops.length > 1 ? "s" : ""} · ${totalVertices} vertices`;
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
  cancel.textContent = "Cancel";
  cancel.addEventListener("click", () => close());

  const place = document.createElement("button");
  place.className = "btn tp-apply-btn";
  place.textContent = "Trace & Place";
  place.addEventListener("click", () => {
    if (currentLoops.length === 0) {
      toast("No contours found to place.", 3000);
      return;
    }

    doc.pushHistory();
    const createdPolylines: PolylineEntity[] = [];

    for (const loop of currentLoops) {
      const poly = new PolylineEntity(loop.points, true);
      poly.layerId = doc.activeLayerId;
      doc.addEntity(poly);
      createdPolylines.push(poly);
    }

    // Select the new polylines
    doc.clearSelection();
    for (const poly of createdPolylines) {
      doc.selectedIds.add(poly.id);
    }
    doc.emitChange();

    close();
    onTraced?.(createdPolylines);

    toast(
      `Placed ${createdPolylines.length} closed vector outline${createdPolylines.length > 1 ? "s" : ""}. Ready for Profile (outside) cutout!`,
      6000,
    );
  });

  ftr.append(cancel, place);
  dialog.appendChild(ftr);

  backdrop.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && document.activeElement !== cancel) place.click();
  });

  updateTrace();
  unregister = registerModal(backdrop, close);
  document.body.appendChild(backdrop);
}
