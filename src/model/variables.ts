import type { CAMOperation } from "../cam/types";
import { evalExpr, unitsToMM, type VarMap } from "../core/expr";
import type { Unit } from "../core/units";
import { parseLength } from "../core/units";
import { type Dimension, dimensionAccepts } from "./dimensions";
import { ORIGIN_ENTITY_ID, uniqueId } from "./ids";

export interface Variable {
  id: string;
  /** Valid JS identifier: /^[a-zA-Z_][a-zA-Z0-9_]*$/ */
  name: string;
  /** Raw input string (e.g. "100", "50mm", "3.5in"). Stored as entered; evaluated via parseLength. */
  expr: string;
  /** Scalar values are unitless; omitted means the legacy length interpretation. */
  kind?: "length" | "scalar";
  /** Cached value in internal mm (length) or as a number (scalar). */
  value: number;
}

export function makeVariable(
  name: string,
  expr: string,
  displayUnit: Unit,
  kind: Variable["kind"] = "length",
): Variable {
  return {
    id: uniqueId("var"),
    name,
    expr,
    ...(kind === "scalar" ? { kind } : {}),
    value: variableValue({ expr, kind }, displayUnit, new Map()) ?? 0,
  };
}

/** Shared evaluator used by the model and variable editor validation. */
export function variableValue(
  v: Pick<Variable, "expr" | "kind">,
  displayUnit: Unit,
  vm: VarMap,
): number | null {
  return (v.kind === "scalar" ? null : parseLength(v.expr, displayUnit)) ?? evalExpr(v.expr, vm);
}

/**
 * Pin every bare-number variable to the unit it was authored in, before the
 * project's display unit changes underneath it.
 *
 * A variable stores its RAW input (`expr`) and re-parses it on every solve via
 * `parseLength(expr, displayUnit)`. That makes a bare `"10"` mean "10 of
 * whatever the project currently displays" — so flipping a mm project to inches
 * silently rewrote `10` to 254mm on the next solve, dragging every dimension and
 * binding driven from it. The corruption was invisible at the moment of the
 * switch, because nothing re-evaluates until something else triggers a solve.
 *
 * Appending the authored unit makes the expr self-describing and the value
 * exact — no round-trip through a converted decimal — and it is a form the user
 * can already type ("50mm", "3.5in"). Exprs that already carry a unit, and
 * formulas (which `parseLength` rejects, so they resolve as mm via `evalExpr`
 * like every other formula in the app), are left alone.
 */
export function pinVariableUnits(variables: Variable[], authoredUnit: Unit): void {
  for (const v of variables) {
    if (v.kind === "scalar") continue;
    const asMM = parseLength(v.expr, "mm");
    const asIn = parseLength(v.expr, "in");
    // null → a formula, not a plain length. Equal → already unit-qualified (or
    // zero), so the display unit never affected it.
    if (asMM === null || asIn === null || asMM === asIn) continue;
    v.expr = `${v.expr.trim()}${authoredUnit}`;
  }
}

/**
 * Document state the built-in keywords resolve against. A plain-data view — no
 * {@link CADDocument} import here, which would cycle model/document → patterns →
 * variables. {@link builtinContext} in document.ts builds one from a live doc.
 */
export interface StockContext {
  /** Material thickness in mm — the legacy `stock` keyword, also `stock_t`. */
  stockThickness: number;
  /** Flat blank width/height in mm; null for a rotary cylinder (no box). */
  stockWidth: number | null;
  stockHeight: number | null;
  /** Work-area (drawing sheet) size in mm; null for a rotary document. */
  sheetWidth: number | null;
  sheetHeight: number | null;
  /** WCS origin (resolveOrigin). */
  originX: number;
  originY: number;
  originZ: number;
  /** Incrementing serial counter. */
  counter: number;
  /** The project's joint fit allowance in mm — the `fit` keyword. */
  fitAllowance: number;
  /** The boards beside the stock: each one's id is a keyword for its thickness. */
  boards?: readonly { id: string; thickness: number }[];
  /** Rotary cylinder — null for a flat blank. */
  diameter: number | null;
  length: number | null;
  circumference: number | null;
  wall: number | null;
}

