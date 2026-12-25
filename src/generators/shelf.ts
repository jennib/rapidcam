/**
 * Cabinet Shelf / Dado Joinery Generator — parametric cabinetry casework side
 * panels and mating shelves with through or blind dado slots and optional rabbets.
 *
 * Emits:
 *  - 2× Side panels. Evenly spaced dados read the same from either end, so the
 *    two are the same cut part, one turned end over end. Dados at heights of the
 *    user's own do not, so then the right side is the left one's mirror image.
 *  - N× Shelves (notched for blind dados when blind style is selected).
 *  - Optional top and bottom panels.
 *  - Dado/rabbet pocket rectangles on a "Dado Pockets" layer.
 *
 * Each board says which way its grain runs, as a cabinetmaker would cut it: up
 * the sides, and from side to side on the shelves, top and bottom, however wide
 * or tall the cabinet is.
 *
 * Shelves can stand back from the front, to clear a door or a hinge; the top and
 * bottom do not. It is asked as a setback and not as a shelf depth, because a
 * depth typed once would be wrong as soon as the cabinet's depth changed. The
 * slots start where the shelves do, so none shows in front of a shelf, and a
 * blind slot's inset is from the shelf's own front edge.
 *
 * Centred on the origin; the runner places it in the work area.
 */

import { SAME_SIZE_MM } from "../model/entities";
import type { Generator } from "./index";
import type { Handle, Pt } from "./sketch";

function rectPoly(x: number, y: number, w: number, h: number): Pt[] {
  return [
    { x, y },
    { x: x + w, y },
    { x: x + w, y: y + h },
    { x, y: y + h },
  ];
}

function notchedShelf(w: number, d: number, frontInset: number, tenonDepth: number): Pt[] {
  if (frontInset <= 0) return rectPoly(0, 0, w, d);
  // Shelf notched at front corners so the tenon steps back to hide inside the blind dado
  return [
    { x: 0, y: 0 },
    { x: w, y: 0 },
    { x: w, y: d - frontInset },
    { x: w - tenonDepth, y: d - frontInset },
    { x: w - tenonDepth, y: d },
    { x: tenonDepth, y: d },
    { x: tenonDepth, y: d - frontInset },
    { x: 0, y: d - frontInset },
  ];
}

