/** One hole, a row or a grid of them, about their own middle: asked the same way by every part made of holes. */

import type { Pt, Sketch } from "./sketch";

/** Persisted: append, never renumber. */
const LAYOUT = { one: 0, rowX: 1, rowY: 2, grid: 3 } as const;

/** Ask how many holes and how far apart. `across` is how wide one is, for the note that they run together. */
export function holePlaces(s: Sketch, across: number): (Pt & { key: string })[] {
  const layout = s.param("holeLayout", LAYOUT.one, {
    choices: [
      { value: LAYOUT.one, label: "One hole" },
      { value: LAYOUT.rowX, label: "A row, side to side" },
      { value: LAYOUT.rowY, label: "A row, front to back" },
      { value: LAYOUT.grid, label: "A grid" },
    ],
    label: "How many",
  });
  const wide = layout === LAYOUT.rowX || layout === LAYOUT.grid;
  const deep = layout === LAYOUT.rowY || layout === LAYOUT.grid;
  const count = { int: true, min: 2, max: 50 } as const;
  const apart = { unit: "len", min: 1 } as const;
  const cols = wide ? s.param("countX", 2, { ...count, label: "Holes side to side" }) : 1;
  const dx = wide ? s.param("spacingX", 40, { ...apart, label: "Spacing side to side" }) : 0;
  const rows = deep ? s.param("countY", 2, { ...count, label: "Holes front to back" }) : 1;
  const dy = deep ? s.param("spacingY", 40, { ...apart, label: "Spacing front to back" }) : 0;

  if ((wide && dx <= across) || (deep && dy <= across)) {
    s.note("The holes run into each other: space them wider apart.", { key: "holesOverlap" });
  }

  const places: (Pt & { key: string })[] = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      places.push({ x: (c - (cols - 1) / 2) * dx, y: (r - (rows - 1) / 2) * dy, key: `${r}-${c}` });
    }
  }
  return places;
}
