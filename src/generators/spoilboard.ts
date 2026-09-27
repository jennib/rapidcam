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

import type { Generator } from "./index";
import type { Handle } from "./sketch";

export const spoilboard: Generator = {
  id: "spoilboard-grid",
  name: "Spoilboard / Fixture Grid",
  description:
    "A machine wasteboard grid with threaded insert through-holes, counterbores, and T-track channels.",
  build(s) {
    const gridWidth = s.param("gridWidth", 400, { unit: "len", min: 50, label: "Table width (X)" });
    const gridHeight = s.param("gridHeight", 300, {
      unit: "len",
      min: 50,
      label: "Table height (Y)",
    });
    const spacingX = s.param("spacingX", 50, { unit: "len", min: 10, label: "Hole spacing X" });
    const spacingY = s.param("spacingY", 50, { unit: "len", min: 10, label: "Hole spacing Y" });
    const margin = s.param("margin", 25, { unit: "len", min: 5, label: "Border margin" });
    const holeDiameter = s.param("holeDiameter", 6.5, {
      unit: "len",
      min: 1,
      label: "Through hole Ø",
    });
    const counterboreDiameter = s.param("counterboreDiameter", 12, {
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
    const tSlotSpacing = s.param("tSlotSpacing", 100, {
      unit: "len",
      min: 20,
      label: "T-track spacing",
    });
    const tSlotDepth = s.param("tSlotDepth", 10, { unit: "len", min: 0, label: "T-track depth" });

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
            s.key(`hole-${idx}`);
            holes.push(s.circle({ x, y }, holeRadius));

            if (hasCb) {
              s.layer("Counterbores", "#3b82f6");
              s.key(`cb-${idx}`);
              counterbores.push(s.circle({ x, y }, cbRadius));
              s.layer();
            }
            idx++;
          }
        }
      }
    } else {
      s.note("Margin is too large for the grid dimensions — hole array omitted.", {
        key: "spoilboardMarginTooLarge",
      });
    }

    // Optional T-track slots running vertically
    const tSlots: Handle[] = [];
    if (tSlotWidth > 0 && tSlotSpacing > 0 && tSlotDepth > 0) {
      s.layer("T-Slots", "#f59e0b");
      const numSlots = Math.floor(gridWidth / tSlotSpacing);
      const startSlotX = -((numSlots - 1) * tSlotSpacing) / 2;

      for (let i = 0; i < numSlots; i++) {
        const sx = startSlotX + i * tSlotSpacing - tSlotWidth / 2;
        s.key(`tslot-${i}`);
        tSlots.push(s.rect({ x: sx, y: -halfH }, { w: tSlotWidth, h: gridHeight }));
      }
      s.layer();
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

    s.suggestOp({
      name: "Spoilboard — Outer perimeter",
      kind: "profile-outside",
      targets: [outer],
      depth: "through",
    });

    return [outer, ...holes, ...counterbores, ...tSlots];
  },
};
