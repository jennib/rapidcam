/**
 * Stock height-map rasterizer.
 *
 * Mirrors the same entity-walk logic as gcode.ts (profilePolygon, engravePoints,
 * etc.) but instead of emitting G-code it stamps filled shapes into a Float32Array
 * height field.  Each cell stores the current surface height above the table (mm).
 * Uncut cells start at stockThickness; each depth pass drives cells down.
 *
 * Tool geometry is respected:
 *   end-mill  — flat disc (original behaviour)
 *   ball-nose — hemispherical stamp: h(d) = depth + R − √(R²−d²)
 *   v-bit     — V-cone stamp: h(d) = depth + (d − tipR) / tan(halfAngle)
 *   drill     — V-cone stamp using tip angle, clamped to the bit's own radius (a
 *               real bit's flutes run straight past the point, not an ever-
 *               widening cone) — see {@link makeStampFn}, {@link stampVCone}
 *
 * The two flank laws are NOT written out here: `ballHeight`/`coneHeight` in
 * {@link ./toolProfile} own them, because the toolpath is dilated by the same
 * shapes and a preview that disagrees with the program is the bug this file
 * exists to catch.
 */

import { circleSegments, flattenBezier } from "../core/geom";
import { getImageGrid } from "../core/imageManager";
import type { Vec2 } from "../core/vec2";
import { type CADDocument, resolveOrigin, stockFootprint } from "../model/document";
import type { Entity } from "../model/entities";
import {
  ArcEntity,
  BezierEntity,
  CircleEntity,
  EllipseEntity,
  LineEntity,
  PolyBezierEntity,
  PolylineEntity,
  RasterImageEntity,
  RectEntity,
  TextEntity,
} from "../model/entities";
import { addCornerReliefs } from "./dogbone";
import { dragKnifeCutZ, dragKnifeTipTracks } from "./dragKnife";
import { opLinePaths } from "./linePaths";
import { profileOpenLinePaths } from "./openOffset";
import { facePlan, faceRegionPlan, regionFacePasses, regionFaceSpan } from "./facing";
import { finishAllowance } from "./gcode";
import { drillBottom } from "./drillTip";
import { halfAngleRad, reliefSpacing } from "./halftone";
import { inlayFitForOp } from "./inlay";
import { laserFillGeometry } from "./lasergcode";
import { chainOpenCurvesIntoLoops, collectClosedLoops } from "./loops";
import { areaIsHidden, islandEntityMap, machinableEntityMap } from "./machinable";
import {
  leadInGeo,
  offsetPolygon,
  signedArea,
  startAtLongestEdgeMid,
  subtractPolygonSets,
} from "./offset";
import { expandOpPatternTargets } from "./patternExpand";
import { rasterRows, rasterRowsWithIslands, rowLink } from "./pocket";
import { depthPasses } from "./postprocessors/base";
import { levelDepthEps, makeRasterXf, rasterField, xfPoint } from "./rasterEngrave";
import { resolveRegion } from "./regions";
import { reliefEncodingFor, reliefToolSupported } from "./reliefEncoding";
import { clipReliefField } from "./reliefBoundary";
import { reliefRest, restCentreRegions, restSlots } from "./rest";
import { steepSplit } from "./steep";
import { jointKeepOut, outlineKeepOut } from "./jointTabs";
import {
  pathLengths,
  lapTabRegions,
  newTabShare,
  shareTabs,
  type TabShare,
  planTabs,
  splitPathForTabs,
  type TabKeepOut,
} from "./tabs";
import { textToContours } from "./textOutlines";
import { ballHeight, coneHeight, taperedBallHeight, toolContactField } from "./toolProfile";
import { pocketParts, roundHoleFits, slotMoves } from "./clearing";
import { slotLaps, relieveWall, wantsWallLap } from "./pocketLap";
import { circleOutline, roughAndFinish } from "./profileOffset";
import { fitLeads, leadNeighbours, orientForCut } from "./leads";
import { exactFitSlot } from "./clearing";
import { relieveWall } from "./pocketLap";
import { roughAndFinish } from "./profileOffset";
import { fitLeads, hasLead, leadNeighbours, orientForCut } from "./leads";
import {
  type CAMOperation,
  chamferDepth,
  chamferSharpSequence,
  DEFAULTS,
  isKnownOpType,
  resolveOpLaser,
  resolveOpTool,
  startDepthOf,
  stepoverMM,
} from "./types";
import {
  type CarveRegion,
  groupContoursIntoRegions,
  vcarveParamsForOp,
  vcarveRegion,
} from "./vcarve";

/**
 * Grid cells per millimetre for the preview height field.
 *
 * Higher resolution = smaller raster steps, so cut walls read as clean slopes
 * instead of a stair-stepped edge in the 3D preview. Memory and mesh size grow
 * with RES², so `rasterizeStock` adapts it per job: it aims for TARGET_RES and
 * only steps down (never below the historical 2) when a large stock would blow
 * past the cell budget. Set once at the top of `rasterizeStock`, then read by
 * the stamp helpers below — safe because rasterization is fully synchronous.
 */
let RES = 4;
const TARGET_RES = 4; // 0.25 mm/cell — smooth walls for typical parts
const MIN_RES = 2; // 0.5 mm/cell — historical floor, used only for huge stock
const MAX_CELLS = 4_000_000; // caps the R32F texture + mesh at a safe size

/**
 * Visual-only surface relief (mm) for a laser engrave in the 3D preview.
 *
 * A laser scorches the surface rather than gouging it, so this stays shallow —
 * deep enough to register as material removed (above the cut mask's
 * threshold in cutsLayer.ts) and to give the burn edges a hint of relief, but not so deep it
 * reads as a milled pocket. The burn is conveyed mainly by COLOUR in the shader
 * (see the laser branch of the flat-surface fragment shader), which normalizes
 * removed depth against this value to get a 0..1 burn intensity.
 */
export const LASER_BURN_DEPTH_MM = 0.4;

export interface HeightMap {
  /** Surface height above table at each cell (mm).  0 = through-cut, stockT = uncut. */
  data: Float32Array;
  gridW: number;
  gridH: number;
  stockW: number; // doc canvas width  (mm)
  stockH: number; // doc canvas height (mm, the "depth" axis in 3-D)
  stockT: number; // stock thickness   (mm)
  /** Shade the surface as a laser burn (scorch/char) rather than a milled cut. */
  laser?: boolean;
  /**
   * Ops that ran and removed NOTHING — the field after them is bit-identical to
   * the field before. The 3-D preview reports these, because an op that cuts no
   * material is indistinguishable from an op the preview failed to draw, and the
   * user is looking at the one picture that cannot tell them apart.
   *
   * Absent on synthetic height maps built by hand (tests) and on any path that
   * did not run the ops itself.
   */
  silentOpIds?: string[];
  /** Where each op's cuts begin among the recorded ones, when they were recorded. */
  starts?: { opId: string; at: number }[];
  /**
   * Physical size of one grid cell (mm). The rasterizer stamps at a uniform
   * `1/RES` mm per cell; the WebGL preview must map cells back to world mm with
   * THIS size (not `stockW/(gridW-1)` per axis) or a square cut on non-square
   * stock renders squished. Omitted only by synthetic height maps (tests) that
   * build the field by hand — the preview then falls back to the legacy mapping.
   */
  cellMM?: number;
  /**
   * Stock-rect origin in CELLS — the grid translation `rasterizeStock` applies to
   * world mm. Needed to replay recorded events (see `materializeEvents`), so the
   * worker hands them back alongside the field.
   */
  offX?: number;
  offY?: number;
}

/**
 * The grid every rasterization of this document shares, plus the resolvers the
 * per-op stamp needs. Sets the module-global RES as a side effect, so it must be
 * called before anything that stamps.
 *
 * Extracted so {@link rasterizeStock} and {@link opStockFloors} cannot drift into
 * previewing one grid and measuring another.
 */
function rasterSetup(doc: CADDocument) {
  const { width: stockW, height: stockH } = stockFootprint(doc);
  const stockT = doc.stockThickness;
  const sx = doc.stockRect && !doc.isRotary ? doc.stockRect.x : 0;
  const sy = doc.stockRect && !doc.isRotary ? doc.stockRect.y : 0;

  // Pick the finest resolution that keeps the grid under the cell budget.
  RES = TARGET_RES;
  while (RES > MIN_RES && Math.ceil(stockW * RES) * Math.ceil(stockH * RES) > MAX_CELLS) RES--;

  return {
    stockW,
    stockH,
    stockT,
    gridW: Math.ceil(stockW * RES),
    gridH: Math.ceil(stockH * RES),
    offX: sx * RES,
    offY: sy * RES,
    entityMap: machinableEntityMap(doc),
    isLaser: doc.isLaser,
    // Resolve the library tool exactly as the emitter does (gcode.ts). Without
    // this the preview drew every op with its INLINE geometry, so editing a tool
    // in the library moved the toolpath and not the picture of it. Pattern
    // targets are expanded here too, so an op on patterned geometry renders all
    // its instances and follows the count.
    resolve: (op: CAMOperation): CAMOperation => {
      const at = expandOpPatternTargets(op, doc);
      if (!doc.isLaser) return resolveOpTool(at, doc.tools);
      // A beam cuts as wide as its kerf, which a layer may set for its toolpaths. The
      // diameter of a laser toolpath is a leftover, and the program does not use it.
      const laser = resolveOpLaser(at, doc.layers, doc.entities);
      return { ...laser, diameter: laser.kerfWidth ?? 0 };
    },
  };
}

/** One atomic cut in the rasterizer's ordered replay of a job. */
export interface RasterEvent {
  kind: "sweep" | "stamp";
  /** Apply this event's material removal to `data` (cells hold remaining height). */
  apply(data: Float32Array): void;
  /** Segment endpoints in canvas mm (equal for a stamp), for the reveal marker. */
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  /** Tool tip height above the table (mm) — the reveal marker's world Y. */
  tip: number;
  /** How far from the segment this can change the surface (mm). */
  reach: number;
  /** The cutter for this event, so the reveal marker switches shape per toolpath. */
  tool?: RasterToolSpec;
  /** Feed rate for this move (mm/min); the reveal times it by this. */
  feedrate?: number;
}

/**
 * The tool-shape fields `makeEnvelope`/`stampPaint` read off an op. This is the
 * serializable slice of a CAMOperation, so a recorded event can cross the worker
 * boundary and be rebuilt on the main thread.
 */
export interface RasterToolSpec {
  toolType: CAMOperation["toolType"];
  diameter: number;
  vAngle?: number;
  tipDiameter?: number;
  tipAngle?: number;
  type: CAMOperation["type"];
  rasterDotPitch?: number;
}

/**
 * A recorded cut WITHOUT its closure, so it survives `postMessage`. Rebuilt into
 * a {@link RasterEvent} by {@link materializeEvents} on the main thread.
 */
export type RasterEventSpec =
  | {
      kind: "sweep";
      x0: number;
      y0: number;
      x1: number;
      y1: number;
      tip: number;
      /** Height the tool enters material at — the stock top, or a v-carve's start depth. */
      surfaceT: number;
      /** Feed rate for this cut (mm/min) — the reveal times the move by it. */
      feedrate: number;
      tool: RasterToolSpec;
    }
  | {
      kind: "stamp";
      x0: number;
      y0: number;
      x1: number;
      y1: number;
      tip: number;
      /** Feed rate for this plunge (mm/min) — the reveal times the move by it. */
      feedrate: number;
      tool: RasterToolSpec;
    };

