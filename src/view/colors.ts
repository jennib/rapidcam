/**
 * Central canvas palette. The values below are compile-time defaults; at runtime
 * `syncColorsFromTheme()` overwrites the entries that mirror a CSS custom property
 * with the resolved token value, making the CSS theme the single source of truth
 * (see themeTokens.ts). The literals here double as safe fallbacks for non-browser
 * contexts (unit tests, headless render) where CSS vars can't be read.
 */
import { readToken } from "./themeTokens";

export const COLORS = {
  background: "#1e1f24",
  gridMinor: "#2a2c33",
  gridMajor: "#363942",
  axisX: "#7a4a4a", // reddish for X=0
  axisY: "#4a7a55", // greenish for Y=0
  gridLabel: "#8b909c",

  workArea: "#202832",
  workAreaBorder: "#4a6075",
  // The material blank when it's positioned inside a larger work area (doc.stockRect):
  // a lighter fill + brighter border so the stock reads as distinct from the work area.
  stock: "#2c3644",
  stockBorder: "#6f8fb0",
  // Geometry on a fixture (workholding) layer — a hazard amber, drawn dashed, so a
  // clamp reads as a keep-out and never as a cut path.
  fixture: "#d98634",

  entity: "#cdd2da",
  entityConstruction: "#8b909c",
  entityHover: "#ffffff",
  entitySelected: "#f97316",
  entityConflict: "#e05a5a",
  entityPatternStale: "#c8982a",
  patternMaster: "#4ccdc9",
  // Under-defined geometry — the SolidWorks convention: geometry that can still
  // move (free DOF) is blue; once fully constrained it reverts to its layer
  // colour.
  entityUnderDefined: "#4a90e2",

  // Transient tool/ghost previews (draw-tool rubber-banding, the generator
  // dialog's live ghost). VIOLET, deliberately off the blue used for
  // under-defined geometry so a ghost never reads as a real under-defined shape.
  preview: "#a06bff",
  previewPoint: "#ffd24a",
  // The live value beside the cursor (Measure, Offset, Fillet...). It sits on
  // whatever is drawn there, wood included, so it is white on a solid plate.
  previewText: "#ffffff",
  previewTextBg: "#14151a",

  // Compare With (two-version diff). Green/red follow the added/removed
  // convention every diff tool shares; amber is a class AutoCAD's DWG Compare
  // does not have, because a text compare cannot tell a modified object from a
  // deleted one plus a new one — an id-keyed compare can, and that is worth
  // saying. The before-state of a changed entity is drawn in `diffRemoved`
  // (dashed), NOT a second amber: two ambers a shade apart proved unreadable on
  // the canvas — see scripts/diff-legibility-probe.e2e.ts.
  diffAdded: "#3fb950",
  diffRemoved: "#e05a5a",
  diffChanged: "#d29922",
  /** Geometry that is the same in both files: pushed back so the changes carry. */
  diffUnchanged: "#6b7280",
  /** The revision cloud around a change too small to see at the current zoom. */
  diffMarker: "#f0b429",

  snapMarker: "#ffd24a",
  selectionRect: "rgba(74,163,255,0.12)",
  selectionRectBorder: "#4aa3ff",

  selectedPoint: "#f97316",
  selectedPointRing: "#ffffff",

  constraintBadgeBg: "#3a3320",
  constraintBadgeBorder: "#caa24a",
  constraintGlyph: "#ffd98a",

  dimension: "#4ccdc9",
  dimensionText: "#d6f7f5",
  dimensionTextRef: "#9fb6b5",

  // A part's name and grain arrow: about the drawing, and not part of it.
  partNote: "#8b909c",

  // Where a cut goes into the part beside it (view/cutMarks.ts).
  cutInto: "#ff5d5d",
  cutIntoFill: "rgba(255,93,93,0.38)",

  toolpathHighlight: "#f59e42",
  regionFill: "rgba(245,158,66,0.22)",
  regionFillHover: "rgba(245,158,66,0.42)",

  // Rotary (4th-axis) wrap hint — the degree ruler, quarter-turn guides and seam
  // edges drawn over a mill-rotary canvas. A magenta deliberately unused
  // elsewhere, so a wrap guide never reads as geometry, a dimension or a ghost.
  rotaryWrap: "#cf7fb8",
  rotaryWrapGuide: "rgba(207,127,184,0.22)",

  // Smart alignment hints (dynamic alignment guides during move/scale)
  alignmentGuide: "#f43f5e",
};

/**
 * Canvas-palette keys that are exact duplicates of a CSS custom property.
 * These are kept in sync from the CSS theme at runtime; the defaults above must
 * equal the token's value so behavior is identical before the first sync.
 */
export const TOKEN_MIRRORS: Partial<Record<keyof typeof COLORS, string>> = {
  background: "--bg",
  gridLabel: "--canvas-dim",
  partNote: "--canvas-dim",
  entityConstruction: "--canvas-dim",
  selectionRectBorder: "--accent",
  toolpathHighlight: "--tp-color",
  cutInto: "--danger",
  constraintGlyph: "--constraint-glyph",
  dimension: "--dimension",
};

/**
 * Copy resolved CSS token values into COLORS. Call once after the stylesheet is
 * applied (app boot). No-op for tokens that don't resolve (keeps the default).
 */
export function syncColorsFromTheme(): void {
  const palette = COLORS as Record<string, string>;
  for (const [key, cssVar] of Object.entries(TOKEN_MIRRORS)) {
    const v = readToken(cssVar);
    if (v) palette[key] = v;
  }
}
