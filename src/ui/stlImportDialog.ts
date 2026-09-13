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

import { fromMM, type Unit } from "../core/units";
import {
  type Heightfield,
  type HeightfieldQuality,
  HEIGHTFIELD_QUALITY_PRESETS,
  hasSilhouette,
  PLINTH_WARN,
  stlHeightfield,
  type UpAxis,
} from "../cam/stlHeightfield";
import { type STLMesh, suggestUnitScale } from "../io/stlImport";
import { registerModal } from "./modal";

export interface STLPlacement {
  imageId: string;
  widthMM: number;
  heightMM: number;
  /** The model's height range at the chosen scale — the carve depth at true scale. */
  zRangeMM: number;
}

/** The orientations offered, in the order a user is likely to want them. */
const UP_AXES: [UpAxis, string][] = [
  ["+Z", "Z up (standard)"],
  ["+Y", "Y up (from some exporters)"],
  ["-Z", "Z down (carve the underside)"],
  ["+X", "X up"],
  ["-Y", "Y down"],
  ["-X", "X down"],
];

export function openSTLImportDialog(
  mesh: STLMesh,
  name: string,
  /**
   * The DOCUMENT's unit, which is a different question from the unit selector
   * in this dialog: that one asks what the FILE is in, this one says what the
   * answer is measured in. Conflating the two is a mistake importScaleDialog
   * already made and had fixed; every readout here was still raw millimetres.
   *
   * Required rather than defaulted, so the typecheck names the caller instead
   * of silently leaving it on mm.
   */
  displayUnit: Unit,
  onPlace: (hf: Heightfield, name: string, createOutline: boolean) => void,
): void {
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
  titleEl.textContent = "Import 3D Model as Relief";
  hdr.appendChild(titleEl);
  dialog.appendChild(hdr);

  const body = document.createElement("div");
  body.className = "tp-dialog-body";
  dialog.appendChild(body);

  const note = document.createElement("p");
  note.className = "post-settings-note";
  note.textContent =
    "The model becomes a height map: white is the top surface, black the base. " +
    "Carve it with a relief toolpath — rough it out with an end mill first, then " +
    "finish with a ball-nose. Only the surface facing the tool is cut, so overhangs " +
    "and undercuts come out as vertical walls.";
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
  for (const [v, t] of [
    ["1", "Millimetres"],
    ["25.4", "Inches"],
  ])
    unitSel.appendChild(new Option(t, v));
  unitSel.value = String(scale);
  const sizeOut = row("Units", unitSel);

  const upSel = document.createElement("select");
  for (const [v, t] of UP_AXES) upSel.appendChild(new Option(t, v));
  const depthOut = row("Up axis", upSel);

  const qualitySel = document.createElement("select");
  for (const [v, p] of Object.entries(HEIGHTFIELD_QUALITY_PRESETS)) {
    qualitySel.appendChild(new Option(p.label, v));
  }
  qualitySel.value = quality;
  const resolutionOut = row("Detail resolution", qualitySel);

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
    warning.textContent =
      `Full 3-D shape, not a relief: ${Math.round(plinth * 100)}% of this carving ` +
      `will be solid plinth a cutter can't reach under, up to ${len(hf.plinthWorstMM)} ` +
      `deep where it is worst (red in the preview). If the model has a flatter ` +
      `side, try another up axis.`;

    // A cutout perimeter only exists where the model does NOT fill its own
    // bounding box. A closed solid, or a relief on a full-footprint backing slab,
    // has none, and the only outline tracing can return for it is the bounding
    // rectangle. Offering the option there produces a stray rectangle the user
    // then has to notice and delete, so the option is withdrawn and says why.
    // Follows the up axis for the same reason the plinth warning does: the same
    // mesh has a silhouette from one direction and none from another.
    const hasSil = hasSilhouette(hf);
    outlineCb.disabled = !hasSil;
    outlineWrap.style.cursor = hasSil ? "pointer" : "default";
    outlineWrap.style.opacity = hasSil ? "1" : "0.5";
    outlineCb.checked = hasSil && wantOutline;
    // Says what it now DOES, not what it prepares for. The outline was only ever
    // traced so the part could be cut free, and the toast that followed it just
    // named the operation the user then had to go and add by hand.
    outlineText.textContent = hasSil
      ? "Trace the perimeter and add a tabbed Profile cutout"
      : "This model fills its whole footprint — there is no perimeter to trace.";

    sizeOut.textContent = `${num(hf.widthMM)} × ${len(hf.heightMM)}`;
    depthOut.textContent = `${len(zRange)} deep`;
    resolutionOut.textContent = `${hf.width} × ${hf.height} px`;
    hint.textContent =
      `Carve depth at true scale is ${len(zRange)}, over ${hf.width}×${hf.height} samples ` +
      `(${len(hf.widthMM / hf.width)} per sample). ` +
      (suggestion.confident
        ? ""
        : `Units could not be told from the model — at the other setting it would be ` +
          `${len(hf.widthMM * (scale === 1 ? 25.4 : 1 / 25.4))} wide. `) +
      (hf.zMaxMM <= hf.zMinMM ? "This model is flat: there is no relief to carve. " : "") +
      // Below PLINTH_WARN there is no warning, and a shallow undercut lives
      // exactly there — a 1mm lip reads 8.7%. The red is already on the preview;
      // this is the sentence that says what it means, without inventing a second
      // threshold to decide when the user deserves to be told.
      (hf.plinthWorstMM > 0
        ? `Red marks what the carve fills in solid — air under an overhang a 3-axis ` +
          `cutter cannot reach, up to ${len(hf.plinthWorstMM)} deep. `
        : "");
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
  const outlineCb = document.createElement("input");
  outlineCb.type = "checkbox";
  // The user's INTENT, kept separately from the control: `redraw` forces the box
  // off on a model with no silhouette, and must not read that back as a decision
  // to leave it off once another up axis gives the model one.
  let wantOutline = true;
  outlineCb.addEventListener("change", () => {
    wantOutline = outlineCb.checked;
  });
  const outlineWrap = document.createElement("label");
  outlineWrap.style.cssText = "display:flex; align-items:center; gap:6px; cursor:pointer;";
  const outlineText = document.createElement("span");
  outlineWrap.append(outlineCb, outlineText);
  // The readout column stays empty on this row. Putting the explanation there
  // overlaps it onto the checkbox's own caption: `row()` gives the control
  // `flex: 1 1 auto; min-width: 0`, so a wrapping readout squeezes the caption
  // into a narrow column and then prints across it. One string in one place
  // instead — the caption IS the explanation when there is one.
  row("Cutout outline", outlineWrap);

  const ftr = document.createElement("div");
  ftr.className = "tp-dialog-footer";
  const cancel = document.createElement("button");
  cancel.className = "btn";
  cancel.textContent = "Cancel";
  cancel.addEventListener("click", () => close());
  const place = document.createElement("button");
  place.className = "btn tp-apply-btn";
  place.textContent = "Place";
  place.addEventListener("click", () => {
    close();
    onPlace(hf, name, outlineCb.checked);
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
