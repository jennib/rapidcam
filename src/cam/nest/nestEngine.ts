/**
 * True-shape nesting: pack part outlines onto sheets, a kerf apart.
 *
 * Pure geometry — no document, no entities. The caller hands in each part as
 * its material outline (outer ring plus cut-outs) in its own coordinates and
 * gets back, per part, a sheet number, a quarter-turn and a translation.
 *
 * ## Why a raster, and why it cannot let two parts touch
 *
 * The packer works on a grid of square cells rather than on polygons. The
 * exact alternative, no-fit polygons, needs a robust Minkowski sum of two
 * non-convex shapes with holes on every pair, which is a large engine with
 * well-known numerical failure modes; the grid is small and its one
 * approximation only ever costs material, never a part.
 *
 * That approximation is CONSERVATIVE by construction. Each part's material is
 * grown by half the spacing and then by half a cell diagonal, and a cell is
 * occupied when its centre lies inside that. Any cell that so much as touches
 * the material-grown-by-half-the-spacing has its centre within half a diagonal
 * of it, so the occupied cells COVER that region completely. Two parts whose
 * occupied cells are disjoint therefore have disjoint half-spacing regions,
 * which is exactly "at least `spacing` of clear sheet between them". The cost
 * is up to about one and a half cells of extra gap per side.
 *
 * {@link verifyNest} checks the result again with exact polygon booleans, so
 * the claim above is driven by a test rather than taken on trust.
 *
 * ## Holes
 *
 * With `useHoles`, a part's cut-outs stay empty cells, so a small part can land
 * inside a large one's opening. It is off by default because it changes cut
 * ORDER: the opening must not be cut free before the part inside it is cut.
 */

import type { Vec2 } from "../../core/vec2";
import { intersectPolygonSets, offsetPolygons, signedArea } from "../offset";

/** A part's material: one outer ring and any cut-outs, in its own frame (mm). */
export interface NestShape {
  outer: Vec2[];
  holes: Vec2[][];
}

export interface NestItem {
  id: string;
  shape: NestShape;
  /**
   * Turns THIS part may take, degrees, further narrowing
   * {@link NestOptions.rotations}. Absent = whatever the options allow. A part
   * whose pattern cannot follow a quarter-turn says so here.
   */
  rotations?: readonly number[];
}

export interface NestOptions {
  /** Sheet size, mm. */
  sheetW: number;
  sheetH: number;
  /** Minimum clear gap between two parts' material — the kerf and then some. */
  spacing: number;
  /** Minimum clear gap between a part's material and the sheet edge. */
  margin: number;
  /** Turns a part may take, in degrees; multiples of 90. `[0]` keeps every part as drawn. */
  rotations: readonly number[];
  /** Let parts sit inside other parts' cut-outs. Default false. */
  useHoles?: boolean;
  /** Stop after this many sheets. Default 50. */
  maxSheets?: number;
  /** Grid cell size, mm. Default derived from the sheet so the grid stays ~1.5M cells. */
  cell?: number;
}

/**
 * Where one part goes: rotate its own coordinates about (0,0) by `angle`
 * degrees, then translate by (`x`, `y`). The result is in SHEET coordinates —
 * the sheet's lower-left corner is (0,0).
 */
export interface NestPlacement {
  id: string;
  sheet: number;
  angle: number;
  x: number;
  y: number;
}

export interface NestResult {
  placements: NestPlacement[];
  /** Parts larger than an empty sheet (in every allowed turn). */
  tooBig: string[];
  /**
   * The part of `tooBig` that WOULD fit an empty sheet in a turn it was not
   * allowed — by grain lock, or by a pattern that cannot follow the turn. Not
   * "bigger than the sheet", and the user needs to be told the difference.
   */
  fitsTurned: string[];
  /** Parts that would fit but ran past `maxSheets`. */
  overflow: string[];
  sheets: number;
  /** The cell size actually used, mm. */
  cell: number;
}

const MAX_CELLS = 1.5e6;
const MIN_CELL = 0.5;

