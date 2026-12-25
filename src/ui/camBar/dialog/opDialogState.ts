/**
 * Form state definition and event coordination for the Add/Edit Toolpath dialog.
 * Replaces loose late-bound DialogHooks with typed event management and cohesive OpState.
 */

import type { DitherMode } from "../../../cam/dither";
import { DRAG_KNIFE_SEED_DEPTH } from "../../../cam/dragKnife";
import { findReliefPair } from "../../../cam/reliefOps";
import { FINISH_STEPOVER_FRACTION } from "../../../cam/scallop";
import { tabWidthFor } from "../../../cam/tabs";
import { THREAD_SIZES, type ThreadSize } from "../../../cam/thread";
import type {
  CAMOperation,
  ChamferSide,
  CoolantMode,
  LeadType,
  ToolDef,
  ToolType,
} from "../../../cam/types";
import { DEFAULTS, opSeedDefaults, resolveOpTool } from "../../../cam/types";
import {
  adoptTool,
  firstToolOfType,
  libraryInJob,
  pickLibraryTool,
  toolNumberInJob,
} from "../../../cam/toolPick";
import { heightfieldMeta } from "../../../core/imageManager";
import type { Vec2 } from "../../../core/vec2";
import type { Unit } from "../../../core/units";
import type { CADDocument } from "../../../model/document";
import { CircleEntity, type Entity, RasterImageEntity } from "../../../model/entities";
import { type SelectionStart, selectionStart } from "./selectionStart";
import {
  autoName,
  comboOf,
  defaultCombo,
  legacyPocketSeeds,
  type OpCombo,
  seedsFromRegions,
} from "../../camBarHelpers";

export type CornerStyle = "none" | "dogbone" | "tbone";

/** The tool half of a dialog stage: the fields `buildToolSection` reads/writes. */
export interface ToolState {
  toolId?: string;
  /** The native unit of the loaded library tool (display/entry), else the doc's. */
  toolUnit?: Unit;
  toolType: ToolType;
  toolNumber: number;
  diameter: number;
  vAngle: number;
  tipDiameter: number;
  tipAngle: number;
  /** Thread mill only; 0 = not given, and pre-flight asks for it. */
  tipFlat: number;
  neckDiameter: number;
  reach: number;
  feedrate: number;
  plungeRate: number;
  spindleSpeed: number;
  safeZ: number;
  /** Parametric formulas keyed by field name (empty = plain numbers). */
  paramExprs: Record<string, string>;
}

/** The roughing half of a relief job: its own tool plus its own cut fields. */
export interface RoughStageState extends ToolState {
  stepdown: number;
  stepover: number;
  finishAllowance: number;
  rampAngle?: number;
}

