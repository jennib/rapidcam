/** The CAD document: canvas definition, geometry, constraints, dimensions. */

import type { Unit } from "../core/units";
import { dist, mid, type Vec2 } from "../core/vec2";

// --- origin types ------------------------------------------------------------

export type OriginX = "left" | "center" | "right";
export type OriginY = "front" | "center" | "back";
export type OriginZ = "top" | "bed";

/**
 * The kind of machine the document outputs for. Two independent axes of meaning,
 * which is why the union reads the way it does:
 *
 * - **Head** — "mill" is the 3-axis spindle path (Z plunge/retract); "laser" is a
 *   fixed-Z beam (on/off, power + passes, no Z). Other fixed-Z cutters (waterjet,
 *   plasma) would join as additional post-processors — see cam/laserposts/. Test
 *   this with {@link isLaser}, never `=== "laser"`, or the rotary laser silently
 *   falls into the mill branch.
 * - **Stock** — the "-rotary" kinds machine a *cylinder* rather than a flat blank:
 *   the canvas becomes its unrolled surface, locked to π·diameter, with the
 *   per-job cylinder in {@link RotarySettings} (`doc.rotary`). Test with
 *   {@link isRotary}.
 *
 * The two combine, so the head behaviour is unchanged by the stock: "mill-rotary"
 * behaves like "mill" everywhere except that export **wraps** the finished program
 * to A/B degrees (cam/klein.ts), and "laser-rotary" behaves like "laser"
 * everywhere *including* export — a laser rotary substitutes the wrapped axis on
 * its ordinary linear word instead of wrapping (see cam/klein.ts `rotaryOutput`).
 *
 * "tufting" is a third head on flat stock only: a tufting gun on a vertical
 * frame of cloth, with Z as needle in/out and A turning the gun to face the way
 * it travels (cam/tuftgcode.ts). It is neither a mill nor a laser, and every
 * test of the head must say what it does for one — test with {@link isTufting}.
 */
export type MachineKind = "mill" | "laser" | "mill-rotary" | "laser-rotary" | "tufting";

/** Every beam (fixed-Z, no-spindle) machine kind — flat or on the rotary. */
export function isLaser(kind: MachineKind): boolean {
  return kind === "laser" || kind === "laser-rotary";
}

/** Every machine kind whose stock is a cylinder and whose canvas is its unrolled surface. */
export function isRotary(kind: MachineKind): boolean {
  return kind === "mill-rotary" || kind === "laser-rotary";
}

/** The tufting-gun head. See {@link MachineKind}. */
export function isTufting(kind: MachineKind): boolean {
  return kind === "tufting";
}

/** The three heads, for the places that offer different things per head. */
export type MachineHead = "mill" | "laser" | "tufting";

/** Which head a machine kind drives, whatever its stock. */
export function headOf(kind: MachineKind): MachineHead {
  return isLaser(kind) ? "laser" : isTufting(kind) ? "tufting" : "mill";
}

/**
 * Every machine kind with its menu label, in picker order. The ONE list both
 * machine pickers (New Project and Machine Settings) build from, so a new kind
 * can't reach one dialog and miss the other.
 */
export const MACHINE_KINDS: readonly (readonly [MachineKind, string])[] = [
  ["mill", "CNC Mill / Router"],
  ["mill-rotary", "CNC Mill — Rotary / 4th axis"],
  ["laser", "Laser"],
  ["laser-rotary", "Laser — Rotary (cylinder)"],
  ["tufting", "Tufting gun (rug)"],
] as const;

export interface OriginDef {
  x: OriginX;
  y: OriginY;
  z: OriginZ;
}

/**
 * Optional position the spindle rapids to (at safe Z) at the end of a G-code
 * program, before M30. Coordinates are in work units (the same frame as the
 * G-code output), so `{ x: 0, y: 0 }` parks at the WCS origin. `null` = stay
 * where the last toolpath ended (only Z lifts to safe).
 */
export interface EndPosition {
  x: number;
  y: number;
}

/**
 * Double-sided machining setup. When present, operations carry a `face`
 * ("top" | "bottom", see {@link ../cam/types.CAMOperation}); the top ops are cut
 * as drawn, then the operator flips the stock and cuts the bottom ops from a
 * program whose geometry is mirrored about the flip axis so features align
 * through the part. Registration dowel holes bored at the end of the top-side
 * program let the flipped stock drop back into exact alignment.
 *
 * Mill-only. See cam/flip.ts for the generation logic.
 */
export interface FlipSettings {
  /**
   * The mirror the flip performs, matching {@link ../core/transform}'s helpers.
   * "h" = flip left ↔ right (mirror X about the stock's vertical centreline,
   * applyFlipH); "v" = flip near ↔ far (mirror Y about the horizontal
   * centreline, applyFlipV).
   */
  axis: "h" | "v";
  /**
   * How the flipped stock is realigned. "pins" bores dowel holes through the
   * stock into the spoilboard at the end of the top-side program; "none" leaves
   * it to the operator (e.g. a fixed fence/corner).
   */
  registration: "pins" | "none";
  /** Dowel-pin (hole) diameter in mm. */
  pinDiameter: number;
  /** How far past the stock bottom the pin holes bore into the spoilboard, mm. */
  pinDepth: number;
  /**
   * Registration hole centres, in world/canvas mm. For the flip to align, this
   * set must be invariant under the mirror (each pin has a mirror-image partner,
   * or sits on the flip-axis centreline). The default places two on the centreline.
   */
  pins: { x: number; y: number }[];
}

/** Rotary axis word letter. `A` rotates about machine X, `B` about machine Y. */
export type RotaryAxisWord = "A" | "B";

/**
 * Cylindrical / rotary parameters — the per-job cylinder for a rotary machine
 * (`mill-rotary` or `laser-rotary`). The *mode* is {@link MachineKind} (see
 * {@link isRotary});
 * these are the stock/wrap params it uses: one work axis stays linear (along the
 * cylinder length) and the perpendicular one is emitted as a rotary word in
 * degrees. Not compatible with `flip`. See cam/klein.ts for the generation logic
 * and the wrap math.
 */
export interface RotarySettings {
  /** Rotary axis word for the wrapped coordinate: `"A"` (about X) or `"B"` (about Y). */
  axisWord: RotaryAxisWord;
  /** Cylinder stock diameter in mm — 360° of rotation = π·diameter of surface travel. Must be > 0. */
  diameter: number;
  /** Which work axis rolls around the cylinder: `"y"` (default) or `"x"`; the other runs along the length. */
  wrapAxis: "x" | "y";
  /** Chord tolerance (mm) for flattening arcs into the wrap. Default 0.1. */
  arcTolerance?: number;
  /**
   * Where Z0 sits. `"surface"` (default): Z0 is the top of the cylinder surface —
   * the operator touches off on the stock top, cuts go negative. gSender only
   * visualizes this correctly with its "Visualize non-center zeros" toggle on
   * (helped by the "Cylinder Dia:" banner token). `"center"`: Z0 is the rotary
   * axis (cylinder centreline) — the native rotary convention gSender and most
   * controllers visualize with no extra toggle. Emitted Z is shifted up by the
   * radius (surface sits at Z = radius). Omitted = `"surface"` (back-compat).
   */
  zero?: "surface" | "center";
}

/**
 * Free-form job metadata carried with the document. All fields optional; only
 * non-empty fields are serialized and emitted in the G-code header. Purely
 * informational — affects no geometry or toolpaths.
 */
export interface DocMetadata {
  /** Job name / part number. */
  job?: string;
  /** Revision identifier (e.g. "A", "v2"). */
  revision?: string;
  /** Free-form notes. */
  notes?: string;
}

/**
 * The physical material being cut, as a first-class object. `box` is the flat
 * case (a rectangular blank); `cylinder` is the rotary case (a rod on the 4th
 * axis, whose unrolled surface is the canvas). In Phase 1 this is a DERIVED VIEW
 * over `canvas` + `stockThickness` (+ `rotary`) — see {@link CADDocument.stock} —
 * so persistence and G-code are unchanged. A later phase promotes it to the stored
 * source of truth (positioned within a work area, alongside fixtures). See the
 * `workholding-stock-workarea` design note.
 */
export type Stock =
  | { kind: "box"; width: number; height: number; thickness: number }
  | { kind: "cylinder"; length: number; diameter: number; wall: number };

/**
 * A flat stock blank positioned *within* the work area (`canvas`): lower-left at
 * (`x`,`y`), sized `width`×`height`, all in work-area mm. When a document has one
 * (`doc.stockRect`), the material is this rectangle rather than the whole canvas —
 * so the canvas can be larger (room for fixtures) and the WCS origin datums land
 * on the stock, not the work-area corner. `null` (the default/legacy) means the
 * stock fills the work area. Box/flat only; a rotary cylinder ignores it.
 */
export interface StockRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * A job nested across several sheets of the stock's size (Re-nest). Sheet 1 is
 * the stock itself; sheet `k` (0-based) sits `k · (width + gap)` to its right,
 * so every sheet is the same blank and each one is cut as its own program,
 * zeroed on its own corner. Absent/null = one sheet, which is every job that
 * was never re-nested. See `cam/nest/nestDoc.ts`.
 */
export interface NestSheets {
  /** How many sheets, 2 or more. */
  count: number;
  /** Clear space between consecutive sheets on the canvas, mm. */
  gap: number;
}

/**
 * How strongly the material is drawn under this drawing, 0 (hidden) to 1: the "Show
 * cuts" slider. A field that was never set is absent, and the app's own setting holds.
 */
export interface CutsViewSetting {
  /** While drawing. */
  show?: number;
  /** While the cutting is played. */
  simulate?: number;
}

/**
 * Another board of the job, beside the stock: the 6 mm ply a drawer's bottom is
 * cut from when its sides are 12 mm. It has its own sheets on the canvas, and a
 * part is cut from whichever board's sheet it LIES on. Nothing else says so: a
 * second record of it could disagree with the drawing, and a part cut at another
 * board's thickness is scrap. See `cam/boards.ts`.
 */
export interface Board {
  /** `board2`, `board3`…: also what formulas call its thickness. */
  id: string;
  /** mm. */
  thickness: number;
  /** Its sheet 1 on the canvas, mm. */
  x: number;
  y: number;
  width: number;
  height: number;
  /** Set when its parts take more than one sheet, side by side as the stock's are. */
  sheets?: NestSheets;
  /** What it is made of, when that is not what the stock is made of. */
  material?: MaterialId;
}

export const cloneBoard = (b: Board): Board => ({
  ...b,
  ...(b.sheets ? { sheets: { ...b.sheets } } : {}),
});

/**
 * Resolve the named origin into concrete offsets used by G-code generation.
 * ox / oy: subtract from canvas coords to get G-code coords. When the stock is a
 * positioned {@link StockRect}, the datums are relative to the stock (its corner /
 * centre), so zeroing on the physical blank is correct even when it sits inside a
 * larger work area. zOffset: add to all Z (0 for top-of-stock, thickness for bed).
 */
export function resolveOrigin(doc: CADDocument): { ox: number; oy: number; zOffset: number } {
  const { width, height } = stockFootprint(doc);
  const sx = doc.stockRect?.x ?? 0;
  const sy = doc.stockRect?.y ?? 0;
  const s = doc.stock;
  const thickness = s.kind === "cylinder" ? s.wall : s.thickness;

  const ox = doc.origin.x === "left" ? sx : doc.origin.x === "right" ? sx + width : sx + width / 2;

  const oy =
    doc.origin.y === "front" ? sy : doc.origin.y === "back" ? sy + height : sy + height / 2;

  // A cylinder has no bed — the wrap is always surface-zeroed (Z0 on the stock
  // top; see cam/klein.ts). Ignore an errant `origin.z === "bed"` (from a saved
  // default, an old file, or a UI that offered it) so Z can't shift by the wall
  // and cut air, and so the rotary banner's "Z0 = top" claim always holds.
  const zOffset = s.kind === "cylinder" || doc.origin.z === "top" ? 0 : thickness;

  return { ox, oy, zOffset };
}

/**
 * The stock's extent in the XY work plane (mm) — the positioned {@link StockRect}
 * when present, else the whole canvas (legacy: stock fills the work area). A rotary
 * cylinder always uses the canvas (its unrolled surface). Read this, not
 * `doc.canvas`, in any code that means "how big is the material".
 */
export function stockFootprint(doc: CADDocument): { width: number; height: number } {
  const r = doc.stockRect;
  if (r && !isRotary(doc.machineKind)) return { width: r.width, height: r.height };
  return { width: doc.canvas.width, height: doc.canvas.height };
}

/**
 * The blank's rectangle in work coordinates — {@link stockFootprint} plus where
 * it actually sits.
 *
 * Anything PHYSICAL measures from here, never from `doc.canvas`: you turn a
 * workpiece over about its own centreline, a registration pin is bored through
 * the blank, and a clamp grips a material edge. Passing `doc.canvas` used to
 * look correct only because New Project centres the blank on its sheet, which
 * makes the two centrelines the same point — so a hole 20mm from the blank's
 * left edge came back 20mm from its right edge by coincidence. Offset the blank
 * and the same code puts it 80mm off the material entirely.
 */
export function stockBox(doc: CADDocument): StockRect {
  const { width, height } = stockFootprint(doc);
  return { x: doc.stockRect?.x ?? 0, y: doc.stockRect?.y ?? 0, width, height };
}

/** Room left around the stock when the sheet is generated for you, mm per side. */
export const SHEET_MARGIN = 50;

/**
 * The sheet size implied by the stock (and the machine, when it is known).
 *
 * The stock is what the user typed and is never derived from anything — the
 * dependency runs one way only. The sheet is the frame you draw in, so it is
 * generated:
 *
 * - **A bed is configured** → the sheet IS the bed. You are drawing on a
 *   representation of your actual table, and the stock sits somewhere on it.
 * - **No bed** → the stock plus {@link SHEET_MARGIN} on every side. The margin
 *   exists because clamps overhang the stock edge: hold-downs are drawn as
 *   geometry on a fixture layer, so there has to be sheet outside the blank to
 *   draw them on.
 *
 * Returns null for a ROTARY document, which has no derivable sheet: its canvas
 * is the unrolled cylinder surface and its wrapped dimension is already locked to
 * the circumference (π·⌀), which is itself derived from the stock. Rotary already
 * worked this way; callers must leave it alone.
 */
export function deriveSheet(
  doc: CADDocument,
  bed?: { width: number; height: number } | null,
): { width: number; height: number } | null {
  if (isRotary(doc.machineKind)) return null;
  if (bed && bed.width > 0 && bed.height > 0) return { width: bed.width, height: bed.height };
  const { width, height } = stockFootprint(doc);
  return { width: width + SHEET_MARGIN * 2, height: height + SHEET_MARGIN * 2 };
}

/**
 * The document state the built-in parametric keywords resolve against — see
 * {@link ../model/variables.StockContext} and
 * {@link ../model/variables.builtinKeywords}. Built here (not in variables.ts) so
 * the keyword layer stays a plain-data consumer and never imports the document,
 * keeping the model import graph acyclic.
 */
export function builtinContext(doc: CADDocument): StockContext {
  const { ox, oy, zOffset } = resolveOrigin(doc);
  const base = {
    stockThickness: doc.stockThickness,
    sheetWidth: isRotary(doc.machineKind) ? null : doc.canvas.width,
    sheetHeight: isRotary(doc.machineKind) ? null : doc.canvas.height,
    originX: ox,
    originY: oy,
    originZ: zOffset,
    counter: doc.counter,
    fitAllowance: doc.fitAllowance,
    boards: doc.boards,
  };
  if (isRotary(doc.machineKind)) {
    const s = doc.stock as { kind: "cylinder"; length: number; diameter: number; wall: number };
    return {
      ...base,
      stockWidth: null,
      stockHeight: null,
      diameter: s.diameter,
      length: s.length,
      circumference: Math.PI * s.diameter,
      wall: s.wall,
    };
  }
  const s = doc.stock as { kind: "box"; width: number; height: number; thickness: number };
  return {
    ...base,
    stockWidth: s.width,
    stockHeight: s.height,
    diameter: null,
    length: null,
    circumference: null,
    wall: null,
  };
}

/** What a formula in `doc` can name, for a box that takes one. */
export function formulaNames(doc: CADDocument): FormulaNames {
  return {
    vars: varMap(doc.variables, builtinContext(doc)),
    scalars: scalarNames(doc.variables),
  };
}

import type { ToolpathSegment } from "../cam/gcodePath";
import type { MaterialId } from "../cam/materials";
import { type CAMOperation, cloneOperation, type LaserRecipe, type ToolDef } from "../cam/types";
import { DEFAULT_LINE_SPACING, type TextAlign } from "../core/fontManager";
import {
  ArcEntity,
  BezierEntity,
  type Bounds,
  CircleEntity,
  CORNER_TYPES,
  type CornerType,
  EllipseEntity,
  Entity,
  type EntityId,
  type EntityType,
  LineEntity,
  PointEntity,
  PolyBezierEntity,
  type PolygonParams,
  PolylineEntity,
  RasterImageEntity,
  RectEntity,
  type SnapPoint,
  TextEntity,
  isPartGrain,
  type PartGrain,
} from "./entities";

