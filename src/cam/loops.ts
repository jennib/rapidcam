/**
 * Closed-loop utilities shared by the CAM dialog (region picking) and the
 * G-code / stock-preview generators (chaining line segments into polygons).
 */

import type { Vec2 } from "../core/vec2";
import {
  type Entity,
  LineEntity,
  CircleEntity,
  EllipseEntity,
  PolyBezierEntity,
  RectEntity,
  PolylineEntity,
  ArcEntity,
  BezierEntity,
  TextEntity,
} from "../model/entities";
import { circleSegments, flattenBezier } from "../core/geom";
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
  if (e instanceof PolyBezierEntity && !e.closed && e.segmentCount() >= 1) {
    // An OPEN chain is an open curve like any other: it can join a line or an
    // arc at its ends to close a ring. A CLOSED one is already a loop and is
    // collected above, not here.
    const pts = e.outlinePoints(0.1);
    return { id: e.id, a: pts[0], b: pts[pts.length - 1], pts };
  }
  return null;
}

/**
 * Every closed ring in `segs`, found one segment at a time.
 *
 * Used to walk each connected component greedily, taking the first neighbour at
 * every step — which a JUNCTION defeats. At a corner with two ways on it took
 * one, dead-ended, and threw the component away, so a shape with anything
 * touching a corner had no loops at all: a box with a spur, a box with a
 * duplicated edge, and a box with a diagonal brace each returned NOTHING, and
 * so could not be region-picked or profiled (GH #228).
 *
 * Now each unclaimed segment asks {@link smallestRingThrough}, and the segments
 * of a ring that is found are claimed so the next one does not re-use them.
 * That also drops the old walk's quadratic cost on unchained geometry — every
 * segment that chained to nothing used to rescan every other one.
 *
 * "Smallest ring through this segment" is the whole rule, and it is what makes
 * a braced box come out as its two halves rather than as one arbitrary loop.
 */
function groupSegsIntoClosedChains(segs: OpenSeg[]): OpenSeg[][] {
  const g = buildSegGraph(segs);
  const chains: OpenSeg[][] = [];

  // A node where three or more segments meet is a JUNCTION, and a component
  // containing one needs different treatment from a plain ring — so the two are
  // separated first, and the ordinary case never pays for the awkward one.
  const comp = componentsOf(g);
  for (const part of comp) {
    if (part.junction) {
      // Every segment asks for its own ring, and nothing is claimed: an
      // interior edge borders TWO faces, and claiming it for the first would
      // lose the second — a box with a diagonal brace has two halves, and only
      // one of them could be picked. Deduped by the SHAPE each ring encloses,
      // not by its segments, so a duplicated edge does not yield the same
      // outline twice under two different names.
      const seen = new Set<string>();
      const used = new Set<OpenSeg>();
      for (const s of part.segs) {
        // Only segments no emitted ring covers yet. Searching from one that is
        // already in a ring finds its OTHER side, which is right for a genuine
        // shared edge and wrong for a duplicated one — box B came back built
        // from box A's coincident line rather than its own. Starting only from
        // uncovered segments reaches each face through an edge that is its own.
        //
        // The cost: a face whose every edge already belongs to other faces is
        // not reached. That needs a real planar-face traversal, and no drawing
        // here has produced one — a hatch is drawn as separate lines that do
        // not share endpoints.
        if (used.has(s)) continue;
        const found = smallestRingThrough(g, s, undefined, used);
        for (const r of found?.segs ?? [s]) used.add(r);
        if (!found) continue;
        const key = ringKey(found.verts);
        if (seen.has(key)) continue;
        seen.add(key);
        chains.push(found.segs);
      }
      continue;
    }
    // No junction, so every node carries at most two segments: the component is
    // a simple cycle or a simple path, and it is a CYCLE exactly when it has as
    // many segments as nodes. Counting is the whole test.
    //
    // Worth doing rather than letting the search discover it. A path answers
    // null from every segment, so searching each one walked the whole component
    // each time — QUADRATIC in exactly the shape a DXF with a gap in it has.
    // One unclosed chain of 2000 segments took 244ms; it is a comparison now,
    // and the curve is flat.
    if (part.segs.length !== part.nodes) continue;
    const found = smallestRingThrough(g, part.segs[0]);
    if (found) chains.push(found.segs);
  }
  return chains;
}

