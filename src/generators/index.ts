/**
 * Generator registry + runner.
 *
 * A {@link Generator} is a pure function of a {@link Sketch}: it declares
 * parameters, draws geometry, and returns the handles it considers its output.
 * It never touches the CADDocument — {@link runGenerator} is what commits a run
 * onto a document, grouping the emitted entities into one re-runnable feature.
 *
 * v1 covers the eight self-contained entities plus `textToPath`. Live text/image
 * authoring (which needs the embedded-font and image registries) is deferred, so
 * generators — and the eventual user-script sandbox — stay resource-free and
 * Worker-safe. See sketch.ts.
 */

import {
  builtinContext,
  type CADDocument,
  type FeatureInstance,
  type GroupDef,
  type Board,
  type LayerDef,
  stockBox,
} from "../model/document";
import type { Bounds, Entity } from "../model/entities";
import { insertIndexForNewOp } from "../cam/lint";
import { type CAMOperation, regionRefBaseId, type ToolDef } from "../cam/types";
import {
  adoptBoards,
  boardIsRead,
  boardOfThickness,
  boxesOnSheets,
  newBoard,
  shapesOnBoard,
  spotOnBoard,
  unionBox,
} from "../cam/boards";
import { scanParts } from "../cam/nest/nestDoc";
import { sheetOf, sheetRects } from "../cam/nest/nestSheets";
import { uniqueId } from "../model/ids";
import { evalExpr } from "../core/expr";
import { varMap } from "../model/variables";
import { buildSuggestedOps, insertIndexForNewCut, wholeRegions } from "./suggestOps";
import { drawnOutline, noteAdded } from "./addedShapes";
import { keepPartPlacements, type LayoutPart, layoutParts } from "./keepPlacement";
import { nameSketchParts, type PartNamer } from "./partNames";
import {
  frameToPutOn,
  frameUnder,
  layOnPart,
  movedAsOne,
  putBackOnPart,
  putOnPart,
  stockFrame,
} from "./placeOnPart";
import {
  featureBoxes,
  findSpot,
  gapsFor,
  isClear,
  type InsertPlacement,
  isArranged,
  placeOnStock,
  pushedOffStock,
  stillWherePut,
  stockArea,
} from "./placeOnStock";
import {
  type Handle,
  type LayerHint,
  type OpSuggestion,
  type ParamSpec,
  type PartProblem,
  type Pt,
  Sketch,
  type SketchInputs,
  type StockDatum,
  type TextFlattener,
  type ThreadSuggestion,
} from "./sketch";
import { panel } from "./panel";
import { boxJoint } from "./boxJoint";
import { gear } from "./gear";
import { box, drawer } from "./box";
import { closedBox } from "./closedBox";
import { clamp } from "./clamp";
import { kumiko } from "./kumiko";
import { tray } from "./tray";
import { livingHinge } from "./livingHinge";
import { slidingBox } from "./slidingBox";
import { boltedJoint } from "./boltedJoint";
import { crossLap } from "./crossLap";
import { hardwareHoles } from "./hardwareHoles";
import { threadedHole, threadTest } from "./threadedHoles";
import { shelf } from "./shelf";
import { fitTest } from "./fitTest";
import { fingerFitTest } from "./fingerFitTest";
import { spoilboard } from "./spoilboard";

export interface Generator {
  /** Stable id (kebab-case), also the group name prefix. */
  id: string;
  /** Human-readable label for the generator picker. */
  name: string;

  /**
   * One line saying what this produces, shown under the name in the Insert
   * menu.
   *
   * Required, not optional: the menu listed bare names for months and a user
   * reported that you cannot tell what any of them make without opening each
   * dialog in turn. An optional field would have let the next generator ship
   * back into exactly that state.
   */
  description: string;
  /**
   * Where the run lands.
   *
   * `"centre"` (the default, and what every part generator wants) draws around
   * the origin and lets the runner centre the result on the work area, nudged
   * clear of existing features.
   *
   * `"stock"` means the generator has already placed itself in absolute document
   * coordinates by reading {@link Sketch.stock}, so the runner must not move it —
   * a clamp on the blank's left edge is *at* the blank's left edge, and centring
   * it would put it in the middle of the part. Such a feature is also rebuilt
   * whenever the blank changes (see {@link regenerateStockPlacedFeatures}), which
   * is what makes workholding follow a resized stock.
   *
   * `"part"` means the output goes ON a part that is already drawn: holes in it.
   * It lands in the middle of the part the selection is in, moves and rebuilds as
   * one piece about its own middle, and its toolpaths run before the one that
   * cuts the part free (see ./placeOnPart.ts). One that measures from the part's
   * edges says so with `Sketch.laidFromCorner`. EVERY shape such a generator
   * draws must be keyed: one kind of hole is never paired with another.
   */
  placement?: "centre" | "stock" | "part";
  /**
   * Draw the feature into `s`; return the handles that form its output.
   *
   * IDENTITY CONTRACT: name entities via `s.key()` — keyed entities keep their
   * document ids across regeneration BY KEY, immune to output reordering and
   * partial deletes. Unkeyed entities fall back to positional matching, so if
   * any go unkeyed, emit them in a deterministic order that is stable across
   * parameter values (append new optional entities at the end); an unkeyed
   * entity that changes position pairs with the wrong id or loses it entirely.
   */
  build(s: Sketch): Handle[];
  /**
   * Make `build` answerable for these inputs, when it cannot always answer at
   * once. Only plugin generators have one: their `build` replays a run made in
   * the plugin sandbox, which is asynchronous, so a caller that can wait calls
   * {@link prepareGenerator} first. A `build` that is called before its run is
   * ready throws {@link GeneratorPending}; the synchronous paths in this file
   * catch it, start the run, and call the {@link onGeneratorReady} listener when
   * it lands.
   */
  prepare?(inputs: SketchInputs): Promise<void>;
}

/**
 * Thrown by a plugin generator's `build` when its sandboxed run for these
 * inputs has not happened yet. Not a failure: see {@link Generator.prepare}.
 */
export class GeneratorPending extends Error {
  constructor(readonly generatorId: string) {
    super(`generator "${generatorId}" has not run for these inputs yet`);
  }
}

/**
 * Thrown instead of drawing a part whose generator turned these values down
 * ({@link Sketch.refuse}). The document has not been touched.
 */
export class GeneratorRefused extends Error {}

function buildOrRefuse(gen: Generator, sketch: Sketch): Handle[] {
  const handles = gen.build(sketch);
  if (sketch.refused) throw new GeneratorRefused(sketch.refused.text);
  return handles;
}

/** Await whatever `gen` needs before `build` can answer for `inputs`. */
export async function prepareGenerator(gen: Generator, inputs: SketchInputs): Promise<void> {
  await gen.prepare?.(inputs);
}

let readyListener: (() => void) | null = null;

/**
 * Called when a run that a synchronous path had to skip (a stale check, a
 * stock-placed rebuild) has landed, so the app can repeat that pass. The app
 * sets it once (app.ts); it repeats the regeneration inside the current undo
 * step, as the skipped pass would have.
 */
export function onGeneratorReady(cb: (() => void) | null): void {
  readyListener = cb;
}

/** Start `gen`'s run for `inputs` in the background and notify when it lands. */
function prepareInBackground(gen: Generator, inputs: SketchInputs): void {
  gen.prepare?.(inputs).then(
    () => readyListener?.(),
    () => {
      // A failed run is reported where the user acts on the feature (the
      // dialog); a background stale-check has nothing useful to say.
    },
  );
}

/** Built-in first-party generators, keyed by id. */
export const GENERATORS: Record<string, Generator> = {
  [panel.id]: panel,
  [boxJoint.id]: boxJoint,
  [crossLap.id]: crossLap,
  [boltedJoint.id]: boltedJoint,
  [gear.id]: gear,
  [box.id]: box,
  [drawer.id]: drawer,
  [closedBox.id]: closedBox,
  [clamp.id]: clamp,
  [kumiko.id]: kumiko,
  [tray.id]: tray,
  [livingHinge.id]: livingHinge,
  [slidingBox.id]: slidingBox,
  [shelf.id]: shelf,
  [fitTest.id]: fitTest,
  [fingerFitTest.id]: fingerFitTest,
  [spoilboard.id]: spoilboard,
  [hardwareHoles.id]: hardwareHoles,
  [threadedHole.id]: threadedHole,
  [threadTest.id]: threadTest,
};

