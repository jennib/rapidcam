/**
 * Font manager: loads opentype.js fonts and provides a registry keyed by id.
 * Bundled fonts are loaded from /fonts/*.woff at startup (WOFF v1; WOFF2
 * requires a separate Brotli decoder not included here).
 * Users can also load any TTF/OTF/WOFF from a local file picker.
 */

import * as opentypeModule from "opentype.js";
import type { Font, Glyph, Path } from "opentype.js";
import type { Vec2 } from "./vec2";

// Vite resolves opentype.js to its ESM build (named exports); Node (tsx — the
// headless CLI/MCP path) resolves the CJS build, whose exports land on
// `default`. Normalize so both see the same namespace.
const opentype: typeof opentypeModule =
  (opentypeModule as { default?: typeof opentypeModule }).default ?? opentypeModule;

export type { Font };

export type FontFormat = "ttf" | "otf" | "woff";

export interface FontEntry {
  id: string;
  name: string;
  font: Font;
  /** Raw font bytes, kept so the font can be embedded in a .rcam file. */
  data: ArrayBuffer;
  format: FontFormat;
  /** True for fonts shipped with the app (resolvable by id, never embedded). */
  bundled: boolean;
  /** Whether the font's license (OS/2 fsType) permits embedding it in a file. */
  embeddable: boolean;
  /**
   * Cached base64 of {@link data} for embedding in a .rcam (built lazily).
   *
   * An entry's bytes never change — all three registration paths guard on
   * `FONTS.has` before setting, and nothing writes `data` after — so this needs
   * no invalidation. Mirrors the same cache on an image entry in
   * core/imageManager, and exists for the same caller: autosave re-serializes
   * the whole document every 2s after any change.
   */
  b64?: string;
}

const FONTS = new Map<string, FontEntry>();

export const BUNDLED: { id: string; name: string; url: string }[] = [
  { id: "roboto-regular", name: "Roboto Regular", url: "/fonts/roboto-regular.woff" },
  { id: "roboto-bold", name: "Roboto Bold", url: "/fonts/roboto-bold.woff" },
];

const BUNDLED_IDS = new Set(BUNDLED.map((b) => b.id));

/** Whether a font id refers to a bundled (always-available) font. */
export function isBundledFont(id: string): boolean {
  return BUNDLED_IDS.has(id);
}

/**
 * Whether a fontId can be resolved to glyphs: it's registered, or it's a bundled
 * font that ships with the app. Bundled ids count as resolvable even before their
 * async startup load finishes, so freshly loaded documents don't raise spurious
 * "missing font" warnings. A genuinely absent font (unembedded + non-bundled)
 * returns false — its text will render as a placeholder and produce no toolpath.
 */
export function isFontResolvable(id: string): boolean {
  return BUNDLED_IDS.has(id) || FONTS.has(id);
}

export function getFont(id: string): Font | null {
  return FONTS.get(id)?.font ?? null;
}

/**
 * The whole registry entry, not just its parsed `font` — the counterpart of
 * `getImageEntry` in core/imageManager, which this module was missing.
 */
export function getFontEntry(id: string): FontEntry | null {
  return FONTS.get(id) ?? null;
}

export function listFonts(): { id: string; name: string }[] {
  return [...FONTS.values()].map((e) => ({ id: e.id, name: e.name }));
}

export function defaultFontId(): string {
  const first = FONTS.keys().next();
  return first.done ? "" : first.value;
}

async function parseFont(buf: ArrayBuffer): Promise<Font> {
  return opentype.parse(buf);
}

/**
 * Whether `font.getPath` has already been seen to throw. opentype.js applies
 * OpenType feature substitutions when it maps a string to glyphs and throws
 * outright on lookup formats it doesn't implement ("substitutionType : 62
 * lookupType: 6"). Remembering the first failure keeps the renderer from paying
 * for a thrown exception on every frame of every subsequent draw.
 */
const NATIVE_SHAPING_FAILED = new WeakSet<Font>();

/**
 * Compose a run of text glyph by glyph, bypassing opentype.js's shaping engine:
 * each glyph placed at the running pen position, advanced by its own width and
 * the kerning pair with the glyph before it.
 */
