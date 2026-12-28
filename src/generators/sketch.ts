/**
 * Sketch — the builder vocabulary that first-party (and, later, user-authored)
 * generators draw against. It is a THIN, clean projection over the frozen entity
 * model (see model/entities.ts): coordinates are `{x,y}` document-mm, **angles
 * are degrees** (converted to the model's internal radians here, in one place),
 * and there are no `MM` field suffixes. Every factory returns a uniform
 * {@link Handle} exposing normalized points (`center`/`start`/`end`/`corners`/
 * `vertices`) so generators compose — e.g. `s.line(a.end, b.start)`.
 *
 * A Sketch is PURE: it holds no reference to the CADDocument and touches no
 * fonts, DOM, or image registry, so it is trivially unit-testable and safe to
 * run inside a Web Worker later. Committing what it produced onto a document is
 * a separate step (see generators/index.ts `runGenerator`).
 *
 * v1 scope is the eight self-contained entities plus `textToPath` (an injected
 * flattener). Live `text()`/`image()` — which need the embedded-font and
 * image registries — are intentionally deferred; see the module docstring in
 * generators/index.ts.
 */

import { formatLengthWithUnit, type Unit } from "../core/units";
import type { Vec2 } from "../core/vec2";
import {
  ArcEntity,
  BezierEntity,
  CircleEntity,
  type Entity,
  LineEntity,
  PointEntity,
  PolylineEntity,
  RectEntity,
  TextEntity,
} from "../model/entities";
import { makeVariable, type Variable } from "../model/variables";

export type Pt = { x: number; y: number };

const rad = (deg: number): number => (deg * Math.PI) / 180;

/**
 * A generator's declared parameter — surfaced so a host can render an editing
 * panel and, on re-run with edited values, regenerate the feature. `value` is
 * the value actually used for this run (an override if the host supplied one,
 * else `def`).
 */
/** One advisory note: its English, and optionally a message id plus values. */
export interface NoteMessage {
  text: string;
  key?: string;
  params?: Record<string, string | number>;
  /** Drives the plural form when the message has one. */
  count?: number;
}

/**
 * Something the part needs that is missing or too weak at the current values: a
 * joint there was no room for. A note is advice, read while the dialog is open. A
 * problem outlives it: the values can change with the stock or a variable, so the
 * app says it when that happens and the export check says it until it is mended
 * (cam/lint.ts `partProblems`, which has the words for each code).
 */
export interface PartProblem {
  code:
    | "joint-bolt-left-out"
    | "joint-left-out"
    | "joint-bolt-short"
    | "joint-nut-weak"
    | "lap-left-out"
    | "recess-left-out"
    | "part-not-rebuilt";
  /** Sizes for the sentence, already written in the reader's unit (see {@link Sketch.len}). */
  params: Record<string, string>;
}

export interface ParamSpec {
  name: string;
  value: number;
  def: number;
  min?: number;
  max?: number;
  label?: string;
  /** Value must be an integer (e.g. a tooth or finger count). */
  int?: boolean;
  /** UI step hint for a numeric input; purely presentational, not enforced here. */
  step?: number;
  /**
   * The parameter is a LENGTH in millimetres, so a host editing it must show and
   * accept the document's display unit rather than raw mm — `"len"` is the same
   * tag camBar's `paramRow` takes, for the same reason. Absent means the number
   * is dimensionless (a tooth count, an edge choice) or carries its own unit (a
   * pressure angle in degrees) and must be shown exactly as stored.
   *
   * There is no inferring this from `int`/`choices`: a count and a length are
   * both plain numbers, and converting a tooth count by 25.4 is a far worse
   * failure than leaving a length unconverted. See the drift guard in
   * test/generators.test.ts, which fails when a new param is neither tagged nor
   * plainly dimensionless.
   */
  unit?: "len";
  /**
   * The parameter is a CHOICE from this fixed set, not a measurement — render it
   * as a dropdown, and reject anything not on the list.
   *
   * The value stays a plain number so nothing else has to change: it persists,
   * clamps and round-trips exactly like every other param. Only the editor
   * differs, because "which edge of the blank" is a question with four answers
   * and a spinner reading `2` is not one of them.
   */
  choices?: { value: number; label: string }[];
  /**
   * The message id and values for a label that carries a number ("Shelf 3
   * height"), so ten of them need one translation. Absent: the label is looked
   * up by the parameter's name.
   */
  labelKey?: string;
  labelParams?: Record<string, string | number>;
  /**
   * The built-in keyword a fresh insert binds this length to, e.g. a fixture
   * table's width to `stockWidth`, so the part is as big as the blank and stays
   * so. A feature with every such parameter still bound also stays ON the blank
   * (see `regenerateFeature`).
   */
  follows?: "stockWidth" | "stockHeight";
  /**
   * The default is looked up from another answer: the hole an M5 screw needs.
   * Editing the feature, a field that still holds the looked-up figure goes on
   * following it, so changing M3 to M5 changes the hole; one that was typed over
   * is the user's and stays.
   */
  fromTable?: boolean;
  /**
   * The size of the part a feature goes on, which the host measures and fills in
   * (`partParams` in ./index.ts). Not a question, so no dialog shows it; stored
   * with the feature like the rest, which is how a rebuild knows the part has
   * been resized since.
   */
  fromPart?: boolean;
}

