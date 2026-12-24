/**
 * Hardware Holes: the hole a screw, an insert or a tee nut needs, on a part that
 * is already drawn, with the toolpaths that cut it.
 *
 * Sized by what goes in it, as Fusion's Hole is, because nobody remembers that an
 * M5 screw passes through 5.5 and its head sinks into 9.75. Every size it fills
 * in can be typed over.
 *
 * A sunk head is two circles and two ordinary toolpaths: a pocket for the recess,
 * then the hole, starting at the recess's floor so it does not cut air. There is
 * no counterbore toolpath type, and none is needed: both circles stay on the
 * drawing, to dimension and to pick.
 *
 * Drawn about its middle, which is what stays put when a size or the spacing is
 * changed: a motor's screws move out from the shaft (see `placeOnPart.ts`).
 */

import { HARDWARE, hardwareHole, SCREWS } from "./hardware";
import type { Generator } from "./index";
import type { Handle, Sketch } from "./sketch";

/** What the holes are for. Persisted: append, never renumber. */
const USE = { own: 0, screw: 1, sunkScrew: 2, insert: 3, teeNut: 4 } as const;

/** Persisted, as above. */
const LAYOUT = { one: 0, rowX: 1, rowY: 2, grid: 3 } as const;

/** End mills people have, widest first, mm. Nothing here is wider than an ordinary cut needs. */
const BITS = [6, 5, 4, 3.175, 3, 2.5, 2, 1.5, 1];

/**
 * The widest bit with room to go round inside a hole `d` across. Pre-flight calls
 * it a tight fit when the middle of the bit has less than a tenth of the bit's
 * width to move in.
 */
const roomiest = (d: number): number => (d - 0.02) / 1.1;

/** Hole, recess and recess depth for the use chosen, asked for in that order. */
function sizes(s: Sketch): { hole: number; recess: number; recessDepth: number } {
  const use = s.param("holeUse", USE.screw, {
    choices: [
      { value: USE.screw, label: "A screw to pass through" },
      { value: USE.sunkScrew, label: "A screw with its head sunk in" },
      { value: USE.insert, label: "A screw-in insert" },
      { value: USE.teeNut, label: "A tee nut" },
      { value: USE.own, label: "My own size" },
    ],
    label: "Holes are for",
  });
  let hole = 6;
  let recess = 0;
  let recessDepth = 4;
  if (use === USE.screw || use === USE.sunkScrew) {
    const value = s.param("screw", 5, {
      choices: SCREWS.map((k) => ({ value: k.value, label: k.label })),
      label: "Screw",
    });
    const screw = SCREWS.find((k) => k.value === value)!;
    hole = screw.hole;
    if (use === USE.sunkScrew) {
      recess = screw.recess;
      recessDepth = screw.head;
      s.note("The recess fits a socket head cap screw. Other heads differ: measure yours.", {
        key: "screwHead",
      });
    }
  } else if (use !== USE.own) {
    const kind = use === USE.insert ? "insert" : "tee-nut";
    const list = HARDWARE.filter((h) => h.kind === kind);
    const value = s.param(use === USE.insert ? "insert" : "teeNut", use === USE.insert ? 2 : 7, {
      choices: list.map((h) => ({ value: h.value, label: h.label })),
      label: use === USE.insert ? "Insert" : "Tee nut",
    });
    hole = hardwareHole(value)!;
    s.note("Makers differ: check the packet, and type the hole it asks for if that is another.", {
      key: "hardwarePacket",
    });
  }
  hole = s.param("holeDiameter", hole, { unit: "len", min: 0.5, label: "Hole Ø", fromTable: true });
  // A plain screw is the one choice that says there is no recess.
  if (use === USE.screw) return { hole, recess: 0, recessDepth: 0 };
  recess = s.param("recessDiameter", recess, {
    unit: "len",
    min: 0,
    label: "Recess Ø (0 = none)",
    fromTable: true,
  });
  if (recess <= 0) return { hole, recess: 0, recessDepth: 0 };
  recessDepth = s.param("recessDepth", recessDepth, {
    unit: "len",
    min: 0.1,
    label: "Recess depth",
    fromTable: true,
  });
  if (recess <= hole) {
    s.note("The recess is no wider than the hole, so it is left out.", { key: "recessTooNarrow" });
    return { hole, recess: 0, recessDepth: 0 };
  }
  if (s.stock.thickness > 0 && recessDepth >= s.stock.thickness - 1e-6) {
    s.note("The recess goes right through the board, so the head has nothing to pull on.", {
      key: "recessThrough",
    });
  }
  return { hole, recess, recessDepth };
}

export const hardwareHoles: Generator = {
  id: "hardware-holes",
  name: "Hardware Holes",
  description:
    "Holes for screws, inserts and tee nuts, one or a pattern of them, on the part you have selected.",
  placement: "part",
  build(s) {
    const { hole, recess, recessDepth } = sizes(s);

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

    const across = Math.max(hole, recess);
    if ((wide && dx <= across) || (deep && dy <= across)) {
      s.note("The holes run into each other: space them wider apart.", { key: "holesOverlap" });
    }

    const holes: Handle[] = [];
    const recesses: Handle[] = [];
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const at = { x: (c - (cols - 1) / 2) * dx, y: (r - (rows - 1) / 2) * dy };
        s.key(`hole-${r}-${c}`);
        holes.push(s.circle(at, hole / 2));
        if (recess > 0) {
          s.layer("Counterbores", "#3b82f6");
          s.key(`recess-${r}-${c}`);
          recesses.push(s.circle(at, recess / 2));
          s.layer();
        }
      }
    }

    // One bit for both: what has room in the hole has room in the recess.
    const max = roomiest(hole);
    const bit = { toolDiameter: BITS.find((d) => d <= max) ?? max, maxToolDiameter: max };
    if (recesses.length > 0) {
      s.suggestOp({
        name: "Hardware Holes — Recesses",
        kind: "pocket",
        targets: recesses,
        depth: -recessDepth,
        ...bit,
      });
    }
    s.suggestOp({
      name: "Hardware Holes — Holes",
      kind: "profile-inside",
      targets: holes,
      depth: "through",
      ...(recesses.length > 0 ? { startDepth: -recessDepth } : {}),
      drillDiameter: hole,
      ...bit,
    });

    return [...holes, ...recesses];
  },
};
