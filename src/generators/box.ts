/**
 * Drawer-style finger-jointed box — an open-top box (a tray/drawer), laid out
 * FLAT as nine closed polylines: four walls, four bottom grooves, and the bottom
 * panel.
 *
 * Construction (this is the first *coordinated multi-panel* generator — mating
 * features are pre-phased so the parts assemble):
 *  - Length (X) × width (Y) × height (Z), measured outside the box or, with the
 *    size switch, inside it (boxSizes.ts); material thickness t, and b for the
 *    bottom, which is t unless it is a board of its own. Inside height is from
 *    the bottom panel's top face, t + b up, to the rim.
 *  - The four vertical corners are box (finger) joints running the FULL height.
 *    Front/back and side walls comb their vertical edges with COMPLEMENTARY phase
 *    (where one is solid the other is notched), so tabs meet slots. Because these
 *    joints inherently alternate, some fingers show at the rim on every wall —
 *    that is correct for a box joint, not a defect.
 *  - The bottom is captured in a GROOVE (dado), not finger-jointed into the wall
 *    edges — exactly like a real drawer. Each wall carries a groove rectangle
 *    (inset from the corners so it clears the corner fingers) meant to be milled
 *    as a shallow POCKET (~t/2 deep); the plain bottom panel drops into the four
 *    grooves. Keeping the bottom off the wall edges is what avoids the 3-way
 *    corner conflict that a bottom-edge finger joint creates.
 *
 * The wall outlines and the bottom are profile cuts; the four groove rectangles
 * are pockets. Joints are square (no kerf compensation) — the operator adds fit
 * allowance via tool offset. Drawn around the origin; the runner places the
 * layout in the work area. See generators/index.ts.
 */

import {
  bottomThicknessParam,
  cutBottom,
  INSIDE,
  noteBoxSizes,
  OUTSIDE,
  sizeModeParam,
} from "./boxSizes";
import type { Generator } from "./index";
import type { Handle, Pt, Sketch } from "./sketch";

/** One edge profile of a panel: a square-finger comb, or straight when omitted. */
export interface CombSpec {
  /** Nominal finger pitch (mm); the actual count is chosen to fit the span. */
  fingerW: number;
  /** Finger depth (mm) — the mating material thickness. */
  depth: number;
  /** true = tabs protrude outward; false = notches recede inward. */
  protrude: boolean;
  /** Whether finger 0 (from the canonical start) is the active (tab/notch) one. */
  firstActive: boolean;
  /**
   * Exactly this many fingers, instead of as many as fit `fingerW`. For two edges
   * whose spans are worked out differently: a hair apart, they can round to
   * different counts, and then the fingers do not meet.
   */
  count?: number;
  /** Keep-out (mm) at the canonical start / end: the comb runs over [start, len-end].
   *  Ends abutting a perpendicular joint inset by t; a free rim (open top) insets 0. */
  insetStart: number;
  insetEnd: number;
  /** Gap (mm) left at each face where this edge meets a mate built with the
   *  same figure: every interior run boundary moves faceGap/2 so that a notch
   *  widens and a tab narrows, so at each face this edge's notch gains faceGap/2
   *  and the mate's tab loses faceGap/2. A finger has two faces, so its total room is 2 × faceGap:
   *  a generator passes HALF its Joint clearance (which is the total). 0
   *  reproduces the un-relieved comb exactly. */
  faceGap: number;
}

/**
 * Canonical comb along +X from (0,0) to (len,0); active fingers step ±depth in Y
 * (+ = protrude, − = recede). Fingers live in [insetStart, len-insetEnd]; the ends
 * stay on the base line so they abut a perpendicular joint cleanly. At least two
 * fingers, so a pair of complementary edges always interlocks (with one finger,
 * one side would carry the notch and the mate nothing).
 *
 * Exported for tests — mating-edge complementarity verification; not part of
 * the generator API.
 */
