/**
 * A chain of cubic Bezier segments that can stay SMOOTH across its joints.
 *
 * `BezierEntity` is exactly one cubic, and `tangent` covers only line+circle/arc
 * and circle/arc pairs — so a freehand curve had to be drawn segment by
 * segment, each an independent entity, kinking at every seam with nothing able
 * to hold the tangents in line (#248). An imported SVG path arrived the same
 * way: one `BezierEntity` per cubic.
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

import { bezierBounds, distToSegment, flattenBezier } from "../core/geom";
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
  if (moved === "out") {
    n.inH = mirrorHandle(n.pos, n.outH, dist(n.inH, n.pos));
  } else {
    n.outH = mirrorHandle(n.pos, n.inH, dist(n.outH, n.pos));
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

/** Reverse the chain in place, swapping each node's handles with it. */
export function reverseNodes(nodes: BezierNode[]): void {
  nodes.reverse();
  for (const n of nodes) {
    const t = n.inH;
    n.inH = n.outH;
    n.outH = t;
  }
}

