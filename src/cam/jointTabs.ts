/**
 * The joints on a part's edges, for tab placement (`placeTabRegions` in
 * cam/tabs.ts). Finger joints have two sources:
 *
 * - the shape's `edgeJoints`, which the document's joint sync writes from
 *   `doc.fingerJoints`: a joint made with the Finger Joint tool;
 * - for a closed outline without any, the fingers drawn into it. The box
 *   generators' panels are plain outlines, and so is a box from another program;
 *   neither says where its joints are, but fingers have a shape of their own
 *   ({@link drawnCombs}). Read from the outline rather than recorded beside it, so
 *   there is nothing to go stale when a part is turned, nested or edited.
 *
 * A slot in from the edge, the half of a cross-lap, is always read from the
 * outline ({@link edgeSlots}).
 *
 * Empty for every other shape, which keeps its tabs exactly where they always
 * were.
 *
 * The program (cam/gcode.ts) and the 3-D preview (cam/stockRasterizer.ts) both
 * call this, for the same reason they both call `placeTabRegions`.
 */
import { type Entity, PolylineEntity, RECT_EDGE_KEYS, RectEntity } from "../model/entities";
import type { EdgeJointSpec } from "../model/fingerJoint";
import type { Vec2 } from "../core/vec2";
import { distToSeg, type TabKeepOut } from "./tabs";

/** How far the comb reaches either side of the drawn edge: the deeper of its two sides. */
const reachOf = (spec: EdgeJointSpec): number => Math.max(spec.settings.depthA, spec.settings.depthB);

export function jointKeepOut(ent: Entity | undefined, stockThickness: number): TabKeepOut[] {
  if (ent instanceof RectEntity) {
    if (ent.edgeJoints.size === 0) return [];
    const c = ent.corners();
    const out: TabKeepOut[] = [];
    for (let i = 0; i < 4; i++) {
      const spec = ent.edgeJoints.get(RECT_EDGE_KEYS[i]);
      if (spec) out.push({ a: c[i], b: c[(i + 1) % 4], reach: reachOf(spec) });
    }
    return out;
  }
  if (ent instanceof PolylineEntity) {
    if (!ent.closed) return [];
    if (ent.edgeJoints.size === 0) return outlineKeepOut(ent.outlinePoints(), stockThickness);
    const n = ent.points.length;
    const out: TabKeepOut[] = edgeSlots(ent.outlinePoints(), stockThickness);
    for (let i = 0; i < n; i++) {
      const spec = ent.edgeJoints.get(`mid_${ent.vertexIds[i]}`);
      if (spec) out.push({ a: ent.points[i], b: ent.points[(i + 1) % n], reach: reachOf(spec) });
    }
    return out;
  }
  return [];
}

/**
 * The joints that can be read from a closed outline alone: also what a part drawn
 * as separate lines has, there being no one shape to ask.
 */
export function outlineKeepOut(pts: readonly Vec2[], stockThickness: number): TabKeepOut[] {
  const combs = drawnCombs(pts, stockThickness);
  // A finger joint's own slots are the comb's to look after: it knows which of
  // its faces a tab may go on when there is nowhere else.
  const inComb = (s: TabKeepOut): boolean =>
    combs.some((c) => distToSeg(s.b, c.a, c.b) <= c.reach + 1e-3);
  return [...combs, ...edgeSlots(pts, stockThickness).filter((s) => !inComb(s))];
}

/** A finger is as deep as the board it meets is thick; more than this is not a finger. */
const MAX_DEPTH = 1.5;
/** Steps closer to square than this many times their depth are a notched corner, not a finger. */
const MIN_RUN = 1.2;

/**
 * The finger joints drawn into the closed outline `pts`, one entry per comb.
 *
 * A comb is an edge that steps in and out: runs all going the same way, joined
 * by square steps of one depth, alternately in and out. The depth has to be
 * about the board's thickness ({@link MAX_DEPTH}), which is what keeps a cross-lap
 * slot or an L-shaped part from being taken for one. A single step counts too
 * (a corner with two fingers has only one), if it is not the notched corner of a
 * drawer bottom, whose step is as long as it is deep.
 *
 * Each entry lies along the comb's middle, reaching to the finger ends on one
 * side and the slot floors on the other. Wrong either way only moves a tab.
 */