/** Default grid cell for a sheet: as fine as half a millimetre, coarser on a big sheet. */
export function defaultCell(sheetW: number, sheetH: number): number {
  return Math.max(MIN_CELL, Math.sqrt((Math.max(1, sheetW) * Math.max(1, sheetH)) / MAX_CELLS));
}

/** Rotate a point about the origin by a quarter-turn multiple, exactly. */
export function rotQuarter(p: Vec2, angleDeg: number): Vec2 {
  switch (((Math.round(angleDeg / 90) % 4) + 4) % 4) {
    case 1:
      return { x: -p.y, y: p.x };
    case 2:
      return { x: -p.x, y: -p.y };
    case 3:
      return { x: p.y, y: -p.x };
    default:
      return { x: p.x, y: p.y };
  }
}

/** Place a shape's rings: rotate, then translate. */
export function placeShape(
  shape: NestShape,
  pl: { angle: number; x: number; y: number },
): NestShape {
  const tf = (p: Vec2) => {
    const r = rotQuarter(p, pl.angle);
    return { x: r.x + pl.x, y: r.y + pl.y };
  };
  return { outer: shape.outer.map(tf), holes: shape.holes.map((h) => h.map(tf)) };
}

/** Rings wound for a NonZero fill: outer counter-clockwise, holes clockwise. */
function windForFill(shape: NestShape, withHoles: boolean): Vec2[][] {
  const ccw = (r: Vec2[], want: boolean) => (signedArea(r) > 0 === want ? r : [...r].reverse());
  const out = [ccw(shape.outer, true)];
  if (withHoles) for (const h of shape.holes) if (h.length >= 3) out.push(ccw(h, false));
  return out;
}

/** One part in one turn, as occupied cells: per row, sorted [start, end] cell spans. */
interface Raster {
  angle: number;
  /** Width/height in cells. */
  w: number;
  h: number;
  /** spans[row] = flat [s0, e0, s1, e1, …], inclusive. */
  spans: Int32Array[];
  /** Rotated-shape coordinate of cell (0,0)'s lower-left corner. */
  ox: number;
  oy: number;
  cells: number;
}

function rasterize(
  shape: NestShape,
  angle: number,
  grow: number,
  c: number,
  withHoles: boolean,
): Raster | null {
  const rotated = placeShape(shape, { angle, x: 0, y: 0 });
  const grown = offsetPolygons(windForFill(rotated, withHoles), grow, {
    join: "round",
    arcTolerance: Math.max(0.01, c / 8),
  });
  if (grown.length === 0) return null;
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const r of grown)
    for (const p of r) {
      if (p.x < x0) x0 = p.x;
      if (p.y < y0) y0 = p.y;
      if (p.x > x1) x1 = p.x;
      if (p.y > y1) y1 = p.y;
    }
  const w = Math.max(1, Math.ceil((x1 - x0) / c));
  const h = Math.max(1, Math.ceil((y1 - y0) / c));
  const spans: Int32Array[] = [];
  let cells = 0;
  let maxE = -1;
  const xs: number[] = [];
  for (let r = 0; r < h; r++) {
    const y = y0 + (r + 0.5) * c;
    xs.length = 0;
    for (const ring of grown) {
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const a = ring[j];
        const b = ring[i];
        // Half-open in y, so a vertex on the scanline is counted once.
        if (a.y <= y !== b.y <= y) xs.push(a.x + ((y - a.y) / (b.y - a.y)) * (b.x - a.x));
      }
    }
    xs.sort((p, q) => p - q);
    const row: number[] = [];
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const s = Math.max(0, Math.ceil((xs[k] - x0) / c - 0.5));
      const e = Math.min(w - 1, Math.floor((xs[k + 1] - x0) / c - 0.5));
      if (s > e) continue;
      if (row.length > 0 && s <= row[row.length - 1] + 1) {
        row[row.length - 1] = Math.max(row[row.length - 1], e);
      } else row.push(s, e);
    }
    for (let k = 0; k < row.length; k += 2) {
      cells += row[k + 1] - row[k] + 1;
      if (row[k + 1] > maxE) maxE = row[k + 1];
    }
    spans.push(Int32Array.from(row));
  }
  if (cells === 0) return null;
  return { angle, w: Math.max(w, maxE + 1), h, spans, ox: x0, oy: y0, cells };
}