const PI = Math.PI;
const E = Math.E;

/**
 * Every built-in keyword (and its aliases) as a name→value map. Built first so
 * {@link varMap} / {@link evaluateVariables} can layer user variables on top —
 * a user-defined `pi` or `stock` overrides the built-in.
 */
export function builtinKeywords(ctx: StockContext): Map<string, number> {
  const m = new Map<string, number>();
  m.set("pi", PI).set("PI", PI);
  m.set("e", E).set("E", E);
  m.set("stock", ctx.stockThickness);
  m.set("stock_thickness", ctx.stockThickness);
  m.set("stockThickness", ctx.stockThickness);
  m.set("stock_t", ctx.stockThickness);
  for (const b of ctx.boards ?? []) m.set(b.id, b.thickness);
  m.set("fit", ctx.fitAllowance);
  m.set("fit_allowance", ctx.fitAllowance);
  m.set("fitAllowance", ctx.fitAllowance);
  if (ctx.stockWidth !== null) {
    m.set("stock_width", ctx.stockWidth)
      .set("stockWidth", ctx.stockWidth)
      .set("stock_w", ctx.stockWidth);
  }
  if (ctx.stockHeight !== null) {
    m.set("stock_height", ctx.stockHeight)
      .set("stockHeight", ctx.stockHeight)
      .set("stock_h", ctx.stockHeight);
  }
  if (ctx.sheetWidth !== null) {
    m.set("sheet_width", ctx.sheetWidth)
      .set("sheetWidth", ctx.sheetWidth)
      .set("sheet_w", ctx.sheetWidth);
  }
  if (ctx.sheetHeight !== null) {
    m.set("sheet_height", ctx.sheetHeight)
      .set("sheetHeight", ctx.sheetHeight)
      .set("sheet_h", ctx.sheetHeight);
  }
  m.set("origin_x", ctx.originX).set("originX", ctx.originX).set("ox", ctx.originX);
  m.set("origin_y", ctx.originY).set("originY", ctx.originY).set("oy", ctx.originY);
  m.set("origin_z", ctx.originZ).set("originZ", ctx.originZ).set("oz", ctx.originZ);
  m.set("counter", ctx.counter).set("count", ctx.counter).set("serial", ctx.counter);
  m.set("serial_number", ctx.counter).set("serialNumber", ctx.counter).set("seq", ctx.counter);
  if (ctx.diameter !== null) {
    m.set("stock_diameter", ctx.diameter).set("stockDiameter", ctx.diameter);
    m.set("stock_dia", ctx.diameter).set("stock_d", ctx.diameter);
  }
  if (ctx.length !== null) {
    m.set("stock_length", ctx.length).set("stockLength", ctx.length).set("stock_len", ctx.length);
  }
  if (ctx.circumference !== null) {
    m.set("stock_circumference", ctx.circumference).set("stockCircumference", ctx.circumference);
  }
  if (ctx.wall !== null) {
    m.set("stock_wall", ctx.wall).set("stockWall", ctx.wall);
  }
  return m;
}

/**
 * Build a name→value map suitable for evalExpr(). `ctx` is either the legacy
 * stock-thickness number (adds only `stock`) or a full {@link StockContext}.
 * User variables are layered on TOP, so a user definition overrides a built-in.
 */
export function varMap(variables: Variable[], ctx?: number | StockContext): Map<string, number> {
  const m = new Map<string, number>();
  if (typeof ctx === "number") m.set("stock", ctx);
  else if (ctx) for (const [k, v] of builtinKeywords(ctx)) m.set(k, v);
  for (const v of variables) m.set(v.name, v.value);
  return m;
}

/** The built-in names that are plain numbers. Every other one is a length. */
const SCALAR_KEYWORDS: readonly string[] = [
  ...["pi", "PI", "e", "E"],
  ...["counter", "count", "serial", "serial_number", "serialNumber", "seq"],
];

