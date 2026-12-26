/**
 * Sliding-Lid Box Generator — a 6-panel coordinated gift box with finger-jointed
 * corners, captive bottom dado groove, and sliding lid runners with thumb pull.
 *
 * Emits:
 *  - 4× Walls (front wall with dropped top edge; back/left/right with sliding lid tracks).
 *  - 1× Bottom panel.
 *  - 1× Sliding top lid with thumb pull.
 *  - Dado pockets for bottom floor and top lid tracks on a "Grooves" layer.
 *
 * Construction — the finger box's (box.ts), whose corners are proven to close,
 * with a lid added:
 *  - Outer size (inside + 2t) × (inside + 2t); every corner comb RECEDES,
 *    front/back and sides in complementary phase, so the walls meet inside that
 *    outer size. The sizes typed are the inside ones unless the size switch says
 *    outside (boxSizes.ts).
 *  - The bottom drops into a t/2 groove t above the base, corners notched to
 *    clear the corner fingers.
 *  - The lid rides in a track `t + lidClearance` wide in the back and both side
 *    walls, `t` below the rim. The front wall stops at the track's lower edge so
 *    the lid slides out over it, and the side tracks run out through the side
 *    walls' FRONT ends to let it. The front corner joints therefore only run up
 *    to the front wall's top, and both sides of each such joint are combed over
 *    that same height, so their fingers match.
 *  - The inside height is the clear space from the bottom's top face to the
 *    lid's underside.
 *
 * A side wall's front end is its flat left edge on the left wall and its flat
 * right edge on the right wall: the two are mirror images, as the two sides of
 * any box are when both are cut with their grooved face up.
 *
 * test/generatorAssemblyFit.test.ts stands the parts up and checks that they
 * fit — no part in another, every joint filled, the bottom and lid in every
 * groove, the lid free to slide out, the inside the size asked for.
 *
 * Centred on the origin; the runner places it in the work area.
 */

import { type CombSpec, notchedRect, panel, rect } from "./box";
import {
  bottomThicknessParam,
  cutBottom,
  INSIDE,
  noteBoxSizes,
  sizeModeParam,
} from "./boxSizes";
import type { Generator } from "./index";
import type { Handle, Pt } from "./sketch";

