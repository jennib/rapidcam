/**
 * The project's material, and the cut numbers published for it.
 *
 * Every hobby CAM app that sets feeds for you does it the same way: you say what
 * the board is, and the numbers for each bit come from a table someone tested
 * (Easel's material + bit, Carbide Create's per-material tool library, Vectric's
 * per-material tool database). This is that table, and ONLY numbers someone
 * published: the house rule (see `laserPresets.ts`) is that seeding numbers a
 * person might trust is worse than showing nothing, unless they can see where
 * the numbers came from. So every row here is one row of one published table,
 * named in {@link CUT_SOURCE}, and the UI names it wherever the numbers show.
 *
 * Source: Sienci Labs' LongMill Feeds & Speeds tables, the "Regular Speed" set
 * ("for general use cutting, generally a good starting point for trying out new
 * project materials"), measured on "the average hobby CNC setup with NEMA 23
 * motors, such as the LongMill MK2". They publish three sets; Reduced and Full
 * are not here. Read off the page on 2026-12-21.
 *
 * What is deliberately NOT here, and why:
 *  - Sienci's "pocketing" depth (about twice the slotting one). It is for a cut
 *    that engages under half the bit; this app's pockets open with a full-width
 *    pass, and a profile is a slot all the way down. The slotting depth is the
 *    one that is true of every pass.
 *  - Stepover. Theirs is 45% of the bit in every material, so a material does
 *    not change it.
 *  - V-bits, ball noses, drills, other diameters and 3+ flute bits: no row
 *    (V-bits and ball noses have rows in their tables, for carving; not yet
 *    carried over). A tool without a row keeps its own numbers, and the UI says
 *    so.
 */

import type { ToolDef } from "./types";

export const MATERIAL_IDS = ["softwood", "hardwood", "plastic", "aluminium"] as const;
export type MaterialId = (typeof MATERIAL_IDS)[number];

export function isMaterialId(v: unknown): v is MaterialId {
  return typeof v === "string" && (MATERIAL_IDS as readonly string[]).includes(v);
}

/**
 * Each group as the source names it, in English, for the headless surfaces (the
 * pre-flight message the CLI and MCP print). The app shows its own translated
 * labels (`ui/materialLabels.ts`).
 */
export const MATERIAL_NAME_EN: Record<MaterialId, string> = {
  softwood: "softwood, MDF and soft plywood",
  hardwood: "hardwood and hardwood plywood",
  plastic: "plastic (acrylic, PVC, HDPE, acetal)",
  aluminium: "aluminium 6061",
};

/** Where every number in {@link PUBLISHED_CUTS} comes from. */
export const CUT_SOURCE = {
  publisher: "Sienci Labs",
  title: "Feeds & Speeds",
  url: "https://resources.sienci.com/view/cnc-feeds-speeds/",
  set: "Regular Speed",
  machine: "an average hobby CNC with NEMA 23 motors, such as the LongMill MK2",
  read: "2026-12-21",
} as const;

/** One published row: one flat upcut end mill in one material group. */
export interface PublishedCut {
  material: MaterialId;
  /** The size the row is published for, mm (1/8" = 3.175, 1/4" = 6.35). */
  diameter: number;
  /** The published size as it is written in the table. */
  size: string;
  flutes: 1 | 2;
  feedrate: number; // mm/min
  plungeRate: number; // mm/min
  spindleSpeed: number; // rpm
  /** Sienci's "Stepdown - Slotting", mm. */
  stepdown: number;
}

const QUARTER = 6.35;
const EIGHTH = 3.175;

function row(
  material: MaterialId,
  diameter: number,
  flutes: 1 | 2,
  feedrate: number,
  plungeRate: number,
  stepdown: number,
  spindleSpeed: number,
): PublishedCut {
  return {
    material,
    diameter,
    size: diameter === QUARTER ? '1/4"' : '1/8"',
    flutes,
    feedrate,
    plungeRate,
    spindleSpeed,
    stepdown,
  };
}

/**
 * Sienci's Regular Speed rows for "1/4" / 1/8" Flat End Mill UC" (two flutes)
 * and "Single Flute Flat End Mill UC", copied as published:
 * feed and plunge mm/min, slotting stepdown mm, router rpm.
 */
