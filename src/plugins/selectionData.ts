/**
 * Selection commands (plugin API 4): what a command is given, and the edit log
 * it gives back.
 *
 * This is the first plugin surface that sees part of a design, so the boundary
 * is narrow on purpose and the same on both sides of the sandbox:
 *
 *  - IN: a {@link Selection}: plain copies of the selected shapes, under refs
 *    made up for this one run ("s0", "s1"…). Never the document, entity ids,
 *    layers, variables, toolpaths, the file name or hub data. Images and the
 *    hidden origin point are never in it (selectionApply.ts reads it, from an
 *    allow-list keyed on the entity type).
 *  - OUT: an edit log: draw a new shape, edit a selected one (same type), replace
 *    a selected one with new shapes, remove a selected one. {@link normalizeEdit}
 *    checks every entry against the selection the run was given: a ref the run
 *    was not handed, a ref used twice, a change to a read-only shape, a number
 *    that is not finite. The sandbox runs it as the plugin records (so the
 *    plugin's error points at its own call) and the app runs it AGAIN on what
 *    comes back, because that crossed out of the sandbox.
 *
 * Nothing here touches a document: it is bundled into the sandbox worker.
 * The app's side, which reads a document and applies a log to it, is
 * selectionApply.ts.
 *
 * Angles are in degrees, as in the generator API. Lengths are millimetres.
 */

import type { Pt, StockDatum } from "../generators/sketch";
import { type Call, LIMITS, normalizeCall, PluginCallError } from "./calls";

/** Every shape type a command can be given, and the order the docs list them in. */
export const SELECTION_TYPES = [
  "line",
  "arc",
  "circle",
  "ellipse",
  "rectangle",
  "polyline",
  "bezier",
  "polybezier",
  "point",
  "text",
] as const;
export type SelectionType = (typeof SELECTION_TYPES)[number];

export const isSelectionType = (v: unknown): v is SelectionType =>
  (SELECTION_TYPES as readonly unknown[]).includes(v);

export const COMMAND_LIMITS = {
  /** Shapes one run may be given. More selected than this, and the run is refused before it starts. */
  shapes: 10_000,
  /** Characters in one text shape a command writes. */
  text: 2000,
  /** Parameters one command may declare. */
  params: 16,
  /** Commands one plugin may add. */
  commands: 50,
} as const;

export interface BezierNodeData {
  pos: Pt;
  inH: Pt;
  outH: Pt;
  smooth: boolean;
}

/** What every shape in a selection carries. */
interface ShapeCommon {
  /** This run's name for the shape. Meaningless after the run. */
  ref: string;
  construction: boolean;
  /**
   * Locked, or part of a generator part, a linked block, a pattern or a finger
   * joint: the command may read it and draw beside it, never change or remove it.
   */
  readOnly: boolean;
}

/** One selected shape, as a command sees it. */
export type SelShape = ShapeCommon &
  (
    | { type: "line"; a: Pt; b: Pt }
    | { type: "arc"; center: Pt; radius: number; startAngle: number; endAngle: number }
    | { type: "circle"; center: Pt; radius: number }
    | { type: "ellipse"; center: Pt; rx: number; ry: number; angle: number }
    | { type: "rectangle"; p0: Pt; p1: Pt; cornerRadii: number[] }
    | { type: "polyline"; points: Pt[]; closed: boolean }
    | { type: "bezier"; p0: Pt; p1: Pt; p2: Pt; p3: Pt }
    | { type: "polybezier"; nodes: BezierNodeData[]; closed: boolean }
    | { type: "point"; at: Pt }
    | {
        type: "text";
        text: string;
        font: string;
        size: number;
        position: Pt;
        angle: number;
        align: TextAlignData;
        lineSpacing: number;
      }
  );

export type TextAlignData = "left" | "center" | "right";

/** What a command's `run(sel, out, params)` is given as `sel`. */
export interface Selection {
  shapes: SelShape[];
  displayUnit: "mm" | "in";
  /** The stock blank, as a generator is given it. */
  stock: StockDatum;
}

/** How a command draws text: `out.text(text, opts)`. `font` must already be on a selected text, or absent (the default font). */
export interface TextOpts {
  at: Pt;
  size: number;
  angle: number;
  align: TextAlignData;
  lineSpacing?: number;
  font?: string;
}

