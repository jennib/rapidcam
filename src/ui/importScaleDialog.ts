/**
 * "How big is this drawing?" — shown when an import declares no physical size.
 *
 * Two importers need this and the reasoning is identical, so they share the
 * dialog rather than growing two that can disagree about how to ask.
 *
 * DXF: $INSUNITS only arrived in R13, so pre-R13 files (AC1009) carry no units at
 * all, and many exporters still omit it. Assuming millimetres silently is a
 * coin flip that lands 25.4× too small on the (common) inch drawing, and the
 * old behaviour buried that in a 6-second toast.
 *
 * SVG: a file with a viewBox but no width/height — the responsive idiom every
 * modern exporter emits — says nothing about physical size either. Measured:
 * the same drawing lands at 100 mm or 26.46 mm depending on whether the root
 * carries `width="100px"`, an attribute nobody reads, and the difference was
 * announced only to the console.
 *
 * Rather than guess, show what each reading actually measures and let the user
 * pick — the numbers make the right answer obvious at a glance.
 */

import { fromMM, MM_PER_INCH, type Unit } from "../core/units";
import { t } from "../i18n";
import type { Bounds } from "../model/entities";
import { registerModal } from "./modal";

export type DxfUnitChoice = "mm" | "in";

/** One reading of the file's unspecified units. */
export interface ScaleOption {
  /** Returned to the caller when chosen. */
  id: string;
  /** Button title, e.g. "Millimetres". */
  label: string;
  /** Millimetres per drawing unit under this reading. */
  mmPerUnit: number;
}

export interface ImportScalePromptOptions {
  /** Dialog heading. */
  title: string;
  /** Sentence explaining what the file failed to say. */
  intro: string;
  /** Bounds of the parsed geometry, measured at 1 mm per drawing unit. */
  bounds: Bounds;
  /** Readings to offer. The recommended one is listed first and tagged. */
  options: ScaleOption[];
  /**
   * The unit to show the resulting size in — the DOCUMENT's, not the file's.
   *
   * These are two different axes and the preview needs both: the options pick
   * what the FILE's units are, and this says what the answer is measured in.
   * The line was hardcoded "mm", so an inch user judging "is this the right
   * size?" — the entire question the dialog exists to ask — had to convert in
   * their head at exactly the wrong moment.
   */
  displayUnit?: Unit;
}

export interface DxfUnitsPromptOptions {
  /** Shown so the user knows which file is being asked about. */
  fileName: string;
  /** Bounds of the parsed geometry, measured at 1 mm per drawing unit. */
  bounds: Bounds;
  /** Preselected answer — see {@link recommendDxfUnit}. */
  recommended: DxfUnitChoice;
  /** Unit to show the resulting size in; see ImportScalePromptOptions. */
  displayUnit?: Unit;
}

/**
 * Which reading to preselect. The file's own hint ($MEASUREMENT) wins when it
 * has one; otherwise go on size. Drawing units are conventionally sized to the
 * unit — an inch drawing runs ~1-50 units, a millimetre one ~50-1000 — so a
 * whole drawing spanning under 50 units is far more likely an inch drawing than
 * a genuinely stamp-sized metric part. Only a preselection either way: the
 * dialog shows both results, so a wrong guess costs one click, not a rescale.
 */
export function recommendDxfUnit(bounds: Bounds, hint: "mm" | "in" | null): DxfUnitChoice {
  if (hint) return hint;
  const span = Math.max(bounds.max.x - bounds.min.x, bounds.max.y - bounds.min.y);
  return span > 0 && span < 50 ? "in" : "mm";
}

/** CSS resolves an SVG user unit to a pixel, and a pixel to 1/96 inch. */
const MM_PER_PX = MM_PER_INCH / 96;

/**
 * The two readings of a physically-unsized SVG, recommended one first.
 *
 * The signal is whether the drawing could actually be made at that scale: a
 * reading that does not fit the machine is not what the user meant. That beats
 * an invented threshold on unit count, and it degrades gracefully — when both
 * readings fit, millimetres wins, which is what this import has always assumed.
 *
 * Only a preselection: the dialog shows what both readings measure, so a wrong
 * recommendation costs one click.
 */
export function recommendSvgScale(
  bounds: Bounds,
  workArea: { width: number; height: number },
): ScaleOption[] {
  const mm: ScaleOption = { id: "mm", label: t("importScale.mmOneToOne"), mmPerUnit: 1 };
  const px: ScaleOption = {
    id: "px",
    label: t("importScale.pixels"),
    mmPerUnit: MM_PER_PX,
  };
  const w = bounds.max.x - bounds.min.x;
  const h = bounds.max.y - bounds.min.y;
  const fitsAsMm = w <= workArea.width && h <= workArea.height;
  return fitsAsMm ? [mm, px] : [px, mm];
}

/**
 * Resolves to the chosen unit, or null if the user cancelled (Escape, backdrop
 * click, or Cancel) — which cancels the import, since nothing has been added to
 * the document yet and a silent wrong scale is the bug being fixed.
 */