export function comb(len: number, spec: CombSpec): Pt[] {
  const s = spec.insetStart;
  const e = len - spec.insetEnd;
  const span = e - s;
  const n = spec.count ?? Math.max(2, Math.round(span / spec.fingerW));
  const w = span / n;
  const sign = spec.protrude ? 1 : -1;
  const c = spec.faceGap;
  const isActive = (i: number) => (spec.firstActive ? i % 2 === 0 : i % 2 === 1);

  // Boundary x-positions between runs (n+1 of them), nominally s + w·k — the
  // same expression the un-relieved code used, so c = 0 reproduces it exactly.
  // The comb-span ends (k = 0, n) stay pinned to s/e. An interior boundary sits
  // between exactly one active run and one inactive run (active alternates
  // every run). Where the active runs are notches it moves c/2 into the INACTIVE
  // run, widening the notch by c/2 at that face; where they are tabs it moves
  // c/2 into the tab, narrowing it. Clamped so it can't
  // cross the comb's own ends. Runs are read off these shared boundaries, so
  // they stay contiguous with no gap or overlap (holds for c < w).
  const boundary = (k: number): number => {
    const x = s + w * k;
    if (k <= 0 || k >= n) return x;
    return isActive(k - 1) !== spec.protrude ? Math.min(e, x + c / 2) : Math.max(s, x - c / 2);
  };

  const pts: Pt[] = [
    { x: 0, y: 0 },
    { x: s, y: 0 },
  ];
  let curY = 0;
  for (let i = 0; i < n; i++) {
    const active = isActive(i);
    const y = active ? sign * spec.depth : 0;
    const x0 = boundary(i);
    const x1 = boundary(i + 1);
    if (y !== curY) {
      pts.push({ x: x0, y }); // riser from the previous point at x0
      curY = y;
    }
    pts.push({ x: x1, y });
  }
  if (curY !== 0) pts.push({ x: e, y: 0 });
  pts.push({ x: len, y: 0 });
  return pts;
}

/** Straight edge, canonical +X. */
function straight(len: number): Pt[] {
  return [
    { x: 0, y: 0 },
    { x: len, y: 0 },
  ];
}

/** Map canonical edge points onto the segment a→b with outward normal `out`. */
function place(pts: Pt[], a: Pt, b: Pt, out: Pt): Pt[] {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const L = Math.hypot(dx, dy) || 1;
  const ux = dx / L;
  const uy = dy / L;
  return pts.map((p) => ({
    x: a.x + ux * p.x + out.x * p.y,
    y: a.y + uy * p.x + out.y * p.y,
  }));
}

const near = (a: Pt, b: Pt) => Math.abs(a.x - b.x) < 1e-9 && Math.abs(a.y - b.y) < 1e-9;

export interface PanelSpecs {
  bottom?: CombSpec;
  right?: CombSpec;
  top?: CombSpec;
  left?: CombSpec;
}

/**
 * Build a w×h panel outline (CCW) from four edge specs. Edges are generated in a
 * canonical direction (bottom/top left→right, left/right bottom→top) and the top
 * and left edges are reversed so the outline stays CCW.
 */
export function panel(w: number, h: number, specs: PanelSpecs): Pt[] {
  const bl = { x: 0, y: 0 };
  const br = { x: w, y: 0 };
  const tr = { x: w, y: h };
  const tl = { x: 0, y: h };
  const edge = (len: number, spec: CombSpec | undefined) =>
    spec ? comb(len, spec) : straight(len);

  const segs: Pt[][] = [
    place(edge(w, specs.bottom), bl, br, { x: 0, y: -1 }),
    place(edge(h, specs.right), br, tr, { x: 1, y: 0 }),
    place(edge(w, specs.top), tl, tr, { x: 0, y: 1 }).reverse(),
    place(edge(h, specs.left), bl, tl, { x: -1, y: 0 }).reverse(),
  ];

  const out: Pt[] = [];
  for (const seg of segs) {
    for (const p of seg) {
      if (out.length && near(out[out.length - 1], p)) continue;
      out.push(p);
    }
  }
  if (out.length > 1 && near(out[0], out[out.length - 1])) out.pop();
  return removeSpurs(out);
}

