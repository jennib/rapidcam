/**
 * A chain of cubic Bezier segments that can stay SMOOTH across its joints.
 *
 * `BezierEntity` is exactly one cubic, and `tangent` covers only line+circle/arc
 * and circle/arc pairs — so a freehand curve had to be drawn segment by
 * segment, each an independent entity, kinking at every seam with nothing able
 * to hold the tangents in line (#248).
 *
 * SVG import builds these too (#257): a run of consecutive cubics in one path
 * accumulates and flushes as ONE chain, the same way a run of lines flushes as
 * one polyline. So a curve drawn here, exported and read back comes back as the
 * curve it was, not as a handful of unrelated segments.
 *
 * ## Shape
 *
 * One array of NODES, not several parallel arrays. Each node carries its own
 * id, its on-curve position, its two handles and whether it is smooth:
 *
 *   segment i = nodes[i].pos → nodes[i].outH → nodes[i+1].inH → nodes[i+1].pos
 *
 * Adjacent segments therefore SHARE their knot by construction — there is no
 * second copy to drift — and nothing is addressed by array position. That is
 * the lesson `PolylineEntity.cornerRadii` records: keying off a stable id
 * "makes a whole class of bug unrepresentable", because a value cannot end up
 * on the wrong node after a splice, a reversal or an insert. The ids are inside
 * the node rather than in a `nodeIds` array beside it for the same reason —
 * flipping a polyline once reversed `points` and not `vertexIds`.
 *
 * Handles are ABSOLUTE positions, as `BezierEntity`'s p1/p2 are, so every
 * transform is "map each point" with no relative-offset special case.
 *
 * ## Smooth
 *
 * A smooth node holds its two handles collinear THROUGH the knot. Enforced in
 * {@link PolyBezierEntity.setPoint}, so the invariant holds whoever moves the
 * point — a drag, the solver, a paste — rather than only on the path that
 * happens to remember. That is what makes the curve smooth *by construction*
 * instead of smooth *if you are careful*.
 *
 * The opposite handle keeps its own LENGTH and takes the mirrored direction.
 * That is Illustrator's smooth point and Inkscape's "smooth" node; mirroring
 * length as well is their separate "symmetric" node, and forcing it here would
 * make one side of a joint unable to be gentler than the other.
 *
 * `smooth: false` is a deliberate CORNER, which every vector tool supports and
 * a chain of independent beziers could only ever produce by accident.
 */

import { bezierBounds, distToSegment, evalBezier, flattenBezier, splitBezier } from "../core/geom";
import { add, clone, dist, type Vec2 } from "../core/vec2";

/** One on-curve knot and the two handles that meet there. */
export interface BezierNode {
  /**
   * Stable across inserts and reversals — point keys are built from this, never
   * from the array index. See the file comment.
   */
  id: string;
  /** On-curve position. */
  pos: Vec2;
  /** Absolute control point for the segment ARRIVING at `pos`. */
  inH: Vec2;
  /** Absolute control point for the segment LEAVING `pos`. */
  outH: Vec2;
  /** Hold `inH` and `outH` collinear through `pos`; false is a corner. */
  smooth: boolean;
  /** When smooth, also hold the two handles at EQUAL length — a "mirror" node. */
  symmetric?: boolean;
}

/** Below this, a handle sits on its knot and has no direction to mirror. */
const HANDLE_EPS = 1e-9;

/** `pos` plus `len` in the direction away from `from` — the mirror of a handle. */
function mirrorHandle(pos: Vec2, from: Vec2, len: number): Vec2 {
  const dx = from.x - pos.x;
  const dy = from.y - pos.y;
  const d = Math.hypot(dx, dy);
  if (d < HANDLE_EPS) return clone(pos);
  return { x: pos.x - (dx / d) * len, y: pos.y - (dy / d) * len };
}

/**
 * Re-establish a smooth node's collinearity after `moved` was set.
 *
 * `moved` names which handle the caller just placed; the OTHER one is turned to
 * face the opposite way, keeping the length it already had.
 */
