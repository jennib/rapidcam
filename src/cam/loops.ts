/**
 * Closed-loop utilities shared by the CAM dialog (region picking) and the
 * G-code / stock-preview generators (chaining line segments into polygons).
 */

import type { Vec2 } from "../core/vec2";
import {
  type Entity,
  LineEntity,
  CircleEntity,
  RectEntity,
  PolylineEntity,
  ArcEntity,
  BezierEntity,
  TextEntity,
} from "../model/entities";
import { flattenBezier } from "../core/geom";
import { textToContours } from "./textOutlines";

const TAU = Math.PI * 2;

const EPS = 1e-4;

/**
 * Group an array of LineEntity objects into:
 *   chains  — arrays that form closed loops (≥3 segments, endpoints meet)
 *   singles — remaining open-path segments not part of any closed loop
 */
export function groupLinesIntoClosedChains(lines: LineEntity[]): {
  chains: LineEntity[][];
  singles: LineEntity[];
} {
  const unused = new Set(lines);
  const chains: LineEntity[][] = [];
  const singles: LineEntity[] = [];

  while (unused.size > 0) {
    const start = unused.values().next().value as LineEntity;
    unused.delete(start);

    const component: LineEntity[] = [start];
    let frontA = { x: start.a.x, y: start.a.y };
    let frontB = { x: start.b.x, y: start.b.y };

    let growing = true;
    while (growing) {
      growing = false;
      for (const seg of unused) {
        const da_a = Math.hypot(frontA.x - seg.a.x, frontA.y - seg.a.y);
        const da_b = Math.hypot(frontA.x - seg.b.x, frontA.y - seg.b.y);
        const db_a = Math.hypot(frontB.x - seg.a.x, frontB.y - seg.a.y);
        const db_b = Math.hypot(frontB.x - seg.b.x, frontB.y - seg.b.y);
        if (db_a < EPS) {
          component.push(seg);
          unused.delete(seg);
          frontB = { x: seg.b.x, y: seg.b.y };
          growing = true;
          break;
        }
        if (db_b < EPS) {
          component.push(seg);
          unused.delete(seg);
          frontB = { x: seg.a.x, y: seg.a.y };
          growing = true;
          break;
        }
        if (da_a < EPS) {
          component.unshift(seg);
          unused.delete(seg);
          frontA = { x: seg.b.x, y: seg.b.y };
          growing = true;
          break;
        }
        if (da_b < EPS) {
          component.unshift(seg);
          unused.delete(seg);
          frontA = { x: seg.a.x, y: seg.a.y };
          growing = true;
          break;
        }
      }
    }

    const closed =
      component.length >= 3 && Math.hypot(frontA.x - frontB.x, frontA.y - frontB.y) < EPS;

    if (closed) chains.push(component);
    else singles.push(...component);
  }

  return { chains, singles };
}

/** Ordered polygon vertices from a closed chain (as produced by groupLinesIntoClosedChains). */
export function chainToPolygon(chain: LineEntity[]): Vec2[] {
  const near = (p: Vec2, q: Vec2) => Math.hypot(p.x - q.x, p.y - q.y) < EPS;
  // Start at the endpoint of seg 0 that does NOT touch seg 1, then walk forward.
  const s0 = chain[0],
    s1 = chain[1];
  let cur = near(s0.b, s1.a) || near(s0.b, s1.b) ? { ...s0.a } : { ...s0.b };
  const poly: Vec2[] = [];
  for (const seg of chain) {
    poly.push(cur);
    cur = near(seg.a, cur) ? { ...seg.b } : { ...seg.a };
  }
  return poly;
}

export interface ChainedPolygon {
  verts: Vec2[];
  segs: LineEntity[];
}

/**
 * Chain loose line segments into as many closed polygons as they form.
 * `leftover` holds segments that do not belong to any closed loop.
 */
