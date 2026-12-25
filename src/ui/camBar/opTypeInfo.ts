/**
 * What each toolpath type IS — one table, read by everything that names a type.
 *
 * Before this existed the same set of names was written out three times: the
 * dropdown's labels in `opDialog.ts`, `autoName`'s prefix chain, and the
 * `AUTO_NAME_RE` that has to match what `autoName` produces. Adding `face` in
 * f2aa2e0 updated one of them, so a facing op arrived called **"Drill 1"**.
 * That is this codebase's signature defect — one fact written twice with nothing
 * making the copies agree — so a fourth copy for the picker was not an option.
 *
 * ## Keyed by combo, so the set cannot drift
 *
 * The table was an ARRAY, guarded by a hand-written `ALL_COMBOS: OpCombo[]` in
 * the test. That guard could not see the mutation it existed for: an array is
 * never required to be exhaustive, so a new `OpCombo` member left both lists
 * short and every test green.
 *
 * Worse, the compiler half-covered it. `DRAW` in opTypeDiagram.ts is a
 * `Record<OpCombo, …>` and `isValidFor` is a default-less switch, so a new
 * member DID redden the typecheck — in two places, neither of them this file.
 * Whoever added an op type got a to-do list, satisfied it, and shipped a type
 * with no name, no label and no blurb. Partial compile coverage is worse than
 * none: none prompts a manual checklist, partial simulates a complete one. That
 * is how the five faults in the add-an-op-type post-mortem reached the running
 * app past a green typecheck AND a green suite.
 *
 * So the rows are an object keyed by combo, checked with
 * `satisfies Record<OpCombo, OpTypeBody>`. Measured, by mutating each direction
 * and watching it fail:
 *
 * - a new `OpCombo` with no row → TS2741 here, alongside the diagram and the
 *   switch, so the compiler's list is now complete;
 * - a row keyed off the union → TS2353;
 * - a DELETED row → TS2741. This is the one that used to typecheck clean, and
 *   the one the old guard passed through: editing the table and `ALL_COMBOS`
 *   the same way — the natural mistake — left the whole file green.
 * - a row whose `combo` contradicts its key → TS2353, because `combo` is no
 *   longer authorable. It is injected from the key by {@link OP_TYPES}, so the
 *   disagreement is inexpressible rather than merely tested.
 *
 * ORDER is the one fact none of that carries: swapping two rows still compiles,
 * and must, because sequence is a judgement about the dropdown rather than a
 * property of the set. `test/opTypeInfo.test.ts` pins it for both machine
 * kinds, and that pin is deliberately order-only — see its note before adding
 * anything about length or totality to it.
 *
 * ## The blurbs are claims about the generator
 *
 * `blurb` and `pairsWith` are shown to someone deciding what to cut, so every
 * sentence here has to be true of `cam/gcode.ts` as it actually is. The in-app
 * help once confidently documented `Math.*` functions and keybindings that had
 * never existed (4889763), which is what a description written from intent
 * rather than from the code looks like a year later. `test/opTypeInfo.test.ts`
 * pins the claims that are mechanically checkable; the rest were read off the
 * emitter and are cited below where it isn't obvious.
 */

import type { OpCombo } from "../camBarHelpers";
import { t } from "../../i18n";

export type MachineKindFor = "mill" | "laser" | "tufting";

/**
 * Everything a row states about an op type. `combo` is NOT here: it is the
 * table key, injected when the rows are read, so a row cannot disagree with the
 * key it is filed under.
 *
 * New fields go HERE, not on {@link OpTypeInfo} — `OpTypeInfo extends` this, so
 * a field added in one place cannot go missing from the other across the two
 * key-type casts below.
 */
export interface OpTypeBody {
  /**
   * Short name for auto-generated op names ("Pocket 2"). Kept SEPARATE from
   * `label` because it ends up in saved documents — `AUTO_NAME_RE` is how the
   * dialog decides a name is still an untouched default, so renaming one of
   * these silently orphans every op named under the old spelling.
   */
  name: string;
  /** Heading in the picker and the dropdown. */
  label: string;
  /** Heading when the document is a laser, where the same op is spoken of differently. */
  laserLabel?: string;
  /**
   * The blurb to show on a beam machine, where the shared one would describe a
   * machine the user does not have. Same split as `laserLabel`, which existed
   * without it — so "Cut (outside)" was captioned "…with the tool on the
   * outside of the line" in a dialog whose only fields are Power, Passes, Kerf
   * and Air assist. Omit it when the shared wording is already true of both.
   */
  laserBlurb?: string;
  /** One sentence: what this toolpath does to the material. */
  blurb: string;
  /** Set only when the op does NOT stand alone — the thing that has to accompany it. */
  pairsWith?: string;
  /** Which machine kinds offer it, in the order they should be listed. */
  machines: readonly MachineKindFor[];
}