/** The names in {@link varMap} that stand for a plain number rather than a length. */
export function scalarNames(variables: readonly Variable[]): Set<string> {
  const names = new Set(SCALAR_KEYWORDS);
  for (const v of variables) {
    if (v.kind === "scalar") names.add(v.name);
    else names.delete(v.name);
  }
  return names;
}

/** Identifiers in `expr` that name a variable in `names`. */
function referencedVars(expr: string, names: Set<string>): string[] {
  const out: string[] = [];
  const re = /[a-zA-Z_][a-zA-Z0-9_]*/g;
  // The `in` of `3in` is a unit, not the variable someone called `in`.
  const text = unitsToMM(expr);
  let m = re.exec(text);
  while (m !== null) {
    if (names.has(m[0])) out.push(m[0]);
    m = re.exec(text);
  }
  return out;
}

/**
 * Whether `expr` reads any of the `keywords`, itself or through the variables it
 * names. A user variable that takes a keyword's name hides the keyword, as it
 * does in {@link varMap}.
 */
export function readsKeyword(
  expr: string,
  variables: readonly Variable[],
  keywords: ReadonlySet<string>,
): boolean {
  const byName = new Map(variables.map((v) => [v.name, v.expr]));
  const names = new Set([...byName.keys(), ...keywords]);
  const seen = new Set<string>();
  const queue = [expr];
  while (queue.length) {
    for (const name of referencedVars(queue.pop()!, names)) {
      if (seen.has(name)) continue;
      seen.add(name);
      const via = byName.get(name);
      if (via === undefined) return true;
      queue.push(via);
    }
  }
  return false;
}

/**
 * Evaluate every variable's cached `value`, resolving variable-to-variable
 * references in dependency (topological) order. A plain length ("50mm", "1/2in",
 * or a bare number in the display unit) is parsed unit-aware; an expression that
 * references other variables or uses arithmetic is evaluated via {@link evalExpr}
 * once its dependencies are known (bare numbers are internal mm there, matching
 * dimension formulas). Variables caught in a reference cycle (incl. self-ref) are
 * left at their previous value — no infinite loop. O(V+E) Kahn's sort.
 */
export function evaluateVariables(
  variables: Variable[],
  displayUnit: Unit,
  ctx?: number | StockContext,
): void {
  const byName = new Map(variables.map((v) => [v.name, v]));
  const names = new Set(byName.keys());

  const dependents = new Map<string, string[]>(); // var → vars that reference it
  const indeg = new Map<string, number>();
  for (const v of variables) {
    dependents.set(v.name, []);
    indeg.set(v.name, 0);
  }
  for (const v of variables) {
    for (const r of new Set(referencedVars(v.expr, names))) {
      indeg.set(v.name, indeg.get(v.name)! + 1);
      // A self-reference adds in-degree but no unblocking edge, so it never
      // becomes ready → stays at its last value (correct for a self-cycle).
      if (r !== v.name) dependents.get(r)!.push(v.name);
    }
  }

  const ready = variables.filter((v) => indeg.get(v.name) === 0).map((v) => v.name);
  const vm = new Map<string, number>();
  if (typeof ctx === "number") vm.set("stock", ctx);
  else if (ctx) for (const [k, v] of builtinKeywords(ctx)) vm.set(k, v);
  for (const v of variables) vm.set(v.name, v.value); // seed (cyclic vars keep these); user wins

  while (ready.length) {
    const name = ready.shift()!;
    const v = byName.get(name)!;
    const val = variableValue(v, displayUnit, vm);
    if (val !== null && Number.isFinite(val)) v.value = val;
    vm.set(name, v.value);
    for (const d of dependents.get(name)!) {
      indeg.set(d, indeg.get(d)! - 1);
      if (indeg.get(d) === 0) ready.push(d);
    }
  }
}

/**
 * Valid range for every expression-drivable CAM operation field, plus where the
 * value lives on the operation.
 *
 * This is the SINGLE source of truth for CAM field bounds. The dialog rows clamp
 * through `clampOpParam` when a value is committed, and `applyOpParam` clamps
 * through the same table on every solve — so a hand-typed value and an
 * expression-driven one can never settle on different numbers. Keeping two
 * tables in sync by hand had already drifted on five fields.
 *
 * Where those two disagreed, the TIGHTER bound wins: a bound exists to catch a
 * slipped decimal, and no looser value here enabled a real cut. The exception is
 * a bound that rejects something legitimate (`spindleSpeed`, see below) — then
 * the looser one is the correct one.
 */