import { ORIGIN_ENTITY_ID } from "./ids";

export { ORIGIN_ENTITY_ID };

/**
 * Sentinel `PointRef.entityId` for the stock rectangle's corners/edge-midpoints —
 * lets a dimension anchor to the material the same way it already anchors to the
 * WCS origin. Deliberately NOT a real entry in `doc.entities` the way
 * {@link ORIGIN_ENTITY_ID} is: origin's approach needs matching exclusions
 * everywhere geometry is iterated (CAM export, DXF export, `bounds()`, snapshot/
 * restore, machinability checks, …) and still cost three separate bugs in one
 * feature (see the "origin-entity-trap" note). A stock ref is resolved on demand
 * by {@link stockRefEntity} purely to satisfy `Geo` lookups, so none of that
 * exclusion machinery is needed, and — since it's never in `doc.entities` — the
 * solver can never mistake it for a free variable either.
 */
export const STOCK_ENTITY_ID = "__stock__";

const STOCK_POINT_KEYS = ["bl", "br", "tr", "tl", "mid_b", "mid_r", "mid_t", "mid_l"] as const;
export type StockPointKey = (typeof STOCK_POINT_KEYS)[number];

/**
 * The stock's four edges, in the canonical winding bl -> br -> tr -> tl.
 *
 * ONE statement of that order. It was previously restated in
 * `dimensionTool.pickStockEdge` (as mid_b/mid_r/mid_t/mid_l) and in
 * `offsetTool` (as bottom/right/top/left), and it also has to agree with
 * `RECT_EDGE_CORNERS` in entities.ts — three copies of a fact that, if one were
 * reordered, would silently attach constraints and dimensions to the WRONG edge.
 *
 * Both spellings are kept because both are already written into saved files:
 * `mid` is what a dimension anchors to, `name` is what an offset-inherited
 * `pointOnLine` references. `edgeEndsOf` resolves either.
 */
export const STOCK_EDGES = [
  { corners: ["bl", "br"], mid: "mid_b", name: "bottom" },
  { corners: ["br", "tr"], mid: "mid_r", name: "right" },
  { corners: ["tr", "tl"], mid: "mid_t", name: "top" },
  { corners: ["tl", "bl"], mid: "mid_l", name: "left" },
] as const;

export interface StockEdgeSeg {
  edge: (typeof STOCK_EDGES)[number];
  a: Vec2;
  b: Vec2;
}

/**
 * The stock's four edges as world segments, or null when there is no flat stock
 * (a rotary document's canvas is the unrolled cylinder, not a rectangle).
 * Resolves through {@link stockRefPoint}, so "stock fills the sheet" works too.
 */
export function stockEdgeSegments(doc: CADDocument): StockEdgeSeg[] | null {
  const out: StockEdgeSeg[] = [];
  for (const edge of STOCK_EDGES) {
    const a = stockRefPoint(doc, edge.corners[0]);
    const b = stockRefPoint(doc, edge.corners[1]);
    if (!a || !b) return null;
    out.push({ edge, a, b });
  }
  return out;
}

/**
 * The stock rectangle's corner/edge-midpoint in world mm, or null when there's no
 * flat stock to dimension from (a rotary document's canvas is the unrolled
 * cylinder surface, not a rectangle) or `key` isn't one of the 8 recognised
 * points. Same corner/midpoint vocabulary as `RectEntity`
 * (bl/br/tr/tl, mid_b/mid_r/mid_t/mid_l) so it plugs into the same dimension code.
 */
export function stockRefPoint(doc: CADDocument, key: string): Vec2 | null {
  if (isRotary(doc.machineKind)) return null;
  const { width, height } = stockFootprint(doc);
  const sx = doc.stockRect?.x ?? 0;
  const sy = doc.stockRect?.y ?? 0;
  const bl = { x: sx, y: sy };
  const br = { x: sx + width, y: sy };
  const tr = { x: sx + width, y: sy + height };
  const tl = { x: sx, y: sy + height };
  switch (key as StockPointKey) {
    case "bl":
      return bl;
    case "br":
      return br;
    case "tr":
      return tr;
    case "tl":
      return tl;
    case "mid_b":
      return mid(bl, br);
    case "mid_r":
      return mid(br, tr);
    case "mid_t":
      return mid(tr, tl);
    case "mid_l":
      return mid(tl, bl);
    default:
      return null;
  }
}

/** All 8 stock corner/edge-midpoint snap points, or `[]` for a rotary document. */
export function stockSnapPoints(doc: CADDocument): SnapPoint[] {
  const out: SnapPoint[] = [];
  for (const key of STOCK_POINT_KEYS) {
    const pos = stockRefPoint(doc, key);
    if (!pos) continue;
    out.push({
      pos,
      kind: key.startsWith("mid") ? "midpoint" : "endpoint",
      entityId: STOCK_ENTITY_ID,
      key,
    });
  }
  return out;
}

/**
 * Fixed reference entity resolving the stock rectangle's corners/edge-midpoints —
 * exists only to answer `Geo` lookups (dimension measurement/rendering/solving);
 * never added to `doc.entities` (see {@link STOCK_ENTITY_ID}). `translate` is a
 * no-op: dimensions anchor TO the stock, the stock never moves in response.
 */
class StockRefEntity extends Entity {
  readonly type = "point" as const;
  constructor(private doc: CADDocument) {
    super(STOCK_ENTITY_ID);
  }
  bounds(): Bounds {
    const p = stockRefPoint(this.doc, "bl") ?? { x: 0, y: 0 };
    return { min: p, max: p };
  }
  distanceTo(): number {
    return Infinity; // never hit-tested as a body
  }
  snapPoints(): SnapPoint[] {
    return stockSnapPoints(this.doc);
  }
  translate(): void {}
  duplicate(): Entity {
    return new StockRefEntity(this.doc);
  }
  override getPoint(key: string): Vec2 {
    const p = stockRefPoint(this.doc, key);
    if (!p) throw new Error(`stock ref has no point '${key}'`);
    return p;
  }
}

/** The one place a `Geo` lookup should resolve {@link STOCK_ENTITY_ID} from. */
export function stockRefEntity(doc: CADDocument): Entity {
  return new StockRefEntity(doc);
}

/**
 * Does this reference name the stock rectangle rather than a real entity?
 *
 * Two spellings: the bare `__stock__`, and `__stock__#mid_l` naming one of its
 * edges. Most callers only ever see the bare form — `readLineGeom` splits a
 * segment ref at the `#` before it resolves the base — but the qualified form
 * used to be handled in three places and not in nine, which is the sort of
 * disagreement that eventually decides a bug.
 *
 * Matches the separator explicitly rather than any id merely *starting* with
 * `__stock__`: ids in a `.rcam` are whatever the file says, and `__stock__2`
 * naming a real entity should resolve to that entity.
 */
export function isStockRef(id: EntityId): boolean {
  return id === STOCK_ENTITY_ID || id.startsWith(STOCK_ENTITY_ID + SEGMENT_SEP);
}

/** True when `id` names a rigid block's group (a referable block-level anchor). */
export function isBlockRef(doc: CADDocument, id: EntityId): boolean {
  return doc.groups.some((g) => g.rigid === true && g.id === id);
}

/**
 * True when any point ref names a rigid block's BBOX point — any key other than
 * `origin`. A dimension anchored to a bbox point must not drive: `origin` is the
 * rotation pivot (so moving it translates the block), but a bbox corner/centre
 * moves when θ changes, so a driving dimension would be satisfiable by rotating
 * the block instead of translating it.
 */
export function refsAnchorBlockBbox(doc: CADDocument, points: readonly PointRef[]): boolean {
  return points.some((p) => isBlockRef(doc, p.entityId) && p.key !== "origin");
}

/**
 * A rigid block's reference point: `origin` (its transform base) or a corner /
 * edge-midpoint / centre of its members' bounding box, in world mm. Null when the
 * key is unknown or the block has no live members.
 *
 * Same corner/midpoint vocabulary as {@link RectEntity} and {@link stockRefPoint},
 * so a block plugs into the same dimension code. The bbox is DERIVED from the
 * members every call — it is not stored, and it is not a solver DOF (a block is
 * 3-DOF; its size is fixed and resized via Edit Block).
 */
export function blockRefPoint(doc: CADDocument, block: GroupDef, key: string): Vec2 | null {
  if (key === "origin") return { ...(block.origin ?? { x: 0, y: 0 }) };
  const bbox = blockBBox(doc, block);
  if (!bbox) return null;
  const {
    min: { x: minX, y: minY },
    max: { x: maxX, y: maxY },
  } = bbox;
  const bl = { x: minX, y: minY };
  const br = { x: maxX, y: minY };
  const tr = { x: maxX, y: maxY };
  const tl = { x: minX, y: maxY };
  switch (key) {
    case "bl":
      return bl;
    case "br":
      return br;
    case "tr":
      return tr;
    case "tl":
      return tl;
    case "mid_b":
      return mid(bl, br);
    case "mid_r":
      return mid(br, tr);
    case "mid_t":
      return mid(tr, tl);
    case "mid_l":
      return mid(tl, bl);
    case "center":
      return { x: (minX + maxX) / 2, y: (minY + maxY) / 2 };
    default:
      return null;
  }
}

/** The bounding box of a block's live members, or null when it has none. */
function blockBBox(doc: CADDocument, block: GroupDef): Bounds | null {
  // The whole SUBTREE: a block's bbox covers the geometry it contains at every
  // depth, so a parent holding only nested children still has one (plan §14.3).
  const members = blockSubtreeEntityIds(doc, block)
    .map((id) => doc.entities.find((e) => e.id === id))
    .filter((e): e is Entity => e !== undefined);
  if (members.length === 0) return null;
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  for (const m of members) {
    const b = m.bounds();
    if (b.min.x < minX) minX = b.min.x;
    if (b.min.y < minY) minY = b.min.y;
    if (b.max.x > maxX) maxX = b.max.x;
    if (b.max.y > maxY) maxY = b.max.y;
  }
  return { min: { x: minX, y: minY }, max: { x: maxX, y: maxY } };
}

/**
 * The reference points a rigid block offers for snapping and dimensioning: its
 * origin (the transform base) and its members' bounding-box corners, edge
 * midpoints, and centre. The `mid_*` keys resolve as POINTS (dimensioning to them
 * stays reference-only, so they never drive the block's rotation).
 *
 * `exclude` names GROUP ids to skip — the select tool adds a dragged block's id
 * so it never snaps to its own reference points.
 */
export function blockSnapPoints(doc: CADDocument, exclude?: Set<EntityId>): SnapPoint[] {
  const out: SnapPoint[] = [];
  for (const g of doc.groups) {
    if (g.rigid !== true || exclude?.has(g.id)) continue;
    // Mirror the per-entity rule in `snapPoints` (`!layer.visible || !e.visible`):
    // a block with no visible members is not reachable, so offer nothing.
    const anyVisible = blockSubtreeEntityIds(doc, g).some((id) => {
      const e = doc.entities.find((x) => x.id === id);
      return e ? doc.layerFor(e).visible && e.visible : false;
    });
    if (!anyVisible) continue;
    const bbox = blockBBox(doc, g);
    if (bbox) {
      const {
        min: { x: minX, y: minY },
        max: { x: maxX, y: maxY },
      } = bbox;
      const corners: [string, Vec2][] = [
        ["bl", { x: minX, y: minY }],
        ["br", { x: maxX, y: minY }],
        ["tr", { x: maxX, y: maxY }],
        ["tl", { x: minX, y: maxY }],
      ];
      for (const [key, pos] of corners) out.push({ pos, kind: "endpoint", entityId: g.id, key });
      const mids: [string, Vec2][] = [
        ["mid_b", { x: (minX + maxX) / 2, y: minY }],
        ["mid_r", { x: maxX, y: (minY + maxY) / 2 }],
        ["mid_t", { x: (minX + maxX) / 2, y: maxY }],
        ["mid_l", { x: minX, y: (minY + maxY) / 2 }],
      ];
      for (const [key, pos] of mids) out.push({ pos, kind: "midpoint", entityId: g.id, key });
      out.push({
        pos: { x: (minX + maxX) / 2, y: (minY + maxY) / 2 },
        kind: "center",
        entityId: g.id,
        key: "center",
      });
    }
    // origin LAST: it wins the pick tie over a coincident centre (origin == bbox
    // centre at creation) — and origin is the block's only drivable anchor.
    const origin = blockRefPoint(doc, g, "origin");
    if (origin) out.push({ pos: origin, kind: "endpoint", entityId: g.id, key: "origin" });
  }
  return out;
}

/**
 * Fixed reference entity resolving a rigid block's origin + bbox points — exists
 * only to answer `Geo` lookups (dimension measurement/rendering/solving), like
 * {@link StockRefEntity}. Never added to `doc.entities`; `translate` is a no-op
 * (dimensions anchor TO the block; the block's own transform moves it).
 */
class BlockRefEntity extends Entity {
  readonly type = "point" as const;
  constructor(
    private doc: CADDocument,
    private block: GroupDef,
  ) {
    super(block.id);
  }
  bounds(): Bounds {
    const p = blockRefPoint(this.doc, this.block, "bl") ?? { x: 0, y: 0 };
    return { min: p, max: p };
  }
  distanceTo(): number {
    return Infinity; // never hit-tested as a body
  }
  snapPoints(): SnapPoint[] {
    return []; // block snapping is offered by the picking tools, not Geo lookups
  }
  translate(): void {}
  duplicate(): Entity {
    return new BlockRefEntity(this.doc, this.block);
  }
  override getPoint(key: string): Vec2 {
    const p = blockRefPoint(this.doc, this.block, key);
    if (!p) throw new Error(`block ref has no point '${key}'`);
    return p;
  }
}

/**
 * The entity lookup that constraints, dimensions and their hit-testing all run
 * on: the document's entities, plus the stock rectangle, which is referable
 * geometry without being an entity in the document.
 *
 * Holds a snapshot map for O(1) lookup, so build one per pass over the
 * dimensions — not once and keep it across edits.
 */
export function docGeo(doc: CADDocument): Geo {
  const byId = new Map(doc.entities.map((e) => [e.id, e]));
  const blockById = new Map(doc.groups.filter((g) => g.rigid === true).map((g) => [g.id, g]));
  return (id) => {
    if (isStockRef(id)) return stockRefEntity(doc);
    const blk = blockById.get(id);
    if (blk) return new BlockRefEntity(doc, blk);
    return byId.get(id);
  };
}

/**
 * Is the geometry a constraint or dimension is attached to on screen? A badge
 * floating beside a hidden entity is a reference to something the user cannot
 * see. The stock rect and the origin are always shown.
 */
export function refVisible(doc: CADDocument, geo: Geo, id: EntityId): boolean {
  if (id === ORIGIN_ENTITY_ID || isStockRef(id) || isBlockRef(doc, lineRefEntityId(id)))
    return true;
  const e = geo(lineRefEntityId(id));
  return e ? e.visible && doc.layerFor(e).visible : false;
}

/** Rendering and picking must agree about every reference, including side IDs. */
export function annotationVisible(doc: CADDocument, geo: Geo, item: Dimension | Constraint): boolean {
  if ("hidden" in item && item.hidden) return false;
  return (
    item.entities.every((id) => refVisible(doc, geo, id)) &&
    item.points.every((p) => refVisible(doc, geo, p.entityId))
  );
}

import type { ScalarBinding } from "./bindings";
import {
  blockSubtreeEntityIds,
  dofRootOf,
  reachableDefinitionIds,
  repairBlockTree,
  selectionBlockOf,
} from "./blockTree";
import {
  type Constraint,
  type ConstraintType,
  constraintEntityIds,
  type Geo,
  lineRefEntityId,
  type PointRef,
  SEGMENT_SEP,
  type SegmentRef,
  samePointRef,
  sameSegmentRef,
} from "./constraints";
import { type Dimension, dimensionHitDistance } from "./dimensions";
import { uniqueId } from "./ids";
import {
  clonePatternDef,
  keepFollowingPattern,
  computeSourceSnapshot,
  patternKeys,
  keepPatternTargets,
  type PatternDef,
} from "./patterns";
import { cloneFingerJoint, type FingerJointDef } from "./fingerJoint";
import { upgradeFeatureParams } from "./featureUpgrade";
import { syncFingerJoints, type JointSyncProblem } from "./fingerJointSync";
import type { FormulaNames } from "../core/inchFormula";
import { scalarNames, type StockContext, type Variable, varMap } from "./variables";

/** Constraint types that tie one entity's POSITION to another's — see carriedBy. */
const POSITION_COUPLING = new Set<ConstraintType>([
  "coincident",
  "pointOnLine",
  "pointOnArc",
  "pointOnCircle",
  "concentric",
  "midpoint",
  "symmetric",
  "collinear",
  "tangent",
  "center",
]);