/**
 * The segments split into connected components, each with its node count and a
 * flag for whether any of its nodes carries three or more segments.
 */
function componentsOf(g: SegGraph): { segs: OpenSeg[]; nodes: number; junction: boolean }[] {
  const nodeComp = new Map<number, number>();
  let next = 0;
  for (let n = 0; n < g.adj.length; n++) {
    if (nodeComp.has(n)) continue;
    const id = next++;
    const queue = [n];
    nodeComp.set(n, id);
    for (let head = 0; head < queue.length; head++)
      for (const { to } of g.adj[queue[head]])
        if (!nodeComp.has(to)) {
          nodeComp.set(to, id);
          queue.push(to);
        }
  }
  const out = Array.from({ length: next }, () => ({
    segs: [] as OpenSeg[],
    nodes: 0,
    junction: false,
  }));
  for (const [seg, e] of g.ends) out[nodeComp.get(e.a) as number].segs.push(seg);
  for (let n = 0; n < g.adj.length; n++) {
    const c = out[nodeComp.get(n) as number];
    c.nodes++;
    if (g.adj[n].length > 2) c.junction = true;
  }
  return out.filter((c) => c.segs.length > 0);
}

/**
 * A ring named by the SHAPE it encloses.
 *
 * Two rings made of different segments can describe the same outline: a
 * duplicated edge gives one ring through the original and one through its twin.
 * Keyed by their segments those are two answers; keyed by what they enclose
 * they are one, which is what a region pick and a profile both want.
 *
 * Shares {@link centroidAreaKey} with the text-contour naming, which needed the
 * same thing for the same reason — a name for a closed outline that survives
 * being re-flattened.
 */
function ringKey(verts: Vec2[]): string {
  return centroidAreaKey(verts);
}

/** Segments as a graph: endpoints welded into nodes, segments as the edges. */
interface SegGraph {
  ends: Map<OpenSeg, { a: number; b: number }>;
  adj: { seg: OpenSeg; to: number }[][];
}

/**
 * Weld coincident endpoints into nodes and index the segments on them.
 *
 * Buckets one EPS across, searched 3x3, so two ends that agree to within EPS
 * meet even when they fall either side of a cell boundary — with the segment's
 * OWN cell tried first, because endpoints meant to meet almost always land in
 * it and this runs twice per segment.
 */
function buildSegGraph(segs: OpenSeg[]): SegGraph {
  const near = (p: Vec2, q: Vec2) => Math.hypot(p.x - q.x, p.y - q.y) < EPS;
  const nodes: Vec2[] = [];
  const buckets = new Map<string, number[]>();
  const nodeFor = (p: Vec2): number => {
    const cx = Math.floor(p.x / EPS);
    const cy = Math.floor(p.y / EPS);
    const k = `${cx}:${cy}`;
    const home = buckets.get(k);
    if (home) for (const n of home) if (near(nodes[n], p)) return n;
    for (let dx = -1; dx <= 1; dx++)
      for (let dy = -1; dy <= 1; dy++) {
        if (dx === 0 && dy === 0) continue;
        for (const n of buckets.get(`${cx + dx}:${cy + dy}`) ?? []) if (near(nodes[n], p)) return n;
      }
    const id = nodes.length;
    nodes.push(p);
    if (home) home.push(id);
    else buckets.set(k, [id]);
    return id;
  };

  const ends = new Map<OpenSeg, { a: number; b: number }>();
  for (const seg of segs) ends.set(seg, { a: nodeFor(seg.a), b: nodeFor(seg.b) });
  const adj: { seg: OpenSeg; to: number }[][] = nodes.map(() => []);
  for (const [seg, e] of ends) {
    adj[e.a].push({ seg, to: e.b });
    adj[e.b].push({ seg, to: e.a });
  }
  return { ends, adj };
}

