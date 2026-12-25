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
 * changed: a motor's screws move out from the shaft (see `placeOnPart.ts`). The
 * cabinet's holes are measured from the part's edges instead: `cabinetHoles.ts`.
 */

import { CABINET_USE, cabinetHoles, isCabinetUse } from "./cabinetHoles";
import { bitFor, HARDWARE, hardwareHole, SCREWS } from "./hardware";
import { holePlaces } from "./holeLayout";
import type { Generator } from "./index";
import type { Handle, Sketch } from "./sketch";

/** What the holes are for, with `CABINET_USE`. Persisted: append, never renumber. */
const USE = { own: 0, screw: 1, sunkScrew: 2, insert: 3, teeNut: 4 } as const;

/** Hole, recess and recess depth for the use chosen, asked for in that order. */
function sizes(s: Sketch, use: number): { hole: number; recess: number; recessDepth: number } {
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
    s.problem("recess-left-out", { recess: s.len(recess), hole: s.len(hole) });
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
    "Holes for screws, inserts, tee nuts, cabinet hinges and shelf pins, on the part you have selected.",
  placement: "part",
  build(s) {
    const use = s.param("holeUse", USE.screw, {
      choices: [
        { value: USE.screw, label: "A screw to pass through" },
        { value: USE.sunkScrew, label: "A screw with its head sunk in" },
        { value: USE.insert, label: "A screw-in insert" },
        { value: USE.teeNut, label: "A tee nut" },
        { value: CABINET_USE.cups, label: "Hinge cups, in a door" },
        { value: CABINET_USE.plates, label: "Hinge plates, in a cabinet side" },
        { value: CABINET_USE.pins, label: "Shelf pins" },
        { value: USE.own, label: "My own size" },
      ],
      label: "Holes are for",
    });
    if (isCabinetUse(use)) return cabinetHoles(s, use);
    const { hole, recess, recessDepth } = sizes(s, use);

    const places = holePlaces(s, Math.max(hole, recess));

    const holes: Handle[] = [];
    const recesses: Handle[] = [];
    for (const at of places) {
      s.key(`hole-${at.key}`);
      holes.push(s.circle(at, hole / 2));
      if (recess > 0) {
        s.layer("Counterbores", "#3b82f6");
        s.key(`recess-${at.key}`);
        recesses.push(s.circle(at, recess / 2));
        s.layer();
      }
    }

    // One bit for both: what has room in the hole has room in the recess.
    const bit = bitFor(hole);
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
