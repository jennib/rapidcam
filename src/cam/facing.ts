/**
 * Facing / surfacing: skim a flat surface level.
 *
 * The one operation with no geometry to point at. Everything else in CAM cuts
 * something you drew; facing cuts the top of the blank — or the spoilboard —
 * so it takes its extent from the job rather than from the canvas, and needs no
 * rectangle drawn round it.
 *
 * It would be tempting to call this a pocket over a rectangle, and that gets
 * close: pocket already rasters, already steps down. The difference is one line
 * of geometry. A pocket insets the tool CENTRE by a radius so the cutting edge
 * stops exactly at the boundary — correct for a pocket, wrong for facing, where
 * the cutter has to run off the edge. Here the centre goes to the boundary and
 * the edge hangs a full radius past it, which is what actually cleans a corner
 * up when the blank is a millimetre bigger than you told the software or sits a
 * degree out of square.
 */

import type { Vec2 } from "../core/vec2";
import { offsetPolygon, signedArea } from "./offset";
import { rasterRowsAt } from "./pocket";

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Which way the rows run. */
export type FaceDirection = "x" | "y";

export interface FacePlan {
  /** Row paths in cutting order, alternating direction (a zig-zag). */
  rows: Vec2[][];
  /** The rectangle actually swept by the cutter's edge, for reporting. */
  swept: Rect;
}

/**
 * Grow a rectangle on every side.
 */
export function growRect(r: Rect, by: number): Rect {
  return { x: r.x - by, y: r.y - by, width: r.width + by * 2, height: r.height + by * 2 };
}

/**
 * Rows for one facing level.
 *
 * Tool-centre positions run corner to corner of `target` (plus any extra
 * `overhang`), so the cutting edge sweeps a tool radius beyond it on all four
 * sides. Rows alternate direction: a surfacing cut is a finish, and lifting to
 * return to the same side would mark the surface at every row end for no gain.
 *
 * `stepover` is a distance, and wants to be well under the tool diameter here —
 * a surfacing bit leaves a visible scallop between passes long before it leaves
 * uncut stock.
 */
export function facePlan(
  target: Rect,
  toolR: number,
  stepover: number,
  overhang = 0,
  direction: FaceDirection = "x",
): FacePlan | null {
  if (toolR <= 0 || stepover <= 0) return null;
  if (target.width <= 0 || target.height <= 0) return null;

  const box = overhang > 0 ? growRect(target, overhang) : target;
  const rows: Vec2[][] = [];

  // Distance the rows advance across, and the span each row travels.
  const acrossMin = direction === "x" ? box.y : box.x;
  const acrossMax = direction === "x" ? box.y + box.height : box.x + box.width;
  const alongMin = direction === "x" ? box.x : box.y;
  const alongMax = direction === "x" ? box.x + box.width : box.y + box.height;

  // Centres span the box inclusively: the last row lands exactly on the far
  // edge rather than a stepover short of it, which would leave a strip.
  const span = acrossMax - acrossMin;
  const n = Math.max(1, Math.ceil(span / stepover));
  for (let i = 0; i <= n; i++) {
    const t = n === 0 ? 0 : i / n;
    const across = acrossMin + span * t;
    const forward = i % 2 === 0;
    const a = forward ? alongMin : alongMax;
    const b = forward ? alongMax : alongMin;
    rows.push(
      direction === "x"
        ? [
            { x: a, y: across },
            { x: b, y: across },
          ]
        : [
            { x: across, y: a },
            { x: across, y: b },
          ],
    );
  }

  return { rows, swept: growRect(box, toolR) };
}

/** Rows for facing a drawn shape, and the boundary its edge lap follows. */
export interface FaceRegionPlan {
  /**
   * Rows in cutting order, each `[a0, b0, a1, b1, …]` — one pair per interval
   * the scanline crosses, as {@link rasterRowsAt} returns them. More than one
   * pair means a hole (or a concave bay) splits the row.
   */
  rows: Vec2[][];
  /**
   * The loops the tool CENTRE follows for a clean edge, one lap per level:
   * the boundary held a radius in when staying inside, and nothing when the
   * cutter runs off the edge (its rows already reach past the line).
   */
  edgeLaps: Vec2[][];
  /** Hole keep-outs (each hole grown by the tool radius), for an edge lap round each. */
  holeLaps: Vec2[][];
  /**
   * What bounds the tool centre: the lines it may reach, then the hole keep-outs. A move
   * from one row to the next has to stay between them as well (see `rowLink`).
   */
  bounds: Vec2[][];
}

const swapXY = (pts: Vec2[]): Vec2[] => pts.map((p) => ({ x: p.y, y: p.x }));