export function chainLinesIntoPolygons(lines: LineEntity[]): {
  polygons: ChainedPolygon[];
  leftover: LineEntity[];
} {
  const { chains, singles } = groupLinesIntoClosedChains(lines);
  return {
    polygons: chains.map((c) => ({ verts: chainToPolygon(c), segs: c })),
    leftover: singles,
  };
}

/** Even-odd ray-cast point-in-polygon test. */
export function pointInPolygon(p: Vec2, poly: Vec2[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i],
      b = poly[j];
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x)
      inside = !inside;
  }
  return inside;
}

/** A closed loop usable for region picking: polygon outline plus its source entity id(s). */
export interface RegionLoop {
  verts: Vec2[];
  ids: string[];
  /**
   * Which loop of `ids` this is, when one entity contributes SEVERAL disjoint
   * loops — today only text, whose every glyph contour and counter comes from
   * the one TextEntity. Absent for the ordinary one-entity-one-loop case.
   *
   * It names the contour by WHERE IT IS, not by its ordinal: an index silently
   * retargets. Verified — a region on the last "o" of "robo", re-resolved after
   * the text became "arobo", moved to the "b" and cut it, with no warning,
   * because every index had shifted by one. See `collectClosedLoops`.
   *
   * `ids` stays a set of real entity ids so that every consumer that looks an
   * entity up by loop id (fixtures, machinability, the laser hole split, the
   * highlighter) keeps working untouched. Only region REFS need to tell two
   * loops of one entity apart, and `regions.ts` is the single place that folds
   * this into a loop key.
   */
  sub?: string;
}

/** An open curve (line/arc/bezier/open-polyline) flattened for loop chaining. */
interface OpenSeg {
  id: string;
  a: Vec2; // first endpoint
  b: Vec2; // last endpoint
  pts: Vec2[]; // densified vertices a→b inclusive (≥2)
}

/** Tessellate an arc (CCW from startAngle to endAngle) into polyline points. */
function arcPoints(arc: ArcEntity): Vec2[] {
  let span = (((arc.endAngle - arc.startAngle) % TAU) + TAU) % TAU;
  if (span < 1e-9) span = TAU; // full circle
  const steps = Math.max(2, Math.ceil(span / (Math.PI / 45))); // ~4° chords
  return Array.from({ length: steps + 1 }, (_, k) => {
    const a = arc.startAngle + (span * k) / steps;
    return {
      x: arc.center.x + arc.radius * Math.cos(a),
      y: arc.center.y + arc.radius * Math.sin(a),
    };
  });
}

/** An open curve as a chainable segment, or null for non-open-curve entities. */
function openSegOf(e: Entity): OpenSeg | null {
  if (e instanceof LineEntity)
    return { id: e.id, a: { ...e.a }, b: { ...e.b }, pts: [{ ...e.a }, { ...e.b }] };
  if (e instanceof ArcEntity) {
    const pts = arcPoints(e);
    return { id: e.id, a: pts[0], b: pts[pts.length - 1], pts };
  }
  if (e instanceof BezierEntity) {
    const pts = flattenBezier(e.p0, e.p1, e.p2, e.p3, 0.1);
    return { id: e.id, a: pts[0], b: pts[pts.length - 1], pts };
  }
  if (e instanceof PolylineEntity && !e.closed && e.points.length >= 2) {
    const pts = e.outlinePoints();
    return { id: e.id, a: pts[0], b: pts[pts.length - 1], pts };
  }
  return null;
}