export interface OpState {
  name: string;
  combo: OpCombo;
  /**
   * The id of the operation being edited, or null when this is a new one.
   *
   * Only for asking the document a question ABOUT this op without counting the
   * op itself — the start-depth probe needs the ops ordered before it, and an
   * op left in that list would measure the floor it is about to cut as if it
   * had already cut it. It is NOT the identity the op is saved under; that is
   * assigned in opDialog when the op is built.
   */
  editingOpId: string | null;
  toolId?: string;
  toolUnit: Unit;
  toolType: ToolType;
  toolNumber: number;
  diameter: number;
  vAngle: number;
  tipDiameter: number;
  tipAngle: number;
  /** Thread mill only; 0 = not given, and pre-flight asks for it. */
  tipFlat: number;
  neckDiameter: number;
  reach: number;
  feedrate: number;
  plungeRate: number;
  spindleSpeed: number;
  safeZ: number;
  depth: number;
  /**
   * Where the cut begins, mm below the stock surface (negative, 0 = at it).
   * Same datum as `depth`, so the op removes the slab between the two.
   */
  startDepth: number;
  stepdown: number;
  peckDepth: number;
  /** Drill: the point goes below `depth` (cam/drillTip.ts). */
  drillTipThrough: boolean;
  pocketBoundaryMode: "regions" | "entities";
  finishPass: boolean;
  finishAllowance: number;
  /** Outside profile: don't cut sides flush with the stock edge (cam/stockEdgeSkip.ts). */
  skipStockEdges: boolean;
  /** Rest machining: diameter of the tool that already roughed this pocket. 0 = off. */
  restToolDiameter: number;
  /** Facing: what gets skimmed — the blank, the spoilboard, or a drawn area. */
  faceTarget: "stock" | "bed" | "region";
  /** Facing a drawn area: how far the high spot stands above Z0, mm (>= 0). */
  faceTop: number;
  /** Facing a drawn area: keep the cutter's edge inside the line. */
  faceStayInside: boolean;
  /** Facing: extra travel past the target's edge, mm (on top of the tool radius). */
  faceOverhang: number;
  /** Facing: which way the rows run. */
  faceDirection: "x" | "y";
  chamferWidth: number;
  chamferSide: ChamferSide;
  sharpenCorners: boolean;
  vStep: number;
  vHopClearance: number;
  pocketDepth: number;
  glueGap: number;
  sawAllowance: number;
  inlayMargin: number;
  coolant: CoolantMode;
  entityIds: Set<string>;
  islandIds: Set<string>;
  followPattern: boolean;
  face: "top" | "bottom";
  regionSeeds: Vec2[];
  tabsEnabled: boolean;
  tabStrategy: "count" | "spacing";
  tabCount: number;
  tabSpacing: number;
  tabWidth: number;
  tabHeight: number;
  /** Cut the tabs off on a last lap (TabDef.removePass). */
  tabRemovePass: boolean;
  // laser perforate (machineKind === "laser", profile only)
  perforateEnabled: boolean;
  perforateStrategy: "count" | "spacing";
  perforateCount: number;
  perforateSpacing: number;
  perforateGapWidth: number;
  stepover: number;
  cornerStyle: CornerStyle;
  cutDirection: "climb" | "conventional";
  rampAngle?: number;
  pocketStrategy: "offset" | "adaptive" | "raster";
  leadInType: LeadType;
  leadInLen: number;
  leadOutType: LeadType;
  leadOutLen: number;
  // laser (machineKind === "laser")
  laserPower: number;
  laserPasses: number;
  kerfWidth: number;
  laserFill: boolean;
  laserFillSpacing: number;
  laserOverscan: number;
  airAssist: boolean;
  laserOverride: boolean;
  // raster engrave (engrave op targeting an image entity)
  rasterLineInterval: number;
  rasterDotPitch: number;
  rasterMinPower: number;
  rasterInvert: boolean;
  rasterDither: DitherMode;
  reliefGamma: number;
  // V-carve halftone (a relief finish pass with a V-bit): screen the photo as
  // grooves whose width carries the tone. Row pitch is derived, not typed.
  halftone: boolean;
  halftoneLand: number;
  reliefSteepPass: boolean;
  /** Photo relief: greyscale at/above which a dot is background (0..1, default 0.96). */
  reliefWhiteThreshold: number;
  /** Photo/model relief: closed loops enclosing the carve region (empty = whole image). */
  reliefBoundaryIds: Set<string>;
  /** Relief boundary offset (mm): expand the carve region outward. */
  reliefBoundaryOffset: number;
  /** The roughing stage of a relief job (null unless combo === "relief"). */
  reliefRough: RoughStageState | null;
  /** Whether the relief job writes a roughing pass. */
  includeRough: boolean;
  // tufting (machineKind === "tufting")
  /** Tuft fill: mm between rows of yarn. */
  tuftRowSpacing: number;
  /** Tuft fill: the rows' direction in the design, degrees (90 = up). */
  tuftFillAngle: number;
  /** Tuft fill: tuft the outline before the rows. */
  tuftOutline: boolean;
  /** Stop to change yarn before this toolpath. */
  tuftPause: boolean;
  // drag knife
  /** Blade offset behind the holder axis, mm. */
  dragKnifeOffset: number;
  /** Turns at least this sharp (degrees) get a swivel. */
  dragKnifeAngle: number;
  /** Depth the knife swivels at, mm (negative). */
  dragKnifeSwivelDepth: number;
  /**
   * The knife's cut depth, mm (negative). Its own field, not `depth`: a knife
   * cuts a fraction of a millimetre and a cutter several, so switching the type
   * either way must not carry one over as the other.
   */
  dragKnifeDepth: number;
  // thread
  threadDiameter: number;
  threadPitch: number;
  threadHand: "right" | "left";
  threadLarger: number;
  threadPasses: number;
  threadSpringPass: boolean;
  /** How deep the thread goes, mm (negative). Its own field for the knife's reason. */
  threadDepth: number;
  paramExprs: Record<string, string>;
}

/**
 * Delegates to {@link autoName} rather than keeping its own copy of the
 * combo-to-prefix table. There were two, and adding a toolpath type updated one
 * of them: a facing op arrived in the dialog named "Drill 1".
 */
/**
 * Whether this toolpath names its target by clicking INSIDE enclosed areas
 * (region seeds) rather than by picking outlines.
 *
 * One predicate for every surface that has to agree — the pick handler, the
 * list it draws, the Apply that saves `regions`, and the reach and start-depth
 * probes. It was spelled out inline in seven places for pocket / v-carve /
 * inlay; facing a drawn area is the fourth case, and a copy that missed it
 * would install the outline picker under an area-picking hint.
 */
export function usesRegionPick(
  state: Pick<OpState, "combo" | "pocketBoundaryMode" | "faceTarget">,
): boolean {
  if (state.combo === "face") return state.faceTarget === "region";
  return (
    (state.combo === "pocket" || state.combo === "vcarve" || state.combo === "inlay") &&
    state.pocketBoundaryMode === "regions"
  );
}

export function autoOpName(combo: OpCombo, doc: CADDocument): string {
  return autoName(combo, doc);
}

/**
 * The carve depth an imported 3-D model already determines, or null.
 *
 * An STL knows how tall it is, so making the user read that figure off a toast
 * and retype it is a transcription step whose failure mode is silent: a typo
 * carves the model squashed, and nothing downstream can tell that apart from a
 * deliberate scaling. The height range travels with the image (see
 * `registerHeightfield`), so the dialog reads it instead of asking.
 *
 * It is a DEFAULT, not a constraint — deliberately carving a 25 mm model 6 mm
 * deep into thin stock is ordinary practice, so the field stays editable. The
 * value being shared by the roughing and finishing passes is also what makes them
 * agree by construction rather than by the operator remembering to match them
 * (see the `relief-pass-mismatch` lint).
 */