/**
 * Uniform handle over an emitted entity. Points are derived from the live entity
 * on access, so a handle stays correct if the entity is mutated. Where a concept
 * doesn't apply (e.g. `corners()` on a line) it degrades to the bounding box.
 */
export interface Handle {
  readonly id: string;
  readonly entity: Entity;
  readonly center: Pt;
  readonly start: Pt;
  readonly end: Pt;
  corners(): Pt[];
  vertices(): Pt[];
}

function boundsCorners(e: Entity): Pt[] {
  const b = e.bounds();
  return [
    { x: b.min.x, y: b.min.y },
    { x: b.max.x, y: b.min.y },
    { x: b.max.x, y: b.max.y },
    { x: b.min.x, y: b.max.y },
  ];
}

function boundsCenter(e: Entity): Pt {
  const b = e.bounds();
  return { x: (b.min.x + b.max.x) / 2, y: (b.min.y + b.max.y) / 2 };
}

/** Build the normalized handle for an entity, mapping the per-type field names. */
function makeHandle(e: Entity): Handle {
  return {
    // Live getter, not a snapshot: regeneration may move a surviving entity's
    // id onto this entity (replaceInstanceEntity), and the handle must follow.
    get id(): string {
      return e.id;
    },
    entity: e,
    get center(): Pt {
      if (e instanceof CircleEntity || e instanceof ArcEntity) return { ...e.center };
      if (e instanceof RectEntity || e instanceof TextEntity) return e.getPoint("center");
      if (e instanceof LineEntity) return e.getPoint("mid");
      if (e instanceof PointEntity) return e.getPoint("p");
      return boundsCenter(e);
    },
    get start(): Pt {
      if (e instanceof LineEntity) return { ...e.a };
      if (e instanceof ArcEntity) return e.startPoint;
      if (e instanceof BezierEntity) return { ...e.p0 };
      if (e instanceof PolylineEntity && e.points.length) return { ...e.points[0] };
      return this.center;
    },
    get end(): Pt {
      if (e instanceof LineEntity) return { ...e.b };
      if (e instanceof ArcEntity) return e.endPoint;
      if (e instanceof BezierEntity) return { ...e.p3 };
      if (e instanceof PolylineEntity && e.points.length)
        return { ...e.points[e.points.length - 1] };
      return this.center;
    },
    corners(): Pt[] {
      if (e instanceof RectEntity) return e.corners();
      return boundsCorners(e);
    },
    vertices(): Pt[] {
      if (e instanceof PolylineEntity) return e.points.map((p) => ({ ...p }));
      return [];
    },
  };
}

/**
 * Injected text-outline flattener for {@link Sketch.textToPath}. Kept out of the
 * pure Sketch so fonts never leak into this module; a host that wants live text
 * conversion passes one (backed by cam/textOutlines.ts). Returns one or more
 * closed contours (glyph outlines) in document mm.
 */
export type TextFlattener = (opts: {
  text: string;
  font: string;
  size: number;
  at: Pt;
  angleDeg: number;
}) => Vec2[][];

/** Where an entity wants to live: a named layer (created on commit if absent). */
export interface LayerHint {
  name: string;
  /** CSS hex colour for the layer if it has to be created. */
  color?: string;
  /**
   * Create the layer as workholding (`LayerDef.fixture`) — its closed shapes are
   * clamps, not geometry to cut. The layer's own `fixtureHeight` is deliberately
   * left unset: the height is stamped per ENTITY instead (see
   * {@link Sketch.layer}), so two clamp features of different heights can share
   * one "Workholding" layer without overwriting each other's number.
   */
  fixture?: boolean;
}

