/**
 * Hole sizes for the hardware a maker puts in wood, MDF and sheet.
 *
 * The size printed on the hardware is its THREAD, and the hole is much bigger:
 * an M6 insert does not go into a 6.5 mm hole. The figure used to be left to the
 * user's memory, which is how a plate ends up with holes nothing fits.
 *
 * Sources, read 2026-12-22:
 * - screw-in inserts: E-Z LOK's hex-drive inserts, which it sells for pine, MDF
 *   and plywood (2023 brochure, page 22), "Drill Size", in fractions of an inch.
 * - tee nuts: McMaster-Carr's zinc-plated tee-nut inserts for wood, "Drill Bit
 *   Size"; metric as printed, inch as the fraction.
 *
 * - screws, read 2026-12-24: the normal-fit clearance holes of ASME B18.2.8, and
 *   Machinery's Handbook's counterbores for socket head cap screws, both as
 *   AmesWeb prints them. The recess is as deep as the head is high; ISO 4762 has
 *   the same heights. No inch screws: no source for their recesses was found.
 * - their nuts, read 2026-12-24: ISO 4032's largest, across the flats and thick,
 *   as fasteners.eu and AmesWeb print them, which agree. A lock nut is thicker.
 *
 * Makers differ: other M6 inserts ask for 8 or 8.5 mm. So every label carries
 * its hole size, for checking against the packet, and "Custom size" is there
 * for the ones that disagree.
 */

import { MM_PER_INCH } from "../core/units";

export const CUSTOM_HOLE = 0;

/** What a new fixture table is drilled for. */
export const DEFAULT_HARDWARE = 2;

export interface Hardware {
  /** Persisted with the feature: never renumber, only append. */
  value: number;
  label: string;
  kind: "insert" | "tee-nut";
  /** The hole, mm. */
  hole: number;
}

const inch = (n: number, d: number): number => (n / d) * MM_PER_INCH;

export const HARDWARE: readonly Hardware[] = [
  { value: 1, label: "M4 screw-in insert, 5.95 mm hole", kind: "insert", hole: inch(15, 64) },
  { value: 2, label: "M6 screw-in insert, 9.13 mm hole", kind: "insert", hole: inch(23, 64) },
  { value: 3, label: "M8 screw-in insert, 11.11 mm hole", kind: "insert", hole: inch(7, 16) },
  { value: 4, label: "#10 screw-in insert, 9/32 in hole", kind: "insert", hole: inch(9, 32) },
  { value: 5, label: "1/4-20 screw-in insert, 23/64 in hole", kind: "insert", hole: inch(23, 64) },
  { value: 6, label: "5/16-18 screw-in insert, 7/16 in hole", kind: "insert", hole: inch(7, 16) },
  { value: 7, label: "M6 tee nut, 7.9 mm hole", kind: "tee-nut", hole: 7.9 },
  { value: 8, label: "M8 tee nut, 10.2 mm hole", kind: "tee-nut", hole: 10.2 },
  { value: 9, label: "1/4-20 tee nut, 5/16 in hole", kind: "tee-nut", hole: inch(5, 16) },
  { value: 10, label: "5/16-18 tee nut, 3/8 in hole", kind: "tee-nut", hole: inch(3, 8) },
];

/** The hole for a hardware choice, or null for a custom size. */
export function hardwareHole(value: number): number | null {
  return HARDWARE.find((h) => h.value === value)?.hole ?? null;
}

/** End mills people have, widest first, mm. Nothing here is wider than an ordinary cut needs. */
const BITS = [6, 5, 4, 3.175, 3, 2.5, 2, 1.5, 1];

/**
 * The bit to plan a round hole `d` across for, and the widest with room to go
 * round inside it. Pre-flight calls it a tight fit when the middle of the bit has
 * less than a tenth of the bit's width to move in.
 */
export function bitFor(d: number): { toolDiameter: number; maxToolDiameter: number } {
  return bitUpTo((d - 0.02) / 1.1);
}

/** The bit to plan a cut for that takes none wider than `max`, mm. */
export function bitUpTo(max: number): { toolDiameter: number; maxToolDiameter: number } {
  return { toolDiameter: BITS.find((b) => b <= max) ?? max, maxToolDiameter: max };
}

export interface Screw {
  /** Persisted with the feature: never renumber, only append. The metric size. */
  value: number;
  label: string;
  /** What the thread passes through, mm. */
  hole: number;
  /** What the head sinks into, mm across. */
  recess: number;
  /** How high the head is, mm. */
  head: number;
  /** Its nut across the flats, mm. */
  nut: number;
  nutThickness: number;
}

export const SCREWS: readonly Screw[] = [
  { value: 3, label: "M3, 3.4 mm hole", hole: 3.4, recess: 6.5, head: 3, nut: 5.5, nutThickness: 2.4 },
  { value: 4, label: "M4, 4.5 mm hole", hole: 4.5, recess: 8.25, head: 4, nut: 7, nutThickness: 3.2 },
  { value: 5, label: "M5, 5.5 mm hole", hole: 5.5, recess: 9.75, head: 5, nut: 8, nutThickness: 4.7 },
  { value: 6, label: "M6, 6.6 mm hole", hole: 6.6, recess: 11.25, head: 6, nut: 10, nutThickness: 5.2 },
  { value: 8, label: "M8, 9 mm hole", hole: 9, recess: 14.25, head: 8, nut: 13, nutThickness: 6.8 },
];
