/**
 * Cross-lap boards: boards that cross at right angles, each slotted half way up
 * so that they slide into one another. One each way is an X stand; more make the
 * divider of a drawer or a crate.
 *
 * The boards that run lengthwise have their slots down from the top edge, the
 * others up from the bottom one, and they are drawn that way: as they stand.
 *
 *  - A slot is the board plus the joint clearance wide. It is half the height
 *    plus half the clearance deep, so the floors of two slots stay the clearance
 *    apart and every board stands on the table, not on the one it crosses.
 *  - The boards run on past the last crossing, and all the spaces are the same
 *    size, the ones at the ends included: a divider's outer spaces are closed by
 *    the walls of the drawer it stands in.
 *
 * test/crossLap.test.ts stands them up and slides them together.
 *
 * Laid out in two columns, one for each way; the runner puts them on the stock.
 */

import { SAME_SIZE_MM } from "../model/entities";
import type { Generator } from "./index";
import type { Handle, Pt } from "./sketch";

/** Between the boards as drawn: room for two cuts of a 1/4" bit (placeOnStock's PART_GAP). */
const GAP = 14;

/** Less wood than this between two slots is not drawn at all, mm. */
const MIN_WALL = 1;

export const crossLap: Generator = {
  id: "cross-lap",
  name: "Cross-Lap Boards",
  description:
    "Boards that slot into each other at right angles: an X stand from two, a drawer or crate divider from more.",
  build(s) {
    const length = s.param("length", 200, { unit: "len", min: 10, label: "Length (X)" });
    const width = s.param("width", 120, { unit: "len", min: 10, label: "Width (Y)" });
    const height = s.param("height", 60, { unit: "len", min: 5, label: "Height (Z)" });
    const along = s.param("lengthwise", 1, { int: true, min: 1, max: 20, label: "Boards along the length (X)" });
    const across = s.param("crosswise", 2, { int: true, min: 1, max: 20, label: "Boards along the width (Y)" });
    const t = s.param("thickness", 6, { unit: "len", min: 0.5, label: "Material thickness" });
    // The total room a board gets in its slot (model/featureUpgrade.ts).
    const clearance = s.param("jointClearance", 0, { unit: "len", min: 0, label: "Joint clearance" });

    /** The room between two boards, and between the last one and the end, when `n` cross `size`. */
    const space = (size: number, n: number) => (size - n * t) / (n + 1);
    const spaceX = space(length, across);
    const spaceY = space(width, along);
    // A slot is the clearance wider than its board, so the wood between two is that much less.
    const wall = Math.min(spaceX, spaceY) - clearance;
    const slotted = wall >= MIN_WALL;
    if (!slotted) {
      s.note("The boards are too thick, or too many, to cross in this size: the slots are left out.", {
        key: "lapNoRoom",
      });
      s.problem("lap-left-out", { board: s.len(t) });
    } else {
      const size = `${s.len(spaceX)} × ${s.len(spaceY)}`;
      s.note(`Each space is ${size}.`, { key: "lapSpaces", params: { size } });
      if (wall < t)
        s.note(
          `Only ${s.len(wall)} of wood is left between a slot and the next, or the end: less than the board is thick, so it can snap off.`,
          { key: "lapThinWall", params: { wall: s.len(wall) } },
        );
    }

    const slotW = t + clearance;
    const slotD = (height + clearance) / 2;
    /** A board `size` long with `n` slots from its top edge, or its bottom one, at (x, y). */
    const board = (key: string, size: number, n: number, fromTop: boolean, x: number, y: number): Handle => {
      const pitch = space(size, n) + t;
      // Along the slotted edge from left to right, then back along the plain one.
      const mouth = fromTop ? height : 0;
      const floor = fromTop ? height - slotD : slotD;
      const pts: Pt[] = [{ x: 0, y: mouth }];
      for (let i = 0; slotted && i < n; i++) {
        const mid = (i + 1) * pitch - t / 2;
        const [a, b] = [mid - slotW / 2, mid + slotW / 2];
        pts.push({ x: a, y: mouth }, { x: a, y: floor }, { x: b, y: floor }, { x: b, y: mouth });
      }
      pts.push({ x: size, y: mouth }, { x: size, y: height - mouth }, { x: 0, y: height - mouth });
      s.key(key);
      const h = s.polyline(
        pts.map((p) => ({ x: p.x + x, y: p.y + y })),
        { closed: true },
      );
      // Along the board, so that what is left beside a slot is not short grain.
      // Said of its longer side; a square one counts left to right as its length.
      h.entity.grain = size > height - SAME_SIZE_MM ? "length" : "width";
      return h;
    };

    const row = height + GAP;
    const boards = [
      ...Array.from({ length: along }, (_, i) => board(`lengthwise-${i}`, length, across, true, 0, i * row)),
      ...Array.from({ length: across }, (_, i) =>
        board(`crosswise-${i}`, width, along, false, length + GAP, i * row),
      ),
    ];

    s.suggestOp({
      name: "Cross-lap boards — Profile (outside)",
      kind: "profile-outside",
      targets: boards,
      depth: "through",
      cornerStyle: "dogbone",
      toolDiameter: Math.max(1, Math.min(6, slotW)),
      maxToolDiameter: slotW,
    });

    return boards;
  },
};