/**
 * The blank, as read-only data a generator may place itself against: position and
 * size in document mm, plus thickness.
 *
 * This is the one thing a generator knows about the document, and it is passed as
 * PLAIN DATA precisely so the Sketch stays pure — no CADDocument reference, still
 * Worker-safe, still trivially unit-testable. It exists for workholding: a clamp
 * is meaningless in the abstract, because "on the left edge of the blank" is the
 * whole specification.
 */
export interface StockDatum {
  x: number;
  y: number;
  width: number;
  height: number;
  thickness: number;
}

/**
 * What {@link Sketch.stock} reports when a host builds a Sketch without passing
 * the real blank — bare probes in tests, mostly. Every production caller passes
 * the document's actual stock (see generators/index.ts `stockDatum`); this only
 * keeps a stock-independent generator constructible with `new Sketch()`.
 */
export const NO_STOCK: StockDatum = { x: 0, y: 0, width: 0, height: 0, thickness: 0 };

/** Everything a {@link Sketch} run depends on, as plain data (see {@link Sketch.inputs}). */
export interface SketchInputs {
  params: Record<string, number>;
  stock: StockDatum;
  displayUnit: Unit;
}

/**
 * A CAM operation the generator recommends for some of its output — the piece
 * of intent a layer name alone can't carry (the box generator KNOWS its grooves
 * are pockets at half the material thickness). Recorded here in machine-neutral
 * terms; generators/suggestOps.ts turns suggestions into real `CAMOperation`s
 * at insert time, applying the document's machine kind and tool/feed defaults.
 * Suggestions are advisory: the host may skip them, and once created the ops
 * belong to the user (regeneration never re-creates them).
 */
/** The thread a `thread` suggestion cuts, mm. */
export interface ThreadSuggestion {
  diameter: number;
  pitch: number;
  /** The hole it goes in, across. */
  hole: number;
  /** Cut larger by this much across. */
  larger: number;
}

export interface OpSuggestion {
  /** Operation display name, e.g. "Box panels — Profile (outside)". */
  name: string;
  /** `drill` is a round hole, drilled at `toolDiameter` (its own diameter). */
  kind: "profile-outside" | "profile-inside" | "pocket" | "engrave" | "drill" | "thread";
  /** With `kind: "thread"`: which one. Its circles need a suggestion of their own that makes the hole. */
  thread?: ThreadSuggestion;
  /** Handles of the entities the op should cut (their ids are read at commit). */
  targets: Handle[];
  /** Cut depth: mm below the surface (negative), or "through" = full stock thickness. */
  depth: number | "through";
  /**
   * Where the cut begins, mm below the surface (negative): the floor of a recess
   * an earlier toolpath cut. Omitted = the surface. Not on a laser, which cuts no
   * recess to begin at the floor of.
   */
  startDepth?: number;
  /**
   * For round holes cut with an end mill (`profile-inside`): the hole's size.
   * When the user's library has a drill of it, they are drilled instead.
   */
  drillDiameter?: number;
  /** Dog-bone/T-bone corner relief (profile + pocket only; see cam/dogbone.ts). */
  cornerStyle?: "dogbone" | "tbone";
  /** Per-pass stepdown override (mm); omitted = host default. */
  stepdown?: number;
  /**
   * The cutter this cut is planned for, mm, e.g. clamped small for a narrow
   * bore; for a drill, the hole. Inserted from the app, the toolpath runs the
   * user's library tool of that type closest to it (cam/toolPick.ts), never
   * wider than {@link maxToolDiameter}; with no library tool that fits, a cutter
   * this size.
   */
  toolDiameter?: number;
  /**
   * The widest cutter the cut can take at all, mm: the slot a finger has to fit,
   * the groove a panel drops into. Lets a library tool a little wider than
   * `toolDiameter` be chosen where the geometry allows it. Omitted = `toolDiameter`
   * is the limit, which is always safe and sometimes needlessly small.
   */
  maxToolDiameter?: number;
  /**
   * Set false to opt out of the automatic hold-down tabs a through outside
   * profile gets by default (e.g. a vacuum-table generator).
   */
  tabs?: false;
}

