import { normalizeRcam, type RcamFile } from "./fileio";
import { isLaser, isRotary, type MachineKind } from "../model/document";

export type ExampleProcess = "cnc" | "laser";
export type ExampleStock = "flat" | "rotary";

export interface ExampleKindInfo {
  machineKind: MachineKind;
  isLaser: boolean;
  isRotary: boolean;
  process: ExampleProcess;
  stock: ExampleStock;
  /** Concise badge label for cards, e.g. "Flat CNC", "Rotary CNC", "Flat Laser", "Rotary Laser" */
  label: string;
  /** CSS class modifier for badge styling */
  badgeClass: string;
}

const KIND_METADATA: Record<
  MachineKind,
  { process: ExampleProcess; stock: ExampleStock; label: string; badgeClass: string }
> = {
  mill: {
    process: "cnc",
    stock: "flat",
    label: "Flat CNC",
    badgeClass: "welcome-badge--cnc-flat",
  },
  "mill-rotary": {
    process: "cnc",
    stock: "rotary",
    label: "Rotary CNC",
    badgeClass: "welcome-badge--cnc-rotary",
  },
  laser: {
    process: "laser",
    stock: "flat",
    label: "Flat Laser",
    badgeClass: "welcome-badge--laser-flat",
  },
  "laser-rotary": {
    process: "laser",
    stock: "rotary",
    label: "Rotary Laser",
    badgeClass: "welcome-badge--laser-rotary",
  },
};

export function getExampleKind(file: RcamFile): ExampleKindInfo {
  const rawKind = file.machineKind as MachineKind | undefined;
  const machineKind: MachineKind = rawKind && rawKind in KIND_METADATA ? rawKind : "mill";
  const meta = KIND_METADATA[machineKind] ?? KIND_METADATA.mill;
  return {
    machineKind,
    isLaser: isLaser(machineKind),
    isRotary: isRotary(machineKind),
    ...meta,
  };
}

export interface ExampleEntry {
  filename?: string;
  name: string;
  file: RcamFile;
  kind: ExampleKindInfo;
  /** One-line blurb shown on the welcome screen's example cards. */
  description?: string;
  /** Marked card is promoted to a full-width "Featured" slot. */
  featured?: boolean;
}

/**
 * Bundled example projects. Every `.rcam` in the repo's top-level `examples/`
 * folder is inlined at build time as a raw string, so examples ship with the
 * app and load with no network request.
 */