/**
 * Remove zero-area backtracking spurs from an assembled outline. When a comb's
 * first/last run is ACTIVE (a notch at the panel corner — the side walls'
 * full-height corner joints), the adjacent straight edge still runs to the
 * nominal corner and the comb immediately doubles back along it: the outline
 * visits a corner point that is notched-away material and retraces a segment.
 * Rendering hides this (the spur overlaps the edge) but boolean/offset
 * geometry sees a self-touching polygon. Snip any vertex whose outgoing
 * segment exactly reverses the incoming one, clipping the overlap; iterate
 * until stable (a corner can need two passes as the closing wraps).
 */
function removeSpurs(pts: Pt[]): Pt[] {
  let cur = pts;
  for (let pass = 0; pass < pts.length; pass++) {
    let changed = false;
    const n = cur.length;
    const next: Pt[] = [];
    for (let i = 0; i < n; i++) {
      const prev = cur[(i - 1 + n) % n];
      const v = cur[i];
      const after = cur[(i + 1) % n];
      const ax = v.x - prev.x;
      const ay = v.y - prev.y;
      const bx = after.x - v.x;
      const by = after.y - v.y;
      // Anti-parallel (cross = 0, dot < 0) means the path doubles back at v —
      // v is a spur tip on a notched-away corner; drop it.
      const cross = ax * by - ay * bx;
      const dot = ax * bx + ay * by;
      if (Math.abs(cross) < 1e-9 && dot < -1e-9) {
        changed = true;
        continue;
      }
      next.push(v);
    }
    cur = next;
    if (!changed) break;
  }
  return cur;
}

/** Plain closed rectangle w×h with its bottom-left corner at the origin. */
export function rect(w: number, h: number): Pt[] {
  return [
    { x: 0, y: 0 },
    { x: w, y: 0 },
    { x: w, y: h },
    { x: 0, y: h },
  ];
}

/**
 * {@link rect}, with a square notch of side `n` removed from each corner — same
 * winding, same outer extremes, twelve points instead of four.
 *
 * This is what lets the drawer bottom drop in. Its edges have to overhang the
 * cavity to reach the grooves, but the grooves stop short of the corners to
 * clear the corner fingers, so the overhanging square at each corner has
 * nothing to sit in and lands on solid wall. Cutting those squares away is the
 * fix that leaves the joint alone.
 */
export function notchedRect(w: number, h: number, n: number): Pt[] {
  return [
    { x: n, y: 0 },
    { x: w - n, y: 0 },
    { x: w - n, y: n },
    { x: w, y: n },
    { x: w, y: h - n },
    { x: w - n, y: h - n },
    { x: w - n, y: h },
    { x: n, y: h },
    { x: n, y: h - n },
    { x: 0, y: h - n },
    { x: 0, y: n },
    { x: n, y: n },
  ];
}

export const box: Generator = {
  id: "finger-box",
  name: "Finger-Joint Box",
  description:
    "An open-top finger-jointed box, laid out flat — four walls, the bottom panel, and the grooves it drops into.",
  build(s) {
    const typed = {
      length: s.param("length", 100, { unit: "len", min: 10, label: "Length (X)" }),
      width: s.param("width", 60, { unit: "len", min: 10, label: "Width (Y)" }),
      height: s.param("height", 40, { unit: "len", min: 10, label: "Height (Z)" }),
    };
    const sizeMode = sizeModeParam(s, OUTSIDE);
    const t = s.param("thickness", 6, { unit: "len", min: 0.5, label: "Material thickness" });
    const b = bottomThicknessParam(s, t);
    const f = s.param("fingerWidth", 12, { unit: "len", min: 2, label: "Finger width" });
    // The total room a part gets in its slot (model/featureUpgrade.ts): a finger
    // has it split across its two faces, the bottom across its two grooves.
    const clearance = s.param("jointClearance", 0, {
      unit: "len",
      min: 0,
      label: "Joint clearance",
    });
    // Everything below is drawn from the OUTSIDE size. The boards take t at each
    // wall, and t under the bottom plus the bottom's own b.
    const grow = sizeMode === INSIDE ? 2 * t : 0;
    const length = typed.length + grow;
    const width = typed.width + grow;
    const height = typed.height + (sizeMode === INSIDE ? t + b : 0);
    return buildPanels(s, { length, width, height, t, b, f, clearance }, { kind: "finger" });
  },
};

