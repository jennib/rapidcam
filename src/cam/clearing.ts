/**
 * Contour-parallel (offset) pocket clearing.
 *
 * Instead of zig-zag raster rows — which slot at full width on direction
 * reversals and must lift/rapid every time a row crosses an island — this
 * generates concentric offset loops of the cuttable region. Because the loops
 * are produced by repeatedly shrinking the region (outer wall inward, island
 * walls outward) with Clipper2, they naturally wrap around islands with NO
 * lifting, and the region splitting/merging topology is handled for free.
 *
 * Loops are then ordered innermost-first (so the final pass is the outer wall,
 * for a clean finish) and linked with short feed moves wherever the gap is
 * already cleared by the previous loop's cut swath; otherwise the tool lifts.
 */
import type { Vec2 } from "../core/vec2";
import { SMALLEST_ARC } from "./arcfit";
import { clipDifference, clipOffset } from "./clip";
import { signedArea } from "./offset";

/** One run of cutting to do at the current depth, plus how to get to it. */
export interface ClearingMove {
  /** Path vertices, rotated so [0] is the entry point (nearest to the previous move). */
  loop: Vec2[];
  /**
   * Whether `loop` closes back on itself. Contour-parallel clearing only ever
   * produces closed loops; adaptive clearing also produces open runs of
   * trochoidal circles, which must not be closed by the emitter — the closing
   * move would cut straight back across the pass.
   */
  closed?: boolean;
  /**
   * true  → feed straight from the previous loop's end into this loop (the gap
   *         is already cleared by the previous swath, so it's safe at depth).
   * false → lift to safe Z, rapid over, and ramp/plunge back down.
   */
  link: boolean;
}

const ccwize = (pts: Vec2[]): Vec2[] => (signedArea(pts) >= 0 ? pts : [...pts].reverse());
const dist2 = (a: Vec2, b: Vec2): number => (a.x - b.x) ** 2 + (a.y - b.y) ** 2;

/** Offset a set of region paths (with holes) by `delta` mm. */
function inflate(paths: Vec2[][], delta: number): Vec2[][] {
  const valid = paths.filter((p) => p.length >= 3);
  if (valid.length === 0) return [];
  return clipOffset(valid, delta);
}

/** Nearest point ON the loop's edges (not just a vertex) to p. */
function nearestPointOnLoop(loop: Vec2[], p: Vec2): { point: Vec2; seg: number; d2: number } {
  let best = { point: loop[0], seg: 0, d2: Infinity };
  for (let i = 0; i < loop.length; i++) {
    const a = loop[i],
      b = loop[(i + 1) % loop.length];
    const dx = b.x - a.x,
      dy = b.y - a.y;
    const len2 = dx * dx + dy * dy;
    const t =
      len2 < 1e-12 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2));
    const point = { x: a.x + t * dx, y: a.y + t * dy };
    const d = dist2(point, p);
    if (d < best.d2) best = { point, seg: i, d2: d };
  }
  return best;
}

/** Rotate a closed loop so it starts at `point`, which lies on edge `seg`. */
function rotateLoopAtPoint(loop: Vec2[], seg: number, point: Vec2): Vec2[] {
  const rotated = [point, ...loop.slice(seg + 1), ...loop.slice(0, seg + 1)];
  // Drop a duplicate if the entry point coincides with the next vertex.
  return rotated;
}

/** Segment a→b intersects edge c→d (proper or touching). */
function segmentsIntersect(a: Vec2, b: Vec2, c: Vec2, d: Vec2): boolean {
  const o = (p: Vec2, q: Vec2, r: Vec2) => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
  const o1 = o(a, b, c),
    o2 = o(a, b, d),
    o3 = o(c, d, a),
    o4 = o(c, d, b);
  return o1 > 0 !== o2 > 0 && o3 > 0 !== o4 > 0;
}

function segmentCrossesAnyPolygon(a: Vec2, b: Vec2, polys: Vec2[][]): boolean {
  for (const poly of polys) {
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      if (segmentsIntersect(a, b, poly[j], poly[i])) return true;
    }
  }
  return false;
}

