/**
 * Adaptive grid spacing.
 *
 * Picks "nice" major/minor step sizes (in the current display unit) so that grid
 * lines stay roughly a target number of pixels apart at any zoom level, then
 * reports the steps in mm for the renderer to lay out. Labels always land on
 * round values of the display unit (10mm, 20mm… or 0.5in, 1in…).
 */

import { type Unit, toMM } from "../core/units";
import { niceStepUp } from "../core/geom";

export interface GridSpec {
  /** Minor line spacing in mm. */
  minorMM: number;
  /** Major (labelled) line spacing in mm. */
  majorMM: number;
  /** Decimal places to use when labelling major lines in the display unit. */
  labelDecimals: number;
}

const TARGET_MAJOR_PX = 80;
const MINORS_PER_MAJOR = 5;

export function computeGrid(scale: number, unit: Unit): GridSpec {
  const mmPerUnit = toMM(1, unit); // 1 for mm, 25.4 for in
  const pxPerUnit = scale * mmPerUnit;

  // Major step chosen in display units, snapped to a nice 1/2/5×10ⁿ value.
  const rawMajorUnit = TARGET_MAJOR_PX / pxPerUnit;
  const majorUnit = niceStepUp(rawMajorUnit);
  const minorUnit = majorUnit / MINORS_PER_MAJOR;

  // Enough decimals to render the major step without rounding it away.
  const labelDecimals = Math.max(0, Math.ceil(-Math.log10(majorUnit)) + (unit === "in" ? 1 : 0));

  return {
    minorMM: toMM(minorUnit, unit),
    majorMM: toMM(majorUnit, unit),
    labelDecimals: Math.min(labelDecimals, 4),
  };
}

/** One grid line: where it sits on the canvas, and what the ruler calls it. */
export interface GridTick {
  /** Canvas (sheet) coordinate of the line, mm. */
  world: number;
  /** Work coordinate the ruler prints for it, mm — `world - origin`. */
  value: number;
}

/**
 * The grid lines across `[min, max]`, counted from the work origin.
 *
 * The rulers read WORK coordinates, the same numbers the status bar, the
 * Properties fields and the G-code use — never the sheet's own corner, which is
 * nothing the machine sees. A New Project blank sits at (50, 50) on its sheet,
 * and the rulers used to read 0, 0 there while the status bar said -50, -50.
 * The lines are anchored on the origin too, so they still land on the labelled
 * values when the blank is not at a multiple of the spacing (a centred origin
 * on a 250-tall blank is mid-step on a 10 mm grid).
 *
 * `value` is `k · step`, not `world - origin`, so a label never carries float
 * noise from the subtraction.
 */
export function gridTicks(min: number, max: number, step: number, origin: number): GridTick[] {
  if (!(step > 0) || !Number.isFinite(min) || !Number.isFinite(max)) return [];
  const out: GridTick[] = [];
  const k0 = Math.floor((min - origin) / step);
  const k1 = Math.ceil((max - origin) / step);
  for (let k = k0; k <= k1; k++) {
    const world = origin + k * step;
    if (world < min - 1e-9 || world > max + 1e-9) continue;
    out.push({ world, value: k === 0 ? 0 : k * step });
  }
  return out;
}

/** Snap one canvas coordinate to the nearest grid line counted from `origin`. */
export function snapToGridLine(v: number, step: number, origin: number): number {
  return origin + Math.round((v - origin) / step) * step;
}