function modelDepth(ents: Entity[]): number | null {
  for (const e of ents) {
    if (!(e instanceof RasterImageEntity)) continue;
    const meta = heightfieldMeta(e.imageId);
    if (meta && meta.zRangeMM > 0) return -meta.zRangeMM; // depth is negative
  }
  return null;
}

/**
 * The diameter of the bit this op will actually cut with: the library tool when
 * one is selected, else the inline field.
 *
 * The two disagree. `state.diameter` is the op's own copy, and the emitter
 * overrides it from the library at toolpath time ({@link resolveOpTool}), so any
 * readout computed from the inline field alone describes a cutter that is not
 * going to be in the spindle. Every dialog readout that is geometry off the bit
 * reads it from here, so they cannot come to disagree about which tool is loaded.
 */
export function effectiveToolDiameter(doc: CADDocument, state: ToolState): number {
  const t = state.toolId ? doc.tools.find((td) => td.id === state.toolId) : undefined;
  return t?.diameter ?? state.diameter;
}

/** The unit an operation's fields are shown in: its library tool's native unit, else the document's. */
function resolveToolUnit(toolId: string | undefined, doc: CADDocument): Unit {
  if (toolId) {
    const t = doc.tools.find((td) => td.id === toolId);
    if (t?.unit) return t.unit;
  }
  return doc.displayUnit;
}

/** The cutter a NEW toolpath starts with: a {@link ToolState}'s tool fields, plus the pass depth a library tool carries. */
export interface StartingTool {
  toolId?: string;
  toolUnit?: Unit;
  toolType: ToolType;
  toolNumber: number;
  diameter: number;
  vAngle: number;
  tipDiameter: number;
  tipAngle: number;
  /** Thread mill only; 0 = not given, and pre-flight asks for it. */
  tipFlat: number;
  neckDiameter: number;
  reach: number;
  feedrate: number;
  plungeRate: number;
  spindleSpeed: number;
  safeZ: number;
  stepdown?: number;
}

/**
 * A library tool as a starting tool: the job's copy of it (added if the job has
 * none, so the link resolves), on the number `toolNumberInJob` gives it.
 * `avoid` is a number another stage of this same toolpath already holds.
 */
function fromLibrary(
  doc: CADDocument,
  picked: ToolDef,
  library: readonly ToolDef[],
  avoid?: number,
): StartingTool {
  const tool = adoptTool(doc.tools, picked, doc.material);
  const vAngle = tool.vAngle ?? DEFAULTS.vAngle;
  const tipDiameter = tool.tipDiameter ?? DEFAULTS.tipDiameter;
  const shape = {
    toolId: tool.id,
    toolType: tool.toolType,
    diameter: tool.diameter,
    vAngle,
    tipDiameter,
    ...threadMillFields(tool),
  };
  let toolNumber = toolNumberInJob(shape, tool.number, doc.operations, doc.tools, library);
  if (toolNumber === avoid) {
    const others = doc.operations.map((o) => o.toolNumber).concat(avoid);
    toolNumber = 1;
    while (others.includes(toolNumber) || library.some((t) => t.number === toolNumber)) toolNumber++;
  }
  return {
    toolId: tool.id,
    toolUnit: tool.unit,
    toolType: tool.toolType,
    toolNumber,
    diameter: tool.diameter,
    vAngle,
    tipDiameter,
    tipAngle: tool.tipAngle ?? DEFAULTS.tipAngle,
    ...threadMillFields(tool),
    feedrate: tool.feedrate,
    plungeRate: tool.plungeRate,
    spindleSpeed: tool.spindleSpeed,
    safeZ: tool.safeZ,
    stepdown: positive(tool.stepdown),
  };
}

/** The tooth and neck of a thread mill; 0 for what nobody gave, which is every other cutter. */
export function threadMillFields(
  t: Pick<ToolDef, "tipFlat" | "neckDiameter" | "reach"> | null | undefined,
): Pick<ToolState, "tipFlat" | "neckDiameter" | "reach"> {
  return { tipFlat: t?.tipFlat ?? 0, neckDiameter: t?.neckDiameter ?? 0, reach: t?.reach ?? 0 };
}

/** Full thread this deep to start with, mm: enough for the common sizes, short enough for the cutters. */
const THREAD_SEED_DEPTH = -8;

/**
 * The thread a new toolpath starts on: the one whose hole is the circle picked, as the
 * hole is usually drawn first. No such circle: M6, or 1/4-20 in an inch project.
 */
function startingThread(doc: CADDocument, picked: Entity[]): ThreadSize {
  const hole = picked.find((e): e is CircleEntity => e instanceof CircleEntity);
  const off = (s: ThreadSize) => (hole ? Math.abs(s.hole - hole.radius * 2) : Number.POSITIVE_INFINITY);
  const near = [...THREAD_SIZES].sort((a, b) => off(a) - off(b))[0];
  if (off(near) < 0.1) return near;
  const usual = doc.displayUnit === "in" ? "1/4-20" : "M6";
  return THREAD_SIZES.find((s) => s.id === usual) ?? near;
}

/** A tool's depth per pass, or undefined when it has none worth starting from. */
function positive(n: number | undefined): number | undefined {
  return typeof n === "number" && n > 0 ? n : undefined;
}

