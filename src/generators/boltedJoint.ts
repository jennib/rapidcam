/**
 * Bolted joint: two boards at a right angle that come apart again. Tabs on the
 * upright go through slots in the base and hold it in place; between the tabs a
 * bolt comes up through the base into a slot in the upright, where a nut waits.
 *
 * The slot is a T, cut right through the board from its joint edge:
 *
 *        |   |          the end of the bolt, with room past it
 *     +--+   +--+
 *     |   nut   |       as wide as the nut across its flats, which keep it from turning
 *     +--+   +--+
 *        |   |          the wood the nut pulls on
 *     ---+   +---       the upright's edge, which stands on the base
 *
 * The nut goes in from the face of the board, so two of its corners point at the
 * two faces, and on a thin board they stand out of them. That does no harm.
 *
 * Everything the bolt decides follows from its length: the nut sits so that the
 * bolt comes PAST_NUT out of it. What is left between nut and edge is the wood
 * that holds, and a bolt too short to leave enough is said.
 *
 * test/boltedJoint.test.ts puts the two boards, the bolts and the nuts together.
 */

import { SAME_SIZE_MM } from "../model/entities";
import { bitUpTo, SCREWS } from "./hardware";
import type { Generator } from "./index";
import type { Handle, Pt } from "./sketch";

/** Between the boards as drawn: room for two cuts of a 1/4" bit (placeOnStock's PART_GAP). */
const GAP = 14;

/** How far the bolt comes through its nut, and how much further the slot runs, mm. */
const PAST_NUT = 2;
const PAST_BOLT = 2;

/** Wood that has to be left for there to be a joint at all, mm: beside a slot, and under a nut. */
const MIN_WALL = 3;
const MIN_UNDER_NUT = 1;

/** The narrowest tab worth cutting, mm. */
const MIN_TAB = 3;

/** Lengths bolts are sold in, mm. */
const LENGTHS = [8, 10, 12, 16, 20, 25, 30, 35, 40, 45, 50, 60, 70, 80, 90, 100];
const soldAs = (mm: number): number => LENGTHS.find((l) => l >= mm - 1e-6) ?? Math.ceil(mm / 10) * 10;

