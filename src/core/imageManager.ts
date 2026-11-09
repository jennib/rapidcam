/**
 * Image manager: a registry of raster images used by image entities, keyed by a
 * content-hash id (`img-XXXXXXXX`). Mirrors the font manager — load from a file
 * picker, embed into a .rcam file, register an embedded one back on load.
 *
 * What's stored is a **downscaled greyscale** buffer, not the original colour
 * bytes. A laser engraves greyscale, so colour carries no machining information;
 * greyscale also lets file-load stay synchronous (no async image decode — the
 * decode happens only at import time, which is browser-only anyway) and keeps the
 * embedded payload small (one byte per pixel, capped resolution). The canvas
 * renders the greyscale and the path generator consumes it directly.
 */

import type { RasterGrid } from "../cam/rasterEngrave";
import { newBoxAccumulator, boxAccumulate, boxMeanBytes } from "./resample";

/** Longest-edge pixel cap applied on import. Engrave resolution is bounded by the
 *  dot pitch, so a photo larger than this carries no usable extra detail — and it
 *  keeps the embedded buffer (and the .rcam file) from ballooning. */
export const MAX_IMAGE_EDGE = 1000;

/**
 * What marks a buffer as a HEIGHT MAP rather than a picture.
 *
 * The distinction is not cosmetic: every tone control in the raster path (gamma,
 * the white threshold, linear-light tone) exists to make a photograph read well,
 * and each one is a geometry error on a buffer whose bytes are already lengths.
 * {@link ../cam/reliefEncoding} is the single place that acts on this; nothing
 * else should branch on it.
 */
export interface HeightfieldMeta {
  /**
   * The model's full height range, mm — the carve depth at true scale.
   *
   * Only the RANGE is kept, not `zMin`/`zMax`: a relief hangs the model's top at
   * the stock surface and cuts downward, so where the model sat in its own
   * coordinate system has no machining meaning, and storing a number nothing
   * reads is how copies start disagreeing.
   */
  zRangeMM: number;
}

export interface ImageEntry {
  id: string;
  name: string;
  /** Pixel dims of the stored (possibly downscaled) greyscale buffer. */
  width: number;
  height: number;
  /** Greyscale, row-major, row 0 = top. 0 = black, 255 = white. length = w*h. */
  gray: Uint8Array;
  /** Set when the bytes are a height map (an imported STL), not a picture. */
  heightfield?: HeightfieldMeta;
  /** Cached 0..1 float view for the path generator (built lazily). */
  grayF?: Float32Array;
  /**
   * Cached base64 of {@link gray} for embedding in a .rcam (built lazily).
   *
   * Safe to hold forever because an entry's pixels never change: `register`
   * derives the id by hashing every byte and refuses to overwrite an existing
   * id, and the one tone edit in this file ({@link adjustGrey}) returns a NEW
   * array that registers under a new id. Same entry, same bytes, always.
   *
   * It is worth holding because the encode is ~30ms per megapixel of main
   * thread and the callers are not rare: autosave serializes the whole document
   * every 2s after any change (io/projectManager `scheduleAutosave`), on top of
   * the draft write, share links, thumbnails and the worker channels. A
   * 2000x2000 relief measured 159ms per `serializeDoc` before this.
   */
  b64?: string;
  /** Cached canvas for drawing (built lazily, browser only). */
  canvas?: HTMLCanvasElement;
}

const IMAGES = new Map<string, ImageEntry>();

export function getImageEntry(id: string): ImageEntry | null {
  return IMAGES.get(id) ?? null;
}

/** Whether an image id resolves to loaded pixels (else it engraves nothing). */
export function isImageResolvable(id: string): boolean {
  return IMAGES.has(id);
}

/** The greyscale grid (values 0..1, row 0 = top) for the path generator, or null. */
export function getImageGrid(id: string): RasterGrid | null {
  const e = IMAGES.get(id);
  if (!e) return null;
  if (!e.grayF) {
    const f = new Float32Array(e.gray.length);
    for (let i = 0; i < e.gray.length; i++) f[i] = e.gray[i] / 255;
    e.grayF = f;
  }
  return { width: e.width, height: e.height, data: e.grayF };
}

/**
 * A canvas of the greyscale image, for drawing on the 2D view. Built and cached
 * on first use; browser only. Returns null if the id isn't loaded.
 */