function composeGlyphs(font: Font, text: string, sizeMM: number): Path {
  const scale = sizeMM / font.unitsPerEm;
  const path = new opentype.Path();
  let x = 0;
  let prev: Glyph | null = null;
  // Iterate code points rather than UTF-16 units, so an astral character is one
  // glyph lookup instead of two broken halves.
  for (const ch of text) {
    const glyph = font.charToGlyph(ch);
    if (prev) x += font.getKerningValue(prev, glyph) * scale;
    path.extend(glyph.getPath(x, 0, sizeMM));
    x += (glyph.advanceWidth ?? 0) * scale;
    prev = glyph;
  }
  return path;
}

/**
 * Glyph outlines for `text` at `sizeMM`, in opentype's y-down path space, or
 * null if this font can't produce them at all.
 *
 * Roughly one Google family in eight — Roboto among them — makes `font.getPath`
 * throw on a substitution-lookup format opentype.js doesn't implement. That
 * throw would otherwise land in the canvas render loop and in G-code generation,
 * so this falls back to composing the run by hand.
 *
 * Where both paths work the output is byte-identical, so the fallback gives up
 * nothing for Latin text; what it doesn't do is ligature and contextual
 * substitution — on fonts that would have thrown before reaching them anyway.
 */
export function textPath(font: Font, text: string, sizeMM: number): Path | null {
  if (!NATIVE_SHAPING_FAILED.has(font)) {
    try {
      return font.getPath(text, 0, 0, sizeMM);
    } catch {
      NATIVE_SHAPING_FAILED.add(font);
    }
  }
  try {
    return composeGlyphs(font, text, sizeMM);
  } catch (e) {
    console.warn("[fonts] could not lay out text with this font:", (e as Error).message);
    return null;
  }
}

/**
 * The same outlines as {@link textPath}, as SVG path data ready for a `Path2D`
 * — every sub-path explicitly closed.
 *
 * Two opentype.js behaviours meet badly here and this is where they are pulled
 * apart. A TrueType glyph carries no `Z`: its contours come back as an explicit
 * line home to the start point. `toPathData`'s optimizer then deletes a final
 * `L` that lands on the sub-path start, because it assumes a `Z` will close the
 * shape — and with no `Z` in the path, nothing does. The optimizer only looks
 * at the LAST command, so exactly one contour per run lost its closing edge:
 * the counter of the P in "SHOP" rendered with its top open.
 *
 * `optimize: false` keeps the line home; the `Z` gives the two ends a mitred
 * join instead of two butt caps meeting at a corner. Note `flipY` — passing a
 * bare number means `{decimalPlaces, flipY: false}` inside opentype, but an
 * options OBJECT defaults it to TRUE and would render every glyph upside down.
 */
export function textPathData(font: Font, text: string, sizeMM: number): string | null {
  const path = textPath(font, text, sizeMM);
  if (!path || path.commands.length === 0) return null;
  const closed = new opentype.Path();
  for (const cmd of path.commands) {
    if (cmd.type === "M" && closed.commands.length > 0) closed.commands.push({ type: "Z" });
    closed.commands.push(cmd);
  }
  if (closed.commands[closed.commands.length - 1].type !== "Z") {
    closed.commands.push({ type: "Z" });
  }
  // opentype.js 2.x takes an options object; @types/opentype.js still describes
  // the 1.x signature (a bare number), so the call is typed here.
  const toPathData = closed.toPathData as unknown as (o: {
    decimalPlaces: number;
    optimize: boolean;
    flipY: boolean;
  }) => string;
  return toPathData.call(closed, { decimalPlaces: 2, optimize: false, flipY: false });
}

/** Whether a font can produce outlines at all — the gate for accepting a new one. */
export function canRenderText(font: Font): boolean {
  const p = textPath(font, "Ag1", 10);
  return !!p && p.commands.length > 0;
}

/** Ink-extent cache: measuring runs per pointer-move for every text entity. */
const INK_CACHE = new Map<string, { min: Vec2; max: Vec2 } | null>();
const INK_CACHE_MAX = 512;

