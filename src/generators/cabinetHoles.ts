/**
 * The cabinetmaker's three uses of Hardware Holes: hinge cups in a door, the
 * holes for the hinges' plates in the cabinet's side, and rows of shelf pins.
 *
 * Unlike a motor's screws these belong to an EDGE of the part: so far in from it,
 * the first so far along it. So they are drawn from the part's lower-left corner,
 * in its own size (`partWidth`, `partHeight`, which the host fills in), and that
 * corner is what stays put when a number is changed (see `placeOnPart.ts`).
 *
 * A door and its side are drawn apart, and match because both ask the same two
 * things: where the first hinge is, and how far it is from one to the next.
 *
 * None of these holes goes through. Each is a pocket down to a depth, or drilled
 * when the library has a drill of its size.
 *
 * Sources, read 2026-12-24:
 * - hinges: Blum's US concealed-hinge catalogue, 2016. The cup's drawing is on
 *   page 76, the plate's on pages 65 and 95, the 5 mm holes for system screws and
 *   the 2.5 mm pilots for wood screws on 95 to 97, hinges per door on 76. An
 *   inset door moves the plate back by its thickness (pages 39 and 72).
 * - shelf pins: 5 mm and 1/4 in, 32 mm apart and 37 mm in, as the jigs of Kreg,
 *   Rockler and Milescraft drill them. None of them gives a depth, so the one
 *   here is only a start, and the note says to measure the pin.
 */

import { MM_PER_INCH } from "../core/units";
import { bitFor } from "./hardware";
import type { Handle, Pt, Sketch } from "./sketch";

/** The values of `holeUse` drawn here. Persisted: append, never renumber. */
export const CABINET_USE = { cups: 5, plates: 6, pins: 7 } as const;

export const isCabinetUse = (use: number): boolean => use >= CABINET_USE.cups;

/** Persisted, as above. */
const EDGE = { left: 0, right: 1, bottom: 2, top: 3, sides: 4, ends: 5 } as const;

const EDGES = [
  { value: EDGE.left, label: "Left" },
  { value: EDGE.right, label: "Right" },
  { value: EDGE.bottom, label: "Bottom" },
  { value: EDGE.top, label: "Top" },
];

/** What holds the cup or the plate. Persisted, as above. */
const FIXING = { none: 0, press: 1, wood: 2 } as const;

const PLATE_DEPTH = 13;
const PIN_DEPTH = 10;

/** How many hinges a door this tall takes, mm, read off the chart on Blum's page 76. */
export function hingesFor(height: number): number {
  if (height <= 940) return 2;
  if (height <= 1675) return 3;
  return height <= 2235 ? 4 : 5;
}

/** A place `along` an edge and `inset` from it, on a part `w` x `h` with its corner at 0,0. */
function onEdge(edge: number, along: number, inset: number, w: number, h: number): Pt {
  if (edge === EDGE.left) return { x: inset, y: along };
  if (edge === EDGE.right) return { x: w - inset, y: along };
  return { x: along, y: edge === EDGE.bottom ? inset : h - inset };
}