/** The grid/context a replay needs to rebuild each event's closure. */
export interface RasterReplayContext {
  w: number;
  h: number;
  stockT: number;
  isLaser: boolean;
  offX: number;
  offY: number;
  /** The grid it was recorded on. A big sheet's is coarser than a small one's. */
  cellMM: number;
}

function toolSpecOf(op: CAMOperation): RasterToolSpec {
  return {
    toolType: op.toolType,
    diameter: op.diameter,
    vAngle: op.vAngle,
    tipDiameter: op.tipDiameter,
    tipAngle: op.tipAngle,
    type: op.type,
    rasterDotPitch: op.rasterDotPitch,
  };
}

/** Rebuild each event's closure from its serializable spec + the shared context. */
export function materializeEvents(
  specs: readonly RasterEventSpec[],
  ctx: RasterReplayContext,
): RasterEvent[] {
  const { w, h, stockT, isLaser, offX, offY } = ctx;
  // RES belongs to whatever was rasterized last, here or in this thread's own past:
  // each event has to put its own back.
  const res = Math.round(1 / ctx.cellMM);
  RES = res;
  return specs.map((s) => {
    if (s.kind === "sweep") {
      const env = makeEnvelope(s.tool, s.surfaceT, isLaser);
      const a = { x: s.x0, y: s.y0 };
      const b = { x: s.x1, y: s.y1 };
      return {
        kind: "sweep",
        apply: (d2: Float32Array) => {
          RES = res;
          sweepSegment(d2, w, h, env, a, b, s.tip, offX, offY);
        },
        x0: s.x0,
        y0: s.y0,
        x1: s.x1,
        y1: s.y1,
        tip: s.tip,
        reach: env.reach(s.tip),
        tool: s.tool,
        feedrate: s.feedrate,
      };
    }
    const paint = stampPaint(s.tool, w, h, stockT, isLaser);
    return {
      kind: "stamp",
      apply: (d2: Float32Array) => {
        RES = res;
        paint(d2, s.x0 * res - offX, s.y0 * res - offY, s.tip);
      },
      x0: s.x0,
      y0: s.y0,
      x1: s.x1,
      y1: s.y1,
      tip: s.tip,
      // As far as the same tool sweeps: a stamp is a sweep of no length.
      reach: makeEnvelope(s.tool, stockT, isLaser).reach(s.tip),
      tool: s.tool,
      feedrate: s.feedrate,
    };
  });
}

/**
 * The sink the rasterizer records cuts into, threaded explicitly through the
 * per-op dispatch (no module-level mutable state, so a future async rasterizer
 * can't step on a re-entrant call). `null` when not recording — e.g. the
 * footprint scan in `opStockFloors`.
 */
type Recorder = RasterEventSpec[] | null;

/** Replay recorded events into a fresh grid (the B2 reveal's guard). */
export function replayRaster(
  specs: readonly RasterEventSpec[],
  ctx: RasterReplayContext,
): Float32Array {
  const data = new Float32Array(ctx.w * ctx.h).fill(ctx.stockT);
  for (const ev of materializeEvents(specs, ctx)) ev.apply(data);
  return data;
}

export function rasterizeStock(
  ops: CAMOperation[],
  doc: CADDocument,
  record?: RasterEventSpec[],
): HeightMap {
  const s = rasterSetup(doc);
  const { gridW, gridH, stockT, isLaser } = s;
  const data = new Float32Array(gridW * gridH).fill(stockT);

  // Which ops left the field exactly as they found it — see `HeightMap.silentOpIds`.
  //
  // Measured against the field rather than inferred from the op, because the
  // reasons an op removes nothing are open-ended (tool wider than the pocket, a
  // depth of 0, geometry that resolves to nothing, a mill op in a laser job) and
  // any list of them would be a second model to keep in step with this one. Every
  // write here is a `min` guard, so "some cell differs" IS "material came off".
  const silentOpIds: string[] = [];
  const before = new Float32Array(data.length);
  before.set(data);

  const recorder: Recorder = record ?? null;
  const starts: { opId: string; at: number }[] = [];
  for (const op of ops) {
    if (record) starts.push({ opId: op.id, at: record.length });
    rasterizeOp(
      s.resolve(op),
      s.entityMap,
      doc,
      data,
      gridW,
      gridH,
      stockT,
      isLaser,
      s.offX,
      s.offY,
      recorder,
    );
    // Early-exits on the first cut cell, so an op that cuts costs almost nothing;
    // only an op that cut anything pays the re-sync copy.
    let cut = false;
    for (let i = 0; i < data.length; i++) {
      if (data[i] !== before[i]) {
        cut = true;
        break;
      }
    }
    if (cut) before.set(data);
    else silentOpIds.push(op.id);
  }

  return {
    data,
    gridW,
    gridH,
    stockW: s.stockW,
    stockH: s.stockH,
    stockT,
    laser: isLaser,
    cellMM: 1 / RES,
    offX: s.offX,
    offY: s.offY,
    silentOpIds,
    ...(record && { starts }),
  };
}

/** What the operations before this one left standing under its tool. */
export interface OpFloor {
  /**
   * The SHALLOWEST remaining stock anywhere under the op's footprint, as a depth
   * below the stock top (≤ 0, and 0 whenever any part of the footprint is still
   * untouched). This is the surface the tool meets first, so it is the number a
   * start depth wants — and taking the shallowest rather than an average is what
   * makes a footprint straddling a pocket wall read as "still solid" instead of
   * inviting a start depth that would gouge the rim.
   */
  floorDepth: number;
  /** The deepest remaining stock under the same footprint; equal on a flat floor. */
  deepestDepth: number;
  /** The preceding op that left `floorDepth` there, when one did. */
  cutBy: CAMOperation | null;
}

/**
 * For each op, the stock the ops ORDERED BEFORE IT have left under its tool.
 *
 * This is deliberately not a geometric containment test. The height field below
 * is the same in-process stock model the 3D preview stamps — the one that showed
 * the user an empty pocket where their lettering should have been — so it already
 * accounts for tool radius, islands, tabs, region pockets, nested and overlapping
 * pockets and glyph outlines. A second opinion built out of polygon containment
 * would have to agree with all of that, and would not.
 *
 * An op's footprint is where its tool GOES, not where it changes anything: it is
 * taken by stamping the op alone into a field of +Infinity, so the cells it
 * touches are exactly the finite ones. That distinction is the whole point —
 * an op cutting nothing but air changes no cell, and it is precisely the op we
 * most need to report on.
 *
 * Ops with no reachable geometry are absent from the result rather than present
 * with a zero.
 */
export function opStockFloors(ops: CAMOperation[], doc: CADDocument): Map<string, OpFloor> {
  const s = rasterSetup(doc);
  const { gridW, gridH, stockT, isLaser } = s;
  const cells = gridW * gridH;
  const data = new Float32Array(cells).fill(stockT);
  const mask = new Float32Array(cells);
  // Which op last lowered each cell; -1 = untouched stock.
  const owner = new Int32Array(cells).fill(-1);
  const out = new Map<string, OpFloor>();

  for (let i = 0; i < ops.length; i++) {
    mask.fill(Number.POSITIVE_INFINITY);
    rasterizeOp(
      s.resolve(ops[i]),
      s.entityMap,
      doc,
      mask,
      gridW,
      gridH,
      stockT,
      isLaser,
      s.offX,
      s.offY,
      null,
    );

    let hi = Number.NEGATIVE_INFINITY;
    let lo = Number.POSITIVE_INFINITY;
    let hiFound = false;
    // Captured AS the shallowest cell is found, not looked up afterwards: this
    // same loop reassigns `owner` for every cell the current op cuts, so reading
    // it at the end would report the op as having pocketed its own floor.
    let hiOwner = -1;
    // One pass reads the standing stock under the footprint AND merges the op
    // into it. Merging by `min` is exactly what stamping directly would have
    // done — every stamp is a min whose extent depends only on the op — so this
    // stays the same model rather than an approximation of it.
    for (let c = 0; c < cells; c++) {
      const cut = mask[c];
      if (cut === Number.POSITIVE_INFINITY) continue;
      const h = data[c];
      if (h > hi) {
        hi = h;
        hiOwner = owner[c];
        hiFound = true;
      }
      if (h < lo) lo = h;
      if (cut < h) {
        data[c] = cut;
        owner[c] = i;
      }
    }

    if (!hiFound) continue; // no footprint — nothing to say about it
    out.set(ops[i].id, {
      floorDepth: Math.min(0, hi - stockT),
      deepestDepth: Math.min(0, lo - stockT),
      cutBy: hiOwner >= 0 ? ops[hiOwner] : null,
    });
  }

  return out;
}

// ---------------------------------------------------------------------------
// Per-operation dispatch (mirrors toolpathBody in gcode.ts)

/** The tabs the parts of the profile being drawn share, as in cam/gcode.ts. */
let tabShare: TabShare | null = null;

function rasterizeOp(...args: Parameters<typeof rasterizeOpOnce>): void {
  const [op] = args;
  if (op.type !== "profile" || op.side !== "outside" || !op.tabs?.enabled) {
    rasterizeOpOnce(...args);
    return;
  }
  // Once to find where every part's tabs are, drawing nothing, and once to draw.
  tabShare = newTabShare(op.diameter);
  try {
    rasterizeOpOnce(...args);
    tabShare.mode = "apply";
    tabShare.next = 0;
    rasterizeOpOnce(...args);
  } finally {
    tabShare = null;
  }
}