/**
 * Ink extents of `text` rendered at `sizeMM`, in the text's local frame:
 * origin at the baseline-left insertion point, x along the reading direction,
 * y up (opentype's y-down path space is flipped here). This is exactly the box
 * the renderer's glyph outlines occupy, so hit-testing against it matches what
 * the user sees. Returns null when the font isn't loaded or the string has no
 * ink (e.g. only spaces) — callers fall back to an estimate.
 */
/** How a multi-line block lines its rows up. */
export type TextAlign = "left" | "center" | "right";

/**
 * Default line spacing, as a multiple of the text's own size.
 *
 * A multiple of `sizeMM` rather than the font's own ascender/descender metrics:
 * those differ per family, so the same document would re-flow on a font change,
 * and a user typing 1.5 means "one and a half times the size I asked for".
 * LightBurn and Vectric both present it this way. 1.2 is the usual default
 * leading and matches CSS `normal` closely enough that pasted copy looks right.
 */
export const DEFAULT_LINE_SPACING = 1.2;

/**
 * Advance width of one line in mm — the typographic width, INCLUDING side
 * bearings and trailing spaces.
 *
 * Alignment uses this rather than the ink box because that is what every text
 * engine does: centring on ink makes a line ending in a comma sit visibly
 * off-centre from the one above it.
 */
export function textAdvance(font: Font, text: string, sizeMM: number): number {
  if (!text) return 0;
  try {
    return font.getAdvanceWidth(text, sizeMM);
  } catch {
    // Same failure mode textPath guards: some families throw in opentype's
    // shaping. Sum the glyph advances by hand rather than report zero, which
    // would stack every line on the same left edge.
    const scale = sizeMM / font.unitsPerEm;
    let w = 0;
    for (const ch of text) w += (font.charToGlyph(ch).advanceWidth ?? 0) * scale;
    return w;
  }
}

/** One line of a text block and where it sits in the block's local frame. */
export interface TextLineLayout {
  text: string;
  /** Local x offset, from alignment. */
  dx: number;
  /** Local y offset, Y-UP: line 0 is 0 and later lines are negative. */
  dy: number;
}

/**
 * Lay a text block out into lines — THE SEAM.
 *
 * Three things draw text and they must agree: the canvas renderer, the ink box
 * that hit-testing and the selection frame use, and `textToContours`, which is
 * what actually gets CUT. Each had its own call to `textPath`. Laying out in
 * any one of them is how you get text that previews centred and cuts
 * left-aligned.
 *
 * Origin is the baseline-left of line 0 for `left`, its baseline-CENTRE for
 * `center` and baseline-right for `right` — so an existing single left-aligned
 * line, which is every text entity written before this, is unchanged: one line,
 * dx 0, dy 0.
 *
 * Returns an empty array for empty text, and never a line for a font that could
 * not be resolved — callers already handle "no font, nothing to draw".
 */
export function layoutTextLines(
  fontId: string,
  text: string,
  sizeMM: number,
  align: TextAlign = "left",
  lineSpacing: number = DEFAULT_LINE_SPACING,
): TextLineLayout[] {
  if (!text) return [];
  const font = getFont(fontId);
  const rows = text.split("\n");
  return rows.map((line, i) => {
    let dx = 0;
    if (align !== "left" && font) {
      const w = textAdvance(font, line, sizeMM);
      dx = align === "center" ? -w / 2 : -w;
    }
    // `i === 0 ? 0` avoids a -0 on the first row: harmless arithmetically,
    // but it leaks into snapshots and assertions as a different value.
    return { text: line, dx, dy: i === 0 ? 0 : -i * lineSpacing * sizeMM };
  });
}

