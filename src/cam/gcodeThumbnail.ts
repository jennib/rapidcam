/**
 * Embed a small PNG preview of a part into a G-code program as comment lines,
 * in the PrusaSlicer/Klipper `; thumbnail begin … end` format. OS file-browser
 * preview handlers (Windows Explorer shell handlers / PowerToys, macOS Quick
 * Look, Linux Nautilus/Thunar) and slicers decode this; CNC senders simply skip
 * it as ordinary comments.
 *
 * Pure string work — browser- and Node-safe, so the UI export path and the
 * headless CLI/MCP can share it.
 */

export interface ThumbnailSize {
  width: number;
  height: number;
}

export interface ThumbnailPayload {
  size: ThumbnailSize;
  /** The raw PNG payload, base64-encoded (no `data:` URL prefix). */
  base64: string;
}

/** The two sizes every exported program carries: a required small fallback and
 *  a larger preview that stays crisp at Windows Explorer's extra-large size. */
export const GCODE_THUMBNAIL_SIZES: readonly ThumbnailSize[] = [
  { width: 16, height: 16 },
  { width: 256, height: 256 },
];

/** Line width cap for the base64 payload — keeps senders and editors happy. */
const LINE_WIDTH = 76;

/**
 * Build one `; thumbnail begin … end` block. The size field is the base64
 * string length, which is what PrusaSlicer/Klipper (and the OS preview handlers
 * that copy them) expect — get it wrong and the reader truncates the block.
 */
export function formatThumbnailBlock(size: ThumbnailSize, base64: string): string {
  const lines: string[] = [`; thumbnail begin ${size.width}x${size.height} ${base64.length}`];
  for (let i = 0; i < base64.length; i += LINE_WIDTH) {
    lines.push(`; ${base64.slice(i, i + LINE_WIDTH)}`);
  }
  lines.push("; thumbnail end");
  return lines.join("\n");
}

/** Build the combined multi-size block for a program. */
export function formatThumbnailBlocks(payloads: ThumbnailPayload[]): string {
  return payloads.map((p) => formatThumbnailBlock(p.size, p.base64)).join("\n");
}

/**
 * Splice a thumbnail block into the program header — before the first `G21`
 * setup line, else at the very top. Mirrors `insertTimeEstimateComment` so the
 * two header additions land in a stable, predictable place.
 */
export function insertThumbnailBlock(gcode: string, block: string): string {
  if (!block) return gcode;
  const lines = gcode.split("\n");
  const at = lines.findIndex((l) => /^\s*G21\b/.test(l));
  if (at >= 0) lines.splice(at, 0, block);
  else lines.unshift(block);
  return lines.join("\n");
}
