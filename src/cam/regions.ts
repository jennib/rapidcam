/**
 * Flood-fill style region picking over the planar arrangement of closed loops.
 *
 * A "region" is the enclosed face of the drawing containing a given point —
 * bounded by the nearest geometry in every direction, exactly like a paint
 * bucket fill. Overlapping shapes therefore yield multiple pickable faces
 * (e.g. two overlapping rectangles → each crescent and the intersection), and
 * shapes fully inside a face become its holes (islands).
 */

import type { Vec2 } from "../core/vec2";
import type { CADDocument } from "../model/document";
import { COARSE_DECIMALS, clipDifference, clipIntersection } from "./clip";
import { collectClosedLoops, pointInPolygon, type RegionLoop } from "./loops";
import { offsetPolygons, signedArea } from "./offset";
import { regionRefSubId, type RegionRef } from "./types";

export interface PickedRegion {
  outer: Vec2[];
  holes: Vec2[][];
  /** ids of the loops that bound the region (for entity highlighting). */
  loopIds: string[];
}

/** Order-independent key for a loop's entity-id set, for matching across reflow. */
const loopKey = (ids: readonly string[]): string => [...ids].sort().join("\u0000");

/**
 * How a loop is named inside a stored {@link RegionRef}. Normally its entity-id
 * set; a loop that is one of several from the SAME entity (a text glyph contour
 * or counter) is named by its `sub` index instead, so the ref picks out that one
 * contour rather than matching every letter of the string at once.
 *
 * This is the only place the suffix is written, and `regionRefBaseId` the only
 * place it is read — `RegionLoop.ids` itself stays real entity ids, so the
 * fixture, machinability, laser-kerf and highlight lookups need no change.
 */
const loopRefIds = (L: RegionLoop): string[] =>
  L.sub === undefined ? [...L.ids].sort() : [regionRefSubId(L.ids[0], L.sub)];

/** The box round `points`, half a millimetre wider all round. */
function boxOf(points: Vec2[]): { x0: number; y0: number; x1: number; y1: number } {
  const box = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
  for (const { x, y } of points) {
    box.x0 = Math.min(box.x0, x - 0.5);
    box.y0 = Math.min(box.y0, y - 0.5);
    box.x1 = Math.max(box.x1, x + 0.5);
    box.y1 = Math.max(box.y1, y + 0.5);
  }
  return box;
}

/** What is inside every one of `containing` and in none of `others`, or null if nothing is. */
function commonArea(containing: RegionLoop[], others: RegionLoop[], decimals?: number): Vec2[][] | null {
  let shape: Vec2[][] = [containing[0].verts];
  for (let i = 1; i < containing.length; i++) {
    shape = clipIntersection(shape, [containing[i].verts], decimals);
    if (shape.length === 0) return null;
  }
  if (others.length > 0) {
    // On a crowded sheet nearly every other loop is nowhere near this one, and asking
    // the clipper about each of them is what a picked area costs.
    const at = boxOf(shape.flat());
    const near = others.filter((L) => {
      const b = boxOf(L.verts);
      return b.x0 <= at.x1 && at.x0 <= b.x1 && b.y0 <= at.y1 && at.y0 <= b.y1;
    });
    // Subtract only the loops that genuinely cut into the shape. A loop that
    // fully swallows it is an unlisted CONTAINING loop — hand-authored region
    // refs (AI/manual .rcam) often name just the innermost boundary — and
    // subtracting it would erase the region. Seed-picked refs list every
    // containing loop, so nothing qualifies and this changes nothing for them.
    const cutting = near.filter((L) => clipDifference(shape, [L.verts], decimals).length > 0);
    if (cutting.length > 0)
      shape = clipDifference(
        shape,
        cutting.map((L) => L.verts),
        decimals,
      );
  }
  return shape.filter((ring) => ring.length >= 3);
}

/** One enclosed face: the ring round it, and what stands inside. */
interface Face {
  outer: Vec2[];
  holes: Vec2[][];
}

const areaOf = (ring: Vec2[]): number => Math.abs(signedArea(ring));

/**
 * One face of what is inside all of `containing` and none of `others`: the one round
 * `pick` (smallest enclosing ring), or with no point the largest.
 */