function rasterizeOpOnce(
  op: CAMOperation,
  entityMap: Map<string, unknown>,
  doc: CADDocument,
  data: Float32Array,
  gridW: number,
  gridH: number,
  stockT: number,
  isLaser: boolean,
  offX: number,
  offY: number,
  record: Recorder,
): void {
  if (!isKnownOpType(op.type)) return; // the program skips it

  // A tufting gun pushes yarn through cloth and removes nothing. Left to the
  // entity walk below, its lines would preview as grooves carved at the op's
  // seeded mill depth — a picture of a cut no program makes.
  if (op.type === "tuft-line" || op.type === "tuft-fill") return;

  // A thread's groove runs in under its own ridge, and this map keeps one height for
  // each spot. Drawing it as a wider hole would be a picture of a different part, so
  // the hole stays as its own toolpath made it and the preview says so (app.ts).
  if (op.type === "thread") return;

  // A drag knife slits sheet along the track its TIP cuts — the drawing plus
  // each cut's lead-in, from the same function the program is built from
  // (cam/dragKnife.ts offsets the holder so the tip lands there). The slit has
  // no width of its own; it is drawn a cell and a half wide so it shows at all,
  // at the knife's one depth. Not the holder's path: the holder never touches.
  if (op.type === "drag-knife") {
    if (doc.isRotary) return; // the program refuses it
    const slit = makeSegFn(
      { ...op, toolType: "end-mill", diameter: 1.5 / RES },
      data,
      gridW,
      gridH,
      stockT,
      isLaser,
      offX,
      offY,
      record,
    );
    const { ox, oy } = resolveOrigin(doc);
    const z = stockT + dragKnifeCutZ(op);
    for (const track of dragKnifeTipTracks(op, doc, { x: ox, y: oy }).tracks)
      for (let i = 0; i + 1 < track.length; i++) slit(track[i], track[i + 1], z);
    return;
  }

  if (op.type === "chamfer") {
    rasChamfer(op, entityMap, data, gridW, gridH, stockT, offX, offY, record);
    return;
  }

  if (op.type === "vcarve") {
    rasVcarve(op, entityMap, doc, data, gridW, gridH, stockT, offX, offY, record);
    return;
  }

  if (op.type === "inlay") {
    // The female pocket is exactly a v-carve to the pocket floor; the male is a
    // second board, so the 3D preview shows board A (the design's board).
    rasVcarve(
      { ...op, depth: -inlayFitForOp(op).pocketDepth },
      entityMap,
      doc,
      data,
      gridW,
      gridH,
      stockT,
      offX,
      offY,
      record,
    );
    return;
  }

  const looking = tabShare?.mode === "record";
  const stamp: StampFn = looking
    ? () => {}
    : makeStampFn(op, data, gridW, gridH, stockT, isLaser, offX, offY, record);
  const sweep: SegFn = looking
    ? () => {}
    : makeSegFn(op, data, gridW, gridH, stockT, isLaser, offX, offY, record);
  const lineSegIds = new Set<string>();
  leadsClearOf = leadNeighbours({ entities: [...entityMap.values()] as Entity[] }, op);

  // Area-fill engrave: the beam floods the interior, so the height field must
  // too. This asks the LASER GENERATOR for the very geometry it will burn
  // (cam/lasergcode.ts), rather than deriving a second opinion here — left to
  // the per-entity walk below, a solid fill stroked only its outlines and
  // previewed as hollow lettering while the posted program filled it solid.
  if (isLaser && op.type === "engrave" && op.laserFill) {
    const { outlines, segments } = laserFillGeometry(op, entityMap as Map<string, Entity>);
    for (const ring of outlines) sweepPolyline(op, data, gridW, gridH, stockT, ring, true, sweep);
    for (const [a, b] of segments)
      sweepPolyline(op, data, gridW, gridH, stockT, [a, b], false, sweep);
    return;
  }

  // Facing (mirrors gcode.ts): no geometry, so it is handled before the walk
  // over entityIds — which would find none and preview the blank untouched
  // while the program skimmed its whole top.
  //
  // Only the blank is simulated. Surfacing the SPOILBOARD is a job run with the
  // machine empty and Z zeroed on the board, so there is no workpiece for this
  // preview to show anything happening to; drawing the cut on the blank would
  // be a picture of something the program does not do.
  if (op.type === "face") {
    // A drawn area. The preview's blank is flat at its top, so the part of the
    // cut above Z0 — bringing a proud section down — has nothing here to
    // remove; only a finish level BELOW zero shows. Swept once at that level:
    // the levels above it are flat and fully covered by it.
    if (op.faceTarget === "region") {
      const { top, floor } = regionFaceSpan(op);
      if (!(op.safeZ > top) || regionFacePasses(top, floor, op.stepdown).length === 0) return;
      if (!(floor < 0)) return;
      const loops = collectClosedLoops(doc.entities);
      for (const ref of op.regions ?? []) {
        const region = areaIsHidden(doc, ref) ? null : resolveRegion(ref, loops);
        if (!region) continue;
        const plan = faceRegionPlan(region.outer, region.holes, op.diameter / 2, stepoverMM(op), {
          stayInside: op.faceStayInside,
          overhang: op.faceOverhang ?? 0,
          direction: op.faceDirection ?? "x",
        });
        if (!plan) continue;
        const z = stockT + floor;
        let last: Vec2 | null = null;
        for (const row of plan.rows)
          for (let i = 0; i + 1 < row.length; i += 2) {
            // The way there from the row before is cut as well, where it is not a lift.
            const link: Vec2[] | null = last && i === 0 ? rowLink(last, row[i], plan.bounds) : null;
            const way: Vec2[] = link && last ? [last, ...link, row[i]] : [];
            for (let k = 1; k < way.length; k++) sweep(way[k - 1], way[k], z);
            sweep(row[i], row[i + 1], z);
            last = row[i + 1];
          }
        for (const lap of [...plan.edgeLaps, ...plan.holeLaps])
          for (let i = 0; i < lap.length; i++) sweep(lap[i], lap[(i + 1) % lap.length], z);
      }
      return;
    }
    if (op.faceTarget !== "bed") {
      // The blank, back out of what this function is given: offX/offY are its
      // corner scaled by RES, and the grid is its size. Good to within a cell,
      // which is finer than anything this preview renders.
      const box = {
        x: offX / RES,
        y: offY / RES,
        width: gridW / RES,
        height: gridH / RES,
      };
      const plan = facePlan(
        box,
        op.diameter / 2,
        stepoverMM(op),
        op.faceOverhang ?? 0,
        op.faceDirection ?? "x",
      );
      if (plan) {
        for (const row of plan.rows)
          sweepPolyline(op, data, gridW, gridH, stockT, row, false, sweep);
      }
    }
    return;
  }

  // Region pockets (mirrors gcode.ts): resolve each parametric region from live
  // geometry and pocket it with enclosed loops as islands.
  if (op.type === "pocket" && op.regions && op.regions.length > 0) {
    const loops = collectClosedLoops(doc.entities);
    for (const ref of op.regions) {
      const region = areaIsHidden(doc, ref) ? null : resolveRegion(ref, loops);
      if (region)
        rasPocketPolygon(region.outer, region.holes, op, data, gridW, gridH, stockT, sweep);
    }
    return;
  }

  // Collect island polygons for pocket operations.
  const islandSet = new Set(op.islandIds ?? []);
  const islands: Vec2[][] = [];
  if (op.type === "pocket" && islandSet.size > 0) {
    const standing = islandEntityMap(doc);
    for (const id of islandSet) {
      const e = standing.get(id) as any;
      if (!e || e.isConstruction) continue;
      if (e instanceof CircleEntity) {
        const nSegs = circleSegments(e.radius);
        islands.push(
          Array.from({ length: nSegs }, (_: unknown, i: number) => {
            const a = (i / nSegs) * 2 * Math.PI;
            return {
              x: e.center.x + e.radius * Math.cos(a),
              y: e.center.y + e.radius * Math.sin(a),
            };
          }),
        );
      } else if (e instanceof RectEntity) {
        islands.push(e.outlinePoints());
      } else if (e instanceof PolylineEntity && e.closed) {
        islands.push(e.outlinePoints());
      }
    }
    // Also chain any open curves in the island set into closed polygons.
    const islandCurveEnts = [...islandSet]
      .map((id) => standing.get(id))
      .filter((e): e is Entity => !!e && !(e as Entity).isConstruction);
    for (const { verts } of chainOpenCurvesIntoLoops(islandCurveEnts).loops) islands.push(verts);
  }

  // Profile on the line: the same lines, read the same way, as
  // profileOnLineGcode in cam/gcode.ts — circles at their own radius, closed
  // lines through the profile walk (tabs included), open lines swept at each
  // pass depth.
  if (op.type === "profile" && op.side === "on") {
    const rest: string[] = [];
    for (const id of op.entityIds) {
      const e = entityMap.get(id);
      if (e instanceof CircleEntity && !e.isConstruction)
        rasProfileCircle(e.center.x, e.center.y, e.radius, op, data, gridW, gridH, stockT, sweep);
      else rest.push(id);
    }
    for (const p of opLinePaths({ ...op, entityIds: rest }, doc, { follower: "a profile" }).paths) {
      if (p.closed && p.pts.length >= 3)
        rasProfilePolygon(p.pts, op, data, gridW, gridH, stockT, sweep);
      else
        for (const z of depthPasses(op))
          sweepPolyline({ ...op, depth: z }, data, gridW, gridH, stockT, p.pts, false, sweep);
    }
    return;
  }

  // Chain any selected open curves into closed polygons for profile/pocket ops.
  if (op.type === "profile" || op.type === "pocket") {
    const curveEnts = op.entityIds
      .filter((id) => !islandSet.has(id))
      .map((id) => entityMap.get(id))
      .filter((e): e is Entity => !!e && !(e as Entity).isConstruction);
    if (curveEnts.length > 0) {
      const { loops, leftover } = chainOpenCurvesIntoLoops(curveEnts);
      for (const { verts, ids } of loops) {
        if (op.type === "pocket")
          rasPocketPolygon(verts, islands, op, data, gridW, gridH, stockT, sweep);
        else rasProfilePolygon(verts, op, data, gridW, gridH, stockT, sweep, outlineKeepOut(verts, stockT));

        for (const id of ids) lineSegIds.add(id);
      }
      // A profile beside an open line — the same paths the program cuts
      // (cam/openOffset.ts, called from gcode.ts at the same point).
      if (op.type === "profile" && leftover.length > 0) {
        const ids = leftover.map((e) => e.id);
        for (const id of ids) lineSegIds.add(id);
        for (const p of profileOpenLinePaths(op, doc, ids).paths)
          for (const z of depthPasses(op))
            sweepPolyline({ ...op, depth: z }, data, gridW, gridH, stockT, p, false, sweep);
      }
    }
  }

  for (const id of op.entityIds) {
    if (lineSegIds.has(id) || islandSet.has(id)) continue;
    const ent = entityMap.get(id) as any;
    if (!ent || ent.isConstruction) continue;

    // Expand TextEntity to glyph contours and re-dispatch
    if (ent instanceof TextEntity) {
      if (op.type === "pocket") {
        for (const region of groupContoursIntoRegions(textToContours(ent).map((c) => c.points)))
          rasPocketPolygon(
            region.outer,
            [...region.holes, ...islands],
            op,
            data,
            gridW,
            gridH,
            stockT,
            sweep,
          );
        continue;
      }
      const contours = textToContours(ent);
      for (const c of contours) {
        if (op.type === "engrave")
          sweepPolyline(op, data, gridW, gridH, stockT, c.points, c.closed, sweep);
        else if (op.type === "profile" && c.closed)
          rasProfilePolygon(c.points, op, data, gridW, gridH, stockT, sweep);
      }
      continue;
    }

    if (op.type === "drill") {
      if (ent instanceof CircleEntity) {
        const cx = ent.center.x * RES;
        const cy = ent.center.y * RES;
        for (const z of depthPasses({ ...op, depth: drillBottom(op) })) stamp(cx, cy, stockT + z);
      }
    } else if (op.type === "relief-rough") {
      if (ent instanceof RasterImageEntity) rasReliefRough(ent, op, doc, stamp, stockT);
    } else if (op.type === "engrave") {
      if (ent instanceof RasterImageEntity) {
        // Relief needs a depth-shaping bit, or a laser which we simulate with a
        // fake depth. The SAME predicate the emitter screens on — previewing a
        // carve the program then refuses is the divergence this guards.
        if (reliefToolSupported(op) || isLaser) rasRelief(ent, op, doc, stamp, stockT, isLaser);
      } else if (ent instanceof LineEntity)
        sweepPolyline(op, data, gridW, gridH, stockT, [ent.a, ent.b], false, sweep);
      else if (ent instanceof CircleEntity)
        sweepCircle(op, data, gridW, gridH, stockT, ent.center.x, ent.center.y, ent.radius, sweep);
      else if (ent instanceof RectEntity)
        sweepPolyline(op, data, gridW, gridH, stockT, ent.outlinePoints(), true, sweep);
      else if (ent instanceof PolylineEntity)
        sweepPolyline(op, data, gridW, gridH, stockT, ent.outlinePoints(), ent.closed, sweep);
      else if (ent instanceof ArcEntity)
        sweepArc(
          op,
          data,
          gridW,
          gridH,
          stockT,
          ent.center.x,
          ent.center.y,
          ent.radius,
          ent.startAngle,
          ent.endAngle,
          sweep,
        );
      else if (ent instanceof BezierEntity)
        sweepPolyline(
          op,
          data,
          gridW,
          gridH,
          stockT,
          flattenBezier(ent.p0, ent.p1, ent.p2, ent.p3, 0.05),
          false,
          sweep,
        );
      // Mirrors the engrave emitter, which now cuts these (they used to post nothing).
      else if (ent instanceof PolyBezierEntity)
        sweepPolyline(op, data, gridW, gridH, stockT, ent.outlinePoints(), ent.closed, sweep);
      else if (ent instanceof EllipseEntity)
        sweepPolyline(op, data, gridW, gridH, stockT, ent.outlinePoints(), true, sweep);
    } else if (op.type === "pocket") {
      if (ent instanceof CircleEntity)
        rasPocketCircle(
          ent.center.x,
          ent.center.y,
          ent.radius,
          islands,
          op,
          data,
          gridW,
          gridH,
          stockT,
          sweep,
        );
      else if (ent instanceof RectEntity)
        rasPocketPolygon(ent.outlinePoints(), islands, op, data, gridW, gridH, stockT, sweep);
      else if (ent instanceof PolylineEntity && ent.closed)
        rasPocketPolygon(ent.outlinePoints(), islands, op, data, gridW, gridH, stockT, sweep);
    } else {
      // profile
      if (ent instanceof CircleEntity)
        rasProfileCircle(
          ent.center.x,
          ent.center.y,
          ent.radius,
          op,
          data,
          gridW,
          gridH,
          stockT,
          sweep,
        );
      else if (ent instanceof RectEntity)
        rasProfilePolygon(ent.outlinePoints(), op, data, gridW, gridH, stockT, sweep, jointKeepOut(ent, stockT));
      else if (ent instanceof PolylineEntity && ent.closed)
        rasProfilePolygon(ent.outlinePoints(), op, data, gridW, gridH, stockT, sweep, jointKeepOut(ent, stockT));
    }
  }
}