/**
 * The tool a new toolpath of this type starts with, or undefined to keep the
 * built-in default.
 *
 * The last toolpath's tool, as Fusion and Carbide Create do: the bit already in
 * the spindle is the likeliest one for the next cut, and keeping it costs no
 * tool change. Only one of the type this toolpath needs, though: a pocket after
 * a V-carve must not inherit the V-bit, which every downstream check would let
 * through (see `onReleaseToolType`). With no such toolpath yet, the library's
 * tool of that type the user numbered first. Either way a real tool, linked,
 * with its own T-number: before this every new toolpath was a ⌀6 end mill on T1,
 * whatever T1 was, and pre-flight caught the clash in four benchmark jobs of six.
 */
export function startingTool(
  doc: CADDocument,
  toolType: ToolType,
  library?: readonly ToolDef[],
  /** Only a job's tool of a diameter (mm) this accepts; the library fallback ignores it. */
  accepts?: (diameter: number) => boolean,
): StartingTool | undefined {
  if (doc.isLaser || doc.isTufting) return undefined;
  for (let i = doc.operations.length - 1; i >= 0; i--) {
    const raw = doc.operations[i];
    if (raw.type === "drag-knife") continue;
    const op = resolveOpTool(raw, doc.tools);
    if (op.toolType !== toolType) continue;
    if (accepts && !accepts(op.diameter)) continue;
    const linked = raw.toolId ? doc.tools.find((td) => td.id === raw.toolId) : undefined;
    return {
      toolId: linked?.id,
      toolUnit: linked?.unit,
      toolType: op.toolType,
      toolNumber: raw.toolNumber,
      diameter: op.diameter,
      vAngle: op.vAngle ?? DEFAULTS.vAngle,
      tipDiameter: op.tipDiameter ?? DEFAULTS.tipDiameter,
      tipAngle: op.tipAngle ?? DEFAULTS.tipAngle,
      ...threadMillFields(op),
      feedrate: op.feedrate,
      plungeRate: op.plungeRate,
      spindleSpeed: op.spindleSpeed ?? DEFAULTS.spindleSpeed,
      safeZ: op.safeZ ?? DEFAULTS.safeZ,
      // The tool's own depth per pass, as `fromLibrary` gives it: a material's
      // published one is written into the job's copy. Without it a second
      // toolpath on the same bit started at the built-in 1.5 under a note
      // naming the published numbers (an MDF pocket: 7 passes where 3 do).
      stepdown: positive(linked?.stepdown),
    };
  }
  if (!library) return undefined;
  const tool = firstToolOfType(libraryInJob(library, doc.tools, doc.material), toolType, doc.displayUnit);
  return tool ? fromLibrary(doc, tool, library) : undefined;
}

/**
 * A new relief's roughing tool from the library: the end mill closest to
 * `preferred` (twice the finisher). Undefined without a library, or with no end
 * mill in it, keeping the derived default below.
 */
function roughingTool(
  doc: CADDocument,
  preferred: number,
  finishNumber: number,
  library?: readonly ToolDef[],
): StartingTool | undefined {
  if (!library || doc.isLaser || doc.isTufting) return undefined;
  const tool = pickLibraryTool(libraryInJob(library, doc.tools, doc.material), {
    toolType: "end-mill",
    preferred,
    max: Number.POSITIVE_INFINITY,
    unit: doc.displayUnit,
  });
  // Never the finisher's number: the post changes tools only where it changes.
  return tool ? fromLibrary(doc, tool, library, finishNumber) : undefined;
}

/**
 * The cutter a toolpath on selected holes starts with ({@link selectionStart}).
 *
 * Drill: the drill of the holes' size, found in the job or the library.
 * Profile (inside), or Pocket for a counterbore: the end mill of the latest toolpath whose bit gets into
 * every hole, so the bit already in the spindle when it fits, and a bit the job
 * already uses before any new one (no extra tool change). With none, the end
 * mill in the library closest to the last one that does. Job 5 of the v3
 * benchmark was told "no part of its geometry is reachable by the ⌀6 mm tool"
 * with a ⌀3 bit already in the job: a hole is a cut whose size limits the
 * cutter, so the start honours it. When no one bit gets into every hole (a slot
 * and small screw holes picked together), the same choice is made among the bits
 * that get into the most of them, and the geometry check names the ones left.
 * Among those, one with room to move beats one that only just goes in.
 * Nothing gets into any: the usual start, and the geometry check says why.
 *
 * The job is asked first and without the library, because the library branch
 * ADDS its pick to the job's tools: asking it for a tool that is then passed
 * over would leave a stray copy behind.
 */
function holeTool(
  doc: CADDocument,
  holes: SelectionStart,
  seedDiameter: number,
  library?: readonly ToolDef[],
): StartingTool | undefined {
  if (holes.drill && library) return fromLibrary(doc, holes.drill, library);
  const shelf = library ? libraryInJob(library, doc.tools, doc.material) : [];
  const inUse = doc.operations.map((o) => resolveOpTool(o, doc.tools));
  const reach = [...shelf, ...inUse]
    .filter((t) => t.toolType === "end-mill")
    .map((t) => holes.rating(t.diameter));
  const most = Math.max(0, ...reach);
  const best = (d: number) => most > 0 && holes.rating(d) === most;
  const fitsInJob = startingTool(doc, "end-mill", undefined, best);
  if (fitsInJob) return fitsInJob;
  const inJob = startingTool(doc, "end-mill");
  if (library) {
    const fit = pickLibraryTool(shelf, {
      toolType: "end-mill",
      preferred: inJob?.diameter ?? seedDiameter,
      max: Number.POSITIVE_INFINITY,
      fits: best,
      unit: doc.displayUnit,
    });
    if (fit) return fromLibrary(doc, fit, library);
  }
  return inJob ?? startingTool(doc, "end-mill", library);
}