/** A row as everything else reads it: its body, plus the combo it is filed under. */
export interface OpTypeInfo extends OpTypeBody {
  combo: OpCombo;
}

/**
 * Every op type, in dropdown/picker order. Mill order matches the list this
 * replaced, so the dropdown a user knows does not reshuffle under them.
 */
const TABLE = {
  "profile-outside": {
    name: "Profile (outside)",
    label: "Profile (outside / left)",
    laserLabel: "Cut (outside)",
    blurb:
      "Cuts around a shape with the tool on the outside of the line, so the part keeps the size you drew. On an open line it cuts along the line's left side, looking the way it was drawn.",
    laserBlurb:
      "Cuts around a shape with the beam just outside the line, so the part keeps the size you drew.",
    machines: ["mill", "laser"],
  },
  "profile-inside": {
    name: "Profile (inside)",
    label: "Profile (inside / right)",
    laserLabel: "Cut (inside)",
    blurb:
      "Cuts around a shape with the tool on the inside of the line — for a hole or opening that has to keep its size. On an open line it cuts along the line's right side, looking the way it was drawn.",
    laserBlurb:
      "Cuts around a shape with the beam just inside the line — for a hole or opening that has to keep its size.",
    machines: ["mill", "laser"],
  },
  // gcode.ts profileOnLineGcode: no offset; open lines cut back and forth,
  // closed ones through profilePolygon so tabs work. No leads, no finish lap.
  "profile-on": {
    name: "Profile (on the line)",
    label: "Profile (on the line)",
    blurb:
      "Runs the tool along a line you drew, centred on it, so the cut is as wide as the tool. Works on open lines as well as closed shapes.",
    machines: ["mill"],
  },
  pocket: {
    name: "Pocket",
    label: "Pocket (interior clear)",
    blurb: "Clears out everything inside a closed shape, down to depth, in stepped passes.",
    machines: ["mill"],
  },
  chamfer: {
    name: "Chamfer",
    label: "Chamfer (V-bevel edge)",
    // gcode.ts refuses this op with a NOTE when toolType !== "v-bit".
    blurb: "Runs a V-bit along an edge to break the corner with a bevel. Needs a V-bit.",
    machines: ["mill"],
  },
  vcarve: {
    name: "V-Carve",
    label: "V-Carve (text/shape)",
    blurb:
      "Carves a shape with a V-bit so the groove widens where the shape is wide and comes to a point where it narrows — the sign-lettering look. Needs a V-bit.",
    machines: ["mill"],
  },
  inlay: {
    name: "Inlay",
    label: "V-Carve Inlay (two boards)",
    // The male is the complement of the pocket: same design, field cleared, plug
    // mirrored so it flips and seats — with a glue gap the user can feel.
    blurb:
      "V-carves a design into one board as a pocket and a mirrored plug into a second board, so the plug flips and seats in the pocket with a glue gap. Needs a V-bit.",
    machines: ["mill"],
  },
  engrave: {
    name: "Engrave",
    label: "Engrave",
    laserLabel: "Engrave (centreline)",
    blurb:
      "Traces a line at a fixed depth — and, on a laser, engraves a raster image by modulating power per dot.",
    laserBlurb:
      "Runs the beam along a line at low power to mark it — or engraves a raster image by modulating power per dot.",
    machines: ["mill", "laser"],
  },
  relief: {
    name: "3-D Relief",
    label: "3-D Relief (image or model)",
    // One job, two stages: it writes a relief-rough pass and an engrave finish on
    // the same image, sharing one depth/invert/tone-curve model.
    blurb:
      "Carves a greyscale image or an imported 3-D model as a 3-D surface: a roughing pass clears the bulk with a coarse flat tool, then a finish pass cuts the surface — a ball-nose to follow curves, or a flat end mill to cut vertical walls square. Two tools, one job.",
    machines: ["mill"],
  },
  drill: {
    name: "Drill",
    label: "Drill",
    // isValidFor() accepts only CircleEntity for drill.
    blurb: "Plunges a hole at the centre of each selected circle. Can peck to clear chips.",
    machines: ["mill"],
  },
  face: {
    name: "Facing",
    label: "Facing (skim a surface flat)",
    // The blank and the bed give their own extent (isValidFor() returns false
    // for every entity); a drawn area is picked by clicking inside it.
    blurb:
      "Skims a surface flat: the top of the blank, the spoilboard, or just the area inside a shape you draw, to bring a high spot down level with the rest. The blank and the spoilboard need no geometry selected.",
    machines: ["mill"],
  },
  // cam/threadOp.ts: every circle is a hole made earlier; nothing here makes one.
  thread: {
    name: "Thread",
    label: "Thread (inside, for a screw)",
    blurb:
      "Cuts a screw thread in the wall of a hole, with a thread mill going round and up. Pick the hole's circle, and make the hole first with Drill or Profile (inside).",
    machines: ["mill"],
  },
  // cam/dragKnife.ts: holder offset forward by the blade offset, a swivel about
  // every corner sharper than the tolerance angle, spindle never started.
  "drag-knife": {
    name: "Drag Knife",
    label: "Drag knife (vinyl, card, leather)",
    blurb:
      "Cuts thin sheet with a swivel drag knife held in the spindle, which stays off. The holder is offset so the blade's trailing tip follows your lines, and it swivels at sharp corners so they come out sharp.",
    machines: ["mill"],
  },
  score: {
    name: "Score / Fold",
    label: "Score / Fold (low power)",
    blurb: "A low-power pass that scores a fold line into the material without cutting through.",
    machines: ["laser"],
  },
  // Fill first: a rug is mostly filled shapes, and a list is read top down.
  "tuft-fill": {
    name: "Tuft Fill",
    label: "Tuft fill (solid area)",
    // tuftgcode.ts planTuftOps: the outline first unless tuftOutline === false,
    // then rows tuftRowSpacing apart, even-odd so counters stay empty.
    blurb:
      "Fills each closed shape with rows of yarn, after tufting its outline. Holes — the middle of an O — stay empty.",
    machines: ["tufting"],
  },
  "tuft-line": {
    name: "Tuft Line",
    label: "Tuft line (follow a line)",
    blurb: "Tufts one row of yarn along each line — an outline, a stroke, a border.",
    machines: ["tufting"],
  },
} satisfies Record<OpCombo, OpTypeBody>;