/**
 * Decide whether feeding straight from `a` (on the just-cut loop) to `b` (on the
 * next loop) is safe at depth. Because `a` lies on the previous loop, every point
 * of the segment is within |a−b| of `a`; so if |a−b| ≤ toolR the whole segment
 * lies inside that loop's cut swath (already cleared). The only extra risks are
 * the straight hop clipping an un-cut island wall or poking outside the pocket
 * wall, so we also reject segments that cross a keep-out or the outer boundary.
 * When unsure, the caller lifts — lifting is always safe.
 *
 * The outermost ring IS the boundary, so a hop to it ends on the line it must not cross, and
 * rounding decided whether it did: the same pocket drawn 16 mm over lifted there, ramped in
 * again and went one more time round. So the hop is looked at up to just short of its end.
 */
function linkIsSafe(
  a: Vec2,
  b: Vec2,
  toolR: number,
  boundaries: Vec2[][],
  keepouts: Vec2[][],
): boolean {
  if (dist2(a, b) > toolR * toolR) return false;
  const len = Math.sqrt(dist2(a, b));
  if (len <= HOP_END) return true;
  const t = 1 - HOP_END / len;
  const end = { x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) };
  if (segmentCrossesAnyPolygon(a, end, keepouts)) return false;
  if (segmentCrossesAnyPolygon(a, end, boundaries)) return false;
  return true;
}

/** How short of its end a hop is looked at (mm): far more than the ring's own points are rounded by. */
const HOP_END = 0.02;

/**
 * Generate ordered contour-parallel clearing moves for a pocket.
 *
 * @param outer    Raw pocket boundary polygon (any winding).
 * @param holes    Raw island polygons (any winding); the tool stays clear of these.
 * @param toolR    Tool radius (mm).
 * @param stepover Radial step between concentric loops (mm), 0 < stepover.
 * @returns Ordered loops with link flags, or [] if the pocket is too small.
 */
/**
 * Where the tool CENTRE may legally sit: the wall inset by a tool radius, minus
 * every island grown by one. Shared with adaptive clearing, which needs the same
 * boundary to keep its trochoidal circles off the walls.
 */
export function cuttableRegion(outer: Vec2[], holes: Vec2[][], toolR: number): Vec2[][] {
  const boundaries = inflate([ccwize(outer)], -toolR);
  if (boundaries.length === 0) return []; // smaller than the tool
  const keepouts = holes.flatMap((h) => (h.length >= 3 ? inflate([ccwize(h)], toolR) : []));
  return keepouts.length > 0 ? clipDifference(boundaries, keepouts) : boundaries;
}

/**
 * How close to an exact fit a bit must be for Pocket to cut a slot it would
 * otherwise call too small: 10 µm, the same tolerance the reachability check
 * (`machinability.ts`, `MORPH_EPS`) gives an exact fit. A bit wider than the
 * slot by more than this is still refused, because cutting it would make the
 * slot wider than drawn.
 */
export const EXACT_FIT_EPS = 0.01;

/** What rounding can add to or take off a radius (mm): a few steps of the grid (`clip.ts`). */
const GRID_NOISE = 0.0003;

/**
 * How far (mm) a slot's wall may be from where the bit's side runs, for the slot to be an
 * exact fit: half of {@link EXACT_FIT_EPS}, which is over the whole width. Rounding is let
 * off on top, or a slot right at the limit would be cut at one angle and refused at
 * another, so where it really ends is about 0.0005 mm past it.
 */
const SLOT_EPS = EXACT_FIT_EPS / 2 + GRID_NOISE;

/**
 * How much smaller (mm, radius) to take the bit when asking what it leaves in a pocket that
 * {@link exactFit} cuts. A hair more than that itself allows: at the limit there is a line
 * left for the bit's centre and no area, and a slot that is cut was called unreachable.
 */
export const SLOT_CHECK_EPS = SLOT_EPS + GRID_NOISE;