type Corner =
  | { kind: "finger" }
  | { kind: "rabbet"; depth: number }
  | { kind: "pocket"; count: number; inset: number };

/**
 * How deep the sides are rabbeted: half their thickness, or a depth of its own. Half
 * is a choice and not a number, so it stays half when the walls' thickness changes.
 */
function rabbetDepth(s: Sketch, walls: number): number {
  const own = s.param("rabbetSize", 0, {
    choices: [
      { value: 0, label: "Half the wall thickness" },
      { value: 1, label: "Its own depth" },
    ],
    label: "Rabbet",
  });
  if (!own) return walls / 2;
  return s.param("rabbetDepth", walls / 2, { unit: "len", min: 0.1, label: "Rabbet depth" });
}

export const drawer: Generator = {
  id: "drawer",
  name: "Drawer Designer",
  description:
    "Fit a drawer box to a cabinet opening with finger joints, rabbets or pocket-hole jig guides.",
  build(s) {
    const mm = (key: string, label: string, value: number, min = 0) =>
      s.param(key, value, { label, unit: "len", min });
    const opening = mm("openingWidth", "Opening width", 500, 1);
    const depth = mm("openingDepth", "Available depth", 480, 1);
    const high = mm("openingHeight", "Opening height", 160, 1);
    const length = opening - 2 * mm("sideGap", "Slide clearance per side", 12.7);
    const width = depth - mm("rearGap", "Rear clearance", 30);
    const height = high - mm("verticalGap", "Top + bottom clearance", 20);
    const t = mm("thickness", "Wall thickness", 15, 0.5);
    const b = bottomThicknessParam(s, t);
    const joint = s.param("joinery", 0, {
      label: "Corner joint",
      choices: [
        { value: 0, label: "Finger joints" },
        { value: 1, label: "Rabbets" },
        { value: 2, label: "Pocket holes" },
      ],
    });
    const f = joint === 0 ? mm("fingerWidth", "Finger width", 18, 2) : 0;
    const corner: Corner =
      joint === 1
        ? { kind: "rabbet", depth: rabbetDepth(s, t) }
        : joint === 2
          ? {
              kind: "pocket",
              count: s.param("holeCount", 2, {
                label: "Holes per corner",
                int: true,
                min: 2,
                max: 12,
              }),
              inset: mm("holeInset", "End margin above groove and below rim", 20, 1),
            }
          : { kind: "finger" };
    const clearance = mm("jointClearance", "Joint clearance", 0);
    const reject = (key: string, message: string) => {
      s.refuse(message, { key });
      return [];
    };
    if (
      Math.min(length, width) <= 2 * t + clearance ||
      height <= t + b + clearance ||
      clearance >= t
    )
      return reject("drawerNoRoom", "Allow more space for the walls and bottom, or reduce the clearances.");
    if (corner.kind === "rabbet" && corner.depth >= t)
      return reject("drawerRabbetDeep", "Rabbet depth must be less than wall thickness.");
    if (corner.kind === "pocket" && height - t - b - clearance <= 2 * corner.inset)
      return reject(
        "drawerHolesNoRoom",
        "Reduce the hole margin or increase drawer height to fit the jig marks above the groove.",
      );
    if (f && clearance / 2 >= height / Math.max(2, Math.round(height / f)))
      return reject("drawerFingersLoose", "Reduce finger clearance or increase finger width.");
    return buildPanels(s, { length, width, height, t, b, f, clearance }, corner);
  },
};