/**
 * Generators added by installed plugins, keyed by their full id
 * (`plugin:<plugin>/<generator>`, see plugins/definition.ts). Kept apart from
 * {@link GENERATORS} so code that lists the built-ins never lists a plugin by
 * accident; code that resolves a saved feature's id uses {@link findGenerator}.
 */
const PLUGIN_GENERATORS = new Map<string, Generator>();

export function registerPluginGenerator(gen: Generator): void {
  PLUGIN_GENERATORS.set(gen.id, gen);
}

export function unregisterPluginGenerator(id: string): void {
  PLUGIN_GENERATORS.delete(id);
}

/** Every plugin generator currently registered, in registration order. */
export function pluginGenerators(): Generator[] {
  return [...PLUGIN_GENERATORS.values()];
}

/**
 * The generator a feature was made with — built-in or from an installed plugin
 * — or undefined when it is neither (a plugin that is not installed here). A
 * feature whose generator is missing keeps its geometry; it just cannot be
 * edited by parameter.
 */
export function findGenerator(id: string): Generator | undefined {
  return Object.hasOwn(GENERATORS, id) ? GENERATORS[id] : PLUGIN_GENERATORS.get(id);
}

/** True when `gen` places itself against the blank rather than being centred. */
function stockPlaced(gen: Generator): boolean {
  return gen.placement === "stock";
}

/**
 * The feature (if any) whose group holds one of `entityIds` — i.e. the generated
 * feature the current selection belongs to. Lets the UI offer "edit this feature"
 * when a piece of generated geometry is selected. Returns the first match.
 */
export function findFeatureForEntities(
  doc: CADDocument,
  entityIds: readonly string[],
): FeatureInstance | null {
  const ids = new Set(entityIds);
  for (const f of doc.features) {
    const group = doc.groups.find((g) => g.id === f.groupId);
    if (group?.entityIds.some((id) => ids.has(id))) return f;
  }
  return null;
}

/** The outcome of committing a generator run onto a document. */
export interface GeneratorResult {
  feature: FeatureInstance;
  group: GroupDef;
  handles: Handle[];
  sketch: Sketch;
  /** False when an insert's parts do not all fit on the stock. */
  fits: boolean;
  /** Suggested CAM ops created for this run (insert with `createOps` only —
   *  regeneration never creates ops; existing ones survive via stable ids). */
  operations: CAMOperation[];
}

/** Effective parameter set (every declared param → its resolved value). Stored
 *  on the feature so a re-run reproduces the geometry and exposes all knobs. */
export function effectiveParams(sketch: Sketch): Record<string, number> {
  return Object.fromEntries(sketch.params.map((p) => [p.name, p.value]));
}

/** Combined bounding box of `entities`, or null if there are none. */
function boundsOf(entities: readonly Entity[]): Bounds | null {
  if (entities.length === 0) return null;
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  for (const e of entities) {
    const b = e.bounds();
    minX = Math.min(minX, b.min.x);
    minY = Math.min(minY, b.min.y);
    maxX = Math.max(maxX, b.max.x);
    maxY = Math.max(maxY, b.max.y);
  }
  return { min: { x: minX, y: minY }, max: { x: maxX, y: maxY } };
}

/** Offset that centres `entities`' combined bounding box on the stock. */
export function centreOffset(doc: CADDocument, entities: Entity[]): Pt {
  const b = boundsOf(entities);
  if (!b) return { x: 0, y: 0 };
  const s = stockBox(doc);
  return {
    x: s.x + s.width / 2 - (b.min.x + b.max.x) / 2,
    y: s.y + s.height / 2 - (b.min.y + b.max.y) / 2,
  };
}

/** Strict rectangle overlap — touching edges (equal coordinates) don't count. */
function rectsOverlap(a: Bounds, b: Bounds): boolean {
  return a.min.x < b.max.x && a.max.x > b.min.x && a.min.y < b.max.y && a.max.y > b.min.y;
}

/**
 * Nudge `start` (centreOffset's proposed translation) so the incoming
 * geometry — `bounds`, its untranslated bbox — doesn't land on top of an
 * existing feature. Repeated inserts used to stack dead-centre on the stock. Each step JUMPS PAST the first colliding feature's bbox (a fixed
 * small step exhausts against any part wider than step×tries — a big first
 * insert would make every later part pile at the same offset). If a jump
 * would push the candidate off the stock, or the blocker count runs
 * out, return `start` — stacking at centre is better than wandering off the
 * stock, and there the user can see the pile-up.
 *
 * Pure: only reads doc state, never mutates. Exported for tests.
 */
export function nudgeOffset(doc: CADDocument, bounds: Bounds, start: Pt, skipGroup?: string): Pt {
  const existing = featureBoxes(doc, skipGroup);
  const area = stockArea(doc);

  const MARGIN = 10;
  const MAX_JUMPS = 8;
  let offset: Pt = { x: start.x, y: start.y };
  for (let jumps = 0; jumps <= MAX_JUMPS; jumps++) {
    const candidate: Bounds = {
      min: { x: bounds.min.x + offset.x, y: bounds.min.y + offset.y },
      max: { x: bounds.max.x + offset.x, y: bounds.max.y + offset.y },
    };
    const blocker = existing.find((o) => rectsOverlap(candidate, o));
    if (!blocker) return offset;
    // Jump to just past the blocker's right edge; wrap into a "next row"
    // below the blocker when that would leave the stock horizontally.
    const dx = blocker.max.x - candidate.min.x + MARGIN;
    if (candidate.max.x + dx <= area.max.x) {
      offset = { x: offset.x + dx, y: offset.y };
      continue;
    }
    const dy = blocker.max.y - candidate.min.y + MARGIN;
    if (candidate.max.y + dy <= area.max.y) {
      offset = { x: start.x, y: offset.y + dy };
      continue;
    }
    return start; // no room anywhere sensible — stack at centre, visibly
  }
  return start;
}

/**
 * Where an insert of `gen`'s built `sketch` lands. The dialog's ghost and the
 * commit both ask here, so the ghost shows what Insert will do.
 *
 * A stock-placed generator has already put itself where it belongs by reading
 * the blank, so it is not moved: centring a clamp would take it off the edge it
 * grips, and nudging it "clear of existing features" would shove it off
 * deliberately — overlapping the part is what workholding DOES.
 */
export function insertPlacement(
  doc: CADDocument,
  gen: Generator,
  sketch: Sketch,
  /** The group being rebuilt, when this asks where its parts would go afresh. */
  skipGroup?: string,
  /** The feature's formulas: one names the board a part is cut from. */
  exprs?: Readonly<Record<string, string>>,
  /** Ask where they went: on the board named, even if it has another thickness by now. */
  asLastTime = false,
): InsertPlacement {
  const still = { x: 0, y: 0 };
  const b = boundsOf(sketch.entities);
  if (stockPlaced(gen) || !b) {
    return { offset: still, moves: sketch.entities.map(() => still), fits: true };
  }
  if (gen.placement === "part" && sketch.laidFromCorner) {
    const { offset, onPart, crowds } = layOnPart(doc, sketch.entities);
    return { offset, moves: sketch.entities.map(() => offset), fits: true, onPart, crowds };
  }
  if (gen.placement === "part") {
    const { offset, onPart, fits } = putOnPart(doc, sketch.entities);
    // `fits` is about the stock, and the cure for it is to nest. These are not parts to nest.
    return { offset, moves: sketch.entities.map(() => offset), fits: true, onPart: onPart && (fits ? "on" : "past") };
  }
  const away = planBoards(doc, sketch, { exprs, skipGroup, asLastTime }).filter((p) => p.board);
  const gone = new Set(away.flatMap((p) => p.members));
  const onStock = sketch.entities.map((_, i) => i).filter((i) => !gone.has(i));
  const rest = onStock.map((i) => sketch.entities[i]);
  const start = rest.length
    ? nudgeOffset(doc, boundsOf(rest)!, centreOffset(doc, rest), skipGroup)
    : still;
  const put = placeOnStock(
    doc,
    { entities: rest, opSuggestions: sketch.opSuggestions },
    start,
    skipGroup,
  );
  if (away.length === 0) return put;
  const moves = sketch.entities.map(() => put.offset);
  onStock.forEach((i, k) => {
    moves[i] = put.moves[k];
  });
  for (const p of away) for (const i of p.members) moves[i] = p.move;
  const boards = new Map(away.map((p) => [p.board!.id, p.board!]));
  return {
    offset: put.offset,
    moves,
    fits: put.fits && away.every((p) => p.fits),
    boards: [...boards.values()],
  };
}

