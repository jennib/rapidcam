/**
 * Valet Tray / Catchall Dish Generator — a multi-compartment CNC EDC tray with
 * rounded corners, perimeter border wall, internal dividers, and pocket cavities.
 *
 * Emits:
 *  - 1× Outer rounded rectangle (through profile cutout with tabs).
 *  - 1–4× Inner rounded pocket rectangles on a "Pockets" layer (pocket operations).
 *
 * Centred on the origin; the runner places it in the work area.
 */

import type { RectEntity } from "../model/entities";
import type { Generator } from "./index";
import type { Handle, Pt } from "./sketch";

export const tray: Generator = {
  id: "valet-tray",
  name: "Valet Tray",
  description:
    "A multi-compartment valet / EDC catchall tray with rounded corners, wall thickness, and pocket cavities.",
  build(s) {
    const length = s.param("length", 200, { unit: "len", min: 40, label: "Length" });
    const width = s.param("width", 150, { unit: "len", min: 40, label: "Width" });
    const cornerR = s.param("cornerR", 12, { unit: "len", min: 0, label: "Outer corner radius" });
    const wall = s.param("wall", 10, { unit: "len", min: 2, label: "Perimeter wall" });
    const divider = s.param("divider", 8, { unit: "len", min: 2, label: "Internal divider" });
    const pocketR = s.param("pocketR", 8, { unit: "len", min: 0, label: "Pocket corner radius" });
    const depth = s.param("depth", 12, { unit: "len", min: 1, label: "Pocket depth" });
    const layout = s.param("layout", 3, {
      choices: [
        { value: 1, label: "1 Pocket (Single dish)" },
        { value: 2, label: "2 Pockets (Split length)" },
        { value: 3, label: "3 Pockets (Phone + 2 EDC)" },
        { value: 4, label: "4 Pockets (2×2 Grid)" },
      ],
      label: "Compartment layout",
    });

    const halfL = length / 2;
    const halfW = width / 2;

    // Outer tray boundary
    s.key("outer");
    const outer = s.rect({ x: -halfL, y: -halfW }, { w: length, h: width });
    const maxOuterR = Math.min(halfL, halfW);
    const cr = Math.min(cornerR, maxOuterR);
    if (cr > 0) {
      (outer.entity as RectEntity).cornerRadii = [cr, cr, cr, cr];
    }

    // Inner cavity area
    const x0 = -halfL + wall;
    const y0 = -halfW + wall;
    const innerW = length - 2 * wall;
    const innerH = width - 2 * wall;

    const pocketHandles: Handle[] = [];

    if (innerW <= 0 || innerH <= 0) {
      s.note("Perimeter wall thickness is too large for the tray size — pockets omitted.", {
        key: "trayWallTooLarge",
      });
      return [outer];
    }

    const addPocket = (key: string, corner: Pt, size: { w: number; h: number }) => {
      if (size.w <= 0 || size.h <= 0) return;
      s.key(key);
      const h = s.rect(corner, size);
      const maxR = Math.min(size.w / 2, size.h / 2);
      const pr = Math.min(pocketR, maxR);
      if (pr > 0) {
        (h.entity as RectEntity).cornerRadii = [pr, pr, pr, pr];
      }
      pocketHandles.push(h);
    };

    s.layer("Pockets", "#3b82f6");

    if (layout === 1) {
      // Single dish
      addPocket("pocket-0", { x: x0, y: y0 }, { w: innerW, h: innerH });
    } else if (layout === 2) {
      // 2-Pocket split
      const w1 = (innerW - divider) / 2;
      if (w1 > 0) {
        addPocket("pocket-0", { x: x0, y: y0 }, { w: w1, h: innerH });
        addPocket("pocket-1", { x: x0 + w1 + divider, y: y0 }, { w: w1, h: innerH });
      } else {
        s.note("Divider thickness is too wide for 2 pockets.", {
          key: "trayDivider",
          params: { n: 2 },
        });
      }
    } else if (layout === 3) {
      // 3-Pocket valet: left phone tray + 2 right compartments
      const wLeft = (innerW - divider) * 0.42;
      const wRight = innerW - divider - wLeft;
      const hRight = (innerH - divider) / 2;

      if (wLeft > 0 && wRight > 0 && hRight > 0) {
        addPocket("pocket-0", { x: x0, y: y0 }, { w: wLeft, h: innerH });
        addPocket(
          "pocket-1",
          { x: x0 + wLeft + divider, y: y0 + hRight + divider },
          { w: wRight, h: hRight },
        );
        addPocket("pocket-2", { x: x0 + wLeft + divider, y: y0 }, { w: wRight, h: hRight });
      } else {
        s.note("Divider thickness is too wide for 3 pockets.", {
          key: "trayDivider",
          params: { n: 3 },
        });
      }
    } else if (layout === 4) {
      // 4-Pocket 2x2 grid
      const wCell = (innerW - divider) / 2;
      const hCell = (innerH - divider) / 2;

      if (wCell > 0 && hCell > 0) {
        addPocket("pocket-0", { x: x0, y: y0 + hCell + divider }, { w: wCell, h: hCell });
        addPocket(
          "pocket-1",
          { x: x0 + wCell + divider, y: y0 + hCell + divider },
          { w: wCell, h: hCell },
        );
        addPocket("pocket-2", { x: x0, y: y0 }, { w: wCell, h: hCell });
        addPocket("pocket-3", { x: x0 + wCell + divider, y: y0 }, { w: wCell, h: hCell });
      } else {
        s.note("Divider thickness is too wide for 4 pockets.", {
          key: "trayDivider",
          params: { n: 4 },
        });
      }
    }

    s.layer(); // back to default

    if (pocketHandles.length > 0) {
      s.suggestOp({
        name: "Valet tray — Compartments",
        kind: "pocket",
        targets: pocketHandles,
        depth: -Math.abs(depth),
        cornerStyle: "dogbone",
      });
    }

    s.suggestOp({
      name: "Valet tray — Perimeter cutout",
      kind: "profile-outside",
      targets: [outer],
      depth: "through",
    });

    return [outer, ...pocketHandles];
  },
};
