/**
 * G-code → toolpath geometry, for the export-preview backplot.
 *
 * Walks a posted program the same way {@link ./timeEstimate} does (absolute G90,
 * modal motion mode, incremental I/J arcs) but collects the XY path instead of the
 * time: a list of polylines tagged rapid (G0 traverse) vs cut (G1/G2/G3), with arcs
 * tessellated into short chords. Purely geometric and DOM-free so it can be unit
 * tested and drawn by the preview dialog on a plain canvas. Z is ignored — the
 * backplot is a top-down 2-D view that works for mill, laser, and (unrolled) rotary
 * programs alike.
 */

import type { Vec2 } from "../core/vec2";
import { wordMap } from "./gcodeWords";
import { headerBit } from "./jobFacts";

export interface ToolpathSegment {
  /** true = G0 traverse (drawn faint/dashed), false = a cutting move. */
  rapid: boolean;
  /**
   * True when this is a pure plunge — a linear feed move with no XY change, only
   * Z. Its 2-D footprint is a single point, which the canvas backplot draws as a
   * hole marker rather than a path (see `BackplotLayer.drill`). A plunge is its
   * own segment, never merged into a neighbouring run.
   */
  plunge?: boolean;
  /** Connected world-XY polyline (mm). Consecutive same-kind moves are merged. */
  pts: Vec2[];
}

/**
 * Somewhere the bit goes straight down and comes out again without cutting
 * sideways: a drilled hole. It is one point seen from above, so a picture made of
 * lines leaves it out, and whoever draws one has to mark these.
 */
export interface ProgramHole {
  at: Vec2;
  /**
   * How wide it comes out (mm), from the toolpath's header line. Absent when the
   * program does not say, or when the bit is pointed or round-ended and the width
   * depends on the depth.
   */
  diameter?: number;
}

export interface ToolpathBounds {
  min: Vec2;
  max: Vec2;
}

export interface GcodeToolpath {
  segments: ToolpathSegment[];
  /** Drilled holes, in the order they are drilled. A pecked hole is one hole. */
  holes: ProgramHole[];
  /** XY extent of all motion, or null when nothing moved. */
  bounds: ToolpathBounds | null;
}

/** Swept angle (0, 2π] from `a0` to `a1` in the given direction (ccw = G3). */
function sweptAngle(a0: number, a1: number, ccw: boolean): number {
  let d = ccw ? a1 - a0 : a0 - a1;
  while (d <= 1e-9) d += 2 * Math.PI;
  return d;
}

/**
 * Parse a G-code program into rapid/cut polylines. Non-motion lines (comments,
 * G21/G90, M/S/T) are skipped; unknown axes (A, etc.) don't contribute to XY.
 */
export function parseGcodePath(gcode: string): GcodeToolpath {
  let x = 0;
  let y = 0;
  let z = Infinity; // unknown, so the first move down counts as down
  let motion: 0 | 1 | 2 | 3 | null = null;

  const holes: ProgramHole[] = [];
  /** Width of a hole the bit in use would drill. */
  let bore: number | undefined;
  // Since the last rapid: whether the bit was fed straight down, and whether it
  // cut in any other way. Down and nothing else is a hole.
  let down = false;
  let across = false;
  const endHole = (): void => {
    const last = holes.at(-1);
    const again = last?.at.x === x && last.at.y === y && last.diameter === bore;
    if (down && !across && !again)
      holes.push({ at: { x, y }, ...(bore === undefined ? {} : { diameter: bore }) });
    down = across = false;
  };

  const segments: ToolpathSegment[] = [];
  let cur: ToolpathSegment | null = null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  const expand = (p: Vec2): void => {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  };
  const grow = (rapid: boolean, pts: Vec2[]): void => {
    if (cur && cur.rapid === rapid) {
      for (const p of pts) {
        cur.pts.push(p);
        expand(p);
      }
    } else {
      const start = { x, y }; // begin the new run at the current point
      cur = { rapid, pts: [start, ...pts] };
      segments.push(cur);
      expand(start);
      for (const p of pts) expand(p);
    }
  };

  for (const raw of gcode.split("\n")) {
    const w = wordMap(raw);
    if (w.size === 0) {
      const bit = headerBit(raw.trimEnd());
      if (bit) bore = bit.kind === "drill" || bit.kind === "end-mill" ? bit.diameter : undefined;
      continue;
    }
    if (w.has("G")) {
      const g = w.get("G")!;
      if (g === 0 || g === 1 || g === 2 || g === 3) motion = g;
    }
    // Round a cylinder the cut can be a turn of A alone, which has no X or Y.
    if (motion === 1 && w.has("A")) across = true;
    const hasMove = w.has("X") || w.has("Y") || w.has("Z") || w.has("I") || w.has("J");
    if (motion === null || !hasMove) continue;

    const nx = w.has("X") ? w.get("X")! : x;
    const ny = w.has("Y") ? w.get("Y")! : y;
    const nz = w.has("Z") ? w.get("Z")! : z;
    if (motion === 0) endHole();
    else if (motion !== 1 || nx !== x || ny !== y) across = true;
    else if (nz < z) down = true;

    if (motion === 2 || motion === 3) {
      const cx = x + (w.get("I") ?? 0);
      const cy = y + (w.get("J") ?? 0);
      const r = Math.hypot(x - cx, y - cy);
      const closed = Math.hypot(nx - x, ny - y) < 1e-6;
      const a0 = Math.atan2(y - cy, x - cx);
      const sweep = closed
        ? 2 * Math.PI
        : sweptAngle(a0, Math.atan2(ny - cy, nx - cx), motion === 3);
      const dir = motion === 3 ? 1 : -1;
      // Chord ≈ 0.4 mm, clamped so tiny arcs still get a couple of segments and
      // huge ones don't explode the point count.
      const steps = Math.min(240, Math.max(2, Math.ceil((r * sweep) / 0.4)));
      const pts: Vec2[] = [];
      for (let i = 1; i < steps; i++) {
        const a = a0 + dir * sweep * (i / steps);
        pts.push({ x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) });
      }
      pts.push({ x: nx, y: ny }); // exact endpoint (avoids tessellation drift)
      grow(false, pts);
    } else {
      // A linear feed that only changes Z is a pure plunge — the drill case.
      // Its XY footprint is one point, so it must be its own segment: merged
      // into a following lateral cut it would tag that whole run as a plunge.
      const plunge = motion === 1 && nx === x && ny === y && w.has("Z");
      if (plunge) {
        segments.push({
          rapid: false,
          pts: [
            { x, y },
            { x, y },
          ],
          plunge: true,
        });
        cur = null;
      } else {
        grow(motion === 0, [{ x: nx, y: ny }]);
      }
    }

    x = nx;
    y = ny;
    z = nz;
  }
  endHole();

  const bounds =
    minX <= maxX && minY <= maxY ? { min: { x: minX, y: minY }, max: { x: maxX, y: maxY } } : null;
  return { segments, holes, bounds };
}
