/**
 * Rasterize a document's geometry into the base64 PNG payloads that
 * `formatThumbnailBlocks` embeds into G-code as `; thumbnail begin … end`
 * comment lines. Browser-only: draws the SVG from `renderThumbnailSvg` through
 * a canvas so the preview is a real PNG — what OS file-browser preview handlers
 * and slicers decode.
 */

import { type ThumbnailPayload, GCODE_THUMBNAIL_SIZES } from "../cam/gcodeThumbnail";
import { renderThumbnailSvg } from "../ui/entityThumbnail";
import type { RcamFile } from "./fileio";

/** Thumbnails read best on a light background with dark geometry. */
const STROKE = "#15161a";
const BACKGROUND = "#ffffff";

function svgToPngDataUrl(svg: string, width: number, height: number): Promise<string> {
  return new Promise((resolve, reject) => {
    // `currentColor` resolves to black when an SVG is loaded through an <img>,
    // but pin it explicitly so the result never depends on that default.
    const blob = new Blob([svg.replace(/currentColor/g, STROKE)], {
      type: "image/svg+xml;charset=utf-8",
    });
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      try {
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext("2d");
        if (!ctx) throw new Error("no 2d canvas context");
        ctx.fillStyle = BACKGROUND;
        ctx.fillRect(0, 0, width, height);
        ctx.drawImage(img, 0, 0, width, height);
        resolve(canvas.toDataURL("image/png"));
      } catch (e) {
        reject(e instanceof Error ? e : new Error(String(e)));
      } finally {
        URL.revokeObjectURL(url);
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("could not decode the thumbnail SVG"));
    };
    img.src = url;
  });
}

/**
 * Build the base64 PNG payloads for every configured thumbnail size, or null
 * when the document has nothing drawable (empty / construction-only).
 */
export async function renderGcodeThumbnails(file: RcamFile): Promise<ThumbnailPayload[] | null> {
  const svg = renderThumbnailSvg(file);
  if (!svg) return null;
  const payloads: ThumbnailPayload[] = [];
  for (const size of GCODE_THUMBNAIL_SIZES) {
    const dataUrl = await svgToPngDataUrl(svg, size.width, size.height);
    const base64 = dataUrl.slice(dataUrl.indexOf(",") + 1);
    payloads.push({ size, base64 });
  }
  return payloads;
}