export function getTextInkBox(
  fontId: string,
  text: string,
  sizeMM: number,
  align: TextAlign = "left",
  lineSpacing: number = DEFAULT_LINE_SPACING,
): { min: Vec2; max: Vec2 } | null {
  const key = `${align}:${lineSpacing}:${fontId}\u0000${sizeMM}\u0000${text}`;
  const hit = INK_CACHE.get(key);
  if (hit !== undefined) return hit ? { min: { ...hit.min }, max: { ...hit.max } } : null;

  const font = getFont(fontId);
  let box: { min: Vec2; max: Vec2 } | null = null;
  if (font) {
    // The union of every LINE's ink, each shifted to where the shared layout
    // puts it, so the selection frame and the hit-test cover the whole block
    // rather than only its first row.
    for (const line of layoutTextLines(fontId, text, sizeMM, align, lineSpacing)) {
      const path = textPath(font, line.text, sizeMM);
      if (!path || path.commands.length === 0) continue; // a blank line has no ink
      const bb = path.getBoundingBox();
      const lb = {
        min: { x: bb.x1 + line.dx, y: -bb.y2 + line.dy },
        max: { x: bb.x2 + line.dx, y: -bb.y1 + line.dy },
      };
      box = box
        ? {
            min: { x: Math.min(box.min.x, lb.min.x), y: Math.min(box.min.y, lb.min.y) },
            max: { x: Math.max(box.max.x, lb.max.x), y: Math.max(box.max.y, lb.max.y) },
          }
        : lb;
    }
  }
  if (INK_CACHE.size >= INK_CACHE_MAX) INK_CACHE.clear();
  // Don't cache misses for unloaded fonts — the async load may finish later.
  if (font) INK_CACHE.set(key, box ? { min: { ...box.min }, max: { ...box.max } } : null);
  return box;
}

/**
 * WOFF2 ("wOF2"), which this app cannot read: its tables are Brotli-compressed
 * and opentype.js ships no decoder. Deliberately NOT a {@link FontFormat} — that
 * union is persisted in .rcam files and enumerated in the schema, and a format
 * that can never be registered has no business being storable. It's detected
 * only so the failure can be explained instead of surfacing as a parse error.
 */
export function isWoff2(buf: ArrayBuffer): boolean {
  const t = new Uint8Array(buf, 0, Math.min(4, buf.byteLength));
  return t[0] === 0x77 && t[1] === 0x4f && t[2] === 0x46 && t[3] === 0x32;
}

/** Detect the container format from the font's first bytes (magic number). */
function detectFormat(buf: ArrayBuffer): FontFormat {
  const tag = new Uint8Array(buf, 0, Math.min(4, buf.byteLength));
  // "wOFF"
  if (tag[0] === 0x77 && tag[1] === 0x4f && tag[2] === 0x46 && tag[3] === 0x46) return "woff";
  // "OTTO" = CFF/OpenType outlines
  if (tag[0] === 0x4f && tag[1] === 0x54 && tag[2] === 0x54 && tag[3] === 0x4f) return "otf";
  return "ttf";
}

/**
 * Whether an OS/2 `fsType` value permits embedding the font in a document.
 * Bit 1 (0x0002) is "Restricted License embedding" — the font must not be
 * embedded. The other levels (installable=0, preview&print=0x0004,
 * editable=0x0008) all permit it. A missing fsType (no OS/2 table) states no
 * restriction, so it's treated as embeddable. Exported for testing.
 */
export function fsTypeAllowsEmbedding(fsType: number | null | undefined): boolean {
  if (fsType == null) return true;
  return (fsType & 0x0002) === 0;
}

/** Read a parsed font's embedding permission from its OS/2 table. */
function fontEmbeddable(font: Font): boolean {
  const os2 = (font.tables as { os2?: { fsType?: number } } | undefined)?.os2;
  return fsTypeAllowsEmbedding(os2?.fsType);
}

/** Whether a loaded font's license permits embedding it into a .rcam file. */
export function isFontEmbeddable(id: string): boolean {
  return FONTS.get(id)?.embeddable ?? false;
}