const modules = import.meta.glob("../../examples/*.rcam", {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

/**
 * Curated learning order (the tier progression documented in examples/README.md).
 * Listed files appear in this order; any others sort after them, alphabetically.
 * Keyed on filename so renaming the display `name` doesn't reshuffle the list.
 */
export const ORDER = [
  "keychain-tag.rcam", // Tier 1 — first contact
  "mounting-plate.rcam",
  "bracket.rcam", // Tier 2 — constraints / variables / patterns
  "bolt-circle.rcam",
  "parametric-box.rcam",
  "block-hole-pattern.rcam",
  "rcam-logo.rcam", // Bonus — the RapidCAM mark, where examples/README.md puts it
  "mounting-plate-cam.rcam", // Tier 3 — full CAM pipeline
  "enclosure-lid.rcam",
  "round-bar-center-finder.rcam",
  "clamped-toolplate.rcam",
  "nested-sheet.rcam",
  "flip-spacer-block.rcam",
  "box-joint-tab-slot.rcam",
  "vcarve-sign.rcam",
  "inlay-coaster.rcam",
  "relief-medallion.rcam",
  "surfaced-sign-blank.rcam",
  "laser-coaster.rcam", // Tier 4 — other machine kinds
  "round-bar-center-finder-laser.rcam",
  "fold-tray.rcam",
  "rotary-spiral-dowel.rcam",
  "tumbler-wrap.rcam",
];

/** The example promoted to the welcome screen's full-width "Featured" slot. */
const FEATURED_FILE = "keychain-tag.rcam";

/**
 * One-line blurbs for the example cards, keyed on filename. Kept short on
 * purpose: the full "what it shows" prose lives in examples/README.md, and the
 * welcome screen only needs a scannable hook.
 */
const DESCRIPTIONS: Record<string, string> = {
  "keychain-tag.rcam": "The smallest complete part: a tag body, a keyring hole, and editable text.",
  "mounting-plate.rcam": "A fully-constrained 120 × 80 mm plate with four Ø8 corner holes.",
  "bracket.rcam": "An L-profile driven to Fully constrained with H/V constraints.",
  "bolt-circle.rcam": "A 6-hole bolt flange driven by variables and a circular pattern.",
  "parametric-box.rcam": "Three flat-pack panels resized together by four variables and a binding.",
  "rcam-logo.rcam": "The RapidCAM mark as a sketch: beziers, construction geometry, constraints.",
  "mounting-plate-cam.rcam": "The mounting plate with ready-to-run drill and profile toolpaths.",
  // NOT "adaptive" — this file clears with `offset`, and saying otherwise named a
  // strategy it does not use while also conflating two that are alternatives.
  // `clamped-toolplate.rcam` is where adaptive actually lives.
  "enclosure-lid.rcam":
    "A pocketed lid: the pocket is named by its boundary loops and survives reflow.",
  "clamped-toolplate.rcam":
    "A plate held by generated clamps, with a deep pocket cleared adaptively.",
  "nested-sheet.rcam": "Six parts nested on one sheet: holes first, tabbed outlines last.",
  "flip-spacer-block.rcam":
    "Machined on both faces: two setups, two programs, located by dowel pins.",
  "block-hole-pattern.rcam":
    "One block definition placed four times — edit it once, all four follow.",
  "box-joint-tab-slot.rcam": "A box-joint panel with interlocking tabs and slots.",
  "vcarve-sign.rcam": "A carved wooden sign with V-carve lettering and a chamfered edge.",
  "inlay-coaster.rcam": "A V-carve inlay: one toolpath posts the pocket and its matching plug.",
  "relief-medallion.rcam": "A 3-D relief carved from a height map, roughed then finished.",
  "laser-coaster.rcam": "A laser drink coaster with engraves and a kerf-compensated cut.",
  "round-bar-center-finder.rcam":
    "A corner plate with lips and a bisector slot that finds a round bar's center.",
  "round-bar-center-finder-laser.rcam":
    "The same center finder cut on a laser: slot first, then both outlines.",
  "surfaced-sign-blank.rcam": "A rough board skimmed flat, then a sign blank cut from it.",
  "fold-tray.rcam": "A laser tray net: scored fold lines, then a cut-through outline.",
  "rotary-spiral-dowel.rcam": "A Ø30 × 150 mm dowel on a rotary 4th axis with helical flutes.",
  "tumbler-wrap.rcam": "A Ø80 × 120 mm tumbler on a rotary laser, fill-engraved around.",
};

let cache: ExampleEntry[] | null = null;

export function getExamples(): ExampleEntry[] {
  if (cache) return cache;
  const items: { entry: ExampleEntry; base: string }[] = [];
  for (const [path, raw] of Object.entries(modules)) {
    try {
      const file = normalizeRcam(JSON.parse(raw));
      const base = path.split("/").pop()!;
      const fallback = base.replace(/\.rcam$/i, "");
      items.push({
        entry: {
          filename: base,
          name: file.name || fallback,
          file,
          kind: getExampleKind(file),
          description: DESCRIPTIONS[base],
          featured: base === FEATURED_FILE,
        },
        base,
      });
    } catch {
      // Skip a malformed example rather than breaking the menu.
    }
  }
  items.sort((a, b) => {
    const ia = ORDER.indexOf(a.base);
    const ib = ORDER.indexOf(b.base);
    if (ia !== -1 && ib !== -1) return ia - ib; // both curated → tier order
    if (ia !== -1) return -1; // curated before un-curated
    if (ib !== -1) return 1;
    return a.entry.name.localeCompare(b.entry.name); // neither → alphabetical
  });
  cache = items.map((i) => i.entry);
  return cache;
}
