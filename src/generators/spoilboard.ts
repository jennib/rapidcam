/**
 * Spoilboard / Fixture Grid Generator — machine wasteboard and fixture table
 * generator with threaded insert hole grids, counterbores, and optional T-track slots.
 *
 * Emits:
 *  - Outer wasteboard perimeter boundary (profile cut).
 *  - An array of through-hole circles (drilling/boring operations).
 *  - Optional counterbore circles for bolt head/flange recesses on a "Counterbores" layer.
 *  - Optional T-track channel pocket rectangles on a "T-Slots" layer.
 *
 * Centred on the origin; the runner places it in the work area.
 */

import { CUSTOM_HOLE, DEFAULT_HARDWARE, HARDWARE, hardwareHole } from "./hardware";
import type { Generator } from "./index";
import type { Handle } from "./sketch";

/** Where the T-tracks run. Persisted: append, never renumber. */
const TRACK = { acrossY: 0, acrossX: 1, front: 2, back: 3, left: 4, right: 5 } as const;

/** What a T-track slot does at the table's edges. Persisted, as above. */
const ENDS = { closed: 0, open: 1 } as const;

export const spoilboard: Generator = {
  id: "spoilboard-grid",
  name: "Spoilboard / Fixture Grid",
  description:
    "A machine wasteboard grid with threaded insert through-holes, counterbores, and T-track channels.",
  build(s) {
    const gridWidth = s.param("gridWidth", 400, {
      unit: "len",
      min: 50,
      label: "Table width (X)",
      follows: "stockWidth",
    });
    const gridHeight = s.param("gridHeight", 300, {
      unit: "len",
      min: 50,
      label: "Table height (Y)",
      follows: "stockHeight",
    });
    const spacingX = s.param("spacingX", 50, { unit: "len", min: 10, label: "Hole spacing X" });
    const spacingY = s.param("spacingY", 50, { unit: "len", min: 10, label: "Hole spacing Y" });
    const margin = s.param("margin", 25, { unit: "len", min: 5, label: "Border margin" });
    // A run given a diameter and no hardware means that diameter: a file from
    // before the question was asked, or an agent that knows its hole.
    const given = s.inputs.params;
    const ownSize = "holeDiameter" in given && !("holeFor" in given);
    const holeFor = s.param("holeFor", ownSize ? CUSTOM_HOLE : DEFAULT_HARDWARE, {
      choices: [
        { value: CUSTOM_HOLE, label: "Custom size" },
        ...HARDWARE.map(({ value, label }) => ({ value, label })),
      ],
      label: "Holes are for",
    });
    const holeDiameter =
      hardwareHole(holeFor) ??
      s.param("holeDiameter", 6.5, { unit: "len", min: 1, label: "Through hole Ø" });
    if (holeFor !== CUSTOM_HOLE) {
      s.note(
        `Holes are ${s.len(holeDiameter)}. Makers differ: check the packet, and choose Custom size if yours asks for another.`,
        { key: "hardwareHole", params: { hole: s.len(holeDiameter) } },
      );
    }
    const counterboreDiameter = s.param("counterboreDiameter", 0, {
      unit: "len",
      min: 0,
      label: "Counterbore Ø (0 = none)",
    });
    const counterboreDepth = s.param("counterboreDepth", 4, {
      unit: "len",
      min: 0,
      label: "Counterbore depth",
    });
    const stagger = s.param("stagger", 0, {
      choices: [
        { value: 0, label: "Standard orthogonal grid" },
        { value: 1, label: "Staggered / Isometric grid" },
      ],
      label: "Hole arrangement",
    });
    const tSlotWidth = s.param("tSlotWidth", 0, {
      unit: "len",
      min: 0,
      label: "T-track slot width (0 = none)",
    });
    // Asked only once there is a track to ask about.
    const hasTrack = tSlotWidth > 0;
    const layout = hasTrack
      ? s.param("tSlotLayout", TRACK.acrossY, {
          choices: [
            { value: TRACK.acrossY, label: "Front to back, repeated" },
            { value: TRACK.acrossX, label: "Side to side, repeated" },
            { value: TRACK.front, label: "One along the front edge" },
            { value: TRACK.back, label: "One along the back edge" },
            { value: TRACK.left, label: "One along the left edge" },
            { value: TRACK.right, label: "One along the right edge" },
          ],
          label: "T-tracks run",
        })
      : TRACK.acrossY;
    const repeated = layout === TRACK.acrossY || layout === TRACK.acrossX;
    const alongX = layout === TRACK.acrossX || layout === TRACK.front || layout === TRACK.back;
    /** The table's size across the tracks. */
    const across = alongX ? gridHeight : gridWidth;
    const tSlotSpacing =
      hasTrack && repeated
        ? s.param("tSlotSpacing", 100, { unit: "len", min: 20, label: "T-track spacing" })
        : 100;
    const tSlotInset =
      hasTrack && !repeated
        ? s.param("tSlotInset", 30, {
            unit: "len",
            min: tSlotWidth / 2,
            max: Math.max(tSlotWidth / 2, across - tSlotWidth / 2),
            label: "Edge to T-track centre",
          })
        : 0;
    const tSlotDepth = hasTrack
      ? s.param("tSlotDepth", 10, { unit: "len", min: 0, label: "T-track depth" })
      : 0;

    const openEnds =
      hasTrack &&
      s.param("tSlotEnds", ENDS.open, {
        choices: [
          { value: ENDS.open, label: "Run off the board" },
          { value: ENDS.closed, label: "Stop at its edges" },
        ],
        label: "T-track ends",
      }) === ENDS.open;
    // A round bit that stops at the board's edge leaves the slot's corners round,
    // and a square-ended track will not go in. Half the slot's width past the
    // edge clears them for any bit that fits the slot.
    const pastEdge = openEnds ? tSlotWidth / 2 : 0;

    const halfW = gridWidth / 2;
    const halfH = gridHeight / 2;

    // Outer perimeter
    s.key("outer");
    const outer = s.rect({ x: -halfW, y: -halfH }, { w: gridWidth, h: gridHeight });

    const minX = -halfW + margin;
    const maxX = halfW - margin;
    const minY = -halfH + margin;
    const maxY = halfH - margin;

    const holeRadius = holeDiameter / 2;
    const cbRadius = counterboreDiameter / 2;
    const hasCb = counterboreDiameter > holeDiameter && counterboreDepth > 0;

    /** Each track's centre line, across the table from its middle. */
    const lines: number[] = [];
    if (hasTrack && tSlotDepth > 0) {
      if (repeated) {
        const numSlots = Math.floor(across / tSlotSpacing);
        for (let i = 0; i < numSlots; i++) lines.push((i - (numSlots - 1) / 2) * tSlotSpacing);
      } else {
        const fromLow = layout === TRACK.front || layout === TRACK.left;
        lines.push(fromLow ? tSlotInset - across / 2 : across / 2 - tSlotInset);
      }
    }
    // An insert under a track, or half in one, holds nothing.
    const reach = tSlotWidth / 2 + (hasCb ? cbRadius : holeRadius);
    const inTrack = (x: number, y: number) =>
      lines.some((c) => Math.abs((alongX ? y : x) - c) < reach - 1e-9);
    let leftOut = 0;

    const holes: Handle[] = [];
    const counterbores: Handle[] = [];

    if (minX <= maxX && minY <= maxY) {
      const cols = Math.floor((maxX - minX) / spacingX) + 1;
      const rows = Math.floor((maxY - minY) / spacingY) + 1;
      const startX = -((cols - 1) * spacingX) / 2;
      const startY = -((rows - 1) * spacingY) / 2;

      let idx = 0;
      for (let r = 0; r < rows; r++) {
        const y = startY + r * spacingY;
        const rowOffset = stagger === 1 && r % 2 === 1 ? spacingX / 2 : 0;

        for (let c = 0; c < cols; c++) {
          const x = startX + c * spacingX + rowOffset;
          if (x >= -halfW + margin && x <= halfW - margin) {
            // A hole left out keeps its number, so moving the track does not
            // rename the others.
            const n = idx++;
            if (inTrack(x, y)) {
              leftOut++;
              continue;
            }
            s.key(`hole-${n}`);
            holes.push(s.circle({ x, y }, holeRadius));

            if (hasCb) {
              s.layer("Counterbores", "#3b82f6");
              s.key(`cb-${n}`);
              counterbores.push(s.circle({ x, y }, cbRadius));
              s.layer();
            }
          }
        }
      }
      if (leftOut > 0) {
        const what = leftOut === 1 ? "1 hole is" : `${leftOut} holes are`;
        s.note(`${what} left out where a T-track runs.`, {
          key: "spoilboardHolesInTrack",
          count: leftOut,
        });
      }
    } else {
      s.note("Margin is too large for the grid dimensions — hole array omitted.", {
        key: "spoilboardMarginTooLarge",
      });
    }

    // T-track slots, each the whole length or width of the table, or past it.
    const tSlots: Handle[] = [];
    if (hasTrack && tSlotDepth > 0) {
      s.layer("T-Slots", "#f59e0b");
      lines.forEach((c, i) => {
        const lo = c - tSlotWidth / 2;
        s.key(`tslot-${i}`);
        tSlots.push(
          alongX
            ? s.rect({ x: -halfW - pastEdge, y: lo }, { w: gridWidth + 2 * pastEdge, h: tSlotWidth })
            : s.rect({ x: lo, y: -halfH - pastEdge }, { w: tSlotWidth, h: gridHeight + 2 * pastEdge }),
        );
      });
      s.layer();
      if (openEnds && tSlots.length > 0) {
        s.note(
          `The T-track slots run ${s.len(pastEdge)} past the edges, so the bit leaves square ends for the track. Keep clamps clear of them.`,
          { key: "spoilboardSlotEnds", params: { past: s.len(pastEdge) } },
        );
      }
    }

    if (counterbores.length > 0) {
      s.suggestOp({
        name: "Spoilboard — Counterbores",
        kind: "pocket",
        targets: counterbores,
        depth: -Math.abs(counterboreDepth),
        toolDiameter: Math.max(1, Math.min(2.5, (counterboreDiameter - holeDiameter) / 2)),
      });
    }

    if (tSlots.length > 0) {
      s.suggestOp({
        name: "Spoilboard — T-track channels",
        kind: "pocket",
        targets: tSlots,
        depth: -Math.abs(tSlotDepth),
        toolDiameter: Math.max(1, Math.min(6, tSlotWidth / 2)),
      });
    }

    if (holes.length > 0) {
      s.suggestOp({
        name: "Spoilboard — Through holes",
        kind: "profile-inside",
        targets: holes,
        depth: "through",
        toolDiameter: Math.max(1, Math.min(3.175, holeDiameter / 2)),
      });
    }

    // A table the size of the blank is already cut out. Its outline would run the
    // bit down the outside of the board, off the stock.
    const wholeBoard =
      s.stock.width > 0 &&
      gridWidth >= s.stock.width - 1e-6 &&
      gridHeight >= s.stock.height - 1e-6;
    if (wholeBoard) {
      s.note("The table is the whole board, so its outline is not cut.", {
        key: "spoilboardWholeBoard",
      });
    } else {
      s.suggestOp({
        name: "Spoilboard — Outer perimeter",
        kind: "profile-outside",
        targets: [outer],
        depth: "through",
      });
    }

    return [outer, ...holes, ...counterbores, ...tSlots];
  },
};
