import { isMaterialId } from "../cam/materials";
import { builtinFlutes } from "../cam/toolLibrary";
import { oneLine } from "../cam/postprocessors/base";
import { DEFAULTS, type ToolDef } from "../cam/types";
import { collectEmbeddedFonts, type EmbeddedFont, registerEmbeddedFont } from "../core/fontManager";
import {
  collectEmbeddedImages,
  type EmbeddedImage,
  registerEmbeddedImage,
} from "../core/imageManager";
import { StorageKeys } from "../core/storageKeys";
import type { Unit } from "../core/units";
import { reconcileLoadedFeatures } from "../generators";
import { frozenBlockFields } from "../model/blockLibrary";
import type { Board, CADDocument, CutsViewSetting, DocSnapshot } from "../model/document";
import { cloneBoard, DEFAULT_FIT_ALLOWANCE, DEFAULT_STOCK_THICKNESS, hasNullField } from "../model/document";
import { RasterImageEntity, TextEntity } from "../model/entities";
import { reconcileLoadedPatterns } from "../model/patternEngine";
import { upgradeSlotConstraints } from "../model/slotUpgrade";
import { showError } from "../ui/errorNotice";
import { pruneRecentPayloads, saveRecentPayload } from "./recentsStore";

export const RCAM_VERSION = 3 as const;

export interface RcamFile {
  version: typeof RCAM_VERSION;
  name: string;
  canvas: { width: number; height: number };
  displayUnit: string;
  stockThickness?: number;
  /** Joint fit allowance, mm (the `fit` keyword). Omitted/absent = 0.1. */
  fitAllowance?: number;
  /** The project's material (`cam/materials.ts` MATERIAL_IDS). Omitted = not set. */
  material?: string;
  /** Incrementing serial counter. Omitted/absent = 1. */
  counter?: number;
  /** Optional positioned flat stock within the work area (canvas). Omitted = fills the work area. */
  stockRect?: { x: number; y: number; width: number; height: number } | null;
  /** Sheets of a re-nested job beyond the first. Omitted = one sheet. */
  nestSheets?: { count: number; gap: number };
  /** Boards beside the stock, each with its own thickness. Omitted = none. */
  boards?: Board[];
  origin?: { x: string; y: string; z: string };
  /** Machine kind ("mill" | "laser"). Omitted/absent in old files = "mill". */
  machineKind?: string;
  /** Optional end-of-program park position (work coords, mm). Omitted when off. */
  endPosition?: { x: number; y: number } | null;
  toolChangePosition?: { x: number; y: number } | null;
  /** Optional double-sided (flip) machining setup. Omitted when single-sided. */
  flip?: {
    axis: "h" | "v";
    registration: "pins" | "none";
    pinDiameter: number;
    pinDepth: number;
    pins: { x: number; y: number }[];
  } | null;
  /** Optional cylindrical/rotary wrap setup. Omitted for flat work. */
  rotary?: {
    diameter: number;
    wrapAxis: "x" | "y";
    zero?: "surface" | "center";
  } | null;
  /** Optional job metadata (job/revision/notes). Omitted when all fields empty. */
  metadata?: { job?: string; revision?: string; notes?: string };
  /** How strongly the cuts show under the drawing, 0 to 1. Omitted = never set. */
  cutsView?: CutsViewSetting;
  groups?: unknown[];
  /** Linked block definitions (Phase 2b). Omitted when none. */
  blockDefinitions?: unknown[];
  /** Parametric generator features (re-editable). Omitted when none. */
  features?: unknown[];
  layers?: unknown[];
  activeLayerId?: string;
  entities: unknown[];
  constraints: unknown[];
  dimensions: unknown[];
  variables?: unknown[];
  bindings?: unknown[];
  patterns?: unknown[];
  /** Finger joints between edges. Omitted when none. */
  fingerJoints?: unknown[];
  operations?: unknown[];
  tools?: unknown[];
  /** Non-bundled fonts referenced by text entities, embedded so the file cuts
   *  identically on any machine. Bundled fonts resolve by id and are omitted. */
  fonts?: EmbeddedFont[];
  /** Greyscale pixels for image entities, embedded so a raster engrave reproduces
   *  anywhere. Stripped from the localStorage caches (recents/draft) — they're big. */
  images?: EmbeddedImage[];
}