/**
 * One sheet's occupancy. `run[cell]` is the length of the run the cell starts,
 * looking right: positive for that many free cells, negative for that many
 * occupied ones. A failed test then jumps a whole occupied run at once instead
 * of crawling across it a cell at a time — on a mostly full sheet, the
 * difference between seconds and a blink.
 */
class SheetGrid {
  readonly occ: Uint8Array;
  readonly run: Int32Array;
  free: number;
  constructor(
    readonly gw: number,
    readonly gh: number,
  ) {
    this.occ = new Uint8Array(gw * gh);
    this.run = new Int32Array(gw * gh);
    this.free = gw * gh;
    for (let j = 0; j < gh; j++) this.recomputeRow(j);
  }

  private recomputeRow(j: number): void {
    const base = j * this.gw;
    let free = 0;
    let used = 0;
    for (let i = this.gw - 1; i >= 0; i--) {
      if (this.occ[base + i]) {
        free = 0;
        used++;
        this.run[base + i] = -used;
      } else {
        used = 0;
        free++;
        this.run[base + i] = free;
      }
    }
  }

  /**
   * 0 when `r` fits with its cell (0,0) at (i, j); otherwise how far right to
   * move before it could. A span [s, e] blocked at an occupied cell b keeps
   * covering some cell of b's occupied run until its start passes the run's
   * end, so every offset short of the returned one fails the same way.
   */
  test(r: Raster, i: number, j: number): number {
    for (let q = 0; q < r.h; q++) {
      const row = r.spans[q];
      const base = (j + q) * this.gw + i;
      for (let k = 0; k < row.length; k += 2) {
        const s = row[k];
        const need = row[k + 1] - s + 1;
        const v = this.run[base + s];
        if (v >= need) continue;
        if (v <= 0) return -v; // the span starts on an occupied run
        return v - this.run[base + s + v]; // a free stretch, then an occupied run
      }
    }
    return 0;
  }

  place(r: Raster, i: number, j: number): void {
    for (let q = 0; q < r.h; q++) {
      const row = r.spans[q];
      const base = (j + q) * this.gw + i;
      for (let k = 0; k < row.length; k += 2)
        for (let x = row[k]; x <= row[k + 1]; x++) this.occ[base + x] = 1;
      this.recomputeRow(j + q);
    }
    this.free -= r.cells;
  }
}

interface Spot {
  i: number;
  j: number;
  /** Top edge, in cells: lower is better. */
  score: number;
}

/**
 * The best spot for one raster: the lowest top edge, then the leftmost. Rows
 * are walked upward, so the first row with a fit settles it. `beat` is the
 * best found so far in another turn of the same part.
 */
function bestSpot(g: SheetGrid, r: Raster, beat: Spot | null): Spot | null {
  if (r.w > g.gw || r.h > g.gh || r.cells > g.free) return null;
  for (let j = 0; j + r.h <= g.gh; j++) {
    if (beat && j + r.h > beat.score) return null;
    let i = 0;
    while (i + r.w <= g.gw) {
      if (beat && j + r.h === beat.score && i >= beat.i) break;
      const skip = g.test(r, i, j);
      if (skip === 0) return { i, j, score: j + r.h };
      i += skip;
    }
  }
  return null;
}

/** Swap x and y: a mirror about the diagonal. */
const swapXY = (p: Vec2): Vec2 => ({ x: p.y, y: p.x });