interface OpParamSpec {
  clamp: (v: number) => number;
  read: (op: CAMOperation) => number | undefined;
  write: (op: CAMOperation, v: number) => void;
  /** Nested fields only: whether the parent object (tabs/leadIn/leadOut) exists. */
  present?: (op: CAMOperation) => boolean;
}

const atLeast =
  (min: number) =>
  (v: number): number =>
    Math.max(min, v);
const within =
  (min: number, max: number) =>
  (v: number): number =>
    Math.min(max, Math.max(min, v));
const intAtLeast =
  (min: number) =>
  (v: number): number =>
    Math.max(min, Math.round(v));

/** Spec for a plain numeric field directly on the operation. */
function flat(key: keyof CAMOperation, clamp: (v: number) => number): OpParamSpec {
  return {
    clamp,
    read: (op) => op[key] as number | undefined,
    write: (op, v) => {
      (op as unknown as Record<string, number>)[key] = v;
    },
  };
}

/**
 * Spec for a field inside `tabs`/`leadIn`/`leadOut`/`perforate`. An expression
 * targeting one is inert while its parent is absent, and starts applying once
 * the parent exists — it never brings the parent into being. It writes a new parent
 * rather than into the old one, which a copy of the operation may still hold: a board's
 * tab height was written into the drawing's own toolpath, and into its undo steps.
 */
function inside(
  parent: "tabs" | "leadIn" | "leadOut" | "perforate",
  key: string,
  clamp: (v: number) => number,
): OpParamSpec {
  const obj = (op: CAMOperation) => op[parent] as Record<string, number> | undefined;
  return {
    clamp,
    present: (op) => obj(op) !== undefined,
    read: (op) => obj(op)?.[key],
    write: (op, v) => {
      const o = obj(op);
      if (o) (op as unknown as Record<string, unknown>)[parent] = { ...o, [key]: v };
    },
  };
}