/**
 * The shortest path (mm) worth ramping or spiralling down along. On less the bit only
 * shivers in one spot: a loop a few microns round has to be gone round thousands of times
 * to come down at the angle asked for, and the program was 100,000 lines of it.
 */
export const shortestRampFor = (toolR: number): number => Math.min(1, toolR / 2);

/**
 * Whether a bit has room to go round in a hole of radius `r`. The circle its centre makes
 * has to be one a machine can follow ({@link SMALLEST_ARC}). A hole closer than that to the
 * bit's own size is a drill's. The program, the preview and the check before export all
 * ask here.
 */
export const roundHoleFits = (r: number, toolR: number): boolean => r - toolR >= SMALLEST_ARC - 1e-9;

/** Distance from p to the polyline `run` (open). */
function distToRun(p: Vec2, run: Vec2[]): number {
  let best = Infinity;
  for (let i = 0; i + 1 < run.length; i++) {
    const a = run[i],
      b = run[i + 1];
    const dx = b.x - a.x,
      dy = b.y - a.y;
    const len2 = dx * dx + dy * dy;
    const t =
      len2 < 1e-12 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2));
    best = Math.min(best, Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy)));
  }
  return best;
}

/**
 * Whether a bit has room to move in a pocket, other than along a slot its own width
 * ({@link exactFit}). An area no thicker than the rounding is not room: at an exact fit it
 * is there or not by chance, so a square hole the bit's own size was cut at one angle and
 * refused at another. The program, the preview and the check before export all ask here.
 */
export const hasRoom = (outer: Vec2[], holes: Vec2[][], toolR: number): boolean =>
  cuttableRegion(outer, holes, toolR + GRID_NOISE).length > 0;

/**
 * Where the bit's centre goes in a pocket exactly as wide as the bit, a ¼" dado and a ¼"
 * end mill: loops with next to nothing inside, there and back along the centre line. None
 * if the pocket isn't one.
 *
 * {@link cuttableRegion} insets the walls by a full radius, and at an exact fit
 * the opposite walls meet: no area, so every strategy reports "too small". But
 * the bit fits — centred, it touches both walls. Insetting by a little less than a
 * radius leaves a sliver around the slot's centre line, and the thinnest sliver that is
 * still all there ({@link thinnest}) is the path.
 *
 * "Exactly" is {@link EXACT_FIT_EPS} either way, over the whole width. A bit wider than
 * the slot by more is refused. In a slot wider than the bit by more, the clearers go up
 * one side and down the other; with less than that to gain, it is the same cut twice.
 *
 * A hole that is the bit's size every way round is not a slot. It has no length to
 * go along, and it is a drill's.
 */
export function exactFit(outer: Vec2[], holes: Vec2[][], toolR: number): Vec2[][] {
  if (outer.length < 3 || toolR <= EXACT_FIT_EPS) return [];
  const none = toolR + SLOT_EPS;
  const least = toolR - SLOT_EPS;
  if (cuttableRegion(outer, holes, none).length > 0) return [];
  // Only the outer boundaries: a ring groove's sliver also has a hole loop, which runs
  // alongside its outer loop no more than the sliver's width away. A loop so thin that
  // rounding has turned it inside out goes too.
  const slivers = (r: number): Vec2[][] =>
    cuttableRegion(outer, holes, r).filter((l) => l.length >= 3 && signedArea(l) > 0 && !isPoint(l));
  return thinnest(slivers, least, none, toolR);
}

/**
 * The cut for a pocket exactly as wide as the bit (see {@link exactFit}), or [].
 *
 * A sliver with no branches is cut as ONE open run, end to end, rather than
 * traced round — tracing the thin loop would cut every depth twice. A branched
 * sliver (a T, a ring groove) has no single end-to-end run, so it is traced as
 * its closed loop: correct, only slower.
 */
export function exactFitSlot(outer: Vec2[], holes: Vec2[][], toolR: number): ClearingMove[] {
  return exactFit(outer, holes, toolR).map((loop) => {
    const run = openRunOf(loop);
    return run ? { loop: withoutEndCrumbs(run), closed: false, link: false } : { loop, link: false };
  });
}