/** A part that says which board it is cut from (see {@link Sketch.cutFrom}). */
interface BoardPart {
  /** The parameter that says how thick its board is; null for the stock's thickness. */
  param: string | null;
  /** Its shapes, as indices into the sketch's entities. */
  members: number[];
  /**
   * Its board: one the job has, one it does not have yet, or null for the stock.
   * Parts that share a board share this object, with a sheet for each of them.
   */
  board: Board | null;
  /** From where the sketch has it to a free place on that board. Not worked out for the stock. */
  move: Pt;
  fits: boolean;
}

/**
 * Which board each such part goes on, and where. Changes nothing, so the Insert
 * dialog can show it. A board is found by its thickness: the parameter is what
 * the joints were drawn for, and a part cut from any other would not fit them.
 */
function planBoards(
  doc: CADDocument,
  sketch: Sketch,
  opts: {
    exprs?: Readonly<Record<string, string>>;
    skipGroup?: string;
    asLastTime?: boolean;
    /** The sketch's parts, when they have been moved since it was drawn. */
    layout?: readonly LayoutPart[];
  } = {},
): BoardPart[] {
  if (doc.isRotary || doc.isTufting) return [];
  if (doc.boards.length === 0 && ![...sketch.boardOf.values()].some((p) => p !== null)) return [];
  if (sketch.boardOf.size === 0) return [];
  const { exprs = {}, skipGroup } = opts;
  const layout = opts.layout ?? layoutParts(sketch.entities);
  const scan = scanParts(doc);
  const own = new Set(doc.groups.find((g) => g.id === skipGroup)?.entityIds);
  const mine = scan.parts.filter((p) => p.outlineIds.some((id) => own.has(id)));
  const taken = boxesOnSheets(doc, scan, new Set(mine.map((p) => p.id)));
  const boards = new Map(doc.boards.map((b) => [b.id, b]));
  const out: BoardPart[] = [];
  for (const [outline, param] of sketch.boardOf) {
    const members = layout.find((p) => p.outline === outline)?.members;
    const thickness = boardThickness(doc, sketch, param);
    if (!members || thickness === undefined) continue;
    const still = { x: 0, y: 0 };
    const part = { param, members };
    const box = unionBox(members.map((i) => sketch.entities[i].bounds()))!;
    const named = param === null ? undefined : exprs[param];
    let board =
      param === null
        ? null
        : ((opts.asLastTime && named && boards.get(named)) ||
          boardOfThickness([...boards.values()], doc.stockThickness, thickness, named));
    if (board === null) {
      out.push({ ...part, board, move: still, fits: true });
      continue;
    }
    if (!board) {
      const { edge } = gapsFor(doc);
      const stock = stockBox(doc);
      const size = {
        width: Math.max(stock.width, box.max.x - box.min.x + 2 * edge),
        height: Math.max(stock.height, box.max.y - box.min.y + 2 * edge),
      };
      const planned = [...boards.values()].filter((b) => !doc.boards.includes(b));
      board = newBoard(doc, thickness, size, planned);
    }
    const spot = spotOnBoard(doc, board, box, taken);
    boards.set(board.id, spot.board);
    for (const p of out) if (p.board?.id === board.id) p.board = spot.board;
    taken.push({
      min: { x: box.min.x + spot.move.x, y: box.min.y + spot.move.y },
      max: { x: box.max.x + spot.move.x, y: box.max.y + spot.move.y },
    });
    out.push({ ...part, board: spot.board, move: spot.move, fits: spot.fits });
  }
  return out;
}

/** How thick a board the parameter asks for; undefined when the generator has no such one. */
const boardThickness = (doc: CADDocument, sketch: Sketch, param: string | null) =>
  param === null ? doc.stockThickness : sketch.params.find((p) => p.name === param)?.value;

/** Each of those thicknesses with no formula of its own follows the board the part is on. */
function followBoards(
  parts: readonly BoardPart[],
  exprs: Readonly<Record<string, string>> = {},
): Record<string, string> {
  const out = { ...exprs };
  for (const { board, param } of parts)
    if (board && param !== null && out[param] === undefined) out[param] = board.id;
  return out;
}

/** The board something lies on: null for the stock, undefined for no sheet at all. */
function boardUnder(doc: CADDocument, box: Bounds): Board | null | undefined {
  const sheets = sheetRects(doc);
  return sheets[sheetOf(sheets, box)]?.board;
}

/**
 * A new thickness for a part whose board has nothing else on it: that board is
 * what changed. Otherwise the job would gain a board with every try at a number.
 * Returns the boards the feature's parts were on, to clear away the ones it leaves.
 */
function rethickenBoards(
  doc: CADDocument,
  feature: FeatureInstance,
  sketch: Sketch,
  exprs: Readonly<Record<string, string>> = {},
): string[] {
  const wasOn: string[] = [];
  for (const [outline, param] of sketch.boardOf) {
    const key = sketch.entityKeys[outline];
    const id = key && feature.keyIds?.[key];
    const now = id ? doc.entities.find((e) => e.id === id) : undefined;
    const board = now && boardUnder(doc, now.bounds());
    if (!board) continue;
    wasOn.push(board.id);
    const thickness = boardThickness(doc, sketch, param);
    if (param === null || thickness === undefined) continue;
    if (boardOfThickness(doc.boards, doc.stockThickness, thickness, exprs[param]) !== undefined) continue;
    const part = new Set(scanParts(doc).parts.find((p) => p.outlineIds.includes(id!))?.entityIds);
    if (shapesOnBoard(doc, board).every((x) => part.has(x)) && !boardIsRead(doc, board.id, feature.id))
      board.thickness = thickness;
  }
  return wasOn;
}

/**
 * Every parameter `gen` can ask for on `doc`, including the ones it only asks
 * once some other choice is made (a T-track's spacing, once there is a track).
 * The dialog shows those as they come up; a caller that sets parameters by name
 * has to be told of them up front. Found by trying each choice, and a length for
 * each "0 = none", two questions deep.
 */
export function allParams(doc: CADDocument, gen: Generator): ParamSpec[] {
  const found = new Map<string, ParamSpec>();
  const ask = (params: Record<string, number>, depth: number): void => {
    const s = new Sketch({ params, stock: stockDatum(doc), displayUnit: doc.displayUnit });
    gen.build(s);
    const fresh = s.params.filter((p) => !p.fromPart && !found.has(p.name));
    for (const p of fresh) found.set(p.name, p);
    if (depth === 0) return;
    for (const p of fresh) {
      const tries = p.choices ? p.choices.map((c) => c.value) : p.unit === "len" && p.def === 0 ? [20] : [];
      for (const v of tries) if (v !== p.value) ask({ ...params, [p.name]: v }, depth - 1);
    }
  };
  ask({}, 2);
  return [...found.values()];
}

/**
 * Id of the doc layer matching `hint` (reused across runs), creating it if absent.
 *
 * Matching is on name AND kind, not name alone: promoting an existing ordinary
 * layer called "Workholding" to a fixture layer would silently reclassify
 * everything already on it as a clamp — geometry that then stops being cut and
 * starts blocking toolpaths. A name collision across kinds gets its own layer
 * instead, which is visible in the layers panel rather than silent.
 */
