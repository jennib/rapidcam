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

// pointInPolygon now lives in core/polygon.ts, so the model side can reach it
// without model depending on cam. Re-exported here: its ten callers in this
// directory are unchanged, and there is still exactly one implementation.
export { pointInPolygon } from "../core/polygon";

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

/** True when a ring encloses real area — a degenerate one is not a shape. */
function enclosesArea(verts: Vec2[]): boolean {
  if (verts.length < 3) return false;
  let a2 = 0;
  for (let i = 0, j = verts.length - 1; i < verts.length; j = i++)
    a2 += verts[j].x * verts[i].y - verts[i].x * verts[j].y;
  return Math.abs(a2 / 2) > EPS;
}

/**
 * The smallest closed ring through `startId` — or null when it is in none.
 *
 * Exists because the offset tool asks on every PICK, and
 * {@link chainOpenCurvesIntoLoops} answers by building every chain in the
 * document, which is quadratic in the segment count: each segment that chains
 * to nothing rescans every other one. Measured on an idle machine, 2026-09-10,
 * best of three, on scattered unconnected lines — what an ordinary DXF import
 * produces — and on one large ring:
 *
 * | segments | whole-document walk | from one pick |
 * |---|---|---|
 * | 500 scattered | 9.6ms | 2.2ms |
 * | 2000 scattered | 126.1ms | 4.3ms |
 * | 5000 scattered | 757.6ms | 12.0ms |
 * | 5000 in one ring | 9.5ms | 11.5ms |
 *
 * 757ms is a visible stall on a click. The ring case is a wash, which is the
 * point: the cost now follows the PICK rather than the document.
 *
 * **It is not the same answer as the whole-document walk, and deliberately so.**
 * Where that one finds a ring containing the pick, this finds the same pieces.
 * But a ring with a SPUR — a box with one line touching a corner — defeats it
 * entirely: `collectClosedLoops` returns zero loops there, so that box cannot be
 * region-picked or profiled at all, while this still finds its four sides from
 * any of them. Going the other way, this declines a ring enclosing nothing,
 * which is what DUPLICATED geometry produces: a line lying on its own twin.
 * `test/closedChainFrom.test.ts` pins all three of those.
 *
 * Construction geometry is NOT filtered here, exactly as its sibling does not:
 * the caller decides, and `collectClosedLoops` and the offset tool both exclude
 * it.
 */
export function closedChainFrom(entities: Iterable<Entity>, startId: string): RegionLoop | null {
  const segs: OpenSeg[] = [];
  for (const e of entities) {
    const s = openSegOf(e);
    if (s) segs.push(s);
  }
  const start = segs.find((s) => s.id === startId);
  if (!start) return null;

  // Weld coincident endpoints into NODES. Buckets one EPS across, searched 3x3,
  // so two ends that agree to within EPS meet even when they fall either side
  // of a cell boundary.
  const near = (p: Vec2, q: Vec2) => Math.hypot(p.x - q.x, p.y - q.y) < EPS;
  const nodes: Vec2[] = [];
  const buckets = new Map<string, number[]>();
  const nodeFor = (p: Vec2): number => {
    const cx = Math.floor(p.x / EPS);
    const cy = Math.floor(p.y / EPS);
    const k = `${cx}:${cy}`;
    // Own cell first. Endpoints that were meant to meet almost always land in
    // it, and taking that path in one lookup rather than nine matters: this
    // runs twice per segment, and the nine-key sweep measured 28.6ms on a
    // 5000-segment ring against 6.2ms for the whole-document walk it replaced.
    const home = buckets.get(k);
    if (home) for (const n of home) if (near(nodes[n], p)) return n;
    for (let dx = -1; dx <= 1; dx++)
      for (let dy = -1; dy <= 1; dy++) {
        if (dx === 0 && dy === 0) continue;
        for (const n of buckets.get(`${cx + dx}:${cy + dy}`) ?? [])
          if (near(nodes[n], p)) return n;
      }
    const id = nodes.length;
    nodes.push(p);
    if (home) home.push(id);
    else buckets.set(k, [id]);
    return id;
  };

  const ends = segs.map((seg) => ({ seg, a: nodeFor(seg.a), b: nodeFor(seg.b) }));
  const adj: { seg: OpenSeg; to: number }[][] = nodes.map(() => []);
  for (const e of ends) {
    adj[e.a].push({ seg: e.seg, to: e.b });
    adj[e.b].push({ seg: e.seg, to: e.a });
  }
  const startEnds = ends.find((e) => e.seg === start);
  if (!startEnds) return null;

  // The ring is the shortest way back from one end of the picked segment to the
  // other WITHOUT using it again — breadth-first over the welded points.
  //
  // Over the POINTS, not the segments. Marking segments visited instead is
  // unsound: a branch that leads nowhere claims a segment the real ring needed,
  // and the ring is then never found. Over points, each one is settled once and
  // by its shortest route, which is what makes the answer both correct and the
  // same every time.
  //
  // Breadth-first at all because a greedy walk is defeated by a junction — a box
  // with one line touching a corner has two ways on from there, and taking the
  // spur dead-ends, so picking THAT edge found nothing while its three
  // neighbours found the ring. Depth-first with backtracking fixes that but
  // answers arbitrarily: two boxes sharing an edge gave the four-segment ring
  // from some edges and the eight-segment one around both from others. "The
  // smallest ring through the edge you clicked" is a contract that can be
  // explained to someone.
  const prev: ({ seg: OpenSeg; from: number } | null)[] = nodes.map(() => null);
  const seen = nodes.map(() => false);
  seen[startEnds.b] = true;
  const queue = [startEnds.b];
  for (let head = 0; head < queue.length && !seen[startEnds.a]; head++) {
    const at = queue[head];
    for (const { seg, to } of adj[at]) {
      if (seg === start || seen[to]) continue;
      seen[to] = true;
      prev[to] = { seg, from: at };
      queue.push(to);
    }
  }
  if (!seen[startEnds.a]) return null;

  const comp: OpenSeg[] = [];
  for (let n = startEnds.a; prev[n]; n = (prev[n] as { from: number }).from)
    comp.push((prev[n] as { seg: OpenSeg }).seg);
  comp.reverse();
  comp.unshift(start);

  const verts = chainSegsToPolygon(comp);
  // A ring enclosing nothing is not a shape. It happens when geometry is
  // DUPLICATED — a line lying on top of another closes on its twin — and
  // answering "no ring" there is honest: what the smallest ring through that
  // edge encloses really is nothing.
  return enclosesArea(verts) ? { verts, ids: comp.map((s) => s.id) } : null;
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