function buildPanels(
  s: Sketch,
  {
    length,
    width,
    height,
    t,
    b,
    f,
    clearance,
  }: {
    length: number;
    width: number;
    height: number;
    t: number;
    b: number;
    f: number;
    clearance: number;
  },
  corner: Corner,
): Handle[] {
  noteBoxSizes(
    s,
    { length: length - 2 * t, width: width - 2 * t, height: height - t - b },
    { length, width, height },
  );
  s.note("Grooves are pockets ≈ thickness/2 deep; the bottom panel drops into them.", {
    key: "boxGrooves",
  });
  if (clearance > 0 && corner.kind === "finger")
    s.note(`Clearance adds ~${s.len(clearance / 2)} of gap per mating face.`, {
      key: "clearanceGap",
      params: { gap: s.len(clearance / 2) },
    });

  // Vertical corner joints run the FULL height (no inset — the bottom is held
  // by a groove, not a bottom-edge joint, so nothing conflicts at the corners).
  // Front/back and side walls take complementary phase so tabs meet slots; the
  // fingers alternate, so some show at the rim on every wall — that's inherent
  // to a box joint. Straight top/bottom edges (the groove captures the bottom).
  const cornerFB: CombSpec = {
    fingerW: f,
    depth: t,
    protrude: false,
    firstActive: false,
    insetStart: 0,
    insetEnd: 0,
    faceGap: clearance / 2,
  };
  const cornerSide: CombSpec = {
    fingerW: f,
    depth: t,
    protrude: false,
    firstActive: true,
    insetStart: 0,
    insetEnd: 0,
    faceGap: clearance / 2,
  };

  const frontBack: PanelSpecs = { left: cornerFB, right: cornerFB };
  const side: PanelSpecs = { left: cornerSide, right: cornerSide };
  // Straight ends seat between full sides, extending into each rabbet.
  const inset = corner.kind === "finger" ? 0 : t - (corner.kind === "rabbet" ? corner.depth : 0);
  const span = length - 2 * inset;
  const front = corner.kind === "finger" ? panel(length, height, frontBack) : rect(span, height);
  const back = front;
  const left = corner.kind === "finger" ? panel(width, height, side) : rect(width, height);
  const right = left;
  // Bottom drops into the grooves: cavity (outer − 2t) plus the groove depth
  // (t/2) it enters on each side → (length − t) × (width − t), less the
  // clearance so it seats snugly in the widened channel below.
  //
  // Corners notched by the groove depth, because the grooves below are inset
  // `t` from each corner while this panel reaches to `t/2` from it: without
  // the notch each corner puts a t/2 square of panel onto solid wall and the
  // box will not close. t/2 is the exact overhang at clearance 0 and more
  // than enough above it (the true overhang is (t−clearance)/2), so the
  // corner simply gains a little extra room as clearance grows.
  const bottom = notchedRect(length - t - clearance, width - t - clearance, t / 2);

  // A groove (dado) on each wall, inset t from the corners so it clears the
  // corner fingers, a channel b wide (b + clearance, widened to match clearance)
  // sitting `t` above the wall's bottom edge. Milled as a
  // shallow pocket (~t/2 deep); the bottom edge slides into it.
  const grooveOffset = t;
  const grooveOf = (faceW: number): Pt[] => rect(faceW - 2 * t, b + clearance);

  const g = Math.max(4 * t, 6);
  const shift = (pts: Pt[], ox: number, oy: number): Pt[] =>
    pts.map((p) => ({ x: p.x + ox, y: p.y + oy }));
  // Each wall's y offset in the flat layout column.
  const yFront = 0,
    yBack = height + g,
    yLeft = 2 * (height + g),
    yRight = 3 * (height + g);
  const groove = (faceW: number, oy: number) =>
    shift(grooveOf(faceW), t - (oy === yFront || oy === yBack ? inset : 0), oy + grooveOffset);

  // Walls + bottom are profile cuts on the default layer. Every entity is
  // KEYED so toolpaths/constraints follow the logical part across regens
  // even after a partial delete (see Sketch.key).
  const keyed = (k: string, pts: Pt[]): Handle => {
    s.key(k);
    return s.polyline(pts, { closed: true });
  };
  const profiles = [
    keyed("front-wall", shift(front, 0, yFront)),
    keyed("back-wall", shift(back, 0, yBack)),
    keyed("left-wall", shift(left, 0, yLeft)),
    keyed("right-wall", shift(right, 0, yRight)),
    // Beside the widest wall: the sides are longer than the front of a deep box.
    keyed("bottom", shift(bottom, Math.max(length, width) + g, 0)),
  ];
  cutBottom(s, profiles[4]);
  // Grooves are POCKETS, not profile cuts — put them on their own layer so the
  // distinction is obvious when assigning toolpaths.
  s.layer("Groove pockets", "#f59e0b");
  const grooves = [
    keyed("groove-front", groove(length, yFront)),
    keyed("groove-back", groove(length, yBack)),
    keyed("groove-left", groove(width, yLeft)),
    keyed("groove-right", groove(width, yRight)),
  ];
  s.layer(); // back to the default layer

  const extras: Handle[] = [];
  if (corner.kind === "rabbet") {
    s.layer("Rabbet pockets", "#14b8a6");
    for (const [name, y] of [
      ["left", yLeft],
      ["right", yRight],
    ] as const) {
      for (const x of [0, width - t]) {
        extras.push(
          keyed(`${name}-${x ? "rear" : "front"}-rabbet`, shift(rect(t, height), x, y)),
        );
      }
    }
    s.suggestOp({
      name: "Side rabbets",
      kind: "pocket",
      targets: extras,
      depth: -corner.depth,
      // The end of a square board goes in here. A T-bone runs the bit on along the
      // shoulder and out past the rim, so it takes the corners and marks nothing.
      cornerStyle: "tbone",
      toolDiameter: Math.min(6, t / 2),
      maxToolDiameter: t - 0.01,
    });
    s.note(`Pocket both ends of each side on the inside face to ${s.len(corner.depth)}.`, {
      key: "drawerRabbets",
      params: { depth: s.len(corner.depth) },
    });
  } else if (corner.kind === "pocket") {
    s.layer("Pocket-hole jig guides", "#14b8a6");
    const start = t + b + clearance + corner.inset;
    const pitch = (height - corner.inset - start) / (corner.count - 1);
    for (const [name, y] of [
      ["front", yFront],
      ["back", yBack],
    ] as const) {
      for (let i = 0; i < corner.count; i++) {
        const row = y + start + i * pitch;
        for (const x of [0, span]) {
          s.key(`${name}-${x ? "right" : "left"}-${i}`);
          extras.push(
            s.line({ x, y: row }, { x: x + (x ? -1 : 1) * Math.min(12, span / 4), y: row }),
          );
        }
      }
    }
    s.note(
      "Jig guides only. Drill angled holes on the outside of front and back, starting " +
        s.len(start) +
        " from the base at " +
        s.len(pitch) +
        " spacing. Check jig fit.",
      { key: "drawerJig", params: { start: s.len(start), pitch: s.len(pitch) } },
    );
  }
  s.layer();
  // Suggest operations pre-configured for the box. Profile cuts use dog-bone
  // relief so square fingers/panel edges seat against a round
  // cutter's corners.
  // The tool must enter each corner-comb slot on the wall outlines. Slot
  // width = height / n with comb()'s own finger count (span = height, no
  // insets on the corner joints) — clamp the suggested tool to fit.
  // With no fingers there are only the bottom's corner notches, t/2 deep: a cutter
  // up to t wide still gets into those.
  const slotW = f ? height / Math.max(2, Math.round(height / f)) : t;
  s.suggestOp({
    name: "Box panels — Profile (outside)",
    kind: "profile-outside",
    targets: profiles,
    depth: "through",
    cornerStyle: "dogbone",
    toolDiameter: Math.max(1, Math.min(6, slotW)),
    // The cutter has to get into a corner slot or notch, and nothing else limits it.
    maxToolDiameter: slotW,
  });
  s.suggestOp({
    name: "Bottom grooves — Pocket",
    kind: "pocket",
    targets: grooves,
    depth: -t / 2,
    cornerStyle: "dogbone",
    // The groove channel is only b wide. A bit exactly b wide would cut it as
    // one centre-line pass (an exact-fit slot), but any wider is refused and
    // a real bit runs a little over or under its size, which a groove the
    // panel has to drop into cannot absorb. Half the channel width always
    // fits, with room to clear it.
    toolDiameter: Math.min(6, b / 2),
    // A library bit up to just under the channel still pockets it: the walls
    // are where the drawing puts them whatever the bit, so a 1/8" end mill
    // in a 6.1 mm groove is as good as a 3 mm one. Only an exact fit is
    // the centre-line case above.
    maxToolDiameter: b + clearance - 0.01,
  });

  return [...profiles, ...grooves, ...extras];
}