export interface GroupDef {
  id: string;
  name: string;
  /** DIRECT entity members. Nested child blocks are NOT listed here — they point
   *  back with `parentGroupId`. See model/blockTree.ts and plan §14.1. */
  entityIds: EntityId[];
  /**
   * The block this block is nested inside, when it is nested (Phase 3).
   *
   * A parent POINTER, not a child list: a child list can name the same group
   * under two parents and still compile, and "one thing claimed by two owners"
   * is the defect class that made a nested block's transform variables phantom
   * DOFs. One field, one owner. `blockSubtreeEntityIds` is the block "as a
   * whole"; `entityIds` alone is its direct members.
   */
  parentGroupId?: string;
  /** When true the group is a rigid block; origin/angle are required. */
  rigid?: boolean;
  /** Block base point, world mm. Present (with `angle`) when `rigid` is true. */
  origin?: Vec2;
  /** Block rotation, radians. Present (with `origin`) when `rigid` is true. */
  angle?: number;
  /** When set, the block is a linked instance of this BlockDefinition id. */
  definitionId?: string;
  /** Insert-time uniform scale factor (bake-on-scale). Default 1; used to
   *  re-materialize linked instances from their definition. Not a solver DOF. */
  scale?: number;
}

/**
 * A linked block definition: a named collection of member snapshots in the
 * block's canonical local frame (origin 0,0, angle 0). Linked instances
 * ({@link GroupDef} with a `definitionId`) materialise their world-space members
 * from this, so editing the definition updates every instance — Phase 2b.
 */
export interface BlockDefinition {
  id: string;
  name: string;
  /** DIRECT member snapshots in local frame; materialised via `entityFromSnapshot`. */
  entities: EntitySnapshot[];
  /** Nested block references (Phase 3). Omitted when the block has no children. */
  children?: BlockChildRef[];
}

/**
 * A nested block reference inside a {@link BlockDefinition} — AutoCAD's model,
 * where a definition contains block *references* rather than a second copy of
 * the child's geometry. That is what makes "edit the child, every parent
 * updates" work.
 *
 * Placement is expressed in the PARENT definition's local frame, and `scale` is
 * RELATIVE to the parent — unlike `GroupDef.scale`, which is absolute (this
 * instance's geometry relative to its definition). Materialize composes the two
 * multiplicatively, capture divides; mixing them silently rescales nested
 * geometry by the parent's factor. See plan §14.5.
 */
export interface BlockChildRef {
  /** The {@link BlockDefinition} this reference instantiates. */
  definitionId: string;
  /** Instance name override; the definition's own name when omitted. */
  name?: string;
  /** Where the child's local (0,0) lands in the parent's local frame. */
  origin: Vec2;
  /** Child rotation relative to the parent, radians. */
  angle: number;
  /** Uniform scale RELATIVE to the parent. Default 1. */
  scale?: number;
}

/**
 * A parametric feature: geometry that was produced by a generator (see
 * generators/) and remains re-editable. It records which generator ran and with
 * what parameters, plus the {@link GroupDef} holding its emitted entities, so the
 * feature can be regenerated in place when its parameters change (see
 * generators/index.ts `regenerateFeature`). Absent from files that use no
 * generators.
 */
export interface FeatureInstance {
  id: string;
  /** Generator id (a key of GENERATORS) that produced this feature. */
  generatorId: string;
  /** Parameter overrides the feature was generated with — the re-run inputs. */
  params: Record<string, number>;
  /** Id of the group holding this feature's entities. */
  groupId: string;
  /**
   * Translation applied to the generator's origin-based output to place it in the
   * work area (generators draw around (0,0); the runner centres the part on
   * insert). Persisted and re-applied on regenerate so editing a parameter
   * rebuilds the feature *where it sits*, not back at the origin. Absent = none.
   */
  offset?: { x: number; y: number };
  /**
   * Optional expression per param, evaluated against document variables (and
   * `stock`, the stock thickness — see model/variables.ts `varMap`). `params`
   * holds the last resolved values as cache/fallback: a param with no entry
   * here, or whose expression fails to evaluate, keeps its cached numeric.
   */
  paramExprs?: Record<string, string>;
  /**
   * Stable-key → entity-id map for entities the generator named via
   * `Sketch.key()`. Regeneration pairs keyed entities by KEY (falling back to
   * emit position for unkeyed ones), so references survive output reordering
   * and partial deletes. Entries whose entity is deleted are pruned.
   */
  keyIds?: Record<string, EntityId>;
}

export interface LayerDef {
  id: string;
  name: string;
  color: string;
  visible: boolean;
  locked: boolean;
  /**
   * When true, closed shapes on this layer are **workholding** (clamps / fixtures),
   * not parts to cut: they aren't machined, and pre-flight flags any move that would
   * hit one. See cam/fixtures.ts. Default absent/false.
   */
  fixture?: boolean;
  /**
   * Fixture layers only: how far the clamp stands above the stock top, mm. A rapid
   * clears the clamp only above this height; any move over the footprint below it is
   * a collision. Absent = treat as full-height (blocks any pass) — set a real value
   * to allow rapids over short clamps.
   */
  fixtureHeight?: number;
  /**
   * Laser documents only: beam power/speed/passes for everything on this layer —
   * the colour-driven workflow (cut on black, score on red). Operations whose
   * geometry all sits here take these numbers at toolpath time unless they have
   * forked; see cam/types.ts `LaserRecipe` and `resolveOpLaser`. Absent = each
   * operation keeps its own settings, which is how every pre-recipe file behaves.
   */
  laser?: LaserRecipe;
}

/**
 * Copy a layer for snapshot/restore. The beam recipe is a nested object, so a
 * bare spread would let an undo snapshot and the live layer share it — editing
 * a power in place would silently rewrite history.
 */
function cloneLayer(l: LayerDef): LayerDef {
  return { ...l, ...(l.laser ? { laser: { ...l.laser } } : {}) };
}

/**
 * Deep-copy a block definition for snapshot/restore. Its `entities` are plain
 * JSON snapshots (no live Entity instances), so a JSON round-trip is the
 * cheapest faithful clone — a bare spread would share the nested point objects
 * and let an in-place edit rewrite history.
 */
function cloneBlockDefinition(d: BlockDefinition): BlockDefinition {
  return {
    id: d.id,
    name: d.name,
    entities: d.entities.map((e) => JSON.parse(JSON.stringify(e)) as EntitySnapshot),
    ...(d.children && d.children.length > 0
      ? { children: d.children.map((c) => ({ ...c, origin: { ...c.origin } })) }
      : {}),
  };
}

/**
 * The persisted shape of a {@link GroupDef}, deep-copied.
 *
 * ONE copy of this list. `snapshot()` and `restore()` each used to spell it out,
 * so every field added to a group — and there have now been six — had to be
 * added twice, with nothing making the two agree. A field present in one and
 * missing from the other survives a round trip through `snapshot()` and is lost
 * through `restore()`, which is undo silently dropping it.
 */
function cloneGroup(g: GroupDef): GroupDef {
  return {
    id: g.id,
    name: g.name ?? "",
    entityIds: [...g.entityIds],
    ...(g.parentGroupId ? { parentGroupId: g.parentGroupId } : {}),
    ...(g.rigid ? { rigid: true } : {}),
    ...(g.origin ? { origin: { ...g.origin } } : {}),
    ...(g.angle !== undefined ? { angle: g.angle } : {}),
    ...(g.definitionId ? { definitionId: g.definitionId } : {}),
    ...(g.scale !== undefined ? { scale: g.scale } : {}),
  };
}

/** Id of the layer every entity falls back to when it names none. */
export const DEFAULT_LAYER_ID = "layer-0";

/**
 * The layer a document has when nobody has made one. A factory, not a shared
 * constant, so the caller owns its copy — and one definition rather than the
 * three literals this used to be spelled as (fresh doc, `clear()`, `restore()`).
 */
export function defaultLayer(): LayerDef {
  return { id: DEFAULT_LAYER_ID, name: "Default", color: "#cdd2da", visible: true, locked: false };
}

/**
 * Fields every entity snapshot carries whatever its geometry. Factored out so a
 * new one can't be added to seven of the eight shapes and silently dropped from
 * the eighth. Mirrored by the published schema — see public/schema/rcam-v3.schema.json.
 */
export interface EntitySnapshotCommon {
  id: string;
  selected: boolean;
  isConstruction: boolean;
  layerId?: string;
  /** Design-tree custom name. Absent = derive a description from the geometry. */
  name?: string;
  /** On a part's outline: which way its wood grain runs (see Entity). */
  grain?: PartGrain;
  /** Omitted when visible (the default); only a hidden entity writes `false`. */
  visible?: boolean;
  /** Omitted when unlocked (the default); only a locked entity writes `true`. */
  locked?: boolean;
  /**
   * Workholding only: this clamp's own height above the stock top (mm).
   * Omitted = inherit the fixture layer's `fixtureHeight` (see Entity).
   */
  fixtureHeight?: number;
}

export type EntitySnapshot = EntitySnapshotCommon &
  (
    | { type: "line"; a: Vec2; b: Vec2 }
    // A point is a real entity, not an annotation: it snaps (NODE, in AutoCAD's
    // terms), carries constraints and holds a DOF, so it persists like any other.
    // The WCS origin is the exception, filtered out by `snapshot` and rebuilt by
    // `restore` — see ORIGIN_ENTITY_ID.
    | { type: "point"; pos: Vec2 }
    | { type: "circle"; center: Vec2; radius: number }
    // `rx`/`ry` are SEMI-axes, matching AutoCAD's ELLIPSE and SVG's <ellipse>.
    // `angle` is omitted when zero so an axis-aligned ellipse — the common case
    // — writes the same bytes it would without the field, which is what the
    // merge driver's byte-stability rests on.
    | { type: "ellipse"; center: Vec2; rx: number; ry: number; angle?: number }
    // The first entity whose payload is a variable-length array. `closed` is
    // omitted when false so an open chain — the common one — stays compact.
    | {
        type: "polybezier";
        nodes: {
          id: string;
          pos: Vec2;
          inH: Vec2;
          outH: Vec2;
          smooth: boolean;
          symmetric?: boolean;
        }[];
        closed?: boolean;
        fit?: boolean;
      }
    // cornerRadii and the corner treatment are written only when a corner is
    // actually shaped, so a plain rectangle — every rectangle in every existing
    // file — serialises byte-for-byte as it always did.
    //
    // The treatment is per corner, but it is written as the scalar `cornerType`
    // whenever every shaped corner agrees, and only spelt out as `cornerTypes`
    // when they differ. That keeps the common shape a one-word field a human
    // can read, keeps every file written before corners could be mixed
    // byte-identical on re-save, and keeps such a file loadable by an older
    // build. `cornerTypes` wins when both are present.
    | {
        type: "rectangle";
        p0: Vec2;
        p1: Vec2;
        cornerRadii?: number[];
        cornerType?: CornerType;
        cornerTypes?: CornerType[];
      }
    // cornerRadii is keyed by VERTEX ID, not by position — the same addressing
    // constraints and dimensions use — and like a rectangle's it is written only
    // when a corner is actually shaped, so every existing polyline serialises
    // byte-for-byte as it always did.
    | {
        type: "polyline";
        points: Vec2[];
        vertexIds?: string[];
        closed: boolean;
        polygon?: PolygonParams;
        cornerRadii?: Record<string, number>;
        cornerType?: CornerType;
        cornerTypes?: Record<string, CornerType>;
      }
    | { type: "arc"; center: Vec2; radius: number; startAngle: number; endAngle: number }
    | { type: "bezier"; p0: Vec2; p1: Vec2; p2: Vec2; p3: Vec2 }
    | {
        type: "text";
        text: string;
        fontId: string;
        sizeMM: number;
        position: Vec2;
        angle: number;
        /** Absent = "left". Line breaks are newlines inside `text`. */
        align?: TextAlign;
        /** Absent = DEFAULT_LINE_SPACING, as a multiple of `sizeMM`. */
        lineSpacing?: number;
      }
    // widthExpr/heightExpr/angleExpr are LEGACY (read-only): pre-unification image
    // formulas, migrated to scalar bindings on load and never written back out.
    | {
        type: "image";
        imageId: string;
        position: Vec2;
        widthMM: number;
        heightMM: number;
        angle: number;
        flipX?: boolean;
        flipY?: boolean;
        widthExpr?: string;
        heightExpr?: string;
        angleExpr?: string;
        aspectLocked?: boolean;
        /** Both omitted when false (the rigid default) — see RasterImageEntity. */
        constraintResize?: boolean;
        constraintRotate?: boolean;
      }
  );

/**
 * Reached only if some `EntityType` has no branch in `snapshot()`.
 *
 * The `never` parameter is the point: TypeScript checks the call site against
 * the types the branches above did NOT consume, so adding a member to
 * {@link EntityType} without teaching `snapshot` about it is a COMPILE error
 * here rather than a surprise at runtime.
 *
 * That matters because this used to be a silent fall-through — `const pe = e as
 * PolylineEntity` — which meant an unhandled entity was relabelled a polyline
 * and then threw `Cannot read properties of undefined (reading 'points')` deep
 * inside a `pushHistory`. `PointEntity` sat in that hole for as long as it took
 * a DXF `POINT` to reach a document, and neither saving nor editing worked once
 * one did. Prefer an allow-list: see the note on ORIGIN_ENTITY_ID.
 */
function unhandledEntity(t: never): never {
  throw new Error(`snapshot(): no serializer for entity type '${String(t)}'`);
}

/**
 * The geometry-independent half of an entity snapshot. `name`, `visible` and
 * `locked` are written only when they differ from the default, so a document
 * that never touched the design tree serialises byte-for-byte as it did before
 * those fields existed.
 */
function entityCommon(e: Entity): EntitySnapshotCommon {
  return {
    id: e.id,
    selected: e.selected,
    isConstruction: e.isConstruction,
    layerId: e.layerId,
    ...(e.name ? { name: e.name } : {}),
    ...(e.grain ? { grain: e.grain } : {}),
    ...(e.visible ? {} : { visible: false }),
    ...(e.locked ? { locked: true } : {}),
    ...(e.fixtureHeight !== undefined ? { fixtureHeight: e.fixtureHeight } : {}),
  };
}

/**
 * Serialize one entity to its persisted form. Extracted from `snapshot()` so the
 * block library can store a block's members without a whole document; the
 * round-trip test pins it against {@link entityFromSnapshot}.
 *
 * Dispatched on `e.type`, not a chain of `instanceof`. The difference is the
 * `default` below: TypeScript can narrow this union to `never` once every member
 * is handled, but it cannot subtract subclasses from a base-class type, so an
 * instanceof chain can only ever END in a guess. This one used to end in
 * `e as PolylineEntity` — see unhandledEntity for what that cost.
 */
export function entityToSnapshot(e: Entity): EntitySnapshot {
  switch (e.type) {
    case "line": {
      const le = e as LineEntity;
      return { type: "line", a: { ...le.a }, b: { ...le.b }, ...entityCommon(le) };
    }
    case "point": {
      const pt = e as PointEntity;
      return { type: "point", pos: { ...pt.pos }, ...entityCommon(pt) };
    }
    case "circle": {
      const ce = e as CircleEntity;
      return {
        type: "circle",
        center: { ...ce.center },
        radius: ce.radius,
        ...entityCommon(ce),
      };
    }
    case "polybezier": {
      const pb = e as PolyBezierEntity;
      return {
        type: "polybezier",
        // Node objects, not parallel arrays — the shape the entity uses, so a
        // reader cannot pair the wrong handle with a knot. `smooth` is written
        // out per node because a corner is a deliberate choice, not a default.
        nodes: pb.liveNodes().map((n) => ({
          id: n.id,
          pos: { ...n.pos },
          inH: { ...n.inH },
          outH: { ...n.outH },
          smooth: n.smooth,
          ...(n.symmetric ? { symmetric: true } : {}),
        })),
        ...(pb.closed ? { closed: true } : {}),
        // Written when set, omitted when not, like `closed`. The handles are
        // written out EITHER WAY: they are computed for a fitted curve, but a
        // reader that knows nothing about `fit` still gets the right shape
        // from them, which is what an open format is for.
        ...(pb.fit ? { fit: true } : {}),
        ...entityCommon(pb),
      };
    }
    case "ellipse": {
      const el = e as EllipseEntity;
      return {
        type: "ellipse",
        center: { ...el.center },
        rx: el.rx,
        ry: el.ry,
        // Omitted when unrotated, so an axis-aligned ellipse saves the same
        // bytes it would have without the field — the byte-stability the merge
        // driver depends on.
        ...(el.angle !== 0 ? { angle: el.angle } : {}),
        ...entityCommon(el),
      };
    }
    case "rectangle": {
      const re = e as RectEntity;
      return {
        type: "rectangle",
        p0: { ...re.p0 },
        p1: { ...re.p1 },
        // The ASKED-FOR radii, not the clamped ones: a rectangle that is
        // momentarily too small for its corners must reopen with them intact
        // (see RectEntity.effectiveCornerRadii).
        ...(re.cornerRadii.some((r) => r > 0)
          ? {
              cornerRadii: [...re.cornerRadii],
              // Scalar while the shaped corners agree, the full four only when
              // they do not — see the `rectangle` snapshot type.
              ...(re.uniformCornerType() !== null
                ? { cornerType: re.uniformCornerType() as CornerType }
                : { cornerTypes: [...re.cornerTypes] }),
            }
          : {}),
        ...entityCommon(re),
      };
    }
    case "arc": {
      const ae = e as ArcEntity;
      return {
        type: "arc",
        center: { ...ae.center },
        radius: ae.radius,
        startAngle: ae.startAngle,
        endAngle: ae.endAngle,
        ...entityCommon(ae),
      };
    }
    case "bezier": {
      const be = e as BezierEntity;
      return {
        type: "bezier",
        p0: { ...be.p0 },
        p1: { ...be.p1 },
        p2: { ...be.p2 },
        p3: { ...be.p3 },
        ...entityCommon(be),
      };
    }
    case "text": {
      const te = e as TextEntity;
      return {
        type: "text",
        text: te.text,
        fontId: te.fontId,
        sizeMM: te.sizeMM,
        position: { ...te.position },
        angle: te.angle,
        // Both omitted at their defaults, so every text written before #244 —
        // one line, left-aligned — re-saves byte-identical. The merge driver
        // rests on that.
        ...(te.align !== "left" ? { align: te.align } : {}),
        ...(te.lineSpacing !== DEFAULT_LINE_SPACING ? { lineSpacing: te.lineSpacing } : {}),
        ...entityCommon(te),
      };
    }
    case "image": {
      const ie = e as RasterImageEntity;
      return {
        type: "image",
        imageId: ie.imageId,
        position: { ...ie.position },
        widthMM: ie.widthMM,
        heightMM: ie.heightMM,
        angle: ie.angle,
        flipX: ie.flipX,
        flipY: ie.flipY,
        aspectLocked: ie.aspectLocked,
        ...(ie.constraintResize ? { constraintResize: true } : {}),
        ...(ie.constraintRotate ? { constraintRotate: true } : {}),
        ...entityCommon(ie),
      };
    }
    case "polyline": {
      const pe = e as PolylineEntity;
      return {
        type: "polyline",
        points: pe.points.map((p) => ({ ...p })),
        vertexIds: [...pe.vertexIds],
        closed: pe.closed,
        ...(pe.polygon ? { polygon: { ...pe.polygon, center: { ...pe.polygon.center } } } : {}),
        ...(pe.cornerRadii.size > 0
          ? {
              cornerRadii: Object.fromEntries(pe.cornerRadii),
              // Only the SHAPED vertices: `cornerTypes` may hold a treatment
              // for a vertex with no size, which draws nothing and must not
              // reach the file — writing it would also make save→load→save
              // differ from save, since the load drops it again.
              ...(pe.uniformCornerType() !== null
                ? { cornerType: pe.uniformCornerType() as CornerType }
                : {
                    cornerTypes: Object.fromEntries(
                      [...pe.cornerRadii.keys()].map((vid) => [
                        vid,
                        pe.cornerTypes.get(vid) ?? "round",
                      ]),
                    ),
                  }),
            }
          : {}),
        ...entityCommon(pe),
      };
    }
    default:
      return unhandledEntity(e.type);
  }
}

