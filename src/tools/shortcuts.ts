/**
 * The tool registry — **one** row per tool, holding every fact the app needs
 * about it: how to construct it, its palette group, its single-key shortcut,
 * its display name, its status-bar hint, and whether it offers Type to Draw.
 *
 * This used to be three parallel `Record`s keyed by the same tool ids, plus a
 * fourth hand-written copy of all of it in the help dialog. That is the defect
 * class this repo keeps hitting — one fact written down several times with
 * nothing making the copies agree — and it had already gone wrong: the help
 * advertised typed input for tools that had none (Circle, Rotate) while saying
 * nothing about the three that had it, and the hints for Rect, Arc, Slot,
 * Fillet, Chamfer and Polygon never mentioned typing either.
 *
 * `create` is what finished the job. Until it existed this table described
 * tools that app.ts registered from a *separate* list of `new XTool()` calls,
 * and `test/toolReference.test.ts` "guarded" the pair by comparing this table
 * against a third hand-written array in the test file. A copy checked against
 * a copy: nothing imported app.ts, so a 21st tool registered there alone had
 * no shortcut, no hint and no help entry, and the guard written to catch
 * exactly that said nothing. Now app.ts builds its tools from `createTools()`.
 *
 * What that does and does not buy, measured by mutating each case rather than
 * asserted:
 *
 *  - A row without a constructor is a **compile error** — `create` is required.
 *  - A row whose `create` builds some other tool compiles fine, and
 *    `test/toolReference.test.ts` fails on the id mismatch.
 *  - Registering a tool that has no row is **not** a compile error. Nothing
 *    stops `[...createTools(), new FooTool()]` type-checking. What stops it in
 *    practice is that there is no longer a list in app.ts to absent-mindedly
 *    append to — you would have to build a second one on purpose — and
 *    `e2e/tool-palette-order.e2e.ts` fails when you do, because the extra
 *    button shows up in the rendered strip.
 *
 * Branding the return type would close that last hole, but `ToolManager` is the
 * tool framework and would then only accept a list from this one data module;
 * the escape hatch its own tests would need is the same hatch app.ts could use.
 * The rendered-strip check is the honest guard for that path.
 *
 * Keep this table in **palette order**: `ToolManager` preserves insertion
 * order and `ToolPalette` renders straight from it, so the order of these rows
 * is the order the user sees down the left edge. `e2e/tool-palette-order.e2e.ts`
 * pins that end to end.
 *
 * So: add a tool here and everywhere describes it. The keyboard handler, the
 * palette buttons and tooltips, the `?` overlay and the F1 help all read this
 * table, and `test/toolReference.test.ts` checks each row against the tool its
 * own `create` builds.
 */

import { t } from "../i18n";
import { ArcTool } from "./arcTool";
import { BezierTool } from "./bezierTool";
import { ChamferTool } from "./chamferTool";
import { CircleTool } from "./circleTool";
import { DimensionTool } from "./dimensionTool";
import { EllipseTool } from "./ellipseTool";
import { ExtendTool } from "./extendTool";
import { FilletTool } from "./filletTool";
import { FingerJointTool } from "./fingerJointTool";
import { LineTool } from "./lineTool";
import { MeasureTool } from "./measureTool";
import { MirrorTool } from "./mirrorTool";
import { OffsetTool } from "./offsetTool";
import { PenTool } from "./penTool";
import { PointTool } from "./pointTool";
import { PolygonTool } from "./polygonTool";
import { PolylineTool } from "./polylineTool";
import { RectTool } from "./rectTool";
import { RotateTool } from "./rotateTool";
import { ScaleTool } from "./scaleTool";
import { SelectTool } from "./selectTool";
import { SlotTool } from "./slotTool";
import { SplineTool } from "./splineTool";
import { TextTool } from "./textTool";
import type { Tool } from "./tool";
import { TrimTool } from "./trimTool";

