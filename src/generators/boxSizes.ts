/**
 * Inside or outside: which sizes a box generator's length, width and height are.
 *
 * A box is specified either by the space it has to fit in (outside) or by what
 * goes in it (inside), and the two differ by the board. The generators used to
 * take one or the other without saying, so an enclosure for a 100 mm board came
 * out 12 mm short. Both sizes are also written out as a note, so the figure that
 * was not typed is never left to be worked out.
 */

import type { Sketch } from "./sketch";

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