export const boltedJoint: Generator = {
  id: "bolted-joint",
  name: "Bolted Joint",
  description:
    "Two boards that bolt together at a right angle: tabs on one, slots and bolt holes in the other, and a slot for each nut.",
  build(s) {
    const width = s.param("width", 100, { unit: "len", min: 20, label: "Width of both boards (Y)" });
    const height = s.param("height", 80, { unit: "len", min: 20, label: "Height of the upright (Z)" });
    const length = s.param("length", 80, { unit: "len", min: 20, label: "Length of the base (X)" });
    const t = s.param("thickness", 12, { unit: "len", min: 1, label: "Material thickness" });
    const fromEnd = s.param("fromEnd", t, {
      unit: "len",
      min: 2,
      max: Math.max(2, length - t - 2),
      label: "From the base's end to the upright",
      fromTable: true,
    });
    const value = s.param("screw", 5, {
      choices: SCREWS.map((k) => ({ value: k.value, label: k.label })),
      label: "Bolt",
    });
    const screw = SCREWS.find((k) => k.value === value)!;
    const bolts = s.param("boltCount", 1, { int: true, min: 1, max: 20, label: "How many bolts" });
    const looked = { unit: "len", fromTable: true } as const;
    const boltLength = s.param("boltLength", soldAs(t + 2 * value + screw.nutThickness + PAST_NUT), {
      ...looked,
      min: 4,
      label: "Bolt length, under the head",
    });
    // A tab at each end and one between every two bolts, all the same distance apart.
    const cell = width / (2 * bolts + 1);
    const nutW = s.param("nutWidth", screw.nut, { ...looked, min: 1, label: "Nut, across its flats" });
    const nutT = s.param("nutThickness", screw.nutThickness, { ...looked, min: 0.5, label: "Nut thickness" });
    const hole = s.param("holeDiameter", screw.hole, { ...looked, min: 0.5, label: "Bolt hole Ø" });
    // The total room a tab gets in its slot, and a nut in its own (model/featureUpgrade.ts).
    const clearance = s.param("jointClearance", 0, { unit: "len", min: 0, label: "Joint clearance" });

    const channel = hole;
    const nutSlot = { across: Math.max(nutW, channel) + clearance, along: nutT + clearance };
    const widestTab = Math.min(cell - 2 * MIN_WALL, 2 * cell - nutSlot.across - 2 * MIN_WALL);
    const tab = s.param("tabWidth", Math.max(MIN_TAB, Math.round(cell * 0.6)), {
      ...looked,
      min: MIN_TAB,
      max: Math.max(MIN_TAB, widestTab),
      label: "Tab width",
    });

    /** From the upright's edge to the near side of the nut, and to the end of the slot. */
    const underNut = boltLength - t - nutT - PAST_NUT;
    const slotEnd = boltLength - t + PAST_BOLT;
    const fits =
      widestTab >= MIN_TAB && underNut >= MIN_UNDER_NUT && slotEnd + MIN_WALL <= height - t;
    const short = underNut < value;
    const enough = soldAs(t + value + nutT + PAST_NUT);
    // Would that bolt do, with the boards as they are?
    const longerHelps = widestTab >= MIN_TAB && enough + PAST_BOLT + MIN_WALL <= height;
    if (short) {
      const need = s.len(enough);
      s.note(`This bolt is too short to leave the nut enough wood to pull on. Use one of ${need} or longer.`, {
        key: "boltShort",
        params: { need },
      });
    }
    if (!fits)
      s.note("There is no room for the joint in boards this size, so it is left out.", { key: "jointNoRoom" });
    const sizes = { board: s.len(t), need: s.len(enough) };
    if (!fits && short && longerHelps) s.problem("joint-bolt-left-out", sizes);
    else if (!fits) s.problem("joint-left-out");
    else if (short && longerHelps) s.problem("joint-bolt-short", sizes);
    else if (short) s.problem("joint-nut-weak", { board: s.len(t) });
    const endWall = fromEnd - clearance / 2;
    if (fits && endWall < t / 2)
      s.note(`Only ${s.len(endWall)} of wood is left between the slots and the end of the base: it can break out.`, {
        key: "jointEndWall",
        params: { wall: s.len(endWall) },
      });
    if (fits)
      s.note(
        `The nut slots are ${s.len(nutSlot.along)} across: on a router, use a bit no wider than that. Try a nut in scrap first.`,
        { key: "nutSlot", params: { slot: s.len(nutSlot.along) } },
      );

    /** Middles of the tabs and of the bolts, across the boards. */
    const tabsAt = Array.from({ length: bolts + 1 }, (_, i) => cell * (2 * i + 0.5));
    const boltsAt = Array.from({ length: bolts }, (_, i) => cell * (2 * i + 1.5));

    // The upright, on its tabs: their ends at y 0, the edge that stands on the base at y t.
    const edge: Pt[] = [{ x: 0, y: fits ? t : 0 }];
    if (fits) {
      tabsAt.forEach((x, i) => {
        const [a, b] = [x - tab / 2, x + tab / 2];
        edge.push({ x: a, y: t }, { x: a, y: 0 }, { x: b, y: 0 }, { x: b, y: t });
        if (i === bolts) return;
        const m = boltsAt[i];
        const [c, n] = [channel / 2, nutSlot.across / 2];
        const [y0, y1, y2] = [t + underNut, t + underNut + nutSlot.along, t + slotEnd];
        // A nut no wider than its bolt hole (sizes of the user's own) needs no T.
        const arms = n - c > 1e-6;
        edge.push({ x: m - c, y: t });
        if (arms) edge.push({ x: m - c, y: y0 }, { x: m - n, y: y0 }, { x: m - n, y: y1 }, { x: m - c, y: y1 });
        edge.push({ x: m - c, y: y2 }, { x: m + c, y: y2 });
        if (arms) edge.push({ x: m + c, y: y1 }, { x: m + n, y: y1 }, { x: m + n, y: y0 }, { x: m + c, y: y0 });
        edge.push({ x: m + c, y: t });
      });
    }
    edge.push({ x: width, y: fits ? t : 0 }, { x: width, y: height }, { x: 0, y: height });
    s.key("upright");
    const upright = s.polyline(edge, { closed: true });

    const x0 = width + GAP;
    const box = (key: string, x: number, y: number, w: number, h: number): Handle => {
      s.key(key);
      return s.polyline(
        [
          { x: x0 + x, y },
          { x: x0 + x + w, y },
          { x: x0 + x + w, y: y + h },
          { x: x0 + x, y: y + h },
        ],
        { closed: true },
      );
    };
    const base = box("base", 0, 0, length, width);
    // Round the corner in one line, as wood is laid in a joint: up the upright and
    // along the base. Across a tab, it would snap off.
    upright.entity.grain = height > width + SAME_SIZE_MM ? "length" : "width";
    base.entity.grain = length > width - SAME_SIZE_MM ? "length" : "width";

    const slots = !fits
      ? []
      : tabsAt.map((y, i) =>
          box(`slot-${i}`, fromEnd - clearance / 2, y - (tab + clearance) / 2, t + clearance, tab + clearance),
        );
    const holes = !fits
      ? []
      : boltsAt.map((y, i) => {
          s.key(`bolt-${i}`);
          return s.circle({ x: x0 + fromEnd + t / 2, y }, hole / 2);
        });

    // One bit for all of it: the one that gets into the narrowest of the slots.
    const bit = fits ? bitUpTo(Math.min(nutSlot.along, t + clearance, (hole - 0.02) / 1.1)) : {};
    if (fits) {
      s.suggestOp({
        name: "Bolted joint — Bolt holes",
        kind: "profile-inside",
        targets: holes,
        depth: "through",
        drillDiameter: hole,
        ...bit,
      });
      s.suggestOp({
        name: "Bolted joint — Slots",
        kind: "profile-inside",
        targets: slots,
        depth: "through",
        cornerStyle: "dogbone",
        ...bit,
      });
    }
    s.suggestOp({
      name: "Bolted joint — Profile (outside)",
      kind: "profile-outside",
      targets: [upright, base],
      depth: "through",
      cornerStyle: "dogbone",
      ...bit,
    });

    return [upright, base, ...slots, ...holes];
  },
};
