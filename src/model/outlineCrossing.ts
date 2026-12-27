/**
 * Does a closed outline run into itself?
 *
 * A finger joint cuts into the edge it is on by its depth, whatever is there: on a
 * panel narrower than that it came out through the far side, and two joints facing each
 * other met in the middle. Both drew, and posted, an outline that crossed itself, with
 * nothing said.
 */
import type { Vec2 } from "../core/vec2";
import type { OutlinePart } from "./entities";

/** Two stretches of outline this close (mm) have nothing left between them. */
const TOUCH = 1e-6;
/** Straight lines an arc is looked at as: to its deepest point, and back. */
const ARC_LINES = 2;

interface Seg {
  a: Vec2;
  b: Vec2;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

function segments(parts: readonly OutlinePart[]): Seg[] {
  const out: Seg[] = [];
  const add = (a: Vec2, b: Vec2): void => {
    if (Math.hypot(b.x - a.x, b.y - a.y) <= TOUCH) return;
    out.push({
      a,
      b,
      minX: Math.min(a.x, b.x) - TOUCH,
      maxX: Math.max(a.x, b.x) + TOUCH,
      minY: Math.min(a.y, b.y) - TOUCH,
      maxY: Math.max(a.y, b.y) + TOUCH,
    });
  };
  for (const p of parts) {
    if (p.kind === "line") {
      add(p.a, p.b);
      continue;
    }
    const full = 2 * Math.PI;
    const turn = (((p.endAngle - p.startAngle) % full) + full) % full;
    const sweep = p.ccw ? turn : turn - full;
    const at = (k: number): Vec2 => {
      const t = p.startAngle + (sweep * k) / ARC_LINES;
      return { x: p.center.x + p.radius * Math.cos(t), y: p.center.y + p.radius * Math.sin(t) };
    };
    for (let k = 0; k < ARC_LINES; k++) add(at(k), at(k + 1));
  }
  return out;
}

/** How far `p` is to the left of the line through `s`, mm. */
function side(s: Seg, p: Vec2): number {
  const dx = s.b.x - s.a.x;
  const dy = s.b.y - s.a.y;
  return (dx * (p.y - s.a.y) - dy * (p.x - s.a.x)) / Math.hypot(dx, dy);
}

const bothBeyond = (u: number, v: number): boolean =>
  (u > TOUCH && v > TOUCH) || (u < -TOUCH && v < -TOUCH);

/** Their boxes overlap already; apart if either lies wholly on one side of the other's line. */
const meet = (s: Seg, t: Seg): boolean =>
  !bothBeyond(side(s, t.a), side(s, t.b)) && !bothBeyond(side(t, s.a), side(t, s.b));

/** `t` follows `s` and goes straight back over it. */
function doublesBack(s: Seg, t: Seg): boolean {
  const dot = (s.b.x - s.a.x) * (t.b.x - t.a.x) + (s.b.y - s.a.y) * (t.b.y - t.a.y);
  return dot < 0 && Math.abs(side(s, t.b)) <= TOUCH;
}

/** Whether the closed ring of `parts` touches or crosses itself anywhere. */
export function outlineCrosses(parts: readonly OutlinePart[]): boolean {
  const segs = segments(parts);
  const n = segs.length;
  if (n < 4) return false;
  for (let i = 0; i < n; i++) if (doublesBack(segs[i], segs[(i + 1) % n])) return true;
  const order = segs.map((_, i) => i).sort((i, j) => segs[i].minX - segs[j].minX);
  for (let u = 0; u < n; u++) {
    const s = segs[order[u]];
    for (let v = u + 1; v < n && segs[order[v]].minX <= s.maxX; v++) {
      const t = segs[order[v]];
      if (t.minY > s.maxY || t.maxY < s.minY) continue;
      const apart = Math.abs(order[u] - order[v]);
      if (apart === 1 || apart === n - 1) continue; // next to each other: they share an end
      if (meet(s, t)) return true;
    }
  }
  return false;
}