/** A shape a command draws: the generator vocabulary, plus text. */
export type DrawCall =
  | Extract<Call, [("line" | "circle" | "rect" | "polyline" | "polygon" | "arc" | "bezier" | "point"), ...unknown[]]>
  /** The same shape before and after the check, so a checked log checks again unchanged. */
  | ["text", string, TextOpts];

/** The geometry fields one `edit` may set, per type. Every field optional. */
export type EditFields = Record<string, unknown>;

export type Edit =
  | ["draw", DrawCall]
  | ["edit", string, EditFields]
  | ["replace", string, DrawCall[]]
  | ["remove", string];

/** What the app gives back from one command run. */
export type CommandRunResult =
  | { ok: true; edits: Edit[] }
  /** `refused`: the plugin's own error (it declined this selection), not a broken rule or a timeout. */
  | { ok: false; message: string; refused?: boolean };

/** What a log is checked against: the refs the run was handed. */
export interface SelectionInfo {
  shapes: Map<string, { type: SelectionType; readOnly: boolean }>;
  /** Fonts already on a selected text: the only ones a command may name. */
  fonts: Set<string>;
}

export function selectionInfo(sel: Selection): SelectionInfo {
  const shapes = new Map<string, { type: SelectionType; readOnly: boolean }>();
  const fonts = new Set<string>();
  for (const s of sel.shapes) {
    shapes.set(s.ref, { type: s.type, readOnly: s.readOnly });
    if (s.type === "text") fonts.add(s.font);
  }
  return { shapes, fonts };
}

/** Shared across one run's log: limits, and which refs it has already touched. */
export interface LogState {
  calls: number;
  budget: { points: number };
  touched: Set<string>;
}

export const newLogState = (): LogState => ({ calls: 0, budget: { points: 0 }, touched: new Set() });

const fail = (msg: string): never => {
  throw new PluginCallError(msg);
};

function num(v: unknown, what: string): number {
  if (typeof v !== "number" || !Number.isFinite(v)) fail(`${what} must be a finite number`);
  return v as number;
}
function positive(v: unknown, what: string): number {
  const n = num(v, what);
  if (n <= 0) fail(`${what} must be above 0`);
  return n;
}
function bool(v: unknown, what: string): boolean {
  if (typeof v !== "boolean") fail(`${what} must be true or false`);
  return v as boolean;
}
function pt(v: unknown, what: string): Pt {
  if (typeof v !== "object" || v === null) fail(`${what} must be a point {x, y}`);
  const p = v as { x: unknown; y: unknown };
  return { x: num(p.x, `${what}.x`), y: num(p.y, `${what}.y`) };
}
function pts(v: unknown, what: string, min: number, state: LogState): Pt[] {
  if (!Array.isArray(v)) fail(`${what} must be an array of points`);
  const arr = v as unknown[];
  if (arr.length < min) fail(`${what} needs at least ${min} points`);
  state.budget.points += arr.length;
  if (state.budget.points > LIMITS.points) fail(`more than ${LIMITS.points} points in one run`);
  return arr.map((p, i) => pt(p, `${what}[${i}]`));
}
function align(v: unknown, what: string): TextAlignData {
  if (v !== "left" && v !== "center" && v !== "right") fail(`${what} must be "left", "center" or "right"`);
  return v as TextAlignData;
}
function textString(v: unknown, what: string): string {
  if (typeof v !== "string") fail(`${what} must be a string`);
  const s = v as string;
  if (s.trim() === "") fail(`${what} must not be empty`);
  if (s.length > COMMAND_LIMITS.text) fail(`${what} is longer than ${COMMAND_LIMITS.text} characters`);
  return s;
}
function size(v: unknown, what: string): number {
  const n = positive(v, what);
  if (n > 10_000) fail(`${what} must be at most 10000 mm`);
  return n;
}
function spacing(v: unknown, what: string): number {
  const n = positive(v, what);
  if (n > 10) fail(`${what} must be at most 10`);
  return n;
}
/**
 * A font a command may put on text: one already on a selected text. Anything
 * else is refused, because a font id the app does not have is a font it would
 * go and fetch, by a name the plugin chose: a way out of the sandbox.
 */