/**
 * Rebuild one entity from its persisted form. Extracted from `restore()` so the
 * block library can materialise stored members. Returns undefined for the WCS
 * origin (which never reaches a snapshot and is rebuilt by `restore`).
 *
 * Applies the geometry-independent fields (`selected`, `isConstruction`, layer,
 * name, visibility, lock, fixture height). Does NOT reconcile the id counter
 * (`restore` and the block library do that at their own call sites) and does NOT
 * migrate legacy image formulas (a `restore`-only concern).
 */
export function entityFromSnapshot(es: EntitySnapshot, freshId?: string): Entity | undefined {
  const id = freshId ?? es.id;
  let e: Entity;
  switch (es.type) {
    case "line":
      e = new LineEntity({ ...es.a }, { ...es.b }, id);
      break;
    case "point":
      if (es.id === ORIGIN_ENTITY_ID) return undefined;
      e = new PointEntity({ ...es.pos }, id);
      break;
    case "circle":
      e = new CircleEntity({ ...es.center }, es.radius, id);
      break;
    case "ellipse":
      e = new EllipseEntity({ ...es.center }, es.rx, es.ry, es.angle ?? 0, id);
      break;
    case "polybezier": {
      // Validated rather than trusted: this is the first entity whose payload
      // is a variable-length ARRAY, and File -> Open does not schema-check.
      // A node missing a handle, or a nodes list that is not an array, would
      // otherwise reach the geometry as NaN and take the whole solve with it.
      const raw = Array.isArray(es.nodes) ? es.nodes : [];
      const nodes = raw
        .filter((n) => n && typeof n.id === "string" && vec2ish(n.pos))
        .map((n) => ({
          id: n.id,
          pos: { ...n.pos },
          // A handle that did not survive falls back to the knot, which is a
          // corner with no curvature — visibly wrong rather than NaN.
          inH: vec2ish(n.inH) ? { ...n.inH } : { ...n.pos },
          outH: vec2ish(n.outH) ? { ...n.outH } : { ...n.pos },
          smooth: n.smooth !== false,
          symmetric: n.symmetric === true,
        }));
      e = new PolyBezierEntity(nodes, es.closed === true, id, es.fit === true);
      break;
    }
    case "rectangle": {
      const rect = new RectEntity({ ...es.p0 }, { ...es.p1 }, id);
      // Tolerant of a hand-authored file: the schema says four numbers, but
      // a short, long or junk-filled array loads as far as it makes sense
      // rather than throwing or producing NaN geometry.
      if (es.cornerRadii) {
        rect.cornerRadii = [0, 1, 2, 3].map((i) => {
          const v = es.cornerRadii?.[i];
          return typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0;
        }) as [number, number, number, number];
      }
      // `cornerTypes` wins; the scalar fills all four; neither leaves the
      // default. Junk in either is dropped rather than reaching the geometry.
      const rectType = (t: unknown): CornerType | null =>
        typeof t === "string" && CORNER_TYPES.includes(t as CornerType) ? (t as CornerType) : null;
      const rectFallback = rectType(es.cornerType) ?? "round";
      rect.cornerTypes = [0, 1, 2, 3].map((i) => rectType(es.cornerTypes?.[i]) ?? rectFallback) as [
        CornerType,
        CornerType,
        CornerType,
        CornerType,
      ];
      e = rect;
      break;
    }
    case "polyline": {
      // Validated rather than trusted, exactly as `polybezier` is: this is the
      // other entity whose payload is a variable-length ARRAY, and File -> Open
      // does not schema-check. `points` that is not an array (or a point that is
      // not a finite vec2) used to throw here and take the whole open with it; a
      // bad point is dropped, and none at all leaves the ordinary empty polyline
      // (its bounds are ±Infinity, which hasNaNBounds deliberately accepts).
      const raw: unknown[] = Array.isArray(es.points) ? es.points : [];
      const pl = new PolylineEntity(
        raw.filter(vec2ish).map((p) => ({ ...p })),
        es.closed,
        id,
        es.vertexIds,
      );
      if (es.polygon) pl.polygon = { ...es.polygon, center: { ...es.polygon.center } };
      // Tolerant of a hand-authored file, as the rectangle branch is: a key
      // naming no vertex, or a junk value, is dropped rather than throwing
      // or producing NaN geometry.
      if (es.cornerRadii) {
        for (const [vid, v] of Object.entries(es.cornerRadii)) {
          if (typeof v === "number" && Number.isFinite(v) && v > 0 && pl.vertexIds.includes(vid))
            pl.cornerRadii.set(vid, v);
        }
      }
      // Kept strictly parallel to `cornerRadii`: a treatment is stored only for
      // a vertex that actually carries a corner, whichever field it came from.
      const polyFallback =
        typeof es.cornerType === "string" && CORNER_TYPES.includes(es.cornerType)
          ? es.cornerType
          : "round";
      for (const vid of pl.cornerRadii.keys()) {
        const t = es.cornerTypes?.[vid];
        pl.cornerTypes.set(
          vid,
          typeof t === "string" && CORNER_TYPES.includes(t) ? t : polyFallback,
        );
      }
      e = pl;
      break;
    }
    case "arc":
      e = new ArcEntity({ ...es.center }, es.radius, es.startAngle, es.endAngle, id);
      break;
    case "bezier":
      e = new BezierEntity({ ...es.p0 }, { ...es.p1 }, { ...es.p2 }, { ...es.p3 }, id);
      break;
    case "text":
      e = new TextEntity(
        es.text,
        es.fontId,
        es.sizeMM,
        { ...es.position },
        es.angle,
        id,
        es.align ?? "left",
        es.lineSpacing ?? DEFAULT_LINE_SPACING,
      );
      break;
    case "image":
      e = new RasterImageEntity(
        es.imageId,
        { ...es.position },
        es.widthMM,
        es.heightMM,
        es.angle,
        es.flipX ?? false,
        es.flipY ?? false,
        id,
      );
      (e as RasterImageEntity).aspectLocked = es.aspectLocked ?? true;
      // Coerced, not trusted: applyFile doesn't schema-validate, so a
      // hand-written/generated .rcam could carry anything here. Absent or
      // non-true means the image stays rigid.
      (e as RasterImageEntity).constraintResize = es.constraintResize === true;
      (e as RasterImageEntity).constraintRotate = es.constraintRotate === true;
      break;
    default:
      // A type this build does not know — a hand- or AI-authored file with a typo,
      // or one written by a later RapidCAM. `restore` drops and reports it.
      return undefined;
  }
  e.selected = es.selected ?? false;
  e.isConstruction = es.isConstruction ?? false;
  e.layerId = es.layerId ?? DEFAULT_LAYER_ID;
  e.name = es.name || undefined;
  // Not schema-validated on open: anything else means nobody said.
  e.grain = isPartGrain(es.grain) ? es.grain : undefined;
  e.visible = es.visible !== false;
  e.locked = es.locked === true;
  e.fixtureHeight =
    typeof es.fixtureHeight === "number" &&
    es.fixtureHeight > 0 &&
    Number.isFinite(es.fixtureHeight)
      ? es.fixtureHeight
      : undefined;
  return e;
}

export interface DocSnapshot {
  entities: EntitySnapshot[];
  constraints: Constraint[];
  dimensions: Dimension[];
  variables?: Variable[];
  bindings?: ScalarBinding[];
  operations?: CAMOperation[];
  tools?: ToolDef[];
  patterns?: PatternDef[];
  /** Omitted when there are none, so a file without joints re-saves unchanged. */
  fingerJoints?: FingerJointDef[];
  isConstructionMode: boolean;
  selectedPoints: PointRef[];
  /** Transient side selection, absent from saved designs and older snapshots. */
  selectedSegments?: SegmentRef[];
  selectedConstraintId: string | null;
  selectedDimensionId: string | null;
  /** Blocks currently being edited (unfrozen), outermost first. Empty when not
   *  in Edit Block. `editingBlockId` is the pre-Phase-3 single-level form and is
   *  still read here so older undo snapshots restore. */
  editingBlockPath?: string[];
  editingBlockId?: string | null;
  // document-level settings — present in all in-memory snapshots; may be
  // absent in snapshots deserialized from old .rcam files (handled in restore)
  canvas?: CanvasSize;
  /**
   * The project's display unit.
   *
   * Undo has to carry this, because a unit switch is not only a display
   * change: `SettingsBar` rewrites every bare-number variable to pin it to the
   * unit it was authored in ({@link pinVariableUnits}) before flipping, and
   * says in its own comment that the two "have to be undoable" together. They
   * were not. Undo put the exprs back and left the unit switched, so a `w = 10`
   * authored in a mm project came back as a bare `10` read as INCHES — 254mm,
   * the exact corruption the pinning exists to prevent, reintroduced by the
   * undo that was meant to reverse it. Silent, too: nothing re-evaluates a
   * variable until the next solve.
   */
  displayUnit?: Unit;
  stockThickness?: number;
  /** Joint fit allowance (mm). Absent in snapshots older than the field. */
  fitAllowance?: number;
  /** The project's material (`cam/materials.ts`); absent = not set. */
  material?: MaterialId;
  /** Incrementing serial counter. Default 1 when absent (older files). */
  counter?: number;
  stockRect?: StockRect | null;
  nestSheets?: NestSheets | null;
  boards?: Board[];
  origin?: OriginDef;
  machineKind?: MachineKind;
  endPosition?: EndPosition | null;
  toolChangePosition?: EndPosition | null;
  flip?: FlipSettings | null;
  rotary?: RotarySettings | null;
  metadata?: DocMetadata;
  groups?: GroupDef[];
  /** Linked block definitions (Phase 2b). Omitted when none. */
  blockDefinitions?: BlockDefinition[];
  features?: FeatureInstance[];
  layers?: LayerDef[];
  activeLayerId?: string;
}

export interface CanvasSize {
  /** Work-area width in mm. */
  width: number;
  /** Work-area height in mm. */
  height: number;
}

/**
 * `transient` is true when the thing that changed is view state parked on the
 * document (the toolpath highlight, region-pick shading) rather than anything
 * that would be written to the file. Repaint either way; only a non-transient
 * change means "unsaved work". See {@link CADDocument.emitViewChange}.
 */
type ChangeListener = (transient: boolean) => void;

/**
 * One operation's backplotted cutter path, ready to draw.
 *
 * `segments` are in CANVAS coordinates, not the G-code's. A posted program is
 * written about the work origin ({@link resolveOrigin}), so on any document
 * whose origin is not the stock's front-left corner the two frames differ —
 * centre-origin on a 200mm blank puts the whole path 100mm off the geometry it
 * cuts. Whoever fills this in shifts it back; see
 * {@link CADDocument.toolpathBackplots}.
 */
export interface BackplotLayer {
  opId: string;
  /** The operation's palette colour — the same one its row, swatch and highlighted geometry carry. */
  color: string;
  segments: ToolpathSegment[];
  /**
   * True when this operation is a drill: the renderer draws a hole marker (a
   * bit-sized ring and a centre dot) at every {@link ToolpathSegment.plunge}
   * point, because a drill's cutting moves have no 2-D extent to stroke.
   */
  drill?: boolean;
  /** Effective tool diameter (mm) — the drill-marker ring and the focused swath ribbon. */
  diameter?: number;
  /**
   * "male" on the plug board of an inlay (the pocket board is drawn normally).
   * Two layers share one op; the plug is drawn dashed and only while the op is
   * selected. Absent for single-program operations.
   */
  variant?: "male";
  /**
   * "bottom" when this op cuts side B of a two-sided (flip) job. Its path is
   * drawn dashed: the drawing shows side A, and side B's program is mirrored
   * about the flip axis at export.
   */
  face?: "bottom";
  /**
   * True for a mill relief (its roughing pass, or an engrave over a greyscale
   * image). A relief raster is dense, so when unselected it is drawn faintly
   * OVER the drawing rather than hidden under the image it carves.
   */
  relief?: boolean;
}

/**
 * A plausible Vec2 from untrusted JSON.
 *
 * `File → Open` does not validate against the schema, and a polybezier's
 * payload is a variable-length array of nodes — so a hand- or AI-authored file
 * can hand us a node with a missing or non-numeric handle. Letting that through
 * puts NaN into the geometry and takes the whole solve with it, silently; the
 * dimension that NaN'd a solve is the same story.
 */
function vec2ish(v: unknown): v is Vec2 {
  const p = v as { x?: unknown; y?: unknown } | null;
  return !!p && Number.isFinite(p.x) && Number.isFinite(p.y);
}

/**
 * Entity types this build can revive — every arm of `restore`'s switch.
 *
 * Built from a `Record<EntityType, true>` so adding a member to the union
 * without adding it here is a COMPILE error, not a build that reports its own
 * geometry as unreadable.
 */
const KNOWN_ENTITY_TYPES: ReadonlySet<string> = new Set(
  Object.keys({
    line: true,
    circle: true,
    ellipse: true,
    polybezier: true,
    rectangle: true,
    polyline: true,
    arc: true,
    bezier: true,
    point: true,
    text: true,
    image: true,
  } satisfies Record<EntityType, true>),
);

/**
 * Entity types in `entities` this build cannot revive, by name.
 *
 * The same story as `unreadableDimensionTypes`: a hand- or AI-authored `.rcam`
 * with a typo (File → Open does not schema-validate), or a file from a later
 * RapidCAM. Such geometry cannot be drawn or cut, and saying so beats it
 * vanishing — quietly, and permanently on the next save.
 */
/**
 * True when a raw entity from a file holds `null` anywhere inside it.
 *
 * The gap this closes: JSON has no NaN, so `{"x": null}` coerces to **0** in
 * arithmetic. The extent comes out finite, the finiteness guard below sees
 * nothing wrong, and the geometry lands silently at the origin — the worst of
 * the three outcomes, because a shape drawn in the wrong place gets CUT in the
 * wrong place. It used to be a pinned known limit awaiting per-field validation
 * on open.
 *
 * It does not need per-field validation, because inside an entity `null` is
 * never a legitimate value. The v3 schema permits it in exactly five places —
 * `stockRect`, `endPosition`, `toolChangePosition`, `flip`, `rotary` — every one
 * of them a document-level property, none inside an entity, all meaning
 * "absent". So a `null` reaching here says the file is wrong about this shape
 * without having to know which field it was. Verified against the schema and
 * against all twelve bundled examples, which contain no null inside any
 * entity, constraint, dimension, pattern or operation; `nullsInsideCollections`
 * in test/corruptFileData.test.ts keeps that true.
 */