export class Sketch {
  /** Entities emitted so far, in draw order. */
  readonly entities: Entity[] = [];
  /** Layer hint per entity, parallel to {@link entities} (undefined = default layer). */
  readonly entityLayers: (LayerHint | undefined)[] = [];
  /** Variables the generator declared (added to the document on commit). */
  readonly variables: Variable[] = [];
  /** Parameters the generator declared, in declaration order. */
  readonly params: ParamSpec[] = [];
  /**
   * Advisory messages surfaced for the CURRENT parameter values (e.g. an
   * undercut warning at a low tooth count). A generator calls {@link note}
   * while building; since `build()` re-runs on every probe, notes are
   * re-collected fresh each time — a host re-probing on input changes gets
   * live-updating notes. Not persisted with the feature.
   */
  readonly notes: string[] = [];
  /**
   * The same notes with a message id and its values, so a localized host can
   * say them in its own words ({@link notes} stays the English, for the CLI and
   * MCP server). Parallel to `notes`, one entry per call.
   */
  readonly noteMessages: NoteMessage[] = [];
  /** What is missing or too weak at these values. See {@link problem}. */
  readonly problems: PartProblem[] = [];
  /** Why there is no part at these values, if there is none. See {@link refuse}. */
  refused: NoteMessage | null = null;
  /** CAM operations the generator recommends for its output (see {@link OpSuggestion}). */
  readonly opSuggestions: OpSuggestion[] = [];
  /** Stable key per entity, parallel to {@link entities} (undefined = unkeyed; see {@link key}). */
  readonly entityKeys: (string | undefined)[] = [];

  /**
   * The blank this run is being placed against — see {@link StockDatum}. Read it
   * to position geometry relative to the material (a clamp on its left edge)
   * rather than in the abstract; {@link NO_STOCK} when the host passed none.
   */
  readonly stock: StockDatum;

  /**
   * The unit the user is reading in, so {@link len} can write a note they can
   * act on ("cut with a ⌀0.18 in bit", not "⌀4.6 mm" to someone working in
   * inches). Plain data exactly like {@link stock} — a two-character string is
   * no more a document reference than a stock width is, so the Sketch stays
   * pure and Worker-safe. Defaults to mm, so `new Sketch()` in a test behaves
   * as it always has.
   */
  readonly displayUnit: Unit;

  /**
   * The parts that say which board they are cut from: the outline, as an index
   * into {@link entities}, and the length parameter that is the board's thickness,
   * or null for the stock (see {@link cutFrom}).
   */
  readonly boardOf = new Map<number, string | null>();

  /**
   * Set by a `placement: "part"` generator that measures from the part's edges:
   * 0,0 is then the part's lower-left corner, not the middle of what is drawn.
   */
  laidFromCorner = false;

  private readonly overrides: Map<string, number>;
  private readonly flatten?: TextFlattener;
  private curLayer?: LayerHint;
  private curFixtureHeight?: number;
  private pendingKey?: string;

  constructor(
    opts: {
      params?: Record<string, number>;
      flatten?: TextFlattener;
      stock?: StockDatum;
      displayUnit?: Unit;
    } = {},
  ) {
    this.overrides = new Map(Object.entries(opts.params ?? {}));
    this.flatten = opts.flatten;
    this.stock = opts.stock ?? NO_STOCK;
    this.displayUnit = opts.displayUnit ?? "mm";
  }

  /**
   * What this run was given, as plain data: the parameter overrides, the blank
   * and the display unit. Two sketches with equal inputs build the same output,
   * which is what lets a plugin generator (src/plugins) answer `build` from a run
   * recorded in its sandbox for exactly these inputs. The flattener is not an
   * input in that sense: plugins cannot call {@link textToPath}.
   */
  get inputs(): SketchInputs {
    return {
      params: Object.fromEntries(this.overrides),
      stock: { ...this.stock },
      displayUnit: this.displayUnit,
    };
  }

  /**
   * Format an internal-mm length for a {@link note}, in the reader's unit and
   * with its suffix — `s.len(4.6)` is "4.60 mm" or "0.181 in".
   *
   * Notes are the one place a generator writes a number a human acts on, so
   * they are also the one place a hardcoded "mm" is a real defect rather than a
   * cosmetic one. Pass `precision` where the default reads as false accuracy
   * (a hub is "12 mm", not "11.55 mm").
   */
  len(mm: number, precision?: number): string {
    return formatLengthWithUnit(mm, this.displayUnit, precision);
  }