/**
 * The region at the largest radius from `least` up that still reaches everywhere the one at
 * `least` does, asked every `step` of the way: one side of a ring can go before the rest.
 * Its two sides are then next to nothing apart, so either is the middle of the slot, where
 * a wider one's is off to one side by half its width.
 */
function thinnest(
  regionAt: (r: number) => Vec2[][],
  least: number,
  none: number,
  step: number,
): Vec2[][] {
  let best = regionAt(least);
  const all = best.flatMap((l) =>
    l.flatMap((a, i) => {
      const b = l[(i + 1) % l.length];
      const n = Math.ceil(Math.sqrt(dist2(a, b)) / step);
      return Array.from({ length: n }, (_, k) => ({
        x: a.x + ((b.x - a.x) * k) / n,
        y: a.y + ((b.y - a.y) * k) / n,
      }));
    }),
  );
  let [lo, hi] = [least, none];
  while (all.length > 0 && hi - lo > GRID_NOISE / 2) {
    const mid = (lo + hi) / 2;
    const region = regionAt(mid);
    const closed = region.map((l) => [...l, l[0]]);
    if (all.every((p) => closed.some((l) => distToRun(p, l) <= 4 * EXACT_FIT_EPS))) {
      best = region;
      lo = mid;
    } else hi = mid;
  }
  return best;
}

/** Whether nothing in `loop` is farther apart than the tolerance reaches: no length to cut along. */
const isPoint = (loop: Vec2[]): boolean =>
  loop.every((a) => loop.every((b) => dist2(a, b) <= (3 * EXACT_FIT_EPS) ** 2));

/** A run without the step across the sliver at either end, which is microns long. */
function withoutEndCrumbs(run: Vec2[]): Vec2[] {
  const [a, b] = [run[0], run[run.length - 1]];
  const clear = (p: Vec2, q: Vec2): boolean => dist2(p, q) > EXACT_FIT_EPS ** 2;
  // Only as far in as the crumbs go: a run may come by its own end again on the way, and
  // without that point it would cut the corner, through whatever stands there.
  let [i, j] = [1, run.length - 1];
  while (i < j && !clear(run[i], a)) i++;
  while (j > i && !clear(run[j - 1], b)) j--;
  return [a, ...run.slice(i, j), b];
}

/**
 * The sliver as an open run between its two farthest-apart vertices, or null
 * when one run cannot cover it (it branches, or it closes on itself).
 */
function openRunOf(loop: Vec2[]): Vec2[] | null {
  const n = loop.length;
  let bi = 0,
    bj = 0,
    best = -1;
  for (let i = 0; i < n; i++)
    for (let j = i + 1; j < n; j++) {
      const d = dist2(loop[i], loop[j]);
      if (d > best) {
        best = d;
        bi = i;
        bj = j;
      }
    }
  const run = loop.slice(bi, bj + 1);
  const rest = [...loop.slice(bj), ...loop.slice(0, bi + 1)];
  // Every vertex of the other side must lie across the sliver from the run.
  const tol = 4 * EXACT_FIT_EPS;
  return rest.every((p) => distToRun(p, run) <= tol) ? run : null;
}

/**
 * Concentric rings of `region`, shrinking by `stepover` until nothing is left.
 * Each is re-offset from the original rather than from its predecessor, so the
 * rounding error of one step can't accumulate across forty of them.
 */
export function concentricRings(region: Vec2[][], stepover: number): { k: number; loop: Vec2[] }[] {
  const rings: { k: number; loop: Vec2[] }[] = [];
  if (region.length === 0 || stepover <= 0) return rings;
  // Safety cap from the bounding-box diagonal so we always terminate.
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  for (const p of region.flat()) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  const cap = Math.ceil(Math.hypot(maxX - minX, maxY - minY) / stepover) + 2;
  for (let k = 0; k <= cap; k++) {
    const off = k === 0 ? region : inflate(region, -k * stepover);
    if (off.length === 0) break;
    for (const loop of off) if (loop.length >= 3) rings.push({ k, loop });
  }
  return rings;
}