export const shelf: Generator = {
  id: "cabinet-shelf",
  name: "Cabinet Shelf / Dado",
  description:
    "Parametric cabinetry side panels and matching shelves with through or blind dado joints.",
  build(s) {
    const height = s.param("height", 600, { unit: "len", min: 100, label: "Side panel height" });
    const depth = s.param("depth", 300, { unit: "len", min: 50, label: "Cabinet depth" });
    const t = s.param("thickness", 18, { unit: "len", min: 3, label: "Material thickness" });
    // How much wider than the board each dado is cut, so the shelf slides in.
    // 0 is the old output exactly: a file saved before the field has none.
    const clearance = s.param("jointClearance", 0, { unit: "len", min: 0, label: "Joint clearance" });
    const shelfCount = s.param("shelfCount", 2, {
      int: true,
      min: 1,
      max: 10,
      label: "Interior shelves",
    });
    const shelfPlacement = s.param("shelfPlacement", 0, {
      choices: [
        { value: 0, label: "Evenly spaced" },
        { value: 1, label: "At heights I set" },
      ],
      label: "Shelf heights",
    });
    // Where each shelf's centre line is, up from the side's bottom edge. Its
    // dado is cut about the same line, whatever the clearance.
    const evenCentre = (i: number) => t + (i * (height - 2 * t)) / (shelfCount + 1);
    const centres: number[] = [];
    for (let i = 1; i <= shelfCount; i++) {
      centres.push(
        shelfPlacement === 1
          ? s.param(`shelfAt${i}`, evenCentre(i), {
              unit: "len",
              min: t / 2,
              max: height - t / 2,
              label: `Shelf ${i}: bottom edge to its centre`,
              labelKey: "shelfAt",
              labelParams: { n: i },
            })
          : evenCentre(i),
      );
    }
    const shelfWidth = s.param("shelfWidth", 400, {
      unit: "len",
      min: 50,
      label: "Shelf width span",
    });
    const shelfSetback = s.param("shelfSetback", 0, {
      unit: "len",
      min: 0,
      max: depth * 0.75,
      label: "Shelf setback from the front",
    });
    const dadoDepth = s.param("dadoDepth", 9, { unit: "len", min: 1, label: "Dado pocket depth" });
    const blindDado = s.param("blindDado", 1, {
      choices: [
        { value: 0, label: "Through dado (full depth)" },
        { value: 1, label: "Blind dado (front inset stop)" },
      ],
      label: "Dado style",
    });
    const blindInset = s.param("blindInset", 15, {
      unit: "len",
      min: 0,
      label: "Blind front inset",
    });
    const topBottomRabbet = s.param("topBottomRabbet", 1, {
      choices: [
        { value: 0, label: "None (butt joints)" },
        { value: 1, label: "Rabbet top & bottom panels" },
      ],
      label: "Top/bottom joint",
    });

    const isBlind = blindDado === 1 && blindInset > 0;
    const insetOf = (boardDepth: number) => (isBlind ? Math.min(blindInset, boardDepth / 3) : 0);

    const g = Math.max(2 * t, 12);

    // Lower face of each shelf.
    const shelfYPositions = centres.map((c) => c - t / 2);

    if (topBottomRabbet === 1) {
      shelfYPositions.unshift(0); // bottom rabbet
      shelfYPositions.push(height - t); // top rabbet
    }

    // The clear heights are what a shelf is FOR (will the binders fit?), and no
    // field states them.
    const ledges = [...shelfYPositions].sort((a, b) => a - b);
    const lowest = topBottomRabbet === 1 ? 0 : -t;
    const highest = topBottomRabbet === 1 ? height - t : height;
    const faces = topBottomRabbet === 1 ? ledges : [lowest, ...ledges, highest];
    const openings = faces.slice(1).map((y, i) => y - (faces[i] + t));
    if (openings.some((o) => o < 0)) {
      s.note("Two shelves are in the same place, or one runs into the top or bottom.", {
        key: "shelfOverlap",
      });
    } else {
      const list = openings.map((o) => s.len(o)).join(", ");
      s.note(`Clear heights, bottom to top: ${list}.`, { key: "shelfOpenings", params: { list } });
    }

    if (shelfSetback > 0) {
      const params = { shelf: s.len(depth - shelfSetback), full: s.len(depth) };
      s.note(`Shelves are ${params.shelf} deep. The top and bottom stay ${params.full}.`, {
        key: "shelfSetback",
        params,
      });
    }

    const sidePanelOutline = rectPoly(0, 0, depth, height);

    const shift = (pts: Pt[], ox: number, oy: number): Pt[] =>
      pts.map((p) => ({ x: p.x + ox, y: p.y + oy }));

    const keyed = (k: string, pts: Pt[]): Handle => {
      s.key(k);
      return s.polyline(pts, { closed: true });
    };

    // Position Left and Right side panels
    const xSideLeft = 0;
    const xSideRight = depth + g;
    const profiles: Handle[] = [
      keyed("side-left", shift(sidePanelOutline, xSideLeft, 0)),
      keyed("side-right", shift(sidePanelOutline, xSideRight, 0)),
    ];
    // Said of the board's longer side; a square one counts left to right as its length.
    for (const side of profiles)
      side.entity.grain = height > depth + SAME_SIZE_MM ? "length" : "width";

    // Position Shelf panels (stacked in column 3)
    const totalShelvesToCut = shelfCount + (topBottomRabbet === 1 ? 2 : 0);
    const xShelf = 2 * (depth + g);
    // Shelf width: internal span + 2 * dadoDepth (to fit into left/right dados)
    const cutShelfW = shelfWidth + 2 * dadoDepth;

    for (let i = 0; i < totalShelvesToCut; i++) {
      const yPos = i * (depth + g);
      const isTopBottom = topBottomRabbet === 1 && (i === 0 || i === totalShelvesToCut - 1);
      // Notched whenever the side's slot is blind — and the rabbets ARE blind
      // when the dados are: they are cut by the same loop below, stopped the
      // same `insetOf` short of the board's front. An unnotched top or bottom
      // ran its full-depth ends into that solid stop at all four corners
      // (test/generatorAssemblyFit.test.ts, the default settings).
      const boardDepth = isTopBottom ? depth : depth - shelfSetback;
      const shelfPts = isBlind
        ? notchedShelf(cutShelfW, boardDepth, insetOf(boardDepth), dadoDepth)
        : rectPoly(0, 0, cutShelfW, boardDepth);

      const label = isTopBottom ? (i === 0 ? "panel-bottom" : "panel-top") : `shelf-${i}`;
      const board = keyed(label, shift(shelfPts, xShelf, yPos));
      board.entity.grain = cutShelfW > boardDepth - SAME_SIZE_MM ? "length" : "width";
      profiles.push(board);
    }

    // Dado and Rabbet Pockets on the side panels
    s.layer("Dado Pockets", "#f59e0b");
    const dadoPockets: Handle[] = [];

    const rabbets = topBottomRabbet === 1;
    for (let i = 0; i < shelfYPositions.length; i++) {
      // A dado widens by the clearance about the shelf's centre line; a rabbet
      // at the panel's end is open there already, so it widens inward only.
      const bottomRabbet = rabbets && i === 0;
      const topRabbet = rabbets && i === shelfYPositions.length - 1;
      const sy =
        shelfYPositions[i] - (bottomRabbet ? 0 : topRabbet ? clearance : clearance / 2);
      const w = t + clearance;
      // How far behind the side's front edge this slot starts.
      const setback = bottomRabbet || topRabbet ? 0 : shelfSetback;
      const start = setback + insetOf(depth - setback);
      // Left side dado (front is on left X = 0, so from its start through to the back)
      const leftDadoPts = rectPoly(start, sy, depth - start, w);
      // Right side: the same part again, or its mirror image (front on the right)
      // when the heights are the user's and turning it over would invert them.
      const rightDadoPts = rectPoly(shelfPlacement === 1 ? 0 : start, sy, depth - start, w);

      dadoPockets.push(
        keyed(`dado-left-${i}`, shift(leftDadoPts, xSideLeft, 0)),
        keyed(`dado-right-${i}`, shift(rightDadoPts, xSideRight, 0)),
      );
    }
    s.layer(); // back to default

    s.suggestOp({
      name: "Dado slots & Rabbets — Pocket",
      kind: "pocket",
      targets: dadoPockets,
      depth: -Math.abs(dadoDepth),
      cornerStyle: "dogbone",
      toolDiameter: Math.max(1, Math.min(6, t)),
      // Just under the dado, which is t + clearance wide.
      maxToolDiameter: t + clearance - 0.01,
    });

    s.suggestOp({
      name: "Cabinet panels & Shelves — Profile (outside)",
      kind: "profile-outside",
      targets: profiles,
      depth: "through",
      cornerStyle: "dogbone",
    });

    return [...profiles, ...dadoPockets];
  },
};