/**
 * Strip blank/whitespace-only fields from a metadata object; returns the
 * trimmed object, or `null` when nothing meaningful remains (so callers can
 * omit the field entirely rather than persisting an empty `{}`).
 */
function cleanMetadata(
  m: { job?: string; revision?: string; notes?: string } | undefined,
): { job?: string; revision?: string; notes?: string } | null {
  if (!m) return null;
  const out: { job?: string; revision?: string; notes?: string } = {};
  for (const k of ["job", "revision", "notes"] as const) {
    const v = m[k]?.trim();
    if (v) out[k] = v;
  }
  return Object.keys(out).length ? out : null;
}

/**
 * Upgrade a legacy v1 file (the old "serialized session snapshot" shape) to v2:
 * drop transient editor state (`isConstructionMode`, the `selected*` fields, and
 * each entity's `selected` flag). v1 had no embedded fonts, so none are added.
 */
export function migrateV1ToV2(old: Record<string, unknown>): Record<string, unknown> {
  const {
    isConstructionMode: _m,
    selectedPoints: _sp,
    selectedSegments: _ss,
    selectedConstraintId: _sc,
    selectedDimensionId: _sd,
    version: _v,
    entities,
    ...rest
  } = old as Record<string, unknown> & { entities?: Record<string, unknown>[] };
  return {
    ...(rest as object),
    version: 2,
    entities: (entities ?? []).map(({ selected: _s, ...keep }) => keep),
  } as Record<string, unknown>;
}

/**
 * v2 → v3: machine configuration left the file. A `.rcam` is a drawing, so it
 * carries the design and not the author's controller — `postProcessor`,
 * `hasToolChanger` and the machine half of the rotary block (`axisWord`,
 * `arcTolerance`) are dropped and read from the local machine profile instead.
 * See SETTINGS_MODEL.md. Everything dropped here is recoverable from the
 * opener's own machine, which is the point.
 */
export function migrateV2ToV3(old: Record<string, unknown>): RcamFile {
  const {
    postProcessor: _pp,
    hasToolChanger: _tc,
    rotary,
    ...rest
  } = old as Record<string, unknown> & { rotary?: Record<string, unknown> };
  const jobRotary = rotary
    ? (({ axisWord: _a, arcTolerance: _at, ...keep }) => keep)(rotary)
    : undefined;
  return {
    ...(rest as object),
    version: RCAM_VERSION,
    ...(jobRotary ? { rotary: jobRotary } : {}),
  } as RcamFile;
}

/** Parse raw .rcam text into a current-version file, migrating older versions. */
export function parseRcam(text: string): RcamFile {
  try {
    return normalizeRcam(JSON.parse(text));
  } catch (e) {
    throw new Error(`Invalid .rcam file format: ${(e as Error).message}`);
  }
}

/**
 * Coerce a parsed object to the current version. Migrations CHAIN — a v1 file
 * goes v1 → v2 → v3 — so adding a version only ever means adding one step.
 */
export function normalizeRcam(raw: unknown): RcamFile {
  const v = (raw as { version?: unknown }).version;
  if (v === RCAM_VERSION) return raw as RcamFile;
  if (v === 1) return migrateV2ToV3(migrateV1ToV2(raw as Record<string, unknown>));
  if (v === 2) return migrateV2ToV3(raw as Record<string, unknown>);
  throw new Error(`Unsupported .rcam version: ${String(v)}`);
}

export interface RecentEntry {
  name: string;
  savedAt: number;
  data: RcamFile;
}

const RECENTS_KEY = StorageKeys.recents;
const MAX_RECENTS = 5;

export function getRecents(): RecentEntry[] {
  try {
    return JSON.parse(localStorage.getItem(RECENTS_KEY) ?? "[]");
  } catch {
    return [];
  }
}

/**
 * localStorage.setItem that never throws — e.g. on QuotaExceededError. Returns
 * whether the write succeeded. localStorage is the wrong home for large blobs;
 * callers must treat a `false` as "cache skipped", never as a hard failure.
 */
export function trySetItem(key: string, value: string): boolean {
  try {
    localStorage.setItem(key, value);
    return true;
  } catch (e) {
    console.warn(`[storage] could not write "${key}" (quota exceeded?):`, e);
    return false;
  }
}