  /**
   * Route subsequently-emitted geometry onto a named layer (created on commit if
   * it doesn't exist), e.g. to separate pocket geometry from profile cuts. Call
   * with no name to return to the default (active) layer.
   *
   * `opts.fixture` makes it a workholding layer, and `opts.fixtureHeight` stamps
   * that clamp height (mm above the stock top) on every entity emitted while the
   * layer is active. The height goes on the ENTITIES rather than the layer so a
   * second clamp feature sharing the layer keeps its own height — see
   * {@link LayerHint.fixture}.
   */
  layer(
    name?: string,
    color?: string,
    opts: { fixture?: boolean; fixtureHeight?: number } = {},
  ): void {
    this.curLayer = name ? { name, color, ...(opts.fixture ? { fixture: true } : {}) } : undefined;
    this.curFixtureHeight = name ? opts.fixtureHeight : undefined;
  }

  /**
   * Declare a numeric parameter and return the value to use. If the host supplied
   * an override for `name`, that is used (and clamped to [min,max] when given);
   * otherwise `def`. This is the hook that makes a generator a re-runnable
   * feature: the host reads {@link params} to build an editor and re-runs with
   * new overrides.
   *
   * When `int` is set, rounding happens BEFORE clamping — an override can round
   * to just outside [min,max] (e.g. 100.4 rounds to 100, past a max of 12), and
   * the clamp must have the final say so the declared range is never violated.
   * The recorded `ParamSpec.value` (and the returned value) is the post-round,
   * post-clamp value — exactly what the generator actually built with.
   */
  param(
    name: string,
    def: number,
    opts: {
      min?: number;
      max?: number;
      label?: string;
      int?: boolean;
      step?: number;
      unit?: "len";
      choices?: { value: number; label: string }[];
      labelKey?: string;
      labelParams?: Record<string, string | number>;
      follows?: "stockWidth" | "stockHeight";
      fromTable?: boolean;
      fromPart?: boolean;
    } = {},
  ): number {
    let value = this.overrides.has(name) ? this.overrides.get(name)! : def;
    if (opts.int) value = Math.round(value);
    if (opts.min !== undefined) value = Math.max(opts.min, value);
    if (opts.max !== undefined) value = Math.min(opts.max, value);
    // A choice parameter has no "nearest valid value" — the numbers are labels,
    // not a scale, so an unrecognised one falls back to the default rather than
    // being clamped into a neighbour that means something entirely different.
    if (opts.choices && !opts.choices.some((c) => c.value === value)) value = def;
    this.params.push({
      name,
      value,
      def,
      min: opts.min,
      max: opts.max,
      label: opts.label,
      int: opts.int,
      step: opts.step,
      ...(opts.unit ? { unit: opts.unit } : {}),
      ...(opts.choices ? { choices: opts.choices } : {}),
      ...(opts.labelKey ? { labelKey: opts.labelKey, labelParams: opts.labelParams } : {}),
      ...(opts.follows ? { follows: opts.follows } : {}),
      ...(opts.fromTable ? { fromTable: true } : {}),
      ...(opts.fromPart ? { fromPart: true } : {}),
    });
    return value;
  }

  /**
   * Surface an advisory message for the current parameter values (e.g. "below
   * ~17 teeth the involute flanks are undercut"). See {@link notes}.
   */
  note(text: string, message?: Omit<NoteMessage, "text">): void {
    this.notes.push(text);
    this.noteMessages.push({ text, ...message });
  }

  /** Say that the part is missing something, or too weak, as it is now. See {@link PartProblem}. */
  problem(code: PartProblem["code"], params: PartProblem["params"] = {}): void {
    this.problems.push({ code, params });
  }

  /**
   * Say that no part can be drawn at these values, and why. `build` then returns
   * nothing. An insert is turned down, and a part already in the drawing stays as it
   * is (see GeneratorRefused in generators/index.ts).
   */
  refuse(text: string, message?: Omit<NoteMessage, "text">): void {
    this.note(text, message);
    this.refused = { text, ...message };
  }

  /** Declare a document variable (e.g. exposing a driving dimension by name). */
  variable(name: string, expr: string): void {
    this.variables.push(makeVariable(name, expr, "mm"));
  }