function font(v: unknown, what: string, info: SelectionInfo): string {
  if (typeof v !== "string" || !info.fonts.has(v)) {
    fail(`${what} must be the font of a selected text (leave it out for the default font)`);
  }
  return v as string;
}

function nodes(v: unknown, what: string, state: LogState): BezierNodeData[] {
  if (!Array.isArray(v)) fail(`${what} must be an array of nodes`);
  const arr = v as unknown[];
  if (arr.length < 2) fail(`${what} needs at least 2 nodes`);
  state.budget.points += arr.length * 3;
  if (state.budget.points > LIMITS.points) fail(`more than ${LIMITS.points} points in one run`);
  return arr.map((n, i) => {
    if (typeof n !== "object" || n === null) fail(`${what}[${i}] must be a node {pos, inH, outH}`);
    const o = n as Record<string, unknown>;
    return {
      pos: pt(o.pos, `${what}[${i}].pos`),
      inH: pt(o.inH, `${what}[${i}].inH`),
      outH: pt(o.outH, `${what}[${i}].outH`),
      smooth: o.smooth === undefined ? false : bool(o.smooth, `${what}[${i}].smooth`),
    };
  });
}

/** Per type: each field an `edit` may set, and its check. Read-only fields (rectangle corners) are absent. */
const EDITABLE: Record<
  SelectionType,
  Record<string, (v: unknown, what: string, state: LogState, info: SelectionInfo) => unknown>
> = {
  line: { a: pt, b: pt },
  arc: { center: pt, radius: positive, startAngle: num, endAngle: num },
  circle: { center: pt, radius: positive },
  ellipse: { center: pt, rx: positive, ry: positive, angle: num },
  rectangle: { p0: pt, p1: pt },
  polyline: { points: (v, w, s) => pts(v, w, 2, s), closed: bool },
  bezier: { p0: pt, p1: pt, p2: pt, p3: pt },
  polybezier: { nodes: (v, w, s) => nodes(v, w, s), closed: bool },
  point: { at: pt },
  text: {
    text: textString,
    size,
    position: pt,
    angle: num,
    align,
    lineSpacing: spacing,
    font: (v, w, _s, info) => font(v, w, info),
  },
};

/** The fields `edit` takes for a type, for messages and the docs. */
export const editableFields = (type: SelectionType): string[] => [
  ...Object.keys(EDITABLE[type]),
  "construction",
];

const DRAW_KINDS = new Set(["line", "circle", "rect", "polyline", "polygon", "arc", "bezier", "point"]);

/** Check one shape a command draws: a generator drawing call, or text. */
export function normalizeDraw(input: unknown, state: LogState, info: SelectionInfo): DrawCall {
  if (!Array.isArray(input) || typeof input[0] !== "string") fail("malformed shape");
  const raw = input as unknown[];
  const kind = raw[0] as string;
  if (kind === "text") {
    const o = raw[2] as Record<string, unknown> | null | undefined;
    if (typeof o !== "object" || o === null) fail("text needs options {at, size}");
    const spec: TextOpts = {
      at: pt(o!.at, "text at"),
      size: size(o!.size, "text size"),
      angle: o!.angle === undefined ? 0 : num(o!.angle, "text angle"),
      align: o!.align === undefined ? "left" : align(o!.align, "text align"),
    };
    if (o!.lineSpacing !== undefined) spec.lineSpacing = spacing(o!.lineSpacing, "text lineSpacing");
    if (o!.font !== undefined) spec.font = font(o!.font, "text font", info);
    return ["text", textString(raw[1], "text"), spec];
  }
  if (!DRAW_KINDS.has(kind)) fail(`a command cannot draw "${kind.slice(0, 40)}"`);
  return normalizeCall(raw, state.budget) as DrawCall;
}

function refOf(v: unknown, verb: string, state: LogState, info: SelectionInfo): string {
  if (typeof v !== "string" || !info.shapes.has(v)) {
    fail(`${verb}: "${String(v).slice(0, 40)}" is not a shape this run was given`);
  }
  const ref = v as string;
  if (info.shapes.get(ref)!.readOnly) fail(`${verb}: ${ref} is read-only (locked, or part of a part, block or pattern)`);
  if (state.touched.has(ref)) fail(`${verb}: ${ref} was already changed in this run`);
  state.touched.add(ref);
  return ref;
}