export function reflowSmooth(n: BezierNode, moved: "in" | "out"): void {
  if (!n.smooth) return;
  // A symmetric node mirrors the other handle at the MOVED handle's length, so
  // the pair stays equal; a plain smooth node mirrors direction only, keeping
  // the opposite handle's own length.
  if (moved === "out") {
    const len = n.symmetric ? dist(n.outH, n.pos) : dist(n.inH, n.pos);
    n.inH = mirrorHandle(n.pos, n.outH, len);
  } else {
    const len = n.symmetric ? dist(n.inH, n.pos) : dist(n.outH, n.pos);
    n.outH = mirrorHandle(n.pos, n.inH, len);
  }
}

/** A node with both handles tucked onto the knot — a corner until dragged out. */
export function bezierNode(id: string, pos: Vec2, smooth = true): BezierNode {
  return { id, pos: clone(pos), inH: clone(pos), outH: clone(pos), smooth };
}

/** The four control points of segment `i` of `nodes`, or null if there is none. */
export function bezierSegment(
  nodes: BezierNode[],
  closed: boolean,
  i: number,
): [Vec2, Vec2, Vec2, Vec2] | null {
  const n = nodes.length;
  const count = closed ? n : n - 1;
  if (n < 2 || i < 0 || i >= count) return null;
  const a = nodes[i];
  const b = nodes[(i + 1) % n];
  return [clone(a.pos), clone(a.outH), clone(b.inH), clone(b.pos)];
}

/** How many cubic segments this chain has. */
export function bezierSegmentCount(nodes: BezierNode[], closed: boolean): number {
  if (nodes.length < 2) return 0;
  return closed ? nodes.length : nodes.length - 1;
}

/**
 * Flatten the whole chain to a polyline — THE SEAM, as `outlinePoints` is for a
 * rectangle or an ellipse.
 *
 * Each segment's own first point is dropped after the first, so the shared knot
 * appears once. A CLOSED chain does not repeat its start either: consumers
 * treat a closed ring as implicitly joined, which is what `PolylineEntity` does.
 */
export function flattenBezierChain(
  nodes: BezierNode[],
  closed: boolean,
  toleranceMM: number,
): Vec2[] {
  const out: Vec2[] = [];
  const count = bezierSegmentCount(nodes, closed);
  for (let i = 0; i < count; i++) {
    const seg = bezierSegment(nodes, closed, i);
    if (!seg) continue;
    const pts = flattenBezier(seg[0], seg[1], seg[2], seg[3], toleranceMM);
    for (let k = i === 0 ? 0 : 1; k < pts.length; k++) out.push(pts[k]);
  }
  // A closed ring's last flattened point IS its first knot; drop the duplicate
  // so `signedArea` and the clipper paths see a clean ring.
  if (closed && out.length > 1 && dist(out[0], out[out.length - 1]) < HANDLE_EPS) out.pop();
  return out;
}

/** Exact bounds of the chain, from each segment's true cubic extrema. */
export function bezierChainBounds(
  nodes: BezierNode[],
  closed: boolean,
): { min: Vec2; max: Vec2 } | null {
  if (nodes.length === 0) return null;
  if (nodes.length === 1) return { min: clone(nodes[0].pos), max: clone(nodes[0].pos) };
  let min: Vec2 | null = null;
  let max: Vec2 | null = null;
  for (let i = 0; i < bezierSegmentCount(nodes, closed); i++) {
    const seg = bezierSegment(nodes, closed, i);
    if (!seg) continue;
    const b = bezierBounds(seg[0], seg[1], seg[2], seg[3]);
    min = min ? { x: Math.min(min.x, b.min.x), y: Math.min(min.y, b.min.y) } : b.min;
    max = max ? { x: Math.max(max.x, b.max.x), y: Math.max(max.y, b.max.y) } : b.max;
  }
  return min && max ? { min, max } : null;
}