  /**
   * Say that a part is cut from the board as thick as the parameter `param` says,
   * rather than from the stock: a drawer's bottom. `outline` is the part's outer
   * edge, and must have a {@link key}; what is drawn inside it goes with it. The
   * host finds the job's board of that thickness, or adds one, and puts the part
   * on it (generators/index.ts). Null says the stock, for a part that is only
   * sometimes on a board of its own. One nothing is said about is inserted on the
   * stock and left where it is put.
   */
  cutFrom(outline: Handle, param: string | null): void {
    this.boardOf.set(this.entities.indexOf(outline.entity), param);
  }

  /** Recommend a CAM operation for part of this sketch's output (see {@link OpSuggestion}). */
  suggestOp(spec: OpSuggestion): void {
    this.opSuggestions.push(spec);
  }

  /**
   * Give the NEXT emitted entity a stable identity key (`s.key("front-wall");
   * s.polyline(...)`). Across regenerations, a keyed entity keeps its document
   * id by KEY rather than by emit position — so CAM ops/constraints/dims stay
   * attached to the same logical part even when the output order shifts or an
   * entity was deleted mid-sequence. One-shot (a key names exactly one entity),
   * unlike the modal {@link layer}. Reusing a key within one build throws, so a
   * generator bug surfaces at probe time in the dialog.
   */
  key(k: string): void {
    if (this.entityKeys.includes(k)) throw new Error(`Sketch.key: duplicate key "${k}"`);
    if (this.pendingKey !== undefined) {
      throw new Error(`Sketch.key: "${this.pendingKey}" was never consumed by an entity`);
    }
    this.pendingKey = k;
  }

  // --- self-contained geometry (v1 core) ---------------------------------

  line(a: Pt, b: Pt): Handle {
    return this.push(new LineEntity(a, b));
  }
  circle(center: Pt, radius: number): Handle {
    return this.push(new CircleEntity(center, radius));
  }
  /** Axis-aligned rectangle from a corner and a size (emits one RectEntity). */
  rect(corner: Pt, size: { w: number; h: number }): Handle {
    return this.push(new RectEntity(corner, { x: corner.x + size.w, y: corner.y + size.h }));
  }
  polyline(points: Pt[], opts: { closed?: boolean } = {}): Handle {
    return this.push(new PolylineEntity(points, opts.closed ?? false));
  }
  /** Regular polygon as a closed polyline, keeping its polygon params editable. */
  polygon(o: { sides: number; center: Pt; radius: number; rotationDeg?: number }): Handle {
    const rot = rad(o.rotationDeg ?? 0);
    const pts: Pt[] = [];
    for (let i = 0; i < o.sides; i++) {
      const a = rot + (i * 2 * Math.PI) / o.sides;
      pts.push({ x: o.center.x + o.radius * Math.cos(a), y: o.center.y + o.radius * Math.sin(a) });
    }
    const e = new PolylineEntity(pts, true);
    e.polygon = { sides: o.sides, center: { ...o.center }, radius: o.radius, rotation: rot };
    return this.push(e);
  }
  arc(center: Pt, radius: number, startDeg: number, endDeg: number): Handle {
    return this.push(new ArcEntity(center, radius, rad(startDeg), rad(endDeg)));
  }
  bezier(p0: Pt, p1: Pt, p2: Pt, p3: Pt): Handle {
    return this.push(new BezierEntity(p0, p1, p2, p3));
  }
  point(at: Pt): Handle {
    return this.push(new PointEntity(at));
  }

  /**
   * Flatten a string to path geometry (the escape hatch that keeps generators in
   * resource-free geometry). Requires a {@link TextFlattener} to have been passed
   * to the constructor; throws otherwise so the missing dependency is explicit.
   */
  textToPath(text: string, o: { font: string; size: number; at: Pt; angleDeg?: number }): Handle[] {
    if (!this.flatten) {
      throw new Error("Sketch.textToPath requires a flatten() function (none was provided)");
    }
    const contours = this.flatten({
      text,
      font: o.font,
      size: o.size,
      at: o.at,
      angleDeg: o.angleDeg ?? 0,
    });
    return contours.map((c) => this.push(new PolylineEntity(c, true)));
  }

  private push<T extends Entity>(e: T): Handle {
    if (this.curFixtureHeight !== undefined) e.fixtureHeight = this.curFixtureHeight;
    this.entities.push(e);
    this.entityLayers.push(this.curLayer);
    this.entityKeys.push(this.pendingKey);
    this.pendingKey = undefined;
    return makeHandle(e);
  }
}