/**
 * `library` is the user's tool library, for a NEW toolpath's first tool
 * ({@link startingTool}). Absent, a new toolpath starts with the built-in
 * default cutter, as it always did; editing never reads it.
 */
export function createInitialOpState(
  existing: CAMOperation | null,
  doc: CADDocument,
  preSelectedEnts: Entity[],
  library?: readonly ToolDef[],
): OpState {
  const isLaser = doc.isLaser;
  // Every default below comes from here rather than DEFAULTS directly, so a new
  // operation in an inch project is seeded with inch-shop numbers rather than the
  // metric ones converted — a 1/4in cutter, not 0.236in. DEFAULTS itself stays
  // unit-independent: it is also the fallback for a field a saved file omits.
  const seed = opSeedDefaults(doc.displayUnit);
  const preSelected = new Set(preSelectedEnts.map((e) => e.id));
  // initialCombo picks the starting op type (and defaults an image selection to
  // Engrave so it isn't stripped as invalid-for-profile — see defaultCombo).
  // A selection of holes overrides only the generic Profile (outside) start: an
  // image, an open line or a tufting doc keeps the start defaultCombo gave it.
  const baseCombo: OpCombo = defaultCombo(existing, preSelectedEnts, isLaser, doc);
  const holes = existing ? null : selectionStart(doc, preSelectedEnts, library);
  const initialCombo: OpCombo = holes && baseCombo === "profile-outside" ? holes.combo : baseCombo;

  // Editing a relief edits BOTH its ops. The top-level fields below carry the
  // FINISH (the engrave); `reliefRough` carries the roughing stage. When a relief
  // is clicked via its roughing row, `existing` is the rough and the finish is
  // its pair (and vice versa).
  const isRelief = initialCombo === "relief";
  const finish: CAMOperation | null =
    isRelief && existing
      ? existing.type === "engrave"
        ? existing
        : findReliefPair(existing, doc)
      : existing;
  const rough: CAMOperation | null =
    isRelief && existing
      ? existing.type === "relief-rough"
        ? existing
        : findReliefPair(existing, doc)
      : null;

  // A relief finish needs a depth-shaping bit, so a new one defaults to a
  // ball-nose rather than the flat end mill (which carves nothing).
  const newType: ToolType =
    !isLaser &&
    (initialCombo === "engrave" || initialCombo === "relief") &&
    preSelectedEnts.some((e) => e instanceof RasterImageEntity)
      ? "ball-nose"
      : seed.toolType;
  const start = existing
    ? undefined
    : initialCombo === holes?.combo
      ? holeTool(doc, holes, seed.diameter, library)
      : startingTool(doc, newType, library);
  // For every new toolpath, not only one that opens as a relief: the type list
  // can switch to relief later, and the rough stage below is built once.
  const roughStart = existing
    ? undefined
    : roughingTool(doc, (start?.diameter ?? seed.diameter) * 2, start?.toolNumber ?? seed.toolNumber, library);

  const thread = startingThread(doc, preSelectedEnts);

  return {
    name: finish?.name ?? autoOpName(initialCombo, doc),
    combo: initialCombo,
    editingOpId: finish?.id ?? null,
    toolId: finish?.toolId ?? start?.toolId,
    toolUnit: resolveToolUnit(finish?.toolId ?? start?.toolId, doc),
    // Done here so the tool selector reflects it on open.
    toolType: (finish?.toolType ?? start?.toolType ?? newType) as ToolType,
    toolNumber: finish?.toolNumber ?? start?.toolNumber ?? seed.toolNumber,
    diameter: finish?.diameter ?? start?.diameter ?? seed.diameter,
    vAngle: finish?.vAngle ?? start?.vAngle ?? seed.vAngle,
    tipDiameter: finish?.tipDiameter ?? start?.tipDiameter ?? seed.tipDiameter,
    tipAngle: finish?.tipAngle ?? start?.tipAngle ?? seed.tipAngle,
    ...threadMillFields(finish ?? start),
    feedrate: finish?.feedrate ?? start?.feedrate ?? seed.feedrate,
    plungeRate: finish?.plungeRate ?? start?.plungeRate ?? seed.plungeRate,
    spindleSpeed: finish?.spindleSpeed ?? start?.spindleSpeed ?? seed.spindleSpeed,
    safeZ: finish?.safeZ ?? start?.safeZ ?? seed.safeZ,
    depth:
      (finish?.type === "drag-knife" || finish?.type === "thread" ? undefined : finish?.depth) ??
      modelDepth(preSelectedEnts) ??
      seed.depth,
    startDepth: finish?.startDepth ?? seed.startDepth,
    stepdown: finish?.stepdown ?? start?.stepdown ?? seed.stepdown,
    peckDepth: finish?.peckDepth ?? seed.peckDepth,
    drillTipThrough: finish?.drillTipThrough === true,
    pocketBoundaryMode: (finish?.regions?.length ? "regions" : "entities") as
      | "regions"
      | "entities",
    finishPass: finish?.finishPass ?? false,
    skipStockEdges: finish?.skipStockEdges ?? false,
    finishAllowance: finish?.finishAllowance ?? seed.finishAllowance,
    restToolDiameter: finish?.restToolDiameter ?? 0,
    faceTarget: finish?.faceTarget ?? "stock",
    faceTop: finish?.faceTop ?? 0,
    faceStayInside: finish?.faceStayInside ?? false,
    faceOverhang: finish?.faceOverhang ?? 0,
    faceDirection: finish?.faceDirection ?? "x",
    chamferWidth: finish?.chamferWidth ?? seed.chamferWidth,
    chamferSide: (finish?.chamferSide ?? seed.chamferSide) as ChamferSide,
    sharpenCorners: finish?.sharpenCorners ?? false,
    vStep: finish?.vStep ?? seed.vStep,
    vHopClearance: finish?.vHopClearance ?? 0,
    pocketDepth: finish?.pocketDepth ?? seed.pocketDepth,
    glueGap: finish?.glueGap ?? seed.glueGap,
    sawAllowance: finish?.sawAllowance ?? seed.sawAllowance,
    inlayMargin: finish?.inlayMargin ?? seed.inlayMargin,
    coolant: (finish?.coolant ?? seed.coolant) as CoolantMode,
    entityIds: new Set<string>(finish?.entityIds ?? [...preSelected]),
    islandIds: new Set<string>(finish?.islandIds ?? []),
    followPattern: finish?.followPattern ?? true,
    face: (finish?.face === "bottom" ? "bottom" : "top") as "top" | "bottom",
    regionSeeds: finish?.regions?.length
      ? seedsFromRegions(doc, finish.regions)
      : finish && comboOf(finish, doc) === "pocket"
        ? legacyPocketSeeds(finish, doc)
        : ([] as Vec2[]),
    tabsEnabled: finish?.tabs?.enabled ?? false,
    tabStrategy: (finish?.tabs?.strategy ?? "count") as "count" | "spacing",
    tabCount: finish?.tabs?.count ?? 4,
    tabSpacing: finish?.tabs?.spacing ?? 40,
    // Derived from the cutter, never a constant: the tool machines its own
    // diameter out of every tab, so a fixed default leaves nothing standing for
    // any tool at or above it. See cam/tabs.tabWidthFor. Reads the same diameter
    // the state above takes, so the default and the field it is sized against
    // cannot disagree.
    tabWidth: finish?.tabs?.width ?? tabWidthFor(finish?.diameter ?? seed.diameter),
    tabHeight: finish?.tabs?.height ?? 2,
    tabRemovePass: finish?.tabs?.removePass === true,
    perforateEnabled: finish?.perforate?.enabled ?? false,
    perforateStrategy: (finish?.perforate?.strategy ?? "count") as "count" | "spacing",
    perforateCount: finish?.perforate?.count ?? 8,
    perforateSpacing: finish?.perforate?.spacing ?? 15,
    // Unlike a mill tab's width, a beam has no radius to correct for — the gap
    // asked for is the gap (and the bridge) actually left. 1mm is a plain
    // tear-line starting point, not a value derived from anything.
    perforateGapWidth: finish?.perforate?.gapWidth ?? 1,
    stepover: finish?.stepover ?? seed.stepover,
    cornerStyle: (finish?.cornerStyle ?? "none") as CornerStyle,
    // New profiles default to climb (best on rigid CNC); an existing profile
    // without the field defaults to whatever its raw winding already cuts, so
    // re-applying an old op doesn't silently flip its direction.
    cutDirection: finish?.cutDirection ?? (finish?.side === "outside" ? "conventional" : "climb"),
    rampAngle: finish?.rampAngle,
    pocketStrategy: (finish?.pocketStrategy ?? "offset") as "offset" | "adaptive" | "raster",
    leadInType: (finish?.leadIn?.type ?? "none") as LeadType,
    leadInLen: finish?.leadIn?.length ?? 2,
    leadOutType: (finish?.leadOut?.type ?? "none") as LeadType,
    leadOutLen: finish?.leadOut?.length ?? 2,
    // A score/fold marks the surface, not through it — seed a low default power
    // for a new one (a full-power score would burn through the fold line).
    laserPower: finish?.laserPower ?? (initialCombo === "score" ? 15 : seed.laserPower),
    laserPasses: finish?.laserPasses ?? seed.laserPasses,
    kerfWidth: finish?.kerfWidth ?? seed.kerfWidth,
    laserFill: finish?.laserFill ?? false,
    laserFillSpacing: finish?.laserFillSpacing ?? seed.laserFillSpacing,
    laserOverscan: finish?.laserOverscan ?? seed.laserOverscan,
    airAssist: finish?.airAssist ?? false,
    laserOverride: finish?.laserOverride ?? false,
    // Laser wants a fine line interval (≈ beam width); a mill relief's stepover
    // scales with the bit — Vectric's 8–12% of cutter diameter is the scallop/
    // speed balance (a fixed fine value is a needlessly long cut with a wide
    // bit). The fraction lives with the cusp calculator that reports on it.
    rasterLineInterval:
      finish?.rasterLineInterval ??
      (isLaser
        ? seed.rasterLineInterval
        : Math.max(0.05, (finish?.diameter ?? seed.diameter) * FINISH_STEPOVER_FRACTION)),
    rasterDotPitch: finish?.rasterDotPitch ?? 0,
    rasterMinPower: finish?.rasterMinPower ?? seed.rasterMinPower,
    rasterInvert: finish?.rasterInvert ?? false,
    rasterDither: finish?.rasterDither ?? "none",
    reliefGamma: finish?.reliefGamma ?? 1,
    halftone: finish?.halftone ?? false,
    halftoneLand: finish?.halftoneLand ?? seed.halftoneLand,
    reliefSteepPass: finish?.reliefSteepPass ?? false,
    reliefWhiteThreshold: finish?.reliefWhiteThreshold ?? 0.96,
    reliefBoundaryIds: new Set<string>(finish?.reliefBoundaryIds ?? []),
    reliefBoundaryOffset: finish?.reliefBoundaryOffset ?? 0,
    // Always populate the rough stage: the type dropdown can switch TO relief
    // from any other type, and the section is built once against this object
    // (it is hidden for non-relief by `reliefRoughSection.update`). Opening as
    // relief carries the existing rough op's values; otherwise these are the
    // default rough tool's.
    reliefRough: {
      toolId: rough?.toolId ?? roughStart?.toolId,
      toolUnit: resolveToolUnit(rough?.toolId ?? roughStart?.toolId, doc),
      toolType: (rough?.toolType ?? roughStart?.toolType ?? "end-mill") as ToolType,
      // Derived from the FINISH tool, never from DEFAULTS, because both stages
      // defaulting to DEFAULTS is what made them collide. A relief job is two
      // physical tools, and `gcode.ts` emits a tool change only where
      // `toolNumber` differs — so two stages sharing T1 post a program that runs
      // the roughing pass with an end mill and continues straight into the
      // ball-nose finish with no pause and no warning. `checkMissingToolChange`
      // cannot catch it either: with one number there is no manual-change marker
      // to find.
      // A library rougher has its own number, which is the answer to that.
      toolNumber:
        rough?.toolNumber ?? roughStart?.toolNumber ?? (finish?.toolNumber ?? start?.toolNumber ?? seed.toolNumber) + 1,
      // Twice the finisher. Roughing exists to move bulk, and a rougher the same
      // size as the finish tool also makes the stock model degenerate — the
      // opening it leaves is the one the finish would have cut anyway, so there
      // is nothing for the finish to skip. 2x matches the tier's own advice
      // (Easel pairs a 1/4in or 1/8in rougher with a 1/8in ball nose).
      diameter: rough?.diameter ?? roughStart?.diameter ?? (finish?.diameter ?? start?.diameter ?? seed.diameter) * 2,
      vAngle: rough?.vAngle ?? roughStart?.vAngle ?? seed.vAngle,
      tipDiameter: rough?.tipDiameter ?? roughStart?.tipDiameter ?? seed.tipDiameter,
      tipAngle: rough?.tipAngle ?? roughStart?.tipAngle ?? seed.tipAngle,
      ...threadMillFields(rough ?? roughStart),
      feedrate: rough?.feedrate ?? roughStart?.feedrate ?? seed.feedrate,
      plungeRate: rough?.plungeRate ?? roughStart?.plungeRate ?? seed.plungeRate,
      spindleSpeed: rough?.spindleSpeed ?? roughStart?.spindleSpeed ?? seed.spindleSpeed,
      safeZ: rough?.safeZ ?? roughStart?.safeZ ?? seed.safeZ,
      stepdown: rough?.stepdown ?? roughStart?.stepdown ?? seed.stepdown,
      stepover: rough?.stepover ?? seed.stepover,
      finishAllowance: rough?.finishAllowance ?? seed.finishAllowance,
      rampAngle: rough?.rampAngle,
      paramExprs: rough?.paramExprs ? { ...rough.paramExprs } : {},
    },
    // A new relief defaults to including the roughing pass; editing one reflects
    // whether a roughing op actually exists.
    includeRough: isRelief && (existing === null ? true : rough !== null),
    tuftRowSpacing: finish?.tuftRowSpacing ?? seed.tuftRowSpacing,
    tuftFillAngle: finish?.tuftFillAngle ?? seed.tuftFillAngle,
    tuftOutline: finish?.tuftOutline !== false,
    tuftPause: finish?.tuftPause !== false,
    dragKnifeOffset: finish?.dragKnifeOffset ?? DEFAULTS.dragKnifeOffset,
    dragKnifeAngle: finish?.dragKnifeAngle ?? DEFAULTS.dragKnifeAngle,
    dragKnifeSwivelDepth: finish?.dragKnifeSwivelDepth ?? DEFAULTS.dragKnifeSwivelDepth,
    dragKnifeDepth: finish?.type === "drag-knife" ? finish.depth : DRAG_KNIFE_SEED_DEPTH,
    threadDiameter: finish?.threadDiameter ?? thread.diameter,
    threadPitch: finish?.threadPitch ?? thread.pitch,
    threadHand: finish?.threadHand ?? "right",
    threadLarger: finish?.threadLarger ?? DEFAULTS.threadLarger,
    threadPasses: finish?.threadPasses ?? DEFAULTS.threadPasses,
    threadSpringPass: finish?.threadSpringPass !== false,
    threadDepth: finish?.type === "thread" ? finish.depth : THREAD_SEED_DEPTH,
    paramExprs: finish?.paramExprs ? { ...finish.paramExprs } : {},
  };
}