export function ensureLayer(doc: CADDocument, hint: LayerHint): string {
  const wantFixture = hint.fixture === true;
  const existing = doc.layers.find(
    (l) => l.name === hint.name && (l.fixture === true) === wantFixture,
  );
  if (existing) return existing.id;
  const name = doc.layers.some((l) => l.name === hint.name)
    ? `${hint.name} (${wantFixture ? "workholding" : "geometry"})`
    : hint.name;
  const layer: LayerDef = {
    id: uniqueId("layer"),
    name,
    color: hint.color ?? "#10b981",
    visible: true,
    locked: false,
    // Deliberately no `fixtureHeight`: the height lives on each clamp entity so
    // features sharing this layer keep their own (see Sketch.layer).
    ...(wantFixture ? { fixture: true } : {}),
  };
  doc.layers.push(layer);
  return layer.id;
}

/**
 * The blank as a generator sees it — plain data, so the Sketch stays pure.
 * Every production Sketch is built with this; see {@link Sketch.stock}.
 */
export function stockDatum(doc: CADDocument): StockDatum {
  return { ...stockBox(doc), thickness: doc.stockThickness };
}

/**
 * Prepare a sketch's entities for the document without adding them: apply each
 * entity's layer hint (creating the layer on demand) and translate by its move.
 * Shared by run + regen — regen installs survivors via `replaceInstanceEntity`
 * rather than `doc.add`, so adding is the caller's job.
 */
function prepareEntities(doc: CADDocument, sketch: Sketch, moves: readonly Pt[]): void {
  sketch.entities.forEach((e, i) => {
    const hint = sketch.entityLayers[i];
    if (hint) e.layerId = ensureLayer(doc, hint);
    e.translate(moves[i]);
  });
}

/**
 * Add the sketch's declared variables, skipping names the document already has.
 * `addVariable` does not dedupe by name; without this guard every regeneration
 * would push another copy of each declared variable. An existing variable is
 * left untouched (the user may have edited its expression).
 */
function upsertVariables(doc: CADDocument, sketch: Sketch): void {
  for (const v of sketch.variables) {
    if (!doc.variables.some((existing) => existing.name === v.name)) doc.addVariable(v);
  }
}

/**
 * Pair a feature's existing entity ids with the fresh entities of a re-run so
 * surviving entities KEEP their ids (CAM ops, constraints, and dimensions stay
 * valid — the same id-reuse contract pattern regeneration relies on, see
 * CADDocument.replaceInstanceEntity). Two passes:
 *
 * 1. KEYED: a fresh entity named via `Sketch.key()` claims the id its key
 *    mapped to last run (`keyIds`), regardless of where either sits in the
 *    sequence — immune to output reordering and to earlier entities having
 *    been deleted.
 * 2. INDEX: the remainders pair by position with same-entity-type required
 *    (unkeyed generators take this path wholesale — the original behavior).
 *
 * Anything left unpaired is added (fresh) or removed (old).
 *
 * `lastKeys`, the keys the generator drew last time, keep the second pass to the shapes
 * it is for: those without a key, and those keyed by another version of the generator.
 * A key drawn last time and not now is a shape that is gone, and one drawn now and not
 * last time is a new shape. Paired up, the new one would get the toolpaths of the one
 * that is gone: a lid's thumb recess was cut through, as the hole before it had been.
 */
function matchEntities(
  oldIds: readonly string[],
  byId: ReadonlyMap<string, Entity>,
  fresh: readonly Entity[],
  freshKeys: readonly (string | undefined)[] = [],
  keyIds: Readonly<Record<string, string>> = {},
  lastKeys?: ReadonlySet<string>,
): { pairs: { oldId: string; fresh: Entity }[]; added: Entity[]; removedIds: string[] } {
  const pairs: { oldId: string; fresh: Entity }[] = [];
  const usedOld = new Set<string>();
  const pairedFresh = new Set<number>();

  fresh.forEach((f, i) => {
    const k = freshKeys[i];
    if (!k) return;
    const oldEnt = keyIds[k] ? byId.get(keyIds[k]) : undefined;
    if (oldEnt && !usedOld.has(oldEnt.id) && oldEnt.type === f.type) {
      pairs.push({ oldId: oldEnt.id, fresh: f });
      usedOld.add(oldEnt.id);
      pairedFresh.add(i);
    }
  });

  const keyOf = new Map(Object.entries(keyIds).map(([k, id]) => [id, k] as const));
  const isGone = (id: string) => lastKeys?.has(keyOf.get(id) ?? "") === true;
  const isNew = (k: string | undefined) => !!k && !!lastKeys && (!lastKeys.has(k) || k in keyIds);
  const left = oldIds.filter((id) => !usedOld.has(id) && !isGone(id));
  const rest = fresh.filter((_, i) => !pairedFresh.has(i) && !isNew(freshKeys[i]));
  rest.forEach((f, i) => {
    const oldEnt = byId.get(left[i]);
    if (oldEnt?.type === f.type) pairs.push({ oldId: oldEnt.id, fresh: f });
  });

  const kept = new Set(pairs.map((p) => p.oldId));
  const drawn = new Set(pairs.map((p) => p.fresh));
  return {
    pairs,
    added: fresh.filter((f) => !drawn.has(f)),
    removedIds: oldIds.filter((id) => !kept.has(id) && byId.has(id)),
  };
}

/** Key → committed-entity-id map from a built sketch (empty object if unkeyed). */
function collectKeyIds(sketch: Sketch): Record<string, string> {
  const out: Record<string, string> = {};
  sketch.entityKeys.forEach((k, i) => {
    if (k) out[k] = sketch.entities[i].id;
  });
  return out;
}

/**
 * The size of the part a feature goes on: the one an insert would land on, or,
 * for a `feature`, the one its holes are on now. The stock when an insert has no
 * part to land on; nothing to say when a feature is on no part, or on one whose
 * edges are not square to it, so that it keeps the size it has.
 */
export function partParams(
  doc: CADDocument,
  gen: Generator,
  feature?: FeatureInstance,
): Record<string, number> {
  if (gen.placement !== "part") return {};
  let frame = feature ? null : (frameToPutOn(doc) ?? stockFrame(doc));
  if (feature) {
    const { last, now } = asLastDrawn(doc, gen, feature);
    frame = frameUnder(doc, now, movedAsOne(last.entities, now));
  }
  if (!frame || (feature && !frame.square)) return {};
  const { min, max } = frame.box;
  return { partWidth: max.x - min.x, partHeight: max.y - min.y };
}

/** Holes laid out along the edges of a part that has another size by now, mm. */
export interface OutgrownLayout {
  feature: FeatureInstance;
  was: { width: number; height: number };
  now: { width: number; height: number };
}

/**
 * The features whose holes were measured from the edges of a part that has been
 * resized since. Nothing moves them until Edit… is updated, so they are not where
 * their numbers say: 5 mm from a door's edge became 55 when it got 50 wider.
 */
export function outgrownLayouts(doc: CADDocument): OutgrownLayout[] {
  return doc.features.flatMap((feature) => {
    const { partWidth: width, partHeight: height } = feature.params;
    const gen = findGenerator(feature.generatorId);
    if (!gen || width === undefined || height === undefined) return [];
    const { partWidth, partHeight } = partParams(doc, gen, feature);
    if (partWidth === undefined || partHeight === undefined) return [];
    if (Math.abs(partWidth - width) < 0.05 && Math.abs(partHeight - height) < 0.05) return [];
    return [{ feature, was: { width, height }, now: { width: partWidth, height: partHeight } }];
  });
}

/**
 * What a feature is missing, or has too weak, as it is drawn now (see
 * {@link PartProblem}). Worked out from the values it was last built with, so it
 * is true of the drawing and not of what a rebuild would make. The exception is a
 * part that could not follow a variable or the stock: that is told by the new values.
 */
export function featureProblems(doc: CADDocument, feature: FeatureInstance): PartProblem[] {
  const gen = findGenerator(feature.generatorId);
  if (!gen) return [];
  const at = (params: Record<string, number>) =>
    new Sketch({ params, flatten: () => [], stock: stockDatum(doc), displayUnit: doc.displayUnit });
  const s = at({ ...feature.params });
  try {
    gen.build(s);
    const wanted = resolveFeatureParams(doc, feature);
    if (Object.keys(wanted).some((k) => wanted[k] !== feature.params[k])) {
      const next = at(wanted);
      gen.build(next);
      if (next.refused) return [...s.problems, { code: "part-not-rebuilt", params: {} }];
    }
  } catch (e) {
    // A plugin that has not run for these values yet. It reports no problems anyway.
    if (!(e instanceof GeneratorPending)) throw e;
    return [];
  }
  return s.problems;
}