function faceOf(
  containing: RegionLoop[],
  others: RegionLoop[],
  pick: Vec2 | null,
  decimals?: number,
): Face | null {
  // The result is a set of non-crossing rings (outers and holes).
  const rings = commonArea(containing, others, decimals);
  if (!rings) return null;
  let outer: Vec2[] | null = null;
  if (pick) {
    const around = rings.filter((ring) => pointInPolygon(pick, ring));
    for (const ring of around) if (!outer || areaOf(ring) < areaOf(outer)) outer = ring;
  } else {
    for (const ring of rings) if (!outer || areaOf(ring) > areaOf(outer)) outer = ring;
  }
  if (!outer) return null;
  const outerRing = outer;
  const inside = rings.filter(
    (ring) =>
      ring !== outerRing &&
      (pick ? !pointInPolygon(pick, ring) : true) &&
      pointInPolygon(ring[0], outerRing),
  );
  const holes = inside.filter(
    (ring) => !inside.some((other) => other !== ring && pointInPolygon(ring[0], other)),
  );
  return { outer: outerRing, holes };
}

/** Half as thick (mm) as rounding to {@link COARSE_DECIMALS} can make a sliver between two outlines. */
const ROUNDED_BY = 0.01;

/** Whether two faces are the same one but for rounding: neither has more than a sliver the other has not. */
function sameFace(a: Face, b: Face): boolean {
  const wound = (ring: Vec2[], ccw: boolean): Vec2[] => (signedArea(ring) > 0 === ccw ? ring : [...ring].reverse());
  const paths = (f: Face): Vec2[][] => [wound(f.outer, true), ...f.holes.map((h) => wound(h, false))];
  const [p, q] = [paths(a), paths(b)];
  const more = (x: Vec2[][], y: Vec2[][]): boolean =>
    offsetPolygons(clipDifference(x, y), -ROUNDED_BY).length > 0;
  return !more(p, q) && !more(q, p);
}

/**
 * Build the picked region from the loops that contain it (`containing`) and the
 * rest (`others`): intersect the containing loops, subtract the others, then pull
 * out one face, the one round `pick` or the largest.
 *
 * WHICH face is decided on the grid it was always decided on. A saved area does not say
 * which of several pieces was picked, or how many there were, and finer rounding changes
 * both: two pieces that were the same size are not, and a bar drawn to a panel's edge but
 * 0.004 mm short of it no longer cuts the panel in two. The pocket in a finished file then
 * moved to the other piece, or spread to both. Finer rounding only says where the walls of
 * that same face are. If it has no such face, the walls stay where they were.
 */
function buildRegion(
  containing: RegionLoop[],
  others: RegionLoop[],
  pick: Vec2 | null,
): PickedRegion | null {
  if (containing.length === 0) return null;
  const chosen = faceOf(containing, others, pick, COARSE_DECIMALS);
  if (!chosen) return null;
  const at = pick ?? interiorPoint(chosen.outer, chosen.holes);
  const sharp = at && faceOf(containing, others, at);
  const { outer, holes } = sharp && sameFace(sharp, chosen) ? sharp : chosen;

  const loopIds = new Set<string>();
  for (const L of containing) for (const id of L.ids) loopIds.add(id);
  // Loops that carve holes or notches into the region: any other loop with a
  // vertex inside the outer ring took part in bounding it.
  for (const L of others)
    if (L.verts.some((v) => pointInPolygon(v, outer))) for (const id of L.ids) loopIds.add(id);

  return { outer, holes, loopIds: [...loopIds] };
}

/**
 * Compute the enclosed region containing `p`, or null if `p` is not inside any
 * loop. Used live while picking, where geometry is static.
 */
export function regionAtPoint(p: Vec2, loops: RegionLoop[]): PickedRegion | null {
  const containing = loops.filter((L) => pointInPolygon(p, L.verts));
  if (containing.length === 0) return null;
  const others = loops.filter((L) => !containing.includes(L));
  return buildRegion(containing, others, p);
}

/**
 * Capture a stable, parametric reference to the face at `p` — the set of loops
 * containing it, by entity-id set. Returns null if `p` is inside no loop.
 */
export function refAtPoint(p: Vec2, loops: RegionLoop[]): RegionRef | null {
  const containing = loops.filter((L) => pointInPolygon(p, L.verts));
  if (containing.length === 0) return null;
  return { containingLoops: containing.map(loopRefIds) };
}

/**
 * Resolve a {@link RegionRef} against the current loops, rebuilding the face from
 * live geometry. Returns null if any referenced loop is missing (e.g. an entity
 * was deleted) — the caller should treat that as a skipped/unresolved region, not
 * a silent miscut.
 */
