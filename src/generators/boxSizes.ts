/**
 * Inside or outside: which sizes a box generator's length, width and height are.
 *
 * A box is specified either by the space it has to fit in (outside) or by what
 * goes in it (inside), and the two differ by the board. The generators used to
 * take one or the other without saying, so an enclosure for a 100 mm board came
 * out 12 mm short. Both sizes are also written out as a note, so the figure that
 * was not typed is never left to be worked out.
 */

import type { Handle, Sketch } from "./sketch";

export const OUTSIDE = 0;
export const INSIDE = 1;

export interface BoxSize {
  length: number;
  width: number;
  height: number;
}

/** Declare the inside/outside choice; `def` is what the generator always meant. */
export function sizeModeParam(s: Sketch, def: number): number {
  return s.param("sizeMode", def, {
    choices: [
      { value: OUTSIDE, label: "Outside" },
      { value: INSIDE, label: "Inside" },
    ],
    label: "Sizes are for the",
  });
}

/** How thick a thinner board usually is beside one this thick. */
export const usualThinner = (mm: number): number => (mm > 6 ? 6 : mm > 3 ? 3 : mm / 2);

/**
 * Ask whether the bottom is as thick as the walls or a board of its own, and how
 * thick then. A drawer's bottom is nearly always the thinner sheet. "Same" is a
 * choice and not a number, so it stays the same when the walls' thickness changes.
 */
export function bottomThicknessParam(s: Sketch, walls: number): number {
  const own = s.param("bottomBoard", 0, {
    choices: [
      { value: 0, label: "Same as the walls" },
      { value: 1, label: "Its own thickness" },
    ],
    label: "Bottom",
  });
  if (!own) return walls;
  return s.param(BOTTOM_THICKNESS, usualThinner(walls), { unit: "len", min: 0.5, label: "Bottom thickness" });
}

const BOTTOM_THICKNESS = "bottomThickness";

/** Say which board the bottom is cut from: its own if it has one, else the stock. */
export function cutBottom(s: Sketch, bottom: Handle): void {
  const own = s.params.some((p) => p.name === BOTTOM_THICKNESS);
  s.cutFrom(bottom, own ? BOTTOM_THICKNESS : null);
}

/** Say both sizes, or that the boards leave no room inside. */
export function noteBoxSizes(s: Sketch, inside: BoxSize, outside: BoxSize): void {
  if (Math.min(inside.length, inside.width, inside.height) <= 0) {
    s.note("The boards are too thick for a box this small: there is no room inside.", {
      key: "boxNoRoom",
    });
    return;
  }
  const say = (b: BoxSize) => [b.length, b.width, b.height].map((v) => s.len(v)).join(" × ");
  s.note(`Inside: ${say(inside)}. Outside: ${say(outside)}.`, {
    key: "boxSizes",
    params: { inside: say(inside), outside: say(outside) },
  });
}