/**
 * Strip embedded font bytes from a file before it goes into a localStorage-backed
 * cache (recents, autosave draft). The font registry already holds them for the
 * current session, and the durable home for font bytes is the .rcam file on disk —
 * so caching MB-sized base64 here would only risk blowing the localStorage quota.
 * After a full browser restart a restored cache may reference an unloaded font;
 * that surfaces as the missing-font warning rather than silent breakage.
 */
export function stripEmbeddedFonts(file: RcamFile): RcamFile {
  if (!file.fonts && !file.images) return file;
  const { fonts: _drop, images: _drop2, ...rest } = file;
  return rest;
}

export function pushRecent(entry: RecentEntry): void {
  const light: RecentEntry = { ...entry, data: stripEmbeddedFonts(entry.data) };
  let list = getRecents().filter((r) => r.name !== light.name);
  list.unshift(light);
  list = list.slice(0, MAX_RECENTS);
  // Recents are a convenience cache: if the list still won't fit, drop the oldest
  // entries until it does — never throw out of a save/open.
  while (list.length > 0 && !trySetItem(RECENTS_KEY, JSON.stringify(list))) {
    list.pop();
  }
  // The localStorage copy above is stripped of fonts and images to fit the quota,
  // which is fine for rendering the list but lossy for reopening. Keep the
  // faithful document in IndexedDB, and prune payloads for entries that just
  // aged (or were evicted) out. Fire-and-forget: `pushRecent` stays synchronous
  // for its callers, and a failed cache write must never fail a save.
  const names = list.map((r) => r.name);
  if (names.includes(entry.name)) {
    void saveRecentPayload(entry.name, entry.data).then(() => pruneRecentPayloads(names));
  } else {
    void pruneRecentPayloads(names);
  }
}

/**
 * Options for the ONE caller that does not want a faithful file.
 *
 * This is a save path, and the app has already been bitten once by a document
 * that was stripped to fit somewhere and then became the thing you OPEN. So the
 * lossy mode is not a boolean anyone can pass by accident on the way to writing
 * a .rcam — it is spelled out, defaults to faithful, and is used by exactly one
 * channel: the estimate request in cam/gcodeWorkerClient.ts, whose result is a
 * number that is thrown away, never a file.
 */
export interface SerializeDocOptions {
  /**
   * Embed the greyscale pixels of the document's images (default true).
   *
   * `false` produces a file that will NOT reproduce a raster engrave — do not
   * write it to disk, to IndexedDB, or to a share link. It exists because
   * base64-ing them is main-thread work, and the estimate channel usually needs
   * none of it: on a relief document this call measured 159ms at 2000x2000 and
   * 324ms at 3000x3000, against 0.0ms without the pixels. See
   * `estimateNeedsImagePixels` in cam/gcode.ts, which decides.
   */
  embedImages?: boolean;
}