/**
 * The fewest-segment ring through `start` that encloses real area, or null.
 *
 * The shortest way back from one end of `start` to the other without using it
 * again — breadth-first over the welded POINTS, not over the segments. Marking
 * segments visited instead is unsound: a branch that leads nowhere claims a
 * segment the real ring needed, and the ring is then never found.
 *
 * Breadth-first rather than a walk with backtracking because backtracking finds
 * *a* ring but not a predictable one — two boxes sharing an edge gave the
 * four-segment ring from some edges and the eight-segment one around both from
 * others. "The smallest ring through this segment" is one answer, every time,
 * and it is a rule that can be explained to someone.
 *
 * A ring enclosing NOTHING is not a shape: a duplicated segment closes on its
 * own twin. Rather than answer "no ring" for an edge that plainly has one, the
 * twin is set aside and the search runs again — bounded, so nested duplicates
 * cannot spin.
 */
function smallestRingThrough(
  g: SegGraph,
  start: OpenSeg,
  claimed?: ReadonlySet<OpenSeg>,
  avoid?: ReadonlySet<OpenSeg>,
): { segs: OpenSeg[]; verts: Vec2[] } | null {
  const banned = new Set<OpenSeg>(claimed ?? []);
  banned.delete(start);
  for (let attempt = 0; attempt < 8; attempt++) {
    const ring = shortestCycle(g, start, banned, avoid);
    if (!ring) return null;
    // The boundary comes back with the ring. Every caller needs it — to name
    // the ring, or to be the loop — and it is a concatenation of every point in
    // the ring, which is not something to do twice on a 5000-segment outline.
    const verts = chainSegsToPolygon(ring);
    if (enclosesArea(verts)) return { segs: ring, verts };
    for (const s of ring) if (s !== start) banned.add(s);
  }
  return null;
}

/** The fewest-segment cycle through `start`, ignoring `banned`; null if none. */
function shortestCycle(
  g: SegGraph,
  start: OpenSeg,
  banned: ReadonlySet<OpenSeg>,
  avoid?: ReadonlySet<OpenSeg>,
): OpenSeg[] | null {
  const se = g.ends.get(start);
  if (!se) return null;
  const prev = new Map<number, { seg: OpenSeg; from: number }>();
  const seen = new Set<number>([se.b]);
  const queue = [se.b];
  for (let head = 0; head < queue.length && !seen.has(se.a); head++) {
    // Fresh segments before ones another ring already used. Two rings of the
    // same length are equally correct, so the tie has to be broken by
    // SOMETHING — and breaking it toward the unused one keeps two boxes drawn
    // against each other made of their own edges instead of one borrowing its
    // neighbour's coincident line. That difference is invisible on screen and
    // total in a saved region reference, which names a loop by its entity ids.
    const here = g.adj[queue[head]];
    for (const pass of avoid ? [false, true] : [true]) {
      for (const { seg, to } of here) {
        if (avoid && avoid.has(seg) !== pass) continue;
        if (seg === start || banned.has(seg) || seen.has(to)) continue;
        seen.add(to);
        prev.set(to, { seg, from: queue[head] });
        queue.push(to);
      }
    }
  }
  if (!seen.has(se.a)) return null;
  const back: OpenSeg[] = [];
  for (let n = se.a; prev.has(n); ) {
    const step = prev.get(n) as { seg: OpenSeg; from: number };
    back.push(step.seg);
    n = step.from;
  }
  return [start, ...back.reverse()];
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
  return centroidAreaKey(local);
}

/**
 * A closed outline named by its polygon CENTROID and AREA, quantised.
 *
 * Centroid alone is not enough — a glyph's outer contour and its counter are
 * very nearly concentric — so the area goes in too, which separates them by a
 * wide margin. Quantised because re-flattening the curves moves the last few
 * digits, and a name that changes when nothing moved is not a name.
 *
 * A polygon centroid rather than a vertex mean, so a dense arc and a coarse one
 * agree; a mean drifts with the flattening. A degenerate outline has no
 * centroid, so it falls back to naming its first point.
 *
 * One definition, because two callers want the same thing: naming a text
 * contour, and telling two rings that enclose the same outline apart from two
 * that do not.
 */