/** A feature that is on a part, as it was last drawn, and the document's shape for each of its own. */
function asLastDrawn(
  doc: CADDocument,
  gen: Generator,
  feature: FeatureInstance,
): { last: Sketch; now: (Entity | undefined)[] } {
  const last = new Sketch({ params: { ...feature.params }, stock: stockDatum(doc), displayUnit: doc.displayUnit });
  gen.build(last);
  const byId = new Map(doc.entities.map((e) => [e.id, e] as const));
  return { last, now: last.entityKeys.map((k) => byId.get(feature.keyIds?.[k ?? ""] ?? "")) };
}

/**
 * Run `gen` with `params` and commit the result onto `doc` as a re-editable
 * feature: every emitted entity is added, its ids collected into a group, any
 * declared variables added, and a {@link FeatureInstance} recorded so the
 * feature can later be regenerated in place (see {@link regenerateFeature}).
 */
export function runGenerator(
  doc: CADDocument,
  gen: Generator,
  params: Record<string, number> = {},
  opts: {
    flatten?: TextFlattener;
    paramExprs?: Record<string, string>;
    /** Also create the generator's suggested CAM ops (see sketch.ts OpSuggestion). */
    createOps?: boolean;
    /**
     * The user's tool library: the created ops run its tools (cam/toolPick.ts).
     * Absent (the CLI, tests), they keep the cutters the generator names.
     */
    library?: readonly ToolDef[];
    /** On a laser: how wide the beam cuts (mm), for the created cuts to make up for. */
    kerfWidth?: number;
    /** Names the parts in the reader's language (partNames.ts); absent, English. */
    partName?: PartNamer;
  } = {},
): GeneratorResult {
  const sketch = new Sketch({
    params: { ...params, ...partParams(doc, gen) },
    flatten: opts.flatten,
    stock: stockDatum(doc),
    displayUnit: doc.displayUnit,
  });
  const handles = buildOrRefuse(gen, sketch);

  // Generators draw around the origin; put the parts on the stock, clear of what
  // is already there. Parts placed one by one are parts the user moved, as far
  // as a rebuild is concerned: `offset` is the layout's, and keepPartPlacements
  // reads each part's own move off the document.
  const { offset, moves, fits, boards } = insertPlacement(doc, gen, sketch, undefined, opts.paramExprs);
  const paramExprs = followBoards(
    planBoards(doc, sketch, { exprs: opts.paramExprs }),
    opts.paramExprs,
  );
  adoptBoards(doc, boards ?? []);
  nameSketchParts(gen, sketch, opts.partName);
  prepareEntities(doc, sketch, moves);
  for (const e of sketch.entities) doc.add(e);
  upsertVariables(doc, sketch);

  // Suggested ops must be built AFTER the entities land on the doc — pocket
  // regions are seeded against live document geometry. One history step with
  // the geometry (materialTest precedent: commit entities + ops together).
  const operations = opts.createOps
    ? buildSuggestedOps(doc, sketch, opts.library, opts.kerfWidth)
    : [];
  if (gen.placement === "part") {
    // The part they are on may have a toolpath that cuts it free already.
    for (const op of operations) doc.operations.splice(insertIndexForNewOp(doc, op), 0, op);
  } else doc.operations.push(...operations);

  const group: GroupDef = {
    id: uniqueId("grp"),
    name: gen.name,
    entityIds: sketch.entities.map((e) => e.id),
  };
  doc.groups.push(group);

  const keyIds = collectKeyIds(sketch);
  const feature: FeatureInstance = {
    id: uniqueId("feat"),
    generatorId: gen.id,
    params: effectiveParams(sketch),
    groupId: group.id,
    offset,
    ...(Object.keys(paramExprs).length ? { paramExprs } : {}),
    ...(Object.keys(keyIds).length ? { keyIds } : {}),
  };
  doc.features.push(feature);
  doc.emitChange();

  return { feature, group, handles, sketch, operations, fits };
}

/**
 * Carry a generator's new suggested depth onto the operation it suggested
 * before — when the user has not made that operation's depth their own.
 *
 * Suggested ops are the user's once inserted, so this is narrow on purpose. An
 * op follows only if it still carries the suggestion's NAME, cuts nothing but
 * this feature's geometry, has no depth expression (an expression already says
 * what it follows — "through" is `-stock`), and still holds EXACTLY the depth
 * the generator suggested last time. Anything else is a choice someone made.
 *
 * Without it a Finger-Joint Box edited from 17.6 to 12.1 mm ply redrew every
 * groove for 12.1 and kept pocketing them 8.8 deep.
 *
 * Two more go the same way, by the same rule. The START depth: a hole that began
 * at the floor of a 3 mm recess begins at the floor of a 5 mm one. And WHAT IS
 * CUT: a grid of holes given another row had four holes drawn that nothing cut.
 * An op that cut every shape the generator suggested for it cuts every one it
 * suggests now; one somebody took a shape out of stays as they left it. That is
 * asked of what it cut BEFORE the rebuild (`cutLast`): a living hinge's straight
 * slits are lines and its wavy ones are not, so none of them is left to ask after.
 *
 * And one that comes BACK. A bolt that a thicker board outgrew takes its slots and
 * holes with it, and leaves their toolpaths empty. With a longer bolt they are
 * drawn again, and the empty toolpath of that name takes them: the one this part
 * emptied (see {@link waitingOp}), so that a second joint still finds its own.
 */
function followSuggestedOps(
  doc: CADDocument,
  featureId: string,
  /** The feature's shapes, and what each toolpath cut, before the rebuild. */
  idsLast: ReadonlySet<string>,
  cutLast: ReadonlyMap<CAMOperation, ReadonlySet<string>>,
  before: Sketch,
  after: Sketch,
  /** The document's shape for each one the generator drew last time, by its id in `before`. */
  docId: ReadonlyMap<string, string>,
): void {
  const was = new Map(before.opSuggestions.map((s) => [s.name, s] as const));
  for (const s of after.opSuggestions) {
    const old = was.get(s.name);
    if (!old) {
      const op = waitingOp(doc, featureId, s.name);
      if (!op) continue;
      op.entityIds = s.targets.map((t) => t.id);
      op.emptiedFrom = undefined;
      if (op.type === "pocket") op.regions = wholeRegions(doc, op.entityIds);
      if (typeof s.depth === "number" && op.paramExprs?.depth === undefined) op.depth = s.depth;
      continue;
    }
    const had = old.targets.map((t) => docId.get(t.id) ?? "").filter((id) => idsLast.has(id));
    for (const op of doc.operations) {
      if (op.name !== s.name) continue;
      const cut = cutLast.get(op);
      if (!cut?.size || ![...cut].every((id) => idsLast.has(id))) continue;
      if (
        typeof s.depth === "number" &&
        typeof old.depth === "number" &&
        op.paramExprs?.depth === undefined &&
        Math.abs(op.depth - old.depth) <= 1e-9
      )
        op.depth = s.depth;
      // Only from one recess to another, or to none. A recess that is new may have no
      // toolpath, and starting at its floor would then plunge through solid wood.
      if (
        old.startDepth !== undefined &&
        op.paramExprs?.startDepth === undefined &&
        Math.abs((op.startDepth ?? 0) - old.startDepth) <= 1e-9
      )
        op.startDepth = s.startDepth;
      if (s.thread && old.thread) followThread(op, old.thread, s.thread);
      const cuts = new Set(op.entityIds);
      const now = s.targets.map((t) => t.id);
      if (now.some((id) => !cuts.has(id)) && had.length > 0 && had.every((id) => cut.has(id))) {
        op.entityIds = now;
        if (op.regions) op.regions = wholeRegions(doc, now);
      }
    }
  }
}

