/**
 * Where Stitch must NOT put a registration mark.
 *
 * The convention is the one tiling users already follow in Vectric's feed-through
 * tiling: registration holes go in the WASTE, never in the part. Here that is
 * two rules, both conservative, so the failure is a missing mark (which the
 * dialog reports), never a hole in the finished face:
 *
 *  1. Not inside any closed outline of the design. A closed loop is either a
 *     part's outline or a feature inside one (a pocket, a hole, a letter), so its
 *     inside is material the user keeps or a surface they will see. A drawn
 *     through-hole is waste too, but it lies inside its part's outline, so it is
 *     kept out anyway.
 *  2. Not within reach of any toolpath. A hole drilled into a groove or onto a
 *     pocket floor would be cut away or left in the visible surface, and this
 *     also covers cuts with no closed outline (an engraved line, a facing pass).
 *  3. On the stock (grown by any gutter the user adds). A waste margin can carry the tiles past the blank's edge,
 *     and a mark there is a hole in the air: it gives nothing to line up by.
 *
 * "Within reach" (and "on", for the stock's edge) is the mark's own size plus the widest tool in the job: a mark
 * is a plunge of whatever tool is loaded, and a crosshair adds an arm either
 * way, so its centre stays one crosshair arm, one tool diameter and a millimetre
 * of air from every outline and every toolpath centreline.
 *
 * Everything is in the G-code's work coordinates, the space Stitch tiles in.
 */

import { distToSegment } from "../core/geom";
import { pointInPolygon } from "../core/polygon";
import type { Vec2 } from "../core/vec2";
import type { CADDocument } from "../model/document";
import { resolveOrigin } from "../model/document";
import type { GProgram } from "./gcodeMotion";
import { collectClosedLoops } from "./loops";
import { sheetRects } from "./nest/nestSheets";
import { DEFAULT_CROSSHAIR_SIZE } from "./registration";
import { programCutPaths } from "./tileClip";

/** Tool diameter assumed when the job names none (mm). */
const FALLBACK_TOOL_DIAMETER = 6;
/** Air (mm) between the edge of a mark and the edge of a cut or an outline. */
const AIR = 1;

export interface MarkKeepOut {
  /** True where a registration mark must not be centred. */
  blocked: (p: Vec2) => boolean;
  /** How far (mm) a mark's centre stays from every outline and toolpath. */
  clearance: number;
  /**
   * A waste margin (mm) wide enough to hold a mark beyond the outermost cut:
   * clear of the cut on one side and of the seam's end on the other.
   */
  marginHint: number;
}

interface Seg {
  a: Vec2;
  b: Vec2;
}

export interface MarkKeepOutOptions {
  /** Diameter (mm) of a milled indexing pin hole; widens the mark when it is larger than a crosshair. */
  pinDiameter?: number;
  /**
   * Gutter (mm): extra waste stock the user adds around the blank to hold the
   * indexing holes. The stock rule treats the blank as this much larger.
   */
  gutter?: number;
}

/** The keep-out for `doc`'s registration marks, given its posted `program`. */
export function markKeepOut(
  doc: CADDocument,
  program: GProgram,
  opts: MarkKeepOutOptions = {},
): MarkKeepOut {
  const widest = doc.operations.reduce((m, op) => Math.max(m, op.diameter || 0), 0);
  const markRadius = Math.max(DEFAULT_CROSSHAIR_SIZE, (opts.pinDiameter ?? 0) / 2);
  const clearance = markRadius + (widest > 0 ? widest : FALLBACK_TOOL_DIAMETER) + AIR;
  const gutter = Math.max(0, opts.gutter ?? 0);

  // Outlines, moved from canvas to work coordinates (work = canvas − origin).
  const { ox, oy } = resolveOrigin(doc);
  const polys = collectClosedLoops(doc.entities)
    .map((l) => l.verts.map((v) => ({ x: v.x - ox, y: v.y - oy })))
    .filter((v) => v.length >= 3);
  const polyBoxes = polys.map((v) => {
    let x0 = Infinity,
      y0 = Infinity,
      x1 = -Infinity,
      y1 = -Infinity;
    for (const p of v) {
      x0 = Math.min(x0, p.x);
      y0 = Math.min(y0, p.y);
      x1 = Math.max(x1, p.x);
      y1 = Math.max(y1, p.y);
    }
    return { x0, y0, x1, y1 };
  });

  // Every edge that a mark must keep its distance from: outline edges and toolpaths.
  const segs: Seg[] = [];
  for (const v of polys)
    for (let i = 0; i < v.length; i++) segs.push({ a: v[i], b: v[(i + 1) % v.length] });
  for (const path of programCutPaths(program)) {
    if (path.length === 1) segs.push({ a: path[0], b: path[0] }); // a drill: one plunge
    for (let i = 1; i < path.length; i++) segs.push({ a: path[i - 1], b: path[i] });
  }

  // A uniform grid one clearance wide: a point only needs its 3×3 neighbourhood.
  const cell = clearance;
  const grid = new Map<string, Seg[]>();
  const key = (i: number, j: number) => `${i},${j}`;
  for (const s of segs) {
    const i0 = Math.floor(Math.min(s.a.x, s.b.x) / cell);
    const i1 = Math.floor(Math.max(s.a.x, s.b.x) / cell);
    const j0 = Math.floor(Math.min(s.a.y, s.b.y) / cell);
    const j1 = Math.floor(Math.max(s.a.y, s.b.y) / cell);
    for (let i = i0; i <= i1; i++) {
      for (let j = j0; j <= j1; j++) {
        const k = key(i, j);
        const list = grid.get(k);
        if (list) list.push(s);
        else grid.set(k, [s]);
      }
    }
  }

  // The blank (every sheet of a re-nested job), shrunk by the clearance.
  const stock = sheetRects(doc).map((r) => ({
    x0: r.x - ox - gutter + clearance,
    y0: r.y - oy - gutter + clearance,
    x1: r.x + r.width - ox + gutter - clearance,
    y1: r.y + r.height - oy + gutter - clearance,
  }));

  const blocked = (p: Vec2): boolean => {
    if (!stock.some((b) => p.x >= b.x0 && p.x <= b.x1 && p.y >= b.y0 && p.y <= b.y1)) return true;
    for (let n = 0; n < polys.length; n++) {
      const b = polyBoxes[n];
      if (p.x >= b.x0 && p.x <= b.x1 && p.y >= b.y0 && p.y <= b.y1 && pointInPolygon(p, polys[n]))
        return true;
    }
    const ci = Math.floor(p.x / cell);
    const cj = Math.floor(p.y / cell);
    for (let i = ci - 1; i <= ci + 1; i++) {
      for (let j = cj - 1; j <= cj + 1; j++) {
        for (const s of grid.get(key(i, j)) ?? [])
          if (distToSegment(p, s.a, s.b) < clearance) return true;
      }
    }
    return false;
  };

  return { blocked, clearance, marginHint: Math.ceil((2 * clearance) / 5) * 5 };
}