const OP_PARAMS: Record<string, OpParamSpec> = {
  // Cut geometry. `depth` is always below the surface and `stepdown` always a
  // magnitude, so "-stock" and "stock" drive them identically.
  depth: flat("depth", (v) => -Math.abs(v)),
  // Same datum and the same sign convention as `depth` — both measure down from
  // the stock top — so it takes the identical clamp and "stock"/"-stock" drive
  // the pair the same way. A start at or past `depth` leaves nothing to cut;
  // `startDepthOf` ignores it and `cam/lint.ts` reports it, rather than clamping
  // here where the user would watch their number silently change.
  startDepth: flat("startDepth", (v) => -Math.abs(v)),
  stepdown: flat("stepdown", (v) => Math.max(0.01, Math.abs(v))),
  stepover: flat("stepover", within(0.01, 1)),
  peckDepth: flat("peckDepth", atLeast(0)),
  finishAllowance: flat("finishAllowance", atLeast(0)),
  // Rest machining: the diameter of the tool that already roughed this pocket.
  // 0 means off, so it floors at 0 rather than at a smallest sensible cutter.
  restToolDiameter: flat("restToolDiameter", atLeast(0)),
  // Facing: extra travel past the target's edge, on top of the tool radius the
  // cutter already overhangs by. 0 is the normal answer, hence the floor.
  faceOverhang: flat("faceOverhang", atLeast(0)),
  // Facing a drawn area: how far the high spot stands above Z0. Never below
  // it — a negative top is a finish level, which is what `depth` is for.
  faceTop: flat("faceTop", atLeast(0)),
  chamferWidth: flat("chamferWidth", atLeast(0)),
  rampAngle: flat("rampAngle", within(0.5, 45)),
  vStep: flat("vStep", atLeast(0.01)),
  vHopClearance: flat("vHopClearance", atLeast(0)),
  pocketDepth: flat("pocketDepth", atLeast(0.01)),
  glueGap: flat("glueGap", atLeast(0)),
  sawAllowance: flat("sawAllowance", atLeast(0)),
  inlayMargin: flat("inlayMargin", atLeast(0)),
  reliefGamma: flat("reliefGamma", atLeast(0.01)),
  // V-carve halftone: surface left standing between grooves at full depth. 0 is
  // the normal answer (grooves touch), and a negative land would mean overlapping
  // the darkest grooves — spending depth range to lose contrast — so it floors at 0.
  halftoneLand: flat("halftoneLand", atLeast(0)),

  // Tool + feeds.
  //
  // Cutting rates floor at 1 because F0 faults or stalls the controller, and
  // safeZ floors above 0 because a negative "safe" height turns every retract
  // into a rapid INTO the stock. (That rationale was written on the old
  // camBar's feed/safeZ rows and lost when it was split into modules; it is the
  // reason these two numbers are what they are, so it lives with them now.)
  //
  // spindleSpeed has no floor above 0 — the pre-refactor dialog never clamped it
  // (`Math.round(v)`), a laser or manually-driven router legitimately posts S0,
  // and the schema's minimum is 0. It is the one bound where the looser value is
  // the correct one.
  toolNumber: flat("toolNumber", intAtLeast(1)),
  diameter: flat("diameter", atLeast(0.01)),
  vAngle: flat("vAngle", within(1, 179)),
  tipDiameter: flat("tipDiameter", atLeast(0)),
  tipAngle: flat("tipAngle", within(1, 179)),
  feedrate: flat("feedrate", atLeast(1)),
  plungeRate: flat("plungeRate", atLeast(1)),
  spindleSpeed: flat("spindleSpeed", intAtLeast(0)),
  safeZ: flat("safeZ", atLeast(0.1)),

  // Laser / raster. The pitch floors are 0.01mm = 10µm, already finer than any
  // real beam spot (~50–200µm) or ball-nose stepover, so they cost nothing
  // physical while still catching a slipped decimal: `rasterLineInterval` is
  // shared by laser raster AND mill relief, and at 0.001 a 100mm-wide relief
  // would silently become a 100,000-pass job.
  laserPower: flat("laserPower", within(0, 100)),
  laserPasses: flat("laserPasses", intAtLeast(1)),
  kerfWidth: flat("kerfWidth", atLeast(0)),
  laserFillSpacing: flat("laserFillSpacing", atLeast(0.01)),
  // A row closer than half a millimetre is not a gauge any tufting gun has.
  tuftRowSpacing: flat("tuftRowSpacing", atLeast(0.5)),
  // Any angle is a direction (rows at 180° are rows at 0°); the schema bounds
  // it no further, so neither does the clamp.
  tuftFillAngle: flat("tuftFillAngle", (v) => v),
  // Drag knife. The offset is a length the knife's maker quotes (0 = follow the
  // line uncompensated); the swivel depth is a depth like `depth`, so negative;
  // the angle is the same 1–180° cam/dragKnife.ts holds it to.
  dragKnifeOffset: flat("dragKnifeOffset", atLeast(0)),
  dragKnifeAngle: flat("dragKnifeAngle", within(1, 180)),
  dragKnifeSwivelDepth: flat("dragKnifeSwivelDepth", (v) => -Math.abs(v)),
  // Threads. "Larger" is signed: a loose fit is tightened with a minus. The top of
  // the passes is cam/thread.ts's own.
  tipFlat: flat("tipFlat", atLeast(0)),
  neckDiameter: flat("neckDiameter", atLeast(0.1)),
  reach: flat("reach", atLeast(0.1)),
  threadDiameter: flat("threadDiameter", atLeast(1)),
  threadPitch: flat("threadPitch", atLeast(0.2)),
  threadLarger: flat("threadLarger", within(-1, 1)),
  threadPasses: flat("threadPasses", (v) => Math.min(50, Math.max(1, Math.round(v)))),
  // Mill relief. Both were plain inputs for a while and so bindable from
  // neither a formula nor a file, while `llms.txt` and the format guide both
  // promised "an expression per numeric op field". The ranges are the ones the
  // field's own doc in cam/types.ts states.
  //
  // The threshold is safe to floor and cap because an STL HEIGHTFIELD never
  // reads it: `reliefEncodingFor` substitutes HEIGHTFIELD_WHITE_THRESHOLD
  // (1.01, deliberately above 1 so nothing is ever blanked) for the encoded
  // path. Were that not so, capping at 1 here would re-enable blanking on the
  // top 4% of a model's height range — 1 mm off a 25 mm model, silently.
  reliefWhiteThreshold: flat("reliefWhiteThreshold", within(0.01, 1)),
  // Signed on purpose: positive carves past the loop, negative insets it. No
  // bound to impose — the useful magnitude is a tool radius, and the field is
  // ignored outright without `reliefBoundaryIds`.
  reliefBoundaryOffset: flat("reliefBoundaryOffset", (v) => v),

  laserOverscan: flat("laserOverscan", atLeast(0)),
  rasterLineInterval: flat("rasterLineInterval", atLeast(0.01)),
  rasterDotPitch: flat("rasterDotPitch", atLeast(0)),
  rasterMinPower: flat("rasterMinPower", within(0, 100)),

  // Nested. Both the flat and dotted spelling are accepted, as documented in
  // the format guide — hand- and AI-authored files use either.
  tabCount: inside("tabs", "count", intAtLeast(1)),
  "tabs.count": inside("tabs", "count", intAtLeast(1)),
  tabSpacing: inside("tabs", "spacing", atLeast(1)),
  "tabs.spacing": inside("tabs", "spacing", atLeast(1)),
  tabWidth: inside("tabs", "width", atLeast(0.1)),
  "tabs.width": inside("tabs", "width", atLeast(0.1)),
  tabHeight: inside("tabs", "height", atLeast(0.1)),
  "tabs.height": inside("tabs", "height", atLeast(0.1)),
  leadInLen: inside("leadIn", "length", atLeast(0.1)),
  "leadIn.length": inside("leadIn", "length", atLeast(0.1)),
  leadOutLen: inside("leadOut", "length", atLeast(0.1)),
  "leadOut.length": inside("leadOut", "length", atLeast(0.1)),
  perforateCount: inside("perforate", "count", intAtLeast(1)),
  "perforate.count": inside("perforate", "count", intAtLeast(1)),
  perforateSpacing: inside("perforate", "spacing", atLeast(1)),
  "perforate.spacing": inside("perforate", "spacing", atLeast(1)),
  perforateGapWidth: inside("perforate", "gapWidth", atLeast(0.1)),
  "perforate.gapWidth": inside("perforate", "gapWidth", atLeast(0.1)),
};