/**
 * Chamfer preview: walk the (optionally offset) contour with the V-cone stamp at
 * the derived depth — mirrors the chamfer G-code so the 3D preview matches.
 */
function rasChamfer(
  op: CAMOperation,
  entityMap: Map<string, unknown>,
  data: Float32Array,
  gridW: number,
  gridH: number,
  stockT: number,
  offX: number,
  offY: number,
  record: Recorder,
): void {
  if (op.toolType !== "v-bit" || (op.chamferWidth ?? 0) <= 0) return;
  const cop = { ...op, depth: chamferDepth(op) };
  const sweep = makeSegFn(cop, data, gridW, gridH, stockT, false, offX, offY, record);
  // The corner-sharpening pass below RAMPS depth along its segments, and a swept
  // segment is one depth by construction, so that one keeps point stamps. It is
  // already sampled a cell at a time, which is as fine as the grid can show.
  const stamp = makeStampFn(cop, data, gridW, gridH, stockT, false, offX, offY, record);
  const side = op.chamferSide ?? "on";
  const w = op.chamferWidth ?? 0;

  const closed = (verts: Vec2[]): void => {
    let paths = [verts];
    if (side !== "on") {
      const ccw = signedArea(verts) >= 0 ? verts : [...verts].reverse();
      const offs = offsetPolygon(ccw, side === "outside" ? w : -w);
      if (offs.length) paths = offs;
    }
    for (const p of paths) {
      if (!op.sharpenCorners) {
        sweepPolyline(cop, data, gridW, gridH, stockT, p, true, sweep);
        continue;
      }
      // Sharpen: walk the tapered sequence, ramping the V-cone up to the surface
      // at each sharp inside corner so it comes to a point.
      const ccw = signedArea(p) >= 0 ? p : [...p].reverse();
      const seq = chamferSharpSequence(ccw, w);
      for (let k = 0; k < seq.length; k++) {
        const a = seq[k],
          b = seq[(k + 1) % seq.length];
        const za = a.lift ? 0 : cop.depth,
          zb = b.lift ? 0 : cop.depth;
        const steps = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) * RES));
        for (let s = 0; s <= steps; s++) {
          const t = s / steps;
          stamp(
            (a.x + (b.x - a.x) * t) * RES,
            (a.y + (b.y - a.y) * t) * RES,
            stockT + za + (zb - za) * t,
          );
        }
      }
    }
  };

  const lineSegIds = new Set<string>();
  const curveEnts = op.entityIds
    .map((id) => entityMap.get(id))
    .filter((e): e is Entity => !!e && !(e as Entity).isConstruction);
  const { loops } = chainOpenCurvesIntoLoops(curveEnts);
  for (const { verts, ids } of loops) {
    closed(verts);
    for (const id of ids) lineSegIds.add(id);
  }

  for (const id of op.entityIds) {
    if (lineSegIds.has(id)) continue;
    const ent = entityMap.get(id) as any;
    if (!ent || ent.isConstruction) continue;
    if (ent instanceof TextEntity) {
      for (const c of textToContours(ent)) if (c.closed) closed(c.points);
    } else if (ent instanceof CircleEntity) {
      const r =
        side === "outside"
          ? ent.radius + w
          : side === "inside"
            ? Math.max(0.01, ent.radius - w)
            : ent.radius;
      sweepCircle(cop, data, gridW, gridH, stockT, ent.center.x, ent.center.y, r, sweep);
    } else if (ent instanceof RectEntity) {
      closed(ent.outlinePoints());
    } else if (ent instanceof PolylineEntity && ent.closed) {
      closed(ent.outlinePoints());
    } else if (ent instanceof PolylineEntity) {
      sweepPolyline(cop, data, gridW, gridH, stockT, ent.outlinePoints(), false, sweep);
    } else if (ent instanceof LineEntity) {
      sweepPolyline(cop, data, gridW, gridH, stockT, [ent.a, ent.b], false, sweep);
    } else if (ent instanceof ArcEntity) {
      sweepArc(
        cop,
        data,
        gridW,
        gridH,
        stockT,
        ent.center.x,
        ent.center.y,
        ent.radius,
        ent.startAngle,
        ent.endAngle,
        sweep,
      );
    } else if (ent instanceof BezierEntity) {
      sweepPolyline(
        cop,
        data,
        gridW,
        gridH,
        stockT,
        flattenBezier(ent.p0, ent.p1, ent.p2, ent.p3, 0.05),
        false,
        sweep,
      );
    }
  }
}

/**
 * V-carve preview: peel each region into depth passes (same solver the G-code
 * uses) and walk every pass contour with the V-cone stamp at its depth, so the
 * height field shows the tapered, spine-sharpened cut. Resolves geometry the same
 * three ways as the G-code: picked regions, text glyphs, and closed entities.
 */
function rasVcarve(
  op: CAMOperation,
  entityMap: Map<string, unknown>,
  doc: CADDocument,
  data: Float32Array,
  gridW: number,
  gridH: number,
  stockT: number,
  offX: number,
  offY: number,
  record: Recorder,
): void {
  if (op.toolType !== "v-bit") return;
  // The height of the surface this carve starts from -- the stock top, or the
  // floor an earlier op left. `stampVCone` measures the cone's lateral reach as
  // `surface - depth`, so handing it the stock top for a carve on a pocket floor
  // paints a footprint `|startDepth| * tan(halfAngle)` wider than the bit can
  // actually make (harmless to the result, since the stamp takes a min, but it
  // scans a box ~2x too big on every stamp).
  const surfaceT = stockT - Math.abs(startDepthOf(op));
  const sweep = makeSegFn(op, data, gridW, gridH, surfaceT, false, offX, offY, record);
  const params = vcarveParamsForOp(op);

  const carve = (region: CarveRegion): void => {
    for (const pass of vcarveRegion(region.outer, region.holes, params)) {
      const depth = stockT + pass.depth;
      // Space the stamps by THIS pass's contact radius rather than the deepest
      // pass's. A peel's shallow rings barely dip the cone into the material, so
      // one spacing taken from the widest footprint leaves them as a row of
      // disconnected craters -- the "dots" on a v-carved letter. Floored at one
      // cell, below which a finer step cannot show on the grid and only costs
      // time.
      for (const loop of pass.loops) {
        const np = loop.length;
        if (np < 2) continue;
        for (let i = 0; i < np; i++) sweep(loop[i], loop[(i + 1) % np], depth);
      }
    }
  };

  // Picked regions take precedence (they carry counters as holes).
  if (op.regions && op.regions.length > 0) {
    const loops = collectClosedLoops(doc.entities);
    for (const ref of op.regions) {
      const region = areaIsHidden(doc, ref) ? null : resolveRegion(ref, loops);
      if (region) carve({ outer: region.outer, holes: region.holes });
    }
    return;
  }

  const chainedIds = new Set<string>();
  const curveEnts = op.entityIds
    .map((id) => entityMap.get(id))
    .filter((e): e is Entity => !!e && !(e as Entity).isConstruction);
  if (curveEnts.length > 0) {
    const { loops } = chainOpenCurvesIntoLoops(curveEnts);
    for (const { verts, ids } of loops) {
      carve({ outer: verts, holes: [] });
      for (const id of ids) chainedIds.add(id);
    }
  }

  for (const id of op.entityIds) {
    if (chainedIds.has(id)) continue;
    const ent = entityMap.get(id) as any;
    if (!ent || ent.isConstruction) continue;
    if (ent instanceof TextEntity) {
      for (const region of groupContoursIntoRegions(textToContours(ent).map((c) => c.points)))
        carve(region);
    } else if (ent instanceof RectEntity) {
      carve({ outer: ent.outlinePoints(), holes: [] });
    } else if (ent instanceof PolylineEntity && ent.closed) {
      carve({ outer: ent.outlinePoints(), holes: [] });
    } else if (ent instanceof CircleEntity) {
      const nSegs = circleSegments(ent.radius);
      const outer = Array.from({ length: nSegs }, (_, i) => {
        const a = (i / nSegs) * 2 * Math.PI;
        return {
          x: ent.center.x + ent.radius * Math.cos(a),
          y: ent.center.y + ent.radius * Math.sin(a),
        };
      });
      carve({ outer, holes: [] });
    }
  }
}

/**
 * Stamp a greyscale image as a 2.5-D RELIEF into the height field: one tool stamp
 * per dot, lowered to `surface − level·maxDepth` (darker = deeper). Overlapping
 * ball/V stamps form the carved surface — so this previews the real tool ENVELOPE
 * (scallop and all), which the per-dot tip-Z G-code only approximates. Mirrors
 * `reliefImage` in gcode.ts (same rasterField, same level→depth mapping).
 */