export function hasNullField(o: unknown): boolean {
  if (o === null) return true;
  if (Array.isArray(o)) return o.some(hasNullField);
  if (typeof o === "object") return Object.values(o as object).some(hasNullField);
  return false;
}

/**
 * Raw entities from a file that carry a null where a value belongs.
 *
 * Filtered by `applyFile` at the point the file is read, NOT inside `restore`:
 * restore is the per-frame path of every move, rotate and scale drag, and a
 * recursive walk of every entity there is exactly the shape of the bug that
 * once made scale-drag 48x slower. A snapshot the app built cannot hold a null
 * anyway — only a file can.
 */
export function entitiesWithNullFields(entities: readonly unknown[]): number {
  return entities.filter(hasNullField).length;
}

/** True when any part of an entity's extent is NaN — corrupt numbers, not an empty shape. */
function hasNaNBounds(e: Entity): boolean {
  try {
    const b = e.bounds();
    return (
      Number.isNaN(b.min.x) ||
      Number.isNaN(b.min.y) ||
      Number.isNaN(b.max.x) ||
      Number.isNaN(b.max.y)
    );
  } catch {
    return true; // it could not even measure itself
  }
}

/**
 * Raw entities that revive to NaN bounds — corrupt numbers, not an empty shape.
 *
 * `restore` drops these silently (see {@link hasNaNBounds}), which is the worst
 * outcome: a hand- or AI-authored `.rcam` with a non-numeric coordinate loads
 * without the shape and without a word, so a part is cut without that feature.
 * Counted here so the open path can say so — mirroring
 * {@link entitiesWithNullFields}, which counts the other class of drop (a null
 * where a value belongs). A null-bearing entity is excluded: `applyFile` removes
 * it before `restore` ever sees it, and `entitiesWithNullFields` already counts
 * it.
 */
export function entitiesWithNaNGeometry(entities: readonly unknown[]): number {
  let n = 0;
  for (const raw of entities) {
    if (hasNullField(raw)) continue;
    const e = entityFromSnapshot(raw as EntitySnapshot);
    if (e && hasNaNBounds(e)) n++;
  }
  return n;
}

/**
 * Every entity id a feature or a pattern owns, as a set.
 *
 * Used by `computeEntityDofStatus` to decide which geometry is driven by
 * something other than the constraint solver, and so should read as `defined`
 * rather than loose — an inserted gear must not render blue for want of a
 * constraint it was never going to have.
 *
 * Exported rather than inlined so that the rule has ONE statement. It is the
 * kind of thing that grows a second copy the moment another caller needs it,
 * and a table that exists twice is this repo's most reliable source of bugs.
 */
export function controlledEntityIds(doc: {
  features: readonly FeatureInstance[];
  groups: readonly GroupDef[];
  patterns: readonly { instanceIds: readonly (readonly EntityId[])[] }[];
}): Set<EntityId> {
  const out = new Set<EntityId>();
  for (const f of doc.features) {
    const g = doc.groups.find((gr) => gr.id === f.groupId);
    if (g) for (const id of g.entityIds) out.add(id);
  }
  for (const p of doc.patterns) {
    for (const inst of p.instanceIds) for (const id of inst) out.add(id);
  }
  return out;
}

export function unreadableEntityTypes(entities: readonly { type?: string }[]): string[] {
  const bad = new Set<string>();
  for (const e of entities) if (!KNOWN_ENTITY_TYPES.has(String(e.type))) bad.add(String(e.type));
  return [...bad].sort();
}

/** A new document's stock thickness (mm), and what a file's unreadable one becomes. */
export const DEFAULT_STOCK_THICKNESS = 10;

/**
 * A new document's joint fit allowance (mm), and what a file without one reads as.
 *
 * There is no standard number: makers measure the board and cut a test strip of
 * slots around it. 0.1 is the starting point the Sliding-Lid Box already used
 * for its joint clearance; 0, the finger box's old default, makes joints that
 * will not close in real plywood.
 */
export const DEFAULT_FIT_ALLOWANCE = 0.1;

export class CADDocument {
  canvas: CanvasSize;
  /** Unit the UI presents values in. Geometry is always stored in mm. */
  displayUnit: Unit;
  /** Thickness of the stock material in mm — used as a reference for through-cuts. */
  stockThickness = DEFAULT_STOCK_THICKNESS;
  /**
   * Extra room (mm) a joint leaves between a part and the slot it fits into,
   * one figure for the whole project because it belongs to the material and the
   * machine, not to one joint. Generators bind their joint clearance to it (the
   * `fit` keyword), so finding the right fit once refits every joint.
   */
  fitAllowance = DEFAULT_FIT_ALLOWANCE;
  /**
   * What the board is, or undefined when nobody has said. Not read by anything
   * that cuts: choosing it WRITES the published numbers into the job's tools
   * and toolpaths (`cam/applyMaterial.ts`), and every new tool copy takes them
   * on the way in (`adoptTool`/`embedTool`). So a job's G-code never depends on
   * this field, only on what choosing it set, which is what the file records.
   */
  material: MaterialId | undefined = undefined;
  /**
   * Incrementing serial counter (the `counter`/`serial`/`seq` built-in keywords).
   * A user-facing serial number: bumped by the Settings "+1" button, serialized in
   * `.rcam` projects and undo snapshots. Default 1.
   */
  counter = 1;
  /**
   * Optional positioned flat stock within the work area (`canvas`). `null` (the
   * default/legacy) = the stock fills the work area. When set, the material is this
   * rectangle: the canvas can be larger (room for fixtures) and the WCS origin is
   * relative to the stock. Ignored for a rotary cylinder. See {@link StockRect}.
   */
  stockRect: StockRect | null = null;
  /** Extra sheets of the same blank, laid out beside the stock. See {@link NestSheets}. */
  nestSheets: NestSheets | null = null;
  /**
   * How the cuts are shown. Saved with the design but no part of it, so it is not in
   * {@link snapshot}: undoing an edit must not move the user's slider.
   */
  cutsView: CutsViewSetting | null = null;
  /** Boards beside the stock, each with its own thickness. See {@link Board}. */
  boards: Board[] = [];
  /**
   * Transient, never saved: parts a generator rebuild kept where they had been
   * put (nested, dragged) that came out BIGGER than the space they were put in,
   * each as its entity ids. The next solve hands them to the app, which asks
   * whether they now crowd a neighbour or run past the stock and, if so, offers
   * to nest again (generators/keepPlacement.ts, cam/nest/outgrown.ts).
   *
   * On the document because every rebuild path ends in a solve (Edit…, a stock
   * or variable change, a plugin), and the document is what all of them share.
   */
  outgrownParts: string[][] = [];
  /**
   * Transient, never saved: shapes someone added to a generated part that has
   * just been rebuilt, and the outline each was on; null when that part is gone
   * or could not be followed. After the next solve (which may move one, to meet
   * a dimension) the app names those that are no longer on their part: they are
   * still in their toolpaths, and would cut whatever lies there now
   * (generators/addedShapes.ts).
   */
  addedToCheck: { id: string; on: string | null }[] = [];
  /**
   * Transient, never saved: features that a stock or variable change has just
   * rebuilt without something they need, by id. After the next solve the app says
   * so (cam/lint.ts `partProblems`).
   */
  problemsToTell: string[] = [];
  /**
   * The material as a first-class {@link Stock} — a derived view. Size comes from
   * `stockRect` when set, else the whole `canvas`; thickness from `stockThickness`;
   * `cylinder` for a rotary rod (its unrolled surface is the canvas, so
   * diameter = wrapped-canvas-dimension / π). Read this — and {@link stockFootprint}
   * — instead of `canvas`/`stockThickness` in CAM, preview, and bounds code.
   */
  /** Whether this document outputs to a beam head — flat laser or laser-rotary.
   *  Prefer this over `machineKind === "laser"`; see {@link isLaser}. */
  get isLaser(): boolean {
    return isLaser(this.machineKind);
  }
  /** Whether the stock is a cylinder and the canvas its unrolled surface.
   *  Prefer this over `machineKind === "mill-rotary"`; see {@link isRotary}. */
  get isRotary(): boolean {
    return isRotary(this.machineKind);
  }
  /** Whether this document outputs to a tufting gun; see {@link isTufting}. */
  get isTufting(): boolean {
    return isTufting(this.machineKind);
  }
  get stock(): Stock {
    if (isRotary(this.machineKind)) {
      const wrapX = this.rotary?.wrapAxis === "x";
      const length = wrapX ? this.canvas.height : this.canvas.width;
      const circumference = wrapX ? this.canvas.width : this.canvas.height;
      return {
        kind: "cylinder",
        length,
        diameter: circumference / Math.PI,
        wall: this.stockThickness,
      };
    }
    const r = this.stockRect;
    return {
      kind: "box",
      width: r?.width ?? this.canvas.width,
      height: r?.height ?? this.canvas.height,
      thickness: this.stockThickness,
    };
  }
  /**
   * Work-coordinate-system origin expressed as named positions.
   * Default = front-left-top (the most common CNC router convention).
   */
  origin: OriginDef = { x: "left", y: "front", z: "top" };
  /**
   * Which machine the document outputs for. Default "mill" (spindle + Z). When
   * "laser", export routes through the laser generator (beam on/off, no Z) and
   * the toolpath UI shows power/passes instead of spindle/depth. See
   * {@link MachineKind}.
   */
  machineKind: MachineKind = "mill";
  /**
   * Optional end-of-program park position (work coords, mm). When set, the
   * G-code rapids here at safe Z before M30; `null` leaves the tool where the
   * last toolpath ended. Defaults to off.
   */
  endPosition: EndPosition | null = null;
  /**
   * Optional park position (work coords, mm) the tool rapids to at safe Z before
   * a *manual* tool change, so the operator can reach the spindle. `null` leaves
   * the tool over the work. Ignored with an automatic tool changer and on lasers.
   */
  toolChangePosition: EndPosition | null = null;
  /**
   * Double-sided machining setup, or `null` (the default) for single-sided work.
   * When set, operations may carry a `face` and export produces a top-side and a
   * (mirrored) bottom-side program. See {@link FlipSettings} and cam/flip.ts.
   */
  flip: FlipSettings | null = null;
  /**
   * Per-job cylinder parameters for a rotary machine (see {@link MachineKind}),
   * or `null` when unset — in which case a rotary export falls back to
   * {@link RotarySettings} defaults derived from the stock. Ignored unless
   * {@link isRotary}. Not combinable with `flip`. See cam/klein.ts.
   */
  rotary: RotarySettings | null = null;
  /**
   * Optional job metadata (job name, revision, notes). Informational only —
   * serialized when non-empty and emitted in the G-code header. See
   * {@link DocMetadata}.
   */
  metadata: DocMetadata = {};

  entities: Entity[] = [];
  groups: GroupDef[] = [];
  blockDefinitions: BlockDefinition[] = [];
  features: FeatureInstance[] = [];
  patterns: PatternDef[] = [];
  /** Transient drawing scope. Never save a mode that could add cuts on open. */
  editingPatternId: string | null = null;

  get editingPattern(): PatternDef | undefined {
    return this.editingPatternId ? this.patterns.find(p => p.id === this.editingPatternId) : undefined;
  }

  /** A linked row is one unit. A partial cut/delete must be made independent first. */
  partialPatternSelection(): boolean {
    if (!this.patterns.length) return false;
    const going = new Set(this.selected.filter(e => !e.locked).map(e => e.id));
    return this.patterns.some(p => p.kind !== "hex" && p.instanceIds.some(row =>
      row.some(id => going.has(id)) && row.some((id, i) => !going.has(id) && !going.has(p.sourceIds[i]))));
  }
  /**
   * Finger joints between pairs of edges (see model/fingerJoint.ts). The truth
   * for every jointed edge: shapes only carry a runtime copy, which
   * {@link syncJoints} writes.
   */
  fingerJoints: FingerJointDef[] = [];
  /** Joints that could not be built on the last sync, and why. Not saved. */
  fingerJointProblems: Map<string, JointSyncProblem> = new Map();
  layers: LayerDef[] = [defaultLayer()];
  activeLayerId: string = DEFAULT_LAYER_ID;
  constraints: Constraint[] = [];
  dimensions: Dimension[] = [];
  variables: Variable[] = [];
  /** Headless parametric bindings (formula → an entity's scalar DOF). */
  bindings: ScalarBinding[] = [];
  isConstructionMode = false;

  /** Individually selected point DOFs (in addition to whole-entity selection). */
  selectedPoints: PointRef[] = [];
  /** Selected rectangle and polyline sides for line-type constraints. */
  selectedSegments: SegmentRef[] = [];
  /** Selected constraint ID, or null. */
  selectedConstraintId: string | null = null;
  /** Selected dimension ID, or null. */
  selectedDimensionId: string | null = null;
  /**
   * The blocks the user is currently inside, OUTERMOST FIRST. Empty when not in
   * Edit Block; one entry for a top-level block; deeper as the user
   * double-clicks into nested children (plan §14.7).
   *
   * A path, not a single id: Escape pops one level and the breadcrumb shows
   * where you are. Every block on it is unfrozen (`rigid = false`) while it is
   * on the path. In-memory only — it is in the undo snapshot but never in the
   * `.rcam`, which writes the FROZEN form instead (see `serializeDoc`).
   */
  editingBlockPath: string[] = [];

  /**
   * What the last {@link restore} had to fix in the block tree, empty when the
   * document arrived well-formed. Read by the import path so a repaired file can
   * say so rather than silently differing from what was on disk.
   */
  blockTreeRepairs: string[] = [];

  /** The block the user is directly inside — the innermost on the edit path. */
  get editingBlock(): string | null {
    return this.editingBlockPath.length > 0
      ? this.editingBlockPath[this.editingBlockPath.length - 1]
      : null;
  }

  /** True when `groupId` is being edited, or is an ancestor that is. */
  isEditingBlock(groupId: string): boolean {
    return this.editingBlockPath.includes(groupId);
  }

  operations: CAMOperation[] = [];

  /**
   * Tool definitions embedded in this document. Operations reference these by
   * `toolId`; a single entry can drive many ops (see {@link resolveOpTool}).
   * Populated when a tool is loaded from the library into an operation.
   */
  tools: ToolDef[] = [];

  /** Entity IDs to highlight in the toolpath colour while a toolpath dialog is open. Null = no dialog open. */
  toolpathHighlightIds: Set<string> | null = null;
  /** Colour to draw highlighted toolpath entities in. Null = use the default toolpath highlight colour. */
  toolpathHighlightColor: string | null = null;
  /**
   * Operation ids whose cutter paths are hidden on the 2-D canvas (the eye on
   * the toolpath card). Transient view state — announced with
   * {@link emitViewChange}, never written to `.rcam`. The global View ▸
   * Toolpaths switch hides ALL paths; this hides one op's path beneath it.
   */
  hiddenBackplotOpIds: Set<string> = new Set();
  /**
   * Every operation's cutter path, backplotted from its POSTED program — one
   * entry per op, in list order, in CANVAS coordinates.
   *
   * Highlighting an op used to shade the geometry it was assigned and stop
   * there, which answers "what did I pick" but not "where does the tool go" —
   * so the offset side, the lead-ins, the tabs and the ramps were visible only
   * in the 3-D view, or not at all. Parsing the posted G-code rather than
   * re-deriving the path is the point: a backplot that came from a separate
   * computation can disagree with what the machine is sent, and then the
   * picture is worse than none. Same reasoning as the 3-D preview's.
   *
   * ALL of them are drawn, not just the selected one. Drawing only the
   * selected op's path made the feature unfindable — reported verbatim, "I
   * don't know where to look for toolpath visualization if you did that" — and
   * it is not what a CAM user expects: Vectric and Fusion both show the job's
   * paths together and emphasise the one you are working on. See
   * {@link toolpathBackplotFocusId}.
   *
   * Transient, like the two fields above: announced with
   * {@link emitViewChange}, never written to `.rcam`.
   */
  toolpathBackplots: BackplotLayer[] = [];

  /**
   * The operation drawn at full strength, over the rest. Null = nothing
   * selected, and every path is drawn at the same faint weight.
   *
   * Separate from {@link toolpathBackplots} on purpose: selecting a row must
   * re-emphasise instantly, and the paths themselves arrive from a worker on a
   * debounce. One scalar means a click never waits on a post.
   */
  toolpathBackplotFocusId: string | null = null;
  /** The others picked along with {@link toolpathBackplotFocusId}, in front as well. */
  toolpathBackplotFocusMore: ReadonlySet<string> | null = null;

  /** Is this toolpath's path one of those drawn in front? */
  isToolpathInFront(opId: string): boolean {
    return opId === this.toolpathBackplotFocusId || !!this.toolpathBackplotFocusMore?.has(opId);
  }

  /**
   * When set, left-clicks on the canvas are routed here (world coords) instead
   * of the active tool. Return true to consume the click. Used by the toolpath
   * dialog's region-pick mode.
   */
  regionPickHandler: ((world: Vec2) => boolean) | null = null;
  /** Called with the cursor's world position while region-pick mode is active. */
  regionHoverHandler: ((world: Vec2) => void) | null = null;
  /** Selected regions to shade — each entry is a ring list (ring 0 = outer, rest = holes). */
  regionPickFills: Vec2[][][] | null = null;
  /** Region under the cursor in region-pick mode (same ring format). */
  regionPickHoverFill: Vec2[][] | null = null;