export function nestParts(items: readonly NestItem[], opts: NestOptions): NestResult {
  // Parts pack toward the start of the sheet's LONG side, so what is left is
  // one solid offcut at the far end rather than strips along every edge. The
  // packer itself always works up the rows, which is what lets the first row
  // with a fit end the search; a landscape sheet is solved mirrored about the
  // diagonal and mirrored back. Mirroring twice is a pure rotation (a part at
  // θ in the mirrored frame is at −θ in the real one), so nothing ever comes
  // back flipped.
  if (opts.sheetW <= opts.sheetH) return nestUpward(items, opts);
  const mirrored = items.map((it) => ({
    id: it.id,
    shape: { outer: it.shape.outer.map(swapXY), holes: it.shape.holes.map((h) => h.map(swapXY)) },
    ...(it.rotations ? { rotations: it.rotations.map((a) => -a) } : {}),
  }));
  const res = nestUpward(mirrored, {
    ...opts,
    sheetW: opts.sheetH,
    sheetH: opts.sheetW,
    rotations: opts.rotations.map((a) => -a),
  });
  return {
    ...res,
    placements: res.placements.map((pl) => ({
      ...pl,
      angle: ((((-pl.angle / 90) % 4) + 4) % 4) * 90,
      x: pl.y,
      y: pl.x,
    })),
  };
}

function nestUpward(items: readonly NestItem[], opts: NestOptions): NestResult {
  const c = opts.cell && opts.cell > 0 ? opts.cell : defaultCell(opts.sheetW, opts.sheetH);
  const half = Math.max(0, opts.spacing) / 2;
  // The grid covers where a part's half-spacing region may go: the sheet less
  // (margin − half), so the MATERIAL ends up at least `margin` from the edge.
  const inset = Math.max(0, opts.margin) - half;
  const gw = Math.floor((opts.sheetW - 2 * inset) / c + 1e-9);
  const gh = Math.floor((opts.sheetH - 2 * inset) / c + 1e-9);
  const grow = half + c * Math.SQRT1_2;
  const norm = (a: number) => (((Math.round(a / 90) % 4) + 4) % 4) * 90;
  const rotations = [...new Set(opts.rotations.map(norm))];
  if (rotations.length === 0) rotations.push(0);
  const maxSheets = opts.maxSheets ?? 50;

  const tooBig: string[] = [];
  const fitsTurned: string[] = [];
  const fits = (r: Raster | null): r is Raster =>
    r !== null && gw > 0 && gh > 0 && r.w <= gw && r.h <= gh;
  const queue: { id: string; rasters: Raster[] }[] = [];
  for (const it of items) {
    const own = it.rotations?.map(norm);
    const allowed = own ? rotations.filter((a) => own.includes(a)) : rotations;
    const rasters = allowed
      .map((a) => rasterize(it.shape, a, grow, c, opts.useHoles === true))
      .filter(fits);
    if (rasters.length === 0) {
      tooBig.push(it.id);
      const others = [0, 90, 180, 270].filter((a) => !allowed.includes(a));
      if (others.some((a) => fits(rasterize(it.shape, a, grow, c, opts.useHoles === true))))
        fitsTurned.push(it.id);
    } else queue.push({ id: it.id, rasters });
  }
  // Largest first: the big parts decide the layout, the small ones fill the gaps.
  queue.sort((a, b) => b.rasters[0].cells - a.rasters[0].cells || (a.id < b.id ? -1 : 1));

  const placements: NestPlacement[] = [];
  let remaining = queue;
  let sheet = 0;
  while (remaining.length > 0 && sheet < maxSheets) {
    const g = new SheetGrid(gw, gh);
    const next: typeof remaining = [];
    for (const it of remaining) {
      let pick: { r: Raster; s: Spot } | null = null;
      for (const r of it.rasters) {
        const s = bestSpot(g, r, pick?.s ?? null);
        if (s) pick = { r, s };
      }
      if (!pick) {
        next.push(it);
        continue;
      }
      g.place(pick.r, pick.s.i, pick.s.j);
      placements.push({
        id: it.id,
        sheet,
        angle: pick.r.angle,
        x: inset + pick.s.i * c - pick.r.ox,
        y: inset + pick.s.j * c - pick.r.oy,
      });
    }
    if (next.length === remaining.length) break; // nothing fits an empty sheet — cannot happen, guarded anyway
    remaining = next;
    sheet++;
  }
  compact(items, placements, opts, c);
  return {
    placements,
    tooBig,
    fitsTurned,
    overflow: remaining.map((r) => r.id),
    sheets: sheet,
    cell: c,
  };
}