function rasRelief(
  ent: RasterImageEntity,
  rawOp: CAMOperation,
  doc: CADDocument,
  stamp: StampFn,
  stockT: number,
  isLaser: boolean = false,
): void {
  // The emitter's encoding resolver, so the preview shows the depths the program
  // will command — including "this image is a height map, do not tone-curve it".
  const enc = reliefEncodingFor(ent, rawOp);
  const op = enc.op;
  const grid = getImageGrid(ent.imageId);
  if (!grid) return;
  // The emitter's depth, NOT `min(depth, stockT)`. Clamping the depth here does
  // not model running out of stock, it RESCALES the relief: every level is
  // multiplied by stockT/depth, so a 19mm model on the default 10mm blank
  // previewed — and EXPORTED as STL — at 52.6% of its height, uniformly, with
  // nothing to say so. Running out of stock is a per-cell fact and is handled
  // where the height is stamped. Sharing the number with `reliefImage` in
  // gcode.ts is also what keeps `toolContactField` and `steepSplit` below
  // resolving the same surface the program cuts.
  const maxDepth = Math.abs(isLaser ? LASER_BURN_DEPTH_MM : op.depth);
  if (maxDepth <= 0) return;
  // Same resolver the emitter uses, so a halftone previews on the screen it will
  // actually be cut on rather than on the relief stepover it ignores. A laser
  // never halftones (the width law here is the V-bit's), so it keeps its own
  // beam-width line interval whatever the op happens to carry.
  const spacing = isLaser
    ? {
        lineInterval:
          op.rasterLineInterval && op.rasterLineInterval > 0
            ? op.rasterLineInterval
            : DEFAULTS.rasterLineInterval,
        dotPitch: op.rasterDotPitch,
        tone: "encoded" as const,
      }
    : reliefSpacing(op);
  // op.rasterDither is intentionally NOT applied here: the 3-D height field is
  // coarser than the dot pitch, and a dither pattern's density-average is the
  // source tone anyway, so this preview shows continuous tone for both greyscale
  // and dithered laser ops. The dot pattern shows in the flat preview + G-code.
  const field = rasterField(grid, enc.field(spacing.lineInterval, spacing.dotPitch, spacing.tone));
  // Same tool-footprint correction the emitter applies, so the preview shows the
  // Z the program will actually command. A laser has no flank to dig in with.
  const cut = isLaser
    ? field
    : clipReliefField(toolContactField(field, op, maxDepth), op, doc, ent);
  // ...and the same split, or the preview would show a rastered wall the program
  // no longer rasters: with the steep pass on, those cells are cut by contours at
  // discrete Z levels, which is a visibly different surface (and the reason the
  // feature exists). A beam has no steep/shallow question.
  const split = isLaser ? { kind: "off" as const } : steepSplit(cut, op, maxDepth);
  // Stamp each dot at its rotated world position so a tilted image previews tilted.
  const xf = makeRasterXf(ent.position, ent.angle);
  for (let r = 0; r < cut.rows.length; r++) {
    const row = cut.rows[r];
    for (let c = 0; c < cut.cols; c++) {
      const level = row.levels[c];
      if (level <= 0) continue;
      if (split.kind === "split" && split.steep(r, c)) continue;
      const w = xfPoint(xf, (c + 0.5) * cut.colPitch, row.y);
      stamp(w.x * RES, w.y * RES, throughFloor(stockT - level * maxDepth));
    }
  }
  // The contour passes, stamped where the tool actually goes. Vertices sit about
  // a cell apart and the stamp is a whole tool footprint, so this is continuous.
  if (split.kind === "split")
    for (const p of split.paths)
      for (const pt of p.pts) {
        const w = xfPoint(xf, pt.x, pt.y);
        stamp(w.x * RES, w.y * RES, throughFloor(stockT + p.z));
      }
}

/**
 * A surface height clipped at the table.
 *
 * What running out of stock actually does: the cutter passes through the blank
 * and there is no workpiece left at that cell — a hole, at height 0. It does not
 * make a shallower copy of the model, which is what clamping the relief's DEPTH
 * produced. Per cell, because that is how the blank runs out: the deep parts of
 * a relief punch through while the shallow parts are untouched, and an export
 * showing the holes is telling the user something true.
 */
function throughFloor(h: number): number {
  return h > 0 ? h : 0;
}

/**
 * Preview the RELIEF ROUGHING staircase: each coarse cell is cut to the deepest
 * flat Z-level that clears its material down to `finishZ + allowance`, leaving the
 * allowance for the finish pass. Uses the same coarse field (tool stepover pitch)
 * and level→plane arithmetic as `reliefRoughImage` in gcode.ts, so the preview and
 * the toolpath agree; the (flat) tool stamp gives the flat-bottomed staircase.
 */
function rasReliefRough(
  ent: RasterImageEntity,
  rawOp: CAMOperation,
  doc: CADDocument,
  stamp: StampFn,
  stockT: number,
): void {
  const enc = reliefEncodingFor(ent, rawOp);
  const op = enc.op;
  const grid = getImageGrid(ent.imageId);
  if (!grid) return;
  const maxDepth = Math.abs(op.depth); // matches reliefRoughImage — see rasRelief
  if (maxDepth <= 0) return;
  const allowance = Math.max(0, op.finishAllowance ?? 0);
  const maxCut = maxDepth - allowance; // deepest material roughing removes
  if (maxCut <= 1e-6) return;
  const stepdown = op.stepdown > 0 ? op.stepdown : maxDepth;
  const pitch = Math.max(0.05, (op.stepover > 0 ? op.stepover : DEFAULTS.stepover) * op.diameter);
  const nPasses = Math.max(1, Math.ceil(maxCut / stepdown));
  // The deepest flat plane (matching reliefRoughImage's pass sequence, last plane
  // clamped to −maxCut) that still reaches a cell of the given rough surface.
  const eps = levelDepthEps(maxDepth); // levels are float32 — see the helper
  const floorZ = (roughSurf: number): number => {
    let z = 0;
    for (let p = 1; p <= nPasses; p++) {
      const zP = Math.max(-p * stepdown, -maxCut);
      if (roughSurf <= zP + eps) z = zP;
    }
    return z; // ≤ 0; 0 = untouched
  };

  const field = rasterField(grid, enc.field(pitch, pitch));
  // Allowance and tool footprint folded into the level, exactly as the emitter
  // does it — so a cell's level is the depth roughing may reach, no more.
  const cut = clipReliefField(toolContactField(field, op, maxDepth, allowance), op, doc, ent);
  // Same resolver the emitter uses, so a rest pass previews the cells it will
  // actually cut rather than the whole relief. A refusal there (`not-larger`)
  // posts no motion at all, so nothing is stamped here either.
  const rest = reliefRest(field, op, maxDepth, stepdown, allowance);
  if (rest.kind === "not-larger" || rest.kind === "clear") return;
  const xf = makeRasterXf(ent.position, ent.angle);
  for (let r = 0; r < cut.rows.length; r++) {
    const row = cut.rows[r];
    for (let c = 0; c < cut.cols; c++) {
      if (rest.kind === "mask" && !rest.keep(r, c)) continue;
      const z = floorZ(-row.levels[c] * maxDepth);
      if (z >= 0) continue; // nothing removed here
      const w = xfPoint(xf, (c + 0.5) * cut.colPitch, row.y);
      stamp(w.x * RES, w.y * RES, throughFloor(stockT + z));
    }
  }
}

// ---------------------------------------------------------------------------
// Stamp-function factory — returns a closure for the right tool geometry

type StampFn = (cx: number, cy: number, depth: number) => void;

/** A tool's point stamp, independent of which grid it lands on. */
type StampPaint = (data: Float32Array, x: number, y: number, depth: number) => void;

/** Build the point-stamp shape for an op — the body of {@link makeStampFn}. */
function stampPaint(
  op: RasterToolSpec,
  w: number,
  h: number,
  stockT: number,
  isLaser: boolean,
): StampPaint {
  if (isLaser) {
    // The beam mark must be at least ~1 cell wide, or a swept vector line
    // scatters into disconnected dots: a sub-cell disc (a 0.1 mm dot is ~0.2
    // cells at RES 4) usually covers no integer cell, and none at all when the
    // path runs between two cell rows — the "spotty" preview. Floor the radius
    // at one cell so engraved lines/text render as continuous burns.
    const dotR = Math.max(((op.rasterDotPitch ?? 0.1) / 2) * RES, 1.0);
    // An engrave is a shallow surface scorch, so clamp its depth to the visual
    // burn floor (matches the image path). A cut goes all the way through, so
    // leave it uncapped.
    const floorH = op.type === "engrave" ? stockT - LASER_BURN_DEPTH_MM : -Infinity;
    return (data, x, y, d) => stampDisc(data, w, h, x, y, dotR, Math.max(d, floorH));
  }
  const R = op.diameter / 2;
  const Rcell = R * RES;
  const tt = op.toolType ?? "end-mill";

  if (tt === "ball-nose") {
    return (data, x, y, d) => stampBallNose(data, w, h, x, y, R, d);
  }
  if (tt === "v-bit") {
    // Same half-angle law (and degenerate-angle clamp) as `grooveWidth` and the
    // tool profile the toolpath is dilated by — one definition, three readers.
    const halfTan = Math.tan(halfAngleRad(op));
    const tipR = Math.min(R, Math.max(0, op.tipDiameter ?? 0) / 2);
    return (data, x, y, d) => stampVCone(data, w, h, x, y, halfTan, d, stockT, Infinity, tipR);
  }
  if (tt === "drill") {
    // A drill's point is conical, but only out to the bit's own radius — past
    // that its flutes run a straight cylindrical shank. Clamp the cone's reach
    // to R, or a deep hole with a shallow (wide) tip angle flares out forever:
    // a 12mm-deep hole at the standard 118° point (halfTan ≈ tan59° ≈ 1.66)
    // reaches ~20mm lateral before ever hitting the R clamp, rendering as a
    // crater several times the bit's actual diameter.
    const tipHalfTan = Math.tan(
      halfAngleRad({ vAngle: op.tipAngle ?? DEFAULTS.tipAngle, diameter: op.diameter }),
    );
    return (data, x, y, d) => stampVCone(data, w, h, x, y, tipHalfTan, d, stockT, R);
  }
  if (tt === "tapered-ball-nose") {
    // CompositeCutter: ball tip + cone body. Same flank law the toolpath is
    // dilated by (taperedBallHeight) — not a second copy — so the preview cannot
    // disagree with the program it previews.
    const halfTan = Math.tan(halfAngleRad(op));
    const r = Math.min(R, Math.max(0, op.tipDiameter ?? 0) / 2);
    return (data, x, y, d) => stampTaperedBallNose(data, w, h, x, y, R, r, halfTan, d, stockT);
  }
  // end-mill (and any unrecognised type): flat disc
  return (data, x, y, d) => stampDisc(data, w, h, x, y, Rcell, d);
}