export function getImageCanvas(id: string): HTMLCanvasElement | null {
  const e = IMAGES.get(id);
  if (!e) return null;
  if (!e.canvas) {
    const cv = document.createElement("canvas");
    cv.width = e.width;
    cv.height = e.height;
    const ctx = cv.getContext("2d")!;
    const img = ctx.createImageData(e.width, e.height);
    for (let i = 0; i < e.width * e.height; i++) {
      const g = e.gray[i];
      img.data[i * 4] = g;
      img.data[i * 4 + 1] = g;
      img.data[i * 4 + 2] = g;
      img.data[i * 4 + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
    e.canvas = cv;
  }
  return e.canvas;
}

/** FNV-1a 32-bit hash of the bytes (plus any salt), hex — stable content id. */
function hashBytes(bytes: Uint8Array, salt = ""): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < salt.length; i++) {
    h ^= salt.charCodeAt(i) & 0xff;
    h = Math.imul(h, 0x01000193);
  }
  for (let i = 0; i < bytes.length; i++) {
    h ^= bytes[i];
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

/** Rec.601 luma of an RGBA ImageData → a row-major greyscale Uint8 (row 0 = top). */
function toGreyscale(rgba: Uint8ClampedArray, w: number, h: number): Uint8Array {
  const gray = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const r = rgba[i * 4],
      g = rgba[i * 4 + 1],
      b = rgba[i * 4 + 2],
      a = rgba[i * 4 + 3];
    const lum = 0.299 * r + 0.587 * g + 0.114 * b;
    // Treat transparency as white (no burn) so a cut-out PNG engraves only its subject.
    gray[i] = Math.round(a === 255 ? lum : lum * (a / 255) + 255 * (1 - a / 255));
  }
  return gray;
}

/**
 * Register a greyscale buffer, returning its content id (deduped).
 *
 * A heightfield's depth range is part of its identity, not just its pixels. The
 * encoding is RELATIVE to the model's own Z range, so the same STL imported at
 * 1× and at 2× produces byte-identical buffers that mean different depths —
 * hashing the pixels alone would dedup them together and silently hand the second
 * import the first one's carve depth. Salting the hash keeps them distinct.
 */
function register(
  name: string,
  width: number,
  height: number,
  gray: Uint8Array,
  heightfield?: HeightfieldMeta,
): string {
  const id = `img-${hashBytes(gray, heightfield ? `z${heightfield.zRangeMM}` : "")}`;
  if (!IMAGES.has(id)) {
    const entry: ImageEntry = { id, name, width, height, gray };
    if (heightfield) entry.heightfield = heightfield;
    IMAGES.set(id, entry);
  }
  return id;
}

/** Public register — used after an import-time tone/contrast adjustment. */
export function registerGrey(
  name: string,
  width: number,
  height: number,
  gray: Uint8Array,
): string {
  return register(name, width, height, gray);
}

/**
 * Register a buffer whose bytes are HEIGHTS, not tones (an imported STL).
 *
 * The marker travels with the pixels rather than with the entity that places
 * them, because "these bytes are lengths" is a fact about the data: two entities
 * showing one imported model must not be able to disagree about it, which is
 * exactly how a rough pass and its finish pass would come to cut different
 * surfaces.
 */
export function registerHeightfield(
  name: string,
  width: number,
  height: number,
  gray: Uint8Array,
  meta: HeightfieldMeta,
): string {
  return register(name, width, height, gray, meta);
}

/** The height-map metadata for an image id, or null if it is an ordinary picture. */
export function heightfieldMeta(id: string): HeightfieldMeta | null {
  return IMAGES.get(id)?.heightfield ?? null;
}

/** Raw greyscale, decoded and downscaled but not registered — the input to an
 *  import-time adjustment (brightness/contrast) before the final buffer is baked. */
export interface DecodedImage {
  name: string;
  width: number;
  height: number;
  gray: Uint8Array;
}

/** Tone adjustment applied to a greyscale buffer at import. Both in [-100, 100],
 *  0 = no change. Baked into the stored buffer, so it feeds laser power and mill
 *  relief depth identically — nothing downstream needs to know about it. */
export interface ToneAdjust {
  brightness: number;
  contrast: number;
}

/**
 * Apply brightness/contrast to a greyscale buffer via a 256-entry LUT. Contrast
 * uses the classic pivot-at-128 factor; brightness is an additive offset. Returns
 * a new buffer (the input is left untouched so a preview can re-derive from it).
 * A no-op adjustment returns a copy unchanged.
 */
export function adjustGrey(gray: Uint8Array, adj: ToneAdjust): Uint8Array {
  const b = (Math.max(-100, Math.min(100, adj.brightness)) / 100) * 127;
  const c = (Math.max(-100, Math.min(100, adj.contrast)) / 100) * 255;
  const f = (259 * (c + 255)) / (255 * (259 - c));
  const lut = new Uint8Array(256);
  for (let v = 0; v < 256; v++) {
    const nv = f * (v - 128) + 128 + b;
    lut[v] = nv < 0 ? 0 : nv > 255 ? 255 : Math.round(nv);
  }
  const out = new Uint8Array(gray.length);
  for (let i = 0; i < gray.length; i++) out[i] = lut[gray[i]];
  return out;
}

/**
 * Longest edge of one decode tile, in source pixels.
 *
 * The source is read a tile at a time rather than in one go because a large photo
 * cannot be held at full size: a 24MP image is a ~96MB backing store plus another
 * ~96MB for the `ImageData` copy, and Safari refuses to back a canvas past roughly
 * 16.7M pixels at all — silently handing back blanks rather than throwing. At 2048
 * a tile is ~4.2M pixels (~17MB), comfortable everywhere, and even a 24MP source
 * is only six tiles.
 */
const DECODE_TILE = 2048;

/**
 * Decode + downscale a picked file to raw greyscale without registering it, so
 * the caller can offer an import-time adjustment before baking the final buffer.
 *
 * The downscale is a **box average we perform ourselves**, not a scaled
 * `drawImage`. Canvas scaling obeys `imageSmoothingQuality`, which defaults to
 * `"low"` — bilinear, a 2×2 neighbourhood — so reducing a 6000px photo to 1000px
 * reads about four source pixels in every thirty-six and discards the rest. That
 * aliases exactly the fine detail an engrave or relief carve is meant to
 * reproduce, and because the filter is implementation-defined the same file could
 * yield a different toolpath in a different browser. Blitting each tile 1:1 puts
 * no filter in the path at all, and {@link boxAccumulate} then averages every
 * source pixel into its output cell.
 */
export async function decodeImageFile(file: File): Promise<DecodedImage> {
  const bitmap = await createImageBitmap(file);
  try {
    const sw = bitmap.width;
    const sh = bitmap.height;
    const scale = Math.min(1, MAX_IMAGE_EDGE / Math.max(sw, sh));
    const w = Math.max(1, Math.round(sw * scale));
    const h = Math.max(1, Math.round(sh * scale));
    const acc = newBoxAccumulator(sw, sh, w, h);
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
    for (let ty = 0; ty < sh; ty += DECODE_TILE) {
      const th = Math.min(DECODE_TILE, sh - ty);
      for (let tx = 0; tx < sw; tx += DECODE_TILE) {
        const tw = Math.min(DECODE_TILE, sw - tx);
        if (canvas.width !== tw || canvas.height !== th) {
          canvas.width = tw; // Resizing also clears; only clear explicitly when it doesn't.
          canvas.height = th;
        } else {
          // Transparent pixels of this tile must not composite over the last one.
          ctx.clearRect(0, 0, tw, th);
        }
        ctx.drawImage(bitmap, tx, ty, tw, th, 0, 0, tw, th); // 1:1 — no scaling, no filter.
        const rgba = ctx.getImageData(0, 0, tw, th).data;
        boxAccumulate(acc, toGreyscale(rgba, tw, th), { x: tx, y: ty, w: tw, h: th });
      }
    }
    return {
      name: file.name.replace(/\.[^.]+$/, ""),
      width: w,
      height: h,
      gray: boxMeanBytes(acc),
    };
  } finally {
    bitmap.close?.();
  }
}

/** A picture decoded in colour: RGBA bytes, row 0 = top. Never registered. */
export interface DecodedColourImage {
  name: string;
  width: number;
  height: number;
  rgba: Uint8ClampedArray;
}

/**
 * Decode + downscale a picked file keeping its COLOUR, for the one job that
 * needs it (cam/tufting: a yarn per colour). Everything else stores greyscale,
 * and this result is not stored at all.
 *
 * Same tiles and the same box average as {@link decodeImageFile}, per channel.
 * Colour is averaged premultiplied by alpha, so the hidden colour of a
 * see-through pixel (often black) doesn't bleed into the opaque edge next to it.
 */
export async function decodeImageFileColour(file: File): Promise<DecodedColourImage> {
  const bitmap = await createImageBitmap(file);
  try {
    const sw = bitmap.width;
    const sh = bitmap.height;
    const scale = Math.min(1, MAX_IMAGE_EDGE / Math.max(sw, sh));
    const w = Math.max(1, Math.round(sw * scale));
    const h = Math.max(1, Math.round(sh * scale));
    const acc = [0, 1, 2, 3].map(() => newBoxAccumulator(sw, sh, w, h));
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
    for (let ty = 0; ty < sh; ty += DECODE_TILE) {
      const th = Math.min(DECODE_TILE, sh - ty);
      for (let tx = 0; tx < sw; tx += DECODE_TILE) {
        const tw = Math.min(DECODE_TILE, sw - tx);
        if (canvas.width !== tw || canvas.height !== th) {
          canvas.width = tw;
          canvas.height = th;
        } else {
          ctx.clearRect(0, 0, tw, th);
        }
        ctx.drawImage(bitmap, tx, ty, tw, th, 0, 0, tw, th);
        const px = ctx.getImageData(0, 0, tw, th).data;
        const n = tw * th;
        const chan = [0, 1, 2, 3].map(() => new Float32Array(n));
        for (let i = 0; i < n; i++) {
          const a = px[i * 4 + 3];
          chan[0][i] = px[i * 4] * a;
          chan[1][i] = px[i * 4 + 1] * a;
          chan[2][i] = px[i * 4 + 2] * a;
          chan[3][i] = a;
        }
        const rect = { x: tx, y: ty, w: tw, h: th };
        for (let c = 0; c < 4; c++) boxAccumulate(acc[c], chan[c], rect);
      }
    }
    const rgba = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h; i++) {
      const cnt = acc[3].cnt[i] || 1;
      const aSum = acc[3].sum[i];
      for (let c = 0; c < 3; c++) rgba[i * 4 + c] = aSum > 0 ? acc[c].sum[i] / aSum : 0;
      rgba[i * 4 + 3] = aSum / cnt;
    }
    return { name: file.name.replace(/\.[^.]+$/, ""), width: w, height: h, rgba };
  } finally {
    bitmap.close?.();
  }
}

