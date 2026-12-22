/**
 * Hole sizes for the hardware a maker threads into wood and MDF.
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
  /** The hole, mm. */
  hole: number;
}

const inch = (n: number, d: number): number => (n / d) * MM_PER_INCH;

export const HARDWARE: readonly Hardware[] = [
  { value: 1, label: "M4 screw-in insert, 5.95 mm hole", hole: inch(15, 64) },
  { value: 2, label: "M6 screw-in insert, 9.13 mm hole", hole: inch(23, 64) },
  { value: 3, label: "M8 screw-in insert, 11.11 mm hole", hole: inch(7, 16) },
  { value: 4, label: "#10 screw-in insert, 9/32 in hole", hole: inch(9, 32) },
  { value: 5, label: "1/4-20 screw-in insert, 23/64 in hole", hole: inch(23, 64) },
  { value: 6, label: "5/16-18 screw-in insert, 7/16 in hole", hole: inch(7, 16) },
  { value: 7, label: "M6 tee nut, 7.9 mm hole", hole: 7.9 },
  { value: 8, label: "M8 tee nut, 10.2 mm hole", hole: 10.2 },
  { value: 9, label: "1/4-20 tee nut, 5/16 in hole", hole: inch(5, 16) },
  { value: 10, label: "5/16-18 tee nut, 3/8 in hole", hole: inch(3, 8) },
];

/** The hole for a hardware choice, or null for a custom size. */
export function hardwareHole(value: number): number | null {
  return HARDWARE.find((h) => h.value === value)?.hole ?? null;
}