function makeStampFn(
  op: CAMOperation,
  data: Float32Array,
  w: number,
  h: number,
  stockT: number,
  isLaser = false,
  offX = 0,
  offY = 0,
  record: Recorder = null,
): StampFn {
  const paint = stampPaint(op, w, h, stockT, isLaser);
  const tool = toolSpecOf(op);
  const feedrate = op.plungeRate;
  return (cx, cy, d) => {
    record?.push({
      kind: "stamp",
      x0: cx / RES,
      y0: cy / RES,
      x1: cx / RES,
      y1: cy / RES,
      tip: d,
      tool,
      feedrate,
    });
    paint(data, cx - offX, cy - offY, d);
  };
}

/**
 * A tool's cutting envelope, written as the one shape every stamp primitive in
 * this file actually has: HEIGHT ABOVE THE TIP AS A FUNCTION OF LATERAL
 * DISTANCE, plus how far out that reaches before the tool stops removing
 * material. A disc is `height = 0` out to R; a ball, a cone and a tapered ball
 * are the flank laws {@link ./toolProfile} owns.
 *
 * Writing it this way is what lets a whole SEGMENT be swept exactly (see
 * {@link sweepSegment}) instead of approximated by stamps along it: `height` is
 * monotonic non-decreasing in `d`, so the lowest point a moving tool reaches
 * over a cell is `height(distance from the cell to the SEGMENT)` — the minimum
 * over the path is the function of the minimum distance. No sampling, so no
 * scallop to size a step against.
 */
interface ToolEnvelope {
  /** Height above the tip at lateral offset `d` mm. Monotonic non-decreasing. */
  height(d: number): number;
  /** Lateral reach in mm at cut depth `depth`; past it the tool removes nothing. */
  reach(depth: number): number;
  /** True when `height` is 0 everywhere inside `reach` — lets the sweep skip it. */
  flatBottom: boolean;
  /** Depth floor, for the laser's surface scorch. */
  floorH: number;
}

/**
 * The envelope for an op's tool. Mirrors {@link makeStampFn}'s dispatch exactly,
 * `isLaser` ahead of `toolType`, because the two must never disagree about which
 * tool this is: the point stamp still draws drill holes and relief cells while
 * the sweep draws every swept path.
 *
 * `surfaceT` is the height the tool enters material at — the stock top, or the
 * floor an earlier op left — which is what bounds a cone's lateral reach.
 */
function makeEnvelope(op: RasterToolSpec, surfaceT: number, isLaser: boolean): ToolEnvelope {
  const zero = (): number => 0;
  if (isLaser) {
    // Same floor as the point stamp: a sub-cell dot covers no whole cell and a
    // swept line scatters. A swept SEGMENT cannot scatter, but the mark is still
    // at least a cell wide, so keep the radius identical to what it always was.
    const rMM = Math.max((op.rasterDotPitch ?? 0.1) / 2, 1 / RES);
    return {
      height: zero,
      reach: () => rMM,
      flatBottom: true,
      floorH: op.type === "engrave" ? surfaceT - LASER_BURN_DEPTH_MM : -Infinity,
    };
  }
  const R = op.diameter / 2;
  const tt = op.toolType ?? "end-mill";

  if (tt === "ball-nose")
    return {
      height: (d) => ballHeight(d, R),
      reach: () => R,
      flatBottom: false,
      floorH: -Infinity,
    };

  if (tt === "v-bit") {
    const halfTan = Math.tan(halfAngleRad(op));
    const tipR = Math.min(R, Math.max(0, op.tipDiameter ?? 0) / 2);
    return {
      height: (d) => coneHeight(d, halfTan, tipR),
      reach: (depth) => tipR + (surfaceT - depth) * halfTan,
      flatBottom: false,
      floorH: -Infinity,
    };
  }

  if (tt === "drill") {
    // Clamped at R: past its own radius a real bit runs a straight shank, not an
    // ever-widening cone. See the drill branch of `makeStampFn`.
    const tipHalfTan = Math.tan(
      halfAngleRad({ vAngle: op.tipAngle ?? DEFAULTS.tipAngle, diameter: op.diameter }),
    );
    return {
      height: (d) => coneHeight(d, tipHalfTan, 0),
      reach: (depth) => Math.min(R, (surfaceT - depth) * tipHalfTan),
      flatBottom: false,
      floorH: -Infinity,
    };
  }

  if (tt === "tapered-ball-nose") {
    const halfTan = Math.tan(halfAngleRad(op));
    const r = Math.min(R, Math.max(0, op.tipDiameter ?? 0) / 2);
    const blend = r / Math.sqrt(1 + halfTan * halfTan);
    return {
      height: (d) => taperedBallHeight(d, R, r, halfTan),
      reach: (depth) => Math.min(R, blend + (surfaceT - depth) * halfTan),
      flatBottom: false,
      floorH: -Infinity,
    };
  }

  // end-mill (and any unrecognised type): flat disc
  return { height: zero, reach: () => R, flatBottom: true, floorH: -Infinity };
}

/** Paints the swept volume of one segment at one depth. */
type SegFn = (p0: Vec2, p1: Vec2, depth: number) => void;

/**
 * Rasterise the volume a tool sweeps travelling p0 → p1 at `depth`, EXACTLY:
 * every cell within reach takes `depth + height(distance to the segment)`.
 *
 * Cost is per SEGMENT (the tool footprint is scanned around each one), so dense
 * input is the case to watch: a glyph contour arrives flattened to 0.05mm
 * against a 0.25mm cell. Decimating those chords to the grid's own tolerance
 * first was MEASURED AND REJECTED — the deviation check costs more than the
 * segments it saves, losing on 4 of 5 real cases (v-carved text 29.6 → 32.8ms, a
 * bezier engrave 3.5 → 5.9ms). Don't re-add it without numbers.
 *
 * This is what the file used to approximate by stamping along the path at some
 * spacing, and the approximation was the whole bug: a V-cone's leftover scallop
 * between two stamps is `(spacing/2 - tipR)/tanHalf` deep, so a v-bit engrave
 * rippled `depth/4` — 1.27mm on a 5mm groove. Sizing the spacing to hide that
 * cost ~5x the stamps and still only bounded the error at one cell. Sweeping the
 * segment removes the error instead of bounding it, and is FASTER: a cell is
 * visited once rather than once per overlapping stamp (~20x at the spacing the
 * cap asked for).
 */
function sweepSegment(
  data: Float32Array,
  w: number,
  h: number,
  env: ToolEnvelope,
  p0: Vec2,
  p1: Vec2,
  depth: number,
  offX: number,
  offY: number,
): void {
  const d = Math.max(depth, env.floorH);
  const reach = env.reach(d);
  if (!(reach > 0)) return;

  const ax = p0.x;
  const ay = p0.y;
  const vx = p1.x - ax;
  const vy = p1.y - ay;
  const len2 = vx * vx + vy * vy;

  const x0 = Math.max(0, Math.floor((Math.min(ax, p1.x) - reach) * RES - offX));
  const x1 = Math.min(w - 1, Math.ceil((Math.max(ax, p1.x) + reach) * RES - offX));
  const y0 = Math.max(0, Math.floor((Math.min(ay, p1.y) - reach) * RES - offY));
  const y1 = Math.min(h - 1, Math.ceil((Math.max(ay, p1.y) + reach) * RES - offY));
  const reach2 = reach * reach;

  for (let gy = y0; gy <= y1; gy++) {
    const py = (gy + offY) / RES;
    const base = gy * w;
    for (let gx = x0; gx <= x1; gx++) {
      const px = (gx + offX) / RES;
      let dx = px - ax;
      let dy = py - ay;
      if (len2 > 1e-18) {
        // Closest point on the SEGMENT (t clamped to the ends, so the caps are
        // the round tool footprint the machine actually leaves there).
        let t = (dx * vx + dy * vy) / len2;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        dx = px - (ax + t * vx);
        dy = py - (ay + t * vy);
      }
      const dist2 = dx * dx + dy * dy;
      if (dist2 > reach2) continue;
      const hAt = env.flatBottom ? d : d + env.height(Math.sqrt(dist2));
      if (hAt < data[base + gx]) data[base + gx] = hAt;
    }
  }
}

/** Long sweeps are split into chunks of this length (mm) when recording the
 * reveal timeline, so a profile side cuts progressively instead of popping in
 * whole. The chunks tile the segment exactly, so replaying them is the same swept
 * volume up to floating-point rounding at the chunk boundaries. */
const SWEEP_CHUNK_MM = 1;

/** The segment painter for an op — what every swept path in this file draws with. */
function makeSegFn(
  op: CAMOperation,
  data: Float32Array,
  w: number,
  h: number,
  surfaceT: number,
  isLaser: boolean,
  offX: number,
  offY: number,
  record: Recorder = null,
): SegFn {
  const env = makeEnvelope(op, surfaceT, isLaser);
  const tool = toolSpecOf(op);
  const feedrate = op.feedrate;
  return (p0, p1, depth) => {
    if (record) {
      const len = Math.hypot(p1.x - p0.x, p1.y - p0.y);
      const steps = Math.max(1, Math.ceil(len / SWEEP_CHUNK_MM));
      const vx = p1.x - p0.x;
      const vy = p1.y - p0.y;
      for (let i = 0; i < steps; i++) {
        const t0 = i / steps;
        const t1 = (i + 1) / steps;
        record.push({
          kind: "sweep",
          x0: p0.x + vx * t0,
          y0: p0.y + vy * t0,
          x1: p0.x + vx * t1,
          y1: p0.y + vy * t1,
          tip: depth,
          surfaceT,
          tool,
          feedrate,
        });
      }
    }
    sweepSegment(data, w, h, env, p0, p1, depth, offX, offY);
  };
}

// ---------------------------------------------------------------------------
// Stamp primitives

/** Flat-bottomed disc (end mill). */
function stampDisc(
  data: Float32Array,
  w: number,
  h: number,
  cx: number,
  cy: number,
  rCell: number,
  depth: number,
): void {
  const x0 = Math.max(0, Math.floor(cx - rCell));
  const x1 = Math.min(w - 1, Math.ceil(cx + rCell));
  const y0 = Math.max(0, Math.floor(cy - rCell));
  const y1 = Math.min(h - 1, Math.ceil(cy + rCell));
  const r2 = rCell * rCell;
  for (let y = y0; y <= y1; y++) {
    const base = y * w;
    for (let x = x0; x <= x1; x++) {
      const dx = x - cx,
        dy = y - cy;
      if (dx * dx + dy * dy <= r2) {
        if (depth < data[base + x]) data[base + x] = depth;
      }
    }
  }
}

/**
 * Hemispherical stamp (ball-nose).
 * At lateral distance d_mm from centre: h = depth + R − √(R²−d²)
 * Produces a rounded trough cross-section.
 */
function stampBallNose(
  data: Float32Array,
  w: number,
  h: number,
  cx: number,
  cy: number,
  R_mm: number,
  depth: number,
): void {
  const Rcell = R_mm * RES;
  const R2 = R_mm * R_mm;
  const x0 = Math.max(0, Math.floor(cx - Rcell));
  const x1 = Math.min(w - 1, Math.ceil(cx + Rcell));
  const y0 = Math.max(0, Math.floor(cy - Rcell));
  const y1 = Math.min(h - 1, Math.ceil(cy + Rcell));
  for (let y = y0; y <= y1; y++) {
    const base = y * w;
    for (let x = x0; x <= x1; x++) {
      const dxMM = (x - cx) / RES;
      const dyMM = (y - cy) / RES;
      const d2 = dxMM * dxMM + dyMM * dyMM;
      if (d2 > R2) continue;
      const hAt = depth + ballHeight(Math.sqrt(d2), R_mm);
      if (hAt < data[base + x]) data[base + x] = hAt;
    }
  }
}