export const slidingBox: Generator = {
  id: "sliding-box",
  name: "Sliding-Lid Box",
  description:
    "A 6-panel gift box with finger-jointed corners, bottom groove, and a sliding lid with thumb pull.",
  build(s) {
    const typed = {
      length: s.param("length", 120, { unit: "len", min: 30, label: "Length" }),
      width: s.param("width", 80, { unit: "len", min: 30, label: "Width" }),
      height: s.param("height", 50, { unit: "len", min: 20, label: "Height" }),
    };
    const sizeMode = sizeModeParam(s, INSIDE);
    const t = s.param("thickness", 4, { unit: "len", min: 1.5, label: "Material thickness" });
    const b = bottomThicknessParam(s, t);
    const f = s.param("fingerW", 8, { unit: "len", min: 2, label: "Finger comb width" });
    // The total room a part gets in its slot, split across a finger's two faces
    // (model/featureUpgrade.ts).
    const clearance = s.param("jointClearance", 0.1, { unit: "len", min: 0, label: "Joint clearance" });
    const lidClearance = s.param("lidClearance", 0.3, {
      unit: "len",
      min: 0,
      label: "Lid clearance",
    });
    const thumbPull = s.param("thumbPull", 1, {
      choices: [
        { value: 0, label: "None" },
        { value: 1, label: "Finger hole" },
        { value: 2, label: "Finger recess" },
      ],
      label: "Thumb pull style",
    });

    // Base to the bottom's top face (t + b: the groove sits t up and the bottom is
    // b thick), the clear inside, the lid track, then a t-thick rim above it.
    const track = t + lidClearance;
    const inside = sizeMode === INSIDE;
    const length = typed.length - (inside ? 0 : 2 * t);
    const width = typed.width - (inside ? 0 : 2 * t);
    const height = typed.height - (inside ? 0 : 2 * t + b + track);
    const outerL = length + 2 * t;
    const outerW = width + 2 * t;
    const trackLow = t + b + height;
    const totalH = trackLow + track + t;
    noteBoxSizes(s, { length, width, height }, { length: outerL, width: outerW, height: totalH });
    // The front wall stops where the lid's track begins, so the lid slides over it.
    const frontH = trackLow;

    // Corner combs, all receding. Front/back take one phase and the sides the
    // other, exactly as the finger box's do. A side's FRONT joint is combed only
    // up to the front wall's top (insetEnd), over the same span as the front's
    // own comb, so the two have the same finger count and pitch.
    const corner = (firstActive: boolean, insetEnd: number): CombSpec => ({
      fingerW: f,
      depth: t,
      protrude: false,
      firstActive,
      insetStart: 0,
      insetEnd,
      faceGap: clearance / 2,
    });
    const fbEdge = corner(false, 0);
    const sideFront = corner(true, totalH - frontH);
    const sideBack = corner(true, 0);

    const back = panel(outerL, totalH, { left: fbEdge, right: fbEdge });
    const front = panel(outerL, frontH, { left: fbEdge, right: fbEdge });
    const left = panel(outerW, totalH, { left: sideFront, right: sideBack });
    const right = panel(outerW, totalH, { left: sideBack, right: sideFront });

    // Bottom: into the t/2 grooves on all four walls, corners notched to clear
    // the corner fingers (the grooves stop t short of each corner).
    const bottom = notchedRect(outerL - t - clearance, outerW - t - clearance, t / 2);

    // Lid: across, into the side tracks t/2 each side; front to back, from the
    // front wall's outer face to the back track's floor. Its two back corners are
    // notched like the bottom's — the back track stops t short of each corner
    // and the side tracks stop t short of the back.
    const lidAcross = outerL - t - lidClearance;
    const lidDepth = outerW - t / 2 - lidClearance;
    const n = t / 2;
    const lidOutline: Pt[] = [
      { x: 0, y: 0 },
      { x: lidAcross, y: 0 },
      { x: lidAcross, y: lidDepth - n },
      { x: lidAcross - n, y: lidDepth - n },
      { x: lidAcross - n, y: lidDepth },
      { x: n, y: lidDepth },
      { x: n, y: lidDepth - n },
      { x: 0, y: lidDepth - n },
    ];

    const shift = (pts: Pt[], ox: number, oy: number): Pt[] =>
      pts.map((p) => ({ x: p.x + ox, y: p.y + oy }));

    const g = Math.max(4 * t, 6);

    // Layout: walls stacked in column 1, bottom and lid in column 2.
    const xCol1 = 0;
    const xCol2 = Math.max(outerL, outerW) + g; // past the longest wall

    const yBack = 0;
    const yFront = totalH + g;
    const yLeft = yFront + frontH + g;
    const yRight = yLeft + totalH + g;

    const yBottom = 0;
    const yLid = outerW - t + g;

    const keyed = (k: string, pts: Pt[]): Handle => {
      s.key(k);
      return s.polyline(pts, { closed: true });
    };

    const profiles: Handle[] = [
      keyed("back-wall", shift(back, xCol1, yBack)),
      keyed("front-wall", shift(front, xCol1, yFront)),
      keyed("left-wall", shift(left, xCol1, yLeft)),
      keyed("right-wall", shift(right, xCol1, yRight)),
      keyed("bottom-panel", shift(bottom, xCol2, yBottom)),
      keyed("lid-panel", shift(lidOutline, xCol2, yLid)),
    ];

    cutBottom(s, profiles[4]);

    // Thumb pull near the lid's front edge, where a thumb pulls it out.
    const lidPulls: Handle[] = [];
    if (thumbPull === 1) {
      s.key("thumb-hole");
      const holeR = Math.min(8, lidAcross / 6);
      lidPulls.push(s.circle({ x: xCol2 + lidAcross / 2, y: yLid + holeR + 2 * t }, holeR));
    } else if (thumbPull === 2) {
      s.layer("Lid Pull Recess", "#3b82f6");
      s.key("thumb-recess");
      const holeR = Math.min(10, lidAcross / 5);
      lidPulls.push(s.circle({ x: xCol2 + lidAcross / 2, y: yLid + holeR + 2 * t }, holeR));
      s.layer();
    }

    // Grooves / dado tracks, cut in each wall's inside face.
    s.layer("Groove pockets", "#f59e0b");
    const grooveW = b + clearance;
    const bottomGroove = (len: number, ox: number, oy: number) => shift(rect(len - 2 * t, grooveW), ox + t, oy + t);

    const grooves: Handle[] = [
      keyed("groove-bottom-back", bottomGroove(outerL, xCol1, yBack)),
      keyed("groove-bottom-front", bottomGroove(outerL, xCol1, yFront)),
      keyed("groove-bottom-left", bottomGroove(outerW, xCol1, yLeft)),
      keyed("groove-bottom-right", bottomGroove(outerW, xCol1, yRight)),
      // The back track stops t short of each corner, clear of the corner fingers.
      keyed("groove-lid-back", shift(rect(outerL - 2 * t, track), xCol1 + t, yBack + trackLow)),
      // The side tracks run out through the FRONT end (flat x = 0 on the left
      // wall, x = outerW on the right) and stop t short of the back.
      keyed("groove-lid-left", shift(rect(outerW - t, track), xCol1, yLeft + trackLow)),
      keyed("groove-lid-right", shift(rect(outerW - t, track), xCol1 + t, yRight + trackLow)),
    ];
    s.layer(); // back to default

    // The tool must enter the narrowest corner slot: comb() splits each joint's
    // span into round(span / f) fingers (at least two).
    const slot = (span: number) => span / Math.max(2, Math.round(span / f));
    const slotW = Math.min(slot(frontH), slot(totalH));

    s.suggestOp({
      name: "Dado grooves & Lid tracks — Pocket",
      kind: "pocket",
      targets: grooves,
      depth: -t / 2,
      cornerStyle: "dogbone",
      toolDiameter: Math.max(1, Math.min(6, Math.min(t, b) / 2)),
      // Just under the narrower channel, as for the finger box's grooves.
      maxToolDiameter: Math.min(grooveW, track) - 0.01,
    });

    if (lidPulls.length > 0 && thumbPull === 1) {
      s.suggestOp({
        name: "Lid thumb hole — Inside profile",
        kind: "profile-inside",
        targets: lidPulls,
        depth: "through",
        toolDiameter: Math.max(1, Math.min(3.175, slotW)),
      });
    } else if (lidPulls.length > 0 && thumbPull === 2) {
      s.suggestOp({
        name: "Lid finger recess — Pocket",
        kind: "pocket",
        targets: lidPulls,
        depth: -t / 2,
        toolDiameter: Math.max(1, Math.min(3.175, slotW)),
      });
    }

    s.suggestOp({
      name: "Sliding box panels — Profile (outside)",
      kind: "profile-outside",
      targets: profiles,
      depth: "through",
      cornerStyle: "dogbone",
      toolDiameter: Math.max(1, Math.min(6, slotW)),
      maxToolDiameter: slotW,
    });

    return [...profiles, ...grooves, ...lidPulls];
  },
};