/**
 * Check one entry of a command's edit log against the selection the run was
 * given, copying only what the app reads. Throws {@link PluginCallError} on
 * anything else. `state` is shared across the run.
 */
export function normalizeEdit(raw: unknown, state: LogState, info: SelectionInfo): Edit {
  if (++state.calls > LIMITS.calls) fail(`more than ${LIMITS.calls} calls in one run`);
  if (!Array.isArray(raw) || typeof raw[0] !== "string") fail("malformed edit");
  const a = raw as unknown[];
  switch (a[0]) {
    case "draw":
      return ["draw", normalizeDraw(a[1], state, info)];
    case "remove":
      return ["remove", refOf(a[1], "remove", state, info)];
    case "replace": {
      const ref = refOf(a[1], "replace", state, info);
      if (!Array.isArray(a[2])) fail("replace needs the shapes to put in its place");
      const shapes = (a[2] as unknown[]).map((d) => {
        if (++state.calls > LIMITS.calls) fail(`more than ${LIMITS.calls} calls in one run`);
        return normalizeDraw(d, state, info);
      });
      return ["replace", ref, shapes];
    }
    case "edit": {
      const ref = refOf(a[1], "edit", state, info);
      const type = info.shapes.get(ref)!.type;
      const f = a[2];
      if (typeof f !== "object" || f === null || Array.isArray(f)) fail(`edit ${ref}: the changes must be an object`);
      const allowed = EDITABLE[type];
      const out: EditFields = {};
      for (const [k, v] of Object.entries(f as Record<string, unknown>)) {
        if (k === "construction") {
          out.construction = bool(v, `edit ${ref} construction`);
          continue;
        }
        const check = Object.prototype.hasOwnProperty.call(allowed, k) ? allowed[k] : undefined;
        if (!check) {
          fail(`edit ${ref}: a ${type} has no field "${k.slice(0, 40)}" to change (it has ${editableFields(type).join(", ")})`);
        }
        out[k] = check!(v, `edit ${ref} ${k}`, state, info);
      }
      return ["edit", ref, out];
    }
    default:
      return fail(`unknown edit "${String(a[0]).slice(0, 40)}"`);
  }
}

/** Check a whole log that came out of a sandbox. Throws on the first bad entry. */
export function normalizeEdits(raw: unknown, sel: Selection | SelectionInfo): Edit[] {
  if (!Array.isArray(raw)) fail("the command's result was not an edit log");
  const info = "shapes" in sel && Array.isArray(sel.shapes) ? selectionInfo(sel as Selection) : (sel as SelectionInfo);
  const state = newLogState();
  return (raw as unknown[]).map((e) => normalizeEdit(e, state, info));
}

// --- the recorder: the `out` a command's run is given (sandbox side) ---------

/** The drawing methods, shared by `out` and a `replace` callback's `d`. */
function drawingApi(push: (raw: unknown[]) => void): Record<string, unknown> {
  return {
    line: (a: unknown, b: unknown) => push(["line", a, b]),
    circle: (c: unknown, r: unknown) => push(["circle", c, r]),
    rect: (corner: unknown, size: unknown) => push(["rect", corner, size]),
    polyline: (points: unknown, opts?: { closed?: unknown }) => push(["polyline", points, opts?.closed === true]),
    polygon: (o: unknown) => push(["polygon", o]),
    arc: (c: unknown, r: unknown, a0: unknown, a1: unknown) => push(["arc", c, r, a0, a1]),
    bezier: (p0: unknown, p1: unknown, p2: unknown, p3: unknown) => push(["bezier", p0, p1, p2, p3]),
    point: (p: unknown) => push(["point", p]),
    text: (text: unknown, opts: unknown) => push(["text", text, opts]),
  };
}

/** The `out` a command is given, and the log it fills. */
export function makeCommandOutput(sel: Selection): { api: Record<string, unknown>; log: Edit[] } {
  const info = selectionInfo(sel);
  const state = newLogState();
  const log: Edit[] = [];
  const record = (raw: unknown[]): void => {
    log.push(normalizeEdit(raw, state, info));
  };
  const api: Record<string, unknown> = {
    ...drawingApi((d) => record(["draw", d])),
    edit: (ref: unknown, fields: unknown) => record(["edit", ref, fields]),
    remove: (ref: unknown) => record(["remove", ref]),
    replace: (ref: unknown, draw: unknown) => {
      if (typeof draw !== "function") fail("replace(ref, d => { … }) needs a function that draws the new shapes");
      const shapes: unknown[] = [];
      const d = Object.freeze(drawingApi((c) => shapes.push(c)));
      (draw as (d: unknown) => unknown)(d);
      record(["replace", ref, shapes]);
    },
  };
  return { api: Object.freeze(api), log };
}