/**
 * Which band of the palette a tool sits in. These were three comments in
 * app.ts's registration array — the only place tool categories were written
 * down — and the palette drew its dividers from a *separate* hand-written set
 * of ids in toolPalette.ts. The two had already drifted: the comments filed
 * Text under drawing while the divider put it below the line, in with
 * dimension and modify. One record now, and the dividers derive from it.
 */
export type ToolGroup = "select" | "drawing" | "dimension" | "modify";

export interface ToolReference {
  /**
   * Build the tool. Every tool's constructor is zero-argument — they take a
   * `ToolContext` per call rather than having one injected — so this needs no
   * parameters.
   *
   * Required, and that is the whole point: a row cannot describe a tool it
   * cannot build, and app.ts cannot register a tool that has no row.
   */
  create(): Tool;
  /** Which palette band the tool belongs to; the dividers derive from this. */
  group: ToolGroup;
  /** Single-key shortcut, lowercase. Absent for tools with no binding. */
  key?: string;
  /** Display name. Must equal the Tool class's own `label` — guarded. */
  label: string;
  /**
   * One-line status-bar hint: what to click next and the modifiers worth
   * knowing. Deliberately static (no per-state machinery) and honest — each
   * line matches the tool's actual first-interaction flow. Keep them SHORT:
   * the status bar carries cursor, zoom, notify, hint and the snap toggles on
   * one row, and a long hint plus a refusal message wraps it to two lines.
   */
  hint: string;
  /**
   * Whether the tool offers **Type to Draw** — the floating field that opens
   * mid-gesture so an exact value can be typed instead of clicking the next
   * point. The keyboard twin of drag-to-draw (dragDraw.ts).
   *
   * `test/typeToDraw.test.ts` drives every tool flagged here and fails if its
   * field does not actually open, so this cannot become a claim again.
   */
  typeToDraw?: boolean;
}

