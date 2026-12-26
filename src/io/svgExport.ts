/**
 * SVG export — converts the current document to an SVG string.
 *
 * Coordinate system:
 *   The document stores geometry in Y-up millimetres. SVG uses Y-down.
 *   Every Y value is flipped: Y_svg = canvasHeight − Y_cam.
 *   This applies to all points, including Bezier control handles.
 *
 * The exported SVG uses mm as its unit, so 1 SVG user unit = 1 mm.
 * Opening the file in a browser or Inkscape will render it at the correct
 * physical size.
 */

import { textToContours } from "../cam/textOutlines";
import { getImageCanvas } from "../core/imageManager";
import { ORIGIN_ENTITY_ID, type CADDocument } from "../model/document";
import {
  LineEntity,
  PointEntity,
  RasterImageEntity,
  CircleEntity,
  EllipseEntity,
  PolyBezierEntity,
  RectEntity,
  PolylineEntity,
  ArcEntity,
  BezierEntity,
  TextEntity,
  type Entity,
} from "../model/entities";

const TAU = Math.PI * 2;

/**
 * Format a number to ≤6 decimal places, no trailing zeros. Three were not enough: SVG gives
 * an arc by its ends and radius, and near a half or a full circle the reader's centre moves
 * by far more than the rounding did (0.05 mm on the end of a 10 mm slot).
 */
function sv(v: number): string {
  return parseFloat(v.toFixed(6)).toString();
}

/** Text as it may stand in an XML file, in an attribute as well. A layer called
 *  `Doors "A" & B` otherwise ends its attribute early, and the file opens as nothing. */