/** Walk open segments into closed chains by endpoint adjacency (any curve type). */
function groupSegsIntoClosedChains(segs: OpenSeg[]): OpenSeg[][] {
  const near = (p: Vec2, q: Vec2) => Math.hypot(p.x - q.x, p.y - q.y) < EPS;
  const unused = new Set(segs);
  const chains: OpenSeg[][] = [];
  while (unused.size > 0) {
    const start = unused.values().next().value as OpenSeg;
    unused.delete(start);
    const comp: OpenSeg[] = [start];
    let frontA = start.a,
      frontB = start.b;
    let growing = true;
    while (growing) {
      growing = false;
      for (const s of unused) {
        if (near(frontB, s.a)) {
          comp.push(s);
          unused.delete(s);
          frontB = s.b;
          growing = true;
          break;
        }
        if (near(frontB, s.b)) {
          comp.push(s);
          unused.delete(s);
          frontB = s.a;
          growing = true;
          break;
        }
        if (near(frontA, s.a)) {
          comp.unshift(s);
          unused.delete(s);
          frontA = s.b;
          growing = true;
          break;
        }
        if (near(frontA, s.b)) {
          comp.unshift(s);
          unused.delete(s);
          frontA = s.a;
          growing = true;
          break;
        }
      }
    }
    if (comp.length >= 2 && near(frontA, frontB)) chains.push(comp);
  }
  return chains;
}

/** Concatenate a chain's densified points into a single closed polygon outline. */
function chainSegsToPolygon(chain: OpenSeg[]): Vec2[] {
  const near = (p: Vec2, q: Vec2) => Math.hypot(p.x - q.x, p.y - q.y) < EPS;
  // Start at the endpoint of seg 0 that does NOT meet seg 1.
  let cur: Vec2;
  if (chain.length === 1) cur = chain[0].a;
  else {
    const s0 = chain[0],
      s1 = chain[1];
    cur = near(s0.b, s1.a) || near(s0.b, s1.b) ? s0.a : s0.b;
  }
  const poly: Vec2[] = [];
  for (const seg of chain) {
    const pts = near(seg.a, cur) ? seg.pts : [...seg.pts].reverse();
    for (let i = 0; i < pts.length - 1; i++) poly.push({ ...pts[i] }); // drop joint (== next start)
    cur = pts[pts.length - 1];
  }
  return poly;
}

/**
 * A stable name for one contour of a TextEntity, independent of the other
 * characters in the string.
 *
 * Undoes the entity's placement (mirror, then translation and rotation) to get
 * the contour back into glyph space, and scales by `sizeMM` so the name is in em
 * units. Centroid alone is not enough — a glyph's outer contour and its counter
 * are very nearly concentric — so the area goes in too, which separates them by
 * a wide margin. Quantised, because a resize re-flattens the curves and moves
 * the last few digits.
 */
function contourKey(e: TextEntity, pts: Vec2[]): string {
  const cos = Math.cos(-e.angle),
    sin = Math.sin(-e.angle);
  const size = e.sizeMM || 1;
  let cx = 0,
    cy = 0,
    area2 = 0;
  const local: Vec2[] = new Array(pts.length);
  for (let i = 0; i < pts.length; i++) {
    let { x, y } = pts[i];
    if (e.mirror) {
      if (e.mirror.axis === "h") x = 2 * e.mirror.c - x;
      else y = 2 * e.mirror.c - y;
    }
    const dx = x - e.position.x,
      dy = y - e.position.y;
    local[i] = { x: (dx * cos - dy * sin) / size, y: (dx * sin + dy * cos) / size };
  }
  // Polygon centroid and area, so a dense arc and a coarse one agree — a vertex
  // mean would drift with the flattening.
  for (let i = 0, j = local.length - 1; i < local.length; j = i++) {
    const cross = local[j].x * local[i].y - local[i].x * local[j].y;
    area2 += cross;
    cx += (local[j].x + local[i].x) * cross;
    cy += (local[j].y + local[i].y) * cross;
  }
  const q = (n: number) => (Math.abs(n) < 5e-4 ? "0" : n.toFixed(3));
  if (Math.abs(area2) < 1e-9) return `d${q(local[0].x)}:${q(local[0].y)}`; // degenerate
  return `${q(cx / (3 * area2))}:${q(cy / (3 * area2))}:${q(Math.abs(area2 / 2))}`;
}