/**
 * Every field name `clampOpParam`/`applyOpParam` understands. A CAM dialog row
 * whose key is missing here is inert — it can neither be typed into nor driven
 * by a formula — so `test/cam-parametric.test.ts` asserts the dialog's keys are
 * a subset of these.
 */
export const OP_PARAM_KEYS: readonly string[] = Object.keys(OP_PARAMS);

/**
 * Clamp a raw number to the valid range for a CAM operation field. Returns null
 * for a non-finite value or a field that cannot be expression-driven, so callers
 * can tell "no opinion" from a legitimately clamped 0.
 */
export function clampOpParam(key: string, v: number): number | null {
  const spec = OP_PARAMS[key];
  if (!spec || !Number.isFinite(v)) return null;
  return spec.clamp(v);
}

/**
 * Clamp an evaluated number and assign it to a CAM operation field. Returns
 * whether the operation actually changed, so a solve can skip redundant work.
 */
export function applyOpParam(op: CAMOperation, key: string, v: number): boolean {
  const spec = OP_PARAMS[key];
  if (!spec || !Number.isFinite(v)) return false;
  if (spec.present && !spec.present(op)) return false;
  const target = spec.clamp(v);
  if (spec.read(op) === target) return false;
  spec.write(op, target);
  return true;
}

