/**
 * Import a 3-D model as a carveable relief.
 *
 * The model is rasterised to a height map here and now, and the mesh is thrown
 * away — the document stores an image, which is what the relief toolpath reads
 * anyway. Every heightfield-school tool works this way (Vectric, Carveco, Easel
 * Pro, Carbide Create Pro), and it is Blender CAM's documented "non-exact" mode,
 * chosen there for exactly the reason it is chosen here: it does not care how
 * many triangles arrived.
 *
 * ## What actually needs asking
 *
 * Three things, because getting any of them wrong is silent:
 *
 * - **Units.** STL carries none. A file authored in inches read as millimetres is
 *   a part 25.4× too small, and nothing about the geometry says which it was. The
 *   heuristic only picks the more likely default; the size readout beside the
 *   control is what actually settles it, because a user knows how big their part
 *   is supposed to be.
 * - **Which way is up.** The height map is a view from the tool, so a Y-up export
 *   carves the model lying on its side.
 * - **Carve depth.** Defaults to the model's true height, which is the only
 *   answer that reproduces the object rather than a squashed relief of it.
 *
 * Everything else — resolution, the depth encoding, the tone controls that must
 * not apply — is decided by the code, because there is no version of those
 * questions a user is better placed to answer than {@link ../cam/stlHeightfield}.
 *
 * The preview is a real render of the buffer that will be registered, at the
 * resolution it will be registered at. It is the same "look at the field before
 * trusting it" check the rasteriser's own probe script does, put in front of the
 * person who knows what the model is supposed to look like.
 *
 * ## The warning, and why it is conditional
 *
 * "Models with a flat back work best" used to sit here unconditionally, which is
 * close to saying nothing: the one user who needs it never notices, and everyone
 * who doesn't reads it anyway. It is replaced by a warning that fires only when
 * the model earns it, states the measured percentage, and names the consequence —
 * see {@link PLINTH_WARN} for what is measured and how the threshold was
 * calibrated.
 *
 * It is advice, not a gate: `Place` stays enabled, because a full 3-D model does
 * carve, just not into the object the user is picturing. And because the number
 * follows the up axis, the warning clears when they pick the face they meant,
 * which is the most useful thing it does.
 */

import {
  HEIGHTFIELD_QUALITY_PRESETS,
  type Heightfield,
  type HeightfieldQuality,
  hasSilhouette,
  PLINTH_WARN,
  stlHeightfield,
  type UpAxis,
} from "../cam/stlHeightfield";
import { fromMM, type Unit } from "../core/units";
import { t } from "../i18n";
import type { ModelSize, StockSize } from "../io/modelStock";
import { type STLMesh, suggestUnitScale } from "../io/stlImport";
import { registerModal } from "./modal";

export interface STLPlacement {
  imageId: string;
  widthMM: number;
  heightMM: number;
  /** The model's height range at the chosen scale — the carve depth at true scale. */
  zRangeMM: number;
}

/** What the drawing the model goes into can do with it. */
export interface STLJob {
  /**
   * The DOCUMENT's unit, which is a different question from the unit selector
   * in this dialog: that one asks what the FILE is in, this one says what the
   * answer is measured in. Conflating the two is a mistake importScaleDialog
   * already made and had fixed; every readout here was still raw millimetres.
   *
   * Required rather than defaulted, so the typecheck names the caller instead
   * of silently leaving it on mm.
   */
  displayUnit: Unit;
  /** How the machine cuts a height map: a tufting gun does not. */
  cuts: "carve" | "engrave" | null;
  stock: StockSize;
  /** The stock this model needs, or null when it fits. See io/modelStock.ts. */
  stockFor: (model: ModelSize, cutOut: boolean) => StockSize | null;
  /** There is nothing in the drawing yet. */
  blank: boolean;
  /** The stock is the size the app starts with: nobody has entered one. */
  stockUnchosen: boolean;
}

/** What to make of the model, beside the picture of it. */
export interface STLChoice {
  /** Add the toolpaths that carve it. */
  toolpaths: boolean;
  /** Cut it out: along its perimeter, or its edges when it fills its own box. */
  outline: boolean;
  /** Give the drawing this stock first. */
  stock: StockSize | null;
}