/**
 * Whether a toolpath has nothing left to cut: no shapes, and no area whose outline is
 * still drawn. One that cuts by areas alone is not empty (see CAMOperation.regions).
 */
function lostItsShapes(doc: CADDocument, op: CAMOperation): boolean {
  if (op.entityIds.length > 0) return false;
  if (!op.regions?.length) return true;
  const live = new Set(doc.entities.map((e) => e.id));
  return op.regions.every((r) => r.containingLoops.some((loop) => loop.some((id) => !live.has(regionRefBaseId(id)))));
}

/**
 * The empty toolpath of this name that a part's shapes go back to: the one that had them.
 * Never one another part emptied, which holds the bit and the feeds chosen for that part.
 * A file from before {@link CAMOperation.emptiedFrom} does not say whose one was, and it
 * goes to whoever asks first.
 */
function waitingOp(doc: CADDocument, featureId: string, name: string): CAMOperation | undefined {
  const empty = doc.operations.filter((o) => o.name === name && lostItsShapes(doc, o));
  return empty.find((o) => o.emptiedFrom === featureId) ?? empty.find((o) => o.emptiedFrom === undefined);
}

/**
 * The cuts a part would gain by being rebuilt as `after`: those it did not have as
 * `before`, that no toolpath is waiting for. None for a part that is not cut at all.
 * One it had already and nobody cuts is one somebody took out.
 */
export function newCuts(
  doc: CADDocument,
  feature: FeatureInstance,
  before: Sketch,
  after: Sketch,
): OpSuggestion[] {
  const partIds = new Set(doc.groups.find((g) => g.id === feature.groupId)?.entityIds);
  if (!doc.operations.some((op) => op.entityIds.some((id) => partIds.has(id)))) return [];
  const had = new Set(before.opSuggestions.map((s) => s.name));
  return after.opSuggestions.filter((s) => !had.has(s.name) && !waitingOp(doc, feature.id, s.name));
}

/**
 * A hole redrawn for another screw is threaded for that screw. Each size on its own,
 * and only one that still holds what the part gave it.
 */
function followThread(op: CAMOperation, was: ThreadSuggestion, now: ThreadSuggestion): void {
  const fields = [
    ["threadDiameter", was.diameter, now.diameter],
    ["threadPitch", was.pitch, now.pitch],
    ["threadLarger", was.larger, now.larger],
  ] as const;
  for (const [field, before, after] of fields) {
    if (op.paramExprs?.[field] === undefined && Math.abs((op[field] ?? 0) - before) <= 1e-9) op[field] = after;
  }
}

/**
 * Whether every size this feature takes from the blank is still bound to it: a
 * fixture table that is the whole board, not one the user typed a size for.
 */
function sizedByStock(sketch: Sketch, exprs: Readonly<Record<string, string>> = {}): boolean {
  const following = sketch.params.filter((p) => p.follows);
  return following.length > 0 && following.every((p) => exprs[p.name]?.trim() === p.follows);
}

/**
 * Put `sketch`, a rebuild of `feature` that is only being looked at, where the
 * feature sits now, a turn included. False when that is not how it is placed.
 */
export function moveWithFeature(doc: CADDocument, feature: FeatureInstance, sketch: Sketch): boolean {
  const gen = findGenerator(feature.generatorId);
  if (gen?.placement !== "part") return false;
  const { last, now } = asLastDrawn(doc, gen, feature);
  putBackOnPart(doc, sketch, last, now, feature.offset ?? { x: 0, y: 0 });
  return true;
}

/**
 * Regenerate an existing feature in place with `newParams` merged over the ones
 * it was built with. The generator is re-run and the fresh geometry is
 * reconciled against the feature's existing entities so surviving positions
 * KEEP THEIR IDS — CAM operations, constraints, and dimensions that reference
 * generated geometry stay valid across a parameter edit. Entities the re-run no
 * longer produces are removed in one batch; new ones are added.
 *
 * Returns the updated result, or null if the feature or its generator is unknown.
 * Throws {@link GeneratorRefused}, with the feature as it was, when there is no such
 * part at the new values.
 */