/**
 * Run a command once and package its log. Never throws: the plugin's own error
 * comes back `refused` with its message; a broken rule comes back with ours.
 */
export function runCommandRecorded(
  run: (sel: unknown, out: unknown, params: unknown) => unknown,
  sel: Selection,
  params: Record<string, number>,
  errorMessage: (e: unknown) => string,
): CommandRunResult {
  const out = makeCommandOutput(sel);
  try {
    // A copy: the plugin may change what it was given without changing the log's checks.
    run(structuredClone(sel), out.api, Object.freeze({ ...params }));
    return { ok: true, edits: out.log };
  } catch (e) {
    // Duck-typed like errorMessage: a PluginCallError from another realm is still ours.
    const ours = e instanceof PluginCallError;
    return { ok: false, message: errorMessage(e), refused: !ours };
  }
}

// --- the selection RapidCAM checks commands against --------------------------

/**
 * One shape of every type, and one read-only: what install, `plugin-check` and
 * `check_plugin` run each command on. A command may refuse it with its own
 * message; what it must not do is return an edit log that fails the checks.
 */
export const TEST_SELECTION: Selection = {
  displayUnit: "mm",
  stock: { x: 0, y: 0, width: 300, height: 200, thickness: 18 },
  shapes: [
    { ref: "s0", type: "line", construction: false, readOnly: false, a: { x: 0, y: 0 }, b: { x: 50, y: 0 } },
    { ref: "s1", type: "arc", construction: false, readOnly: false, center: { x: 100, y: 0 }, radius: 20, startAngle: 0, endAngle: 90 },
    { ref: "s2", type: "circle", construction: false, readOnly: false, center: { x: 150, y: 50 }, radius: 25 },
    { ref: "s3", type: "ellipse", construction: false, readOnly: false, center: { x: 50, y: 100 }, rx: 30, ry: 15, angle: 0 },
    { ref: "s4", type: "rectangle", construction: false, readOnly: false, p0: { x: 0, y: 150 }, p1: { x: 80, y: 190 }, cornerRadii: [0, 0, 0, 0] },
    {
      ref: "s5",
      type: "polyline",
      construction: false,
      readOnly: false,
      points: [
        { x: 200, y: 0 },
        { x: 250, y: 0 },
        { x: 250, y: 40 },
        { x: 200, y: 40 },
      ],
      closed: true,
    },
    { ref: "s6", type: "bezier", construction: false, readOnly: false, p0: { x: 0, y: 60 }, p1: { x: 20, y: 90 }, p2: { x: 40, y: 30 }, p3: { x: 60, y: 60 } },
    {
      ref: "s7",
      type: "polybezier",
      construction: false,
      readOnly: false,
      nodes: [
        { pos: { x: 200, y: 100 }, inH: { x: 190, y: 90 }, outH: { x: 210, y: 110 }, smooth: true },
        { pos: { x: 260, y: 100 }, inH: { x: 250, y: 110 }, outH: { x: 270, y: 90 }, smooth: true },
      ],
      closed: false,
    },
    { ref: "s8", type: "point", construction: false, readOnly: false, at: { x: 120, y: 120 } },
    {
      ref: "s9",
      type: "text",
      construction: false,
      readOnly: false,
      text: "RapidCAM",
      font: "test-font",
      size: 12,
      position: { x: 100, y: 160 },
      angle: 0,
      align: "left",
      lineSpacing: 1.2,
    },
    { ref: "s10", type: "line", construction: false, readOnly: true, a: { x: 0, y: -20 }, b: { x: 50, y: -20 } },
  ],
};

/** The part of {@link TEST_SELECTION} a command accepting `accepts` is given: what a real run would be. */
export function testSelectionFor(accepts: readonly SelectionType[]): Selection {
  const sel = structuredClone(TEST_SELECTION);
  sel.shapes = sel.shapes.filter((s) => accepts.includes(s.type));
  return sel;
}
