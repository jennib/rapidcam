/**
 * The relief carve region: an optional machining boundary that clips a relief
 * raster to inside a set of drawn closed loops.
 *
 * A relief (photo greyscale or STL heightfield) rasters the whole image
 * rectangle. With a boundary the same rectangle is clipped to the loops the op
 * names, so the tool stops at the part's outline instead of cutting the full
 * bounding box. The clip is applied AFTER {@link toolContactField}, so the
 * boundary bounds the tool CENTRE and the flank correction still reaches the
 * drawn edge; `reliefBoundaryOffset` widens that edge outward.
 *
 * This is the one place the boundary is resolved, so `reliefImage` /
 * `reliefRoughImage` (G-code) and `rasRelief` / `rasReliefRough` (the 3-D
 * preview) cannot disagree about what is inside it — the same single-source
 * shape as `reliefSpacing` and `reliefEncoding`.
 */
import type { Vec2 } from "../core/vec2";
import type { CADDocument } from "../model/document";
import type { RasterImageEntity } from "../model/entities";
import { collectClosedLoops } from "./loops";
import { offsetPolygons } from "./offset";
import { makeRasterXf, type RasterField, type RasterXf } from "./rasterEngrave";
import type { CAMOperation } from "./types";

/** World → image-local inverse of {@link makeRasterXf}'s forward map. */
function worldToLocal(xf: RasterXf, w: Vec2): Vec2 {
  const dx = w.x - xf.ox;
  const dy = w.y - xf.oy;
  return { x: dx * xf.cos + dy * xf.sin, y: -dx * xf.sin + dy * xf.cos };
}

/**
 * The op's carve boundary as world-space closed polygons, expanded by
 * `reliefBoundaryOffset`, or null when the op has no boundary.
 */
export function reliefBoundaryLoops(op: CAMOperation, doc: CADDocument): Vec2[][] | null {
  const ids = op.reliefBoundaryIds;
  if (!ids || ids.length === 0) return null;
  const ents = doc.entities.filter((e) => ids.includes(e.id));
  const loops = collectClosedLoops(ents).map((l) => l.verts);
  if (loops.length === 0) return null;
  const off = op.reliefBoundaryOffset ?? 0;
  return off !== 0 ? offsetPolygons(loops, off) : loops;
}

/**
 * Clip a relief field to the op's boundary: cells whose centre lies outside the
 * boundary become level 0 (uncut). Returns the SAME field when there is no
 * boundary, so existing files stay byte-identical; with a boundary it returns a
 * clipped copy (the shared field is never mutated).
 *
 * The clip is an even-odd scanline fill on the field's OWN grid: per row the
 * boundary's crossings with the row centre line are sorted and the columns
 * between each crossing pair are kept, everything else zeroed. Cost is
 * O(rows · (edges + cols)) — no per-cell point-in-polygon, so a boundary
 * tessellated to many vertices (a circle is sampled every 0.5 mm) is not a cost
 * multiplier the way a per-cell ray cast would be.
 */
export function clipReliefField(
  field: RasterField,
  op: CAMOperation,
  doc: CADDocument,
  ent: RasterImageEntity,
): RasterField {
  const loops = reliefBoundaryLoops(op, doc);
  if (!loops) return field;
  const xf = makeRasterXf(ent.position, ent.angle);
  const local = loops.map((poly) => poly.map((p) => worldToLocal(xf, p)));
  const rows = field.rows.map((row) => ({ y: row.y, levels: new Float32Array(row.levels) }));
  const cols = field.cols;
  const colPitch = field.colPitch;
  const xs: number[] = [];
  for (let r = 0; r < rows.length; r++) {
    const y = rows[r].y;
    xs.length = 0;
    // Crossings of every boundary edge with this row's centre line. The half-open
    // straddle test counts a shared vertex once, so even-odd pairs stay correct.
    for (const poly of local) {
      for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
        const a = poly[i];
        const b = poly[j];
        if (a.y > y !== b.y > y) xs.push(a.x + ((y - a.y) / (b.y - a.y)) * (b.x - a.x));
      }
    }
    if (xs.length === 0) {
      rows[r].levels.fill(0); // no crossings — the whole row is outside every loop
      continue;
    }
    xs.sort((p, q) => p - q);
    let k = 0;
    let inside = false;
    for (let c = 0; c < cols; c++) {
      const x = (c + 0.5) * colPitch;
      while (k < xs.length && xs[k] <= x) {
        inside = !inside;
        k++;
      }
      if (!inside && rows[r].levels[c] > 0) rows[r].levels[c] = 0;
    }
  }
  return { ...field, rows };
}