export function cabinetHoles(s: Sketch, use: number): Handle[] {
  s.laidFromCorner = true;
  const mm = { unit: "len", min: 0.1 } as const;
  const looked = { ...mm, fromTable: true } as const;
  const w = s.param("partWidth", s.stock.width || 400, { ...mm, fromPart: true });
  const h = s.param("partHeight", s.stock.height || 700, { ...mm, fromPart: true });
  const upright = h >= w;

  /** Every circle drawn, to tell whether any two run into each other. */
  const drawn: { at: Pt; r: number }[] = [];
  const circle = (key: string, at: Pt, d: number): Handle => {
    s.key(key);
    drawn.push({ at, r: d / 2 });
    return s.circle(at, d / 2);
  };
  const cut = (name: string, targets: Handle[], d: number, depth: number): void => {
    s.suggestOp({
      name: `Hardware Holes — ${name}`,
      kind: "pocket",
      targets,
      depth: -depth,
      drillDiameter: d,
      ...bitFor(d),
    });
  };
  const first = (length: number): number =>
    s.param("fromStart", Math.min(100, length / 5), {
      ...looked,
      label: "First one, from the bottom or left",
    });

  const out: Handle[] = [];
  let deepest: number;

  if (use === CABINET_USE.pins) {
    const edge = s.param("pinEdge", upright ? EDGE.sides : EDGE.ends, {
      choices: [
        { value: EDGE.sides, label: "Left and right" },
        { value: EDGE.ends, label: "Bottom and top" },
        ...EDGES,
      ],
      label: "Rows along",
    });
    const pin = s.param("pin", 1, {
      choices: [
        { value: 1, label: "5 mm" },
        { value: 2, label: "1/4 in" },
      ],
      label: "Shelf pin",
    });
    const d = s.param("holeDiameter", pin === 2 ? MM_PER_INCH / 4 : 5, {
      ...looked,
      min: 0.5,
      label: "Hole Ø",
    });
    deepest = s.param("holeDepth", PIN_DEPTH, { ...looked, label: "Hole depth" });
    const inset = s.param("pinFromEdge", 37, { ...mm, label: "Edge to the row" });
    const edges =
      edge === EDGE.sides
        ? [EDGE.left, EDGE.right]
        : edge === EDGE.ends
          ? [EDGE.bottom, EDGE.top]
          : [edge];
    const length = edges[0] <= EDGE.right ? h : w;
    const from = first(length);
    const step = s.param("pinSpacing", 32, { ...mm, min: 1, label: "Hole to hole" });
    // As many as leave the far end as clear as the near one.
    const room = Math.floor((length - 2 * from) / step + 1e-6) + 1;
    const count = s.param("pinCount", Math.min(100, Math.max(1, room)), {
      int: true,
      min: 1,
      max: 100,
      label: "Holes in a row",
      fromTable: true,
    });
    for (const e of edges) {
      for (let i = 0; i < count; i++) {
        out.push(circle(`pin-${e}-${i}`, onEdge(e, from + i * step, inset, w, h), d));
      }
    }
    cut("Shelf pins", [...out], d, deepest);
    s.note("Pins differ: measure how far yours goes in, and type that as the depth.", {
      key: "pinDepth",
    });
  } else {
    const edge = s.param("hingeEdge", upright ? EDGE.left : EDGE.bottom, {
      choices: EDGES,
      label: "Hinges along",
    });
    const [length, across] = edge <= EDGE.right ? [h, w] : [w, h];
    const count = s.param("hingeCount", hingesFor(length), {
      int: true,
      min: 1,
      max: 10,
      label: "Hinges",
      fromTable: true,
    });
    const from = first(length);
    const step =
      count > 1
        ? s.param("hingeSpacing", Math.max(1, (length - 2 * from) / (count - 1)), {
            ...looked,
            min: 1,
            label: "Hinge to hinge",
          })
        : 0;
    const hinges = Array.from({ length: count }, (_, i) => from + i * step);
    /** Two holes for each hinge, `apart` along the edge and `inset` from it. */
    const pairs = (key: string, inset: number, apart: number, d: number): Handle[] =>
      hinges.flatMap((at, i) => [
        circle(`${key}-${i}-a`, onEdge(edge, at - apart / 2, inset, w, h), d),
        circle(`${key}-${i}-b`, onEdge(edge, at + apart / 2, inset, w, h), d),
      ]);

    if (use === CABINET_USE.cups) {
      const d = s.param("cupDiameter", 35, { ...mm, min: 5, label: "Cup Ø" });
      deepest = s.param("cupDepth", 13, { ...mm, label: "Cup depth" });
      const inset = s.param("cupFromEdge", 5, { ...mm, min: 0, label: "Edge to the cup" }) + d / 2;
      const fixing = s.param("cupFixing", FIXING.press, {
        choices: [
          { value: FIXING.press, label: "Press-in, 8 mm holes" },
          { value: FIXING.wood, label: "Wood screws, 2.5 mm pilot holes" },
          { value: FIXING.none, label: "None" },
        ],
        label: "Fixing holes",
      });
      const cups = hinges.map((at, i) => circle(`cup-${i}`, onEdge(edge, at, inset, w, h), d));
      cut("Hinge cups", cups, d, deepest);
      out.push(...cups);
      if (fixing !== FIXING.none) {
        const fd = s.param("fixingDiameter", fixing === FIXING.press ? 8 : 2.5, {
          ...looked,
          min: 0.5,
          label: "Fixing hole Ø",
        });
        const apart = s.param("fixingApart", 45, { ...mm, label: "Fixing holes apart" });
        const behind = s.param("fixingBehind", 9.5, {
          ...mm,
          min: 0,
          label: "Fixing holes behind the cup's centre",
        });
        const holes = pairs("cupfix", inset + behind, apart, fd);
        // As deep as the cup: Blum's machine bores the three with bits of one length.
        cut("Hinge fixing holes", holes, fd, deepest);
        out.push(...holes);
      }
      s.note(
        "Cut the door with its back up. These are Blum's sizes, and hinges differ: check your hinge's sheet, above all for how far the cup is from the edge.",
        { key: "hingeCup" },
      );
      if (count > 1 && step * (count - 1) <= across) {
        s.note("The top and bottom hinges should be further apart than the door is wide.", {
          key: "hingesTooClose",
        });
      }
    } else {
      const inset = s.param("plateFromEdge", 37, { ...mm, label: "Front edge to the plate" });
      const fixing = s.param("plateFixing", FIXING.press, {
        choices: [
          { value: FIXING.press, label: "System screws, 5 mm holes" },
          { value: FIXING.wood, label: "Wood screws, 2.5 mm pilot holes" },
        ],
        label: "Plate held by",
      });
      const d = s.param("holeDiameter", fixing === FIXING.press ? 5 : 2.5, {
        ...looked,
        min: 0.5,
        label: "Hole Ø",
      });
      deepest = s.param("holeDepth", PLATE_DEPTH, { ...looked, label: "Hole depth" });
      const apart = s.param("plateApart", 32, { ...mm, label: "Plate's holes apart" });
      const holes = pairs("plate", inset, apart, d);
      cut("Hinge plates", holes, d, deepest);
      out.push(...holes);
      s.note(
        "Give the side the same Hinge to hinge as its door. If the door starts higher or lower than the side, the first one differs by that much. For a door set inside the cabinet, add its thickness to the distance from the front edge.",
        { key: "hingePlate" },
      );
    }
  }

  if (s.stock.thickness > 0 && deepest >= s.stock.thickness - 1e-6) {
    s.note("At this depth the holes come out the other side of the board.", { key: "holesComeOut" });
  }
  const touch = drawn.some((a, i) =>
    drawn.some((b, j) => j > i && Math.hypot(a.at.x - b.at.x, a.at.y - b.at.y) <= a.r + b.r),
  );
  if (touch) {
    s.note("The holes run into each other: space them wider apart.", { key: "holesOverlap" });
  }
  return out;
}