export function chooseImportScale(opts: ImportScalePromptOptions): Promise<ScaleOption | null> {
  return new Promise((resolve) => {
    const w = opts.bounds.max.x - opts.bounds.min.x;
    const h = opts.bounds.max.y - opts.bounds.min.y;

    const backdrop = document.createElement("div");
    backdrop.className = "tp-backdrop";

    const dialog = document.createElement("div");
    dialog.className = "tp-dialog";
    dialog.style.width = "400px";
    dialog.addEventListener("click", (e) => e.stopPropagation());
    backdrop.appendChild(dialog);

    const hdr = document.createElement("div");
    hdr.className = "tp-dialog-header";
    const h3 = document.createElement("h3");
    h3.textContent = opts.title;
    hdr.appendChild(h3);
    dialog.appendChild(hdr);

    const body = document.createElement("div");
    body.className = "tp-dialog-body";
    const intro = document.createElement("div");
    intro.style.cssText = "font-size:13px;color:var(--text);line-height:1.5";
    intro.textContent = `${opts.intro} ${t("importScale.measures", { w: fmt(w), h: fmt(h) })}`;
    body.appendChild(intro);

    let settled = false;
    const finish = (result: ScaleOption | null) => {
      if (settled) return;
      settled = true;
      dispose();
      backdrop.remove();
      resolve(result);
    };
    const close = () => finish(null);
    const dispose = registerModal(backdrop, close);

    // Recommended reading first, so the likely answer is also the top button.
    const buttons = opts.options.map((opt, i) => {
      const scale = opt.mmPerUnit;
      const btn = document.createElement("button");
      btn.className = "btn";
      btn.dataset.unit = opt.id;
      btn.style.cssText =
        "display:block;width:100%;text-align:left;margin-top:10px;padding:9px 12px;line-height:1.4";

      const title = document.createElement("div");
      title.style.cssText = "font-weight:600;font-size:13px";
      title.textContent = opt.label;
      if (i === 0) {
        const tag = document.createElement("span");
        tag.textContent = t("importScale.recommended");
        tag.style.cssText = "float:right;font-weight:400;font-size:11px;opacity:0.7";
        title.appendChild(tag);
      }

      const size = document.createElement("div");
      size.style.cssText = "font-size:12px;opacity:0.75";
      const du = opts.displayUnit ?? "mm";
      size.textContent = t("importScale.importsAt", {
        w: fmtIn(w * scale, du),
        h: fmtIn(h * scale, du),
        unit: du,
      });

      btn.append(title, size);
      btn.addEventListener("click", () => finish(opt));
      body.appendChild(btn);
      return btn;
    });
    dialog.appendChild(body);

    const ftr = document.createElement("div");
    ftr.className = "tp-dialog-footer";
    const cancelBtn = document.createElement("button");
    cancelBtn.className = "btn";
    cancelBtn.textContent = t("importScale.cancelImport");
    cancelBtn.addEventListener("click", () => finish(null));
    ftr.appendChild(cancelBtn);
    dialog.appendChild(ftr);

    backdrop.addEventListener("click", (e) => {
      if (e.target === backdrop) finish(null);
    });

    document.body.appendChild(backdrop);
    // Synchronously — a deferred focus steals typed input (see ui/modal.ts).
    buttons[0].focus();
  });
}

/**
 * The DXF question, in the shared dialog's terms. Kept as its own function so
 * the caller and its tests still speak in "mm" / "in".
 */
export function chooseDxfUnits(opts: DxfUnitsPromptOptions): Promise<DxfUnitChoice | null> {
  const mm: ScaleOption = { id: "mm", label: t("importScale.millimetres"), mmPerUnit: 1 };
  const inch: ScaleOption = { id: "in", label: t("importScale.inches"), mmPerUnit: MM_PER_INCH };
  return chooseImportScale({
    displayUnit: opts.displayUnit,
    title: t("importScale.dxfTitle"),
    intro: t("importScale.dxfIntro", { name: opts.fileName }),
    bounds: opts.bounds,
    options: opts.recommended === "in" ? [inch, mm] : [mm, inch],
  }).then((choice) => (choice ? (choice.id as DxfUnitChoice) : null));
}

/** Sizes are for eyeballing, not measuring — one decimal, no trailing ".0". */
function fmt(v: number): string {
  return v.toFixed(1).replace(/\.0$/, "");
}

/**
 * The same eyeballing precision, in `unit`. Not `formatLength`: that pads to a
 * fixed 2/3 decimals, which turns "Imports at 100 x 50 mm" into "100.00 x
 * 50.00" — noise in a sentence whose job is a rough sanity check. Inches get one
 * more digit because an inch is 25x coarser.
 */
function fmtIn(mm: number, unit: Unit): string {
  const v = fromMM(mm, unit);
  return v.toFixed(unit === "in" ? 2 : 1).replace(/\.?0+$/, "");
}