export function regenerateFeature(
  doc: CADDocument,
  featureId: string,
  newParams: Record<string, number>,
  opts: {
    flatten?: TextFlattener;
    paramExprs?: Record<string, string>;
    /** Names new parts in the reader's language; one already named keeps its name. */
    partName?: PartNamer;
    /** Also add a toolpath for each cut the part did not have before (see {@link newCuts}). */
    createOps?: boolean;
    /** The user's tools, for those. */
    library?: readonly ToolDef[];
  } = {},
): GeneratorResult | null {
  const feature = doc.features.find((f) => f.id === featureId);
  if (!feature) return null;
  const gen = findGenerator(feature.generatorId);
  if (!gen) return null;
  const group = doc.groups.find((g) => g.id === feature.groupId);
  if (!group) return null;

  const merged = { ...feature.params, ...newParams, ...partParams(doc, gen, feature) };
  const sketch = new Sketch({
    params: merged,
    flatten: opts.flatten,
    stock: stockDatum(doc),
    displayUnit: doc.displayUnit,
  });
  const handles = buildOrRefuse(gen, sketch);
  const exprs = opts.paramExprs ?? feature.paramExprs;
  const wasOn = rethickenBoards(doc, feature, sketch, exprs);
  // What the generator suggested LAST time, so an operation still holding that
  // value can be told apart from one the user has tuned (see followSuggestedOps).
  // Built AFTER the real rebuild, so a generator that refuses the new inputs
  // fails exactly as it always did. One that cannot rebuild its old inputs on
  // demand — a plugin only holds results for inputs it has already run — just
  // has nothing to compare, and its ops are left as they are.
  let before: Sketch | null = new Sketch({
    params: { ...feature.params },
    flatten: opts.flatten,
    stock: stockDatum(doc),
    displayUnit: doc.displayUnit,
  });
  try {
    gen.build(before);
  } catch {
    before = null;
  }
  // Asked of the drawing as it is, before anything in it is replaced.
  const brought =
    opts.createOps && before ? newCuts(doc, feature, before, sketch) : [];
  // Read off before either is put anywhere: where a part went is told by these.
  const drewLast = before?.entities.map(drawnOutline) ?? [];
  const drewNow = sketch.entities.map(drawnOutline);
  const drawnIds = before?.entities.map((e) => e.id) ?? [];
  const layout = layoutParts(sketch.entities);

  // Re-apply the feature's stored placement so it rebuilds where it sits — but a
  // stock-placed feature re-derives its position from the CURRENT blank on every
  // rebuild, which is exactly how a clamp follows a resized stock.
  const offset = stockPlaced(gen) ? { x: 0, y: 0 } : (feature.offset ?? { x: 0, y: 0 });
  // A table that is as big as the blank has one place it can be. The blank grows
  // from its corner and the table from its middle, so holding the old offset
  // would leave it hanging off one side.
  const seat = sizedByStock(sketch, exprs)
    ? centreOffset(doc, sketch.entities)
    : offset;

  const byId = new Map(doc.entities.map((e) => [e.id, e] as const));
  /** The document's entity for each one the generator drew last time, by index. */
  let now: (Entity | undefined)[] = [];
  /**
   * Parts still exactly where the insert put them are put on the stock again, when
   * it arranged them one by one or when they no longer all go on it as drawn (one
   * more board in the column ran off the end).
   */
  let again: InsertPlacement | null = null;
  if (before && !stockPlaced(gen)) {
    const last = matchEntities(
      group.entityIds,
      byId,
      before.entities,
      before.entityKeys,
      feature.keyIds ?? {},
    );
    const docOf = new Map(last.pairs.map((p) => [p.fresh, byId.get(p.oldId)] as const));
    now = before.entities.map((e) => docOf.get(e));
    // Nobody chose those places, so they are not kept: a thinner board makes the
    // bottom bigger, and it would grow into its neighbour. A part that was moved or nested IS kept, below.
    if (gen.placement !== "part") {
      const put = insertPlacement(doc, gen, before, group.id, feature.paramExprs, true);
      if (
        (isArranged(put) || pushedOffStock(doc, before, sketch, seat)) &&
        stillWherePut(put, before.entities, now)
      ) {
        again = insertPlacement(doc, gen, sketch, group.id, exprs);
      }
    }
  }
  const onPart = gen.placement === "part" && before !== null;
  // Holes and cutouts someone put on the parts.
  const lastAt = new Map(now.map((e, i) => [e?.id, drewLast[i]] as const));
  const added = noteAdded(doc, group, (id) => lastAt.get(id));
  nameSketchParts(gen, sketch, opts.partName);
  prepareEntities(doc, sketch, again?.moves ?? sketch.entities.map(() => (onPart ? { x: 0, y: 0 } : seat)));
  const asOne = onPart && before ? putBackOnPart(doc, sketch, before, now, seat) : null;

  /** Parts kept in place that came out bigger, as indices into sketch.entities. */
  let outgrown: number[][] = [];
  // Each part goes back where it was put — nested, turned, dragged on its own —
  // not into the generator's layout (see keepPlacement.ts). Not for a
  // stock-placed feature: where it sits is derived from the blank, by design.
  if (again) {
    if (!again.fits) outgrown = layoutParts(sketch.entities).map((p) => p.members);
  } else if (before && !stockPlaced(gen) && !onPart) {
    for (const e of before.entities) e.translate(offset);
    const kept = keepPartPlacements(
      before.entities,
      now,
      sketch.entities,
      before.entityKeys,
      sketch.entityKeys,
    );
    outgrown = kept.outgrown;
    // Once some parts have been moved, the generator's layout is no place for the
    // others: it does not know where the moved ones went. A part that is new (one
    // more shelf), or that the layout pushed along to make room for it, can come
    // out on top of one of them or off the stock. Those get a free place. A part
    // that was already in such a place before is where the user left it.
    if (kept.carried > 0) {
      const area = stockArea(doc);
      const gaps = gapsFor(doc);
      const others = featureBoxes(doc, feature.groupId);
      const boxOf = (p: number[]) => boundsOf(p.map((i) => sketch.entities[i]))!;
      const loose = [
        ...kept.reflowed.map((r) => ({ part: r.part, was: r.was as Bounds | null })),
        ...kept.added.map((part) => ({ part, was: null })),
      ];
      for (const { part, was } of loose) {
        const taken = [...kept.parts.filter((p) => p !== part).map(boxOf), ...others];
        const b = boxOf(part);
        if (isClear(b, area, taken) || (was && !isClear(was, area, []))) continue;
        const spot = findSpot(b.max.x - b.min.x, b.max.y - b.min.y, area, taken, gaps);
        if (spot) for (const i of part) sketch.entities[i].translate({ x: spot.x - b.min.x, y: spot.y - b.min.y });
        else outgrown.push(part);
      }
    }
  }
  // A part drawn for one thickness goes on the board of that thickness, wherever
  // it was: cut from the one it was on, it would not fit its own joints.
  const boardParts = planBoards(doc, sketch, { exprs, skipGroup: group.id, layout });
  if (again) adoptBoards(doc, again.boards ?? []);
  else {
    for (const p of boardParts) {
      const boxOf = () => unionBox(p.members.map((i) => sketch.entities[i].bounds()))!;
      const on = boardUnder(doc, boxOf());
      // On no sheet at all is where someone put it, unless its board went from under it.
      if (on === undefined && wasOn.length === 0) continue;
      const thickness = (b: Board | null) => b?.thickness ?? doc.stockThickness;
      if (on !== undefined && Math.abs(thickness(on) - thickness(p.board)) < 0.01) continue;
      let move: Pt | null = p.move;
      if (p.board) adoptBoards(doc, [p.board]);
      else {
        const others = sketch.entities.filter((_, i) => !p.members.includes(i));
        const taken = [...others.map((e) => e.bounds()), ...featureBoxes(doc, group.id)];
        const { min, max } = boxOf();
        const spot = findSpot(max.x - min.x, max.y - min.y, stockArea(doc), taken, gapsFor(doc));
        move = spot && { x: spot.x - min.x, y: spot.y - min.y };
      }
      if (move) for (const i of p.members) sketch.entities[i].translate(move);
      if (!move || !p.fits) outgrown.push(p.members);
    }
  }
  // Without a rebuild to ask, what the feature says it drew.
  const keysLast = before
    ? before.entityKeys.filter((k) => k !== undefined)
    : feature.keyIds && Object.keys(feature.keyIds);
  const { pairs, added: extra, removedIds } = matchEntities(
    group.entityIds,
    byId,
    sketch.entities,
    sketch.entityKeys,
    feature.keyIds ?? {},
    keysLast && new Set(keysLast),
  );
  // Which side is the longer can change with the size: a shelf narrower than it
  // is deep has its grain along its width. So the generator's own follows the
  // rebuild, and one turned across it by hand is still across it.
  const drew = new Map(before?.entities.map((e, i) => [now[i]?.id, e.grain]));
  for (const p of pairs) {
    const was = byId.get(p.oldId)?.grain;
    const own = drew.get(p.oldId);
    if (was !== own)
      p.fresh.grain = was && own && p.fresh.grain ? (p.fresh.grain === "length" ? "width" : "length") : was;
    doc.replaceInstanceEntity(p.oldId, p.fresh);
  }
  for (const e of extra) doc.add(e);
  const idsLast = new Set(group.entityIds);
  const cutLast = new Map(doc.operations.map((op) => [op, new Set(op.entityIds)] as const));

  // The group record must reflect the new membership BEFORE the batched
  // removal: pruneReferences trims groups to live ids (dropping the feature if
  // its group empties) and must see the post-regen membership, not the stale
  // one. Survivors carry their old ids here — replaceInstanceEntity moved them
  // onto the fresh entities.
  group.entityIds = sketch.entities.map((e) => e.id);
  if (removedIds.length) doc.batchRemove(removedIds);
  // Ids are final now. The next solve hands these to the app, which asks
  // whether they crowd anything (see CADDocument.outgrownParts).
  for (const part of outgrown) doc.outgrownParts.push(part.map((i) => sketch.entities[i].id));
  const nowAt = new Map(sketch.entities.map((e, i) => [e.id, drewNow[i]] as const));
  doc.addedToCheck.push(...added.follow((id) => nowAt.get(id)));

  // An area goes with the shapes that drew it, or the toolpath looks as if it still had some.
  for (const [op, cut] of cutLast) {
    if (cut.size === 0 || !lostItsShapes(doc, op)) continue;
    op.regions = undefined;
    // The group has its new shapes by now, so whose the old ones were is said here.
    if ([...cut].some((id) => idsLast.has(id))) op.emptiedFrom = feature.id;
  }

  upsertVariables(doc, sketch);
  const operations: CAMOperation[] = [];
  if (before) {
    const docId = new Map(drawnIds.map((id, i) => [id, now[i]?.id ?? ""] as const));
    followSuggestedOps(doc, feature.id, idsLast, cutLast, before, sketch, docId);
    operations.push(...buildSuggestedOps(doc, sketch, opts.library, undefined, brought));
    for (const op of operations) doc.operations.splice(insertIndexForNewCut(doc, sketch, op), 0, op);
  }
  feature.params = effectiveParams(sketch);
  if (again) feature.offset = again.offset;
  else if (seat !== offset) feature.offset = seat;
  else if (asOne) feature.offset = { x: asOne.tx, y: asOne.ty };
  // Ids are final here (survivors got theirs back via replaceInstanceEntity),
  // so the key map can be rebuilt for the next regeneration.
  const keyIds = collectKeyIds(sketch);
  feature.keyIds = Object.keys(keyIds).length ? keyIds : undefined;
  // `paramExprs` replaces wholesale when the caller PROVIDES it (an empty object
  // clears every stored expr — a field the user blanked out reverts to a plain
  // literal); omitting the option leaves whatever exprs are already stored
  // untouched, which is what regenerateStaleFeatures relies on.
  // Either way a thickness typed for a part's board follows that board from here on.
  if (opts.paramExprs !== undefined || boardParts.length > 0) {
    const next = followBoards(boardParts, exprs);
    feature.paramExprs = Object.keys(next).length ? next : undefined;
  }
  doc.boards = doc.boards.filter(
    (b) => !wasOn.includes(b.id) || boardIsRead(doc, b.id) || shapesOnBoard(doc, b).length > 0,
  );
  doc.emitChange();

  return { feature, group, handles, sketch, operations, fits: true };
}