/**
 * Slide every placed part toward the start of the sheet — down, then left —
 * until it is EXACTLY `spacing` from whatever it meets.
 *
 * The grid only promises at least the gap: grown by half a cell diagonal and
 * snapped to whole cells, neighbours land up to two-and-a-half cells further
 * apart than asked. At a 6.35mm gap that was 7.2mm cut, which is no longer one
 * shared cut line but two passes down one strip — and pre-flight said so,
 * advising the gap the user had already set. Measured here with the same exact
 * polygon test as {@link verifyNest} (a hair stricter), so a part only ever
 * moves into space that check would pass; a slide that would bring it closer
 * than `spacing` to anything, or past the margin, is never taken.
 *
 * Down first, then left, part by part from the start of the sheet: what a part
 * slides against has already been tightened.
 */
function compact(
  items: readonly NestItem[],
  placements: NestPlacement[],
  opts: NestOptions,
  c: number,
): void {
  if (placements.length === 0) return;
  const byId = new Map(items.map((it) => [it.id, it]));
  // A hundredth over half the gap: the round joins are chords inside the true
  // arc (arcTolerance), and this keeps every result clear of verifyNest's line.
  const half = Math.max(0, opts.spacing) / 2 + 0.01;
  // More than the grid can overshoot by between neighbours (half a diagonal
  // each side, plus a cell of snapping)...
  const overshoot = 3 * c;
  const parts = placements.map((pl) => {
    const shape = placeShape(byId.get(pl.id)!.shape, pl);
    const rings = windForFill(shape, true);
    const grown =
      half > 0 ? offsetPolygons(rings, half, { join: "round", arcTolerance: 0.01 }) : rings;
    return { pl, grown, box: bboxOf([shape.outer]), gbox: bboxOf(grown) };
  });
  const shifted = (rs: Vec2[][], dx: number, dy: number) =>
    rs.map((r) => r.map((p) => ({ x: p.x + dx, y: p.y + dy })));
  for (const axis of ["y", "x"] as const) {
    // Nearest the start of THIS slide first, so what it meets is already tight.
    const key = (k: number) => (axis === "x" ? parts[k].box.x0 : parts[k].box.y0);
    const order = parts
      .map((_, k) => k)
      .sort((a, b) => parts[a].pl.sheet - parts[b].pl.sheet || key(a) - key(b));
    // ...plus however far anything before it has already slid: a part that
    // moves down opens the gap above it by exactly that much, so up a column
    // of parts the slack adds up.
    let slid = 0;
    let sheetNow = -1;
    for (const i of order) {
      const P = parts[i];
      if (P.pl.sheet !== sheetNow) {
        sheetNow = P.pl.sheet;
        slid = 0;
      }
      const lower = axis === "x" ? P.box.x0 : P.box.y0;
      const room = Math.min(overshoot + slid, lower - Math.max(0, opts.margin));
      if (!(room > 1e-4)) continue;
      // Only what this part could reach on its way.
      const near = parts.filter(
        (Q, k) =>
          k !== i &&
          Q.pl.sheet === P.pl.sheet &&
          Q.gbox.x0 <= P.gbox.x1 &&
          Q.gbox.x1 >= P.gbox.x0 - (axis === "x" ? room : 0) &&
          Q.gbox.y0 <= P.gbox.y1 &&
          Q.gbox.y1 >= P.gbox.y0 - (axis === "y" ? room : 0),
      );
      const overlap = (g: Vec2[][], Q: (typeof parts)[number]) =>
        Math.abs(intersectPolygonSets(g, Q.grown).reduce((a, r) => a + signedArea(r), 0));
      // What each neighbour overlaps already. The grid can leave one inside
      // the extra hundredth above (it is still a full gap away): the slide
      // may not make any of these grow, which is what getting closer does.
      const base = near.map((Q) => overlap(P.grown, Q));
      const clear = (t: number): boolean => {
        const g = axis === "x" ? shifted(P.grown, -t, 0) : shifted(P.grown, 0, -t);
        return near.every((Q, k) => overlap(g, Q) <= base[k] + 1e-6);
      };
      let lo = 0;
      let hi = room;
      if (clear(hi)) lo = hi;
      else
        for (let n = 0; n < 16; n++) {
          const mid = (lo + hi) / 2;
          if (clear(mid)) lo = mid;
          else hi = mid;
        }
      if (lo <= 0) continue;
      slid = Math.max(slid, lo);
      const dx = axis === "x" ? -lo : 0;
      const dy = axis === "y" ? -lo : 0;
      P.pl.x += dx;
      P.pl.y += dy;
      P.grown = shifted(P.grown, dx, dy);
      P.box = { x0: P.box.x0 + dx, y0: P.box.y0 + dy, x1: P.box.x1 + dx, y1: P.box.y1 + dy };
      P.gbox = { x0: P.gbox.x0 + dx, y0: P.gbox.y0 + dy, x1: P.gbox.x1 + dx, y1: P.gbox.y1 + dy };
    }
  }
}

