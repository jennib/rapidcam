/**
 * CAM ▸ Image to Tufting (tufting machines only): pick a picture, choose how
 * many yarns, say which colour is which yarn, and get one layer and one Tuft
 * Fill per yarn.
 *
 * The preview IS the job: it paints the cleaned-up grid the outlines are
 * traced from, one pixel per half row, in the yarn colours. What it shows bare
 * stays bare cloth.
 *
 * The colour picture is decoded here and dropped when the dialog closes. If
 * "Keep the picture" is ticked, its greyscale goes on a locked layer under the
 * outlines, as any imported image does.
 */

import { type ColourGroup, groupColours, type LabelMap } from "../cam/tufting/imageColours";
import {
  type AddedImageTuft,
  addImageTuftJob,
  type ImagePlacement,
  type ImageYarn,
  planImageTuft,
  thinYarns,
  yarnGrid,
} from "../cam/tufting/imageTuftJob";
import { DEFAULTS } from "../cam/types";
import {
  colourToGrey,
  type DecodedColourImage,
  decodeImageFileColour,
  registerGrey,
} from "../core/imageManager";
import { formatLength, parseLength } from "../core/units";
import { t, tPlural } from "../i18n";
import { type CADDocument, stockBox } from "../model/document";
import { registerModal } from "./modal";
import { toast } from "./toast";

export interface ImageTuftDialogOptions {
  doc: CADDocument;
  /** The host's undo checkpoint, taken just before anything is added. */
  pushHistory?: () => void;
  onDone?: (added: AddedImageTuft) => void;
}

/** What a colour group becomes: its own yarn, no yarn, or the yarn of another group. */
type GroupUse = "own" | "skip" | number;

interface GroupRow {
  name: string;
  color: string;
  use: GroupUse;
}

/** An `<option>`, built rather than `new Option()`, which not every DOM has. */
function opt(text: string, value: string): HTMLOptionElement {
  const o = document.createElement("option");
  o.textContent = text;
  o.value = value;
  return o;
}

const MIN_COLOURS = 2;
const MAX_COLOURS = 8;

/**
 * The yarns the rows describe. A group set to "same yarn as" another follows
 * that group to its yarn; one that ends at a skipped group (or goes round in a
 * circle) isn't tufted either.
 */
export function yarnsFromRows(rows: readonly GroupRow[]): ImageYarn[] {
  const root = (g: number): number | null => {
    const seen = new Set<number>();
    let cur = g;
    for (;;) {
      if (seen.has(cur)) return null;
      seen.add(cur);
      const use = rows[cur]?.use;
      if (use === "own") return cur;
      if (use === "skip" || use === undefined) return null;
      cur = use;
    }
  };
  const byRoot = new Map<number, number[]>();
  rows.forEach((_, g) => {
    const r = root(g);
    if (r === null) return;
    const list = byRoot.get(r) ?? [];
    list.push(g);
    byRoot.set(r, list);
  });
  return [...byRoot].map(([r, groups]) => ({ name: rows[r].name.trim() || `#${r + 1}`, color: rows[r].color, groups }));
}