/** Distance from `p` to the chain, measured against the flattened curve. */
export function distToBezierChain(nodes: BezierNode[], closed: boolean, p: Vec2): number {
  const pts = flattenBezierChain(nodes, closed, 0.1);
  if (pts.length === 0) return Number.POSITIVE_INFINITY;
  if (pts.length === 1) return dist(p, pts[0]);
  let d = Number.POSITIVE_INFINITY;
  const segs = closed ? pts.length : pts.length - 1;
  for (let i = 0; i < segs; i++) {
    d = Math.min(d, distToSegment(p, pts[i], pts[(i + 1) % pts.length]));
  }
  return d;
}

/** Move every point of a node by `d` — the knot carries its handles. */
export function translateNode(n: BezierNode, d: Vec2): void {
  n.pos = add(n.pos, d);
  n.inH = add(n.inH, d);
  n.outH = add(n.outH, d);
}

/**
 * Point keys this entity answers to.
 *
 * `n<id>` is the knot — constrainable, like a polyline's `v<id>`. `n<id>.in`
 * and `n<id>.out` are the handles, pickable and draggable but not
 * constrainable, exactly as `BezierEntity`'s p1/p2 are.
 */
export const nodeKey = (id: string): string => `n${id}`;
export const handleKey = (id: string, which: "in" | "out"): string => `n${id}.${which}`;

/** Split a point key back into its node id and which point of it is meant. */
export function parseNodeKey(key: string): { id: string; part: "pos" | "in" | "out" } | null {
  if (!key.startsWith("n")) return null;
  const body = key.slice(1);
  if (body.endsWith(".in")) return { id: body.slice(0, -3), part: "in" };
  if (body.endsWith(".out")) return { id: body.slice(0, -4), part: "out" };
  return body ? { id: body, part: "pos" } : null;
}

/**
 * Fraction of the distance to a neighbouring knot that a freshly-smoothed
 * handle reaches. A third is the value a cubic needs to approximate a circular
 * arc, and it is what Inkscape's "make node smooth" and every
 * curve-through-points fit use.
 */
const AUTO_HANDLE_FRACTION = 1 / 3;

/**
 * Make node `i` smooth, pulling its handles OUT if they have nowhere to point.
 *
 * `reflowSmooth` is the wrong tool for this: it keeps the OPPOSITE handle's own
 * length, and a corner node's handles are both tucked on the knot at length
 * zero — so flipping `smooth` on a corner reflowed zero onto zero and changed
 * nothing at all. A chain drawn with plain clicks could never be curved
 * afterwards, because a handle hidden under its knot cannot be grabbed either.
 * Found by driving the app, not by reading this file.
 *
 * So each handle KEEPS the length it has and is GIVEN one if it has none. The
 * direction comes from whichever handle is already pulled out — respecting a
 * shape someone has set by hand — and only when neither is, from the chord
 * between the two NEIGHBOURING knots, which is the tangent a smooth curve
 * through three points has. A supplied length is {@link AUTO_HANDLE_FRACTION}
 * of the gap to that side's neighbour, taken per side so an uneven chain does
 * not get a handle longer than its own segment.
 *
 * An END node of an open chain has one neighbour, so the chord degenerates to
 * the single segment it does have; both handles lie along it. The unused one
 * costs nothing and is there the moment the chain is closed or extended.
 */