/** Greyscale of a colour picture as {@link decodeImageFile} would have stored it. */
export function colourToGrey(img: DecodedColourImage): Uint8Array {
  return toGreyscale(img.rgba, img.width, img.height);
}

/** An embedded image as it appears in a .rcam file (base64 greyscale buffer). */
export interface EmbeddedImage {
  id: string;
  name: string;
  width: number;
  height: number;
  /** Base64-encoded greyscale bytes (row-major, row 0 = top). */
  data: string;
  /**
   * Present when the bytes are a height map: the model's height range in mm.
   *
   * Without this a reopened STL project reads as a photograph — the white
   * threshold alone would flatten the top 4% of the model's height range, ~1 mm
   * on a 25 mm model, with no error anywhere.
   */
  zRangeMM?: number;
}

/** Collect the embedded form of the given image ids, skipping any not loaded. */
export function collectEmbeddedImages(ids: Iterable<string>): EmbeddedImage[] {
  const out: EmbeddedImage[] = [];
  const seen = new Set<string>();
  for (const id of ids) {
    if (seen.has(id)) continue;
    seen.add(id);
    const e = IMAGES.get(id);
    if (!e) continue;
    e.b64 ??= bytesToBase64(e.gray);
    const emb: EmbeddedImage = {
      id: e.id,
      name: e.name,
      width: e.width,
      height: e.height,
      data: e.b64,
    };
    if (e.heightfield) emb.zRangeMM = e.heightfield.zRangeMM;
    out.push(emb);
  }
  return out;
}

/** Register an embedded image (from a loaded .rcam file) into the registry. Sync. */
export function registerEmbeddedImage(img: EmbeddedImage): void {
  if (IMAGES.has(img.id)) return;
  const gray = base64ToBytes(img.data);
  if (gray.length < img.width * img.height) {
    console.warn(`[images] embedded image "${img.name}" (${img.id}) has too few bytes — skipped.`);
    return;
  }
  const entry: ImageEntry = {
    id: img.id,
    name: img.name,
    width: img.width,
    height: img.height,
    gray,
  };
  if (typeof img.zRangeMM === "number" && img.zRangeMM > 0)
    entry.heightfield = { zRangeMM: img.zRangeMM };
  IMAGES.set(img.id, entry);
}

function bytesToBase64(bytes: Uint8Array): string {
  let bin = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK)
    bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  return btoa(bin);
}

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}
