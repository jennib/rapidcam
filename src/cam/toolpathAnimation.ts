/**
 * Toolpath animation geometry: the ordered motion a posted program describes,
 * mapped into the 3-D preview's world frame so a marker (and, later, an
 * incremental stock reveal) can follow it.
 *
 * Pure and DOM-free, like {@link ./gcodeMotion} and {@link ./gcodePath}. It does
 * NOT re-derive material removal — that is the rasterizer's job (see the B2
 * toolpath-animation plan) — it only answers "where is the tool, in preview
 * world coordinates, along this program's ordered moves".
 *
 * The world frame mirrors {@link ./stockRasterizer} exactly, because a marker
 * that drifts from the height-map surface is the same bug a preview that
 * disagrees with the program is:
 *
 *   - the stock occupies canvas mm [sx, sx+stockW] × [sy, sy+stockH]
 *     (sx/sy from doc.stockRect, default 0,0 — see rasterSetup),
 *   - the preview centres the stock on the origin and uses Y-up height, so
 *       wx = gx − (sx + stockW/2)
 *       wy = stockT + z          (G-code z=0 is the stock top; cuts are negative)
 *       wz = (sy + stockH/2) − gy
 */

import { type CADDocument, stockFootprint } from "../model/document";
import type { GProgram } from "./gcodeMotion";

/** The stock's placement and size, in the same terms the rasterizer uses. */
export interface StockFrame {
  /** Stock origin in canvas mm (doc.stockRect.x, default 0). */
  sx: number;
  sy: number;
  /** Stock size in canvas mm (doc.stockRect, else canvas size). */
  stockW: number;
  stockH: number;
  /** Stock thickness in mm. */
  stockT: number;
}

/** Derive the animation frame from a document, exactly as `rasterSetup` does. */
export function stockFrame(doc: CADDocument): StockFrame {
  const { width, height } = stockFootprint(doc);
  const sx = doc.stockRect && !doc.isRotary ? doc.stockRect.x : 0;
  const sy = doc.stockRect && !doc.isRotary ? doc.stockRect.y : 0;
  return { sx, sy, stockW: width, stockH: height, stockT: doc.stockThickness };
}

/** A point in the 3-D preview's world frame (mm). */
export interface ToolFrame {
  /** Preview world X (mm, stock-centred). */
  x: number;
  /** Preview world Y — height above the table (mm). */
  y: number;
  /** Preview world Z (mm, stock-centred depth). */
  z: number;
}

/** Map one G-code point (canvas mm + depth) into the preview's world frame. */
export function gcodeToWorld(x: number, y: number, z: number, f: StockFrame): ToolFrame {
  return {
    x: x - (f.sx + f.stockW / 2),
    y: f.stockT + z,
    z: f.sy + f.stockH / 2 - y,
  };
}

/** One tessellated point along the toolpath, in preview world coordinates. */
export interface ToolSample {
  pos: ToolFrame;
  /**
   * True when the move that ARRIVED at this point was a G0 traverse. The first
   * sample (the work origin, before any motion) is marked false.
   */
  rapid: boolean;
}

/** Swept angle (0, 2π] from `a0` to `a1` in the given direction (ccw = G3). */
function sweptAngle(a0: number, a1: number, ccw: boolean): number {
  let d = ccw ? a1 - a0 : a0 - a1;
  while (d <= 1e-9) d += 2 * Math.PI;
  return d;
}

/**
 * Tessellate a posted program into ordered world-space samples. Consecutive
 * samples are joined by straight segments (arcs are chorded to ~0.4 mm), so
 * interpolating between neighbours follows the real path. Z is carried through;
 * G2/G3 arcs are XY-plane arcs at the current Z, matching the mill post (no
 * helical moves).
 */
export function walkToolpath(program: GProgram, frame: StockFrame): ToolSample[] {
  // The parser resolves absolute positions starting from the work origin, which
  // is the machine's home for this job: stock corner at the stock top.
  const out: ToolSample[] = [{ pos: gcodeToWorld(0, 0, 0, frame), rapid: false }];

  let x = 0;
  let y = 0;
  let z = 0;

  for (const ev of program.events) {
    if (ev.kind !== "move") continue;

    if (ev.motion === 2 || ev.motion === 3) {
      const cx = x + (ev.i ?? 0);
      const cy = y + (ev.j ?? 0);
      const r = Math.hypot(x - cx, y - cy);
      const closed = Math.hypot(ev.x - x, ev.y - y) < 1e-6;
      const a0 = Math.atan2(y - cy, x - cx);
      const sweep = closed
        ? 2 * Math.PI
        : sweptAngle(a0, Math.atan2(ev.y - cy, ev.x - cx), ev.motion === 3);
      const dir = ev.motion === 3 ? 1 : -1;
      const steps = Math.min(240, Math.max(2, Math.ceil((r * sweep) / 0.4)));
      for (let i = 1; i < steps; i++) {
        const a = a0 + dir * sweep * (i / steps);
        out.push({
          pos: gcodeToWorld(cx + r * Math.cos(a), cy + r * Math.sin(a), z, frame),
          rapid: false,
        });
      }
      out.push({ pos: gcodeToWorld(ev.x, ev.y, z, frame), rapid: false });
    } else {
      out.push({ pos: gcodeToWorld(ev.x, ev.y, ev.z, frame), rapid: ev.motion === 0 });
    }

    x = ev.x;
    y = ev.y;
    z = ev.z;
  }

  return out;
}

/** Total path length (mm) through the samples. */
export function toolpathLength(samples: readonly ToolSample[]): number {
  let len = 0;
  for (let i = 1; i < samples.length; i++) {
    const a = samples[i - 1].pos;
    const b = samples[i].pos;
    len += Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
  }
  return len;
}

/** Interpolate the tool position at `t` ∈ [0,1] along the sample polyline. */
export function positionAt(samples: readonly ToolSample[], t: number): ToolFrame {
  if (samples.length === 0) return { x: 0, y: 0, z: 0 };
  if (samples.length === 1) return samples[0].pos;

  const total = toolpathLength(samples);
  if (!(total > 0)) return samples[0].pos;

  let target = Math.max(0, Math.min(1, t)) * total;
  for (let i = 1; i < samples.length; i++) {
    const a = samples[i - 1].pos;
    const b = samples[i].pos;
    const seg = Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
    if (target <= seg || i === samples.length - 1) {
      const f = seg > 0 ? target / seg : 0;
      return {
        x: a.x + (b.x - a.x) * f,
        y: a.y + (b.y - a.y) * f,
        z: a.z + (b.z - a.z) * f,
      };
    }
    target -= seg;
  }
  return samples[samples.length - 1].pos;
}
