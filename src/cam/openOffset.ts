/**
 * A profile beside an OPEN line: the tool centre runs one radius to the left or
 * the right of what was drawn, so one edge of the cut lands exactly on the line.
 * Vectric's "Outside / Left" and "Inside / Right" for open vectors: on an open
 * line there is no inside or outside, so the two sides of a profile become the
 * two sides of the line, read along the direction it was drawn in.
 *
 *   outside → LEFT of the drawing direction
 *   inside  → RIGHT of it
 *
 * Shared by the G-code (cam/gcode.ts) and the stock preview
 * (cam/stockRasterizer.ts), so the two cannot draw different cuts.
 */
import type { Vec2 } from "../core/vec2";
import type { CADDocument } from "../model/document";
import { opLinePaths } from "./linePaths";
import type { CAMOperation } from "./types";

/** Points closer than this are one point, mm. */
const SAME = 1e-6;
/**
 * Largest gap, mm, between a corner's round and its chords. A chord sits INSIDE
 * the arc, so it is the amount the tool reaches past the drawn line there.
 */
const ROUND_TOLERANCE = 0.002;
/** Largest turn, radians, between two points of a corner's round. */
const MAX_ROUND_STEP = Math.PI / 18;

const cross = (ax: number, ay: number, bx: number, by: number): number => ax * by - ay * bx;

/** Where segment p0→p1 properly crosses q0→q1, if it does. */
function crossing(p0: Vec2, p1: Vec2, q0: Vec2, q1: Vec2): Vec2 | null {
  const rx = p1.x - p0.x,
    ry = p1.y - p0.y;
  const sx = q1.x - q0.x,
    sy = q1.y - q0.y;
  const den = cross(rx, ry, sx, sy);
  if (Math.abs(den) < 1e-12) return null;
  const qpx = q0.x - p0.x,
    qpy = q0.y - p0.y;
  const t = cross(qpx, qpy, sx, sy) / den;
  const u = cross(qpx, qpy, rx, ry) / den;
  const e = 1e-9;
  if (t <= e || t >= 1 - e || u <= e || u >= 1 - e) return null;
  return { x: p0.x + t * rx, y: p0.y + t * ry };
}

/**
 * Cut out every loop where the path crosses itself, keeping the outermost run:
 * from each segment, jump to the LAST later segment it crosses. On the inner
 * side of a corner the two offset segments overlap past the miter point; this
 * trims them back to it. Where a bend is tighter than the tool, the loop is the
 * part the tool cannot reach, and it is dropped.
 */
function removeLoops(q: Vec2[]): Vec2[] {
  const m = q.length;
  if (m < 4) return q;
  const out: Vec2[] = [q[0]];
  let cur = q[0];
  let i = 0;
  while (i < m - 1) {
    let jump: { j: number; at: Vec2 } | null = null;
    for (let j = m - 2; j >= i + 2; j--) {
      const at = crossing(cur, q[i + 1], q[j], q[j + 1]);
      if (at) {
        jump = { j, at };
        break;
      }
    }
    if (jump) {
      out.push(jump.at);
      cur = jump.at;
      i = jump.j;
    } else {
      out.push(q[i + 1]);
      cur = q[i + 1];
      i++;
    }
  }
  return out;
}

/**
 * Offset an open polyline sideways by `d` mm: positive to the LEFT of the
 * direction it runs in, negative to the right. Corners on the far side are
 * rounded about the drawn corner (the tool swings round it, leaving the drawn
 * corner sharp); corners on the near side are trimmed to where the two offsets
 * meet.
 */