/** FNV-1a 32-bit hash of the bytes, hex — stable content id for embedded fonts. */
function hashBytes(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let h = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) {
    h ^= bytes[i];
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

export async function loadFromUrl(id: string, name: string, url: string): Promise<void> {
  if (FONTS.has(id)) return;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Font fetch failed: ${url} (${res.status})`);
  const buf = await res.arrayBuffer();
  const font = await parseFont(buf);
  FONTS.set(id, {
    id,
    name,
    font,
    data: buf,
    format: detectFormat(buf),
    bundled: BUNDLED_IDS.has(id),
    embeddable: fontEmbeddable(font),
  });
}

/**
 * Parse font bytes and put them in the registry, wherever they came from — a
 * local file or a URL. `nameHint` is used when the font's own name table doesn't
 * give one (many repository TTFs don't fill in the field opentype.js reads).
 *
 * Throws when the bytes aren't a font this app can use, so a caller can say why
 * rather than registering something whose text would silently never cut.
 */
export async function registerFontBytes(
  buf: ArrayBuffer,
  nameHint: string,
): Promise<{ id: string; name: string; embeddable: boolean }> {
  if (isWoff2(buf)) {
    throw new Error(
      "WOFF2 fonts aren't supported (they're Brotli-compressed). Use the TTF, OTF or WOFF version.",
    );
  }
  const font = await parseFont(buf);
  if (!canRenderText(font)) {
    throw new Error("This font's outlines couldn't be read, so its text would never cut.");
  }
  const nameStr = (font.names.fullName as Record<string, string> | undefined)?.en ?? nameHint;
  const embeddable = fontEmbeddable(font);
  // Content-addressed id: same font bytes always yield the same id, so a font
  // dedupes across sessions and round-trips stably through saved files.
  const id = `font-${hashBytes(buf)}`;
  if (!FONTS.has(id)) {
    FONTS.set(id, {
      id,
      name: nameStr,
      font,
      data: buf,
      format: detectFormat(buf),
      bundled: false,
      embeddable,
    });
  }
  return { id, name: nameStr, embeddable };
}

export async function loadFromFile(
  file: File,
): Promise<{ id: string; name: string; embeddable: boolean }> {
  return registerFontBytes(await file.arrayBuffer(), file.name.replace(/\.[^.]+$/, ""));
}

/** An embedded font as it appears in a .rcam file. */
export interface EmbeddedFont {
  id: string;
  name: string;
  format: FontFormat;
  /** Base64-encoded font bytes. */
  data: string;
}

/** Collect the embeddable (non-bundled) fonts for the given ids, skipping any
 *  that aren't loaded, are bundled (resolve by id at runtime), or whose license
 *  forbids embedding (we must not redistribute those in a shared file). */
export function collectEmbeddedFonts(ids: Iterable<string>): EmbeddedFont[] {
  const out: EmbeddedFont[] = [];
  const seen = new Set<string>();
  for (const id of ids) {
    if (seen.has(id)) continue;
    seen.add(id);
    const e = FONTS.get(id);
    if (!e || e.bundled) continue;
    if (!e.embeddable) {
      console.warn(
        `[fonts] not embedding "${e.name}" (${e.id}): its license (OS/2 fsType) forbids embedding.`,
      );
      continue;
    }
    e.b64 ??= bytesToBase64(e.data);
    out.push({ id: e.id, name: e.name, format: e.format, data: e.b64 });
  }
  return out;
}

/** Register an embedded font (from a loaded .rcam file) into the registry. */
export function registerEmbeddedFont(f: EmbeddedFont): void {
  if (FONTS.has(f.id)) return;
  const data = base64ToBytes(f.data);
  try {
    const font = opentype.parse(data);
    FONTS.set(f.id, {
      id: f.id,
      name: f.name,
      font,
      data,
      format: f.format,
      bundled: false,
      embeddable: fontEmbeddable(font),
    });
  } catch (e) {
    console.warn(
      `[fonts] Could not parse embedded font "${f.name}" (${f.id}):`,
      (e as Error).message,
    );
  }
}

function bytesToBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let bin = "";
  const CHUNK = 0x8000; // avoid call-stack limits on large fonts
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(bin);
}

function base64ToBytes(b64: string): ArrayBuffer {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes.buffer;
}

export async function initBundledFonts(onReady?: () => void): Promise<void> {
  await Promise.all(
    BUNDLED.map(async (f) => {
      try {
        await loadFromUrl(f.id, f.name, f.url);
        onReady?.();
      } catch (e) {
        console.info(`[fonts] Could not load ${f.name}:`, (e as Error).message);
      }
    }),
  );
}