/**
 * Tapered ball-nose stamp: a ball tip flowing into a widening cone (the
 * CompositeCutter envelope). Same flank law as {@link taperedBallHeight} in
 * {@link ./toolProfile} — written there once, read here — so the preview cannot
 * disagree with the toolpath it is previewing.
 */
function stampTaperedBallNose(
  data: Float32Array,
  w: number,
  h: number,
  cx: number,
  cy: number,
  R_mm: number,
  r_mm: number,
  halfAngleTan: number,
  depth: number,
  stockT: number,
): void {
  const blend = r_mm / Math.sqrt(1 + halfAngleTan * halfAngleTan);
  const dMaxMM = Math.min(R_mm, blend + (stockT - depth) * halfAngleTan);
  const dMaxCell = dMaxMM * RES;
  const dMax2 = dMaxMM * dMaxMM;
  const x0 = Math.max(0, Math.floor(cx - dMaxCell));
  const x1 = Math.min(w - 1, Math.ceil(cx + dMaxCell));
  const y0 = Math.max(0, Math.floor(cy - dMaxCell));
  const y1 = Math.min(h - 1, Math.ceil(cy + dMaxCell));
  for (let y = y0; y <= y1; y++) {
    const base = y * w;
    for (let x = x0; x <= x1; x++) {
      const dxMM = (x - cx) / RES;
      const dyMM = (y - cy) / RES;
      const d2 = dxMM * dxMM + dyMM * dyMM;
      if (d2 > dMax2) continue;
      const hAt = depth + taperedBallHeight(Math.sqrt(d2), R_mm, r_mm, halfAngleTan);
      if (hAt < data[base + x]) data[base + x] = hAt;
    }
  }
}

/**
 * V-cone stamp (V-bit engraving, drill tip).
 * At lateral distance d_mm from centre: h = depth + d_mm / halfAngleTan
 * Produces the characteristic V-groove cross-section; naturally capped at stockT.
 *
 * `maxRMM` (default unbounded, for a V-bit whose sides genuinely are the whole
 * profile) clips the cone at a hard radius — a drill passes its own R here, since
 * past the point a real bit runs a straight cylindrical shank rather than an
 * ever-widening cone, and without the clamp a shallow tip angle on a deep hole
 * flares out to many times the bit's actual diameter (see the drill branch of
 * {@link makeStampFn}).
 */
function stampVCone(
  data: Float32Array,
  w: number,
  h: number,
  cx: number,
  cy: number,
  halfAngleTan: number,
  depth: number,
  stockT: number,
  maxRMM: number = Infinity,
  tipRMM: number = 0,
): void {
  // Maximum lateral reach in mm where the cone still removes material — where it
  // reaches the stock surface, or the caller's hard radius clamp, whichever is
  // tighter.
  const dMaxMM = Math.min(tipRMM + (stockT - depth) * halfAngleTan, maxRMM);
  const dMaxCell = dMaxMM * RES;
  const dMax2 = dMaxMM * dMaxMM;
  const x0 = Math.max(0, Math.floor(cx - dMaxCell));
  const x1 = Math.min(w - 1, Math.ceil(cx + dMaxCell));
  const y0 = Math.max(0, Math.floor(cy - dMaxCell));
  const y1 = Math.min(h - 1, Math.ceil(cy + dMaxCell));
  for (let y = y0; y <= y1; y++) {
    const base = y * w;
    for (let x = x0; x <= x1; x++) {
      const dxMM = (x - cx) / RES;
      const dyMM = (y - cy) / RES;
      const d2 = dxMM * dxMM + dyMM * dyMM;
      if (d2 > dMax2) continue;
      const hAt = depth + coneHeight(Math.sqrt(d2), halfAngleTan, tipRMM);
      if (hAt < data[base + x]) data[base + x] = hAt;
    }
  }
}

// ---------------------------------------------------------------------------
// Walk / sweep helpers

/**
 * How many chords to flatten an arc of `radius` spanning `span` radians into.
 *
 * Sizing this is geometry now, not tooling: the sweep between two points is
 * exact, so the only error left is the sagitta the chord cuts off the true arc,
 * `r(1 - cos(theta/2))`. Hold that under an eighth of a cell and the polygon is
 * inside the grid's own resolution — which is all the old tool-derived step was
 * ever trying to buy, and it no longer gets finer just because the tool is big
 * or the cut is deep.
 */
function arcSteps(radius: number, span: number): number {
  const tol = 1 / (8 * RES);
  if (!(radius > tol)) return 4;
  // theta = 2*acos(1 - tol/r), guarded for the large-tolerance case.
  const c = 1 - tol / radius;
  const theta = c <= -1 ? Math.PI : 2 * Math.acos(c);
  return Math.max(8, Math.ceil(span / theta));
}

/**
 * Sweep a circular arc about `centre` from `from` to `to`, turning `ccw`.
 * Used for arc lead-in/out, whose geometry comes from `leadInGeo` so the groove
 * the preview cuts is the one the program cuts.
 */
function sweepArcPath(
  sweep: SegFn,
  centre: Vec2,
  from: Vec2,
  to: Vec2,
  ccw: boolean,
  depth: number,
): void {
  const r = Math.hypot(from.x - centre.x, from.y - centre.y);
  if (!(r > 1e-9)) return;
  const a0 = Math.atan2(from.y - centre.y, from.x - centre.x);
  const a1 = Math.atan2(to.y - centre.y, to.x - centre.x);
  let span = a1 - a0;
  if (ccw) while (span <= 1e-9) span += 2 * Math.PI;
  else while (span >= -1e-9) span -= 2 * Math.PI;
  const steps = arcSteps(r, Math.abs(span));
  let prev = from;
  for (let i = 1; i <= steps; i++) {
    const a = a0 + (span * i) / steps;
    const next = { x: centre.x + r * Math.cos(a), y: centre.y + r * Math.sin(a) };
    sweep(prev, next, depth);
    prev = next;
  }
}

function sweepPolyline(
  op: CAMOperation,
  _data: Float32Array,
  _gridW: number,
  _gridH: number,
  stockT: number,
  pts: Vec2[],
  closed: boolean,
  sweep: SegFn,
): void {
  if (pts.length < 2) return;
  const n = pts.length;
  const segs = closed ? n : n - 1;
  for (const z of depthPasses(op)) {
    const depth = stockT + z;
    for (let i = 0; i < segs; i++) sweep(pts[i], pts[(i + 1) % n], depth);
  }
}

function sweepCircle(
  op: CAMOperation,
  _data: Float32Array,
  _gridW: number,
  _gridH: number,
  stockT: number,
  cx: number,
  cy: number,
  radius: number,
  sweep: SegFn,
): void {
  if (radius <= 0) return;
  // Segment count is now GEOMETRY, not tool: enough chords that the sagitta they
  // cut off the true arc stays under a fraction of a cell. Nothing about the
  // tool enters it, because the sweep between two points is exact.
  const steps = arcSteps(radius, 2 * Math.PI);
  for (const z of depthPasses(op)) {
    const depth = stockT + z;
    let prev = { x: cx + radius, y: cy };
    for (let i = 1; i <= steps; i++) {
      const a = (i / steps) * 2 * Math.PI;
      const next = { x: cx + radius * Math.cos(a), y: cy + radius * Math.sin(a) };
      sweep(prev, next, depth);
      prev = next;
    }
  }
}