export function drawnCombs(pts: readonly Vec2[], stockThickness: number): TabKeepOut[] {
  const v = pts.filter((p, i) => {
    const q = pts[(i + 1) % pts.length];
    return Math.hypot(q.x - p.x, q.y - p.y) > 1e-6;
  });
  const n = v.length;
  if (n < 6 || !(stockThickness > 0)) return [];
  const edge = v.map((p, i) => {
    const q = v[(i + 1) % n];
    const len = Math.hypot(q.x - p.x, q.y - p.y);
    return { len, x: (q.x - p.x) / len, y: (q.y - p.y) / len };
  });
  /** Which way edge `i` steps between two parallel runs: +1 left, −1 right, 0 not a step. */
  const stepAt = (i: number): number => {
    const r = edge[i];
    const a = edge[(i - 1 + n) % n];
    const b = edge[(i + 1) % n];
    if (r.len > MAX_DEPTH * stockThickness) return 0;
    if (a.x * b.x + a.y * b.y < 1 - 1e-6 || Math.abs(a.x * r.x + a.y * r.y) > 1e-3) return 0;
    if (Math.min(a.len, b.len) < MIN_RUN * r.len) return 0;
    return a.x * r.y - a.y * r.x > 0 ? 1 : -1;
  };
  const step = v.map((_, i) => stepAt(i));
  /** Step `i + 2` carries on the comb step `i` is in. */
  const goesOn = (i: number): boolean => {
    const j = (i + 2) % n;
    return step[i] !== 0 && step[j] === -step[i] && Math.abs(edge[i].len - edge[j].len) < 1e-3;
  };

  const out: TabKeepOut[] = [];
  for (let i = 0; i < n; i++) {
    if (step[i] === 0 || goesOn((i - 2 + n) % n)) continue; // not a comb's first step
    let last = i;
    let widest = 0;
    while (goesOn(last % n) && last - i < n) {
      widest = Math.max(widest, edge[(last + 1) % n].len);
      last += 2;
    }
    const depth = edge[i].len;
    // The runs at the comb's two ends are fingers too, but on a long edge with
    // one small step they are the edge itself: count no more than a finger's worth.
    const cap = Math.max(widest, 4 * depth);
    const d = edge[(i - 1 + n) % n];
    const head = Math.min(cap, edge[(i - 1 + n) % n].len);
    const tail = Math.min(cap, edge[(last + 1) % n].len);
    // Middle of the comb's depth, at the first and the last step.
    const p = v[i % n];
    const q = v[last % n];
    const inward = { x: (edge[i].x * depth) / 2, y: (edge[i].y * depth) / 2 };
    const sign = step[last % n] === step[i] ? 1 : -1;
    out.push({
      a: { x: p.x + inward.x - d.x * head, y: p.y + inward.y - d.y * head },
      b: { x: q.x + sign * inward.x + d.x * tail, y: q.y + sign * inward.y + d.y * tail },
      reach: depth / 2,
    });
  }
  return out;
}

/** A slot takes a board, with some clearance. Wider than this many boards is a gap between two legs. */
const MAX_SLOT_WIDTH = 1.5;

/**
 * The square-bottomed slots running in from the edge of the closed outline `pts`,
 * one entry per slot, from its mouth to its floor.
 *
 * Another board slides into one, so nothing may be left standing on its walls or
 * its floor. It is two walls facing each other across a floor no wider than a
 * board, with the material on the far side of all three: the same three edges
 * with the material between them are a tongue. Shallower than half its width it
 * is a nick in the edge, not something a board goes into.
 */
export function edgeSlots(pts: readonly Vec2[], stockThickness: number): TabKeepOut[] {
  const v = corners(pts);
  const n = v.length;
  if (n < 8 || !(stockThickness > 0)) return [];
  let area2 = 0;
  for (let i = 0; i < n; i++) area2 += v[i].x * v[(i + 1) % n].y - v[(i + 1) % n].x * v[i].y;
  const winding = area2 >= 0 ? 1 : -1;
  const edge = v.map((p, i) => {
    const q = v[(i + 1) % n];
    const len = Math.hypot(q.x - p.x, q.y - p.y);
    return { len, x: (q.x - p.x) / len, y: (q.y - p.y) / len };
  });
  const out: TabKeepOut[] = [];
  for (let i = 0; i < n; i++) {
    const floor = edge[i];
    const down = edge[(i - 1 + n) % n];
    const up = edge[(i + 1) % n];
    if (floor.len > MAX_SLOT_WIDTH * stockThickness) continue;
    if (down.x * up.x + down.y * up.y > -1 + 1e-6) continue; // walls not facing
    if (Math.abs(down.x * floor.x + down.y * floor.y) > 1e-3) continue; // floor not square
    if ((down.x * floor.y - down.y * floor.x) * winding > 0) continue; // a tongue
    const depth = Math.min(down.len, up.len);
    if (depth < floor.len / 2) continue;
    const q = v[(i + 1) % n];
    const b = { x: (v[i].x + q.x) / 2, y: (v[i].y + q.y) / 2 };
    out.push({
      a: { x: b.x + up.x * depth, y: b.y + up.y * depth },
      b,
      reach: floor.len / 2,
      slot: true,
    });
  }
  return out;
}

/** The outline's corners: no repeated points, and none along a straight run. */
function corners(pts: readonly Vec2[]): Vec2[] {
  const v = pts.filter((p, i) => {
    const q = pts[(i + 1) % pts.length];
    return Math.hypot(q.x - p.x, q.y - p.y) > 1e-6;
  });
  return v.filter((p, i) => {
    const a = v[(i - 1 + v.length) % v.length];
    const b = v[(i + 1) % v.length];
    const cross = (p.x - a.x) * (b.y - p.y) - (p.y - a.y) * (b.x - p.x);
    return Math.abs(cross) > 1e-6 * Math.hypot(p.x - a.x, p.y - a.y) * Math.hypot(b.x - p.x, b.y - p.y);
  });
}