export function smoothNode(nodes: BezierNode[], closed: boolean, i: number): void {
  const n = nodes[i];
  if (!n) return;
  n.smooth = true;
  n.symmetric = false;

  const inLen = dist(n.inH, n.pos);
  const outLen = dist(n.outH, n.pos);
  const count = nodes.length;
  const prev = i > 0 ? nodes[i - 1] : closed ? nodes[count - 1] : undefined;
  const next = i < count - 1 ? nodes[i + 1] : closed ? nodes[0] : undefined;

  // The forward tangent, as a unit vector: the way `outH` points.
  let ux: number;
  let uy: number;
  if (outLen >= HANDLE_EPS) {
    ux = (n.outH.x - n.pos.x) / outLen;
    uy = (n.outH.y - n.pos.y) / outLen;
  } else if (inLen >= HANDLE_EPS) {
    ux = (n.pos.x - n.inH.x) / inLen;
    uy = (n.pos.y - n.inH.y) / inLen;
  } else {
    if (!prev && !next) return; // a lone node has no direction to take
    const from = prev?.pos ?? n.pos;
    const to = next?.pos ?? n.pos;
    const d = dist(from, to);
    if (d < HANDLE_EPS) return; // neighbours on top of each other: no direction
    ux = (to.x - from.x) / d;
    uy = (to.y - from.y) / d;
  }

  const backReach =
    (prev ? dist(n.pos, prev.pos) : dist(n.pos, next?.pos ?? n.pos)) * AUTO_HANDLE_FRACTION;
  const fwdReach =
    (next ? dist(n.pos, next.pos) : dist(n.pos, prev?.pos ?? n.pos)) * AUTO_HANDLE_FRACTION;
  const back = inLen >= HANDLE_EPS ? inLen : backReach;
  const fwd = outLen >= HANDLE_EPS ? outLen : fwdReach;
  n.inH = { x: n.pos.x - ux * back, y: n.pos.y - uy * back };
  n.outH = { x: n.pos.x + ux * fwd, y: n.pos.y + uy * fwd };
}

/**
 * Make node `i` a corner, pulling its handles back onto the knot.
 *
 * The mirror of {@link smoothNode}, and it has to retract rather than just
 * clear the flag: a node whose handles stay where a smooth pull put them still
 * draws a curve, so "corner" would leave the joint visibly rounded.
 */
export function cornerNode(nodes: BezierNode[], i: number): void {
  const n = nodes[i];
  if (!n) return;
  n.smooth = false;
  n.symmetric = false;
  n.inH = clone(n.pos);
  n.outH = clone(n.pos);
}

/**
 * Make node `i` symmetric: smooth, with both handles mirroring each other at the
 * SAME length (Figma's "mirror", Inkscape's "symmetric").
 *
 * A corner has no handles to mirror, so `smoothNode` runs first to give the knot
 * a direction along its neighbours' chord; the result is then equalised to the
 * longer handle. `smoothNode`'s equal-length cousin.
 */
export function symmetricNode(nodes: BezierNode[], closed: boolean, i: number): void {
  const n = nodes[i];
  if (!n) return;
  smoothNode(nodes, closed, i); // a tucked node has no direction to mirror
  n.symmetric = true;
  const inLen = dist(n.inH, n.pos);
  const outLen = dist(n.outH, n.pos);
  if (outLen >= inLen && outLen >= HANDLE_EPS) {
    n.inH = mirrorHandle(n.pos, n.outH, outLen);
  } else if (inLen >= HANDLE_EPS) {
    n.outH = mirrorHandle(n.pos, n.inH, inLen);
  }
}

/**
 * Split segment `i` at parameter `t`, inserting a node there (#258).
 *
 * The curve does not move. De Casteljau's split of a cubic is two cubics that
 * together trace the original exactly, so the new node lands ON the curve and
 * the four handles around it are the ones that keep it there — which is the
 * whole reason to split rather than to guess a position and re-fit.
 *
 * The new node is SMOOTH, and not as a choice: the split hands back control
 * points that are already collinear through it. Saying otherwise would make
 * `smooth` disagree with the geometry it describes.
 *
 * Returns the index of the new node, or -1 when there was no such segment.
 */
export function insertNodeAt(
  nodes: BezierNode[],
  closed: boolean,
  i: number,
  t: number,
  id: string,
): number {
  const seg = bezierSegment(nodes, closed, i);
  if (!seg) return -1;
  const tt = Math.min(1 - 1e-6, Math.max(1e-6, t));
  const { left, right } = splitBezier(seg[0], seg[1], seg[2], seg[3], tt);

  const a = nodes[i];
  const bNode = nodes[(i + 1) % nodes.length];
  a.outH = left[1];
  bNode.inH = right[2];

  const mid: BezierNode = {
    id,
    pos: clone(left[3]),
    inH: left[2],
    outH: right[1],
    smooth: true,
  };
  nodes.splice(i + 1, 0, mid);
  return i + 1;
}

