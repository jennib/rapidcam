/**
 * Closed box — six finger-jointed panels, or five for an open top, with no
 * grooves: every cut goes right through, so a laser can make it as well as a
 * router. The Finger-Joint Box (box.ts) holds its bottom in a groove, which
 * needs a cutter that can stop part way down.
 *
 * Construction. Twelve edges, eight corners, and each bit of wood must belong
 * to exactly one panel:
 *  - Front and back are the full length × height, and own all the corners. All
 *    their edges are notched.
 *  - The two sides stand between them: the full height, but two boards short in
 *    width, with tabs reaching into the front's and back's notches. Their top
 *    and bottom edges are notched.
 *  - Bottom and lid are two boards short both ways, with tabs on every edge.
 *  - Every comb runs between the corners and has an ODD number of fingers, so
 *    it starts and ends the same way and each panel is symmetric. That is what
 *    makes front and back one shape, the sides another, bottom and lid a third;
 *    nothing is left- or right-handed. It also keeps each corner attached: the
 *    finger beside it belongs to the same panel.
 *  - The count is worked out once for each of the box's three directions and
 *    given to every edge that runs that way, so two mating edges cannot disagree.
 *
 * With no lid the walls simply run up to the rim.
 *
 * test/generatorAssemblyFit.test.ts stands the panels up and checks that every
 * joint is solid wood and no two panels claim the same piece of it.
 *
 * Centred on the origin by the runner; laid out walls in a column, bottom and
 * lid beside it.
 */

import { type CombSpec, panel } from "./box";
import { INSIDE, noteBoxSizes, sizeModeParam } from "./boxSizes";
import type { Generator } from "./index";
import type { Handle, Pt } from "./sketch";

/** `pts` without the points that lie part way along a straight edge, where a comb's end met the corner. */
function corners(pts: Pt[]): Pt[] {
  return pts.filter((p, i) => {
    const a = pts[(i - 1 + pts.length) % pts.length];
    const b = pts[(i + 1) % pts.length];
    return Math.abs((p.x - a.x) * (b.y - p.y) - (p.y - a.y) * (b.x - p.x)) > 1e-9;
  });
}

const LID = { open: 0, closed: 1 } as const;

/** Between the panels as drawn: room for two cuts of a 1/4" bit (placeOnStock's PART_GAP). */
const GAP = 14;

export const closedBox: Generator = {
  id: "closed-box",
  name: "Closed Box",
  description:
    "A box with finger joints on every edge, lid and bottom included. No grooves, so a laser can cut it as well as a router.",
  build(s) {
    const typed = {
      length: s.param("length", 120, { unit: "len", min: 10, label: "Length (X)" }),
      width: s.param("width", 80, { unit: "len", min: 10, label: "Width (Y)" }),
      height: s.param("height", 50, { unit: "len", min: 10, label: "Height (Z)" }),
    };
    const sizeMode = sizeModeParam(s, INSIDE);
    const hasLid =
      s.param("lid", LID.closed, {
        choices: [
          { value: LID.closed, label: "Closed" },
          { value: LID.open, label: "Open" },
        ],
        label: "Top",
      }) === LID.closed;
    const t = s.param("thickness", 3, { unit: "len", min: 0.5, label: "Material thickness" });
    const f = s.param("fingerWidth", 10, { unit: "len", min: 2, label: "Finger width" });
    // The total room a finger gets in its slot (model/featureUpgrade.ts).
    const clearance = s.param("jointClearance", 0, { unit: "len", min: 0, label: "Joint clearance" });

    const boards = { length: 2 * t, width: 2 * t, height: hasLid ? 2 * t : t };
    const grow = sizeMode === INSIDE ? 1 : 0;
    const outside = {
      length: typed.length + grow * boards.length,
      width: typed.width + grow * boards.width,
      height: typed.height + grow * boards.height,
    };
    const inside = {
      length: outside.length - boards.length,
      width: outside.width - boards.width,
      height: outside.height - boards.height,
    };
    noteBoxSizes(s, inside, outside);
    if (clearance > 0)
      s.note(`Clearance adds ~${s.len(clearance / 2)} of gap per mating face.`, {
        key: "clearanceGap",
        params: { gap: s.len(clearance / 2) },
      });
    // Boards that leave no room are said above; still draw panels with an inside,
    // rather than outlines that cross themselves.
    const inL = Math.max(1, inside.length);
    const inW = Math.max(1, inside.width);
    const inH = Math.max(1, inside.height);
    const outL = inL + 2 * t;
    const outH = inH + boards.height;

    /** Fingers along an edge: the odd number nearest to what `f` asks for. */
    const oddCount = (span: number) => Math.max(3, 2 * Math.round((span / f - 1) / 2) + 1);
    const n = { length: oddCount(inL), width: oddCount(inW), height: oddCount(inH) };

    /** `count` runs with notches between the corners, `start` and `end` in from the panel's own. */
    const notches = (count: number, start: number, end: number): CombSpec => ({
      fingerW: f,
      count,
      depth: t,
      protrude: false,
      firstActive: false,
      insetStart: start,
      insetEnd: end,
      faceGap: clearance / 2,
    });
    /** The tabs that go into them. */
    const tabs = (count: number, start: number, end: number): CombSpec => ({
      ...notches(count, start, end),
      protrude: true,
    });
    const topInset = hasLid ? t : 0;

    const front = panel(outL, outH, {
      bottom: notches(n.length, t, t),
      top: hasLid ? notches(n.length, t, t) : undefined,
      left: notches(n.height, t, topInset),
      right: notches(n.height, t, topInset),
    });
    const side = panel(inW, outH, {
      bottom: notches(n.width, 0, 0),
      top: hasLid ? notches(n.width, 0, 0) : undefined,
      left: tabs(n.height, t, topInset),
      right: tabs(n.height, t, topInset),
    });
    const floor = panel(inL, inW, {
      bottom: tabs(n.length, 0, 0),
      top: tabs(n.length, 0, 0),
      left: tabs(n.width, 0, 0),
      right: tabs(n.width, 0, 0),
    });

    const row = outH + GAP;
    const keyed = (k: string, pts: Pt[], x: number, y: number): Handle => {
      s.key(k);
      return s.polyline(
        corners(pts).map((p) => ({ x: p.x + x, y: p.y + y })),
        { closed: true },
      );
    };
    // `side` and `floor` are drawn from their edge line, with the tabs a board's
    // thickness outside it. The first column holds the front and the sides, and is as
    // wide as the longer.
    const beside = Math.max(outL, inW + 2 * t) + GAP + t;
    const panels = [
      keyed("front-wall", front, 0, 0),
      keyed("back-wall", front, 0, row),
      keyed("left-wall", side, t, 2 * row),
      keyed("right-wall", side, t, 3 * row),
      keyed("bottom", floor, beside, t),
    ];
    if (hasLid) panels.push(keyed("lid", floor, beside, inW + 3 * t + GAP));

    // The narrowest slot on any edge is what the cutter has to get into.
    const slotW = Math.min(inL / n.length, inW / n.width, inH / n.height);
    s.suggestOp({
      name: "Box panels — Profile (outside)",
      kind: "profile-outside",
      targets: panels,
      depth: "through",
      cornerStyle: "dogbone",
      toolDiameter: Math.max(1, Math.min(6, slotW)),
      maxToolDiameter: slotW,
    });

    return panels;
  },
};