export const TOOLS: Record<string, ToolReference> = {
  select: {
    create: () => new SelectTool(),
    group: "select",
    key: "v",
    label: "Select",
    hint: "Drag to move · Shift+drag to select a box · ? lists all shortcuts",
  },
  line: {
    create: () => new LineTool(),
    group: "drawing",
    key: "l",
    label: "Line",
    hint: "Click start then end, or drag · Shift = ortho · type for an exact length/angle",
    typeToDraw: true,
  },
  rect: {
    create: () => new RectTool(),
    group: "drawing",
    key: "r",
    label: "Rectangle",
    hint: "Click two corners, or drag · Alt = from centre · type for an exact W×H",
    typeToDraw: true,
  },
  circle: {
    create: () => new CircleTool(),
    group: "drawing",
    key: "c",
    label: "Circle",
    hint: "Click the centre then a point on it, or drag out · type for an exact diameter",
    typeToDraw: true,
  },
  // Key "w": "e" is Extend and "l" is Line. AutoCAD abbreviates ELLIPSE to EL,
  // a two-key chord this palette has no notion of.
  ellipse: {
    create: () => new EllipseTool(),
    group: "drawing",
    key: "w",
    label: "Ellipse",
    hint: "Click the centre then drag out both axes, or type two diameters",
    typeToDraw: true,
  },
  arc: {
    create: () => new ArcTool(),
    group: "drawing",
    key: "a",
    label: "Arc",
    hint: "Click centre → start → end · Tab flips direction · type for an exact arc length",
    typeToDraw: true,
  },
  slot: {
    create: () => new SlotTool(),
    group: "drawing",
    key: "u",
    label: "Slot",
    hint: "Click the two slot centres, then drag or type the width",
    typeToDraw: true,
  },
  polyline: {
    create: () => new PolylineTool(),
    group: "drawing",
    key: "p",
    label: "Polyline",
    hint: "Click vertices, or type a length/angle for each · Enter finishes · click the start to close",
    typeToDraw: true,
  },
  polygon: {
    create: () => new PolygonTool(),
    group: "drawing",
    key: "n",
    label: "Polygon",
    hint: "Click the centre then a vertex, or drag out · type the sides and diameter",
    typeToDraw: true,
  },
  bezier: {
    create: () => new BezierTool(),
    group: "drawing",
    key: "b",
    label: "Bezier",
    hint: "Click start and end — or type the chord — then the two curve handles",
    typeToDraw: true,
  },
  // Sits straight after Bezier: one cubic, then the chain of them. Key "h" for
  // want of a mnemonic — Illustrator and Inkscape both bind the pen to "p",
  // which is Polyline here, and "b" is the single Bezier. h/j/k/y are what is
  // left once the palette, "x" (construction) and "z" (zoom to selection) have
  // taken theirs.
  pen: {
    create: () => new PenTool(),
    group: "drawing",
    key: "h",
    label: "Pen",
    hint: "Click for a corner, drag for a smooth curve (Shift = 45°, Alt = break) · Alt-click a node to convert it · click the first node to close · Enter finishes",
    typeToDraw: true,
  },
  // Straight after Pen, because the pair is the point: Pen shapes a curve with
  // handles, Spline computes one through the points you give it. Key "j" for
  // want of anything better â "s" is Scale, and j/k/y are all that is left.
  spline: {
    create: () => new SplineTool(),
    group: "drawing",
    key: "j",
    label: "Spline",
    hint: "Click the points the curve must pass through · type exact X/Y · Enter finishes",
    typeToDraw: true,
  },
  // Key "g": every other letter the palette wants is taken, "p" is Polyline and
  // "x" is the construction toggle. AutoCAD's own command is POINT, which has
  // no single-key default either.
  point: {
    create: () => new PointTool(),
    group: "drawing",
    key: "g",
    label: "Point",
    hint: "Click to drop a reference point · snaps and constrains like any other · type an exact X/Y",
    typeToDraw: true,
  },
  // No key: "x" is the construction-geometry toggle (Fusion convention, see
  // App.onKeyDown) and intercepts it first. Pick a free key if Text needs one.
  text: {
    create: () => new TextTool(),
    group: "drawing",
    label: "Text",
    hint: "Click where to place the text, then type it and set the font in the dialog",
  },
  dimension: {
    create: () => new DimensionTool(),
    group: "dimension",
    key: "d",
    label: "Dimension",
    hint: "Click anywhere on two objects (or a circle), then place the dimension",
  },
  measure: {
    create: () => new MeasureTool(),
    group: "dimension",
    key: "i",
    label: "Measure",
    hint: "Click two points to measure",
  },
  offset: {
    create: () => new OffsetTool(),
    group: "modify",
    key: "o",
    label: "Offset",
    // Shift is advertised here as well as in the mid-gesture hint, so it is
    // discoverable BEFORE the pick — the same way Fillet's whole-shape Shift is.
    hint: "Click an entity, then the side · type an exact distance · Shift = the whole chain",
    typeToDraw: true,
  },
  fillet: {
    create: () => new FilletTool(),
    group: "modify",
    key: "f",
    label: "Fillet",
    // "corner" rather than "two lines that meet": a rectangle corner is one of
    // the three things this works on, and on a rectangle it sets an editable
    // radius rather than cutting the shape up.
    hint: "Click a corner to round it · drag or type the radius · Shift = every corner of the shape",
    typeToDraw: true,
  },
  // No key: "c" is Circle. Chamfer lives on the toolbar and the context menu.
  chamfer: {
    create: () => new ChamferTool(),
    group: "modify",
    label: "Chamfer",
    hint: "Click a corner to bevel it · drag or type the distance",
    typeToDraw: true,
  },
  trim: {
    create: () => new TrimTool(),
    group: "modify",
    key: "t",
    label: "Trim",
    hint: "Click the segment you want removed",
  },
  extend: {
    create: () => new ExtendTool(),
    group: "modify",
    key: "e",
    label: "Extend",
    hint: "Click near an entity's end to extend it to the next boundary",
  },
  mirror: {
    create: () => new MirrorTool(),
    group: "modify",
    key: "m",
    label: "Mirror",
    hint: "Select objects first · click two points to define the mirror axis",
  },
  rotate: {
    create: () => new RotateTool(),
    group: "modify",
    key: "q",
    label: "Rotate",
    hint: "Select objects first, then drag to rotate them",
  },
  scale: {
    create: () => new ScaleTool(),
    group: "modify",
    key: "s",
    label: "Scale",
    hint: "Select objects first, then drag to scale them",
  },
  // No key: every letter worth having is taken. Vectric's Finger Joint is a
  // toolbar button too. Last in Modify: it edits two shapes' edges at once.
  fingerJoint: {
    create: () => new FingerJointTool(),
    group: "modify",
    label: "Finger Joint",
    hint: "Click an edge for the fingers, then the edge it joins for the slots · Shift+click selects more · right-click for Swap, Bake…",
  },
};