function bboxOf(rings: Vec2[][]): { x0: number; y0: number; x1: number; y1: number } {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const r of rings)
    for (const p of r) {
      if (p.x < x0) x0 = p.x;
      if (p.y < y0) y0 = p.y;
      if (p.x > x1) x1 = p.x;
      if (p.y > y1) y1 = p.y;
    }
  return { x0, y0, x1, y1 };
}

/**
 * Exact check of a nest, independent of the grid: every part inside its sheet
 * by `margin`, and every two parts on a sheet at least `spacing` apart. Returns
 * one line per breach; empty means the nest is safe to cut.
 *
 * Gaps are measured between MATERIAL, holes included: a part inside another's
 * cut-out is fine when it clears the cut-out's edge.
 */
export function verifyNest(
  items: readonly NestItem[],
  placements: readonly NestPlacement[],
  opts: Pick<NestOptions, "sheetW" | "sheetH" | "spacing" | "margin">,
  tol = 1e-3,
): string[] {
  const byId = new Map(items.map((it) => [it.id, it]));
  const problems: string[] = [];
  const placed = placements.map((pl) => {
    const shape = placeShape(byId.get(pl.id)!.shape, pl);
    const rings = windForFill(shape, true);
    return { pl, rings, box: bboxOf([shape.outer]) };
  });
  for (const p of placed) {
    const b = p.box;
    if (
      b.x0 < opts.margin - tol ||
      b.y0 < opts.margin - tol ||
      b.x1 > opts.sheetW - opts.margin + tol ||
      b.y1 > opts.sheetH - opts.margin + tol
    )
      problems.push(
        `${p.pl.id} is closer than ${opts.margin}mm to the edge of sheet ${p.pl.sheet + 1}`,
      );
  }
  const half = Math.max(0, opts.spacing / 2 - tol);
  const grown = placed.map((p) =>
    half > 0 ? offsetPolygons(p.rings, half, { join: "round", arcTolerance: 0.01 }) : p.rings,
  );
  for (let a = 0; a < placed.length; a++) {
    for (let b = a + 1; b < placed.length; b++) {
      const A = placed[a];
      const B = placed[b];
      if (A.pl.sheet !== B.pl.sheet) continue;
      const s = opts.spacing;
      if (A.box.x0 > B.box.x1 + s || B.box.x0 > A.box.x1 + s) continue;
      if (A.box.y0 > B.box.y1 + s || B.box.y0 > A.box.y1 + s) continue;
      const overlap = intersectPolygonSets(grown[a], grown[b]);
      const area = Math.abs(overlap.reduce((acc, r) => acc + signedArea(r), 0));
      if (area > tol) problems.push(`${A.pl.id} and ${B.pl.id} are closer than ${s}mm`);
    }
  }
  return problems;
}