export function serializeDoc(doc: CADDocument, name: string, opts?: SerializeDocOptions): RcamFile {
  const snap = doc.snapshot();
  // Only persist tools actually referenced by an operation, so tools the user
  // forked away from don't linger in the saved file.
  const usedToolIds = new Set(doc.operations.map((op) => op.toolId).filter(Boolean));
  const tools = (snap.tools ?? []).filter((t) => usedToolIds.has(t.id));
  // Embed the (non-bundled) fonts any text entity references, so the file
  // reproduces its glyph outlines — and therefore its toolpaths — anywhere.
  const fontIds = doc.entities
    .filter((e): e is TextEntity => e instanceof TextEntity)
    .map((e) => e.fontId);
  const fonts = collectEmbeddedFonts(fontIds);
  // Embed the greyscale pixels of any image entity so a raster engrave reproduces
  // on another machine.
  const imageIds =
    opts?.embedImages === false
      ? []
      : doc.entities
          .filter((e): e is RasterImageEntity => e instanceof RasterImageEntity)
          .map((e) => e.imageId);
  const images = collectEmbeddedImages(imageIds);
  // The file describes a design, not an editor session: drop the transient
  // `selected` flag from every entity (selection/mode are not persisted).
  const entities = snap.entities.map(({ selected: _s, ...rest }) => rest);
  // The file describes a design, not an editor session — and a block left part
  // way through `Edit Block` is session state: it carries `rigid: false` so its
  // members can be edited loose. Persisting that writes the block out as a plain
  // group and loses it for good on reopen, and because autosave fires 2 s after
  // any change (projectManager.scheduleAutosave) it needed no user action at all.
  //
  // So write the block as its finish would leave it — and only in the FILE. The
  // live document is untouched, because the alternative (finishing the edit for
  // real on save) would kick the user out of Edit Block every two seconds.
  // EVERY block on the edit path, not just the innermost: with nesting the user
  // can be several levels in, and each of those blocks is carrying `rigid:false`.
  const groups = (snap.groups as { id: string }[]).map((g) => {
    if (!doc.isEditingBlock(g.id)) return g;
    const live = doc.groups.find((b) => b.id === g.id);
    return live ? { ...g, ...frozenBlockFields(doc, live) } : g;
  });
  // Definitions' members are geometry, not selection — strip `selected` here too,
  // so the file matches the schema (whose entity defs omit the field).
  const blockDefinitions = (snap.blockDefinitions ?? []).map((d) => ({
    ...d,
    entities: d.entities.map(({ selected: _s, ...rest }) => rest),
  }));
  return {
    version: RCAM_VERSION,
    name,
    canvas: { ...doc.canvas },
    displayUnit: doc.displayUnit,
    stockThickness: doc.stockThickness,
    // Omitted when it is the default, like `counter` below: a file saved before
    // the field existed must not gain a line on its next save.
    ...(doc.fitAllowance !== DEFAULT_FIT_ALLOWANCE ? { fitAllowance: doc.fitAllowance } : {}),
    // Omitted when not set, for the same reason.
    ...(doc.material ? { material: doc.material } : {}),
    // Omitted when it is the default. The format says "absent = 1", and every
    // file shipped in examples/ omits it, so writing it unconditionally made a
    // first save differ from the committed file by a line nobody had edited.
    ...(doc.counter !== 1 ? { counter: doc.counter } : {}),
    ...(doc.stockRect ? { stockRect: { ...doc.stockRect } } : {}),
    ...(doc.nestSheets ? { nestSheets: { ...doc.nestSheets } } : {}),
    ...(doc.boards.length > 0 ? { boards: doc.boards.map(cloneBoard) } : {}),
    origin: { x: doc.origin.x, y: doc.origin.y, z: doc.origin.z },
    ...(doc.machineKind !== "mill" ? { machineKind: doc.machineKind } : {}),
    ...(doc.endPosition ? { endPosition: { ...doc.endPosition } } : {}),
    ...(doc.toolChangePosition ? { toolChangePosition: { ...doc.toolChangePosition } } : {}),
    ...(doc.flip ? { flip: { ...doc.flip, pins: doc.flip.pins.map((p) => ({ ...p })) } } : {}),
    // Only the JOB half of the rotary setup is written: the cylinder is the
    // stock, but the axis word and arc tolerance are the machine's (v3).
    ...(doc.rotary
      ? {
          rotary: {
            diameter: doc.rotary.diameter,
            wrapAxis: doc.rotary.wrapAxis,
            ...(doc.rotary.zero ? { zero: doc.rotary.zero } : {}),
          },
        }
      : {}),
    ...(cleanMetadata(doc.metadata) ? { metadata: cleanMetadata(doc.metadata)! } : {}),
    ...(doc.cutsView ? { cutsView: { ...doc.cutsView } } : {}),
    groups: groups as unknown[],
    ...(blockDefinitions.length ? { blockDefinitions: blockDefinitions as unknown[] } : {}),
    ...(snap.features?.length ? { features: snap.features as unknown[] } : {}),
    layers: snap.layers as unknown[],
    activeLayerId: snap.activeLayerId,
    entities: entities as unknown[],
    constraints: snap.constraints as unknown[],
    dimensions: snap.dimensions as unknown[],
    variables: snap.variables as unknown[],
    bindings: snap.bindings as unknown[],
    patterns: snap.patterns as unknown[],
    ...(snap.fingerJoints?.length ? { fingerJoints: snap.fingerJoints as unknown[] } : {}),
    operations: snap.operations as unknown[],
    tools: tools as unknown[],
    ...(fonts.length ? { fonts } : {}),
    ...(images.length ? { images } : {}),
  };
}

export function saveFile(doc: CADDocument, name: string): void {
  const file = serializeDoc(doc, name);
  downloadRcam(file, name, "application/json");
  pushRecent({ name, savedAt: Date.now(), data: file });
}

