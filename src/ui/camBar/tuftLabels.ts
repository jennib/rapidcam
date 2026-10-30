/**
 * Words for a tufting fill's row direction, shared by the toolpath dialog that
 * sets it and the card that summarises it, so the two cannot name one
 * direction differently.
 */

import { t } from "../../i18n";

/**
 * The directions the dialog offers, in the design as drawn. Rows are lines, so
 * 0° and 180° are the same fill; a file may hold any angle, and one not listed
 * here is shown as its number.
 */
export const TUFT_FILL_DIRECTIONS: readonly { angle: number; key: string }[] = [
  // Horizontal first: it is the default, and the quickest — the only rows a
  // gun whose Y only climbs can run back and forth without lifting.
  { angle: 0, key: "tufting.dirHorizontal" },
  { angle: 90, key: "tufting.dirVertical" },
  { angle: 45, key: "tufting.dirDiagonalRight" },
  { angle: 135, key: "tufting.dirDiagonalLeft" },
];

/** The listed direction an angle is, if any (rows at 180° are rows at 0°). */
export function tuftFillDirection(angle: number): { angle: number; key: string } | undefined {
  const a = ((angle % 180) + 180) % 180;
  return TUFT_FILL_DIRECTIONS.find((d) => Math.abs(d.angle - a) < 1e-6);
}

export function tuftFillDirLabel(angle: number): string {
  const hit = tuftFillDirection(angle);
  return hit ? t(hit.key) : `${angle}°`;
}