export function openImageTuftDialog(opts: ImageTuftDialogOptions): void {
  const { doc, pushHistory, onDone } = opts;
  document.getElementById("image-tuft-backdrop")?.remove();
  const du = doc.displayUnit;
  const stock = stockBox(doc);

  let pic: DecodedColourImage | null = null;
  let colours = 4;
  let groups: ColourGroup[] = [];
  let map: LabelMap | null = null;
  let rows: GroupRow[] = [];
  let widthMM = stock.width;
  let rowSpacing: number = DEFAULTS.tuftRowSpacing;
  let smallestPatch = 2 * DEFAULTS.tuftRowSpacing;
  let grid: LabelMap | null = null;

  const backdrop = document.createElement("div");
  backdrop.id = "image-tuft-backdrop";
  backdrop.className = "tp-backdrop";
  let unregister: () => void = () => {};
  const close = (): void => {
    if (pending !== null) clearTimeout(pending);
    unregister();
    backdrop.remove();
  };
  backdrop.addEventListener("click", (e) => {
    if (e.target === backdrop) close();
  });

  const dialog = document.createElement("div");
  dialog.className = "tp-dialog npd-dialog image-tuft-dialog";
  dialog.style.maxWidth = "520px";
  dialog.addEventListener("click", (e) => e.stopPropagation());
  backdrop.appendChild(dialog);

  const hdr = document.createElement("div");
  hdr.className = "tp-dialog-header";
  const title = document.createElement("h3");
  title.textContent = t("imageTuft.title");
  hdr.appendChild(title);
  dialog.appendChild(hdr);

  const body = document.createElement("div");
  body.className = "tp-dialog-body";
  dialog.appendChild(body);

  const note = document.createElement("p");
  note.className = "post-settings-note";
  note.textContent = t("imageTuft.note");
  body.appendChild(note);

  // --- picture -----------------------------------------------------------
  const fileInput = document.createElement("input");
  fileInput.type = "file";
  fileInput.accept = "image/png,image/jpeg,image/webp,image/gif,image/bmp";
  fileInput.style.display = "none";
  const pickBtn = document.createElement("button");
  pickBtn.className = "btn";
  pickBtn.dataset.testid = "image-tuft-pick";
  pickBtn.textContent = t("imageTuft.choose");
  pickBtn.addEventListener("click", () => fileInput.click());
  const fileName = document.createElement("span");
  fileName.style.cssText = "font-size:12px; opacity:0.8; margin-left:8px;";
  const pickRow = document.createElement("div");
  pickRow.style.cssText = "display:flex; align-items:center; margin-bottom:10px;";
  pickRow.append(pickBtn, fileName, fileInput);
  body.appendChild(pickRow);

  const preview = document.createElement("canvas");
  preview.dataset.testid = "image-tuft-preview";
  preview.style.cssText =
    "display:none; margin:0 auto 8px; max-width:100%; max-height:240px; image-rendering:pixelated;" +
    "border:1px solid var(--border,#333); border-radius:4px; background:#888;";
  body.appendChild(preview);

  const stats = document.createElement("div");
  stats.dataset.testid = "image-tuft-stats";
  stats.style.cssText = "font-size:12px; text-align:center; margin-bottom:10px; color:var(--accent,#4fa3ff);";
  body.appendChild(stats);

  const warn = document.createElement("div");
  warn.dataset.testid = "image-tuft-thin";
  warn.style.cssText = "display:none; font-size:12px; text-align:center; margin:-4px 0 10px; color:var(--warn,#e6a23c);";
  body.appendChild(warn);

  // --- settings ----------------------------------------------------------
  const settings = document.createElement("div");
  settings.style.display = "none";
  body.appendChild(settings);

  const row = (label: string, control: HTMLElement, tip?: string): HTMLElement => {
    const wrap = document.createElement("div");
    wrap.className = "tp-field";
    wrap.style.marginBottom = "8px";
    const l = document.createElement("label");
    l.textContent = label;
    l.style.minWidth = "150px";
    wrap.append(l, control);
    if (tip) wrap.title = tip;
    settings.appendChild(wrap);
    return wrap;
  };
  const lengthInput = (mm: number, testid: string): HTMLInputElement => {
    const i = document.createElement("input");
    i.type = "text";
    i.className = "unit";
    i.style.width = "90px";
    i.value = formatLength(mm, du);
    i.dataset.testid = testid;
    return i;
  };

  const widthIn = lengthInput(widthMM, "image-tuft-width");
  const heightOut = document.createElement("span");
  heightOut.style.cssText = "font-size:12px; opacity:0.8; margin-left:8px;";
  const sizeWrap = document.createElement("div");
  sizeWrap.style.cssText = "display:flex; align-items:center;";
  sizeWrap.append(widthIn, heightOut);
  row(t("imageTuft.width", { unit: du }), sizeWrap, t("imageTuft.widthTip"));

  const colourSel = document.createElement("select");
  colourSel.dataset.testid = "image-tuft-colours";
  for (let k = MIN_COLOURS; k <= MAX_COLOURS; k++) colourSel.appendChild(opt(String(k), String(k)));
  colourSel.value = String(colours);
  row(t("imageTuft.colours"), colourSel, t("imageTuft.coloursTip"));

  const spacingIn = lengthInput(rowSpacing, "image-tuft-spacing");
  row(t("imageTuft.rowSpacing", { unit: du }), spacingIn, t("imageTuft.rowSpacingTip"));

  const patchIn = lengthInput(smallestPatch, "image-tuft-patch");
  row(t("imageTuft.smallestPatch", { unit: du }), patchIn, t("imageTuft.smallestPatchTip"));

  const yarnHead = document.createElement("div");
  yarnHead.style.cssText = "font-weight:600; font-size:12px; margin:10px 0 6px;";
  yarnHead.textContent = t("imageTuft.yarns");
  settings.appendChild(yarnHead);
  const yarnList = document.createElement("div");
  yarnList.dataset.testid = "image-tuft-yarns";
  settings.appendChild(yarnList);

  const refLabel = document.createElement("label");
  refLabel.style.cssText = "display:flex; align-items:center; gap:6px; font-size:12px; margin-top:10px;";
  const refCb = document.createElement("input");
  refCb.type = "checkbox";
  refCb.checked = true;
  refLabel.append(refCb, document.createTextNode(t("imageTuft.keepPicture")));
  refLabel.title = t("imageTuft.keepPictureTip");
  settings.appendChild(refLabel);

  // --- the job ----------------------------------------------------------
  const placement = (): ImagePlacement | null => {
    if (!pic) return null;
    return { x: stock.x, y: stock.y, widthMM, heightMM: (widthMM * pic.height) / pic.width };
  };

  const repaint = (): void => {
    const place = placement();
    if (!pic || !map || !place) return;
    const yarns = yarnsFromRows(rows);
    grid = yarnGrid(map, yarns, groups.length, place, { rowSpacing, smallestPatchMM: smallestPatch });
    preview.width = grid.width;
    preview.height = grid.height;
    preview.style.display = "block";
    const ctx = preview.getContext("2d");
    if (ctx) {
      const img = ctx.createImageData(grid.width, grid.height);
      const cols = yarns.map((y) => {
        const n = Number.parseInt(y.color.slice(1), 16);
        return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
      });
      for (let i = 0; i < grid.labels.length; i++) {
        const c = cols[grid.labels[i]];
        const x = i % grid.width;
        const y = (i - x) / grid.width;
        // Bare cloth: a faint check, so it can't be mistaken for a pale yarn.
        const bare = ((x >> 2) + (y >> 2)) % 2 === 0 ? 70 : 90;
        img.data[i * 4] = c ? c[0] : bare;
        img.data[i * 4 + 1] = c ? c[1] : bare;
        img.data[i * 4 + 2] = c ? c[2] : bare;
        img.data[i * 4 + 3] = 255;
      }
      ctx.putImageData(img, 0, 0);
    }
    heightOut.textContent = `× ${formatLength(place.heightMM, du)} ${du}`;
    stats.textContent = tPlural("imageTuft.stats", yarns.length, {
      w: formatLength(place.widthMM, du),
      h: formatLength(place.heightMM, du),
      unit: du,
    });
    const thin = thinYarns(
      grid,
      yarns,
      groups.map((g) => g.share),
    );
    warn.textContent = thin.length > 0 ? t("imageTuft.tooThin", { names: thin.map((y) => y.name).join(", ") }) : "";
    warn.style.display = thin.length > 0 ? "" : "none";
    create.disabled = yarns.length === 0;
  };

  let pending: ReturnType<typeof setTimeout> | null = null;
  const schedule = (): void => {
    if (pending !== null) clearTimeout(pending);
    pending = setTimeout(() => {
      pending = null;
      repaint();
    }, 120);
  };

  const buildRows = (): void => {
    yarnList.innerHTML = "";
    groups.forEach((g, i) => {
      const r = rows[i];
      const line = document.createElement("div");
      line.className = "image-tuft-yarn";
      line.style.cssText = "display:flex; align-items:center; gap:6px; margin-bottom:6px;";
      const num = document.createElement("span");
      num.style.cssText = "min-width:18px; font-size:12px; opacity:0.7;";
      num.textContent = `${i + 1}`;
      // The colour the picture has, beside the yarn it will be.
      const found = document.createElement("span");
      found.title = t("imageTuft.foundColour");
      found.style.cssText = `width:16px; height:16px; border-radius:3px; border:1px solid var(--border,#555); background:${
        g.transparent ? "repeating-conic-gradient(#999 0 25%, #ddd 0 50%) 0 0/8px 8px" : g.hex
      };`;
      const colour = document.createElement("input");
      colour.type = "color";
      colour.value = r.color;
      colour.title = t("imageTuft.yarnColour");
      colour.style.cssText = "width:32px; height:22px; padding:0; border:none; background:none;";
      colour.addEventListener("input", () => {
        r.color = colour.value;
        schedule();
      });
      const name = document.createElement("input");
      name.type = "text";
      name.value = r.name;
      name.style.cssText = "flex:1; min-width:80px;";
      name.addEventListener("input", () => {
        r.name = name.value;
      });
      const use = document.createElement("select");
      use.appendChild(opt(t("imageTuft.useOwn"), "own"));
      use.appendChild(opt(t("imageTuft.useSkip"), "skip"));
      groups.forEach((_, j) => {
        if (j !== i) use.appendChild(opt(t("imageTuft.useSame", { n: String(j + 1) }), String(j)));
      });
      use.value = typeof r.use === "number" ? String(r.use) : r.use;
      const sync = (): void => {
        const own = r.use === "own";
        colour.disabled = !own;
        name.disabled = !own;
        line.style.opacity = r.use === "skip" ? "0.55" : "1";
      };
      use.addEventListener("change", () => {
        r.use = use.value === "own" || use.value === "skip" ? use.value : Number(use.value);
        sync();
        schedule();
      });
      sync();
      const share = document.createElement("span");
      share.style.cssText = "min-width:38px; text-align:right; font-size:11px; opacity:0.7;";
      share.textContent = `${(g.share * 100).toFixed(g.share < 0.1 ? 1 : 0)}%`;
      line.append(num, found, colour, name, use, share);
      yarnList.appendChild(line);
    });
  };

  const regroup = (): void => {
    if (!pic) return;
    ({ groups, map } = groupColours({ width: pic.width, height: pic.height, data: pic.rgba }, colours));
    let n = 0;
    rows = groups.map((g) => ({
      name: g.transparent ? t("imageTuft.seeThrough") : t("imageTuft.yarnName", { n: String(++n) }),
      color: g.transparent ? "#ffffff" : g.hex,
      // A see-through background is bare cloth until someone says otherwise.
      use: g.transparent ? "skip" : "own",
    }));
    buildRows();
    repaint();
  };

  fileInput.addEventListener("change", async () => {
    const file = fileInput.files?.[0];
    if (!file) return;
    try {
      pic = await decodeImageFileColour(file);
    } catch {
      toast(t("imageTuft.cantRead"), 4000);
      return;
    }
    fileName.textContent = file.name;
    // The picture fits the frame, as large as it can, keeping its shape.
    widthMM = Math.min(stock.width, (stock.height * pic.width) / pic.height);
    widthIn.value = formatLength(widthMM, du);
    settings.style.display = "";
    regroup();
  });

  const readLength = (el: HTMLInputElement, min: number, apply: (mm: number) => void): void => {
    const v = parseLength(el.value, du);
    const ok = v !== null && v >= min;
    el.style.outline = ok ? "" : "2px solid var(--danger,#e05555)";
    if (ok) {
      apply(v);
      schedule();
    }
  };
  widthIn.addEventListener("change", () => readLength(widthIn, 10, (v) => (widthMM = v)));
  spacingIn.addEventListener("change", () => readLength(spacingIn, 0.5, (v) => (rowSpacing = v)));
  patchIn.addEventListener("change", () => readLength(patchIn, 0, (v) => (smallestPatch = v)));
  colourSel.addEventListener("change", () => {
    colours = Number(colourSel.value);
    regroup();
  });

  // --- footer -------------------------------------------------------------
  const ftr = document.createElement("div");
  ftr.className = "tp-dialog-footer";
  const cancel = document.createElement("button");
  cancel.className = "btn";
  cancel.textContent = t("common.cancel");
  cancel.addEventListener("click", close);
  const create = document.createElement("button");
  create.className = "btn tp-apply-btn";
  create.dataset.testid = "image-tuft-create";
  create.textContent = t("imageTuft.create");
  create.disabled = true;
  create.addEventListener("click", () => {
    if (pending !== null) {
      clearTimeout(pending);
      pending = null;
      repaint();
    }
    const place = placement();
    if (!pic || !grid || !place) return;
    const yarns = yarnsFromRows(rows);
    const planned = planImageTuft(grid, yarns, place);
    if (planned.length === 0) {
      toast(t("imageTuft.nothing"), 4000);
      return;
    }
    pushHistory?.();
    const reference = refCb.checked
      ? {
          imageId: registerGrey(pic.name, pic.width, pic.height, colourToGrey(pic)),
          name: t("imageTuft.pictureLayer"),
          place,
        }
      : undefined;
    const added = addImageTuftJob(doc, planned, { rowSpacing }, reference);
    close();
    onDone?.(added);
    toast(tPlural("imageTuft.created", added.ops.length), 5000);
  });
  ftr.append(cancel, create);
  dialog.appendChild(ftr);

  unregister = registerModal(backdrop, close);
  document.body.appendChild(backdrop);
}
