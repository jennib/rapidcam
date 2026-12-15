/**
 * Stitch phase 3 — registration features.
 *
 * Turns the planner's shared seam points into G-code the operator can use to
 * realign the stock between tiles: drilled dowel holes, scored crosshairs, or
 * neither (align by other means). The features are emitted in the program's
 * coordinate space; Stitch translates them per tile like everything else, so a
 * shared seam hole lands at the right machine-local spot in each tile's file.
 */

import type { Vec2 } from "../core/vec2";
import type { GMoveEvent, GEvent } from "./gcodeMotion";

/**
 * - holes: a plunge of whatever tool is loaded (hole Ø = tool Ø).
 * - pins: an indexing hole MILLED with the end mill to `pinDiameter`, so a
 *   dowel pin of that size locates the stock (helical ramp, then a clean-up lap).
 */
export type RegistrationMode = "none" | "holes" | "pins" | "crosshairs" | "both";

/** Default half-length (mm) of a scored crosshair arm. The keep-out reads it too. */
export const DEFAULT_CROSSHAIR_SIZE = 5;

export interface RegistrationOptions {
  mode: RegistrationMode;
  /** Safe retract height (program coords). */
  safeZ: number;
  /** Drilled dowel-hole depth (mm, positive). Default 3. */
  holeDepth?: number;
  /** Scored-crosshair depth (mm, positive). Default 0.5. */
  crosshairDepth?: number;
  /** Half-length (mm) of each crosshair scribe line. Default 5. */
  crosshairSize?: number;
  /** Indexing pin diameter (mm) for "pins". Default 6. */
  pinDiameter?: number;
  /** Diameter (mm) of the end mill that cuts the pin holes. Default 3. */
  toolDiameter?: number;
  /** Plunge rate (mm/min) for registration moves. Default 150. */
  plungeRate?: number;
  /** Feed rate (mm/min) for scribing crosshairs. Default 400. */
  feedRate?: number;
}

const mv = (motion: 0 | 1, over: Partial<GMoveEvent>): GMoveEvent => ({
  kind: "move",
  motion,
  x: 0,
  y: 0,
  z: 0,
  hasX: false,
  hasY: false,
  hasZ: false,
  ...over,
});

/** Retract, rapid over the point, plunge a hole, retract. */
function holeEvents(p: Vec2, safeZ: number, depth: number, plunge: number): GMoveEvent[] {
  return [
    mv(0, { z: safeZ, hasZ: true }),
    mv(0, { x: p.x, y: p.y, hasX: true, hasY: true }),
    mv(1, { z: -depth, hasZ: true, f: plunge }),
    mv(0, { z: safeZ, hasZ: true }),
  ];
}

/** Segments per lap of a milled pin hole. */
const PIN_SEGMENTS = 48;

/**
 * Mill a round hole of `pinD` with an end mill of `toolD`: the tool centre runs
 * a circle of radius (pinD − toolD)/2, ramping down at most half a tool diameter
 * per lap, then one full lap at depth so the wall is round to the bottom. A pin
 * no wider than the tool is a plain plunge (the hole is the tool's own size).
 */
export function pinHoleEvents(
  p: Vec2,
  safeZ: number,
  depth: number,
  pinD: number,
  toolD: number,
  feed: number,
  plunge: number,
): GMoveEvent[] {
  const r = (pinD - toolD) / 2;
  if (!(r > 1e-6)) return holeEvents(p, safeZ, depth, plunge);
  const out: GMoveEvent[] = [
    mv(0, { z: safeZ, hasZ: true }),
    mv(0, { x: p.x + r, y: p.y, hasX: true, hasY: true }),
    mv(1, { z: 0, hasZ: true, f: plunge }),
  ];
  const step = Math.max(0.1, toolD / 2);
  const laps = Math.max(1, Math.ceil(depth / step));
  for (let lap = 0; lap <= laps; lap++) {
    for (let i = 1; i <= PIN_SEGMENTS; i++) {
      const a = (2 * Math.PI * i) / PIN_SEGMENTS;
      // Ramp over the first `laps` laps; the last lap is flat at full depth.
      const z = lap < laps ? -depth * ((lap + i / PIN_SEGMENTS) / laps) : -depth;
      out.push(
        mv(1, {
          x: p.x + r * Math.cos(a),
          y: p.y + r * Math.sin(a),
          z,
          hasX: true,
          hasY: true,
          hasZ: true,
          f: feed,
        }),
      );
    }
  }
  // Step to the centre before lifting, so the retract doesn't drag the wall.
  out.push(mv(1, { x: p.x, y: p.y, hasX: true, hasY: true, f: feed }), mv(0, { z: safeZ, hasZ: true }));
  return out;
}

/** Score a shallow "+" centred on the point. */
function crosshairEvents(
  p: Vec2,
  safeZ: number,
  depth: number,
  size: number,
  feed: number,
  plunge: number,
): GMoveEvent[] {
  return [
    mv(0, { z: safeZ, hasZ: true }),
    mv(0, { x: p.x - size, y: p.y, hasX: true, hasY: true }),
    mv(1, { z: -depth, hasZ: true, f: plunge }),
    mv(1, { x: p.x + size, y: p.y, hasX: true, hasY: true, f: feed }),
    mv(0, { z: safeZ, hasZ: true }),
    mv(0, { x: p.x, y: p.y - size, hasX: true, hasY: true }),
    mv(1, { z: -depth, hasZ: true, f: plunge }),
    mv(1, { x: p.x, y: p.y + size, hasX: true, hasY: true, f: feed }),
    mv(0, { z: safeZ, hasZ: true }),
  ];
}

/** Build the registration G-code section for one tile's features (empty if mode="none"). */
export function registrationEvents(features: Vec2[], opts: RegistrationOptions): GEvent[] {
  if (opts.mode === "none" || features.length === 0) return [];

  const holeDepth = opts.holeDepth ?? 3;
  const crossDepth = opts.crosshairDepth ?? 0.5;
  const size = opts.crosshairSize ?? DEFAULT_CROSSHAIR_SIZE;
  const plunge = opts.plungeRate ?? 150;
  const feed = opts.feedRate ?? 400;

  const out: GEvent[] = [{ kind: "raw", text: `; --- Stitch registration (${opts.mode}) ---` }];
  for (const f of features) {
    if (opts.mode === "holes" || opts.mode === "both")
      out.push(...holeEvents(f, opts.safeZ, holeDepth, plunge));
    if (opts.mode === "pins")
      out.push(
        ...pinHoleEvents(
          f,
          opts.safeZ,
          holeDepth,
          opts.pinDiameter ?? 6,
          opts.toolDiameter ?? 3,
          feed,
          plunge,
        ),
      );
    if (opts.mode === "crosshairs" || opts.mode === "both") {
      out.push(...crosshairEvents(f, opts.safeZ, crossDepth, size, feed, plunge));
    }
  }
  return out;
}