function sweepArc(
  op: CAMOperation,
  _data: Float32Array,
  _gridW: number,
  _gridH: number,
  stockT: number,
  cx: number,
  cy: number,
  radius: number,
  startAngle: number,
  endAngle: number,
  sweep: SegFn,
): void {
  if (radius <= 0) return;
  let span = (((endAngle - startAngle) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
  if (span < 1e-9) span = 2 * Math.PI;
  const steps = arcSteps(radius, span);
  for (const z of depthPasses(op)) {
    const depth = stockT + z;
    let prev = {
      x: cx + radius * Math.cos(startAngle),
      y: cy + radius * Math.sin(startAngle),
    };
    for (let i = 1; i <= steps; i++) {
      const a = startAngle + (i / steps) * span;
      const next = { x: cx + radius * Math.cos(a), y: cy + radius * Math.sin(a) };
      sweep(prev, next, depth);
      prev = next;
    }
  }
}

// ---------------------------------------------------------------------------
// Profile helpers (offset then sweep)

/** The outlines the leads of the profile being drawn keep clear of, as in cam/gcode.ts. */
let leadsClearOf: Vec2[][] = [];

function rasProfilePolygon(
  verts: Vec2[],
  op: CAMOperation,
  _data: Float32Array,
  _gridW: number,
  _gridH: number,
  stockT: number,
  sweep: SegFn,
  /** Finger-jointed edges of the part, kept clear of tabs — as cam/gcode.ts does. */
  tabKeepOut: readonly TabKeepOut[] = [],
): void {
  const loop = tabShare ? tabShare.next++ : -1;
  const toolR = op.diameter / 2;
  // On the line: the drawn line itself, wound CCW exactly as profilePolygon
  // winds it, so tabs land where the program puts them.
  const onLine = op.side === "on";
  const ccw = signedArea(verts) >= 0 ? verts : [...verts].reverse();
  const allowance = onLine ? 0 : finishAllowance(op);
  const cut = roughAndFinish(ccw, op.side === "outside" ? "outside" : "inside", toolR, allowance);
  // A finishing lap over the roughing's own path takes nothing more off.
  const finishing = !onLine && !!op.finishPass && cut.rough !== cut.wall;
  // Mirror the G-code so the preview shows dog-bone corner relief (inside only).
  const dogbone = !onLine && (op.cornerStyle === "dogbone" || op.cornerStyle === "tbone");

  const tabs = op.tabs;
  const tabPlan = planTabs(tabs, op.depth, stockT);
  const tabZOff = tabPlan.floorZ;

  // No leads on the line — the emitter never posts one there.
  const asked = (l: CAMOperation["leadIn"]) => (l?.type ?? "none") !== "none" && (l?.length ?? 2) > 0;
  const leadSide = op.side === "outside" ? ("outside" as const) : ("inside" as const);
  const useLead = !onLine && (asked(op.leadIn) || asked(op.leadOut));

  // Mirror the G-code: dog-bone the wall, then mid-side start only for a lead.
  const prep = (raw: Vec2[]): Vec2[] => {
    const dogboneSide = op.type === "profile" && op.side === "outside" ? "outside" : "inside";
    const db = dogbone
      ? addCornerReliefs(raw, [ccw], toolR, dogboneSide, op.cornerStyle as "dogbone" | "tbone")
      : raw;
    const dir = orientForCut(db, op);
    return useLead ? startAtLongestEdgeMid(dir) : dir;
  };

  /** One lap of the outline at each of `levels`, with its leads. */
  const lap = (path: Vec2[], levels: readonly number[], wall: Vec2[] | null): void => {
    const np = path.length;
    if (np < 2) return;
    const s = path[0];
    const leads = useLead ? fitLeads(path, op, leadsClearOf) : null;
    // Each lead has its own length, and so its own arc: `leadInGeo` owns both, shared
    // with the emitter, so the preview cannot draw another groove than the one cut.
    const geoOf = (l?: { type: string; length: number }) =>
      l && l.type !== "none" && l.length > 0 ? leadInGeo(path, l.length, leadSide) : null;
    const inGeo = geoOf(leads?.in);
    const outGeo = geoOf(leads?.out);
    let segs: ReturnType<typeof splitPathForTabs> | null = null;
    if (tabPlan.active && levels.some((z) => z < tabZOff)) {
      const lens = pathLengths(path);
      const own = lapTabRegions(path, wall, tabs!, tabPlan.bySpacing, tabKeepOut, op.diameter);
      segs = splitPathForTabs(path, lens, tabShare ? shareTabs(tabShare, loop, path, lens, own) : own);
    }

    for (const z of levels) {
      const depth = stockT + z;
      const riding = segs && z < tabZOff ? segs : null;
      // A lap that starts on a tab is entered, and left, at the tab's top.
      const leadDepth = riding?.[0]?.isTab ? stockT + tabZOff : depth;

      // An ARC lead swings out along the NORMAL and genuinely cuts outside the contour;
      // a LINEAR one runs back along the tangent, on it.
      if (inGeo && leads) {
        const { type, length } = leads.in;
        if (type === "arc") {
          const c = { x: s.x + inGeo.nx * length, y: s.y + inGeo.ny * length };
          sweepArcPath(sweep, c, inGeo.arcStart, s, inGeo.ccw, leadDepth);
        } else sweep({ x: s.x - inGeo.tx * length, y: s.y - inGeo.ty * length }, s, leadDepth);
      }

      if (riding) {
        for (const seg of riding) sweep(seg.p0, seg.p1, seg.isTab ? stockT + tabZOff : depth);
      } else {
        for (let i = 0; i < np; i++) sweep(path[i], path[(i + 1) % np], depth);
      }

      if (outGeo && leads) {
        const { type, length } = leads.out;
        if (type === "arc") {
          const c = { x: s.x + outGeo.enx * length, y: s.y + outGeo.eny * length };
          sweepArcPath(sweep, c, s, outGeo.arcOut, outGeo.ccw, leadDepth);
        } else sweep(s, { x: s.x + outGeo.etx * length, y: s.y + outGeo.ety * length }, leadDepth);
      }
    }
    // The tabs cut off on a last lap (TabDef.removePass): what the program
    // leaves is the whole outline at full depth, however it slices the tabs to
    // get there. Showing the tabs still standing would tell the user the part
    // is held when it is about to come free.
    if (tabPlan.cutOff) {
      const floor = stockT + op.depth;
      for (let i = 0; i < np; i++) sweep(path[i], path[(i + 1) % np], floor);
    }
  };

  const walls = (onLine ? [ccw] : cut.wall).map(prep);
  if (finishing) {
    const rough = cut.rough.map(prep);
    rough.forEach((path, i) => {
      lap(path, depthPasses(op), walls.length === rough.length ? walls[i] : null);
    });
  }
  for (const path of walls) lap(path, finishing ? [op.depth] : depthPasses(op), null);
}

function rasProfileCircle(
  cx: number,
  cy: number,
  r: number,
  op: CAMOperation,
  data: Float32Array,
  gridW: number,
  gridH: number,
  stockT: number,
  sweep: SegFn,
): void {
  const toolR = op.diameter / 2;
  const cutR = op.side === "on" ? r : op.side === "outside" ? r + toolR : r - toolR;
  if (op.side === "inside" ? !roundHoleFits(r, toolR) : cutR <= 0) return;
  // A tab needs the tool to ride up over specific arc-length spans, which
  // sweepCircle's single full-turn arc has no way to express — it never
  // consulted op.tabs at all, so a tabbed circle previewed (and cut) as fully
  // free every time. rasProfilePolygon already gets this right for every other
  // shape; tessellate and reuse it rather than re-deriving tab bridging here.
  if (op.tabs?.enabled) {
    rasProfilePolygon(circleOutline(cx, cy, r, op.side, toolR), op, data, gridW, gridH, stockT, sweep);
  // Leads too, as in the program.
  if (op.tabs?.enabled || hasLead(op)) {
    const steps = arcSteps(r, 2 * Math.PI);
    const verts = Array.from({ length: steps }, (_, i) => {
      const a = (i / steps) * 2 * Math.PI;
      return { x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) };
    });
    rasProfilePolygon(verts, op, data, gridW, gridH, stockT, sweep);
    return;
  }
  sweepCircle(op, data, gridW, gridH, stockT, cx, cy, cutR, sweep);
  // Roughing keeps the allowance off the wall, so outside a part it cuts that much farther
  // out than the finishing lap does.
  if (op.finishPass && op.side === "outside")
    sweepCircle(op, data, gridW, gridH, stockT, cx, cy, cutR + finishAllowance(op), sweep);
}

function rasPocketPolygon(
  verts: Vec2[],
  islands: Vec2[][],
  op: CAMOperation,
  _data: Float32Array,
  _gridW: number,
  _gridH: number,
  stockT: number,
  sweep: SegFn,
): void {
  const toolR = op.diameter / 2;
  const stepover = stepoverMM(op);

  // Rest machining takes only what a bigger tool left, so the preview has to
  // remove only that. Without this the simulation showed the whole pocket
  // coming off while the program cut four corners — a preview that disagrees
  // with the program is worse than no preview, because it is believed.
  //
  // `restCentreRegions` already returns where the tool CENTRE may go, which is
  // exactly what `insets` is below, so it substitutes for the inset directly.
  const restD = op.restToolDiameter ?? 0;
  const restRegions =
    restD > op.diameter
      ? restCentreRegions(verts, islands, restD / 2, toolR, finishAllowance(op))
      : null;

  // The program cuts the parts exactly as wide as the bit down their centre line
  // (gcode.ts, `pocketPolygon`), and so does the preview.
  if (restD > 0 && !restRegions) return;
  const { body, slots } = pocketParts(verts, islands, toolR);
  const along = slotMoves(
    restRegions ? restSlots(verts, islands, restD / 2, toolR, finishAllowance(op)) : slots,
  );
  for (const z of depthPasses(op)) {
    const depth = stockT + z;
    for (const { loop, closed } of along) {
      const n = loop.length;
      const segs = closed === false ? n - 1 : n;
      for (let i = 0; i < segs; i++) sweep(loop[i], loop[(i + 1) % n], depth);
    }
  }
  if (along.length > 0 && wantsWallLap(op))
    for (const lap of slotLaps(verts, islands, op))
      for (let i = 0; i < lap.length; i++)
        sweep(lap[i], lap[(i + 1) % lap.length], stockT + op.depth);
  if (!body) return;

  const insets = restRegions ? restRegions.map((r) => r.outer) : offsetPolygon(verts, -toolR);
  const islandKeepouts = restRegions
    ? restRegions.flatMap((r) => r.holes) // already in centre space — no growing
    : islands.flatMap((isl) => {
        const pts = signedArea(isl) >= 0 ? isl : [...isl].reverse();
        const expanded = offsetPolygon(pts, toolR);
        return expanded.length > 0 ? expanded : [pts];
      });
  // Where the tool CENTRE may actually go: the inset LESS the island keepouts.
  //
  // Deriving that once is what keeps the preview honest. Letting the scanline
  // handle islands and then sweeping walls unconditionally does not: when the
  // islands swallow the inset there is no machinable centre at all, and the
  // program says so ("pocket too small for ⌀Nmm tool — skipped"), but the wall
  // sweeps still ran — the inset wall, and a band along every island keepout
  // reaching from the island edge out to island+2R. Pocketing 40mm text with a
  // 6mm cutter previewed 1417mm² of material the machine never touches, cut
  // INTO the islands the program leaves standing, and spilled outside the
  // glyphs entirely. A preview that disagrees with the program is worse than no
  // preview, because it is believed — the same reason the rest-machining case
  // above exists.
  const centre = islandKeepouts.length > 0 ? subtractPolygonSets(insets, islandKeepouts) : insets;
  for (const region of groupContoursIntoRegions(centre)) {
    if (region.outer.length < 2) continue;
    const rows =
      region.holes.length > 0
        ? rasterRowsWithIslands(region.outer, region.holes, stepover)
        : rasterRows(region.outer, stepover);
    for (const z of depthPasses(op)) {
      const depth = stockT + z;
      for (const row of rows)
        for (let i = 0; i + 1 < row.length; i += 2) sweep(row[i], row[i + 1], depth);
      // Finish pass along the walls of the machinable area — its own outer
      // boundary and the island walls it actually has, with dog-bone relief when
      // set, matching the G-code's wall lap. Interior clearing rows stay plain.
      const wall = relieveWall(region.outer, insets, verts, op);
      for (const ring of [wall, ...region.holes]) {
        const n = ring.length;
        for (let i = 0; i < n; i++) sweep(ring[i], ring[(i + 1) % n], depth);
      }
    }
  }
}

function rasPocketCircle(
  cx: number,
  cy: number,
  r: number,
  islands: Vec2[][],
  op: CAMOperation,
  data: Float32Array,
  gridW: number,
  gridH: number,
  stockT: number,
  sweep: SegFn,
): void {
  const toolR = op.diameter / 2;
  // Same rule the emitter applies: a round tool that fits a round pocket sweeps
  // all of it, so a rest pass over one removes nothing and must preview as
  // removing nothing. (Islands put corners back, so those fall through.)
  const restD = op.restToolDiameter ?? 0;
  if (restD > op.diameter && islands.length === 0 && roundHoleFits(r, restD / 2)) return;
  if (restD > op.diameter && islands.length === 0 && restD / 2 < r) return;
  if (islands.length > 0) {
    const nSegs = circleSegments(r);
    const verts: Vec2[] = Array.from({ length: nSegs }, (_, i) => {
      const a = (i / nSegs) * 2 * Math.PI;
      return { x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) };
    });
    rasPocketPolygon(verts, islands, op, data, gridW, gridH, stockT, sweep);
    return;
  }
  if (!roundHoleFits(r, toolR)) return;
  // The wall, as the arc the program cuts. The polygon below is a few microns inside the
  // circle, and in a hole hardly wider than the bit there is no room for it at all.
  sweepCircle(op, data, gridW, gridH, stockT, cx, cy, r - toolR, sweep);
  // Hand rasPocketPolygon the DRAWN boundary (radius r), same as every other
  // caller (RectEntity/PolylineEntity corners, region outers) — it does its own
  // -toolR inset below. Building this circle pre-inset at `r - toolR` (as this
  // branch used to) fed an already-inset boundary into a function that insets
  // again, landing the previewed cut a tool radius short of the true one on
  // every side — a circle whose DIAMETER reads a full tool diameter smaller
  // than what the program actually cuts. Found on a circle sized to be tangent
  // to its own square stock: the preview visibly missed the edges the tool
  // really reaches.
  const nSegs = circleSegments(r);
  const verts: Vec2[] = Array.from({ length: nSegs }, (_, i) => {
    const a = (i / nSegs) * 2 * Math.PI;
    return { x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) };
  });
  rasPocketPolygon(verts, [], op, data, gridW, gridH, stockT, sweep);
}