/**
 * Re-evaluate all CAM operations' `paramExprs` against current variables and stock.
 */
export function evaluateOperations(
  ops: CAMOperation[],
  variables: Variable[],
  ctx?: number | StockContext,
): boolean {
  const vm = varMap(variables, ctx);
  let changed = false;
  for (const op of ops) {
    if (!op.paramExprs) continue;
    for (const [key, expr] of Object.entries(op.paramExprs)) {
      if (!expr || expr.trim() === "") continue;
      const v = evalExpr(expr, vm);
      if (v !== null && Number.isFinite(v)) {
        if (applyOpParam(op, key, v)) changed = true;
      }
    }
  }
  return changed;
}

/**
 * Which axis this dimension expresses a **WCS coordinate** on, or null if it is
 * an ordinary measurement.
 *
 * The properties panel's coordinate rows (Cx, Cy, Ax, X…) are hidden
 * horizontal/vertical dimensions from the sketch datum at world (0,0). The
 * number shown in the box is the WCS coordinate — the same zero the posted
 * program and the drawn origin glyph use — so a FORMULA typed into the same box
 * has to mean the same thing, or `55` and `50+5` land in different places. That
 * is this codebase's existing rule, stated on the angle row: "a literal and a
 * formula in this box mean the same thing".
 *
 * `Dimension.value` itself stays a world distance from the datum. It has to:
 * {@link dimensionMeasure} reads horizontal/vertical as `Math.abs(dx)`, so an
 * unsigned value is the only thing a dimension can hold, and world coordinates
 * are positive where WCS ones are routinely negative. The WCS frame lives at the
 * two edges — the field and this conversion — and nowhere in between.
 *
 * Restricted to HIDDEN dimensions on purpose: a visible dimension a user drew
 * from the origin point shows its measured length on the canvas, and
 * reinterpreting its formula would make the label and the formula disagree.
 */
export function wcsCoordAxis(d: Dimension): "x" | "y" | null {
  if (!d.hidden || !d.driving) return null;
  if (!d.points?.some((p) => p.entityId === ORIGIN_ENTITY_ID)) return null;
  if (d.type === "horizontal") return "x";
  if (d.type === "vertical") return "y";
  return null;
}

/** Where the WCS zero sits on `axis`, in world mm. 0 when there is no stock context. */
export function wcsCoordOffset(axis: "x" | "y", ctx?: number | StockContext): number {
  if (typeof ctx !== "object" || ctx === null) return 0;
  return axis === "x" ? ctx.originX : ctx.originY;
}

/**
 * Evaluate all variable exprs, dimension expressions, and CAM operation expressions
 * that reference variables. Call this before every solve or when variables change.
 */
export function evaluateAll(
  variables: Variable[],
  dims: Dimension[],
  displayUnit: Unit,
  ctx?: number | StockContext,
  ops?: CAMOperation[],
): boolean {
  let changed = false;

  // Phase 1: evaluate variables in dependency order
  evaluateVariables(variables, displayUnit, ctx);

  // Phase 2: update dimension values from their expressions
  const vm: VarMap = varMap(variables, ctx);
  for (const d of dims) {
    if (!d.expr) continue;
    const v = evalExpr(d.expr, vm);
    if (v === null) continue;
    // A coordinate row's formula is written in WCS; the dimension stores the
    // world distance from the datum. Convert before the sanity check, or a
    // perfectly good coordinate left of the origin reads as a negative size.
    const axis = wcsCoordAxis(d);
    const stored = axis === null ? v : v + wcsCoordOffset(axis, ctx);
    if (dimensionAccepts(d.type, stored) && d.value !== stored) {
      d.value = stored;
      changed = true;
    }
  }

  // Phase 3: update CAM operation values from their parametric expressions
  if (ops && ops.length > 0 && evaluateOperations(ops, variables, ctx)) {
    changed = true;
  }

  return changed;
}

export function isValidName(name: string): boolean {
  return /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(name);
}

export function isDuplicateName(name: string, variables: Variable[], excludeId?: string): boolean {
  return variables.some((v) => v.name === name && v.id !== excludeId);
}
