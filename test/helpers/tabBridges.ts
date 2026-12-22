/**
 * Reading hold-down tabs back out of a posted program or a preview: the moves
 * that ride at the tab height between two deeper ones.
 */
import type { Vec2 } from "../../src/core/vec2";
import { type CADDocument, resolveOrigin } from "../../src/model/document";

/** One cutting move, in document coordinates. */
export interface Seg {
  a: Vec2;
  b: Vec2;
  z: number;
}

/**
 * The tab bridges in an ordered run of cutting moves: a move at the tab height
 * next to one cut deeper. (A whole lap at the tab height is a stepdown pass, not
 * a bridge.) Deduplicated, since each pass below the tabs rides the same ones.
 */
export function bridges(raw: Seg[], tabZ: number): Seg[] {
  const moves = mergeRuns(raw);
  const out: Seg[] = [];
  const seen = new Set<string>();
  const at = (i: number) => moves[i] && Math.abs(moves[i].z - tabZ) < 1e-3;
  const below = (i: number) => moves[i] && moves[i].z < tabZ - 1e-3;
  for (let i = 0; i < moves.length; i++) {
    if (!at(i)) continue;
    // Walk the run of tab-height moves and check it is bounded by deeper cuts.
    let j = i;
    while (at(j + 1)) j++;
    if (below(i - 1) && below(j + 1)) {
      for (let k = i; k <= j; k++) {
        const m = moves[k];
        const key = [m.a.x, m.a.y, m.b.x, m.b.y].map((v) => v.toFixed(2)).join(",");
        if (!seen.has(key)) {
          seen.add(key);
          out.push(m);
        }
      }
    }
    i = j;
  }
  return out;
}

/**
 * Join consecutive collinear moves at one Z: the preview records a sweep in
 * short chunks, the program as one move.
 */
function mergeRuns(moves: Seg[]): Seg[] {
  const out: Seg[] = [];
  for (const m of moves) {
    const last = out[out.length - 1];
    if (last && Math.abs(last.z - m.z) < 1e-6 && Math.hypot(last.b.x - m.a.x, last.b.y - m.a.y) < 1e-6) {
      const cross = (last.b.x - last.a.x) * (m.b.y - m.a.y) - (last.b.y - last.a.y) * (m.b.x - m.a.x);
      const dot = (last.b.x - last.a.x) * (m.b.x - m.a.x) + (last.b.y - last.a.y) * (m.b.y - m.a.y);
      if (Math.abs(cross) < 1e-6 * Math.max(1, Math.abs(dot)) && dot > 0) {
        out[out.length - 1] = { a: last.a, b: m.b, z: m.z };
        continue;
      }
    }
    out.push({ ...m });
  }
  return out;
}

/** World-space feed moves (XY changing) from a posted program, with their Z. */
export function programMoves(doc: CADDocument, gcode: string): Seg[] {
  const { ox, oy, zOffset } = resolveOrigin(doc);
  const out: Seg[] = [];
  let x = 0;
  let y = 0;
  let z = 0;
  for (const raw of gcode.split(/\r?\n/)) {
    const line = raw.replace(/;.*$/, "").replace(/\([^)]*\)/g, "").trim();
    const g = /^G([0-3])\b/.exec(line);
    if (!g) continue;
    const word = (c: string) => {
      const m = new RegExp(`${c}(-?[\\d.]+)`).exec(line);
      return m ? Number(m[1]) : null;
    };
    const nx = word("X") ?? x;
    const ny = word("Y") ?? y;
    const nz = word("Z") ?? z;
    if (g[1] !== "0" && (nx !== x || ny !== y) && nz === z)
      out.push({ a: { x: x + ox, y: y + oy }, b: { x: nx + ox, y: ny + oy }, z: z - zOffset });
    x = nx;
    y = ny;
    z = nz;
  }
  return out;
}

export const mid = (s: Seg): Vec2 => ({ x: (s.a.x + s.b.x) / 2, y: (s.a.y + s.b.y) / 2 });