export class OpDialogEvents {
  private cutGeometryChangedListeners: Array<() => void> = [];
  private setToolTypeListeners: Array<(t: ToolType) => void> = [];
  private releaseToolTypeListeners: Array<() => void> = [];
  private toolTypeChangedListeners: Array<(t: ToolType) => void> = [];
  private toolLoadedListeners: Array<(def: ToolDef) => void> = [];
  private refreshBeamLayerListeners: Array<() => void> = [];

  /**
   * The geometry a derived readout is computed FROM has changed — the bit
   * (diameter, V angle, tip, or a whole library tool loaded) or the cut depth.
   *
   * Every subscriber turns that geometry into a number it shows the user: the
   * V-bit's effective cut width, a chamfer's width, the halftone row pitch and
   * relief cut-time estimate, an inlay's clearance, and what a tab width
   * actually leaves standing. None of them can recompute on their own, because
   * the fields they read live in a different section.
   *
   * It was called `onUpdateVBitHint` for as long as the V-bit hint was its only
   * subscriber, which stopped being true three readouts ago. The name mattered:
   * a signal that reads as "refresh that one hint" does not invite you to fire
   * it when you edit the ball tip, and for a while nothing did — so the halftone
   * pitch and the cut-time estimate went on showing the previous bit's numbers.
   * Fire this from ANY field that feeds a cross-section readout.
   */
  public onCutGeometryChanged(fn: () => void): () => void {
    this.cutGeometryChangedListeners.push(fn);
    return () => {
      this.cutGeometryChangedListeners = this.cutGeometryChangedListeners.filter((l) => l !== fn);
    };
  }