/**
 * Download a copy to open somewhere else; what is open here stays as it is.
 * Answers with the file's name.
 *
 * Its type is the one the desktop installers register, not JSON's: a browser told
 * to always open files like this one must not start opening every JSON file.
 */
export function downloadCopy(doc: CADDocument, name: string): string {
  return downloadRcam(serializeDoc(doc, name), name, "application/x-rcam+json");
}

function downloadRcam(file: RcamFile, name: string, type: string): string {
  const blob = new Blob([JSON.stringify(file, null, 2)], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name.endsWith(".rcam") ? name : `${name}.rcam`;
  a.click();
  URL.revokeObjectURL(url);
  return a.download;
}

/**
 * Fill the schema-optional per-operation fields (`side`, `stepdown`,
 * `stepover`) with the same defaults the UI uses, so a hand- or AI-authored
 * file may omit what its op type ignores (a drill needs no `side`) and the
 * generators downstream never see undefined. App-written files carry all
 * three, so this is a no-op for them.
 */
/**
 * Backfill the fields older files may not carry, WITHOUT moving any key that is
 * already there.
 *
 * This used to spread the raw op over a literal holding the three defaults, and
 * that reorders: in JavaScript a key written before a spread keeps its POSITION
 * even when the spread overwrites its value, so every loaded operation came
 * back with `side`, `stepdown` and `stepover` hoisted to the front whatever
 * order the file had them in.
 *
 * The cost is the property `rcamCanonicalForm.test.ts` exists to protect —
 * "the same document must serialise to the same bytes every time... opening a
 * file and saving it dirties lines nobody edited, and every one of those is a
 * conflict waiting for the next merge". Draw a part, save, reopen, save again,
 * and every operation in the file rewrote itself. The guard could not see it
 * because it starts from a file on disk, which is already in loaded order, so
 * re-serialising it is a no-op; only a document built IN MEMORY and then
 * round-tripped shows the difference.
 *
 * A key that is there with the value `undefined` counts as left out. A file on
 * disk never has one (JSON drops them), but a recent or a draft does: IndexedDB
 * keeps them, and an operation the toolpath dialog wrote carries two dozen.
 */
/** The numeric settings of a tool. Each has a {@link DEFAULTS} entry of the same name. */
const TOOL_NUMBER_FIELDS = [
  "diameter",
  "vAngle",
  "tipDiameter",
  "tipAngle",
  "feedrate",
  "plungeRate",
  "spindleSpeed",
  "safeZ",
] as const;

/** The numeric settings of an operation: every {@link DEFAULTS} entry that is a number. */
const OP_NUMBER_FIELDS = (Object.keys(DEFAULTS) as (keyof typeof DEFAULTS)[]).filter(
  (k) => typeof DEFAULTS[k] === "number",
);

const isNumber = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** Set, but not to a number. `undefined` is not set: see {@link damagedNumbers}. */
const isDamaged = (v: unknown): boolean => v !== undefined && !isNumber(v);

/** One setting a file stored as something other than a number. */
export interface DamagedNumber {
  /** The toolpath's or tool's name, as the user knows it; or "stock". */
  where: string;
  field: string;
}

/**
 * The settings in a file that are present but not numbers: `"abc"`, `null`,
 * `{}`, a NaN. Opening such a file used to carry them straight into the
 * program, where they came out as `G1 ZNaN` or `FNaN`, or threw while posting.
 * {@link applyFile} sets each one to its default; the open path names them, so
 * a user knows which values to check before cutting. A field that is ABSENT is
 * not damaged: an older file simply predates it, and the defaults fill it in.
 * Nor is one that is `undefined`, which is how a reopened recent says absent.
 */
export function damagedNumbers(file: RcamFile): DamagedNumber[] {
  const out: DamagedNumber[] = [];
  const ops = (file.operations ?? []) as Record<string, unknown>[];
  ops.forEach((op, i) => {
    const where = typeof op.name === "string" && op.name ? op.name : `toolpath ${i + 1}`;
    for (const f of OP_NUMBER_FIELDS) if (isDamaged(op[f])) out.push({ where, field: f });
  });
  const tools = (file.tools ?? []) as Record<string, unknown>[];
  tools.forEach((tool, i) => {
    const where = `tool ${typeof tool.name === "string" && tool.name ? tool.name : i + 1}`;
    for (const f of [...TOOL_NUMBER_FIELDS, "number", "flutes"])
      if (isDamaged(tool[f])) out.push({ where, field: f });
  });
  if (file.stockThickness !== undefined && !isNumber(file.stockThickness)) {
    out.push({ where: "stock", field: "thickness" });
  }
  if (file.fitAllowance !== undefined && !isNumber(file.fitAllowance)) {
    out.push({ where: "stock", field: "fit allowance" });
  }
  for (const b of Array.isArray(file.boards) ? file.boards : []) {
    if (!(isNumber(b?.thickness) && b.thickness > 0)) {
      out.push({ where: String(b?.id ?? "board"), field: "thickness" });
    }
  }
  return out;
}

/** How many settings the message names before it stops: it has to be readable. */
const DAMAGED_LISTED = 6;

/**
 * The damaged settings in one line, under the toolpath or tool each belongs to:
 * `"Profile" depth, feedrate; "tool Bit" diameter`. A badly damaged file has
 * dozens; past the first few it ends in "…", and the message carries the count.
 */
export function damagedList(damaged: readonly DamagedNumber[]): string {
  const byOwner = new Map<string, string[]>();
  for (const { where, field } of damaged.slice(0, DAMAGED_LISTED)) {
    byOwner.set(where, [...(byOwner.get(where) ?? []), field]);
  }
  const list = [...byOwner].map(([where, fields]) => `"${where}" ${fields.join(", ")}`).join("; ");
  return damaged.length > DAMAGED_LISTED ? `${list}, …` : list;
}

/**
 * The boards a file lists, with anything that is not a board left out: parts on
 * one that is dropped lie on no sheet, and an export says so. A thickness that is
 * not a number becomes the default, and is reported ({@link damagedNumbers}).
 */
function readBoards(boards: unknown): Board[] {
  const seen = new Set<string>();
  const out: Board[] = [];
  for (const b of Array.isArray(boards) ? (boards as Partial<Board>[]) : []) {
    const size = [b?.x, b?.y, b?.width, b?.height];
    if (!size.every(isNumber) || !(b.width! > 0 && b.height! > 0)) continue;
    if (typeof b.id !== "string" || !/^[A-Za-z_]\w*$/.test(b.id) || seen.has(b.id)) continue;
    seen.add(b.id);
    const many = b.sheets && isNumber(b.sheets.count) && isNumber(b.sheets.gap) && b.sheets.count > 1;
    out.push({
      id: b.id,
      thickness: isNumber(b.thickness) && b.thickness > 0 ? b.thickness : DEFAULT_STOCK_THICKNESS,
      x: b.x!,
      y: b.y!,
      width: b.width!,
      height: b.height!,
      ...(many ? { sheets: { count: b.sheets!.count, gap: b.sheets!.gap } } : {}),
      ...(isMaterialId(b.material) ? { material: b.material } : {}),
    });
  }
  return out;
}

/** Tools with every damaged number set to its default (a damaged tool number is dropped). */
function repairTools(tools: unknown[] | undefined): unknown[] | undefined {
  return tools?.map((raw) => {
    const tool = { ...(raw as Record<string, unknown>) };
    for (const f of TOOL_NUMBER_FIELDS) if (isDamaged(tool[f])) tool[f] = DEFAULTS[f];
    if (isDamaged(tool.number)) delete tool.number;
    // A damaged flute count is dropped, not defaulted: an unknown count gets no
    // published numbers, where a guessed one could get the wrong row.
    if (isDamaged(tool.flutes)) delete tool.flutes;
    return tool;
  });
}

/**
 * A job's copies of the built-in end mills, saved before flute counts existed,
 * take the count the built-in ships with: the rule, and the reason, of the
 * library's own one-time backfill (`builtinFlutes` in `cam/toolLibrary.ts`).
 * Without it a material reaches none of an older job's toolpaths. A tool of the
 * person's own with no count stays without one: a count is never guessed, since
 * a single-flute bit on the two-flute row takes twice the chip it was tested at.
 */
function withBuiltinFlutes(tools: unknown[] | undefined): unknown[] | undefined {
  return tools?.map((raw) => {
    const tool = raw as Record<string, unknown>;
    // Only an ABSENT count: the file predates it. A damaged one says the file
    // meant some count, and `repairTools` drops it rather than overrule it.
    if (tool.flutes !== undefined) return tool;
    const flutes = builtinFlutes(tool as unknown as ToolDef);
    return flutes === undefined ? tool : { ...tool, flutes };
  });
}

function normalizeOperations(ops: unknown[] | undefined): unknown[] {
  return (ops ?? []).map((raw) => {
    const op = { ...(raw as Record<string, unknown>) };
    for (const f of OP_NUMBER_FIELDS) if (isDamaged(op[f])) op[f] = DEFAULTS[f];
    // A name is one line. A file can say otherwise, and a program prints the name.
    if (typeof op.name === "string") op.name = oneLine(op.name);
    if (op.side === undefined) op.side = "outside";
    if (op.stepdown === undefined) op.stepdown = DEFAULTS.stepdown;
    if (op.stepover === undefined) op.stepover = DEFAULTS.stepover;
    return op;
  });
}

/** Anything that is not 0 to 1 was never set. */
function readCutsView(v: unknown): CutsViewSetting | null {
  if (typeof v !== "object" || v === null) return null;
  const out: CutsViewSetting = {};
  for (const key of ["show", "simulate"] as const) {
    const n = (v as CutsViewSetting)[key];
    if (isNumber(n) && n >= 0 && n <= 1) out[key] = n;
  }
  return Object.keys(out).length > 0 ? out : null;
}

export function applyFile(doc: CADDocument, fileIn: RcamFile): void {
  // Tolerate legacy v1 files arriving via recents/autosave drafts.
  const file = normalizeRcam(fileIn);
  // Register embedded fonts/images before restoring, so text & image entities
  // resolve their glyphs/pixels.
  for (const f of file.fonts ?? []) registerEmbeddedFont(f);
  for (const img of file.images ?? []) registerEmbeddedImage(img);
  doc.displayUnit = file.displayUnit as Unit;
  // Build a DocSnapshot from the file, injecting empty selection/mode state —
  // those are not persisted, but doc.restore() expects them present.
  const snap: DocSnapshot = {
    // A null where a number belongs is dropped HERE, at the boundary where
    // untrusted data enters, rather than in restore (see entitiesWithNullFields).
    entities: (file.entities ?? []).filter((e) => !hasNullField(e)) as DocSnapshot["entities"],
    // A slot from before its caps were held tangent is given that (model/slotUpgrade.ts).
    constraints: upgradeSlotConstraints(
      (file.constraints ?? []) as DocSnapshot["constraints"],
      (file.entities ?? []).filter((e) => !hasNullField(e)) as DocSnapshot["entities"],
    ),
    dimensions: (file.dimensions ?? []) as DocSnapshot["dimensions"],
    variables: file.variables as DocSnapshot["variables"],
    bindings: file.bindings as DocSnapshot["bindings"],
    patterns: file.patterns as DocSnapshot["patterns"],
    fingerJoints: file.fingerJoints as DocSnapshot["fingerJoints"],
    operations: normalizeOperations(file.operations) as DocSnapshot["operations"],
    tools: repairTools(withBuiltinFlutes(file.tools)) as DocSnapshot["tools"],
    groups: file.groups as DocSnapshot["groups"],
    blockDefinitions: file.blockDefinitions as DocSnapshot["blockDefinitions"],
    features: file.features as DocSnapshot["features"],
    layers: file.layers as DocSnapshot["layers"],
    activeLayerId: file.activeLayerId,
    canvas: file.canvas,
    // Absent keeps what restore does with an absent field; present but not a
    // number (see damagedNumbers) becomes the default.
    stockThickness:
      file.stockThickness === undefined || isNumber(file.stockThickness)
        ? file.stockThickness
        : DEFAULT_STOCK_THICKNESS,
    fitAllowance:
      file.fitAllowance === undefined || isNumber(file.fitAllowance)
        ? file.fitAllowance
        : DEFAULT_FIT_ALLOWANCE,
    // One this version does not know (a newer app's) is dropped: nothing cuts
    // from this field, only from the numbers choosing it wrote into the tools.
    material: isMaterialId(file.material) ? file.material : undefined,
    counter: file.counter,
    stockRect: file.stockRect ?? null,
    nestSheets: file.nestSheets ?? null,
    boards: readBoards(file.boards),
    // Left out means front left top (the format's default), never the zero of
    // whatever drawing was open.
    origin: (file.origin ?? { x: "left", y: "front", z: "top" }) as DocSnapshot["origin"],
    machineKind: file.machineKind as DocSnapshot["machineKind"],
    endPosition: file.endPosition ?? null,
    toolChangePosition: file.toolChangePosition ?? null,
    flip: file.flip ?? null,
    // axisWord is machine configuration and no longer stored; seed a placeholder
    // so the shape is complete. generateRotaryProgram overrides it from the
    // machine profile, so this value never reaches a program.
    // The wrapped axis is a choice of two, and the program prints it.
    rotary: file.rotary
      ? {
          axisWord: "A" as const,
          ...file.rotary,
          wrapAxis: file.rotary.wrapAxis === "x" ? "x" : "y",
        }
      : null,
    metadata: cleanMetadata(file.metadata) ?? {},
    isConstructionMode: false,
    selectedPoints: [],
    selectedConstraintId: null,
    selectedDimensionId: null,
  };
  doc.cutsView = readCutsView(file.cutsView);
  doc.editingPatternId = null;
  doc.restore(snap);
  // Reconcile any pattern whose stored instances don't match the count its
  // (expression-driven) params resolve to — so a hand- or AI-authored file with
  // mismatched instanceIds self-corrects on open. Resolution reads the loaded
  // variable values (no re-evaluation, so stored dimension values are preserved).
  reconcileLoadedPatterns(doc);
  // Same self-correction for parametric features: a hand- or AI-authored file
  // whose expression-driven params don't match the stored `params` regenerates
  // on load so the document is internally consistent from the start.
  reconcileLoadedFeatures(doc);
}

/**
 * What `openFile` says. fileio is loaded by the G-code workers and the CLI, so
 * it imports no dictionaries; a UI caller passes its reader's words.
 */
export interface OpenFileText {
  pickerDescription: string;
  notRcam: string;
  unreadable: string;
}

export const OPEN_FILE_TEXT_EN: OpenFileText = {
  pickerDescription: "RapidCAM Project (.rcam)",
  notRcam: "Could not open file — not a valid .rcam file.",
  unreadable: "Could not read the file.",
};

export async function openFile(words: OpenFileText = OPEN_FILE_TEXT_EN): Promise<{
  name: string;
  file: RcamFile;
  handle?: FileSystemFileHandle;
} | null> {
  if ("showOpenFilePicker" in window) {
    let handle: FileSystemFileHandle;
    let name: string;
    let text: string;
    try {
      [handle] = await (window as any).showOpenFilePicker({
        types: [
          {
            description: words.pickerDescription,
            accept: {
              "application/json": [".rcam"],
            },
          },
        ],
      });
      const fileObj = await handle.getFile();
      name = fileObj.name.replace(/\.rcam$/i, "");
      text = await fileObj.text();
    } catch (e) {
      // Dismissing the picker is a choice, not a failure: say nothing. Anything
      // else means the file could not be read, and the fallback below says so too.
      if ((e as Error).name !== "AbortError") showError(words.unreadable);
      return null;
    }
    let file: RcamFile;
    try {
      file = parseRcam(text);
    } catch {
      showError(words.notRcam);
      return null;
    }
    pushRecent({ name, savedAt: Date.now(), data: file });
    return { name, file, handle };
  }

  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".rcam,application/json";

    let settled = false;
    const settle = (v: { name: string; file: RcamFile } | null) => {
      if (settled) return;
      settled = true;
      resolve(v);
    };

    // `cancel` fires when the picker is dismissed with no selection. Every
    // browser that lacks showOpenFilePicker — and therefore reaches this
    // fallback — supports it (Firefox 109+, Safari 16.4+). It replaces an older
    // focus+300ms-timeout heuristic that raced the file read: a real selection
    // whose read outran the timer was silently dropped, a risk that grew once
    // v2 files embed fonts and take longer to read.
    input.addEventListener("cancel", () => settle(null));

    input.addEventListener("change", () => {
      const f = input.files?.[0];
      if (!f) {
        settle(null);
        return;
      }
      const name = f.name.replace(/\.rcam$/i, "");
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const file = parseRcam(reader.result as string);
          pushRecent({ name, savedAt: Date.now(), data: file });
          settle({ name, file });
        } catch {
          showError(words.notRcam);
          settle(null);
        }
      };
      reader.onerror = () => {
        showError(words.unreadable);
        settle(null);
      };
      reader.readAsText(f);
    });

    input.click();
  });
}