/** The orientations offered, in the order a user is likely to want them. */
// Values are keys under `stlImport` in the dictionaries.
const UP_AXES: [UpAxis, string][] = [
  ["+Z", "upZ"],
  ["+Y", "upY"],
  ["-Z", "downZ"],
  ["+X", "upX"],
  ["-Y", "downY"],
  ["-X", "downX"],
];

export function openSTLImportDialog(
  mesh: STLMesh,
  name: string,
  job: STLJob,
  onPlace: (hf: Heightfield, name: string, choice: STLChoice) => void,
): void {
  const { displayUnit } = job;
  document.getElementById("stl-backdrop")?.remove();

  /** A millimetre length in the user's unit, bare, at `fmt`'s magnitude-keyed precision. */
  const num = (mm: number): string => fmt(fromMM(mm, displayUnit));
  /** The same, with the unit appended. */
  const len = (mm: number): string => `${num(mm)} ${displayUnit}`;
  const suggestion = suggestUnitScale(mesh);
  let scale = suggestion.scale;
  let up: UpAxis = "+Z";
  let quality: HeightfieldQuality = "high";
  let hf = stlHeightfield(mesh, { up, scale, quality });

  const backdrop = document.createElement("div");
  backdrop.id = "stl-backdrop";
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
  dialog.addEventListener("click", (e) => e.stopPropagation());
  backdrop.appendChild(dialog);

  const hdr = document.createElement("div");
  hdr.className = "tp-dialog-header";
  const titleEl = document.createElement("h3");
  titleEl.textContent = t("stlImport.title");
  hdr.appendChild(titleEl);
  dialog.appendChild(hdr);

  const body = document.createElement("div");
  body.className = "tp-dialog-body";
  dialog.appendChild(body);

  const note = document.createElement("p");
  note.className = "post-settings-note";
  note.textContent = t("stlImport.note");
  body.appendChild(note);

  // Shown only when the model earns it — see PLINTH_WARN for the measurement.
  // Placed above the preview so it is read before the picture is interpreted.
  const warning = document.createElement("p");
  warning.className = "stl-warning";
  warning.hidden = true;
  body.appendChild(warning);

  const preview = document.createElement("canvas");
  preview.style.display = "block";
  preview.style.margin = "0 auto 10px";
  preview.style.maxWidth = "260px";
  preview.style.maxHeight = "220px";
  preview.style.width = "auto";
  preview.style.height = "auto";
  preview.style.background = "#000";
  preview.style.border = "1px solid var(--border, #333)";
  body.appendChild(preview);
  const pctx = preview.getContext("2d")!;

  /** A row of label + control + live readout — the readout is the point. */
  const row = (label: string, control: HTMLElement): HTMLSpanElement => {
    const wrap = document.createElement("div");
    wrap.className = "tp-field";
    const l = document.createElement("label");
    l.textContent = label;
    const readout = document.createElement("span");
    readout.style.opacity = "0.75";
    readout.style.marginLeft = "8px";
    // The readout is the control's whole point — a user settles the units by
    // recognising the size, not by knowing what the file was authored in. Let the
    // SELECT give up width instead, or "20.0 mm deep" wraps onto three lines.
    readout.style.whiteSpace = "nowrap";
    control.style.minWidth = "0";
    control.style.flex = "1 1 auto";
    wrap.append(l, control, readout);
    body.appendChild(wrap);
    return readout;
  };

  const unitSel = document.createElement("select");
  for (const [v, label] of [
    ["1", t("importScale.millimetres")],
    ["25.4", t("importScale.inches")],
  ])
    unitSel.appendChild(new Option(label, v));
  unitSel.value = String(scale);
  const sizeOut = row(t("stlImport.units"), unitSel);

  const upSel = document.createElement("select");
  for (const [v, key] of UP_AXES) upSel.appendChild(new Option(t(`stlImport.${key}`), v));
  const depthOut = row(t("stlImport.upAxis"), upSel);

  const qualitySel = document.createElement("select");
  for (const [v, p] of Object.entries(HEIGHTFIELD_QUALITY_PRESETS)) {
    qualitySel.appendChild(new Option(t(`stlImport.quality_${v}`) || p.label, v));
  }
  qualitySel.value = quality;
  const resolutionOut = row(t("stlImport.resolution"), qualitySel);

  const hint = document.createElement("p");
  hint.className = "post-settings-note";
  body.appendChild(hint);

  const redraw = (): void => {
    hf = stlHeightfield(mesh, { up, scale, quality });
    const zRange = hf.zMaxMM - hf.zMinMM;
    preview.width = hf.width;
    preview.height = hf.height;
    const img = pctx.createImageData(hf.width, hf.height);
    // Tint what the carve will FILL IN — the air under an overhang that a 3-axis
    // pass leaves solid. `plinthRatio` already counts this, but one percentage
    // cannot answer the question a user has, which is whether a specific feature
    // is being lost: a sphere and a pillar-with-a-cap both read ~20%, and mean
    // opposite things. The picture separates them for free, because a sphere's
    // fill is a smooth radial gradient (inherent — no 3-axis pass could do
    // better) and an undercut's is a flat plateau with a hard edge.
    //
    // Strength is the fill depth over the model's own height, with NO threshold
    // to cross. That is deliberate: see PLINTH_WARN for what happened the last
    // time a cutoff was calibrated here on too small a corpus. An undercut too
    // shallow to trip the warning — a 1 mm lip reads 8.7% — still colours in.
    const tintable = zRange > 0;
    for (let i = 0; i < hf.gray.length; i++) {
      const v = hf.gray[i];
      const t = tintable ? Math.min(1, hf.plinthMM[i] / zRange) : 0;
      img.data[i * 4] = v + (255 - v) * t;
      img.data[i * 4 + 1] = v * (1 - 0.55 * t);
      img.data[i * 4 + 2] = v * (1 - 0.75 * t);
      img.data[i * 4 + 3] = 255;
    }
    pctx.putImageData(img, 0, 0);

    // Recomputed on every change, because the answer follows the orientation:
    // the same bust reads 57% carved from her back and 0.3% from her face.
    const plinth = hf.plinthRatio;
    warning.hidden = plinth < PLINTH_WARN;
    // Kept to three lines deliberately. At six it pushed the Up axis control —
    // the one this very text tells the user to reach for — below the fold of the
    // dialog's scrolling body on a 620px-tall window.
    warning.textContent = t("stlImport.plinthWarning", {
      pct: Math.round(plinth * 100),
      depth: len(hf.plinthWorstMM),
    });

    // A model that fills its own bounding box (a dish, a plate, a relief on a slab)
    // has no silhouette to trace: its outline IS the box. That used to withdraw the
    // option, and a box-shaped part was carved and then left in the board. It is cut
    // out along its edges instead, unless the board is already the part's own size.
    // Follows the up axis for the same reason the plinth warning does: the same
    // mesh has a silhouette from one direction and none from another.
    const hasSil = hasSilhouette(hf);
    const footprint = { widthMM: hf.widthMM, heightMM: hf.heightMM, zRangeMM: 0 };
    outlineCb.checked =
      wantOutline ?? (hasSil || job.stockUnchosen || job.stockFor(footprint, true) === null);
    outlineText.textContent = t(hasSil ? "stlImport.traceOutline" : "stlImport.cutRectangle");
    redrawStock();

    sizeOut.textContent = `${num(hf.widthMM)} × ${len(hf.heightMM)}`;
    depthOut.textContent = t("stlImport.deep", { depth: len(zRange) });
    resolutionOut.textContent = `${hf.width} × ${hf.height} px`;
    hint.textContent =
      t("stlImport.hintDepth", {
        depth: len(zRange),
        w: hf.width,
        h: hf.height,
        per: len(hf.widthMM / hf.width),
      }) +
      (suggestion.confident
        ? ""
        : t("stlImport.hintUnits", { width: len(hf.widthMM * (scale === 1 ? 25.4 : 1 / 25.4)) })) +
      (hf.zMaxMM <= hf.zMinMM ? t("stlImport.hintFlat") : "") +
      // Below PLINTH_WARN there is no warning, and a shallow undercut lives
      // exactly there — a 1mm lip reads 8.7%. The red is already on the preview;
      // this is the sentence that says what it means, without inventing a second
      // threshold to decide when the user deserves to be told.
      (hf.plinthWorstMM > 0 ? t("stlImport.hintRed", { depth: len(hf.plinthWorstMM) }) : "");
  };

  unitSel.addEventListener("change", () => {
    scale = Number(unitSel.value);
    redraw();
  });
  upSel.addEventListener("change", () => {
    up = upSel.value as UpAxis;
    redraw();
  });
  qualitySel.addEventListener("change", () => {
    quality = qualitySel.value as HeightfieldQuality;
    redraw();
  });

  // Built through `row()` like every other control, so the label column lines up
  // and the live readout lands where a user is already reading the other two.
  const tickRow = (
    key: string,
    label: string,
  ): { box: HTMLInputElement; text: HTMLElement; row: HTMLElement } => {
    const box = document.createElement("input");
    box.type = "checkbox";
    box.dataset.stl = key;
    const wrap = document.createElement("label");
    wrap.style.cssText = "display:flex; align-items:center; gap:6px; cursor:pointer;";
    const text = document.createElement("span");
    wrap.append(box, text);
    row(label, wrap);
    return { box, text, row: wrap.parentElement as HTMLElement };
  };

  const carve = job.cuts ? tickRow("toolpaths", t("stlImport.toolpaths")) : null;
  if (carve) {
    carve.box.checked = true;
    carve.text.textContent = t(`stlImport.${job.cuts}`);
  }

  const { box: outlineCb, text: outlineText } = tickRow("cutout", t("stlImport.cutoutOutline"));
  // The user's own choice, or null while the box only says what suits the model:
  // that changes with the up axis, and must not be read back as a decision.
  let wantOutline: boolean | null = null;
  outlineCb.addEventListener("change", () => {
    wantOutline = outlineCb.checked;
    redrawStock();
  });

  // Only when the model does not fit the stock there is. Ticked while the drawing is
  // empty and the size is the app's own guess, or one the model cannot be cut from at
  // all. A board somebody entered that is only short of room for the tabs may be the one
  // on the bench, and in a drawing with work on it the stock is that work's too: there
  // it is offered, not done.
  const stock = tickRow("stock", t("stlImport.stock"));
  let wantStock: boolean | null = null;
  stock.box.addEventListener("change", () => {
    wantStock = stock.box.checked;
  });
  let needed: StockSize | null = null;
  function redrawStock(): void {
    const model = { widthMM: hf.widthMM, heightMM: hf.heightMM, zRangeMM: hf.zMaxMM - hf.zMinMM };
    needed = job.stockFor(model, outlineCb.checked);
    stock.row.style.display = needed ? "" : "none";
    if (!needed) return;
    stock.box.checked =
      wantStock ?? (job.blank && (job.stockUnchosen || job.stockFor(model, false) !== null));
    const now = job.stock;
    const size = (s: StockSize) =>
      t("stlImport.size", { w: num(s.width), h: len(s.height), t: len(s.thickness) });
    const wider = needed.width > now.width || needed.height > now.height;
    stock.text.textContent = wider
      ? t("stlImport.stockBigger", { need: size(needed), now: size(now) })
      : t(now.thickness < model.zRangeMM ? "stlImport.stockThicker" : "stlImport.stockForTabs", {
          need: len(needed.thickness),
          now: len(now.thickness),
          model: len(model.zRangeMM),
        });
  }

  const ftr = document.createElement("div");
  ftr.className = "tp-dialog-footer";
  const cancel = document.createElement("button");
  cancel.className = "btn";
  cancel.textContent = t("common.cancel");
  cancel.addEventListener("click", () => close());
  const place = document.createElement("button");
  place.className = "btn tp-apply-btn";
  place.textContent = t("textEdit.place");
  place.addEventListener("click", () => {
    close();
    onPlace(hf, name, {
      toolpaths: carve?.box.checked ?? false,
      outline: outlineCb.checked,
      stock: stock.box.checked ? needed : null,
    });
  });
  ftr.append(cancel, place);
  dialog.appendChild(ftr);

  backdrop.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && document.activeElement !== cancel) place.click();
  });

  redraw();
  unregister = registerModal(backdrop, close);
  document.body.appendChild(backdrop);
}

function fmt(v: number): string {
  return v >= 100 ? v.toFixed(0) : v >= 10 ? v.toFixed(1) : v.toFixed(2);
}