function centroidAreaKey(pts: Vec2[]): string {
  let cx = 0;
  let cy = 0;
  let area2 = 0;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const cross = pts[j].x * pts[i].y - pts[i].x * pts[j].y;
    area2 += cross;
    cx += (pts[j].x + pts[i].x) * cross;
    cy += (pts[j].y + pts[i].y) * cross;
  }
  const q = (n: number) => (Math.abs(n) < 5e-4 ? "0" : n.toFixed(3));
  if (Math.abs(area2) < 1e-9) return `d${q(pts[0]?.x ?? 0)}:${q(pts[0]?.y ?? 0)}`; // degenerate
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
      const n = circleSegments(e.radius);
      loops.push({
        verts: Array.from({ length: n }, (_, i) => {
          const a = (i / n) * 2 * Math.PI;
          return { x: e.center.x + e.radius * Math.cos(a), y: e.center.y + e.radius * Math.sin(a) };
        }),
        ids: [e.id],
      });
    } else if (e instanceof PolyBezierEntity && e.closed && e.segmentCount() >= 2) {
      // A closed chain is a boundary on its own. `segmentCount() >= 2` is just
      // "has any segment at all" here — a closed chain of n nodes has n
      // segments and needs two nodes to have any (see `bezierSegmentCount`), so
      // there is no such thing as a one-segment closed chain to exclude.
      loops.push({ verts: e.outlinePoints(), ids: [e.id] });
    } else if (e instanceof EllipseEntity) {
      // An ellipse is always a closed loop, so it goes straight in — via its own
      // `outlinePoints`, the one tessellation the canvas, the boolean ops and
      // hit-testing all share. Missing this branch is the difference between an
      // ellipse you can DRAW and one that gets CUT, and nothing would have said
      // which you had.
      loops.push({ verts: e.outlinePoints(), ids: [e.id] });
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
 * The same answer {@link collectClosedLoops} would put that segment in, by
 * construction: both go through {@link smallestRingThrough}, asked here for one
 * segment instead of for all of them. It exists because the offset tool asks on
 * every PICK, and building every ring in the document to answer about one is
 * work the pick should not pay for.
 *
 * Both are LINEAR in the segment count now, so what separates them is a
 * constant factor rather than a cliff, and asking per pick is affordable
 * either way. What matters is that neither is quadratic any more: the greedy
 * walk they replaced rescanned every other segment for each one that chained to
 * nothing, and 5000 scattered lines — what a DXF import produces — took
 * 757.6ms against a few tens of ms now.
 *
 * Measured 2026-09-10. This machine varies by 2-3x between runs, so read the
 * order of magnitude and not the digits; the CURVE is the reproducible part.
 *
 * The cost of that is a single large ring, where welding 10,000 endpoints into
 * a graph is more work than the old walk's shrinking scan — roughly 10ms to
 * 30ms at 5000 segments. Toolpath generation pays it once, and it buys shapes
 * CAM could not see at all (GH #228).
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

  // One implementation of "the smallest ring through a segment", shared with
  // the whole-document walk. Two walks of the same idea was the drift hazard;
  // there is now only the one.
  // No further check on the result: `smallestRingThrough` returns only rings
  // that enclose real area, which is a stronger statement than "at least three
  // points" and the reason this used to re-test the point count.
  const found = smallestRingThrough(buildSegGraph(segs), start);
  return found ? { verts: found.verts, ids: found.segs.map((s) => s.id) } : null;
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

/** An outline that misses being closed by a small gap. See {@link nearlyClosedOutlines}. */
export interface NearlyClosedOutline {
  /** The curves on either side of its gaps. */
  gapIds: string[];
  /** Its widest gap, mm. */
  gap: number;
}

/** A run of open curves that meet end to end, walked from one loose end to the other. */
interface OpenRun {
  pts: Vec2[];
  /** The curve at the start, and the one at the end. */
  ids: [string, string];
  length: number;
}

/** The unbranched open runs in `segs`. One with a junction in it has no two ends to speak of. */
function openRunsOf(segs: OpenSeg[]): OpenRun[] {
  const g = buildSegGraph(segs);
  const runs: OpenRun[] = [];
  for (const part of componentsOf(g)) {
    if (part.junction || part.segs.length !== part.nodes - 1) continue;
    const loose = (n: number) => g.adj[n].length === 1;
    const first = part.segs.find((s) => {
      const e = g.ends.get(s)!;
      return loose(e.a) || loose(e.b);
    });
    if (!first) continue;
    const e0 = g.ends.get(first)!;
    let node = loose(e0.a) ? e0.a : e0.b;
    let last = first;
    const pts: Vec2[] = [];
    for (let seg: OpenSeg | undefined = first; seg; ) {
      const here: OpenSeg = seg;
      const e = g.ends.get(here)!;
      const forward = e.a === node;
      pts.push(...(forward ? here.pts : [...here.pts].reverse()));
      last = here;
      node = forward ? e.b : e.a;
      seg = g.adj[node].find((x) => x.seg !== here)?.seg;
    }
    let length = 0;
    for (let i = 1; i < pts.length; i++)
      length += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
    runs.push({ pts, ids: [first.id, last.id], length });
  }
  return runs;
}

/**
 * Outlines among `entities` that would be closed shapes but for gaps of at most
 * `maxGap` mm.
 *
 * To the cutter these are open lines, and an open line has no inside or outside.
 * On screen they are closed shapes. That difference is worth naming, because a
 * 0.15 mm gap is invisible and moves the cut a whole bit's width.
 *
 * Runs that already meet are followed end to end first; only their loose ends
 * can be a gap's two sides, nearest pair first. The result has to look like a
 * shape with a gap in it rather than lines that happen to run near each other:
 * two hatch lines 3 mm apart also have ends 3 mm apart, so the gap must be small
 * beside the width of what it would close.
 */
export function nearlyClosedOutlines(
  entities: Iterable<Entity>,
  maxGap: number,
): NearlyClosedOutline[] {
  const segs = chainOpenCurvesIntoLoops(entities)
    .leftover.map(openSegOf)
    .filter((s): s is OpenSeg => s !== null);
  if (segs.length === 0) return [];
  const runs = openRunsOf(segs);

  // Pair the loose ends, nearest first. End 2r is run r's start, 2r+1 its end.
  const ends = runs.flatMap((r, i) => [
    { n: 2 * i, p: r.pts[0] },
    { n: 2 * i + 1, p: r.pts[r.pts.length - 1] },
  ]);
  ends.sort((a, b) => a.p.x - b.p.x);
  const pairs: { a: number; b: number; d: number }[] = [];
  for (let i = 0; i < ends.length; i++) {
    for (let j = i + 1; j < ends.length && ends[j].p.x - ends[i].p.x <= maxGap; j++) {
      const a = ends[i];
      const b = ends[j];
      const d = Math.hypot(a.p.x - b.p.x, a.p.y - b.p.y);
      if (d > maxGap) continue;
      // A short line's own two ends are near each other because it is short.
      if (a.n >> 1 === b.n >> 1 && runs[a.n >> 1].length < 4 * d) continue;
      pairs.push({ a: a.n, b: b.n, d });
    }
  }
  pairs.sort((x, y) => x.d - y.d);
  const mate = new Map<number, { to: number; d: number }>();
  for (const { a, b, d } of pairs) {
    if (mate.has(a) || mate.has(b)) continue;
    mate.set(a, { to: b, d });
    mate.set(b, { to: a, d });
  }

  const out: NearlyClosedOutline[] = [];
  const seen = new Set<number>();
  for (let r = 0; r < runs.length; r++) {
    if (seen.has(r)) continue;
    const verts: Vec2[] = [];
    const gapIds = new Set<string>();
    let gap = 0;
    let closed = false;
    // `at` is the end a run is entered by; it is left by the other one. Mates are
    // pairs, so the walk either gets back to where it began or runs out of mates.
    for (let at = 2 * r; ; ) {
      const run = at >> 1;
      seen.add(run);
      verts.push(...(at % 2 === 0 ? runs[run].pts : [...runs[run].pts].reverse()));
      const exit = at ^ 1;
      const next = mate.get(exit);
      if (!next) break;
      gap = Math.max(gap, next.d);
      gapIds.add(runs[run].ids[exit % 2]);
      gapIds.add(runs[next.to >> 1].ids[next.to % 2]);
      at = next.to;
      closed = at === 2 * r;
      if (closed || seen.has(at >> 1)) break;
    }
    if (!closed) continue;
    let area = 0;
    let perimeter = 0;
    for (let i = 0; i < verts.length; i++) {
      const p = verts[i];
      const q = verts[(i + 1) % verts.length];
      area += (p.x * q.y - q.x * p.y) / 2;
      perimeter += Math.hypot(q.x - p.x, q.y - p.y);
    }
    const width = perimeter > 0 ? (2 * Math.abs(area)) / perimeter : 0;
    if (gap * 4 <= width) out.push({ gapIds: [...gapIds], gap });
  }
  return out;
}