export function offsetOpenPath(pts: Vec2[], d: number): Vec2[] {
  const p: Vec2[] = [];
  for (const v of pts)
    if (p.length === 0 || Math.hypot(v.x - p[p.length - 1].x, v.y - p[p.length - 1].y) > SAME)
      p.push(v);
  if (p.length < 2 || d === 0) return p;

  const n = p.length - 1;
  const dir: Vec2[] = [];
  for (let i = 0; i < n; i++) {
    const dx = p[i + 1].x - p[i].x,
      dy = p[i + 1].y - p[i].y;
    const L = Math.hypot(dx, dy);
    dir.push({ x: dx / L, y: dy / L });
  }
  // Left normal of a direction is (-y, x).
  const off = (v: Vec2, u: Vec2): Vec2 => ({ x: v.x - u.y * d, y: v.y + u.x * d });

  const raw: Vec2[] = [off(p[0], dir[0]), off(p[1], dir[0])];
  for (let k = 1; k < n; k++) {
    const a = dir[k - 1],
      b = dir[k];
    const turn = cross(a.x, a.y, b.x, b.y); // > 0 turns left
    const start = off(p[k], a);
    const end = off(p[k], b);
    // The offset side is the OUTER side of the corner when the line turns away
    // from it: turning right (turn < 0) with the tool on the left, and so on.
    if (turn * d < -1e-12) {
      const a0 = Math.atan2(start.y - p[k].y, start.x - p[k].x);
      let a1 = Math.atan2(end.y - p[k].y, end.x - p[k].x);
      // Sweep the short way round, in the direction the corner turns.
      if (turn < 0) while (a1 > a0) a1 -= 2 * Math.PI;
      else while (a1 < a0) a1 += 2 * Math.PI;
      const r = Math.abs(d);
      const step = Math.min(MAX_ROUND_STEP, 2 * Math.acos(Math.max(0, 1 - ROUND_TOLERANCE / r)));
      const steps = Math.max(1, Math.ceil(Math.abs(a1 - a0) / step));
      for (let s = 1; s < steps; s++) {
        const t = a0 + ((a1 - a0) * s) / steps;
        raw.push({ x: p[k].x + r * Math.cos(t), y: p[k].y + r * Math.sin(t) });
      }
      raw.push(end);
    } else if (Math.hypot(end.x - start.x, end.y - start.y) > SAME) {
      // Inner corner: the two offsets overlap; removeLoops trims them.
      raw.push(end);
    }
    raw.push(off(p[k + 1], b));
  }
  return removeLoops(raw);
}

/** Which way an open line is offset for a profile's side: +1 left, −1 right. */
export function openSideSign(op: Pick<CAMOperation, "side">): 1 | -1 {
  return op.side === "inside" ? -1 : 1;
}

/**
 * The tool-centre paths for a profile's open lines, `entityIds` being the open
 * curves the closed-shape machinery could not chain into a loop. Each is read
 * the way every line-following toolpath reads lines (pieces that meet end to
 * end are one line) and offset one tool radius to the op's side.
 */
export function profileOpenLinePaths(
  op: CAMOperation,
  doc: CADDocument,
  entityIds: string[],
): { paths: Vec2[][]; notes: string[] } {
  if (entityIds.length === 0) return { paths: [], notes: [] };
  const { paths } = opLinePaths({ ...op, entityIds }, doc, { follower: "a profile" });
  const d = openSideSign(op) * (op.diameter / 2);
  const out: Vec2[][] = [];
  const notes: string[] = [];
  for (const p of paths) {
    if (p.pts.length < 2) continue;
    // A piece that joined up into a closed loop is still a closed loop — but the
    // closed-shape machinery already declined it, so cut it as drawn, open.
    const pts = p.closed ? [...p.pts, p.pts[0]] : p.pts;
    // Before open lines were cut here, an outline with a gap in it was SKIPPED
    // with a note, and the gap got noticed. Now it would be cut as a line, beside
    // it — so a line whose ends nearly meet still says so.
    const a = pts[0];
    const b = pts[pts.length - 1];
    const gap = Math.hypot(a.x - b.x, a.y - b.y);
    if (!p.closed && pts.length >= 3 && gap < op.diameter)
      notes.push(
        `an open line whose ends are ${gap.toFixed(3)}mm apart was cut along one side of it, not as a closed shape — if it should be closed, join its ends`,
      );
    const o = offsetOpenPath(pts, d);
    if (o.length >= 2) out.push(o);
  }
  return { paths: out, notes };
}