  private listeners = new Set<ChangeListener>();

  constructor(canvas: CanvasSize, displayUnit: Unit = "mm") {
    this.canvas = canvas;
    this.displayUnit = displayUnit;
    this.entities.push(new PointEntity({ x: 0, y: 0 }, ORIGIN_ENTITY_ID));
  }

  // --- change notification -------------------------------------------------
  onChange(cb: ChangeListener): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }
  /** The document changed: repaint, and the file now has unsaved work. */
  emitChange(): void {
    for (const cb of this.listeners) cb(false);
  }

  /**
   * View state parked on the document changed: repaint, but the file does NOT
   * have unsaved work.
   *
   * `toolpathHighlightIds`, `toolpathHighlightColor` and the `regionPick*`
   * fields are transient — they exist so the renderer can shade the geometry a
   * toolpath touches, and nothing in `.rcam` records them. Announcing them
   * through `emitChange` put a `●` beside the project name for clicking a
   * toolpath row, opening and CANCELLING a toolpath dialog, or running a
   * pre-flight check. Clicking the row a second time cleared the highlight and
   * left the `●` there, because the flag latches: the marker then claimed
   * unsaved work over a document byte-identical to the one that was loaded.
   *
   * The `●` is the only thing that says whether Ctrl+S is needed, so a false
   * one costs more than it looks — it trains the reader to ignore the true one.
   */
  emitViewChange(): void {
    for (const cb of this.listeners) cb(true);
  }

  // --- entity management ---------------------------------------------------
  /**
   * The state a newly drawn entity inherits: the active layer, construction
   * mode, and membership of the block currently being edited.
   *
   * Shared by {@link add} and {@link addSelected} because they had drifted into
   * two copies of the first two rules and would have become three with the
   * third. Geometry drawn inside Edit Block JOINS that block, as AutoCAD BEDIT
   * does — it used to land silently outside, so a line drawn while editing was
   * simply not part of the block when it re-froze.
   *
   * Materialisation paths (insert, re-materialize) push onto `entities`
   * directly and deliberately bypass this.
   */
  private adopt(e: Entity): void {
    if (e.layerId === DEFAULT_LAYER_ID && this.activeLayerId !== DEFAULT_LAYER_ID) {
      e.layerId = this.activeLayerId;
    }
    if (this.isConstructionMode && !e.isConstruction) {
      e.isConstruction = true;
    }
    this.joinEditedBlock(e);
  }

  private joinEditedBlock(e: Entity): void {
    const editing = this.editingBlock;
    if (editing !== null) {
      const blk = this.groups.find((g) => g.id === editing);
      if (blk && !blk.entityIds.includes(e.id)) blk.entityIds.push(e.id);
    }
  }

  add<T extends Entity>(e: T, drawn = false): T {
    this.adopt(e);
    if (drawn) this.joinEditedPattern(e);
    this.entities.push(e);
    this.emitChange();
    return e;
  }
  /**
   * Add a piece or a copy of a shape already in the drawing, with the layer and the
   * construction flag it was given from that shape. {@link add} is for a NEW shape and
   * puts it on the active layer: a line on the default layer, trimmed in two while
   * another layer was active, had its second half land there, and in construction mode
   * that half stopped being cut.
   */
  addPiece<T extends Entity>(e: T): T {
    this.joinEditedBlock(e);
    this.entities.push(e);
    this.emitChange();
    return e;
  }
  private joinEditedPattern(e: Entity): void {
    // Only freshly drawn shapes enter this scope. Imports, paste, generated
    // copies and construction guides must never silently add machining.
    const master = this.editingPattern;
    if (master && !e.isConstruction && !this.layerFor(e).fixture && !master.sourceIds.includes(e.id) &&
      (!this.editingBlock || this.editingBlock === master.masterGroupId)) {
      master.sourceIds.push(e.id);
      const group = this.groups.find(g => g.id === master.masterGroupId);
      if (group && !group.rigid && !group.entityIds.includes(e.id)) group.entityIds.push(e.id);
    }
  }
  /** Add an entity and make it the sole selection (used right after drawing it). */
  addSelected(e: Entity, drawn = true): Entity {
    for (const ent of this.entities) ent.selected = false;
    this.selectedPoints = [];
    this.selectedSegments = [];
    this.adopt(e);
    if (drawn) this.joinEditedPattern(e);
    this.entities.push(e);
    e.selected = true;
    this.emitChange();
    return e;
  }
  remove(e: Entity | EntityId): void {
    const id = typeof e === "string" ? e : e.id;
    if (id === ORIGIN_ENTITY_ID) return;
    const i = this.entities.findIndex((x) => x.id === id);
    if (i >= 0) {
      this.entities.splice(i, 1);
      this.pruneReferences();
      this.emitChange();
    }
  }
  /** The user's geometry on a layer — the hidden origin is not an object. */
  entitiesOnLayer(layerId: string): Entity[] {
    return this.entities.filter((e) => e.layerId === layerId && e.id !== ORIGIN_ENTITY_ID);
  }

  /**
   * Move the given entities to `targetLayerId`.
   *
   * Rejects invalid target layer IDs and excludes the hidden WCS origin.
   * Emits a change notification when at least one entity was changed.
   * Returns the count of moved entities.
   */
  moveEntitiesToLayer(entitiesOrIds: (Entity | string)[], targetLayerId: string): number {
    if (!this.layers.some((l) => l.id === targetLayerId)) return 0;
    const ids = new Set(entitiesOrIds.map((e) => (typeof e === "string" ? e : e.id)));
    ids.delete(ORIGIN_ENTITY_ID);
    let count = 0;
    for (const e of this.entities) {
      if (ids.has(e.id) && e.layerId !== targetLayerId) {
        e.layerId = targetLayerId;
        count++;
      }
    }
    if (count > 0) {
      this.emitChange();
    }
    return count;
  }

  /**
   * Delete a layer and everything drawn on it.
   *
   * This lived in `layersBar` as three lines that filtered `entities` and
   * `layers` directly, and every one of them was wrong in a way only driving
   * the app showed:
   *
   *   - **It deleted the origin.** Every document carries a hidden PointEntity
   *     on `layer-0`, so deleting the default layer took the datum with it —
   *     the solver stopped anchoring the sketch and the origin marker vanished.
   *   - **It left every reference dangling.** Bypassing `pruneReferences` left
   *     constraints and dimensions pointing at deleted geometry (a dimension
   *     that draws nothing yet stays in the saved file) and toolpaths still
   *     listing entity ids that no longer exist — the very toolpaths the
   *     confirmation had just warned about.
   *   - **It counted the origin as an object**, so the confirmation said
   *     "contains 2 objects" for a layer holding one, and would have claimed
   *     one object for an empty `layer-0`.
   *
   * It belongs here because it is a document operation with an invariant to
   * keep, not a button's private business.
   */
  removeLayer(layerId: string): { removed: number; why: string | null } {
    if (this.layers.length <= 1) return { removed: 0, why: "A document needs at least one layer." };
    if (!this.layers.some((l) => l.id === layerId)) return { removed: 0, why: "No such layer." };

    const doomed = new Set(this.entitiesOnLayer(layerId).map((e) => e.id));
    this.entities = this.entities.filter((e) => !doomed.has(e.id));
    this.layers = this.layers.filter((l) => l.id !== layerId);

    // The origin has to live on a layer that exists. It is never deleted, so it
    // moves rather than going down with the one it happened to sit on.
    const survivor = this.layers[0].id;
    for (const e of this.entities) if (e.layerId === layerId) e.layerId = survivor;
    if (this.activeLayerId === layerId) this.activeLayerId = survivor;

    this.pruneReferences();
    this.emitChange();
    return { removed: doomed.size, why: null };
  }

  /**
   * Delete the selection. Locked entities survive — locking has to mean
   * something once the design tree can put one in the selection that the canvas
   * would never have let you click.
   */
  removeSelected(): void {
    if (this.partialPatternSelection()) return;
    const before = this.entities.length;
    this.entities = this.entities.filter(
      (e) => !e.selected || e.locked || e.id === ORIGIN_ENTITY_ID,
    );
    if (this.entities.length !== before) {
      this.pruneReferences();
      this.emitChange();
    }
  }
  /**
   * Reset to an empty document. Clears *every* mutable field — geometry,
   * constraints, dimensions, variables/bindings, groups, patterns, layers, and
   * CAM state (operations, tools, job metadata) — so a New Project can't inherit
   * the previous drawing's toolpaths or variables. Document-level settings
   * (canvas/units/origin/machine) are reset to defaults here and then overwritten
   * by the caller's chosen values (see ProjectManager.openSetupDialog).
   *
   * NOTE: keep this in sync with the fields captured by {@link snapshot} — any
   * new persisted field must be reset here too, or it leaks across New Project.
   */
  clear(): void {
    this.entities = [new PointEntity({ x: 0, y: 0 }, ORIGIN_ENTITY_ID)];
    this.constraints = [];
    this.dimensions = [];
    this.variables = [];
    this.bindings = [];
    this.groups = [];
    this.features = [];
    this.patterns = [];
    this.editingPatternId = null;
    this.fingerJoints = [];
    this.fingerJointProblems = new Map();
    this.layers = [defaultLayer()];
    this.activeLayerId = DEFAULT_LAYER_ID;
    this.operations = [];
    this.tools = [];
    this.endPosition = null;
    this.toolChangePosition = null;
    this.flip = null;
    // A nest is a property of the drawing it laid out: left set, the blank
    // project opened as "Sheet 1 of 2 / Sheet 2 of 2", posted a zip, and Send
    // to machine refused it as multi-sheet.
    this.nestSheets = null;
    this.cutsView = null;
    this.boards = [];
    this.outgrownParts = [];
    this.addedToCheck = [];
    this.problemsToTell = [];
    this.blockDefinitions = [];
    this.editingBlockPath = [];
    // Document settings, back to a fresh document's. The New Project dialog
    // overwrites these straight after; anything it doesn't set must not be the
    // previous project's. Only `canvas` stays — it has no default to return to,
    // and the dialog derives it from the stock.
    this.displayUnit = "mm";
    this.stockThickness = DEFAULT_STOCK_THICKNESS;
    this.fitAllowance = DEFAULT_FIT_ALLOWANCE;
    this.material = undefined;
    this.stockRect = null;
    this.origin = { x: "left", y: "front", z: "top" };
    this.machineKind = "mill";
    this.rotary = null;
    this.metadata = {};
    this.counter = 1;
    this.isConstructionMode = false;
    this.selectedPoints = [];
    this.selectedSegments = [];
    this.selectedConstraintId = null;
    this.selectedDimensionId = null;
    // Transient dialog/highlight state must not survive a document swap.
    this.toolpathHighlightIds = null;
    this.toolpathHighlightColor = null;
    this.toolpathBackplots = [];
    this.toolpathBackplotFocusId = null;
    this.toolpathBackplotFocusMore = null;
    this.regionPickHandler = null;
    this.regionHoverHandler = null;
    this.regionPickFills = null;
    this.regionPickHoverFill = null;
    this.emitChange();
  }

  /** Drop constraints/dimensions/point-selections/patterns that reference removed entities. */
  pruneReferences(regenerating?: PatternDef): void {
    const ids = new Set(this.entities.map((e) => e.id));
    // Deleting a master feature deletes its column, never a neighbouring
    // feature. Propagate down chains before pruning constraints and CAM.
    let removedColumn = false;
    let changed: boolean;
    do {
      changed = false;
      for (const p of this.patterns) {
        if (p === regenerating || p.kind === "hex") continue;
        for (let i = p.sourceIds.length - 1; i >= 0; i--) {
          if (ids.has(p.sourceIds[i])) continue;
          p.sourceIds.splice(i, 1);
          for (const row of p.instanceIds) ids.delete(row.splice(i, 1)[0]);
          changed = removedColumn = true;
        }
      }
    } while (changed);
    if (removedColumn) {
      this.entities = this.entities.filter(e => ids.has(e.id));
      this.patterns = this.patterns.filter(p => p.sourceIds.length > 0);
      if (!this.editingPattern) this.editingPatternId = null;
    }
    // STOCK_ENTITY_ID is never in `this.entities` (see its doc comment) — it's
    // resolved on demand, not removable, so a dimension anchored to it is never
    // "orphaned". Without this, deleting ANY unrelated entity would silently
    // drop every stock-anchored dimension the next time this runs.
    // Applied to EVERY reference, not just a dimension's points. The exemption
    // used to cover `d.points` alone, so a constraint or dimension anchored to a
    // stock EDGE (`__stock__#mid_b`, which arrives here in `entities`) was
    // silently destroyed the next time any unrelated entity was deleted —
    // exactly the failure this guard was written to prevent, missed on the two
    // paths that carry an edge reference. `lineRefEntityId` strips the `#edge`
    // suffix so the check asks about the entity, not the edge.
    const stillExists = (ref: EntityId) => {
      const id = lineRefEntityId(ref);
      return id === STOCK_ENTITY_ID || isBlockRef(this, id) || ids.has(id);
    };
    this.constraints = this.constraints.filter((c) => constraintEntityIds(c).every(stillExists));
    this.dimensions = this.dimensions.filter(
      (d) => d.entities.every(stillExists) && d.points.every((p) => stillExists(p.entityId)),
    );
    this.bindings = this.bindings.filter((b) => ids.has(b.entityId));
    this.selectedPoints = this.selectedPoints.filter((p) => ids.has(p.entityId));
    this.selectedSegments = this.selectedSegments.filter((s) => ids.has(s.entityId));
    if (
      this.selectedConstraintId &&
      !this.constraints.find((c) => c.id === this.selectedConstraintId)
    )
      this.selectedConstraintId = null;
    if (this.selectedDimensionId && !this.dimensions.find((d) => d.id === this.selectedDimensionId))
      this.selectedDimensionId = null;
    // A deleted row is a suppressed step. Never recreate its cuts on reopen.
    this.patterns = this.patterns.filter((p) => {
      if (p === regenerating) return true;
      const keys = patternKeys(p);
      if (p.kind !== "hex" && keys && keys.length === p.instanceIds.length) {
        // Low-level geometry replacement (e.g. trim) can still remove a
        // single entity. Isolate just that damaged row, never the whole array.
        const gone = new Set(p.instanceIds.filter(row => row.some(id => !ids.has(id))));
        if (gone.size) {
          const detached = new Set<string>();
          p.instanceIds.forEach((row, i) => {
            if (!gone.has(row)) return;
            if (row.some(id => ids.has(id))) {
              p.detachedKeys ??= [];
              p.detachedKeys.push(keys[i]);
              for (const id of row) if (ids.has(id)) detached.add(id);
            } else {
              p.suppressedKeys ??= [];
              p.suppressedKeys.push(keys[i]);
            }
          });
          const removed = new Set([...gone].flat());
          const known = new Set([...ids, ...removed]);
          keepFollowingPattern(this.operations, p, removed, known, this.patterns);
          if (detached.size) keepPatternTargets(this.operations, p, known, this.patterns, detached);
          p.instanceKeys = keys.filter((_, i) => !gone.has(p.instanceIds[i]));
          p.instanceIds = p.instanceIds.filter(row => !gone.has(row));
          if (p.copySnapshot !== undefined)
            p.copySnapshot = computeSourceSnapshot(this.entities, p.instanceIds.flat());
        }
      }
      if (p.sourceIds.every((id) => ids.has(id)) && p.instanceIds.every((row) => row.every((id) => ids.has(id)))) {
        return true;
      }
      keepPatternTargets(this.operations, p, new Set([...ids, ...p.sourceIds, ...p.instanceIds.flat()]), this.patterns);
      return false;
    });
    // A joint whose SHAPE is gone goes with it, and its partner's edge is plain
    // again. (A shape that is still here but lost the EDGE keeps the joint, which
    // reports itself broken — it is never re-pointed at another edge.)
    if (this.fingerJoints.length) {
      this.fingerJoints = this.fingerJoints.filter((j) => ids.has(j.a.entityId) && ids.has(j.b.entityId));
      this.syncJoints();
    }
    // Drop dangling entity refs from CAM operations so a removed entity — e.g. a
    // pattern instance when a count shrinks — leaves the toolpath consistent.
    for (const op of this.operations) {
      const had = op.entityIds;
      op.entityIds = had.filter((id) => ids.has(id));
      // Asked before the groups are trimmed below: whose shapes these were (see emptiedFrom).
      if (had.length > 0 && op.entityIds.length === 0) {
        const of = this.groups.find((g) => g.entityIds.some((id) => had.includes(id)));
        op.emptiedFrom = of && this.features.find((f) => f.groupId === of.id)?.id;
      }
      if (op.islandIds) op.islandIds = op.islandIds.filter((id) => ids.has(id));
    }
    // Trim groups to surviving members (replacing only the id array so a held
    // GroupDef reference — e.g. during a generator regeneration — stays live),
    // drop groups left empty, and drop generator features whose backing group
    // is gone: a feature whose geometry was entirely deleted must not linger
    // invisibly in the document and its saved files.
    for (const g of this.groups) g.entityIds = g.entityIds.filter((id) => ids.has(id));
    // A block is empty when its whole SUBTREE is empty, not when its own
    // `entityIds` are: a parent holding nothing but nested child blocks is a
    // legitimate container (plan §14.1), and the old test deleted it — taking
    // its children's parent pointer with it — the first time anything was
    // removed. Testing the subtree also keeps this a single pass: a surviving
    // group's ancestors all survive, so no parent pointer is left dangling.
    this.groups = this.groups.filter((g) => blockSubtreeEntityIds(this, g).length > 0);
    const groupIds = new Set(this.groups.map((g) => g.id));
    // A parent pointer into a group that is gone (a hand-written or migrated
    // file, or a group deleted by another path) promotes the child to top level
    // rather than leaving it unreachable.
    for (const g of this.groups) {
      if (g.parentGroupId !== undefined && !groupIds.has(g.parentGroupId)) {
        g.parentGroupId = undefined;
      }
    }
    this.features = this.features.filter((f) => groupIds.has(f.groupId));
    // Drop key mappings to deleted entities so a regeneration re-creates the
    // keyed entity fresh instead of pairing with a dead id.
    for (const f of this.features) {
      if (!f.keyIds) continue;
      for (const k of Object.keys(f.keyIds)) {
        if (!ids.has(f.keyIds[k])) delete f.keyIds[k];
      }
    }
    this.pruneBlockDefinitions();
  }

  /**
   * Drop linked block definitions that no group references. A definition is
   * shared state (a snapshot of members + origin), so it is only meaningful
   * while at least one linked instance points at it; Explode / Remove otherwise
   * leave an orphan, which would then be serialised into every save.
   */
  pruneBlockDefinitions(): void {
    // REACHABILITY, not a direct reference count: a nested definition is
    // referenced by another DEFINITION's `children`, never by a group, so a
    // membership test alone would delete every child definition the first time
    // anything was pruned — and take the nesting with it (plan §14.4).
    const referenced = reachableDefinitionIds(
      this,
      this.groups.map((g) => g.definitionId).filter((id): id is string => id !== undefined),
    );
    this.blockDefinitions = this.blockDefinitions.filter((d) => referenced.has(d.id));
  }

  // --- patterns ------------------------------------------------------------
  /** Use the same baseline for engine-created patterns, direct additions
   * and files predating linked copies. Never overwrite a saved checksum. */
  initializePatternLinks(p: PatternDef): void {
    if (p.kind === "hex") return;
    p.sourceSnapshot ??= computeSourceSnapshot(this.entities, p.sourceIds, p.boundaryId);
    p.copySnapshot ??= computeSourceSnapshot(this.entities, p.instanceIds.flat());
    if (!p.masterGroupId) {
      const sources = new Set(p.sourceIds);
      const group = this.groups.find(
        g => g.entityIds.length === sources.size && g.entityIds.every(id => sources.has(id)),
      );
      if (group) p.masterGroupId = group.id;
    }
  }

  addPattern<T extends PatternDef>(p: T): T {
    this.initializePatternLinks(p);
    this.patterns.push(p);
    this.emitChange();
    return p;
  }
  removePattern(id: string): void {
    if (this.editingPatternId === id) this.editingPatternId = null;
    const pat = this.patterns.find((p) => p.id === id);
    if (pat) keepPatternTargets(this.operations, pat, new Set(this.entities.map((e) => e.id)), this.patterns);
    this.patterns = this.patterns.filter((p) => p.id !== id);
    this.emitChange();
  }
  updatePattern(
    id: string,
    patch: Partial<Pick<PatternDef, "instanceIds" | "instanceKeys" | "params" | "sourceSnapshot">>,
  ): void {
    const p = this.patterns.find((x) => x.id === id);
    if (p) Object.assign(p, patch);
    this.emitChange();
  }
  /**
   * Swap an existing instance entity's geometry for `replacement` while keeping
   * its id (and selection), without pruning references. Pattern regeneration
   * uses this so constraints, dimensions, and CAM ops pointing at a surviving
   * copy keep resolving across a regen — only genuinely removed instances are
   * pruned (via batchRemove). Does not emit; the caller batches the change.
   */
  replaceInstanceEntity(id: EntityId, replacement: Entity, position?: number): void {
    // id is readonly at the type level; this is the one sanctioned place we
    // reuse an id so references to a regenerated instance survive.
    (replacement as { id: EntityId }).id = id;
    const idx = position ?? this.entities.findIndex((e) => e.id === id);
    if (idx === -1) {
      this.entities.push(replacement);
      return;
    }
    replacement.selected = this.entities[idx].selected;
    // A name someone gave it outlasts the rebuild; the generator's own is only a default.
    replacement.name = this.entities[idx].name ?? replacement.name;
    this.entities[idx] = replacement;
  }
  /** Return the pattern that contains this entity (as source or instance), or null. */
  patternOf(entityId: EntityId): PatternDef | null {
    for (const p of this.patterns) {
      if (p.sourceIds.includes(entityId)) return p;
      if (p.instanceIds.some((inst) => inst.includes(entityId))) return p;
    }
    return null;
  }
  /**
   * Remove multiple entities in one pass, call pruneReferences once, then emit.
   * Used by the pattern dialog when replacing old instances with new ones.
   */
  batchRemove(ids: Iterable<EntityId>, regenerating?: PatternDef): void {
    const toRemove = new Set(ids);
    toRemove.delete(ORIGIN_ENTITY_ID);
    const before = this.entities.length;
    this.entities = this.entities.filter((e) => !toRemove.has(e.id));
    if (this.entities.length !== before) {
      this.pruneReferences(regenerating);
      this.emitChange();
    }
  }

  // --- constraints ---------------------------------------------------------
  addConstraint(c: Constraint): Constraint {
    this.constraints.push(c);
    this.emitChange();
    return c;
  }
  removeConstraint(id: string): void {
    const before = this.constraints.length;
    this.constraints = this.constraints.filter((c) => c.id !== id);
    if (this.constraints.length !== before) {
      if (this.selectedConstraintId === id) this.selectedConstraintId = null;
      this.emitChange();
    }
  }

  // --- dimensions ----------------------------------------------------------
  addDimension(d: Dimension): Dimension {
    this.dimensions.push(d);
    this.emitChange();
    return d;
  }
  removeDimension(id: string): void {
    const before = this.dimensions.length;
    this.dimensions = this.dimensions.filter((d) => d.id !== id);
    if (this.dimensions.length !== before) {
      if (this.selectedDimensionId === id) this.selectedDimensionId = null;
      this.emitChange();
    }
  }

  // --- variables -----------------------------------------------------------
  addVariable(v: Variable): Variable {
    this.variables.push(v);
    this.emitChange();
    return v;
  }
  removeVariable(id: string): void {
    const before = this.variables.length;
    this.variables = this.variables.filter((v) => v.id !== id);
    if (this.variables.length !== before) this.emitChange();
  }
  /** Find human-readable descriptions of everywhere `varName` is currently used. */
  variableUsages(varName: string): string[] {
    const usages: string[] = [];
    const re = new RegExp(`\\b${varName}\\b`);

    for (const d of this.dimensions) {
      if (d.expr && re.test(d.expr)) {
        usages.push(`Dimension (${d.expr})`);
      }
    }
    for (const v of this.variables) {
      if (v.name !== varName && re.test(v.expr)) {
        usages.push(`Variable '${v.name}'`);
      }
    }
    for (const pat of this.patterns) {
      const p = pat.params as unknown as Record<string, string | number | undefined>;
      let usedInPat = false;
      for (const key of [
        "countXExpr",
        "countYExpr",
        "spacingXExpr",
        "spacingYExpr",
        "countExpr",
      ] as const) {
        const e = p[key];
        if (typeof e === "string" && re.test(e)) {
          usedInPat = true;
          break;
        }
      }
      if (usedInPat) usages.push(`Pattern '${pat.kind}'`);
    }
    for (const b of this.bindings) {
      if (re.test(b.expr)) {
        usages.push(`Scalar Binding (${b.scalarKey})`);
      }
    }
    for (const f of this.features) {
      if (!f.paramExprs) continue;
      for (const key of Object.keys(f.paramExprs)) {
        if (re.test(f.paramExprs[key])) {
          usages.push(`Feature '${f.generatorId}'`);
          break;
        }
      }
    }
    return usages;
  }
  updateVariable(id: string, patch: Partial<Pick<Variable, "name" | "expr" | "value" | "kind">>): void {
    const v = this.variables.find((x) => x.id === id);
    if (!v) return;
    Object.assign(v, patch);
    this.emitChange();
  }
  /**
   * Rewrite expression references to a renamed variable, in dimension formulas
   * and in pattern count/spacing expressions. Call with the OLD name *before*
   * (or just after) updateVariable; variable names are validated identifiers, so
   * the word-boundary regex is safe. No-op when the name is unchanged.
   */
  renameVariableRefs(oldName: string, newName: string): void {
    if (oldName === newName) return;
    const re = new RegExp(`\\b${oldName}\\b`, "g");
    for (const d of this.dimensions) if (d.expr) d.expr = d.expr.replace(re, newName);
    for (const pat of this.patterns) {
      const p = pat.params as unknown as Record<string, string | number | undefined>;
      for (const key of [
        "countXExpr",
        "countYExpr",
        "spacingXExpr",
        "spacingYExpr",
        "countExpr",
      ] as const) {
        const e = p[key];
        if (typeof e === "string") p[key] = e.replace(re, newName);
      }
    }
    for (const b of this.bindings) b.expr = b.expr.replace(re, newName);
    for (const f of this.features) {
      if (!f.paramExprs) continue;
      for (const key of Object.keys(f.paramExprs)) {
        f.paramExprs[key] = f.paramExprs[key].replace(re, newName);
      }
    }
    for (const op of this.operations) {
      if (!op.paramExprs) continue;
      for (const key of Object.keys(op.paramExprs)) {
        op.paramExprs[key] = op.paramExprs[key].replace(re, newName);
      }
    }
  }
  private geo(): Geo {
    return docGeo(this);
  }
  /** Topmost dimension whose lines/text are within `tol` mm of `p`, or null. */
  dimensionAt(p: Vec2, tol: number, pxPerMm?: number): Dimension | null {
    const geo = this.geo();
    for (let i = this.dimensions.length - 1; i >= 0; i--) {
      if (!annotationVisible(this, geo, this.dimensions[i])) continue;
      if (dimensionHitDistance(this.dimensions[i], geo, p, this.displayUnit, pxPerMm) <= tol) {
        return this.dimensions[i];
      }
    }
    return null;
  }

  // --- selection -----------------------------------------------------------
  get selected(): Entity[] {
    return this.entities.filter((e) => e.selected);
  }

  /** Compute protection once per selection, including for large linked patterns. */
  get movableSelection(): Entity[] {
    const selected = this.selected;
    if (!selected.length) return selected;
    const pinned = this.immovableIds();
    return selected.filter((e) => !pinned.has(e.id));
  }

  clearSelection(): void {
    let changed =
      this.selectedPoints.length > 0 ||
      this.selectedSegments.length > 0 ||
      this.selectedConstraintId !== null ||
      this.selectedDimensionId !== null;
    this.selectedPoints = [];
    this.selectedSegments = [];
    this.selectedConstraintId = null;
    this.selectedDimensionId = null;
    for (const e of this.entities) {
      if (e.selected) {
        e.selected = false;
        changed = true;
      }
    }
    if (changed) this.emitChange();
  }

  isPointSelected(ref: PointRef): boolean {
    return this.selectedPoints.some((p) => samePointRef(p, ref));
  }
  togglePoint(ref: PointRef): void {
    const i = this.selectedPoints.findIndex((p) => samePointRef(p, ref));
    if (i >= 0) this.selectedPoints.splice(i, 1);
    else this.selectedPoints.push(ref);
    this.emitChange();
  }
  selectPoint(ref: PointRef): void {
    this.selectedPoints = [ref];
    this.emitChange();
  }
  isSegmentSelected(ref: SegmentRef): boolean {
    return this.selectedSegments.some((s) => sameSegmentRef(s, ref));
  }
  toggleSegment(ref: SegmentRef): void {
    const i = this.selectedSegments.findIndex((s) => sameSegmentRef(s, ref));
    if (i >= 0) this.selectedSegments.splice(i, 1);
    else this.selectedSegments.push(ref);
    this.emitChange();
  }

  selectConstraint(id: string | null): void {
    this.clearSelection();
    this.selectedConstraintId = id;
    this.emitChange();
  }

  selectDimension(id: string | null): void {
    this.clearSelection();
    this.selectedDimensionId = id;
    this.emitChange();
  }

  /** Nearest pickable point DOF within `tol` mm of `p`, or null. Includes the
   *  stock rectangle's corners/edge-midpoints (see {@link STOCK_ENTITY_ID}) and
   *  each rigid block's origin/bbox points (see {@link blockSnapPoints}) so a
   *  dimension can anchor to the material or to a block the same way it already
   *  anchors to any other point — they compete on pure distance with every
   *  entity's points. `withStock` false leaves the stock's out. */
  pickPoint(p: Vec2, tol: number, withStock = true): { ref: PointRef; pos: Vec2 } | null {
    let best: { ref: PointRef; pos: Vec2 } | null = null;
    let bestD = tol;
    for (let i = this.entities.length - 1; i >= 0; i--) {
      const e = this.entities[i];
      if (!this.isPickable(e)) continue;

      for (const dp of e.pickablePoints()) {
        const d = dist(dp.pos, p);
        if (d <= bestD) {
          bestD = d;
          best = { ref: { entityId: e.id, key: dp.key }, pos: dp.pos };
        }
      }
    }
    for (const sp of withStock ? stockSnapPoints(this) : []) {
      const d = dist(sp.pos, p);
      if (d <= bestD) {
        bestD = d;
        best = { ref: { entityId: sp.entityId, key: sp.key! }, pos: sp.pos };
      }
    }
    for (const sp of blockSnapPoints(this)) {
      const d = dist(sp.pos, p);
      if (d <= bestD) {
        bestD = d;
        best = { ref: { entityId: sp.entityId, key: sp.key! }, pos: sp.pos };
      }
    }
    return best;
  }

  // --- queries -------------------------------------------------------------
  /**
   * Can the user reach this entity on the canvas — click it, marquee it, drag
   * it? False when its layer is hidden or locked, and false when the entity
   * itself is (see the design tree). The single gate for hit-testing, marquee
   * and Select All, so hiding and locking mean the same thing however the
   * selection is made.
   *
   * Deliberately NOT consulted by the CAM side: hiding geometry is a drafting
   * convenience and must never quietly change a toolpath that references it.
   */
  /**
   * The layer an entity belongs to — always a real layer, never undefined.
   *
   * Renderer, snapping, picking and CAM all need this and all used to spell it
   * `layers.find(...) || layers[0]`, which is only total while `layers` is
   * non-empty. It wasn't: a file carrying `"layers": []` produced a document
   * with none, and the seven copies of that expression each threw on
   * `layer.visible`. One definition, and it holds even if the array is somehow
   * emptied again.
   */
  layerFor(e: { layerId: string }): LayerDef {
    return this.layers.find((l) => l.id === e.layerId) ?? this.layers[0] ?? defaultLayer();
  }

  isPickable(e: Entity): boolean {
    if (!e.visible) return false;
    const layer = this.layerFor(e);
    return layer.visible && !layer.locked;
  }

  /**
   * May the user move this entity — drag, scale, rotate, nudge, delete it?
   *
   * False when the design tree has locked it, and false when a `fixed`
   * constraint pins it. Locking is deliberately SolidWorks-flavoured and is a
   * weaker thing than {@link isPickable}: a locked entity stays clickable,
   * dimensionable and snappable, it just refuses to move. Locking a *layer*
   * remains the blunter tool — that takes its geometry out of reach entirely.
   *
   * Note this does not pin the SOLVER. A locked entity coincident with one you
   * drag still follows, because that is the constraint doing its job; use the
   * `fixed` constraint when you mean "the solver may not move this".
   *
   * Generated geometry IS movable, and deliberately so: placing an inserted part
   * by dragging it is the natural gesture, and `e2e/insert-then-drag` exists to
   * hold that. What makes it safe is `noteFeatureTranslation` in
   * generators/index.ts, which records the move in the feature's own `offset` so
   * a later regenerate rebuilds it where the user put it.
   */
  isMovable(e: Entity): boolean {
    if (e.locked || e.id === ORIGIN_ENTITY_ID) return false;
    const group = this.groupOf(e.id);
    if (group && dofRootOf(this, group)) return !this.immovableIds().has(e.id);
    if (this.isLinkedCopy(e.id)) return false;
    return !this.constraints.some((c) => c.type === "fixed" && c.entities.includes(e.id));
  }

  private immovableIds(): Set<EntityId> {
    const pinned = new Set<EntityId>([ORIGIN_ENTITY_ID]);
    for (const e of this.entities) if (e.locked) pinned.add(e.id);
    for (const c of this.constraints) {
      if (c.type === "fixed") for (const id of c.entities) pinned.add(id);
    }
    for (const p of this.patterns) {
      if (p.kind === "hex") continue;
      for (const row of p.instanceIds) for (const id of row) pinned.add(id);
    }
    // Match the solver's rigid body: moving even a sibling directly would
    // redefine the frozen pose before the solver gets a chance to enforce Fix.
    if (pinned.size > 1 && this.groups.length) {
      const roots = new Set<GroupDef>();
      for (const group of this.groups) {
        if (!group.entityIds.some((id) => pinned.has(id))) continue;
        const root = dofRootOf(this, group);
        if (root) roots.add(root);
      }
      for (const root of roots) {
        for (const id of blockSubtreeEntityIds(this, root)) pinned.add(id);
      }
    }
    return pinned;
  }

  isLinkedCopy(id: EntityId): boolean {
    return this.patterns.some(p => p.kind !== "hex" && p.instanceIds.some(row => row.includes(id)));
  }

  /**
   * Everything that must travel WITH a drag: entities tied to `moving` by a
   * position-coupling constraint, transitively, excluding `moving` itself.
   *
   * Dragging geometry that something else is constrained to used to do nothing
   * at all. Both outcomes satisfy the constraint — carry the circle, or refuse
   * to move the line — and the solver picked the second, because a drag pin is
   * weighted far below the anchor holding the circle still. So the line sprang
   * back and the gesture was silently discarded.
   *
   * Translating the attached geometry by the same delta BEFORE solving fixes it
   * at the source rather than by re-weighting: a rigid translation preserves
   * every positional constraint exactly, so the solver starts already satisfied
   * and has nothing to undo. It then still resolves whatever the carried
   * geometry is ALSO tied to — a circle on two lines slides along the one that
   * did not move.
   *
   * Orientation and size couplings (parallel, equal, an angle) are deliberately
   * excluded: two parallel lines a metre apart are related, but moving one does
   * not move the other. `fixed`/`fixedPoint` anchor to the world, not to
   * another entity, and immovable geometry is skipped outright.
   */
  carriedBy(moving: Entity[]): Entity[] {
    const pinned = this.immovableIds();
    const seen = new Set(moving.map((e) => e.id));
    const queue = moving.map((e) => e.id);
    const out: Entity[] = [];
    while (queue.length > 0) {
      const id = queue.shift()!;
      for (const c of this.constraints) {
        if (!POSITION_COUPLING.has(c.type)) continue;
        const ids = constraintEntityIds(c);
        if (!ids.includes(id)) continue;
        for (const other of ids) {
          if (seen.has(other)) continue;
          seen.add(other);
          const ent = this.entities.find((x) => x.id === other);
          if (!ent || pinned.has(ent.id)) continue;
          out.push(ent);
          queue.push(other);
        }
      }
    }
    return out;
  }

  /** Topmost entity whose outline is within `tol` mm of `p`, or null. */
  hitTest(p: Vec2, tol: number): Entity | null {
    return this.hitTestAll(p, tol)[0] ?? null;
  }

  /**
   * Every pickable entity within `tol` of `p`, topmost first.
   *
   * "Topmost" is most-recently-drawn — the list walked in reverse — which is the
   * rule AutoCAD's pickbox uses and which {@link hitTest} has always applied by
   * returning the first one it met. It now returns the head of this list, so
   * there is one definition of what is under the cursor and of what order the
   * things under it are in.
   *
   * The tail is what a click cannot reach: two entities crossing at a point
   * leave the lower one unselectable there, and nothing on the canvas said so.
   * See the Select Other picker.
   */
  hitTestAll(p: Vec2, tol: number): Entity[] {
    const out: Entity[] = [];
    for (let i = this.entities.length - 1; i >= 0; i--) {
      const e = this.entities[i];
      if (!this.isPickable(e)) continue;
      if (e.distanceTo(p) <= tol) out.push(e);
    }
    return out;
  }

  /** All object-snap points across every entity (optionally excluding some), plus
   *  the stock rectangle's corners/edge-midpoints (see {@link STOCK_ENTITY_ID})
   *  and each rigid block's origin/bbox points — so drawing tools can snap new
   *  geometry onto the material or a block, not just onto other entities. */
  snapPoints(exclude?: Set<EntityId>): SnapPoint[] {
    const out: SnapPoint[] = [];
    for (const e of this.entities) {
      if (exclude?.has(e.id)) continue;
      const layer = this.layerFor(e);
      // Snapping still works on locked geometry — that's what a locked datum is
      // FOR — but never on something you cannot see.
      if (!layer.visible || !e.visible) continue;
      out.push(...e.snapPoints());
    }
    out.push(...stockSnapPoints(this));
    out.push(...blockSnapPoints(this, exclude));
    return out;
  }

  /** Combined bounds of all geometry, or null when empty. */
  bounds(): Bounds | null {
    const drawable = this.entities.filter((e) => e.id !== ORIGIN_ENTITY_ID);
    if (drawable.length === 0) return null;
    const min: Vec2 = { x: Infinity, y: Infinity };
    const max: Vec2 = { x: -Infinity, y: -Infinity };
    for (const e of drawable) {
      const b = e.bounds();
      min.x = Math.min(min.x, b.min.x);
      min.y = Math.min(min.y, b.min.y);
      max.x = Math.max(max.x, b.max.x);
      max.y = Math.max(max.y, b.max.y);
    }
    return { min, max };
  }

  groupOf(entityId: EntityId): GroupDef | null {
    return this.groups.find((g) => g.entityIds.includes(entityId)) ?? null;
  }

  /**
   * The block a click on `entityId` selects: the outermost block that is NOT
   * open for editing, or null when the entity is loose (or is a direct member
   * of the block you are currently inside).
   *
   * `groupOf` answers a different question — which group DIRECTLY owns this
   * entity - and both are needed. This one is the Illustrator / Fusion /
   * AutoCAD rule: from outside, clicking any nested part picks the whole outer
   * block; once you are inside a block, clicking picks at that level.
   */
  selectionGroupOf(entityId: EntityId): GroupDef | null {
    return selectionBlockOf(this, this.groupOf(entityId), this.editingBlockPath);
  }

  /**
   * Every entity id that a click on `entityId` should select together — the
   * whole subtree of {@link selectionGroupOf}, empty when nothing groups it.
   *
   * Call sites used to iterate `group.entityIds` directly, which under nesting
   * would select a parent block and leave its children behind.
   */
  selectionMemberIds(entityId: EntityId): EntityId[] {
    const g = this.selectionGroupOf(entityId);
    return g ? blockSubtreeEntityIds(this, g) : [];
  }

  // --- undo/redo snapshots --------------------------------------------------
  snapshot(): DocSnapshot {
    return {
      entities: this.entities
        .filter((e) => e.id !== ORIGIN_ENTITY_ID)
        .map((e) => entityToSnapshot(e)),
      constraints: this.constraints.map((c) => ({
        id: c.id,
        type: c.type,
        points: c.points.map((p) => ({ ...p })),
        entities: [...c.entities],
        params: c.params ? [...c.params] : undefined,
      })),
      dimensions: this.dimensions.map((d) => ({
        ...d,
        points: d.points.map((p) => ({ ...p })),
        entities: [...d.entities],
      })),
      variables: this.variables.map((v) => ({ ...v })),
      bindings: this.bindings.map((b) => ({ ...b })),
      isConstructionMode: this.isConstructionMode,
      selectedPoints: this.selectedPoints.map((p) => ({ ...p })),
      selectedSegments: this.selectedSegments.map((s) => ({ ...s })),
      selectedConstraintId: this.selectedConstraintId,
      selectedDimensionId: this.selectedDimensionId,
      editingBlockPath: [...this.editingBlockPath],
      canvas: { ...this.canvas },
      displayUnit: this.displayUnit,
      stockThickness: this.stockThickness,
      fitAllowance: this.fitAllowance,
      material: this.material,
      counter: this.counter,
      stockRect: this.stockRect ? { ...this.stockRect } : null,
      nestSheets: this.nestSheets ? { ...this.nestSheets } : null,
      boards: this.boards.map(cloneBoard),
      origin: { ...this.origin },
      machineKind: this.machineKind,
      endPosition: this.endPosition ? { ...this.endPosition } : null,
      toolChangePosition: this.toolChangePosition ? { ...this.toolChangePosition } : null,
      flip: this.flip ? { ...this.flip, pins: this.flip.pins.map((p) => ({ ...p })) } : null,
      rotary: this.rotary ? { ...this.rotary } : null,
      metadata: { ...this.metadata },
      groups: this.groups.map(cloneGroup),
      blockDefinitions: this.blockDefinitions.map(cloneBlockDefinition),
      features: this.features.map((f) => ({
        ...f,
        params: { ...f.params },
        ...(f.offset ? { offset: { ...f.offset } } : {}),
        ...(f.paramExprs ? { paramExprs: { ...f.paramExprs } } : {}),
        ...(f.keyIds ? { keyIds: { ...f.keyIds } } : {}),
      })),
      patterns: this.patterns.map(clonePatternDef),
      ...(this.fingerJoints.length ? { fingerJoints: this.fingerJoints.map(cloneFingerJoint) } : {}),
      layers: this.layers.map(cloneLayer),
      activeLayerId: this.activeLayerId,
      operations: this.operations.map(cloneOperation),
      tools: this.tools.map((t) => ({ ...t })),
    };
  }

  restore(s: DocSnapshot): void {
    // Length, not truthiness: a hand- or AI-authored file that writes
    // `"layers": []` is saying "I have no layers", not "give me none". Left
    // empty, every entity's `layerId` names a layer that doesn't exist and the
    // `layerFor` fallback has nothing to fall back TO — which used to throw on
    // the first entity drawn and abort the frame, leaving a canvas with grid,
    // stock and origin but no geometry at all.
    this.layers = s.layers?.length ? s.layers.map(cloneLayer) : [defaultLayer()];
    // Likewise the active layer must name one that exists: a file listing only
    // "l-cut" and no activeLayerId would otherwise point at the absent
    // "layer-0", and every entity drawn next would be filed onto nothing.
    this.activeLayerId = this.layers.some((l) => l.id === s.activeLayerId)
      ? s.activeLayerId!
      : this.layers[0].id;

    // Legacy image direct-drive formulas (widthExpr/heightExpr/angleExpr) migrated
    // to scalar bindings during entity restore; merged into `bindings` below.
    const legacyImageBindings: ScalarBinding[] = [];
    for (const es of s.entities) {
      if (es.type === "image") {
        const mig: [string | undefined, string, number][] = [
          [es.widthExpr, "w", 1],
          [es.heightExpr, "h", 1],
          [es.angleExpr, "angle", Math.PI / 180],
        ];
        for (const [expr, key, scale] of mig) {
          if (expr)
            legacyImageBindings.push({
              id: uniqueId("bind"),
              entityId: es.id,
              scalarKey: key,
              expr,
              ...(scale !== 1 ? { scale } : {}),
            });
        }
      }
    }
    this.entities = s.entities
      .map((es): Entity | undefined => {
        const e = entityFromSnapshot(es);
        // Geometry that is not a number cannot be drawn, measured or cut, and it
        // does not stay in its own lane: a NaN coordinate becomes a NaN residual
        // and the whole document stops converging, which the status bar then
        // reports as a conflict in geometry that is fine. A coordinate that is a
        // string, or missing, in a hand-authored file is all it takes.
        //
        // NaN only — NOT infinite. An empty polyline's bounds are ±Infinity and
        // that is an ordinary empty shape, not corruption.
        //
        if (e && hasNaNBounds(e)) return undefined;
        return e;
      })
      // A type this build does not know leaves `e` undefined — a hand- or
      // AI-authored file with a typo, or one written by a later RapidCAM. The
      // `if (e)` above already declined to touch it; without this filter it
      // still landed in `entities` as a HOLE, and the first thing downstream to
      // read `.id` off it threw. Dropped instead, and named on load by
      // `unreadableEntityTypes` so the file gets the blame rather than the app.
      .filter((e): e is Entity => e !== undefined);

    this.constraints = (s.constraints || []).map((cs) => {
      // points/entities default to [] so hand- or LLM-authored files can omit the
      // array that a given constraint type doesn't use (e.g. "horizontal" needs
      // only entities). serializeDoc always writes both, so round-trips are unaffected.
      const c = {
        id: cs.id,
        type: cs.type,
        points: (cs.points ?? []).map((p) => ({ ...p })),
        entities: [...(cs.entities ?? [])],
        params: cs.params ? [...cs.params] : undefined,
      } as Constraint;
      return c;
    });

    this.dimensions = (s.dimensions || []).map((ds) => {
      const d = {
        ...ds,
        points: (ds.points ?? []).map((p) => ({ ...p })),
        entities: [...(ds.entities ?? [])],
      } as Dimension;
      return d;
    });
    this.variables = (s.variables || []).map((v) => ({ ...v }));
    this.bindings = [...(s.bindings || []).map((b) => ({ ...b })), ...legacyImageBindings];

    this.isConstructionMode = s.isConstructionMode;
    this.selectedPoints = s.selectedPoints.map((p) => ({ ...p }));
    this.selectedSegments = (s.selectedSegments ?? []).map((segment) => ({ ...segment }));
    this.selectedConstraintId = s.selectedConstraintId ?? null;
    this.selectedDimensionId = s.selectedDimensionId ?? null;
    // `editingBlockId` is the pre-Phase-3 shape; an undo snapshot taken before
    // the path existed still restores as a one-level path.
    this.editingBlockPath = s.editingBlockPath
      ? [...s.editingBlockPath]
      : s.editingBlockId
        ? [s.editingBlockId]
        : [];
    if (s.canvas) this.canvas = { ...s.canvas };
    if (s.displayUnit !== undefined) this.displayUnit = s.displayUnit;
    if (s.stockThickness !== undefined) this.stockThickness = s.stockThickness;
    this.fitAllowance = s.fitAllowance ?? DEFAULT_FIT_ALLOWANCE;
    this.material = s.material;
    if (s.counter !== undefined) this.counter = s.counter;
    this.stockRect = s.stockRect ? { ...s.stockRect } : null;
    this.nestSheets = s.nestSheets ? { ...s.nestSheets } : null;
    this.boards = (s.boards ?? []).map(cloneBoard);
    // Undo puts back a document from before the rebuild: nothing it reported
    // has happened there.
    this.outgrownParts = [];
    this.addedToCheck = [];
    this.problemsToTell = [];
    if (s.origin) this.origin = { ...s.origin };
    this.machineKind = s.machineKind ?? "mill";
    this.endPosition = s.endPosition ? { x: s.endPosition.x, y: s.endPosition.y } : null;
    this.toolChangePosition = s.toolChangePosition
      ? { x: s.toolChangePosition.x, y: s.toolChangePosition.y }
      : null;
    this.flip = s.flip ? { ...s.flip, pins: (s.flip.pins ?? []).map((p) => ({ ...p })) } : null;
    this.rotary = s.rotary ? { ...s.rotary } : null;
    this.metadata = s.metadata ? { ...s.metadata } : {};
    this.groups = s.groups ? s.groups.map(cloneGroup) : [];
    this.blockDefinitions = s.blockDefinitions ? s.blockDefinitions.map(cloneBlockDefinition) : [];
    // ONE seam for every way a document arrives — file open, undo, a worker
    // rebuilding from a serialized doc. A malformed block tree is not a schema
    // error (JSON Schema cannot say "entityIds are disjoint across groups"), so
    // without this the app would run on it: overlapping membership gives a
    // nested block phantom degrees of freedom, and a parent cycle hangs any walk.
    this.blockTreeRepairs = repairBlockTree(this);
    // Old generator parameters are rewritten here, once, so nothing downstream
    // reads a legacy name (model/featureUpgrade.ts says which and why).
    this.features = s.features
      ? s.features.map(upgradeFeatureParams).map((f) => ({
          ...f,
          params: { ...f.params },
          ...(f.offset ? { offset: { ...f.offset } } : {}),
          ...(f.paramExprs ? { paramExprs: { ...f.paramExprs } } : {}),
          ...(f.keyIds ? { keyIds: { ...f.keyIds } } : {}),
        }))
      : [];
    this.patterns = s.patterns ? s.patterns.map(clonePatternDef) : [];
    if (!this.editingPattern) this.editingPatternId = null;
    this.fingerJoints = s.fingerJoints ? s.fingerJoints.map(cloneFingerJoint) : [];
    this.operations = s.operations
      ? s.operations.map((op) => ({
          ...cloneOperation(op),
          toolType: op.toolType ?? "end-mill",
          stepover: op.stepover ?? 0.4,
        }))
      : [];
    this.tools = s.tools ? s.tools.map((t) => ({ ...t })) : [];
    // Always ensure the WCS origin entity is present after loading.
    if (!this.entities.find((e) => e.id === ORIGIN_ENTITY_ID))
      this.entities.unshift(new PointEntity({ x: 0, y: 0 }, ORIGIN_ENTITY_ID));
    // Last, once entities and stock are in: this is how every restored copy —
    // undo, file open, and the G-code worker's — comes to draw and cut its joints.
    this.syncJoints();
    this.emitChange();
  }

  /**
   * Rewrite every shape's jointed edges from {@link fingerJoints}. Cheap
   * (arithmetic per joint), so it runs after every solve, drags included.
   */
  syncJoints(): void {
    this.fingerJointProblems = syncFingerJoints(this);
  }
}