/**
 * The keys of `TABLE`, which the `satisfies` above pins to exactly `OpCombo` —
 * a missing, extra or misspelled member would not have compiled. So this cast,
 * and the one on `OP_TYPE_BY_COMBO` below, only restate a key type the compiler
 * has already checked: `Object.keys` widens to `string[]` and `fromEntries`
 * widens to an index signature, and neither can be narrowed without one.
 *
 * That is the whole difference from the `as Record<OpCombo, OpTypeInfo>` these
 * replaced. That one sat on a HAND-WRITTEN array, so it was load-bearing: it
 * asserted totality nothing had established, and a deleted row typechecked
 * clean. These sit on a literal the compiler has already proved total.
 *
 * The order is the order the rows are written above: every combo is a
 * non-integer string, and for those JS defines own-key order as insertion
 * order. That is what makes the table's layout the dropdown's layout, with no
 * second list to keep in step.
 */
const COMBOS = Object.keys(TABLE) as OpCombo[];

/** Every op type as the rest of the app reads it, in dropdown/picker order. */
export const OP_TYPES: readonly OpTypeInfo[] = COMBOS.map((combo) => ({
  combo,
  ...TABLE[combo],
}));

/** Lookup by combo. Total over `OpCombo` because `TABLE` is. */
export const OP_TYPE_BY_COMBO = Object.fromEntries(OP_TYPES.map((t) => [t.combo, t])) as Readonly<
  Record<OpCombo, OpTypeInfo>
>;

/** The types a document of this machine kind offers, in listing order. */
export function opTypesFor(kind: MachineKindFor): readonly OpTypeInfo[] {
  return OP_TYPES.filter((t) => t.machines.includes(kind));
}

/** The heading to show for `info` on this machine kind. */
export function labelFor(info: OpTypeInfo, kind: MachineKindFor): string {
  if (kind === "laser" && info.laserLabel) {
    const key = `opType.${info.combo}.laserLabel`;
    const tr = t(key);
    return tr !== key ? tr : info.laserLabel;
  }
  const key = `opType.${info.combo}.label`;
  const tr = t(key);
  return tr !== key ? tr : info.label;
}

/** The caption to show for `info` on this machine kind. */
export function blurbFor(info: OpTypeInfo, kind: MachineKindFor): string {
  if (kind === "laser" && info.laserBlurb) {
    const key = `opType.${info.combo}.laserBlurb`;
    const tr = t(key);
    return tr !== key ? tr : info.laserBlurb;
  }
  const key = `opType.${info.combo}.blurb`;
  const tr = t(key);
  return tr !== key ? tr : info.blurb;
}