  public emitCutGeometryChanged(): void {
    for (const fn of this.cutGeometryChangedListeners) fn();
  }

  public onSetToolType(fn: (t: ToolType) => void): () => void {
    this.setToolTypeListeners.push(fn);
    return () => {
      this.setToolTypeListeners = this.setToolTypeListeners.filter((l) => l !== fn);
    };
  }

  public emitSetToolType(t: ToolType): void {
    for (const fn of this.setToolTypeListeners) fn(t);
  }

  /**
   * Nothing in the current state requires a particular cutter any more — put
   * back whatever the user had before a gate forced one.
   *
   * The counterpart to {@link onSetToolType}, and the half that was missing.
   * Forcing was one-way: a v-carve imposes a V-bit (its slope comes from the
   * bit's angle, and the emitter refuses to post one without it), and returning
   * to a pocket left the V-bit loaded. That direction is unguarded everywhere
   * downstream — `gcode.ts` refuses a v-carve WITHOUT a V-bit but posts a pocket
   * WITH one quite happily, clearing at the V's nominal diameter as if it were a
   * flat cutter. The first sign is the part.
   *
   * The listener restores only a type it forced, and only if the user has not
   * chosen one since; a deliberate V-bit is not ours to undo.
   */
  public onReleaseToolType(fn: () => void): () => void {
    this.releaseToolTypeListeners.push(fn);
    return () => {
      this.releaseToolTypeListeners = this.releaseToolTypeListeners.filter((l) => l !== fn);
    };
  }

