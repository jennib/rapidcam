import { t } from "../i18n";
import { normalizeRcam, type RcamFile } from "./fileio";
import { isLaser, isRotary, type MachineKind } from "../model/document";

export type ExampleProcess = "cnc" | "laser" | "tufting";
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
  tufting: {
    process: "tufting",
    stock: "flat",
    label: "Tufting",
    badgeClass: "welcome-badge--tufting",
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
  "finger-joint-drawer.rcam",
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
  "tufted-door-mat.rcam",
];

/** The example promoted to the welcome screen's full-width "Featured" slot. */
const FEATURED_FILE = "keychain-tag.rcam";

let cache: ExampleEntry[] | null = null;

export function getExamples(): ExampleEntry[] {
  if (cache) return cache;
  const items: { entry: ExampleEntry; base: string }[] = [];
  for (const [path, raw] of Object.entries(modules)) {
    try {
      const file = normalizeRcam(JSON.parse(raw));
      const base = path.split("/").pop()!;
      const fallback = base.replace(/\.rcam$/i, "");
      // The card text lives in en.ts (examples.<name>.description). Read it there, so
      // the English is written once and a translation is never out of step with it.
      const blurbKey = `examples.${fallback}.description`;
      const blurb = t(blurbKey);
      items.push({
        entry: {
          filename: base,
          name: file.name || fallback,
          file,
          kind: getExampleKind(file),
          description: blurb !== blurbKey ? blurb : undefined,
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