export function contourParallelClear(
  outer: Vec2[],
  holes: Vec2[][],
  toolR: number,
  stepover: number,
): ClearingMove[] {
  if (outer.length < 3 || toolR <= 0 || stepover <= 0) return [];

  const areaPaths = cuttableRegion(outer, holes, toolR);
  if (areaPaths.length === 0) return [];
  const boundaries = inflate([ccwize(outer)], -toolR);
  const keepouts = holes.flatMap((h) => (h.length >= 3 ? inflate([ccwize(h)], toolR) : []));

  const rings = withoutSpecks(concentricRings(areaPaths, stepover), toolR, stepover);
  return orderRings(rings, toolR, boundaries, keepouts);
}

/**
 * `rings` without the innermost ones that are next to nothing across. What is left in the
 * middle of a pocket after the last whole step is often a speck, and it was where the bit
 * went in, by spiralling round it. The ring outside it is one stepover away and sweeps a
 * whole radius, so when that is enough the speck is cut already.
 */
function withoutSpecks(
  rings: { k: number; loop: Vec2[] }[],
  toolR: number,
  stepover: number,
): { k: number; loop: Vec2[] }[] {
  const small = shortestRampFor(toolR);
  if (stepover + small / 2 > toolR) return rings;
  const around = (l: Vec2[]): number =>
    l.reduce((sum, p, i) => sum + Math.sqrt(dist2(p, l[(i + 1) % l.length])), 0);
  return rings.filter(({ k, loop }) => k === 0 || around(loop) >= small);
}

/**
 * Clear a region the caller has already worked out the tool CENTRE may occupy,
 * rather than one bounded by walls.
 *
 * Rest machining needs this: the leftover in a corner is bounded by air the
 * roughing pass made, not by a wall, so the centre is free to sit outside it and
 * insetting by a tool radius — which is what {@link contourParallelClear} does —
 * finds nowhere to go. Passing the centre set directly also keeps the pass
 * minimal: rings inside it sweep the leftover and a tool radius of margin,
 * instead of a padded box around it.
 */
export function clearCentreRegion(
  centreRegion: Vec2[][],
  toolR: number,
  stepover: number,
  keepouts: Vec2[][] = [],
): ClearingMove[] {
  if (centreRegion.length === 0 || toolR <= 0 || stepover <= 0) return [];
  const rings = withoutSpecks(concentricRings(centreRegion, stepover), toolR, stepover);
  return orderRings(rings, toolR, centreRegion, keepouts);
}

function orderRings(
  rings: { k: number; loop: Vec2[] }[],
  toolR: number,
  boundaries: Vec2[][],
  keepouts: Vec2[][],
): ClearingMove[] {
  if (rings.length === 0) return [];

  // Order innermost-first (largest k) via greedy nearest-neighbour, so the very
  // last loop cut is the outer wall (ring 0) — best surface finish. We link to
  // the nearest POINT on the next loop (≈ one stepover away, radially), which is
  // inside the previous loop's cut swath and therefore safe to feed across.
  const remaining = rings.slice().sort((a, b) => b.k - a.k);
  const moves: ClearingMove[] = [];
  let cur: Vec2 | null = null;

  while (remaining.length > 0) {
    let pick = 0;
    let pickNearest = nearestPointOnLoop(remaining[0].loop, cur ?? remaining[0].loop[0]);
    if (cur) {
      let bestD = Infinity;
      for (let i = 0; i < remaining.length; i++) {
        const np = nearestPointOnLoop(remaining[i].loop, cur);
        if (np.d2 < bestD) {
          bestD = np.d2;
          pick = i;
          pickNearest = np;
        }
      }
    }
    const chosen = remaining.splice(pick, 1)[0];
    const loop: Vec2[] = cur
      ? rotateLoopAtPoint(chosen.loop, pickNearest.seg, pickNearest.point)
      : chosen.loop.slice();
    const link = cur !== null && linkIsSafe(cur, loop[0], toolR, boundaries, keepouts);
    moves.push({ loop, link });
    cur = loop[0]; // a closed loop returns to its start
  }

  return moves;
}