  public emitReleaseToolType(): void {
    for (const fn of this.releaseToolTypeListeners) fn();
  }

  /**
   * The tool type HAS changed — the opposite direction to {@link onSetToolType},
   * which is a command asking for a change. Sections whose controls depend on the
   * loaded tool subscribe here: until this existed, a section could force a tool
   * (chamfer and v-carve both do) but nothing could react to the user picking one,
   * so a control gated on "is a V-bit loaded" stayed hidden forever.
   */
  public onToolTypeChanged(fn: (t: ToolType) => void): () => void {
    this.toolTypeChangedListeners.push(fn);
    return () => {
      this.toolTypeChangedListeners = this.toolTypeChangedListeners.filter((l) => l !== fn);
    };
  }

  public emitToolTypeChanged(t: ToolType): void {
    for (const fn of this.toolTypeChangedListeners) fn(t);
  }

  /**
   * A library tool was loaded into this operation. For the per-op settings a
   * tool SEEDS but does not own (its step down), which live in other sections.
   */
  public onToolLoaded(fn: (def: ToolDef) => void): () => void {
    this.toolLoadedListeners.push(fn);
    return () => {
      this.toolLoadedListeners = this.toolLoadedListeners.filter((l) => l !== fn);
    };
  }

  public emitToolLoaded(def: ToolDef): void {
    for (const fn of this.toolLoadedListeners) fn(def);
  }

  public onRefreshBeamLayer(fn: () => void): () => void {
    this.refreshBeamLayerListeners.push(fn);
    return () => {
      this.refreshBeamLayerListeners = this.refreshBeamLayerListeners.filter((l) => l !== fn);
    };
  }

  public emitRefreshBeamLayer(): void {
    for (const fn of this.refreshBeamLayerListeners) fn();
  }
}