// ---------------------------------------------------------------------------
// Expression resolution & auto-regeneration — mirrors patternEngine.ts's
// isParamStale / regenerateStalePatterns / reconcileLoadedPatterns so features
// and patterns behave the same way under variable edits and file load.

/**
 * `f.params` with every `paramExprs` entry re-evaluated against the document's
 * current variables (and `stock`). A param with no expression, or one that
 * fails to evaluate (unknown/renamed variable, syntax error), keeps its cached
 * numeric — the engine is the source of truth at run/regen/load time, so a
 * feature always reflects the latest variable values, but a bad expression
 * never blanks out working geometry.
 */
export function resolveFeatureParams(doc: CADDocument, f: FeatureInstance): Record<string, number> {
  const resolved: Record<string, number> = { ...f.params };
  if (!f.paramExprs) return resolved;
  const vm = varMap(doc.variables, builtinContext(doc));
  for (const [k, expr] of Object.entries(f.paramExprs)) {
    const v = evalExpr(expr, vm);
    if (v !== null && Number.isFinite(v)) resolved[k] = v;
  }
  return resolved;
}

/**
 * True if a feature's expression-driven params would rebuild differently from
 * what is currently on the document — i.e. a referenced variable changed.
 *
 * This is a PROBE-RUN comparison, not a raw compare of resolved exprs against
 * cached params: `Sketch.param` clamps (and may round) a param to its declared
 * [min,max], so a resolved value that lands outside that range would compare
 * unequal to the already-clamped cache FOREVER, flagging the feature stale on
 * every check and causing a regen storm on each variable edit. Building a
 * throwaway probe sketch and comparing ITS effective params (post-clamp)
 * against the cache asks the right question — "would a rebuild produce
 * different effective params?" — which is idempotent: one regeneration makes
 * the feature clean again even when its expression sits outside range.
 */
export function isFeatureStale(doc: CADDocument, f: FeatureInstance): boolean {
  if (!f.paramExprs || Object.keys(f.paramExprs).length === 0) return false;
  const gen = findGenerator(f.generatorId);
  if (!gen) return false;
  const probe = new Sketch({
    params: resolveFeatureParams(doc, f),
    flatten: () => [],
    stock: stockDatum(doc),
  });
  try {
    gen.build(probe);
  } catch (e) {
    if (!(e instanceof GeneratorPending)) throw e;
    // Not answerable yet: ask, and let the ready listener repeat this pass.
    prepareInBackground(gen, probe.inputs);
    return false;
  }
  // A parameter the file has no value for is one the generator has gained since,
  // and was built at its default. That is not a change: without this, every
  // parameter added to a generator rebuilt every older file as it opened.
  return probe.params.some((p) => p.value !== (f.params[p.name] ?? p.def));
}

/**
 * Regenerate every feature whose expression-driven params are stale relative
 * to the document's current variables. Returns whether anything regenerated;
 * the caller owns the history transaction and re-solves afterwards (mirrors
 * {@link ../model/patternEngine.regenerateStalePatterns}).
 */
export function regenerateStaleFeatures(
  doc: CADDocument,
  opts: { flatten?: TextFlattener } = {},
): boolean {
  let changed = false;
  for (const f of [...doc.features]) {
    if (!isFeatureStale(doc, f)) continue;
    // Nobody is looking at this part's dialog, which is where its notes are.
    try {
      const res = regenerateFeature(doc, f.id, resolveFeatureParams(doc, f), opts);
      if (res?.sketch.problems.length) doc.problemsToTell.push(f.id);
    } catch (e) {
      if (!(e instanceof GeneratorRefused)) throw e;
      doc.problemsToTell.push(f.id);
    }
    // Also when it was refused: what there is to tell is told after a solve.
    changed = true;
  }
  return changed;
}

/**
 * Rebuild every feature that placed itself against the blank. Returns whether
 * anything rebuilt; the caller owns the history transaction and re-solves.
 *
 * Unconditional for those features rather than staleness-checked, because the
 * thing that changed — where the blank is — is not one of their PARAMS, so
 * {@link isFeatureStale} cannot see it. Rebuilding is cheap (there are only ever
 * a handful of clamps), idempotent, and preserves entity ids through
 * `regenerateFeature`, so attached ops, constraints and dimensions survive.
 *
 * This is what makes a clamp stay on the edge it grips when the stock is resized
 * or moved. Without it a clamp would keep the position the blank had when it was
 * inserted, quietly describing workholding that is no longer there — and the
 * pre-flight collision check would be reasoning about the wrong geometry.
 */
export function regenerateStockPlacedFeatures(
  doc: CADDocument,
  opts: { flatten?: TextFlattener } = {},
): boolean {
  let changed = false;
  for (const f of [...doc.features]) {
    const gen = findGenerator(f.generatorId);
    if (!gen || !stockPlaced(gen)) continue;
    try {
      regenerateFeature(doc, f.id, resolveFeatureParams(doc, f), opts);
    } catch (e) {
      if (!(e instanceof GeneratorPending)) throw e;
      // `build` threw before regenerateFeature touched the document.
      const merged = { ...f.params, ...resolveFeatureParams(doc, f) };
      prepareInBackground(gen, {
        params: merged,
        stock: stockDatum(doc),
        displayUnit: doc.displayUnit,
      });
      continue;
    }
    changed = true;
  }
  return changed;
}

/**
 * Reconcile features right after a file loads: regenerate any feature whose
 * expression-driven params no longer match the loaded params (the classic
 * hand- or AI-authored mismatch, or a variable edited outside RapidCAM).
 * Well-formed files are untouched (mirrors
 * {@link ../model/patternEngine.reconcileLoadedPatterns}).
 */
export function reconcileLoadedFeatures(doc: CADDocument): void {
  for (const f of [...doc.features]) {
    if (!isFeatureStale(doc, f)) continue;
    try {
      regenerateFeature(doc, f.id, resolveFeatureParams(doc, f));
    } catch (e) {
      // It stays as it was saved, and the export check says so (featureProblems).
      if (!(e instanceof GeneratorRefused)) throw e;
    }
  }
}

/**
 * Record that a feature's geometry has been dragged or nudged, so the move
 * survives the next regenerate.
 *
 * {@link FeatureInstance.offset} is the translation applied to a generator's
 * origin-based output, and its documented purpose is that editing a parameter
 * rebuilds the feature WHERE IT SITS rather than back at the origin. Nothing
 * kept it current: the geometry moved and the offset did not, so the next
 * parameter edit quietly put the part back where it was inserted. Measured on a
 * finger-box — inserted at x 91, dragged to 116, regenerated at 91.
 *
 * Lives here rather than on `CADDocument` because the decision needs the
 * GENERATOR: a `placement: "stock"` feature reads the blank instead of carrying
 * an offset, so `runGenerator` gives it `{0,0}` and regeneration re-derives its
 * position. Shifting that value is inert — the clamp still lands on the blank
 * edge — but it would leave a number in the file that nothing reads and that
 * contradicts where the part is.
 *
 * Only when the WHOLE feature moved. Dragging one member of a feature is not a
 * translation of the feature, and shifting the offset for it would relocate
 * everything else the next time the generator ran.
 */
export function noteFeatureTranslation(
  doc: CADDocument,
  moved: readonly Entity[],
  d: { x: number; y: number },
): void {
  if (doc.features.length === 0 || (d.x === 0 && d.y === 0)) return;
  const movedIds = new Set(moved.map((e) => e.id));
  for (const f of doc.features) {
    if (!f.offset) continue;
    if (stockPlaced(findGenerator(f.generatorId) ?? ({} as Generator))) continue;
    const g = doc.groups.find((gr) => gr.id === f.groupId);
    if (!g || g.entityIds.length === 0) continue;
    if (!g.entityIds.every((id) => movedIds.has(id))) continue;
    f.offset = { x: f.offset.x + d.x, y: f.offset.y + d.y };
  }
}
