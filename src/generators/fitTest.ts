/**
 * Fit Test Coupon: the one cut a maker makes to find their Joint clearance.
 *
 * No clearance is a standard. It depends on the board, the bit and the machine,
 * and the advice everywhere is to cut a test (Carbide 3D, V1 Engineering and
 * fab-lab write-ups all step a row of slots by a few hundredths of a mm). This
 * is that test, drawn from the project's own board:
 *
 *  - a PLATE with a row of closed slots, each `board + gap` wide, the gap
 *    stepping up from the first slot. A clipped corner marks the first, so the
 *    order reads without labels;
 *  - a KEY, a plain rectangle of the same board.
 *
 * The key goes into a slot edge first, so what crosses the slot is the board's
 * own thickness. That makes the reading exactly the figure every generated joint
 * takes: slot minus the part that goes into it (model/featureUpgrade.ts), the
 * same thing a dado or a groove is. A finger joint has a cut part on both sides,
 * so a bit that cuts wide loosens it twice where it loosens the coupon once;
 * that difference is the machine's, and one project figure cannot hold both.
 *
 * Why the slots are closed pockets and the key a plain board face: a through
 * OUTSIDE profile gets hold-down tabs (generators/suggestOps.ts), spaced evenly
 * with no idea which faces are being tested, and a tab's nub on a slot wall or
 * a key's side would read as a tight fit. Pockets get no tabs, and a tab on the
 * key's cut edge touches nothing the slot measures. Nothing tested can carry a
 * nub.
 *
 * No engraved numbers: a label needs a fine bit, a tool change on the very
 * first cut, and today every suggested toolpath gets the same default tool. The
 * dialog lists the gaps in order from the clipped corner instead.
 */

import { formatLength } from "../core/units";
import type { Generator } from "./index";
import type { Handle, Pt } from "./sketch";

/** Smallest length of key edge that goes into a slot (mm). */
const MIN_KEY_EDGE = 20;
/** Slot length beyond the key's edge: room for a ½" bit's rounded corners at both ends. */
const SLOT_EXTRA = 16;
/** Space between the plate and the key (mm): wider than any bit that would cut them. */
const PART_GAP = 15;

function rectPts(x: number, y: number, w: number, h: number): Pt[] {
  return [
    { x, y },
    { x: x + w, y },
    { x: x + w, y: y + h },
    { x, y: y + h },
  ];
}

/**
 * Decimals that show every gap exactly in `unit`, so the number read off the
 * dialog is the number cut: 0.025 mm steps need three places, not two.
 */
export function decimalsFor(gapsMm: readonly number[], unit: "mm" | "in"): number {
  const base = unit === "in" ? 3 : 2;
  for (let d = base; d < base + 3; d++) {
    const exact = gapsMm.every((g) => {
      const v = (unit === "in" ? g / 25.4 : g) * 10 ** d;
      return Math.abs(v - Math.round(v)) < 1e-6;
    });
    if (exact) return d;
  }
  return base + 2;
}

export const fitTest: Generator = {
  id: "fit-test",
  name: "Fit Test Coupon",
  description:
    "A plate of slots that step up in width and a key from the same board: the first slot the key fits gives your Joint clearance.",
  build(s) {
    const inch = s.displayUnit === "in";
    const t = s.param("thickness", 6, { unit: "len", min: 1, label: "Material thickness" });
    const first = s.param("firstGap", 0, { unit: "len", min: 0, max: 5, label: "First slot's clearance" });
    // 0.002" in an inch project, so every gap is a round number there too.
    const step = s.param("step", inch ? 0.0508 : 0.05, {
      unit: "len",
      min: 0.005,
      max: 2,
      label: "Step between slots",
    });
    const n = s.param("slots", 7, { int: true, min: 2, max: 12, label: "Slots" });

    const gaps = Array.from({ length: n }, (_, i) => first + i * step);
    // The key's edge must be longer than the widest slot is wide, so there is
    // only one way into a slot: edge first, the board's thickness across it.
    const keyEdge = Math.max(MIN_KEY_EDGE, Math.ceil(t + gaps[n - 1] + 5));
    const keyLength = 2 * keyEdge;
    const slotLength = keyEdge + SLOT_EXTRA;
    // Walls between slots and the rim round them: as thick as the board, and
    // never thinner than 6 mm, so a thin sheet's coupon still holds together.
    const wall = Math.max(6, t);

    const slots: Pt[][] = [];
    let x = wall;
    for (const g of gaps) {
      slots.push(rectPts(x, wall, t + g, slotLength));
      x += t + g + wall;
    }
    const plateW = x;
    const plateH = slotLength + 2 * wall;
    // The clipped corner sits by the first slot. A chamfer as deep as the rim
    // leaves wall/√2 of rim between it and the slot's corner.
    const clip = wall;
    const plate: Pt[] = [
      { x: 0, y: 0 },
      { x: plateW, y: 0 },
      { x: plateW, y: plateH },
      { x: clip, y: plateH },
      { x: 0, y: plateH - clip },
    ];

    s.key("plate");
    const plateHandle = s.polyline(plate, { closed: true });
    const slotHandles: Handle[] = slots.map((pts, i) => {
      s.key(`slot-${i + 1}`);
      return s.polyline(pts, { closed: true });
    });
    s.key("key");
    const key = s.polyline(rectPts(0, -PART_GAP - keyEdge, keyLength, keyEdge), { closed: true });

    // One bit for the whole coupon, as the finger box's grooves choose it: half
    // the board, at most 6 mm, so it fits the tightest slot with room to clear.
    const bit = Math.min(6, t / 2);
    // From the user's library, the bit has to fit the tightest slot. Both
    // toolpaths state the same limit so both are given the same tool.
    const widest = t + first - 0.01;
    s.suggestOp({
      name: "Fit test slots — Pocket",
      kind: "pocket",
      targets: slotHandles,
      depth: "through",
      toolDiameter: bit,
      maxToolDiameter: widest,
    });
    s.suggestOp({
      name: "Fit test plate and key — Profile (outside)",
      kind: "profile-outside",
      targets: [plateHandle, key],
      depth: "through",
      toolDiameter: bit,
      maxToolDiameter: widest,
    });

    const unit = inch ? "in" : "mm";
    const d = decimalsFor(gaps, unit);
    const list = `${gaps.map((g) => formatLength(g, unit, d)).join(", ")} ${unit}`;
    s.note(`From the clipped corner, the slots are wider than the board by ${list}.`, {
      key: "fitTestSlots",
      params: { list },
    });
    s.note(
      "Cut it with the bit you cut joints with. Push the key's edge into each slot from the clipped corner: the first one it goes into by hand, without forcing, is your Joint clearance. Set it in Project Settings.",
      { key: "fitTestHowTo" },
    );

    return [plateHandle, ...slotHandles, key];
  },
};