function xml(s: string): string {
  return s
    .replace(/[^\P{Cc}\t\n\r]/gu, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** Flip Y from CAM world (Y-up) to SVG canvas (Y-down). */
function fy(y: number, H: number): number {
  return H - y;
}

/** Convert a list of Vec2 points to the SVG `points` attribute format. */
function ptList(pts: { x: number; y: number }[], H: number): string {
  return pts.map((p) => `${sv(p.x)},${sv(fy(p.y, H))}`).join(" ");
}

/**
 * Build the SVG path `d` attribute for an arc entity.
 *
 * Our world: Y-up, CCW arcs (positive angle direction).
 * SVG:       Y-down. After flipping Y, a Y-up CCW arc traces the same path
 * on screen going counterclockwise — which in SVG is sweep-flag=0
 * (negative-angle direction).
 *
 * large-arc-flag: 1 when the arc spans more than 180°.
 */
function arcPath(
  cx: number,
  cy: number,
  r: number,
  startAngle: number,
  endAngle: number,
  H: number,
): string {
  const span = (((endAngle - startAngle) % TAU) + TAU) % TAU;

  const sx = cx + r * Math.cos(startAngle);
  const sy = fy(cy + r * Math.sin(startAngle), H);
  const ex = cx + r * Math.cos(endAngle);
  const ey = fy(cy + r * Math.sin(endAngle), H);

  const largeArc = span > Math.PI ? 1 : 0;
  const sweep = 0; // Y-up CCW → Y-down CCW → sweep-flag=0

  return `M ${sv(sx)} ${sv(sy)} A ${sv(r)} ${sv(r)} 0 ${largeArc} ${sweep} ${sv(ex)} ${sv(ey)}`;
}

/**
 * A rectangle with shaped corners as SVG path data.
 *
 * Built from `outlineParts()` — the same description the toolpath is built from
 * — so the exported file cannot disagree with what was cut. Every corner spans
 * 90°, so large-arc is always 0; the sweep flag flips with the Y-flip, exactly
 * as {@link arcPath} explains, and an inverted corner (walked clockwise round a
 * CCW ring) flips again.
 */
function rectPathData(rect: RectEntity, H: number): string {
  const parts = rect.outlineParts();
  if (parts.length === 0) return "";
  const at = (x: number, y: number) => `${sv(x)} ${sv(fy(y, H))}`;
  const first = parts[0];
  const start =
    first.kind === "line"
      ? at(first.a.x, first.a.y)
      : at(
          first.center.x + first.radius * Math.cos(first.startAngle),
          first.center.y + first.radius * Math.sin(first.startAngle),
        );

  let d = `M ${start}`;
  for (const p of parts) {
    if (p.kind === "line") {
      d += ` L ${at(p.b.x, p.b.y)}`;
      continue;
    }
    const ex = p.center.x + p.radius * Math.cos(p.endAngle);
    const ey = p.center.y + p.radius * Math.sin(p.endAngle);
    d += ` A ${sv(p.radius)} ${sv(p.radius)} 0 0 ${p.ccw ? 0 : 1} ${at(ex, ey)}`;
  }
  return `${d} Z`;
}

/**
 * The image's pixels as a PNG data URI, or null when they cannot be produced.
 *
 * Goes through the canvas `imageManager` already caches for drawing, so no PNG
 * encoder is needed here — the stored bytes are raw greyscale, not a compressed
 * image. Returns null rather than throwing when there is no canvas at all
 * (a headless run) or `toDataURL` refuses, so the caller can COUNT the loss and
 * warn instead of failing the whole export over one entity.
 */
function imageDataUri(imageId: string): string | null {
  try {
    const cv = getImageCanvas(imageId);
    if (!cv || typeof cv.toDataURL !== "function") return null;
    const uri = cv.toDataURL("image/png");
    return uri.startsWith("data:image/") ? uri : null;
  } catch {
    return null;
  }
}

/**
 * What the export produced, and what it could not carry.
 *
 * `exportSvg` used to return a bare string. That signature is the reason points
 * and images were dropped in silence: there was no channel to report a loss on,
 * so the omission could not be a decision — only an absence. `exportDxf`, one
 * file over, had had the concept all along ("N images skipped — DXF has no
 * raster mapping"), and `projectManager` toasts it.
 */
export interface SvgExportResult {
  svg: string;
  warnings: string[];
}

/**
 * Export the document as SVG.
 *
 * Construction entities are skipped — they are drafting aids, not geometry —
 * and so is the WCS origin. Anything else that cannot be carried is COUNTED and
 * reported through {@link SvgExportResult.warnings} rather than vanishing.
 */
export function exportSvg(doc: CADDocument): SvgExportResult {
  const warnings: string[] = [];
  let skippedPoints = 0;
  let unresolvedImages = 0;
  let plainTexts = 0;
  const W = doc.canvas.width;
  const H = doc.canvas.height;

  const lines: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape"`,
    `     width="${sv(W)}mm" height="${sv(H)}mm"`,
    `     viewBox="0 0 ${sv(W)} ${sv(H)}">`,
  ];

  // Group entities by layer
  const byLayer = new Map<string, Entity[]>();
  for (const e of doc.entities) {
    // The WCS origin is a hidden PointEntity every document carries, and it is
    // not part of the drawing. It has always flowed through here and matched no
    // branch, so nothing noticed; the moment points were counted it turned into
    // "1 point not exported" on every export. Filtered at the source, the way
    // CADDocument.snapshot() does.
    if (e.id === ORIGIN_ENTITY_ID) continue;
    if (e.isConstruction) continue;
    const layerId = e.layerId || "layer-0";
    if (!byLayer.has(layerId)) byLayer.set(layerId, []);
    byLayer.get(layerId)!.push(e);
  }

  for (const layer of doc.layers) {
    if (!layer.visible) continue;
    const ents = byLayer.get(layer.id) || [];
    if (ents.length === 0) continue;

    const name = xml(layer.name);
    lines.push(
      `  <g id="${name}" inkscape:groupmode="layer" inkscape:label="${name}" stroke="${layer.color}" stroke-width="0.5" fill="none">`,
    );

    const groupMap = new Map<string, Entity[]>();
    const ungrouped: Entity[] = [];

    for (const e of ents) {
      const g = doc.groupOf(e.id);
      if (g) {
        if (!groupMap.has(g.id)) groupMap.set(g.id, []);
        groupMap.get(g.id)!.push(e);
      } else {
        ungrouped.push(e);
      }
    }

    const renderEnt = (e: Entity, indent: string) => {
      if (e instanceof LineEntity) {
        lines.push(
          `${indent}<line x1="${sv(e.a.x)}" y1="${sv(fy(e.a.y, H))}" x2="${sv(e.b.x)}" y2="${sv(fy(e.b.y, H))}" />`,
        );
      } else if (e instanceof CircleEntity) {
        lines.push(
          `${indent}<circle cx="${sv(e.center.x)}" cy="${sv(fy(e.center.y, H))}" r="${sv(e.radius)}" />`,
        );
      } else if (e instanceof EllipseEntity) {
        // `<ellipse>` with a rotate() transform about its own centre, which is
        // exactly what the importer reads back — so the round-trip is lossless
        // rather than turning into a polygon on the way out.
        //
        // The angle is NEGATED because the file is Y-down and the model is
        // Y-up: `fy` flips the centre, and the rotation has to flip with it.
        const cy = fy(e.center.y, H);
        const deg = (-e.angle * 180) / Math.PI;
        const xf = e.angle ? ` transform="rotate(${sv(deg)} ${sv(e.center.x)} ${sv(cy)})"` : "";
        lines.push(
          `${indent}<ellipse cx="${sv(e.center.x)}" cy="${sv(cy)}" rx="${sv(e.rx)}" ry="${sv(e.ry)}"${xf} />`,
        );
      } else if (e instanceof RectEntity) {
        if (e.hasShapedOutline()) {
          // A shaped rectangle is a path, with its corners as real arcs — SVG's
          // rx/ry can only express one uniform round, not per-corner radii, a
          // cove or a bevel. Exporting the bounding rect instead would hand
          // downstream CAM a shape that is not the one on screen.
          lines.push(`${indent}<path d="${rectPathData(e, H)}" />`);
        } else {
          // In Y-up, minPt is bottom-left and maxPt is top-right.
          // In SVG (Y-down), the rect's top edge corresponds to maxPt.y in Y-up.
          lines.push(
            `${indent}<rect x="${sv(e.minPt.x)}" y="${sv(fy(e.maxPt.y, H))}" width="${sv(e.width)}" height="${sv(e.height)}" />`,
          );
        }
      } else if (e instanceof PolylineEntity) {
        if (e.points.length < 2) return;
        const pts = ptList(e.outlinePoints(), H);
        if (e.closed) {
          lines.push(`${indent}<polygon points="${pts}" />`);
        } else {
          lines.push(`${indent}<polyline points="${pts}" />`);
        }
      } else if (e instanceof ArcEntity) {
        lines.push(
          `${indent}<path d="${arcPath(e.center.x, e.center.y, e.radius, e.startAngle, e.endAngle, H)}" />`,
        );
      } else if (e instanceof PolyBezierEntity) {
        // ONE `<path>` with a C per segment, so the chain leaves as one object
        // and the GEOMETRY is exact — no flattening, no tolerance.
        //
        // And it comes back as one (#257): `parsePath` folds a run of cubics
        // into a chain, so the round trip keeps the grouping as well as the
        // geometry. `test/polyBezierRoundTrip.test.ts` measures both ways.
        const segs = e.segmentCount();
        if (segs > 0) {
          const first = e.segment(0);
          if (first) {
            const d: string[] = [`M ${sv(first[0].x)} ${sv(fy(first[0].y, H))}`];
            for (let i = 0; i < segs; i++) {
              const s = e.segment(i);
              if (!s) continue;
              d.push(
                `C ${sv(s[1].x)} ${sv(fy(s[1].y, H))} ${sv(s[2].x)} ${sv(fy(s[2].y, H))} ` +
                  `${sv(s[3].x)} ${sv(fy(s[3].y, H))}`,
              );
            }
            if (e.closed) d.push("Z");
            lines.push(`${indent}<path d="${d.join(" ")}" />`);
          }
        }
      } else if (e instanceof BezierEntity) {
        const x0 = sv(e.p0.x),
          y0 = sv(fy(e.p0.y, H));
        const x1 = sv(e.p1.x),
          y1 = sv(fy(e.p1.y, H));
        const x2 = sv(e.p2.x),
          y2 = sv(fy(e.p2.y, H));
        const x3 = sv(e.p3.x),
          y3 = sv(fy(e.p3.y, H));
        lines.push(`${indent}<path d="M ${x0} ${y0} C ${x1} ${y1} ${x2} ${y2} ${x3} ${y3}" />`);
      } else if (e instanceof PointEntity) {
        // Counted, never drawn. This is where the thumbnail's viewBox-relative
        // <circle> does NOT carry over: a thumbnail is looked at, whereas an
        // exported SVG is routinely fed to a cutter, and a circle standing in
        // for a point would be CUT — geometry the design does not contain.
        // Losing it loudly beats inventing it. DXF keeps points properly (a
        // POINT record), so the lossless route exists and the warning can say so.
        skippedPoints++;
      } else if (e instanceof RasterImageEntity) {
        // SVG *does* have a raster representation, so use it: an <image> with
        // the pixels inline. Cutting software ignores raster content, and a
        // browser or Inkscape renders the document as the user drew it — which
        // is what this exporter's header promises.
        const href = imageDataUri(e.imageId);
        if (!href) {
          unresolvedImages++;
        } else {
          const top = fy(e.position.y + e.heightMM, H);
          const cx = e.position.x + e.widthMM / 2;
          const cy = top + e.heightMM / 2;
          const deg = (-e.angle * 180) / Math.PI;
          const tf: string[] = [];
          // Right-to-left: mirror in the box's own frame, THEN rotate about the
          // bottom-left anchor, matching how the canvas renderer composes them.
          if (sv(deg) !== "0")
            tf.push(`rotate(${sv(deg)}, ${sv(e.position.x)}, ${sv(fy(e.position.y, H))})`);
          if (e.flipX || e.flipY) {
            tf.push(
              `translate(${sv(cx)}, ${sv(cy)}) scale(${e.flipX ? -1 : 1}, ${e.flipY ? -1 : 1}) translate(${sv(-cx)}, ${sv(-cy)})`,
            );
          }
          const t = tf.length ? ` transform="${tf.join(" ")}"` : "";
          lines.push(
            `${indent}<image x="${sv(e.position.x)}" y="${sv(top)}" width="${sv(e.widthMM)}" height="${sv(e.heightMM)}" preserveAspectRatio="none" href="${href}"${t} />`,
          );
        }
      } else if (e instanceof TextEntity) {
        if (!e.text.trim()) return;
        // The letters' own outlines, as the DXF export and the toolpath have them. The
        // font cannot travel in the file, so as <text> the lettering came out in some
        // other font, on one line, and neither centred nor mirrored.
        const outlines = textToContours(e);
        if (outlines.length > 0) {
          const d = outlines.map(
            (c) =>
              `M ${c.points.map((p) => `${sv(p.x)} ${sv(fy(p.y, H))}`).join(" L ")}${c.closed ? " Z" : ""}`,
          );
          lines.push(
            `${indent}<path d="${d.join(" ")}" stroke="none" fill="${layer.color}" fill-rule="evenodd" />`,
          );
          return;
        }
        plainTexts++;
        const x = sv(e.position.x);
        const y = sv(fy(e.position.y, H));
        const deg = sv((-e.angle * 180) / Math.PI);
        const tf = deg !== "0" ? ` transform="rotate(${deg}, ${x}, ${y})"` : "";
        const anchor = { left: "start", center: "middle", right: "end" }[e.align] ?? "start";
        const rows = e.text
          .split("\n")
          .map(
            (row, i) =>
              `<tspan x="${x}" y="${sv(fy(e.position.y, H) + i * e.lineSpacing * e.sizeMM)}">${xml(row)}</tspan>`,
          );
        // Stroke is disabled and fill is enabled so the text looks solid.
        lines.push(
          `${indent}<text x="${x}" y="${y}" font-family="${xml(e.fontId)}, sans-serif" font-size="${sv(e.sizeMM)}" text-anchor="${anchor}" stroke="none" fill="${layer.color}"${tf}>${rows.join("")}</text>`,
        );
      }
    };

    for (const e of ungrouped) renderEnt(e, "    ");

    for (const [gid, gents] of groupMap.entries()) {
      lines.push(`    <g id="${xml(gid)}">`);
      for (const e of gents) renderEnt(e, "      ");
      lines.push(`    </g>`);
    }

    lines.push("  </g>");
  }

  lines.push("</svg>");

  if (skippedPoints > 0) {
    warnings.push(
      `${skippedPoints} point${skippedPoints > 1 ? "s" : ""} not exported — SVG has no point, and a stand-in circle would be cut. Export DXF to keep them.`,
    );
  }
  if (unresolvedImages > 0) {
    warnings.push(
      `${unresolvedImages} image${unresolvedImages > 1 ? "s" : ""} skipped — the pixels were not available to embed`,
    );
  }
  if (plainTexts > 0) {
    warnings.push(
      `${plainTexts} text${plainTexts > 1 ? "s" : ""} exported as plain text — the font was not available, so other programs will pick their own`,
    );
  }
  return { svg: lines.join("\n"), warnings };
}