export function resolveRegion(ref: RegionRef, loops: RegionLoop[]): PickedRegion | null {
  const wanted = ref.containingLoops.map(loopKey);
  const containing = loops.filter((L) => wanted.includes(loopKey(loopRefIds(L))));
  // Every referenced loop must still be present (match by count of distinct keys).
  const haveKeys = new Set(containing.map((L) => loopKey(loopRefIds(L))));
  if (wanted.some((k) => !haveKeys.has(k))) return null;
  const others = loops.filter((L) => !containing.includes(L));
  return buildRegion(containing, others, null);
}

/**
 * A point strictly inside a polygon-with-holes: midpoint of the widest
 * scanline interval across the middle of the shape (several rows tried).
 */
export function interiorPoint(outer: Vec2[], holes: Vec2[][] = []): Vec2 | null {
  let minY = Infinity,
    maxY = -Infinity;
  for (const v of outer) {
    if (v.y < minY) minY = v.y;
    if (v.y > maxY) maxY = v.y;
  }
  if (!(maxY > minY)) return null;

  const rings = [outer, ...holes];
  let best: { p: Vec2; width: number } | null = null;
  for (const f of [0.5, 0.33, 0.67, 0.25, 0.75]) {
    const y = minY + (maxY - minY) * f;
    // Even-odd crossings across all rings give the inside intervals directly.
    const xs: number[] = [];
    for (const ring of rings) {
      const n = ring.length;
      for (let i = 0; i < n; i++) {
        const a = ring[i],
          b = ring[(i + 1) % n];
        if (a.y <= y !== b.y <= y) xs.push(a.x + ((y - a.y) * (b.x - a.x)) / (b.y - a.y));
      }
    }
    xs.sort((a, b) => a - b);
    for (let i = 0; i + 1 < xs.length; i += 2) {
      const width = xs[i + 1] - xs[i];
      if (width > 1e-6 && (!best || width > best.width))
        best = { p: { x: (xs[i] + xs[i + 1]) / 2, y }, width };
    }
    if (best && best.width > 1e-3) break;
  }
  return best?.p ?? null;
}

/**
 * Synthesize region seeds from entity-id sets: one seed inside each boundary
 * loop, clear of its islands. Used to migrate legacy pocket ops, to seed
 * regions from the canvas selection, and by generator-suggested pocket ops.
 * Lives here (not in the UI helpers) so headless callers — generators, tests,
 * the CLI — can seed regions without importing ui code.
 */
export function seedsFromEntityIds(
  doc: CADDocument,
  entIds: Set<string>,
  islIds: Set<string>,
): Vec2[] {
  const loops = collectClosedLoops(doc.entities);
  const boundaries = loops.filter((L) => L.ids.every((id) => entIds.has(id)));
  const islands = loops.filter((L) => L.ids.every((id) => islIds.has(id)));
  const seeds: Vec2[] = [];
  for (const b of boundaries) {
    const holes = islands.filter((i) => pointInPolygon(i.verts[0], b.verts)).map((i) => i.verts);
    const p = interiorPoint(b.verts, holes);
    if (p) seeds.push(p);
  }
  return seeds;
}

/**
 * Whether every loop drawn by `ids` can be stored as a {@link RegionRef} and still
 * mean all of itself. A ref names the loops AROUND a face and is rebuilt as their
 * intersection, so a slot that runs out through a board's edge would come back
 * cut off at that edge. Such a pocket has to go by its entities instead.
 */
export function loopsAreWholeRegions(doc: CADDocument, ids: ReadonlySet<string>): boolean {
  const loops = collectClosedLoops(doc.entities);
  const extent = (v: readonly Vec2[]) => {
    const xs = v.map((p) => p.x);
    const ys = v.map((p) => p.y);
    return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  };
  return loops
    .filter((L) => L.ids.every((id) => ids.has(id)))
    .every((L) => {
      const p = interiorPoint(L.verts);
      const face = p && regionAtPoint(p, loops);
      if (!face) return false;
      const whole = extent(L.verts);
      // Clipping rounds, and a face may be a few of its own chords off the outline.
      return extent(face.outer).every((v, i) => Math.abs(v - whole[i]) < 0.05);
    });
}

/**
 * Convert transient edit-time seed points (valid against the current, static
 * geometry) into parametric region refs for storage.
 */
export function refsFromSeeds(doc: CADDocument, seeds: Vec2[]): RegionRef[] {
  const loops = collectClosedLoops(doc.entities);
  const refs: RegionRef[] = [];
  for (const p of seeds) {
    const ref = refAtPoint(p, loops);
    if (ref) refs.push(ref);
  }
  return refs;
}