/**
 * Remove node `i`, rejoining its neighbours.
 *
 * The curve DOES move here, and there is no way for it not to: the span it ran
 * through is gone. The neighbours keep their own handles, so the change is
 * local to the two segments that become one.
 *
 * Refused below two remaining nodes — a chain of one has no segment, and an
 * entity that draws nothing is worse than a delete that says no.
 */
export function deleteNodeAt(nodes: BezierNode[], i: number): boolean {
  if (i < 0 || i >= nodes.length || nodes.length <= 2) return false;
  nodes.splice(i, 1);
  return true;
}

/** Index of the node with `id`, or -1. */
export function nodeIndexById(nodes: BezierNode[], id: string): number {
  return nodes.findIndex((n) => n.id === id);
}

/**
 * Which segment of the chain `p` is nearest, and where along it.
 *
 * Bracketed on a sampled polyline then refined by bisection on the true curve
 * — the same two-step the single bezier's trim uses, and for the same reason:
 * there is no closed form for the nearest point on a cubic.
 */
export function closestOnChain(
  nodes: BezierNode[],
  closed: boolean,
  p: Vec2,
): { segment: number; t: number; dist: number } | null {
  const count = bezierSegmentCount(nodes, closed);
  if (count === 0) return null;
  let best = { segment: -1, t: 0, dist: Number.POSITIVE_INFINITY };
  const SAMPLES = 24;
  for (let i = 0; i < count; i++) {
    const s = bezierSegment(nodes, closed, i);
    if (!s) continue;
    for (let k = 0; k <= SAMPLES; k++) {
      const t = k / SAMPLES;
      const q = evalBezier(s[0], s[1], s[2], s[3], t);
      const d = dist(q, p);
      if (d < best.dist) best = { segment: i, t, dist: d };
    }
  }
  if (best.segment < 0) return null;

  const s = bezierSegment(nodes, closed, best.segment);
  if (s) {
    let lo = Math.max(0, best.t - 1 / SAMPLES);
    let hi = Math.min(1, best.t + 1 / SAMPLES);
    for (let k = 0; k < 24; k++) {
      const m1 = lo + (hi - lo) / 3;
      const m2 = hi - (hi - lo) / 3;
      const d1 = dist(evalBezier(s[0], s[1], s[2], s[3], m1), p);
      const d2 = dist(evalBezier(s[0], s[1], s[2], s[3], m2), p);
      if (d1 < d2) hi = m2;
      else lo = m1;
    }
    const t = (lo + hi) / 2;
    best = { segment: best.segment, t, dist: dist(evalBezier(s[0], s[1], s[2], s[3], t), p) };
  }
  return best;
}

/**
 * A node id `nodes` does not already use.
 *
 * Counting upward rather than from the highest existing id: ids are opaque
 * strings (the Pen tool writes "1", "2", a loaded file could hold anything), so
 * "one more than the biggest number" is not a question that always has an
 * answer. This one always terminates and never collides.
 *
 * Lives here because two callers wanted it — inserting a node from the context
 * menu, and cutting one in at a trim. Two copies of an id-minting rule is how
 * they end up disagreeing about what counts as taken.
 */
export function freshNodeId(nodes: BezierNode[], prefix = ""): string {
  const taken = new Set(nodes.map((n) => n.id));
  for (let i = nodes.length; ; i++) {
    const id = `${prefix}${i}`;
    if (!taken.has(id)) return id;
  }
}

/** Reverse the chain in place, swapping each node's handles with it. */
export function reverseNodes(nodes: BezierNode[]): void {
  nodes.reverse();
  for (const n of nodes) {
    const t = n.inH;
    n.inH = n.outH;
    n.outH = t;
  }
}