/**
 * Collect every closed loop in the given entities: circles, rectangles, closed
 * polylines, and closed chains of any open curves (lines, arcs, beziers, and
 * open polylines — e.g. a rectangle whose corner was filleted into a line+arc
 * loop). Construction geometry is skipped.
 */
export function collectClosedLoops(entities: Iterable<Entity>): RegionLoop[] {
  const loops: RegionLoop[] = [];
  const segs: OpenSeg[] = [];
  for (const e of entities) {
    if (e.isConstruction) continue;
    if (e instanceof CircleEntity) {
      const n = Math.max(64, Math.ceil((2 * Math.PI * e.radius) / 0.5));
      loops.push({
        verts: Array.from({ length: n }, (_, i) => {
          const a = (i / n) * 2 * Math.PI;
          return { x: e.center.x + e.radius * Math.cos(a), y: e.center.y + e.radius * Math.sin(a) };
        }),
        ids: [e.id],
      });
    } else if (e instanceof RectEntity) {
      loops.push({ verts: e.outlinePoints(), ids: [e.id] });
    } else if (e instanceof PolylineEntity && e.closed && e.points.length >= 3) {
      loops.push({ verts: e.outlinePoints(), ids: [e.id] });
    } else if (e instanceof TextEntity) {
      // One TextEntity yields MANY disjoint loops — a contour per letter, plus a
      // counter per enclosed island ("e", "o", "A"). They all carry the same
      // entity id, so a region ref could not tell the counter of "e" from the
      // counter of "o", and resolving one intersected every letter down to
      // nothing (or, worse, silently resolved to a different letter's face).
      //
      // `sub` names each contour by its own geometry — centroid and area, taken
      // in the text's LOCAL frame and divided by `sizeMM`, so the name survives
      // moving, rotating and resizing the text, and editing a LATER character.
      //
      // Deliberately not an index. An index shifts when an EARLIER character is
      // inserted or changes contour count, and the shifted ref still matches —
      // silently. Measured: a pocket on the last "o" of "robo" re-resolved onto
      // the "b" after the text became "arobo", and onto a counter after "rlbo".
      // A geometric name cannot do that: it either finds its contour or finds
      // nothing, and nothing is a skipped region with a G-code note.
      for (const c of textToContours(e)) {
        if (!c.closed || c.points.length < 3) continue;
        loops.push({ verts: c.points, ids: [e.id], sub: contourKey(e, c.points) });
      }
    } else {
      const s = openSegOf(e);
      if (s) segs.push(s);
    }
  }
  for (const chain of groupSegsIntoClosedChains(segs)) {
    const verts = chainSegsToPolygon(chain);
    if (verts.length >= 3) loops.push({ verts, ids: chain.map((s) => s.id) });
  }
  return loops;
}

/**
 * Chain a selection's open curves (lines, arcs, beziers, open polylines) into
 * closed loops — e.g. a rectangle outline whose corners were filleted into
 * arcs — for the profile/pocket/chamfer generators. Entities that aren't open
 * curves are ignored (never returned); open curves that belong to no closed
 * chain come back in `leftover` so the caller's per-entity handling still
 * applies to them.
 */
export function chainOpenCurvesIntoLoops(entities: Iterable<Entity>): {
  loops: RegionLoop[];
  leftover: Entity[];
} {
  const bySeg = new Map<OpenSeg, Entity>();
  for (const e of entities) {
    const s = openSegOf(e);
    if (s) bySeg.set(s, e);
  }
  const chains = groupSegsIntoClosedChains([...bySeg.keys()]);
  const used = new Set(chains.flat());
  return {
    loops: chains
      .map((c) => ({ verts: chainSegsToPolygon(c), ids: c.map((s) => s.id) }))
      .filter((l) => l.verts.length >= 3),
    leftover: [...bySeg.entries()].filter(([s]) => !used.has(s)).map(([, e]) => e),
  };
}