/**
 * Rows for flattening the area inside a drawn shape — a proud section brought
 * down level with the rest of the work.
 *
 * Two edge treatments, and the whole difference is where the tool CENTRE is
 * allowed to go:
 *
 * - **Run off the edge** (default): the centre reaches the line, so the cutter
 *   overhangs it by a full radius, exactly as facing the blank does. Outside the
 *   line the work is already at the finish level, so the overhang skims air —
 *   and it is what leaves no lip where the high spot met the rest.
 * - **Stay inside the line**: the centre is held a radius in, like a pocket, so
 *   the edge stops at the line. For when something taller stands beside it.
 *
 * Holes in the shape are always kept out of, with the edge stopping at them:
 * a hole is something drawn to be left alone.
 *
 * Rows are spaced edge to edge (first and last ON the centre boundary), not
 * half a stepover in as a pocket's are — a pocket finishes its walls with a
 * contour lap; running off the edge has no wall to finish.
 */
export function faceRegionPlan(
  outer: Vec2[],
  holes: Vec2[][],
  toolR: number,
  stepover: number,
  opts: { stayInside?: boolean; overhang?: number; direction?: FaceDirection } = {},
): FaceRegionPlan | null {
  if (toolR <= 0 || stepover <= 0 || outer.length < 3) return null;
  const ccw = (p: Vec2[]): Vec2[] => (signedArea(p) >= 0 ? p : [...p].reverse());

  // Where the centre may go.
  const grow = opts.stayInside ? -toolR : Math.max(0, opts.overhang ?? 0);
  const centres = grow === 0 ? [ccw(outer)] : offsetPolygon(ccw(outer), grow);
  if (centres.length === 0) return null;
  const holeKeep = holes.flatMap((h) => {
    const g = offsetPolygon(ccw(h), toolR);
    return g.length > 0 ? g : [ccw(h)];
  });

  // Rows run along X; for Y rows, transpose in and back out.
  const byY = opts.direction === "y";
  const tx = (p: Vec2[]): Vec2[] => (byY ? swapXY(p) : p);

  const rows: Vec2[][] = [];
  for (const c of centres) {
    const poly = tx(c);
    let minY = Infinity;
    let maxY = -Infinity;
    for (const v of poly) {
      if (v.y < minY) minY = v.y;
      if (v.y > maxY) maxY = v.y;
    }
    // A hair inside each extreme: a scanline exactly through a vertex can
    // count it as one crossing, not two, and drop the row.
    const eps = Math.min(1e-3, (maxY - minY) / 1000);
    const lo = minY + eps;
    const span = Math.max(0, maxY - eps - lo);
    const n = Math.max(1, Math.ceil(span / stepover));
    const ys: number[] = [];
    for (let i = 0; i <= n; i++) ys.push(lo + (span * i) / n);
    for (const r of rasterRowsAt(poly, holeKeep.map(tx), ys)) rows.push(tx(r));
  }
  if (rows.length === 0) return null;

  return {
    rows,
    edgeLaps: opts.stayInside ? centres : [],
    holeLaps: holeKeep,
    bounds: [...centres, ...holeKeep],
  };
}

/**
 * Z levels for facing a drawn shape: from `top` (how far the high spot stands
 * above Z0, >= 0) down to `floor` (the finish level, <= 0), at most `stepdown`
 * apart, last level exactly on the floor. Empty when there is nothing between
 * them — the lint reports that rather than posting a pass that cuts nothing.
 *
 * Shared by the emitter, the preview and the lint so the three cannot disagree
 * about where the passes are.
 */
export function regionFacePasses(top: number, floor: number, stepdown: number): number[] {
  const t = Number.isFinite(top) ? Math.max(0, top) : 0;
  const f = Number.isFinite(floor) ? Math.min(0, floor) : 0;
  const span = t - f;
  if (!(span > 1e-9)) return [];
  const step = stepdown > 0 ? stepdown : span;
  const count = Math.max(1, Math.ceil(span / step - 1e-9));
  const out: number[] = [];
  for (let i = 1; i <= count; i++) out.push(Math.max(f, t - i * step));
  return out;
}

/** The top a region facing op starts from (mm above Z0), and the level it finishes at. */
export function regionFaceSpan(op: {
  faceTop?: number;
  depth: number;
}): { top: number; floor: number } {
  const top = op.faceTop !== undefined && Number.isFinite(op.faceTop) ? Math.max(0, op.faceTop) : 0;
  const floor = Number.isFinite(op.depth) ? Math.min(0, op.depth) : 0;
  return { top, floor };
}