export const PUBLISHED_CUTS: readonly PublishedCut[] = [
  // Soft Woods, Plywood, and MDF
  row("softwood", QUARTER, 2, 2190, 1100, 4.1, 12000),
  row("softwood", QUARTER, 1, 2160, 1080, 4.1, 17000),
  row("softwood", EIGHTH, 2, 2160, 1080, 4.1, 17000),
  row("softwood", EIGHTH, 1, 1400, 700, 6.4, 22000),
  // Hard Woods and Plywoods
  row("hardwood", QUARTER, 2, 2190, 1100, 1.9, 12000),
  row("hardwood", QUARTER, 1, 2160, 1080, 1.9, 17000),
  row("hardwood", EIGHTH, 2, 2160, 1080, 1.9, 17000),
  row("hardwood", EIGHTH, 1, 1400, 700, 3, 22000),
  // Plastics (Acrylic, PVC, HDPE, Acetal/Delrin)
  row("plastic", QUARTER, 2, 2640, 1320, 0.7, 10000),
  row("plastic", QUARTER, 1, 1830, 920, 1, 12000),
  row("plastic", EIGHTH, 2, 1830, 920, 1, 12000),
  row("plastic", EIGHTH, 1, 910, 460, 2, 12000),
  // Aluminum (6061)
  row("aluminium", QUARTER, 2, 1520, 760, 0.3, 12000),
  row("aluminium", QUARTER, 1, 1080, 540, 0.4, 17000),
  row("aluminium", EIGHTH, 2, 1080, 540, 0.3, 17000),
  row("aluminium", EIGHTH, 1, 540, 270, 0.6, 17000),
];

/**
 * How far a bit may be from a published size and still take its row: 6%.
 * Wide enough for the metric twin of each published bit (3 mm is 5.5% under
 * 1/8", 6 mm 5.5% under 1/4"), which is what a machinist would tell a metric
 * maker to use; narrow enough that nothing else is (the next sizes people own,
 * 4 mm and 5 mm, are 26% and 21% away). The UI names the published size, so a
 * 6 mm bit running 1/4" numbers says so.
 */
export const NEAREST_SIZE = 0.06;

/** The parts of a tool the lookup reads. */
export type CutterForLookup = Pick<ToolDef, "toolType" | "diameter" | "flutes">;

/**
 * The published row for `tool` in `material`, or undefined. Only a flat end
 * mill whose flute count is KNOWN to be one or two: a single-flute bit run on
 * the two-flute row takes twice the chip it was tested at, so an unknown count
 * gets nothing rather than a guess.
 */
export function publishedCutFor(
  tool: CutterForLookup,
  material: MaterialId | undefined,
): PublishedCut | undefined {
  if (!material || tool.toolType !== "end-mill") return undefined;
  if (tool.flutes !== 1 && tool.flutes !== 2) return undefined;
  let best: PublishedCut | undefined;
  let bestOff = Number.POSITIVE_INFINITY;
  for (const c of PUBLISHED_CUTS) {
    if (c.material !== material || c.flutes !== tool.flutes) continue;
    const off = Math.abs(tool.diameter - c.diameter) / c.diameter;
    if (off <= NEAREST_SIZE + 1e-9 && off < bestOff) {
      best = c;
      bestOff = off;
    }
  }
  return best;
}

/**
 * The row with the deepest pass published for `tool` in ANY material, or undefined. For
 * a job that names no material: a pass deeper than this one is deeper than the bit was
 * tested at in anything, so it can be questioned without guessing the board.
 */
export function deepestPublishedCut(tool: CutterForLookup): PublishedCut | undefined {
  let best: PublishedCut | undefined;
  for (const material of MATERIAL_IDS) {
    const cut = publishedCutFor(tool, material);
    if (cut && (!best || cut.stepdown > best.stepdown)) best = cut;
  }
  return best;
}

/**
 * True when `tool` would take a published row in `material` if only its flute
 * count were known: an end mill of a published size that has none. The one case
 * a person can fix, so the app names the cause instead of "nothing published".
 * Files and examples from before flute counts existed are full of these.
 */
export function needsFluteCount(tool: CutterForLookup, material: MaterialId | undefined): boolean {
  if (tool.flutes !== undefined) return false;
  return (
    publishedCutFor({ ...tool, flutes: 2 }, material) !== undefined ||
    publishedCutFor({ ...tool, flutes: 1 }, material) !== undefined
  );
}

/**
 * `tool` as it cuts `material`: a copy carrying the published feed, plunge,
 * spindle speed and pass depth, or `tool` itself when nothing is published for
 * it. The tool's geometry, number and safe height are its own either way.
 */
export function toolForMaterial(tool: ToolDef, material: MaterialId | undefined): ToolDef {
  const cut = publishedCutFor(tool, material);
  if (!cut) return tool;
  return {
    ...tool,
    feedrate: cut.feedrate,
    plungeRate: cut.plungeRate,
    spindleSpeed: cut.spindleSpeed,
    stepdown: cut.stepdown,
  };
}