/**
 * One instance of every tool, in table order — the app's registration list.
 *
 * app.ts passes this straight to `ToolManager`, which keeps insertion order,
 * which `ToolPalette` renders. So this function's order is the palette's order.
 */
export function createTools(): Tool[] {
  return Object.values(TOOLS).map((t) => t.create());
}

/**
 * Tool ids that END a group — the palette draws a divider after each.
 *
 * Derived, not written out. The hand-written version was
 * `new Set(["select", "bezier"])`, which names a boundary by whichever tool
 * happens to sit last in it, so reordering the table moves the divider
 * somewhere else without touching a line of that file. There is no divider
 * after the final group.
 */
export const TOOL_GROUP_ENDS: ReadonlySet<string> = new Set(
  Object.entries(TOOLS)
    .filter(([, t], i, all) => i < all.length - 1 && all[i + 1][1].group !== t.group)
    .map(([id]) => id),
);

/**
 * Tools that share one palette slot. The slot shows the member used last (the
 * first one until then); resting the mouse on it, a small corner mark, or a long
 * press opens the rest.
 * The first member is the default, and it is the one a test or a newcomer finds
 * first. Each group sits inside one `group` of the table, so the dividers still
 * fall between groups. test/flyoutGroups.test.ts holds both facts.
 */
export const FLYOUT_GROUPS: readonly (readonly string[])[] = [
  ["line", "polyline", "bezier", "pen", "spline"],
  ["rect", "slot", "polygon"],
  ["circle", "ellipse", "arc"],
  ["dimension", "measure"],
  ["fillet", "chamfer"],
  ["trim", "extend"],
  ["mirror", "rotate", "scale"],
];

/** Single-key shortcuts as key → tool id, for the keyboard handler. */
export const TOOL_SHORTCUTS: Record<string, string> = Object.fromEntries(
  Object.entries(TOOLS)
    .filter(([, t]) => t.key)
    .map(([id, t]) => [t.key as string, id]),
);

/** Status-bar hint per tool id. */
export const TOOL_HINTS: Record<string, string> = Object.fromEntries(
  Object.entries(TOOLS).map(([id, t]) => [id, t.hint]),
);

/** Status-bar hint per tool id (localized when available). */
export function getToolHint(id: string): string {
  try {
    const key = `toolHints.${id}` as any;
    const localized = t(key);
    if (localized && localized !== key) return localized;
  } catch {
    // fallback
  }
  return TOOLS[id]?.hint ?? "";
}

/** Tool ids that offer Type to Draw. */
export const TYPE_TO_DRAW_TOOLS: readonly string[] = Object.entries(TOOLS)
  .filter(([, t]) => t.typeToDraw)
  .map(([id]) => id);

/** The uppercase shortcut key for a tool id, or undefined if it has none. */
export function shortcutForTool(id: string): string | undefined {
  return TOOLS[id]?.key?.toUpperCase();
}

/**
 * Rows for the F1 help's tool table and the `?` overlay: `[KEY, Name, What it does]`,
 * keyed tools first in table order. Generated rather than written out, because
 * the hand-written copy is what drifted.
 */
export function toolReferenceRows(): [string, string, string][] {
  return Object.entries(TOOLS)
    .filter(([, t]) => t.key)
    .map(([, t]) => [(t.key as string).toUpperCase(), `${t.label} Tool`, t.hint]);
}
