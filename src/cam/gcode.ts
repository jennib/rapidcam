import { getImageGrid } from "../core/imageManager";
import type { Vec2 } from "../core/vec2";
import { circleSegments } from "../core/geom";
import { type CADDocument, headOf, resolveOrigin, stockBox, stockFootprint } from "../model/document";
import {
  ArcEntity,
  BezierEntity,
  CircleEntity,
  EllipseEntity,
  type Entity,
  LineEntity,
  PolyBezierEntity,
  PolylineEntity,
  RasterImageEntity,
  RectEntity,
  TextEntity,
} from "../model/entities";
import { cutsCCW, fitLeads, hasLead, LEAD_SHORTENED, leadNeighbours, orientForCut } from "./leads";
import { addCornerReliefs } from "./dogbone";
import { grooveOverlapRatio, grooveWidth, OVERLAP_WARN_RATIO, reliefSpacing } from "./halftone";
import { areaIsHidden, islandEntityMap, machinableEntityMap } from "./machinable";
import { type ClampLift, inflateFixtures, planClampLift } from "./fixtureLift";
import { emittedFixtures } from "./fixtures";
import { parseMoves } from "./moveStream";
import { leadInGeo, offsetPolygon, signedArea, startAtLongestEdgeMid } from "./offset";
import { levelDepthEps, makeRasterXf, rasterFieldHighest, xfPoint } from "./rasterEngrave";
import { STEEP_PASS_LABEL } from "./camTerms";
import { reliefEncodingFor, reliefToolSupported } from "./reliefEncoding";
import { clipReliefField } from "./reliefBoundary";
import { reliefFinishContact } from "./reliefContact";
import { reliefCardFormulaSeconds } from "./reliefEstimate";
import { reliefImageIds } from "./reliefOps";
import { cuspReadout, FINISH_STEPOVER_FRACTION } from "./scallop";
import { steepSplit } from "./steep";
import { textToContours } from "./textOutlines";
import { toolContactField, toolTipField } from "./toolProfile";
import {
  type CAMOperation,
  type CAMOpType,
  type CoolantMode,
  chamferDepth,
  chamferSharpSequence,
  DEFAULTS,
  isKnownOpType,
  resolveOpTool,
  stepoverMM,
  startDepthOf,
} from "./types";

import { adaptiveClear } from "./adaptive";
import { fitArcs } from "./arcfit";
import {
  type ClearingMove,
  clearCentreRegion,
  contourParallelClear,
  cuttableRegion,
  pocketParts,
  slotMoves,
  roundHoleFits,
  shortestRampFor,
} from "./clearing";
import { facePlan, faceRegionPlan, type Rect, regionFacePasses, regionFaceSpan } from "./facing";
import { inlayMarginForOp, inlayParamsForOp, inlayRegions } from "./inlay";
import { generateLaserGCode } from "./lasergcode";
import { BLADE_LOADED, type BladeState, dragKnifeGcode, dragKnifeOffset } from "./dragKnife";
import { holesOf, threadGcode } from "./threadOp";
import { generateTuftGCode } from "./tuftgcode";
import { opLinePaths } from "./linePaths";
import { clipLaps, pocketLaps, wantsWallLap } from "./pocketLap";
import { circleOutline, finishLeavesRough, NO_ROOM_FOR_ALLOWANCE, roughAndFinish } from "./profileOffset";
import { openSideSign, profileOpenLinePaths } from "./openOffset";
import type { TuftMachine } from "./tufting/tuftMachine";
import { chainLinesIntoPolygons, chainOpenCurvesIntoLoops, collectClosedLoops } from "./loops";
import { expandOpPatternTargets } from "./patternExpand";
import { checkPatternExport, orderPatternOps } from "./patternPlan";
import { rasterRows, rasterRowsWithIslands, rowLink } from "./pocket";
import { drillBottom, drillPastDepth } from "./drillTip";
import {
  addAll,
  depthPasses,
  keepCommentsOnOneLine,
  n,
  type PostProcessor,
  toAsciiGcode,
  X,
  Y,
  Z,
} from "./postprocessors/base";
import { Grbl } from "./postprocessors/grbl";
import { DEFAULT_MILL_POST } from "./postprocessors/controllers";
import { LinuxCNC } from "./postprocessors/linuxcnc";
import { Smoothieware } from "./postprocessors/smoothie";
import { resolveRegion } from "./regions";
import {
  reliefMaxRemaining,
  reliefRest,
  reliefStockFloor,
  restArea,
  restCentreRegions,
  restRegions,
  restSlots,
} from "./rest";
import { finishAllowance } from "./finishAllowance";
import { jointKeepOut, outlineKeepOut } from "./jointTabs";
import {
  pathLengths,
  lapTabRegions,
  newTabShare,
  shareTabs,
  type TabShare,
  planTabs,
  type PathSegment,
  splitPathForTabs,
  tabSliceLevels,
  type TabKeepOut,
  type TabRegion,
} from "./tabs";
import { type LapPiece, type StockRect, stockEdgeRuns } from "./stockEdgeSkip";
import { estimateGCodeTime, insertTimeEstimateComment, type MachineMotion } from "./timeEstimate";
import { orderDrillPoints, orderEntitiesByProximity } from "./traverseOptimize";
import {
  type CarveRegion,
  groupContoursIntoRegions,
  type VCarvePass,
  vcarveParamsForOp,
  vcarveRegion,
} from "./vcarve";

/**
 * The mill post for an id. An unknown id gets GRBL's, the dialect every controller
 * here can run (see `DEFAULT_MILL_POST`), not LinuxCNC's, whose curve splines stop a
 * GRBL controller.
 */
export function getPostProcessor(name: string): PostProcessor {
  switch (name) {
    case "linuxcnc":
      return new LinuxCNC();
    case "smoothie":
      return new Smoothieware();
    default:
      return new Grbl();
  }
}

// --- profile -----------------------------------------------------------------

/** Compute normalised entry/exit tangent and optional lead geometry for a closed path. */
// Lives in its own module so the pre-flight and the nester can read it without
// pulling in the whole post; re-exported for existing importers.
export { finishAllowance } from "./finishAllowance";

let tabShare: TabShare | null = null;

/**
 * Set while posting an outside profile with "Skip edges on the stock edge" on:
 * the stock rectangle in canvas coordinates, and whether any lap actually had a
 * stretch skipped, for the note the op carries. Module state for the same
 * reason as {@link tabShare}: the profile emitters are reached from a dozen
 * geometry walks that know nothing about the document.
 */
let stockEdgeSkip: { rect: StockRect; skipped: boolean } | null = null;

/**
 * Set while posting a profile: the outlines its leads must not reach into
 * (cam/leads.ts), and whether a lead was cut short for want of room.
 */
let leadRoom: { neighbours: Vec2[][]; shortened: boolean } | null = null;

/**
 * Posted (after `; NOTE: "<op name>": `) when "Skip edges on the stock edge" is
 * on but no lap of the op ran along the stock edge, so nothing was skipped.
 * Pre-flight reads it back by this exact text, so it is one constant.
 */
export const STOCK_EDGE_NOTHING_NOTE =
  "Skip edges on the stock edge is on, but no side of this shape lies on the stock edge, so every side is cut";

function profilePolygon(
  verts: Vec2[],
  op: CAMOperation,
  ox: number,
  oy: number,
  zOff: number,
  stockThickness: number,
  /** Finger-jointed edges of the part, kept clear of tabs (cam/jointTabs.ts). */
  tabKeepOut: readonly TabKeepOut[] = [],
): string[] {
  // Which loop of the op this is, for sharing tabs with its neighbours.
  const loopIdx = tabShare ? tabShare.next++ : -1;
  const toolR = op.diameter / 2;
  // Normalise winding to CCW so "outside" (+toolR) always expands and "inside"
  // (-toolR) always shrinks, regardless of how the source geometry was wound.
  const ccw = signedArea(verts) >= 0 ? verts : [...verts].reverse();
  // On the line: the tool centre IS the drawn line — no offset, so no wall for a
  // finishing lap to clean and no side for a lead to come in from.
  const onLine = op.side === "on";

  // Roughing leaves `allowance` of stock on the wall; the finishing lap then cuts
  // at the true offset to remove it. With no allowance the finish lap coincides
  // with roughing — a spring pass.
  const allowance = onLine ? 0 : finishAllowance(op);
  const cut = onLine ? null : roughAndFinish(ccw, op.side === "inside" ? "inside" : "outside", toolR, allowance);
  const roughPaths = cut ? cut.rough : [ccw];
  if (roughPaths.length === 0) return [];
  const finishPaths = op.finishPass && cut ? cut.wall : [];

  const tabs = op.tabs;
  const tabPlan = planTabs(tabs, op.depth, stockThickness);
  const tabsBySpacing = tabPlan.bySpacing;
  const hasTabs = tabPlan.active;
  const tabZOff = tabPlan.floorZ;
  // A last lap cuts the tabs off (TabDef.removePass), sliced so that no cut
  // into a tab is deeper than the step-down. One slice means the lap runs
  // straight through every tab, which is the whole lap as one cutting run.
  const cutTabsOff = tabPlan.cutOff;
  const tabSlices = cutTabsOff ? tabSliceLevels(tabZOff, op.depth, op.stepdown) : [];
  const tabsCutThrough = tabSlices.length === 1;

  // No leads on the line. Stated on the TYPES, not just on `useLead`: the
  // helical entry below reads `liType` too, and a stored arc lead-in kept it
  // plunging straight down on an op that posts no lead at all.
  const useLead =
    !onLine && ((op.leadIn?.type ?? "none") !== "none" || (op.leadOut?.type ?? "none") !== "none");
  // Only read when `useLead`, which "on" never is.
  const leadSide = op.side === "inside" ? "inside" : "outside";

  const lines: string[] = cut?.tight ? [NO_ROOM_FOR_ALLOWANCE] : [];

  // Arc-fit an open run of points starting at the current tool position
  // (pts[0]). Curved runs post as smooth G2/G3; straight runs fit to all lines
  // → identical output. I/J are the centre offset from each move's start point.
  // `first` carries the pending feed word across runs; returns it updated.
  const emitRun = (pts: Vec2[], first: boolean): boolean => {
    let cur = pts[0];
    for (const mv of fitArcs(pts)) {
      const f = first ? ` F${n(op.feedrate)}` : "";
      if (mv.kind === "line") {
        lines.push(`G1 X${X(mv.to.x, ox)} Y${Y(mv.to.y, oy)}${f}`);
      } else {
        const cmd = mv.cw ? "G2" : "G3";
        lines.push(
          `${cmd} X${X(mv.to.x, ox)} Y${Y(mv.to.y, oy)} I${n(mv.cx - cur.x)} J${n(mv.cy - cur.y)}${f}`,
        );
      }
      cur = mv.to;
      first = false;
    }
    return first;
  };

  // Every pass over a lap rides over the same tabs, so they are found once.
  const ownTabs = new Map<Vec2[], TabRegion[]>();
  const ownTabRegions = (path: Vec2[]): TabRegion[] => {
    const at = roughLaps.indexOf(path);
    const offWall = at >= 0 && cut && cut.rough !== cut.wall && cut.wall.length === roughLaps.length;
    const wall = offWall ? prep(cut.wall[at]) : null;
    return lapTabRegions(path, wall, tabs!, tabsBySpacing, tabKeepOut, op.diameter);
  };

  // The tab spans a lap rides over: its own, placed along it, plus (on the
  // second posting) the ones its neighbours left within a cutter of it.
  const tabRegionsFor = (path: Vec2[]): TabRegion[] => {
    let regions = ownTabs.get(path);
    if (!regions) {
      regions = ownTabRegions(path);
      ownTabs.set(path, regions);
    }
    if (!tabShare || loopIdx < 0) return regions;
    return shareTabs(tabShare, loopIdx, path, pathLengths(path), regions);
  };

  // Walk split segments from the current tool position at `startZ`, arc-fitting
  // each maximal run of material-cutting (non-tab) segments so curved profiles
  // stay smooth between tabs; tab bridges ride up to tabZOff and stay straight
  // G1 lines (they're short by design).
  //
  // It does NOT drop back to `z` when the lap ends. It used to (a `settle`
  // step), and the only time that step ever did anything was a lap that ended
  // still riding a tab — so it plunged the cutter to full depth on top of the
  // tab at the lap's start point, the one place every other pass had left it
  // standing. A lead-out after such a lap runs at tab height instead.
  //
  // `cutTabs` is the tab-removal lap: instead of riding over a tab it cuts the
  // tab away, slice by slice (`tabSlices`), going back and forth along the
  // tab's span and stepping down at each end. Every step-down happens where
  // the cutter already stands in cleared kerf: the ends of a tab span are where
  // every earlier lap was still at full depth. An even number of slices leaves
  // the cutter back at the near end, so it crosses once more, at full depth, in
  // the slot it has just cut, before the lap goes on.
  const walkSegs = (
    segs: readonly PathSegment[],
    z: number,
    startZ: number,
    firstIn: boolean,
    cutTabs = false,
  ): void => {
    let currentZ = startZ;
    let first = firstIn;
    let i = 0;
    // Tabs no taller than one step-down are cut as part of the lap's own run.
    const straightThrough = cutTabs && tabsCutThrough;
    while (i < segs.length) {
      if (segs[i].isTab && cutTabs && !straightThrough) {
        const span: Vec2[] = [segs[i].p0];
        while (i < segs.length && segs[i].isTab) {
          span.push(segs[i].p1);
          i++;
        }
        const cross = (pts: readonly Vec2[]): void => {
          for (let k = 1; k < pts.length; k++) {
            const feedStr = first ? ` F${n(op.feedrate)}` : "";
            lines.push(`G1 X${X(pts[k].x, ox)} Y${Y(pts[k].y, oy)}${feedStr}`);
            first = false;
          }
        };
        const back = [...span].reverse();
        let atFarEnd = false;
        for (const lz of tabSlices) {
          if (currentZ !== lz) {
            lines.push(`G1 Z${Z(lz, zOff)} F${n(op.plungeRate)}`);
            currentZ = lz;
            first = true; // the Z move left plungeRate modal
          }
          cross(atFarEnd ? back : span);
          atFarEnd = !atFarEnd;
        }
        if (!atFarEnd) cross(span);
        continue;
      }
      if (segs[i].isTab && !straightThrough) {
        if (currentZ !== tabZOff) {
          lines.push(`G1 Z${Z(tabZOff, zOff)} F${n(op.plungeRate)}`);
          currentZ = tabZOff;
          // The lift left plungeRate as the modal feed — the next lateral
          // cut must re-issue the cutting feed or the whole rest of the lap
          // silently runs at plunge speed.
          first = true;
        }
        const feedStr = first ? ` F${n(op.feedrate)}` : "";
        lines.push(`G1 X${X(segs[i].p1.x, ox)} Y${Y(segs[i].p1.y, oy)}${feedStr}`);
        first = false;
        i++;
      } else {
        const runPts: Vec2[] = [segs[i].p0];
        while (i < segs.length && (!segs[i].isTab || straightThrough)) {
          runPts.push(segs[i].p1);
          i++;
        }
        if (currentZ !== z) {
          lines.push(`G1 Z${Z(z, zOff)} F${n(op.plungeRate)}`);
          currentZ = z;
          first = true; // same: restore the cutting feed after the descent
        }
        first = emitRun(runPts, first);
      }
    }
  };

  // A lap with stretches in air beside the stock (see cam/stockEdgeSkip.ts): each
  // run starts with the cutter just clear of the board, so it plunges there,
  // straight down in air: no lead, no ramp, no helix, which exist to spare a
  // cutter entering material. Every run lifts and re-enters on its own.
  const traceRuns = (
    runs: LapPiece[][],
    z: number,
    useTabsThisPass: boolean,
    cutTabs = false,
  ): void => {
    for (const run of runs) {
      const s = run[0].p0;
      const zIn = useTabsThisPass && run[0].isTab ? tabZOff : z;
      lines.push(`G0 Z${Z(op.safeZ, zOff)}`);
      lines.push(`G0 X${X(s.x, ox)} Y${Y(s.y, oy)}`);
      addAll(lines, approachStart(op, zOff));
      lines.push(`G1 Z${Z(zIn, zOff)} F${n(op.plungeRate)}`);
      walkSegs(run, z, zIn, true, cutTabs);
    }
  };

  // Trace one closed lap of `path` at depth `z` (approach/entry, body with
  // optional tabs, lead-out). `zFrom` is the depth the previous pass left the
  // floor at, and the height this one has to lose; null means "just plunge".
  //
  // `cutTabs` makes this the tab-removal lap (see `walkSegs`): a full-depth lap
  // entered like a finishing lap, by a plunge into the kerf already cut.
  const tracePass = (
    path: Vec2[],
    z: number,
    zFrom: number | null,
    offset: number,
    cutTabs = false,
  ): void => {
    const useTabsThisPass = hasTabs && z < tabZOff;
    if (stockEdgeSkip && op.side === "outside") {
      const runs = stockEdgeRuns(
        path,
        stockEdgeSkip.rect,
        toolR,
        offset,
        useTabsThisPass ? tabRegionsFor(path) : [],
        op.diameter,
      );
      if (runs) {
        stockEdgeSkip.skipped = true;
        traceRuns(runs, z, useTabsThisPass, cutTabs);
        return;
      }
    }
    const s = path[0];
    const segs = useTabsThisPass
      ? splitPathForTabs(path, pathLengths(path), tabRegionsFor(path))
      : null;
    // A removal lap with tabs no taller than one step-down cuts straight through
    // them: it is the plain closed lap, posted exactly as an untabbed one is.
    const plainLap = !segs || (cutTabs && tabsCutThrough);
    // A lap that STARTS on a tab goes in at the tab's top, not at its own depth.
    // It used to plunge to `z` and only then lift over the tab, so every pass
    // below the tab top bored a cutter-sized hole down through the tab at the
    // lap's first point — the one place a tab was never left. A removal lap
    // that starts there slices that tab like any other. (A straight-through
    // removal lap's tab is no taller than a step-down, so plunging through it
    // is no deeper a cut than any pass makes.)
    const zEnter = !plainLap && segs?.[0]?.isTab ? tabZOff : z;
    const leads = useLead ? fitLeads(path, op, leadRoom?.neighbours ?? []) : null;
    if (leads?.shortened && leadRoom) leadRoom.shortened = true;
    const { type: liType, length: liLen } = leads?.in ?? { type: "none", length: 0 };
    const { type: loType, length: loLen } = leads?.out ?? { type: "none", length: 0 };
    const geo = leads ? leadInGeo(path, Math.max(liLen, loLen), leadSide) : null;

    // A closed lap is entered by ramping down the contour itself, up to the
    // lap's start, which spreads the descent along the cut instead of driving
    // the tool in axially. Two cases keep the plunge: an ARC lead-in (the lead IS
    // the entry, and it starts OFF the contour, so a ramp along the contour would
    // cut before the lead did), and the finishing lap (`zFrom` null), whose
    // plunge lands in the rough kerf rather than solid stock.
    //
    // A LINEAR lead is not one of them, though it used to be. It runs back along
    // the entry tangent with no normal offset, so it lies ON the contour — it is
    // the last `liLen` of the lap, cut first, and nothing can cut ahead of it.
    // Excluding it bought nothing and cost the ramp: picking "Linear" on a −6mm
    // profile at 2mm stepdown turned the ramp into three full-width axial
    // plunges, each at the point where the cutter is tangent to the finished
    // wall. Linear now means "None, started mid-side", which is what it has
    // always actually been.
    //
    // With tabs, the ramp stops at the tab tops: it can run over spans that have
    // to stay standing, so descending to `z` here would machine tabs away. The
    // tab-aware body below then takes the remaining depth between them.
    const entryFloor = useTabsThisPass ? Math.max(z, tabZOff) : z;
    const ramp =
      zFrom !== null && liType !== "arc" && path.length >= 3
        ? rampAlongLoop(path, zFrom, entryFloor, op, ox, oy, zOff)
        : null;
    let reachedZ = zEnter;
    // Whether the entry left the CUTTING feed modal for the body. The ramp does
    // not: a steep one runs slower than the cut (see `rampFeed`), so the lap
    // states its own feed.
    let feedIsModal = false;

    if (ramp) {
      addAll(lines, ramp);
      reachedZ = entryFloor;
    } else if (liType === "none" || !geo) {
      lines.push(`G0 Z${Z(op.safeZ, zOff)}`);
      lines.push(`G0 X${X(s.x, ox)} Y${Y(s.y, oy)}`);
      addAll(lines, approachStart(op, zOff));
      lines.push(`G1 Z${Z(zEnter, zOff)} F${n(op.plungeRate)}`);
    } else if (liType === "linear") {
      const { tx, ty } = geo;
      const lx = s.x - tx * liLen,
        ly = s.y - ty * liLen;
      lines.push(`G0 Z${Z(op.safeZ, zOff)}`);
      lines.push(`G0 X${X(lx, ox)} Y${Y(ly, oy)}`);
      addAll(lines, approachStart(op, zOff));
      lines.push(`G1 Z${Z(zEnter, zOff)} F${n(op.plungeRate)}`);
      lines.push(`G1 X${X(s.x, ox)} Y${Y(s.y, oy)} F${n(op.feedrate)}`);
      feedIsModal = true;
    } else {
      // arc
      const { arcStart, arcCmd, tx, ty } = leadInGeo(path, liLen, leadSide)!;
      lines.push(`G0 Z${Z(op.safeZ, zOff)}`);
      lines.push(`G0 X${X(arcStart.x, ox)} Y${Y(arcStart.y, oy)}`);
      addAll(lines, approachStart(op, zOff));
      lines.push(`G1 Z${Z(zEnter, zOff)} F${n(op.plungeRate)}`);
      lines.push(
        `${arcCmd} X${X(s.x, ox)} Y${Y(s.y, oy)} I${n(tx * liLen)} J${n(ty * liLen)} F${n(op.feedrate)}`,
      );
      feedIsModal = true;
    }

    if (plainLap) {
      // Arc-fit the whole closed lap.
      emitRun([...path, s], !feedIsModal);
    } else {
      walkSegs(segs!, z, reachedZ, !feedIsModal, cutTabs);
    }

    if (loType === "linear" && geo) {
      const { etx, ety } = geo;
      lines.push(`G1 X${X(s.x + etx * loLen, ox)} Y${Y(s.y + ety * loLen, oy)}`);
    } else if (loType === "arc" && geo) {
      const loGeo = leadInGeo(path, loLen, leadSide)!;
      lines.push(
        `${loGeo.arcCmd} X${X(loGeo.arcOut.x, ox)} Y${Y(loGeo.arcOut.y, oy)} I${n(loGeo.enx * loLen)} J${n(loGeo.eny * loLen)}`,
      );
    }
  };

  // Anchor the lead/plunge mid-edge only when a lead is used (otherwise leave the
  // profiles optionally get dog-bone corner relief first (a female feature that
  // must seat a square part); outside profiles optionally get it for tabs.
  // A corner relief is a notch cut into one side of a corner; on the line there
  // is no side, and the notch would land in the part.
  const dogbone = !onLine && (op.cornerStyle === "dogbone" || op.cornerStyle === "tbone");
  const dogboneSide = op.type === "profile" && op.side === "outside" ? "outside" : "inside";
  const prep = (raw: Vec2[]): Vec2[] => {
    const db = dogbone
      ? addCornerReliefs(raw, [ccw], toolR, dogboneSide, op.cornerStyle as "dogbone" | "tbone")
      : raw;
    const dir = orientForCut(db, op);
    return useLead ? startAtLongestEdgeMid(dir) : dir;
  };

  const roughLaps = roughPaths.map(prep);
  for (const path of roughLaps) {
    if (path.length < 2) continue;
    // Where the tool starts from, and what every helix/ramp entry measures its
    // descent against. `startDepthOf` makes that the START DEPTH rather than the
    // surface: entering from Z0 into a pocket floor at −3 would spiral the tool
    // through 3mm of air, and — worse than the wasted time — size the entry for
    // a 3mm-longer descent than the material actually needs.
    let prevZ = startDepthOf(op);
    for (const z of depthPasses(op)) {
      tracePass(path, z, prevZ, toolR + allowance);
      prevZ = z;
    }
  }
  // Finishing lap at the true wall, full depth (its centre sits in the rough
  // kerf, so the plunge enters cleared stock — no helix needed, hence null).
  // With the tabs to be cut off, it is the lap that cuts them.
  for (const rawPath of finishPaths) {
    if (rawPath.length < 2) continue;
    tracePass(prep(rawPath), op.depth, null, toolR, cutTabsOff);
  }
  // No finishing lap to do it: one more lap down the rough kerf, entered the
  // same way, cuts the tabs off — a spring pass that does not lift.
  if (cutTabsOff && finishPaths.length === 0) {
    for (const path of roughLaps) {
      if (path.length < 2) continue;
      tracePass(path, op.depth, null, toolR + allowance, true);
    }
  }

  lines.push(`G0 Z${Z(op.safeZ, zOff)}`);
  return lines;
}

// --- pocket ------------------------------------------------------------------

/** Ramp-entry geometry: descend at this angle off horizontal (gentle on the cutter). */
const RAMP_ANGLE_DEG = 3;
/** Relief-roughing entry ramp angle — steeper than a pocket helix (the descent is
 *  only one stepdown), but still spreads the plunge load along the cut instead of
 *  dropping straight in. */
const ROUGH_RAMP_DEG = 20;

/**
 * The plunge ramp angle (degrees off horizontal) for an op: the user's
 * `rampAngle` override when set, else the context default. Clamped to a sane
 * range so a stray value can't make the ramp vertical (loads the tip) or
 * near-flat (a mile-long entry).
 */
function rampAngleDeg(op: CAMOperation, fallback: number): number {
  const a = op.rampAngle;
  if (a === undefined || !Number.isFinite(a)) return fallback;
  return Math.max(0.5, Math.min(45, a));
}
/** Rapid down to this clearance (mm) above the previous cut level before feeding. */
const RAMP_CLEAR = 0.5;

/**
 * Rapid down to just above the op's start depth, so a plunge that begins below
 * the surface spends its (slow) plunge feedrate on material rather than on air a
 * previous operation already cleared.
 *
 * Emits NOTHING at the surface. That is deliberate: an unconditional hop would
 * add a redundant `G0 Z0.5` to every plunge in every program this app has ever
 * posted, for no gain. The helical entries don't need this — they already rapid
 * to `prevZ + RAMP_CLEAR`, and `prevZ` is the start depth.
 */
function approachStart(op: CAMOperation, zOff: number): string[] {
  const s = startDepthOf(op);
  return s < 0 ? [`G0 Z${Z(s + RAMP_CLEAR, zOff)}`] : [];
}

/** The shortest stretch (mm) worth zig-zagging on, or loop worth spiralling round. */
const shortestRamp = (op: CAMOperation): number => shortestRampFor(op.diameter / 2);

/** The feed for going straight down where a ramp has no room: no faster than it would have sunk. */
function sinkFeed(op: CAMOperation, fallbackDeg: number): number {
  const sink = op.feedrate * Math.sin((rampAngleDeg(op, fallbackDeg) * Math.PI) / 180);
  return Math.min(op.plungeRate, sink);
}

/**
 * Emit a ramped plunge from `zStart` down to `zTarget` by zig-zagging along the
 * segment a↔b, instead of a straight vertical plunge (which loads the tool tip
 * and snaps cutters in metal/hardwood). The tool rapids to a clearance plane
 * above the already-cleared `zStart` level, then descends at RAMP_ANGLE_DEG.
 * Guarantees the final position is `b` at `zTarget` with the full a→b interval
 * cut at depth. On a segment too short to ramp along (see `shortestRamp`) it goes
 * straight down, no faster than the ramp would have sunk.
 */
function rampPlunge(
  a: Vec2,
  b: Vec2,
  zStart: number,
  zTarget: number,
  op: CAMOperation,
  ox: number,
  oy: number,
  zOff: number,
): string[] {
  const out: string[] = [];
  out.push(`G0 Z${Z(op.safeZ, zOff)}`);
  out.push(`G0 X${X(a.x, ox)} Y${Y(a.y, oy)}`);
  out.push(`G0 Z${Z(zStart + RAMP_CLEAR, zOff)}`); // rapid into cleared air above last level

  const segLen = Math.hypot(b.x - a.x, b.y - a.y);
  const depth = zStart - zTarget; // positive: how far we still need to descend
  if (segLen < shortestRamp(op) || depth < 1e-9) {
    const f = depth < 1e-9 ? op.plungeRate : sinkFeed(op, RAMP_ANGLE_DEG);
    out.push(`G1 Z${Z(zTarget, zOff)} F${n(f)}`);
    if (segLen >= 1e-6) out.push(`G1 X${X(b.x, ox)} Y${Y(b.y, oy)} F${n(op.feedrate)}`);
    return out;
  }

  out.push(`G1 Z${Z(zStart, zOff)} F${n(op.plungeRate)}`); // feed down to the cut level
  const run = depth / Math.tan((rampAngleDeg(op, RAMP_ANGLE_DEG) * Math.PI) / 180); // horizontal travel needed

  let dist = 0;
  let cur = a,
    target = b;
  while (dist < run - 1e-9) {
    const remaining = run - dist;
    if (segLen <= remaining) {
      dist += segLen;
      const z = zStart - depth * Math.min(1, dist / run);
      out.push(`G1 X${X(target.x, ox)} Y${Y(target.y, oy)} Z${Z(z, zOff)} F${n(op.feedrate)}`);
      [cur, target] = [target, cur];
    } else {
      const t = remaining / segLen;
      const px = cur.x + (target.x - cur.x) * t;
      const py = cur.y + (target.y - cur.y) * t;
      out.push(`G1 X${X(px, ox)} Y${Y(py, oy)} Z${Z(zTarget, zOff)} F${n(op.feedrate)}`);
      cur = { x: px, y: py };
      dist = run;
    }
  }
  // Level pass at full depth so the whole a→b interval is cut and we end at b.
  out.push(`G1 X${X(a.x, ox)} Y${Y(a.y, oy)} F${n(op.feedrate)}`);
  out.push(`G1 X${X(b.x, ox)} Y${Y(b.y, oy)}`);
  return out;
}

/** Max helix angle (off horizontal) for a contour-parallel loop entry. */
const HELIX_ANGLE_MAX_DEG = 10;

/**
 * Laps needed to lose `depth` around a path of length `perim` without exceeding
 * the op's helix angle. For the entries that must go round WHOLE laps: a pocket's
 * loop, and the small bore whose full turn is what clears the middle. A profile
 * has no such reason, and on a cabinet panel a lap is 2 m: see `rampAlongLoop`.
 * Zero when there is nothing to descend, or nowhere to do it.
 */
function helixLapCount(perim: number, depth: number, op: CAMOperation): number {
  if (perim < 1e-9 || depth < 1e-9) return 0;
  return Math.max(
    1,
    Math.ceil(depth / (perim * Math.tan((rampAngleDeg(op, HELIX_ANGLE_MAX_DEG) * Math.PI) / 180))),
  );
}

/** How far (mm, in the plane) a profile's ramp runs to lose `depth`. */
function rampLength(depth: number, op: CAMOperation): number {
  return depth / Math.tan((rampAngleDeg(op, HELIX_ANGLE_MAX_DEG) * Math.PI) / 180);
}

/**
 * The feed for a profile's ramp: the cutting feed, held back when the slope is
 * steep enough that the cutter would sink faster than the plunge rate allows. At
 * the default 10 degrees that takes a feed nearly six times the plunge rate; at
 * 45 it takes one and a half.
 */
function rampFeed(op: CAMOperation): number {
  const sink = Math.sin((rampAngleDeg(op, HELIX_ANGLE_MAX_DEG) * Math.PI) / 180);
  return op.plungeRate > 0 ? Math.min(op.feedrate, op.plungeRate / sink) : op.feedrate;
}

/**
 * Ramp down the closed `loop` from `zStart` to `zTarget`, arriving at `loop[0]`
 * at depth. The ramp is as long as the op's angle needs and no longer, and it is
 * the LAST stretch of the loop, cut first: the lap that follows starts where it
 * ended and comes back over it, so that one lap also levels the slope. A ramp
 * longer than the loop goes round as often as it has to.
 *
 * This used to be whole laps, at least one. The angle could then only ever make
 * the entry longer, and every pass on a big part went round twice.
 *
 * Null when there is nothing to descend, or nowhere to do it: plunge instead.
 */
function rampAlongLoop(
  loop: Vec2[],
  zStart: number,
  zTarget: number,
  op: CAMOperation,
  ox: number,
  oy: number,
  zOff: number,
): string[] | null {
  const N = loop.length;
  const cum = pathLengths(loop);
  const perim = cum[N];
  const depth = zStart - zTarget;
  // A loop too small to ramp along (a hole a hair wider than the bit) is a plunge.
  if (perim < shortestRamp(op) || depth < 1e-9) return null;

  // Walk back from loop[0] until the ramp is long enough, collecting the points
  // it passes with how far each still is from the end.
  const total = rampLength(depth, op);
  const pts: { p: Vec2; left: number }[] = [{ p: loop[0], left: 0 }];
  let left = 0;
  for (let i = N - 1; total - left > 1e-9; i = (i + N - 1) % N) {
    const len = cum[i + 1] - cum[i];
    if (len < 1e-9) continue;
    const a = loop[i];
    const b = loop[(i + 1) % N];
    const t = Math.min(1, (total - left) / len);
    left += len * t;
    pts.push({ p: { x: b.x + (a.x - b.x) * t, y: b.y + (a.y - b.y) * t }, left });
  }
  pts.reverse();

  const start = pts[0].p;
  const out = [
    `G0 Z${Z(op.safeZ, zOff)}`,
    `G0 X${X(start.x, ox)} Y${Y(start.y, oy)}`,
    `G0 Z${Z(zStart + RAMP_CLEAR, zOff)}`,
    `G1 Z${Z(zStart, zOff)} F${n(op.plungeRate)}`,
  ];
  for (let i = 1; i < pts.length; i++) {
    const { p, left: togo } = pts[i];
    const f = i === 1 ? ` F${n(rampFeed(op))}` : "";
    const z = zTarget + depth * (togo / total);
    out.push(`G1 X${X(p.x, ox)} Y${Y(p.y, oy)} Z${Z(z, zOff)}${f}`);
  }
  return out;
}

/**
 * Cut a closed loop with a helical entry: descend from `zStart` to `z` while
 * spiralling around the loop (one or more laps, kept under HELIX_ANGLE_MAX_DEG),
 * then one flat finishing lap so the floor is level. Always ends back at loop[0].
 * Much gentler than a vertical plunge and avoids the oscillation of ramping along
 * a single short edge.
 */
function helicalLoop(
  loop: Vec2[],
  zStart: number,
  z: number,
  op: CAMOperation,
  ox: number,
  oy: number,
  zOff: number,
): string[] {
  const out: string[] = [];
  const N = loop.length;
  out.push(`G0 Z${Z(op.safeZ, zOff)}`);
  out.push(`G0 X${X(loop[0].x, ox)} Y${Y(loop[0].y, oy)}`);
  out.push(`G0 Z${Z(zStart + RAMP_CLEAR, zOff)}`);
  out.push(`G1 Z${Z(zStart, zOff)} F${n(op.plungeRate)}`);

  const seg: number[] = [];
  let perim = 0;
  for (let i = 0; i < N; i++) {
    const a = loop[i],
      b = loop[(i + 1) % N];
    const L = Math.hypot(b.x - a.x, b.y - a.y);
    seg.push(L);
    perim += L;
  }
  const depth = zStart - z;
  if (perim < shortestRamp(op) || depth < 1e-9) {
    out.push(`G1 Z${Z(z, zOff)} F${n(depth < 1e-9 ? op.plungeRate : sinkFeed(op, HELIX_ANGLE_MAX_DEG))}`);
    for (let i = 1; i <= N; i++)
      out.push(
        `G1 X${X(loop[i % N].x, ox)} Y${Y(loop[i % N].y, oy)}${i === 1 ? ` F${n(op.feedrate)}` : ""}`,
      );
    return out;
  }

  const nLaps = helixLapCount(perim, depth, op);
  const totalArc = nLaps * perim;
  let acc = 0,
    first = true;
  for (let lap = 0; lap < nLaps; lap++) {
    for (let i = 1; i <= N; i++) {
      acc += seg[(i - 1) % N];
      const zc = zStart - depth * Math.min(1, acc / totalArc);
      const p = loop[i % N];
      out.push(
        `G1 X${X(p.x, ox)} Y${Y(p.y, oy)} Z${Z(zc, zOff)}${first ? ` F${n(op.feedrate)}` : ""}`,
      );
      first = false;
    }
  }
  // Flat finishing lap at full depth (ends at loop[0]).
  for (let i = 1; i <= N; i++) out.push(`G1 X${X(loop[i % N].x, ox)} Y${Y(loop[i % N].y, oy)}`);
  return out;
}

/**
 * Profile a closed contour at a fixed depth, entering with a ramp along its first edge, or
 * along the contour where that edge is too short for one: a curve is all short edges.
 */
function finishContour(
  poly: Vec2[],
  zStart: number,
  z: number,
  op: CAMOperation,
  ox: number,
  oy: number,
  zOff: number,
): string[] {
  if (poly.length < 3) return [];
  const edge = Math.hypot(poly[1].x - poly[0].x, poly[1].y - poly[0].y);
  const along = edge < shortestRamp(op) ? rampAlongLoop(poly, zStart, z, op, ox, oy, zOff) : null;
  const out = along ?? rampPlunge(poly[0], poly[1], zStart, z, op, ox, oy, zOff);
  // The one ends at poly[0] and the other at poly[1], both at depth.
  if (along) out.push(`G1 X${X(poly[1].x, ox)} Y${Y(poly[1].y, oy)} F${n(op.feedrate)}`);
  for (let i = 2; i < poly.length; i++) out.push(`G1 X${X(poly[i].x, ox)} Y${Y(poly[i].y, oy)}`);
  out.push(`G1 X${X(poly[0].x, ox)} Y${Y(poly[0].y, oy)}`);
  return out;
}

/** Dispatch to the configured pocket clearing strategy (default: contour-parallel). */
function pocketPolygon(
  verts: Vec2[],
  islands: Vec2[][],
  op: CAMOperation,
  ox: number,
  oy: number,
  zOff: number,
): string[] {
  const { body, bodyR, slots } = pocketParts(verts, islands, op.diameter / 2);
  const bodyOp = slots.length > 0 ? { ...op, diameter: 2 * bodyR } : op;
  const clear = (v: Vec2[], isl: Vec2[][]): string[] => {
    switch (op.pocketStrategy ?? "offset") {
      case "raster":
        return pocketPolygonRaster(v, isl, bodyOp, ox, oy, zOff);
      case "adaptive":
        return pocketPolygonAdaptive(v, isl, bodyOp, ox, oy, zOff);
      default:
        return pocketPolygonOffset(v, isl, bodyOp, ox, oy, zOff);
    }
  };

  const allowance = finishAllowance(op);
  const restD = op.restToolDiameter ?? 0;
  if (restD > 0 && restD <= op.diameter) {
    return [
      `; NOTE: rest machining needs a previous tool LARGER than this one ` +
        `(previous dia ${n(restD)}mm, this dia ${n(op.diameter)}mm) — skipped`,
    ];
  }

  // A pocket exactly as wide as the bit, a ¼" dado and a ¼" end mill, has no area once
  // the walls are inset by a radius, so every strategy below would report it too small.
  // The bit does fit: cut it down the centre line. Asked of the DRAWN walls whatever the
  // allowance, because an exact-fit slot has no room to leave a skin, and its single pass
  // is the wall; a finishing pass goes over it once more at full depth. A rest pass cuts
  // the ones the bigger tool could not get into.
  const along = slotMoves(
    restD > 0 ? restSlots(verts, islands, restD / 2, op.diameter / 2, allowance) : slots,
  );
  if (!body) {
    if (along.length > 0) {
      const out = [
        `; exact-fit slot: the dia ${n(op.diameter)}mm tool is the slot's width — one pass down its centre`,
        ...emitClearingMoves(along, "exact-fit slot", op, ox, oy, zOff),
      ];
      if (wantsWallLap(op)) addAll(out, pocketWallFinish(verts, islands, op, ox, oy, zOff));
      return out;
    }
    if (slots.length === 0)
      return [`; NOTE: pocket too small for ⌀${op.diameter}mm tool — skipped`];
  }

  const lines: string[] = [];
  // Whether some arm of the pocket has room for the bit and not for the allowance
  // too: clearing would pass it by, and the finishing lap would take it at full
  // depth (see cam/profileOffset.ts).
  const toolR = op.diameter / 2;
  const noRoom =
    allowance > 0 &&
    finishLeavesRough(
      cuttableRegion(verts, islands, toolR),
      cuttableRegion(verts, islands, toolR + allowance),
      toolR,
      allowance,
    );

  // Rest machining: replace the pocket with just the parts the earlier, bigger
  // tool could not reach, and clear each of those with the chosen strategy.
  if (restD > 0) {
    const leftover = restRegions(verts, islands, restD / 2, allowance);
    const centres = restCentreRegions(verts, islands, restD / 2, op.diameter / 2, allowance);
    const header =
      `; rest machining after dia ${n(restD)}mm: ${leftover.length} area` +
      `${leftover.length === 1 ? "" : "s"}, ${n(restArea(leftover))}mm2 standing`;
    const restStepover = stepoverMM(op);
    // The centre set is handed to the clearer as-is: it is already where the
    // cutter may go, so insetting it again by a radius would shrink the pass off
    // the very stock it exists to take.
    const cut = centres.flatMap((r) =>
      emitClearingMoves(
        clearCentreRegion(
          [r.outer, ...r.holes],
          op.diameter / 2,
          restStepover,
          islands.map((h) => h),
        ),
        `rest, ${n(restArea(leftover))}mm2`,
        op,
        ox,
        oy,
        zOff,
        // Arc-fitted: a leftover region is bounded by the arc the round roughing
        // cutter swept, so these loops are genuinely curved and post as a swarm
        // of short segments otherwise.
        true,
      ),
    );
    // Judged on what came out, not on an area threshold: whether a cutter can
    // take a sliver depends on its shape, and a rule of thumb about square
    // millimetres gets both answers wrong at the edges.
    if (along.length === 0 && !cut.some((l) => /^G[123]\b/.test(l))) {
      return [
        `; NOTE: nothing to rest machine — a dia ${n(restD)}mm tool already reached everything ` +
          `this dia ${n(op.diameter)}mm one could take`,
      ];
    }
    lines.push(header, ...cut);
    // Falls through to the shared wall-lap block below rather than returning.
    // Returning here made two controls in the same dialog silently inert on a
    // rest pass: the dog-bone, whose corner relief is cut BY that lap — and
    // corners are the whole of what a rest pass does — and the finishing pass,
    // which changed the roughing allowance but never laid down the lap it names.
    // "Finishing pass" means the same lap on every other pocket; it means it
    // here too, and its cost shows up in the run-time estimate like any other.
  } else if (allowance > 0 && !noRoom) {
    // Shrink the region (and grow islands) by the allowance so clearing leaves a
    // skin on the true walls, which the finishing lap then removes.
    const ccw = signedArea(verts) >= 0 ? verts : [...verts].reverse();
    const innerRegions = offsetPolygon(ccw, -allowance);
    const grownIslands = islands.flatMap((isl) => {
      const p = signedArea(isl) >= 0 ? isl : [...isl].reverse();
      const ex = offsetPolygon(p, allowance);
      return ex.length ? ex : [p];
    });
    for (const region of innerRegions) addAll(lines, clear(region, grownIslands));
  } else {
    if (noRoom) lines.push(NO_ROOM_FOR_ALLOWANCE);
    addAll(lines, clear(verts, islands));
  }

  if (along.length > 0) {
    lines.push(
      `; exact-fit slot: part of the pocket is as wide as the dia ${n(op.diameter)}mm tool — one pass down its centre`,
    );
    addAll(lines, emitClearingMoves(along, "exact-fit slot", op, ox, oy, zOff));
  }

  // Add a finishing wall lap if clearing actually cut something — a pocket too
  // small for the tool emits just a `; NOTE:` and has no wall to finish. A
  // dog-bone request also needs the wall lap (that's where the corner relief is
  // cut), even without an explicit finishing pass.
  const cleared = lines.some((l) => /^G[0-3]\b/.test(l));
  if (wantsWallLap(op) && cleared)
    addAll(lines, pocketWallFinish(verts, islands, op, ox, oy, zOff));
  return lines;
}

/**
 * Final full-depth finishing lap around a pocket's walls (boundary + island
 * walls), to clean the ridges left by stepdown roughing. Independent of the
 * clearing strategy.
 */
function pocketWallFinish(
  verts: Vec2[],
  islands: Vec2[][],
  op: CAMOperation,
  ox: number,
  oy: number,
  zOff: number,
): string[] {
  const laps = pocketLaps(verts, islands, op);
  if (laps.length === 0) return [];
  const lines: string[] = [`; finishing pass (full-depth wall) Z${n(op.depth)}`];
  for (const [first, ...rest] of laps) {
    // Fed all the way down, as on a profile: beside the wall stands the allowance this
    // lap is here to cut, and a rapid went down through it at full travel speed.
    lines.push(`G0 Z${Z(op.safeZ, zOff)}`);
    lines.push(`G0 X${X(first.x, ox)} Y${Y(first.y, oy)}`);
    addAll(lines, approachStart(op, zOff));
    lines.push(`G1 Z${Z(op.depth, zOff)} F${n(op.plungeRate)}`);
    [...rest, first].forEach((p, i) => {
      lines.push(`G1 X${X(p.x, ox)} Y${Y(p.y, oy)}${i === 0 ? ` F${n(op.feedrate)}` : ""}`);
    });
  }
  lines.push(`G0 Z${Z(op.safeZ, zOff)}`);
  return lines;
}

/**
 * The name each operation type carries in its program header comment.
 *
 * A TOTAL table, not a chain ending in a default: the chain this replaced ended in "Drill", so
 * every type it had not been taught was labelled a drill — facing was, and the exported program
 * for a spoilboard skim read `Drill "Facing 1"`. `satisfies` makes a new CAMOpType fail to
 * compile here instead of quietly borrowing someone else's name.
 */
const OP_HEADER_LABEL = {
  profile: "Profile",
  pocket: "Pocket",
  engrave: "Engrave",
  vcarve: "V-Carve",
  inlay: "Inlay",
  chamfer: "Chamfer",
  "relief-rough": "Relief Roughing",
  drill: "Drill",
  face: "Facing",
  score: "Score / Fold",
  // Never emitted from here — a tufting document posts through tuftgcode.ts —
  // but named, so a tufting op reaching this file reads as what it is.
  "tuft-line": "Tuft Line",
  "tuft-fill": "Tuft Fill",
  "drag-knife": "Drag Knife",
  thread: "Thread",
} satisfies Record<CAMOpType, string>;

/**
 * What a spoilboard surfacing pass emits when it cannot run: with no bed size there is no
 * rectangle to surface. It is a constant so that lint (`spoilboard-no-bed`) recognises the
 * emitter's own admission rather than a copy of its wording — the export otherwise looks like a
 * clean program with no motion in it. Plain hyphens, not dashes: `toAsciiGcode` rewrites a dash on the
 * way out, so one here would no longer match what the lint searches for.
 */
export const SPOILBOARD_NO_BED_NOTE = `; NOTE: spoilboard surfacing needs the machine's bed size - set it in Machine Settings - skipped`;

/**
 * Skim a surface level: the top of the blank, or the spoilboard.
 *
 * The rows run off the edge on every side (see facing.ts), so the tool is
 * already clear of the material at the start and end of each one — there is
 * nothing to plunge into. It steps down to depth like any other roughing
 * operation, and each level is a zig-zag with no lift between rows.
 *
 * Surfacing the bed is a different job wearing the same clothes: no workpiece on
 * the machine, and Z zeroed on the spoilboard rather than on stock that isn't
 * there. That cannot be inferred from the program, so it is stated in it.
 */
function faceSurface(
  op: CAMOperation,
  doc: CADDocument,
  ox: number,
  oy: number,
  zOff: number,
  machineBed?: { width: number; height: number } | null,
): string[] {
  // The bed comes in with the machine options rather than being read here: the
  // emitter is pure, and its tests build a job without touching localStorage.
  // A rotary job wraps a flat program around a cylinder, and there is no flat
  // surface on a dowel to skim. Left alone it emitted 46 moves of wrapped
  // facing rows spiralling round the workpiece — valid G-code for something
  // nobody asked for, which is worse than refusing.
  if (doc.isRotary) {
    return [
      `; NOTE: facing has no meaning on a rotary job — there is no flat surface on a cylinder — skipped`,
    ];
  }

  if (op.faceTarget === "region") return faceRegions(op, doc, ox, oy, zOff);

  const bed: Rect | null =
    op.faceTarget === "bed" && machineBed && machineBed.width > 0 && machineBed.height > 0
      ? { x: 0, y: 0, width: machineBed.width, height: machineBed.height }
      : null;
  if (op.faceTarget === "bed" && !bed) {
    return [SPOILBOARD_NO_BED_NOTE];
  }
  const target: Rect = bed ?? stockBox(doc);
  // Surfacing the bed is zeroed on the BED's front-left corner, not on the
  // blank's — there is no blank on the machine. Emitting the bed through the
  // stock's origin offset posted a 600mm bed as X-30..570, i.e. told the
  // operator to drive 30mm off the front of their own machine.
  if (bed) {
    ox = 0;
    oy = 0;
  }
  const toolR = op.diameter / 2;
  const stepover = stepoverMM(op);
  const plan = facePlan(target, toolR, stepover, op.faceOverhang ?? 0, op.faceDirection ?? "x");
  if (!plan || plan.rows.length === 0) {
    return [`; NOTE: nothing to face — check the stock size and tool diameter — skipped`];
  }

  const lines: string[] = [];
  if (bed) {
    // Loud, and in the program itself: this one is run with the machine empty.
    lines.push(
      `; ***  SPOILBOARD SURFACING  ***`,
      `; ZERO ON THE SPOILBOARD, not on stock: X0 Y0 at its front-left corner,`,
      `; Z0 on its surface. This program ignores the blank in the drawing.`,
      `; Take the workpiece OFF the machine, and check that no clamp stands`,
      `; inside ${n(target.width)} x ${n(target.height)}mm of bed before starting.`,
    );
  }
  lines.push(
    `; facing ${bed ? "spoilboard" : "stock"}: ${n(plan.swept.width)} x ${n(plan.swept.height)}mm swept, ` +
      `${plan.rows.length} rows at ${n(stepover)}mm`,
  );

  for (const z of depthPasses(op)) {
    lines.push(`; facing pass Z${n(z)}`);
    const first = plan.rows[0];
    lines.push(`G0 Z${Z(op.safeZ, zOff)}`);
    lines.push(`G0 X${X(first[0].x, ox)} Y${Y(first[0].y, oy)}`);
    // Down to depth clear of the material: every row starts off the edge.
    addAll(lines, approachStart(op, zOff));
    lines.push(`G1 Z${Z(z, zOff)} F${n(op.plungeRate)}`);
    let feed = true;
    for (const row of plan.rows) {
      for (const p of row) {
        lines.push(`G1 X${X(p.x, ox)} Y${Y(p.y, oy)}${feed ? ` F${n(op.feedrate)}` : ""}`);
        feed = false;
      }
    }
    lines.push(`G0 Z${Z(op.safeZ, zOff)}`);
  }
  return lines;
}

/** Human/AI-readable summary of a region ref for skip NOTEs. */
const describeRegionRef = (ref: { containingLoops: string[][] }): string =>
  `[${ref.containingLoops.map((ids) => ids.join("+")).join(", ")}]`;

/**
 * What a region facing pass emits when its safe Z would not clear the high spot.
 * A constant so lint can recognise the emitter's own refusal (see SPOILBOARD_NO_BED_NOTE
 * for why: plain hyphens, matched verbatim).
 */
export const FACE_REGION_SAFEZ_NOTE = `; NOTE: flattening a drawn area - safe Z does not clear the high spot above zero - skipped`;

/**
 * Flatten the area inside one or more drawn shapes: bring a proud section down
 * level with the rest of the work.
 *
 * The passes step from `faceTop` above zero down to `depth` (see
 * `regionFacePasses`), so the job can be zeroed on the surrounding work. Every
 * level clears the rows, then laps the edges the plan names: the boundary when
 * staying inside the line, and every hole. Each run enters with a ramp from the
 * level above — the first from the top of the high spot, never from Z0, which
 * on this job is BELOW the material.
 */
function faceRegions(
  op: CAMOperation,
  doc: CADDocument,
  ox: number,
  oy: number,
  zOff: number,
): string[] {
  const refs = op.regions ?? [];
  if (refs.length === 0) {
    return [`; NOTE: flattening a drawn area - no shape picked - skipped`];
  }
  const { top, floor } = regionFaceSpan(op);
  // Every rapid between runs travels at safe Z. Below the top of the high
  // spot, that is a rapid THROUGH it.
  if (!(op.safeZ > top)) return [FACE_REGION_SAFEZ_NOTE];
  const passes = regionFacePasses(top, floor, op.stepdown);
  if (passes.length === 0) {
    return [`; NOTE: flattening a drawn area - the finish level is not below the top of the high spot - skipped`];
  }

  const toolR = op.diameter / 2;
  const stepover = stepoverMM(op);
  const loops = collectClosedLoops(doc.entities);
  const lines: string[] = [
    `; flattening a drawn area: high spot ${n(top)}mm above zero, finishing at Z${n(floor)}, ` +
      (op.faceStayInside ? "cutter edge kept inside the line" : "cutter runs a radius past the line"),
  ];
  for (const ref of refs) {
    if (areaIsHidden(doc, ref)) {
      lines.push(`; NOTE: facing region ${describeRegionRef(ref)} is hidden, so it is not cut`);
      continue;
    }
    const region = resolveRegion(ref, loops);
    if (!region) {
      lines.push(
        `; NOTE: facing region ${describeRegionRef(ref)} could not be resolved - its boundary ids must name existing geometry forming closed loop(s) - skipped`,
      );
      continue;
    }
    const plan = faceRegionPlan(region.outer, region.holes, toolR, stepover, {
      stayInside: op.faceStayInside,
      overhang: op.faceOverhang ?? 0,
      direction: op.faceDirection ?? "x",
    });
    if (!plan) {
      lines.push(`; NOTE: area too small for the ⌀${n(op.diameter)}mm tool - skipped`);
      continue;
    }
    let prevZ = top;
    for (const z of passes) {
      lines.push(`; facing pass Z${n(z)}`);
      let last: Vec2 | null = null;
      for (const row of plan.rows) {
        for (let i = 0; i + 1 < row.length; i += 2) {
          const a = row[i];
          const b = row[i + 1];
          // First run of the level, a run past a hole, or a row the straight way to
          // which leaves the shape: ramp in from the level above rather than dragging
          // across what is being kept clear of.
          const link: Vec2[] | null = last && i === 0 ? rowLink(last, a, plan.bounds) : null;
          if (link) for (const p of [...link, a, b]) lines.push(`G1 X${X(p.x, ox)} Y${Y(p.y, oy)}`);
          else addAll(lines, rampPlunge(a, b, prevZ, z, op, ox, oy, zOff));
          last = b;
        }
      }
      for (const lap of [...plan.edgeLaps, ...plan.holeLaps])
        addAll(lines, finishContour(lap, prevZ, z, op, ox, oy, zOff));
      prevZ = z;
    }
    lines.push(`G0 Z${Z(op.safeZ, zOff)}`);
  }
  return lines;
}

/**
 * Emit a plan of clearing moves at every depth level. Shared by both clearing
 * strategies, which differ in the moves they produce, not in how they're cut:
 * each level is cleared completely before descending, the first cut of a level
 * helixes in, and later moves feed straight across ground the previous move
 * already cleared.
 */
function emitClearingMoves(
  moves: ClearingMove[],
  /** Full text for the per-pass comment, e.g. "contour-parallel, 14 loops". */
  label: string,
  op: CAMOperation,
  ox: number,
  oy: number,
  zOff: number,
  /**
   * Arc-fit the cutting moves. On by default for adaptive clearing, whose motion
   * is circles by construction: drawn as line segments a 40mm pocket posted
   * 20,876 moves against contour-parallel's 218, which is a file no controller
   * should be asked to look ahead through. Off for contour-parallel, whose loops
   * are offsets of arbitrary geometry — fitting those is a worthwhile change on
   * its own terms, and one that would move its golden.
   */
  arcFit = false,
): string[] {
  /** Go from wherever the cutter is to the first of a run of points, and along it: as
   *  arcs where they fit. An arc is posted relative to where it starts, so the cutter
   *  has to be there first. */
  const emitRun = (pts: Vec2[]): string[] => {
    if (!arcFit) return pts.map((p) => `G1 X${X(p.x, ox)} Y${Y(p.y, oy)}`);
    const out: string[] = [`G1 X${X(pts[0].x, ox)} Y${Y(pts[0].y, oy)}`];
    let cur = pts[0];
    for (const mv of fitArcs(pts)) {
      if (mv.kind === "line") {
        out.push(`G1 X${X(mv.to.x, ox)} Y${Y(mv.to.y, oy)}`);
      } else {
        out.push(
          `${mv.cw ? "G2" : "G3"} X${X(mv.to.x, ox)} Y${Y(mv.to.y, oy)} I${n(mv.cx - cur.x)} J${n(mv.cy - cur.y)}`,
        );
      }
      cur = mv.to;
    }
    return out;
  };
  const lines: string[] = [];
  // The start depth, not the surface — see the note at the profile ladder.
  let prevZ = startDepthOf(op);
  for (const z of depthPasses(op)) {
    lines.push(`; clearing pass Z${n(z)} (${label})`);
    let entered = false;
    for (const mv of moves) {
      const loop = mv.loop;
      // A closed loop needs three points to enclose anything; an open run is
      // valid with two — adaptive clearing emits those where a neck is too
      // narrow to loop in.
      const closed = mv.closed !== false;
      if (loop.length < (closed ? 3 : 2)) continue;
      if (entered && mv.link) {
        // Safe feed-link straight into this move (gap already cleared), trace at depth.
        addAll(lines, emitRun(closed ? [...loop, loop[0]] : loop));
      } else if (closed) {
        // First move of the pass, or a gap too wide to feed across: helix in.
        addAll(lines, helicalLoop(loop, prevZ, z, op, ox, oy, zOff));
        entered = true;
      } else {
        // An open run can't be helixed round — ramp down its own length instead.
        lines.push(`G0 Z${Z(op.safeZ, zOff)}`);
        lines.push(`G0 X${X(loop[0].x, ox)} Y${Y(loop[0].y, oy)}`);
        addAll(lines, rampPlunge(loop[0], loop[1], prevZ, z, op, ox, oy, zOff));
        for (let i = 2; i < loop.length; i++)
          lines.push(`G1 X${X(loop[i].x, ox)} Y${Y(loop[i].y, oy)}`);
        entered = true;
      }
    }
    lines.push(`G0 Z${Z(op.safeZ, zOff)}`);
    prevZ = z;
  }
  return lines;
}

/**
 * Adaptive clearing: the same loop topology, but any stretch where the cutter
 * would be buried deeper than a straight wall step is replaced by trochoidal
 * circles, so the load is set by the advance per circle rather than by the shape
 * of the wall. See src/cam/adaptive.ts for the measurements behind that.
 */
function pocketPolygonAdaptive(
  verts: Vec2[],
  islands: Vec2[][],
  op: CAMOperation,
  ox: number,
  oy: number,
  zOff: number,
): string[] {
  const toolR = op.diameter / 2;
  const stepover = stepoverMM(op);
  const moves = adaptiveClear(verts, islands, toolR, { stepover });
  if (moves.length === 0) return [`; NOTE: pocket too small for ⌀${op.diameter}mm tool — skipped`];
  return emitClearingMoves(moves, `adaptive, ${moves.length} moves`, op, ox, oy, zOff, true);
}

/**
 * Contour-parallel clearing: concentric offset loops that wrap islands without
 * lifting. Each depth level is cleared completely (innermost loop → outer wall)
 * before descending; loops link with short feed moves where the gap is already
 * cut, otherwise the tool lifts and ramps back in.
 */
function pocketPolygonOffset(
  verts: Vec2[],
  islands: Vec2[][],
  op: CAMOperation,
  ox: number,
  oy: number,
  zOff: number,
): string[] {
  const toolR = op.diameter / 2;
  const stepover = stepoverMM(op);
  const moves = contourParallelClear(verts, islands, toolR, stepover);
  if (moves.length === 0) return [`; NOTE: pocket too small for ⌀${op.diameter}mm tool — skipped`];

  // Wording preserved exactly: the enclosure golden is the control proving this
  // strategy's output is untouched, and a comment counts.
  return emitClearingMoves(moves, `contour-parallel, ${moves.length} loops`, op, ox, oy, zOff);
}

function pocketPolygonRaster(
  verts: Vec2[],
  islands: Vec2[][],
  op: CAMOperation,
  ox: number,
  oy: number,
  zOff: number,
): string[] {
  const toolR = op.diameter / 2;
  const stepover = stepoverMM(op);
  // Normalise winding to CCW so the inward (-toolR) inset always shrinks the
  // boundary, regardless of the source geometry's winding direction.
  const ccw = signedArea(verts) >= 0 ? verts : [...verts].reverse();
  const insets = offsetPolygon(ccw, -toolR);
  if (insets.length === 0) return [`; NOTE: pocket too small for ⌀${op.diameter}mm tool — skipped`];

  // Expand each island outward by toolR to create keepout zones.
  // If the offset returns empty (degenerate case), fall back to the raw polygon.
  const islandKeepouts = islands.flatMap((isl) => {
    const pts = signedArea(isl) >= 0 ? isl : [...isl].reverse();
    const expanded = offsetPolygon(pts, toolR);
    return expanded.length > 0 ? expanded : [pts];
  });

  const lines: string[] = [];

  for (const inset of insets) {
    const rows =
      islandKeepouts.length > 0
        ? rasterRowsWithIslands(inset, islandKeepouts, stepover)
        : rasterRows(inset, stepover);
    // Too narrow for a row to fall in it: the lap round its walls is all of it.
    const laps = clipLaps([inset], islandKeepouts);
    const loops = [...laps.walls, ...laps.round];

    // Cut each depth level COMPLETELY (rough rows → finish walls) before
    // descending. The previous code roughed all depths then finished all
    // depths, which retracted and re-cut shallow walls after deep roughing.
    // Where the tool starts from, and what every helix/ramp entry measures its
    // descent against. `startDepthOf` makes that the START DEPTH rather than the
    // surface: entering from Z0 into a pocket floor at −3 would spiral the tool
    // through 3mm of air, and — worse than the wasted time — size the entry for
    // a 3mm-longer descent than the material actually needs.
    let prevZ = startDepthOf(op);
    for (const z of depthPasses(op)) {
      if (rows.length > 0) {
        lines.push(`; clearing pass Z${n(z)}`);
        // Each row contains 2*k points representing k intervals (one pair per interval).
        // Consecutive rows connect via zig-zag G1, where that stays in the pocket.
        // Multiple intervals within the same row require a lift/rapid between them
        // to avoid cutting through the island.
        let last: Vec2 | null = null;
        for (const row of rows) {
          for (let i = 0; i + 1 < row.length; i += 2) {
            const a = row[i],
              b = row[i + 1];
            // An additional interval within a row is past an island: lift over it.
            const link: Vec2[] | null = last && i === 0 ? rowLink(last, a, loops) : null;
            if (link) for (const p of [...link, a, b]) lines.push(`G1 X${X(p.x, ox)} Y${Y(p.y, oy)}`);
            else addAll(lines, rampPlunge(a, b, prevZ, z, op, ox, oy, zOff));
            last = b;
          }
        }
      }

      // Finish the outer wall, then each island wall, at this same depth.
      lines.push(`; finishing walls Z${n(z)}`);
      for (const loop of loops) addAll(lines, finishContour(loop, prevZ, z, op, ox, oy, zOff));

      prevZ = z;
    }

    lines.push(`G0 Z${Z(op.safeZ, zOff)}`);
  }

  return lines;
}

/**
 * Helically bore a circle of radius `rad` about (cx,cy) from `zStart` down to
 * `zTarget` using G2 + Z (real helical interpolation), one revolution per turn
 * kept under HELIX_ANGLE_MAX_DEG, then one flat lap to level the floor. Leaves
 * the tool at (cx+rad, cy, zTarget).
 */
function helicalBore(
  cx: number,
  cy: number,
  rad: number,
  zStart: number,
  zTarget: number,
  op: CAMOperation,
  ox: number,
  oy: number,
  zOff: number,
): string[] {
  const sx = cx + rad;
  const out: string[] = [
    `G0 Z${Z(op.safeZ, zOff)}`,
    `G0 X${X(sx, ox)} Y${Y(cy, oy)}`,
    `G0 Z${Z(zStart + RAMP_CLEAR, zOff)}`,
    `G1 Z${Z(zStart, zOff)} F${n(op.plungeRate)}`,
  ];
  const depth = zStart - zTarget;
  const small = 2 * Math.PI * rad < shortestRamp(op);
  if (small) out.push(`G1 Z${Z(zTarget, zOff)} F${n(sinkFeed(op, HELIX_ANGLE_MAX_DEG))}`);
  const turns = small ? 0 : helixLapCount(2 * Math.PI * rad, depth, op);
  for (let i = 1; i <= turns; i++) {
    const zc = zStart - depth * (i / turns);
    out.push(`G2 X${X(sx, ox)} Y${Y(cy, oy)} I${n(-rad)} J0 Z${Z(zc, zOff)} F${n(op.feedrate)}`);
  }
  out.push(`G2 X${X(sx, ox)} Y${Y(cy, oy)} I${n(-rad)} J0 F${n(op.feedrate)}`); // flat floor lap
  return out;
}

/**
 * One pass round a circular profile: ramp down the wall as a true helical arc (G2
 * with a Z word), only as far round as the angle needs, then one level lap that
 * starts and ends where the ramp did. The round twin of `rampAlongLoop`; the
 * whole turns of `helicalBore` are for a pocket, where they clear the middle. A circle
 * too small to ramp round (see `shortestRamp`) is gone straight down into.
 * whole turns of `helicalBore` are for a pocket, where they clear the middle.
 * It runs clockwise unless the op's cut direction asks for the other way.
 */
function rampedCircle(
  cx: number,
  cy: number,
  rad: number,
  zStart: number,
  zTarget: number,
  op: CAMOperation,
  ox: number,
  oy: number,
  zOff: number,
): string[] {
  const sx = cx + rad;
  const ccw = cutsCCW(op) === true;
  const end = `${ccw ? "G3" : "G2"} X${X(sx, ox)} Y${Y(cy, oy)}`;
  const depth = zStart - zTarget;
  if (2 * Math.PI * rad < shortestRamp(op) && depth > 1e-9)
    return [
      `G0 Z${Z(op.safeZ, zOff)}`,
      `G0 X${X(sx, ox)} Y${Y(cy, oy)}`,
      `G0 Z${Z(zStart + RAMP_CLEAR, zOff)}`,
      `G1 Z${Z(zTarget, zOff)} F${n(sinkFeed(op, HELIX_ANGLE_MAX_DEG))}`,
      `${end} I${n(-rad)} J0 F${n(op.feedrate)}`,
    ];
  const turns = Math.max(0, rampLength(depth, op) / (2 * Math.PI * rad));
  // Whole turns come last, so only the first arc is a part turn. One too short to
  // post as an arc of its own is dropped: a G2 whose ends coincide is a full turn.
  let whole = Math.floor(turns);
  let part = turns - whole;
  if (part * 2 * Math.PI * rad < 0.01) part = 0;
  if (whole === 0 && part === 0) whole = 1;
  // Clockwise cutting runs the angle down to zero, so the ramp starts above it;
  // counter-clockwise it runs up, and the ramp starts below.
  const a = (ccw ? -part : part) * 2 * Math.PI;
  const px = cx + rad * Math.cos(a);
  const py = cy + rad * Math.sin(a);
  const out = [
    `G0 Z${Z(op.safeZ, zOff)}`,
    `G0 X${X(px, ox)} Y${Y(py, oy)}`,
    `G0 Z${Z(zStart + RAMP_CLEAR, zOff)}`,
    `G1 Z${Z(zStart, zOff)} F${n(op.plungeRate)}`,
  ];
  const f = ` F${n(rampFeed(op))}`;
  const zAt = (done: number): string => Z(zStart - depth * (done / (whole + part)), zOff);
  if (part > 0) out.push(`${end} I${n(cx - px)} J${n(cy - py)} Z${zAt(part)}${f}`);
  for (let i = 1; i <= whole; i++) out.push(`${end} I${n(-rad)} J0 Z${zAt(part + i)}${f}`);
  out.push(`${end} I${n(-rad)} J0 F${n(op.feedrate)}`); // the level lap
  return out;
}

function pocketCircle(
  cx: number,
  cy: number,
  r: number,
  islands: Vec2[][],
  op: CAMOperation,
  ox: number,
  oy: number,
  zOff: number,
): string[] {
  // Rest machining a round pocket has a closed-form answer, and it is usually
  // "nothing": a round cutter that fits at all sweeps the whole circle, corners
  // included, because there are none. Without this the flag would be silently
  // ignored here and the pocket cut again in full — the opposite of what was
  // asked for. (Islands put corners back, so those go the polygon route.)
  const restD = op.restToolDiameter ?? 0;
  if (restD > 0 && islands.length === 0) {
    if (restD <= op.diameter) {
      return [
        `; NOTE: rest machining needs a previous tool LARGER than this one ` +
          `(previous dia ${n(restD)}mm, this dia ${n(op.diameter)}mm) — skipped`,
      ];
    }
    if (roundHoleFits(r, restD / 2)) {
      return [
        `; NOTE: nothing to rest machine — a dia ${n(restD)}mm tool sweeps a round pocket entirely`,
      ];
    }
    // The earlier tool never fitted, so the pocket is untouched: cut it all.
  }
  // Islands make smooth concentric arcs impossible — fall back to the general
  // polygon clearer (tessellated), which handles arbitrary islands.
  if (islands.length > 0) {
    const nSegs = circleSegments(r);
    const verts: Vec2[] = Array.from({ length: nSegs }, (_, i) => {
      const a = (i / nSegs) * 2 * Math.PI;
      return { x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) };
    });
    return pocketPolygon(verts, islands, op, ox, oy, zOff);
  }

  const toolR = op.diameter / 2;
  const cutR = r - toolR;
  if (!roundHoleFits(r, toolR))
    return [`; NOTE: pocket circle too small for ⌀${op.diameter}mm tool — skipped`];

  const so = stepoverMM(op);
  const allowance = finishAllowance(op);
  // Rough out to the wall less the allowance; the finishing lap takes the wall.
  const roughR = allowance > 0 ? Math.max(Math.min(0.01, cutR), cutR - allowance) : cutR;
  // Helix radius small enough that the tool covers the centre (≤ toolR).
  const helixR = Math.min(roughR, toolR * 0.9);

  // Concentric tool-centre radii: helixR, helixR+so, … up to roughR.
  const radii: number[] = [];
  for (let rr = helixR; rr < roughR - 1e-6; rr += so) radii.push(rr);
  radii.push(roughR);

  const lines: string[] = [];
  // The start depth, not the surface — see the note at the profile ladder.
  let prevZ = startDepthOf(op);
  for (const z of depthPasses(op)) {
    addAll(lines, helicalBore(cx, cy, helixR, prevZ, z, op, ox, oy, zOff));
    // Clear outward with concentric full circles at this depth.
    for (const rr of radii) {
      lines.push(`G1 X${X(cx + rr, ox)} Y${Y(cy, oy)} F${n(op.feedrate)}`); // step out
      lines.push(`G2 X${X(cx + rr, ox)} Y${Y(cy, oy)} I${n(-rr)} J0 F${n(op.feedrate)}`);
    }
    lines.push(`G0 Z${Z(op.safeZ, zOff)}`);
    prevZ = z;
  }

  // Finishing lap: a smooth full-depth wall circle at the true radius.
  if (op.finishPass) {
    const sx = cx + cutR;
    lines.push(`G0 Z${Z(op.safeZ, zOff)}`);
    lines.push(`G0 X${X(sx, ox)} Y${Y(cy, oy)}`);
    addAll(lines, approachStart(op, zOff));
    lines.push(`G1 Z${Z(op.depth, zOff)} F${n(op.plungeRate)}`);
    lines.push(`G2 X${X(sx, ox)} Y${Y(cy, oy)} I${n(-cutR)} J0 F${n(op.feedrate)}`);
    lines.push(`G0 Z${Z(op.safeZ, zOff)}`);
  }

  return lines;
}

function profileCircle(
  cx: number,
  cy: number,
  r: number,
  op: CAMOperation,
  ox: number,
  oy: number,
  zOff: number,
  stockThickness: number,
): string[] {
  const toolR = op.diameter / 2;
  const cutR = op.side === "on" ? r : op.side === "outside" ? r + toolR : r - toolR;
  if (op.side === "inside" ? !roundHoleFits(r, toolR) : cutR <= 0)
    return [`; WARNING: tool ⌀${op.diameter}mm too large for inside circle r=${r}mm — skipped`];

  // A tab has to ride up over one specific arc-length span per pass; the
  // helical G2 entry below posts the whole turn as one arc and has never had a
  // way to lift mid-turn, so a tabbed circle posted (and cut) fully free on
  // every pass with tabs "on" in the op summary the whole time. profilePolygon
  // already tab-bridges every other shape correctly — tessellate and reuse it
  // rather than re-deriving tab bridging for a native arc. The same goes for a
  // lead: a round profile posted without the one it was set to have.
  if (op.tabs?.enabled || hasLead(op)) {
    return profilePolygon(circleOutline(cx, cy, r, op.side, toolR), op, ox, oy, zOff, stockThickness);
  }

  // Roughing leaves `allowance` on the wall; the finishing lap cuts at the true
  // radius. (Spring pass when allowance is 0.)
  const allowance = op.side === "on" ? 0 : finishAllowance(op);
  // Not where that leaves no circle to rough round.
  const tight = op.side === "inside" && allowance > 0 && !roundHoleFits(r - allowance, toolR);
  const cutRrough = tight ? cutR : op.side === "outside" ? cutR + allowance : cutR - allowance;

  const lines: string[] = tight ? [NO_ROOM_FOR_ALLOWANCE] : [];
  const lap = cutsCCW(op) ? "G3" : "G2";
  const circleAt = (radius: number, z: number): void => {
    const sx = cx + radius;
    lines.push(`G0 Z${Z(op.safeZ, zOff)}`);
    lines.push(`G0 X${X(sx, ox)} Y${Y(cy, oy)}`);
    addAll(lines, approachStart(op, zOff));
    lines.push(`G1 Z${Z(z, zOff)} F${n(op.plungeRate)}`);
    lines.push(`${lap} X${X(sx, ox)} Y${Y(cy, oy)} I${n(-radius)} J0 F${n(op.feedrate)}`);
  };
  // Ramp down the wall rather than plunging at each step. A circle can do this as
  // true helical interpolation — G2 with a Z word — so the entry stays one arc
  // instead of the segment soup a tessellated ramp would post.
  // The start depth, not the surface — see the note at the profile ladder.
  let prevZ = startDepthOf(op);
  for (const z of depthPasses(op)) {
    addAll(lines, rampedCircle(cx, cy, cutRrough, prevZ, z, op, ox, oy, zOff));
    prevZ = z;
  }
  // The finishing lap plunges: its centre sits inside the rough kerf, so it is
  // dropping through stock that has already been cleared.
  if (op.finishPass && op.side !== "on") circleAt(cutR, op.depth);
  lines.push(`G0 Z${Z(op.safeZ, zOff)}`);
  return lines;
}

// --- profile on the line ----------------------------------------------------

/**
 * A profile with the tool centre ON the line: the cut is one tool diameter wide,
 * centred on what was drawn. Vectric's "On", Carbide Create's "No offset",
 * Easel's "On path".
 *
 * Reads lines the way the line-following toolpaths do (cam/linePaths.ts): open
 * and closed, lines, arcs, curves, Pen curves, ellipses and text outlines, with
 * pieces that meet end to end joined into one line.
 *
 * - A circle keeps its true arc (profileCircle, at its own radius).
 * - Any other closed line goes through profilePolygon with no offset, so tabs
 *   and the helical entry work exactly as on an outside or inside profile.
 * - An open line is cut back and forth: each pass runs the line, steps down at
 *   the end it reached, and runs it back, so there is no retract and no rapid
 *   back to the start between passes. Tabs need a closed shape to bridge, so an
 *   open line is cut without them and the program says so.
 */
function profileOnLineGcode(
  op: CAMOperation,
  doc: CADDocument,
  ox: number,
  oy: number,
  zOff: number,
  entityMap: Map<string, Entity>,
): string[] {
  const lines: string[] = [];
  const circles: CircleEntity[] = [];
  const rest: string[] = [];
  for (const id of op.entityIds) {
    const e = entityMap.get(id);
    if (e instanceof CircleEntity && !e.isConstruction) circles.push(e);
    else rest.push(id);
  }
  const { paths, notes } = opLinePaths({ ...op, entityIds: rest }, doc, {
    follower: "a profile on the line",
  });
  for (const note of notes) lines.push(`; NOTE: ${note}`);

  type Job = { at: Vec2; emit: () => string[] };
  const jobs: Job[] = [];
  for (const c of circles)
    jobs.push({
      at: { x: c.center.x + c.radius, y: c.center.y },
      emit: () =>
        profileCircle(c.center.x, c.center.y, c.radius, op, ox, oy, zOff, doc.stockThickness),
    });
  let openWithTabs = 0;
  for (const p of paths) {
    if (p.pts.length < 2) continue;
    if (p.closed && p.pts.length >= 3)
      jobs.push({
        at: p.pts[0],
        emit: () => profilePolygon(p.pts, op, ox, oy, zOff, doc.stockThickness),
      });
    else {
      if (op.tabs?.enabled) openWithTabs++;
      jobs.push({ at: p.pts[0], emit: () => openLineGcode(p.pts, op, ox, oy, zOff) });
    }
  }
  if (openWithTabs > 0)
    lines.push(
      `; NOTE: ${openWithTabs} open line(s) cut without tabs — a tab bridges a closed shape; close the shape to hold it with tabs`,
    );
  const ordered = jobs.length > 1 ? orderEntitiesByProximity(jobs, (j) => j.at, { x: ox, y: oy }) : jobs;
  for (const j of ordered) addAll(lines, j.emit());
  return lines;
}

/**
 * One open line, stepping down back and forth (see above). `pts` is the tool
 * centre: the drawn line itself on the line, or the line offset to one side.
 *
 * Beside a line (`side` = +1 left, −1 right, of `pts`' direction) there IS a
 * finished wall — the drawn line — so a chosen cut direction is honoured: every
 * pass runs the same way, with a lift and a rapid back between passes. With a
 * clockwise spindle the cut climbs when the wall is on the tool's right, which
 * is running FORWARD for a tool left of the line. Unset keeps back and forth.
 */
function openLineGcode(
  pts: Vec2[],
  op: CAMOperation,
  ox: number,
  oy: number,
  zOff: number,
  side: 1 | -1 | 0 = 0,
): string[] {
  const lines: string[] = [];
  const oneWay =
    side !== 0 && (op.cutDirection === "climb" || op.cutDirection === "conventional");
  if (oneWay) {
    const forward = (op.cutDirection === "climb") === (side === 1);
    const run = forward ? pts : [...pts].reverse();
    let prevZ: number | null = null;
    for (const z of depthPasses(op)) {
      // The way back crosses uncut stock in a straight line: lift clear first,
      // then drop back to just above the slot the last pass left.
      lines.push(`G0 Z${Z(op.safeZ, zOff)}`);
      lines.push(`G0 X${X(run[0].x, ox)} Y${Y(run[0].y, oy)}`);
      if (prevZ === null) addAll(lines, approachStart(op, zOff));
      else lines.push(`G0 Z${Z(prevZ + PECK_CLEAR, zOff)}`);
      lines.push(`G1 Z${Z(z, zOff)} F${n(op.plungeRate)}`);
      for (let i = 1; i < run.length; i++) {
        const f = i === 1 ? ` F${n(op.feedrate)}` : "";
        lines.push(`G1 X${X(run[i].x, ox)} Y${Y(run[i].y, oy)}${f}`);
      }
      prevZ = z;
    }
    lines.push(`G0 Z${Z(op.safeZ, zOff)}`);
    return lines;
  }
  const s = pts[0];
  lines.push(`G0 Z${Z(op.safeZ, zOff)}`);
  lines.push(`G0 X${X(s.x, ox)} Y${Y(s.y, oy)}`);
  addAll(lines, approachStart(op, zOff));
  let run = pts;
  for (const z of depthPasses(op)) {
    // The tool is at run[0]: straight down into the slot the last pass left.
    lines.push(`G1 Z${Z(z, zOff)} F${n(op.plungeRate)}`);
    for (let i = 1; i < run.length; i++) {
      const f = i === 1 ? ` F${n(op.feedrate)}` : "";
      lines.push(`G1 X${X(run[i].x, ox)} Y${Y(run[i].y, oy)}${f}`);
    }
    run = [...run].reverse();
  }
  lines.push(`G0 Z${Z(op.safeZ, zOff)}`);
  return lines;
}

// --- engrave -----------------------------------------------------------------

function engravePoints(
  pts: Vec2[],
  closed: boolean,
  op: CAMOperation,
  ox: number,
  oy: number,
  zOff: number,
): string[] {
  if (pts.length === 0) return [];
  const lines: string[] = [];
  const s = pts[0];
  for (const z of depthPasses(op)) {
    lines.push(`G0 Z${Z(op.safeZ, zOff)}`);
    lines.push(`G0 X${X(s.x, ox)} Y${Y(s.y, oy)}`);
    addAll(lines, approachStart(op, zOff));
    lines.push(`G1 Z${Z(z, zOff)} F${n(op.plungeRate)}`);
    for (let i = 1; i < pts.length; i++) {
      const f = i === 1 ? ` F${n(op.feedrate)}` : "";
      lines.push(`G1 X${X(pts[i].x, ox)} Y${Y(pts[i].y, oy)}${f}`);
    }
    if (closed && pts.length > 2) lines.push(`G1 X${X(s.x, ox)} Y${Y(s.y, oy)}`);
  }
  lines.push(`G0 Z${Z(op.safeZ, zOff)}`);
  return lines;
}

function engraveCircle(
  cx: number,
  cy: number,
  r: number,
  op: CAMOperation,
  ox: number,
  oy: number,
  zOff: number,
): string[] {
  const lines: string[] = [];
  const sx = cx + r;
  for (const z of depthPasses(op)) {
    lines.push(`G0 Z${Z(op.safeZ, zOff)}`);
    lines.push(`G0 X${X(sx, ox)} Y${Y(cy, oy)}`);
    addAll(lines, approachStart(op, zOff));
    lines.push(`G1 Z${Z(z, zOff)} F${n(op.plungeRate)}`);
    lines.push(`G2 X${X(sx, ox)} Y${Y(cy, oy)} I${n(-r)} J0 F${n(op.feedrate)}`);
  }
  lines.push(`G0 Z${Z(op.safeZ, zOff)}`);
  return lines;
}

/**
 * Engrave a circular arc on its own centreline (no tool-radius compensation).
 * Arcs are stored CCW from startAngle→endAngle (world Y-up), which maps to a
 * G3 (counter-clockwise) move in the G17 plane. I/J are the centre offset
 * relative to the arc start point.
 */
function engraveArc(
  arc: ArcEntity,
  op: CAMOperation,
  ox: number,
  oy: number,
  zOff: number,
): string[] {
  const span = (((arc.endAngle - arc.startAngle) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
  if (span < 1e-6) return [`; NOTE: arc (${arc.id}) has zero sweep — skipped`];
  const s = arc.startPoint;
  const e = arc.endPoint;
  const iOff = arc.center.x - s.x;
  const jOff = arc.center.y - s.y;
  const lines: string[] = [];
  for (const z of depthPasses(op)) {
    lines.push(`G0 Z${Z(op.safeZ, zOff)}`);
    lines.push(`G0 X${X(s.x, ox)} Y${Y(s.y, oy)}`);
    addAll(lines, approachStart(op, zOff));
    lines.push(`G1 Z${Z(z, zOff)} F${n(op.plungeRate)}`);
    lines.push(`G3 X${X(e.x, ox)} Y${Y(e.y, oy)} I${n(iOff)} J${n(jOff)} F${n(op.feedrate)}`);
  }
  lines.push(`G0 Z${Z(op.safeZ, zOff)}`);
  return lines;
}

// --- raster relief (greyscale image → modulated Z depth) ---------------------

/**
 * Carve a greyscale image as a 2.5-D RELIEF: the mill rasters the image like the
 * laser does, but maps each dot's darkness to **Z depth** (darker = deeper)
 * instead of beam power. Needs a depth-shaping bit (ball-nose or V-bit) — a flat
 * end mill leaves blocky flat-bottomed dots — and rides a *continuous* Z profile
 * across each row (white = surface), boustrophedon, with no retract between rows.
 *
 * Depth is reached over **stepdown passes** (each pass clamps to a deeper Z
 * floor), so the bit never plunges the full relief depth in one go — a single
 * deep pass would snap a small finishing bit. Equal-Z dots within a row are
 * merged into straight segments, so the move count is bounded by the number of
 * distinct depth levels, not the pixel count.
 *
 * The scan runs along the image's local rows; a rotated image carves along its
 * own tilted rows (each point lifted through the entity transform).
 */
function reliefImage(
  ent: RasterImageEntity,
  rawOp: CAMOperation,
  doc: CADDocument,
  priorOps: CAMOperation[],
  ox: number,
  oy: number,
  zOff: number,
): string[] {
  // How this image's bytes become depth, resolved once — a height map from an
  // imported STL is not tone-curved. `enc.op` is the op AS IT APPLIES to this
  // image, and shadowing the parameter with it means every line below screens on
  // the same truth rather than on what the op merely claims.
  const enc = reliefEncodingFor(ent, rawOp);
  const op = enc.op;
  // One predicate, shared with the 3-D preview's own skip. A flat end mill is
  // allowed once the steep pass is on — see reliefToolSupported for the measured
  // reason it cannot work without it, and for the square corner it buys.
  if (!reliefToolSupported(op))
    return [
      op.toolType === "end-mill"
        ? `; NOTE: a flat end mill needs the steep contour pass — on the raster alone it cannot follow a curved surface and the program ends up travelling the floor across the part. Tick "${STEEP_PASS_LABEL}" and it cuts the walls square, without the ${n(op.diameter / 2)}mm fillet a ball-nose leaves at the foot of every wall; image ${ent.id} skipped`
        : `; NOTE: relief engrave needs a ball-nose or V-bit (got "${op.toolType}") — a drill has no side cutting edge to shape a surface with; image ${ent.id} skipped`,
    ];
  const grid = getImageGrid(ent.imageId);
  if (!grid) return [`; NOTE: image (${ent.id}) pixels not loaded — skipped`];

  const maxDepth = Math.abs(op.depth);
  if (maxDepth <= 0)
    return [`; NOTE: relief depth is 0 — set a cut depth; image ${ent.id} skipped`];
  const stepdown = op.stepdown > 0 ? op.stepdown : maxDepth;
  // Row/dot pitch comes from the shared resolver so the 3-D preview (rasRelief)
  // cannot disagree with what is posted here — halftone or ordinary relief.
  const { lineInterval, plan } = reliefSpacing(op);

  // A point sample is where the surface is under the TIP; the bit has flanks, so
  // the Z it may ride at is the max over its whole footprint. Without this the
  // flank cuts through material the centre sample said was clear.
  const contact = clipReliefField(reliefFinishContact(grid, enc, maxDepth), op, doc, ent);
  if (contact.rows.length === 0)
    return [`; NOTE: relief produced nothing (blank or zero size) — image ${ent.id} skipped`];
  const { cols, colPitch, rows } = contact;

  // Which cells the raster gives up on, and the contours that finish them
  // instead. Needed up here — before the header and the pass loop — so the stock
  // model can size the staircase over the cells the raster actually cuts.
  const steep = steepSplit(contact, op, maxDepth);

  // The in-process stock floor left by any relief-rough ops ahead of this one.
  // With none, the stock is the uncut blank and every expression below reduces to
  // the pre-stock-model behaviour — a single-op relief stays byte-identical.
  const hasStock = priorOps.length > 0;
  const stockFloor = hasStock
    ? reliefStockFloor(contact, grid, enc, priorOps, maxDepth, doc, ent)
    : null;
  let maxRemainingMM = 0;
  let withinAllowance = 0;
  let overAllowance = 0;
  let rasterCells = 0;
  if (stockFloor) {
    maxRemainingMM = reliefMaxRemaining(contact, stockFloor, steep, maxDepth);
    const allowanceMM = Math.max(0, priorOps[0].finishAllowance ?? 0);
    for (let r = 0; r < rows.length; r++) {
      const sr = stockFloor.rows[r].levels;
      const row = rows[r];
      for (let c = 0; c < cols; c++) {
        if (steep.kind === "split" && steep.steep(r, c)) continue; // contours own these
        rasterCells++;
        const remaining = Math.max(0, (row.levels[c] - sr[c]) * maxDepth);
        if (remaining <= allowanceMM + 1e-9) withinAllowance++;
        else overAllowance++;
      }
    }
  }
  // Where the tip rides when the bit just TOUCHES what roughing left: every pass is
  // measured down from there, cell by cell. It has to be the whole bit and not the
  // stock under its tip, or a pass along the foot of a roughing step would cut the
  // step's height with its flank on top of its own stepdown.
  //
  // The passes used to be flat planes counted up from the deepest point of the
  // relief (`maxDepth - maxRemaining + p * stepdown`), which reads as "start at the
  // shallowest stock still standing" and is not that: how much stock is left and how
  // deep the surface is are different numbers. Every cell shallower than the first
  // plane was taken for cut and never finished, so the steps roughing leaves stayed
  // in the part: 28% of a 3 mm photo, 70% of a 9.6 mm model, all of a 15 mm one.
  // `reliefFinishCoverage.test.ts` holds it.
  const ride = stockFloor ? toolTipField(stockFloor, op, maxDepth) : null;
  const rideMM = (r: number, c: number): number => (ride ? ride.rows[r].levels[c] * maxDepth : 0);
  // Size the staircase to the stock, not to the model: the deepest bite the
  // finish must still take. No stock model → the nominal depth, exactly as before.
  const passes = Math.max(
    1,
    // The hair off the top is float32 noise in the levels, not a pass.
    ride
      ? Math.ceil(reliefMaxRemaining(contact, ride, steep, maxDepth) / stepdown - 1e-6)
      : Math.ceil(maxDepth / stepdown),
  );
  const xf = makeRasterXf(ent.position, ent.angle);
  const lines: string[] = [];

  if (plan) {
    // Halftone: state the screen. Its tonal range is a property of the bit and
    // the depth — no amount of adjusting the image widens it — so the operator
    // needs the numbers, not a reassurance.
    const pct = (c: number) => Math.round(c * 100);
    lines.push(
      `; V-carve halftone: ${n(op.vAngle ?? DEFAULTS.vAngle)}° bit at ${n(maxDepth)}mm deep cuts ` +
        `${n(plan.grooveWidth)}mm grooves, spaced ${n(plan.rowPitch)}mm — ` +
        `${rows.length} rows, darkest tone ${pct(plan.maxCoverage)}% coverage`,
    );
    if (plan.capped)
      lines.push(
        `; NOTE: a ⌀${n(op.diameter)}mm ${n(op.vAngle ?? DEFAULTS.vAngle)}° bit runs out of flute at ` +
          `${n(plan.usableDepth)}mm — below that the groove stops widening, so the darkest tones ` +
          `flatten together. Cut ${n(plan.usableDepth)}mm deep, or use a wider bit.`,
      );
    if (plan.minCoverage > 0)
      lines.push(
        `; NOTE: the ${n(op.tipDiameter ?? 0)}mm flat on this bit cuts a ${n(op.tipDiameter ?? 0)}mm groove ` +
          `the instant it touches, so the lightest ${pct(plan.minCoverage)}% of the tonal range cannot be ` +
          `cut and prints as white. A sharp bit reaches the highlights.`,
      );
  } else if (op.halftone) {
    // The flag is set but the width law it depends on is the V's, so it is being
    // ignored. The dialog cannot produce this; a hand-written or AI-generated
    // .rcam can, and silently carving an ordinary relief instead is the sort of
    // "did what you asked" that is worse than refusing.
    lines.push(
      `; NOTE: halftone needs a V-bit (got "${op.toolType}") — ignored, carving an ordinary relief instead`,
    );
  } else if (op.toolType === "end-mill") {
    // Allowed by the steep pass (see reliefToolSupported), and still worth
    // naming: the contours cut the walls square, the raster between them is a
    // flat tool on a curve. Same shape as the V-bit advisory below.
    lines.push(
      `; NOTE: a flat end mill finishes the steep walls SQUARE — no ${n(op.diameter / 2)}mm fillet at their foot — but leaves flat facets wherever the surface curves between them. A ball-nose is smoother on curves and rounds the corners.`,
    );
  } else if (op.toolType === "v-bit") {
    // Not halftoning: a V-bit cuts a cone per dot, not a smooth surface — fine
    // for line art, engraving-like for a photo. Flag it so the result isn't a
    // surprise, and name the mode that is built for this.
    lines.push(
      `; NOTE: a V-bit carves an engraving-like relief (a cone per dot, not a smooth surface) — use a ball-nose for a smooth photo relief, a V-carve op for line art, or turn on V-carve halftone to screen the photo as V-grooves`,
    );
    const overlap = grooveOverlapRatio(op);
    if (overlap >= OVERLAP_WARN_RATIO)
      lines.push(
        `; NOTE: rows are ${n(lineInterval)}mm apart but this bit cuts ${n(grooveWidth(maxDepth, op))}mm ` +
          `wide at ${n(maxDepth)}mm deep — each groove is re-cut by ~${overlap.toFixed(1)} of its ` +
          `neighbours, so fine detail is replaced by whatever was darkest nearby. Turn on V-carve ` +
          `halftone to space the rows to the bit.`,
      );
  }

  // Which cells the raster gives up on, and the contours that finish them
  // instead — the mask is computed from the CONTACT field (see above), because
  // both halves are about where the tool actually rides.
  if (steep.kind === "split")
    lines.push(
      `; steep/shallow split: ${steep.cells} of ${steep.total} cells are steeper than the ` +
        `raster can finish (over 45° across the rows) — ${steep.paths.length} constant-Z ` +
        `contours at ${n(steep.zStep)}mm instead, and the raster skips them`,
    );

  if (!plan) {
    // The finish this program will leave, stated before it is cut. Only the ROW
    // spacing leaves a cusp — along a row the tool rides a continuous Z, so the
    // dot pitch buys resolution, not smoothness.
    const cusp = cuspReadout(op, lineInterval);
    lines.push(
      cusp.overlapping
        ? `; finish: ⌀${n(op.diameter)}mm ${op.toolType} at ${n(lineInterval)}mm stepover ` +
            `(${Math.round(cusp.fraction * 100)}% of diameter) leaves a ${n(cusp.cusp)}mm cusp between rows on flat ground` +
            (cusp.cuspOnSlope === null ? "" : `, up to ${n(cusp.cuspOnSlope)}mm on a 45° slope`)
        : `; NOTE: rows are ${n(lineInterval)}mm apart, wider than the ⌀${n(op.diameter)}mm bit — ` +
            `adjacent passes never touch, so what stands between them is not a cusp but ` +
            `full-height uncut stock. ${n(cusp.suggested)}mm (${FINISH_STEPOVER_FRACTION * 100}% of ⌀) ` +
            `is the usual finish stepover.`,
    );
  }

  if (stockFloor) {
    const allowanceMM = Math.max(0, priorOps[0].finishAllowance ?? 0);
    const pctWithin = rasterCells > 0 ? Math.round((withinAllowance / rasterCells) * 1000) / 10 : 0;
    const pctOver = rasterCells > 0 ? Math.round((overAllowance / rasterCells) * 1000) / 10 : 0;
    lines.push(
      `; after ${priorOps.map((o) => `"${o.name}"`).join(", ")} (⌀${n(priorOps[0].diameter)}mm ${priorOps[0].toolType}): ` +
        `${pctWithin}% of this relief holds ≤${n(allowanceMM)}mm, ${pctOver}% holds more — ` +
        `deepest remaining ${n(maxRemainingMM)}mm, ${passes} ${passes === 1 ? "pass" : "passes"} of ${n(stepdown)}mm`,
    );
  }

  for (let p = 1; p <= passes; p++) {
    // How far below the stock this pass may reach, and how far the last one did. On
    // the uncut blank the stock is the plane Z0, so these are depths and every pass
    // is a flat plane; on a roughed surface they follow the steps roughing left.
    const down = p * stepdown;
    const prevDown = (p - 1) * stepdown;
    // Nothing (more) to cut at this cell: the bit is already at the surface, from
    // roughing or from an earlier pass of this one.
    const clear = (r: number, c: number): boolean =>
      rows[r].levels[c] * maxDepth <= rideMM(r, c) + prevDown + 1e-6;
    // A row with nothing below what the previous pass reached gets clamped to
    // exactly the Z it is already sitting at, so re-tracing it cuts AIR for the
    // row's whole length — on a halftone, where most of an image is shallower than
    // one stepdown, that was most of every pass after the first. So is a row with
    // nothing to cut anywhere (photo background, or outside the boundary), on
    // EVERY pass including the first — the old first-pass rule rode the whole image
    // at the surface.
    const needsPass = (r: number): boolean =>
      ride
        ? rows[r].levels.some((_, c) => !clear(r, c))
        : rows[r].levels.some((lv) => lv * maxDepth > prevDown + 1e-9);
    // Blank = no material removed here: photo background (level 0 from the
    // threshold) or a cell outside the boundary (clipped to 0). The finish rides
    // a continuous Z, so a short blank fleck inside the subject is cheaper to
    // cross at the surface than to retract over; a long blank stretch is not.
    const blankEps = 1e-9;
    const isBlank = (r: number, c: number): boolean => rows[r].levels[c] <= blankEps;
    const gapMM = Math.max(0, (op.diameter ?? 0) * 2);
    // Across ground that is already finished the bit can also just carry on, with
    // nothing under it to cut. Lifting to safeZ and coming back down at the plunge
    // rate costs as much time as feeding this far, so a shorter stretch is ridden.
    const liftMM = (c: number, r: number): number =>
      op.plungeRate > 0 && op.feedrate > 0
        ? ((op.safeZ + rows[r].levels[c] * maxDepth) * op.feedrate) / op.plungeRate
        : 0;

    /**
     * Vertices for rows `from..to` as one continuous boustrophedon, equal-Z
     * merged — SPLIT wherever a steep cell interrupts it.
     *
     * Returns a list because a skipped cell breaks the snake exactly as a
     * skipped row does: feeding across the gap would plough through the wall the
     * contour passes are there to finish. Each run carries whether the gap
     * BEFORE it was blank surface — a blank gap is empty, so the tool can hop it
     * at a low clearance instead of retracting to safeZ.
     */
    const vertsFor = (
      from: number,
      to: number,
    ): { verts: { x: number; y: number; z: number }[]; hopLow: boolean }[] => {
      const runs: { verts: { x: number; y: number; z: number }[]; hopLow: boolean }[] = [];
      let verts: { x: number; y: number; z: number }[] = [];
      // The first run enters at safeZ (which clears fixtures). A blank gap leaves
      // nothing to clear, so the NEXT run may hop it low; steep walls and
      // already-cut ground keep full safeZ.
      let pendingHopLow = false;
      const flush = (): void => {
        if (verts.length > 0) runs.push({ verts, hopLow: pendingHopLow });
        verts = [];
      };
      for (let r = from; r <= to; r++) {
        const row = rows[r];
        // Keyed to the ROW index, not to emission order, so the snake keeps
        // alternating within a run however the runs happen to fall.
        const ltr = r % 2 === 0;
        const zAt = (c: number) =>
          Math.max(-row.levels[c] * maxDepth, -Math.min(rideMM(r, c) + down, maxDepth));
        const pushCell = (c: number): void => {
          const w = xfPoint(xf, (c + 0.5) * colPitch, row.y);
          verts.push({ x: w.x, y: w.y, z: zAt(c) });
        };
        for (let k = 0; k < cols; k++) {
          const c = ltr ? k : cols - 1 - k;
          if (steep.kind === "split" && steep.steep(r, c)) {
            flush();
            pendingHopLow = false;
            continue;
          }
          if (isBlank(r, c) && gapMM > 0) {
            // Break only on a blank STRETCH long enough that a retract + rapid
            // beats feeding across it at the surface. A single blank cell is a
            // surface fleck, ridden rather than broken (and it gives a gentle
            // entry into the next cut).
            let j = k;
            while (j < cols && isBlank(r, ltr ? j : cols - 1 - j)) j++;
            if (j - k >= 2 && (j - k) * colPitch >= gapMM) {
              flush();
              pendingHopLow = true;
              k = j - 1; // the loop's k++ lands just past the stretch
              continue;
            }
          }
          if (ride && clear(r, c)) {
            // Break on a stretch that is already finished, like the blank one above:
            // only where a retract beats feeding across. A short one is ridden at the
            // finished surface, where the bit has nothing to cut.
            let j = k;
            while (j < cols && clear(r, ltr ? j : cols - 1 - j)) j++;
            if (j - k >= 2 && (j - k) * colPitch >= Math.max(gapMM, liftMM(c, r))) {
              // Out onto the first finished cell, and in from the last one. There is
              // nothing to cut AT either, but the surface still climbs between each
              // and its neighbour, and a run that stops short of it leaves a sliver
              // standing along the foot of every wall.
              if (verts.length > 0) pushCell(c);
              flush();
              pendingHopLow = false;
              const on = ltr ? j : cols - 1 - j;
              if (j < cols && !(steep.kind === "split" && steep.steep(r, on)))
                pushCell(ltr ? j - 1 : cols - j);
              k = j - 1; // the loop's k++ lands just past the stretch
              continue;
            }
          }
          // Keep run boundaries and depth changes; drop interior collinear dots.
          const prev = ltr ? c - 1 : c + 1;
          const next = ltr ? c + 1 : c - 1;
          const z = zAt(c);
          const keep =
            k === 0 ||
            k === cols - 1 ||
            prev < 0 ||
            prev >= cols ||
            z !== zAt(prev) ||
            next < 0 ||
            next >= cols ||
            z !== zAt(next);
          // Lift the local (x, y) dot through the entity transform (rotation-aware).
          if (keep) pushCell(c);
        }
      }
      flush();
      return runs;
    };

    // Skipped rows break the snake, so each unbroken stretch is its own path
    // with its own approach — a feed move across the gap would plough a groove
    // through the rows in between.
    let r = 0;
    while (r < rows.length) {
      if (!needsPass(r)) {
        r++;
        continue;
      }
      let end = r;
      while (end + 1 < rows.length && needsPass(end + 1)) end++;
      const runs = vertsFor(r, end);
      r = end + 1;
      for (const run of runs) {
        const verts = run.verts;
        if (verts.length === 0) continue;
        const hop = run.hopLow ? RAMP_CLEAR : op.safeZ;
        lines.push(`G0 Z${Z(hop, zOff)}`);
        lines.push(`G0 X${X(verts[0].x, ox)} Y${Y(verts[0].y, oy)}`);
        lines.push(`G1 Z${Z(verts[0].z, zOff)} F${n(op.plungeRate)}`);
        for (let i = 1; i < verts.length; i++) {
          const v = verts[i];
          const f = i === 1 ? ` F${n(op.feedrate)}` : "";
          lines.push(`G1 X${X(v.x, ox)} Y${Y(v.y, oy)} Z${Z(v.z, zOff)}${f}`);
        }
      }
    }
  }

  // The steep half of the split: constant-Z contours of the same field, top
  // down. A single-point path would be a plunge that cuts nothing, so it is
  // dropped rather than posted.
  if (steep.kind === "split") {
    for (const path of steep.paths) {
      if (path.pts.length < 2) continue;
      const w0 = xfPoint(xf, path.pts[0].x, path.pts[0].y);
      lines.push(`G0 Z${Z(op.safeZ, zOff)}`);
      lines.push(`G0 X${X(w0.x, ox)} Y${Y(w0.y, oy)}`);
      lines.push(`G1 Z${Z(path.z, zOff)} F${n(op.plungeRate)}`);
      for (let i = 1; i < path.pts.length; i++) {
        const w = xfPoint(xf, path.pts[i].x, path.pts[i].y);
        const f = i === 1 ? ` F${n(op.feedrate)}` : "";
        lines.push(`G1 X${X(w.x, ox)} Y${Y(w.y, oy)}${f}`);
      }
    }
  }

  lines.push(`G0 Z${Z(op.safeZ, zOff)}`);
  return lines;
}

/**
 * ROUGH a greyscale relief in flat **Z-levels** with a coarse flat / bull-nose
 * tool, clearing the bulk down to a `finishAllowance` of stock that the relief
 * FINISH pass (an `engrave` op on the same image, ball-nose) then carves to shape.
 *
 * The image is resampled to a coarse grid at the roughing tool's stepover (a
 * fraction of its diameter, like a pocket), each cell standing for the HIGHEST
 * surface in it (`rasterFieldHighest`), and its final depth is
 * `−level·maxDepth` (darker = deeper). Roughing removes material down to
 * `finishZ + allowance` (capped at the stock top), in planes stepped down by
 * `stepdown`. At each plane `zP` the tool clears every cell whose rough surface
 * sits at or below the plane — a raster of straight runs (boustrophedon), hopping
 * over the gaps at a low clearance above the stock top (safe: nothing protrudes
 * above the stock). Because a deeper plane's cleared region is a subset of the
 * shallower one above it, the plunge at each run only cuts one `stepdown` of new
 * material — never a full-depth plunge.
 *
 * The op's depth / gamma / invert / flip should MATCH the finish op or the left
 * allowance won't be uniform; they're exposed on both ops for that reason.
 */
function reliefRoughImage(
  ent: RasterImageEntity,
  rawOp: CAMOperation,
  doc: CADDocument,
  ox: number,
  oy: number,
  zOff: number,
): string[] {
  // Same resolver as the finish pass — which is the point. The encoding is read
  // from the image both ops share, so it cannot be typed into one and not the other.
  const enc = reliefEncodingFor(ent, rawOp);
  const op = enc.op;
  const grid = getImageGrid(ent.imageId);
  if (!grid) return [`; NOTE: image (${ent.id}) pixels not loaded — skipped`];

  const maxDepth = Math.abs(op.depth);
  if (maxDepth <= 0)
    return [`; NOTE: relief roughing depth is 0 — set a cut depth; image ${ent.id} skipped`];
  const allowance = Math.max(0, op.finishAllowance ?? 0);
  if (maxDepth - allowance <= 1e-6)
    return [
      `; NOTE: relief depth (${maxDepth}mm) ≤ finish allowance (${allowance}mm) — nothing to rough; the finish pass cuts it all. image ${ent.id} skipped`,
    ];

  const stepdown = op.stepdown > 0 ? op.stepdown : maxDepth;
  // stepover is a fraction of tool diameter (like a pocket); the coarse raster
  // pitch is that radial engagement in mm.
  const pitch = Math.max(0.05, (op.stepover > 0 ? op.stepover : DEFAULTS.stepover) * op.diameter);

  // Coarse square grid at the tool's stepover.
  const field = rasterFieldHighest(grid, enc.field(pitch, pitch));
  if (field.rows.length === 0)
    return [
      `; NOTE: relief roughing produced nothing (blank or zero size) — image ${ent.id} skipped`,
    ];

  // Backs the allowance off the target and then dilates by the roughing tool's
  // own footprint — a ⌀6 end mill cannot drop into a 2mm-wide well however deep
  // the image says it is. Both are folded into the level, so a cell's level IS
  // the depth roughing may reach.
  const { cols, colPitch, rows } = clipReliefField(
    toolContactField(field, op, maxDepth, allowance),
    op,
    doc,
    ent,
  );
  const xf = makeRasterXf(ent.position, ent.angle);
  const lines: string[] = [];

  // Rest machining: cut only where the earlier, bigger tool left more than its
  // own staircase behind. The mask is constant across passes, which is what
  // preserves this emitter's standing invariant — a deeper plane's cut region is
  // a subset of the one above it, so each plunge only takes one stepdown of new
  // material even inside a rest region.
  const rest = reliefRest(field, op, maxDepth, stepdown, allowance);
  if (rest.kind === "not-larger")
    return [
      `; NOTE: rest machining needs a previous tool LARGER than this one ` +
        `(previous dia ${n(rest.prevDiameter)}mm, this dia ${n(op.diameter)}mm) — skipped`,
    ];
  if (rest.kind === "clear")
    return [
      `; NOTE: nothing to rest machine — a dia ${n(rest.prevDiameter)}mm tool already reached ` +
        `everything this dia ${n(op.diameter)}mm one could take on this relief`,
    ];
  if (rest.kind === "mask")
    lines.push(
      `; rest machining after dia ${n(rest.prevDiameter)}mm (assumed flat): ${rest.cells} of ` +
        `${rest.total} cells hold more than one ${n(stepdown)}mm stepdown, deepest ` +
        `${n(rest.maxLeftoverMM)}mm`,
    );

  if (op.toolType === "v-bit" || op.toolType === "ball-nose" || op.toolType === "tapered-ball-nose")
    lines.push(
      `; NOTE: roughing with a ${op.toolType} works but is slow — a flat or bull-nose end mill clears bulk faster (save the finishing bit for the finish pass)`,
    );

  // Rough surface per cell. The allowance and the tool footprint are already in
  // the level (see above), and 0 still means "leave at the stock top, never cut".
  const roughSurf = (level: number) => -level * maxDepth;
  const deepest = -(maxDepth - allowance); // deepest plane needed
  const nPasses = Math.max(1, Math.ceil((maxDepth - allowance) / stepdown));
  const RC = RAMP_CLEAR; // hop height above stock top
  const eps = levelDepthEps(maxDepth); // levels are float32 — see the helper

  lines.push(`G0 Z${Z(op.safeZ, zOff)}`);
  let firstRun = true; // first traverse clears fixtures at safeZ
  for (let p = 1; p <= nPasses; p++) {
    const zP = Math.max(-p * stepdown, deepest); // this pass's flat cutting plane
    const zPrev = p === 1 ? RC : Math.max(-(p - 1) * stepdown, deepest); // cleared floor just above zP
    for (let r = 0; r < rows.length; r++) {
      const row = rows[r];
      const ltr = r % 2 === 0;
      // Emit runs of consecutive in-mask cells; runFrom is the scan-order START.
      let runFrom = -1,
        runTo = -1;
      const flush = () => {
        if (runFrom < 0) return;
        const a = xfPoint(xf, (runFrom + 0.5) * colPitch, row.y); // cut runFrom → runTo (boustrophedon)
        const b = xfPoint(xf, (runTo + 0.5) * colPitch, row.y);
        const hop = firstRun ? op.safeZ : RC;
        lines.push(`G0 Z${Z(hop, zOff)}`); // lift over the gap
        lines.push(`G0 X${X(a.x, ox)} Y${Y(a.y, oy)}`);
        if (zPrev !== hop) lines.push(`G0 Z${Z(zPrev, zOff)}`); // rapid down onto the prior-pass floor
        // Enter with a ramp along the run (spreads the plunge load off the tool tip)
        // when there's length for it; otherwise a short run just plunges straight.
        const L = Math.hypot(b.x - a.x, b.y - a.y);
        const rampDist =
          (zPrev - zP) / Math.tan((rampAngleDeg(op, ROUGH_RAMP_DEG) * Math.PI) / 180);
        if (L > rampDist && rampDist > 1e-6) {
          const t = rampDist / L; // ramp to full depth over rampDist of a→b
          const rx = a.x + (b.x - a.x) * t,
            ry = a.y + (b.y - a.y) * t;
          lines.push(`G1 X${X(rx, ox)} Y${Y(ry, oy)} Z${Z(zP, zOff)} F${n(op.plungeRate)}`); // descending ramp
          lines.push(`G1 X${X(b.x, ox)} Y${Y(b.y, oy)} F${n(op.feedrate)}`); // flat cut remainder
        } else {
          lines.push(`G1 Z${Z(zP, zOff)} F${n(op.plungeRate)}`); // too short to ramp — straight plunge
          lines.push(`G1 X${X(b.x, ox)} Y${Y(b.y, oy)} F${n(op.feedrate)}`);
        }
        firstRun = false;
        runFrom = runTo = -1;
      };
      for (let k = 0; k < cols; k++) {
        const c = ltr ? k : cols - 1 - k;
        if (roughSurf(row.levels[c]) <= zP + eps && (rest.kind !== "mask" || rest.keep(r, c))) {
          // material present at this plane, and this operation's to take
          if (runFrom < 0) runFrom = c;
          runTo = c;
        } else flush();
      }
      flush();
    }
  }
  lines.push(`G0 Z${Z(op.safeZ, zOff)}`);
  return lines;
}

// --- drill -------------------------------------------------------------------

/** Re-entry clearance above the previous peck bottom before feeding again, mm. */
const PECK_CLEAR = 0.5;

// Drill one hole. The tool is assumed already at safe Z (the caller emits a
// single retract before the first hole), so we don't re-retract on entry — that
// produced a redundant duplicate `G0 Z<safe>` between holes. With a peck depth
// the hole is cut in increments, fully retracting to safe Z between pecks to
// clear chips (G83-style); otherwise it's a single full-depth plunge.
function drillPoint(
  cx: number,
  cy: number,
  op: CAMOperation,
  ox: number,
  oy: number,
  zOff: number,
): string[] {
  const lines = [`G0 X${X(cx, ox)} Y${Y(cy, oy)}`];
  const peck = op.peckDepth ?? 0;
  // The hole starts here, not at the surface — drilling through a pocket floor
  // means the top `|start|` mm is already gone. Both the peck ladder and the
  // single plunge measure from it, and the rapid below skips the air.
  const start = startDepthOf(op);
  // The end of the drill's point, which is below `depth` when the toolpath asks for that.
  const bottom = drillBottom(op);
  // The material this hole actually goes through. The peck increment is compared
  // against THIS, not the full depth: a 2mm peck on a 3mm hole starting 2mm down
  // has 1mm to cut and is a single plunge, not two.
  const span = Math.abs(bottom) - Math.abs(start);
  // Rapid down through the cleared air to just above the start, so the plunge
  // feedrate is spent on material. Suppressed at the surface, where it would put
  // a redundant hop above the stock into every drill program ever posted.
  const approach = (): void => {
    if (start < 0) lines.push(`G0 Z${Z(start + PECK_CLEAR, zOff)}`);
  };

  if (peck <= 0 || peck >= span) {
    // Single plunge to full depth.
    approach();
    lines.push(`G1 Z${Z(bottom, zOff)} F${n(op.plungeRate)}`);
    lines.push(`G0 Z${Z(op.safeZ, zOff)}`);
    return lines;
  }

  // Peck: feed one increment, full-retract to safe Z to clear chips, rapid back
  // to just above the last bottom, repeat until full depth.
  let z = start; // current bottom (descends toward `bottom`, which is negative)
  let first = true;
  while (z > bottom + 1e-9) {
    const next = Math.max(bottom, z - peck);
    // Every re-entry rapids back down to the last bottom; the first one rapids to
    // the start depth for the same reason, and only when there is air to skip.
    if (!first) lines.push(`G0 Z${Z(z + PECK_CLEAR, zOff)}`);
    else approach();
    lines.push(`G1 Z${Z(next, zOff)} F${n(op.plungeRate)}`);
    lines.push(`G0 Z${Z(op.safeZ, zOff)}`);
    z = next;
    first = false;
  }
  return lines;
}

// --- chamfer (V-bevel along an edge) -----------------------------------------

/** Offset a closed chamfer contour per `chamferSide` ("on" = centred, no offset). */
function chamferOffsets(verts: Vec2[], op: CAMOperation): Vec2[][] {
  const side = op.chamferSide ?? "on";
  if (side === "on") return [verts];
  const ccw = signedArea(verts) >= 0 ? verts : [...verts].reverse();
  const d = side === "outside" ? (op.chamferWidth ?? 0) : -(op.chamferWidth ?? 0);
  const offs = offsetPolygon(ccw, d);
  return offs.length ? offs : [verts];
}

/**
 * Trace a closed contour at the derived depth, but taper the bevel to the surface
 * at each sharp inside corner — the V-bit tip is pulled up into the corner so the
 * two bevel faces meet at a crisp point instead of a rounded fillet.
 */
function chamferContourSharp(
  verts: Vec2[],
  op: CAMOperation,
  ox: number,
  oy: number,
  zOff: number,
): string[] {
  const ccw = signedArea(verts) >= 0 ? verts : [...verts].reverse();
  if (ccw.length < 3) return [];
  const seq = chamferSharpSequence(ccw, op.chamferWidth ?? 0);
  const cop = { ...op, depth: chamferDepth(op) };
  const lines: string[] = [];

  // The surface the corner lift returns to. Z0 for an ordinary chamfer, but on a
  // bevel cut into a pocket floor it is that floor — lifting to Z0 there would
  // pull the tip clear of the work and round the corner it exists to sharpen.
  const surfaceZ = startDepthOf(cop);
  for (const z of depthPasses(cop)) {
    const zOf = (p: { lift: boolean }) => (p.lift ? surfaceZ : z); // lift = up to the surface
    lines.push(`G0 Z${Z(op.safeZ, zOff)}`);
    lines.push(`G0 X${X(seq[0].x, ox)} Y${Y(seq[0].y, oy)}`);
    addAll(lines, approachStart(cop, zOff));
    lines.push(`G1 Z${Z(zOf(seq[0]), zOff)} F${n(op.plungeRate)}`);
    for (let i = 1; i < seq.length; i++) {
      const f = i === 1 ? ` F${n(op.feedrate)}` : "";
      lines.push(`G1 X${X(seq[i].x, ox)} Y${Y(seq[i].y, oy)} Z${Z(zOf(seq[i]), zOff)}${f}`);
    }
    lines.push(`G1 X${X(seq[0].x, ox)} Y${Y(seq[0].y, oy)} Z${Z(zOf(seq[0]), zOff)}`); // close
  }
  lines.push(`G0 Z${Z(op.safeZ, zOff)}`);
  return lines;
}

/** Chamfer a closed contour: trace the (optionally offset) edge at the derived depth. */
function chamferPolygon(
  verts: Vec2[],
  op: CAMOperation,
  ox: number,
  oy: number,
  zOff: number,
): string[] {
  const cop = { ...op, depth: chamferDepth(op) };
  const lines: string[] = [];
  for (const path of chamferOffsets(verts, op))
    lines.push(
      ...(op.sharpenCorners
        ? chamferContourSharp(path, op, ox, oy, zOff)
        : engravePoints(path, true, cop, ox, oy, zOff)),
    );
  return lines;
}

/** Chamfer a circle: trace a circle shifted per side at the derived depth. */
function chamferCircle(
  cx: number,
  cy: number,
  r: number,
  op: CAMOperation,
  ox: number,
  oy: number,
  zOff: number,
): string[] {
  const cop = { ...op, depth: chamferDepth(op) };
  const w = op.chamferWidth ?? 0;
  const radius =
    op.chamferSide === "outside" ? r + w : op.chamferSide === "inside" ? Math.max(0.01, r - w) : r;
  return engraveCircle(cx, cy, radius, cop, ox, oy, zOff);
}

// --- v-carve -----------------------------------------------------------------

/**
 * Emit G-code for one carved region: peel it into depth passes (shallow→deep)
 * and follow each pass's contours at its depth.
 *
 * Between contours the bit retracts to `safeZ` by default. If the op opts in via
 * `vHopClearance` (mm above the stock surface), the *in-region* hops use that low
 * height instead — saving the full-height retract between every nested ring (a
 * big air-time win on text/concentric peels). That trade is the user's to make:
 * a low hop only clears the stock the rapid passes over, NOT a hold-down clamp or
 * fixture standing above the stock within the carve's footprint — which is why it
 * is off unless asked for. The first approach and final park always use `safeZ`.
 */
function emitVCarvePasses(
  passes: VCarvePass[],
  op: CAMOperation,
  ox: number,
  oy: number,
  zOff: number,
): string[] {
  if (passes.length === 0) return [];
  const lines: string[] = [];
  // In-region hop height: the opted-in low clearance, else a full safe-Z retract.
  // The low hop is measured from the surface being CARVED, so a carve on a pocket
  // floor hops just above that floor instead of climbing out of the pocket every
  // ring. It trades the "nothing stands above the stock here" assumption for
  // "nothing stands above the pocket floor here", which is the weaker claim.
  const start = startDepthOf(op);
  const hopZ = op.vHopClearance && op.vHopClearance > 0 ? start + op.vHopClearance : op.safeZ;
  let first = true;
  for (const pass of passes) {
    for (const loop of pass.loops) {
      if (loop.length < 2) continue;
      const s = loop[0];
      lines.push(`G0 Z${Z(first ? op.safeZ : hopZ, zOff)}`);
      lines.push(`G0 X${X(s.x, ox)} Y${Y(s.y, oy)}`);
      // Only from a full retract: the low hop already sits just above the floor.
      if (first) addAll(lines, approachStart(op, zOff));
      lines.push(`G1 Z${Z(pass.depth, zOff)} F${n(op.plungeRate)}`);
      for (let i = 1; i < loop.length; i++) {
        const f = i === 1 ? ` F${n(op.feedrate)}` : "";
        lines.push(`G1 X${X(loop[i].x, ox)} Y${Y(loop[i].y, oy)}${f}`);
      }
      lines.push(`G1 X${X(s.x, ox)} Y${Y(s.y, oy)}`); // close the ring
      first = false;
    }
  }
  lines.push(`G0 Z${Z(op.safeZ, zOff)}`);
  return lines;
}

function vcarveRegionGcode(
  region: CarveRegion,
  op: CAMOperation,
  ox: number,
  oy: number,
  zOff: number,
): string[] {
  return emitVCarvePasses(
    vcarveRegion(region.outer, region.holes, vcarveParamsForOp(op)),
    op,
    ox,
    oy,
    zOff,
  );
}

/**
 * Carve one side of a v-carve inlay. The female is the design as drawn; the male
 * is the same design wrapped in a boundary (drawn or generated) and mirrored, so
 * the plug is the correct hand once flipped. Both flanks come off the same
 * V-bit, so the params differ only by the fit (startDepth/maxDepth) that
 * inlayParamsForOp states.
 */
function inlayRegionGcode(
  op: CAMOperation,
  doc: CADDocument,
  side: "female" | "male",
  ox: number,
  oy: number,
  zOff: number,
): string[] {
  const entityMap = machinableEntityMap(doc);
  const contours: Vec2[][] = [];
  const lines: string[] = [];
  // A drawn boundary can only come from a closed, explicit (non-text) entity.
  // Regions, text glyphs and chained open curves cannot be one, so for those
  // sources force a generated boundary — otherwise a counter (hole) inside the
  // design is mistaken for a drawn boundary and the male clears the design.
  let canCarryBoundary = false;

  // Picked regions take precedence (they carry counters as holes).
  if (op.regions && op.regions.length > 0) {
    const loops = collectClosedLoops(doc.entities);
    for (const ref of op.regions) {
      if (areaIsHidden(doc, ref)) {
        lines.push(`; NOTE: inlay region ${describeRegionRef(ref)} is hidden, so it is not cut`);
        continue;
      }
      const region = resolveRegion(ref, loops);
      if (region) {
        contours.push(region.outer);
        contours.push(...region.holes);
      }
    }
  } else {
    const chainedIds = new Set<string>();
    const curveEnts = op.entityIds
      .map((id) => entityMap.get(id))
      .filter((e): e is Entity => !!e && !(e as Entity).isConstruction);
    if (curveEnts.length > 0) {
      const { loops } = chainOpenCurvesIntoLoops(curveEnts);
      for (const { verts, ids } of loops) {
        contours.push(verts);
        for (const id of ids) chainedIds.add(id);
      }
    }
    for (const id of op.entityIds) {
      if (chainedIds.has(id)) continue;
      const ent = entityMap.get(id);
      if (!ent || ent.isConstruction) continue;
      if (ent instanceof TextEntity) {
        contours.push(...textToContours(ent).map((c) => c.points));
      } else if (ent instanceof RectEntity) {
        canCarryBoundary = true;
        contours.push(ent.outlinePoints());
      } else if (ent instanceof PolylineEntity && ent.closed) {
        canCarryBoundary = true;
        contours.push(ent.outlinePoints());
      } else if (ent instanceof CircleEntity) {
        canCarryBoundary = true;
        const nSegs = circleSegments(ent.radius);
        contours.push(
          Array.from({ length: nSegs }, (_, i) => {
            const a = (i / nSegs) * 2 * Math.PI;
            return {
              x: ent.center.x + ent.radius * Math.cos(a),
              y: ent.center.y + ent.radius * Math.sin(a),
            };
          }),
        );
      }
    }
  }

  if (contours.length === 0)
    return [
      ...lines,
      "; NOTE: v-carve inlay needs closed shapes (text, rect, circle, closed polyline, or a picked region) — nothing to carve",
    ];

  for (const region of inlayRegions(contours, side, inlayMarginForOp(op), {
    forceBoundary: !canCarryBoundary,
  })) {
    lines.push(
      ...emitVCarvePasses(
        vcarveRegion(region.outer, region.holes, inlayParamsForOp(op, side)),
        op,
        ox,
        oy,
        zOff,
      ),
    );
  }
  return lines;
}

// --- toolpath body (no spindle/tool-change preamble) -------------------------

function toolpathBody(
  op: CAMOperation,
  opsBefore: CAMOperation[],
  doc: CADDocument,
  ox: number,
  oy: number,
  zOff: number,
  pp: PostProcessor,
  /** Machine travel envelope, for facing the bed. Absent when unconfigured. */
  bed?: { width: number; height: number } | null,
  /** Inlay only: which board this pass emits. Default "female". */
  inlaySide: "female" | "male" = "female",
  /** Drag knife only: where the blade points, carried across knife toolpaths. */
  blade: BladeState = { dir: { ...BLADE_LOADED } },
): string[] {
  const lines: string[] = [];
  const entityMap = machinableEntityMap(doc);

  // Without this it would be cut as whatever branch it falls into: a profile.
  const type: string = op.type;
  if (!isKnownOpType(type)) return [`; NOTE: unknown toolpath type "${type}" — skipped`];

  // A tufting toolpath has no tool and no depth; only a tufting document posts
  // it (tuftgcode.ts). Here — a machine-type change after it was made — it is
  // skipped and said so, never cut as whatever branch it would fall into.
  if (op.type === "tuft-line" || op.type === "tuft-fill")
    return ["; NOTE: tufting toolpath — set the machine type to Tufting to post it; skipped"];

  // A drag knife follows lines with its holder offset and swivelled at corners
  // so the trailing tip lands on the drawing — nothing below applies to it.
  if (op.type === "drag-knife") return dragKnifeGcode(op, doc, ox, oy, zOff, blade);

  // Inside threads, in holes another toolpath makes first (cam/threadOp.ts).
  if (op.type === "thread")
    return threadGcode(op, holesOf(op, doc), doc.isRotary, ox, oy, zOff);

  // A chamfer needs a V-bit (the bevel angle comes from the tool) and a width.
  if (op.type === "chamfer") {
    if (op.toolType !== "v-bit") return [`; NOTE: chamfer requires a V-bit tool — skipped`];
    if ((op.chamferWidth ?? 0) <= 0) return [`; NOTE: chamfer width is 0 — skipped`];
    // A V-bit can only cut a face as wide as its cutting radius (the half of the
    // cutting diameter at the top of the V); past that the requested bevel runs
    // off the cutting edge into the shank.
    const cuttingR = op.diameter / 2;
    if ((op.chamferWidth ?? 0) > cuttingR)
      lines.push(
        `; NOTE: chamfer face ${op.chamferWidth}mm exceeds the V-bit's cutting radius ${n(cuttingR)}mm (⌀${op.diameter}mm cutting diameter) — the bit can't cut a face this wide; use a larger-diameter bit or reduce the width`,
      );
    const d = chamferDepth(op);
    if (-d > doc.stockThickness)
      lines.push(
        `; NOTE: chamfer depth ${n(-d)}mm exceeds stock thickness ${n(doc.stockThickness)}mm — reduce the chamfer width or use a wider-angle bit`,
      );
    lines.push(
      `; Chamfer: ⌀ V-bit ${op.vAngle ?? 60}° · face ${op.chamferWidth}mm → depth ${n(d)}mm (${op.chamferSide ?? "on"})`,
    );
  }

  // A v-carve needs a V-bit — the slope of the cut comes from the bit's angle.
  if (op.type === "vcarve" && op.toolType !== "v-bit")
    return [`; NOTE: v-carve requires a V-bit tool — skipped`];

  // An inlay is two carves from one op — this pass emits the requested board.
  if (op.type === "inlay") {
    if (op.toolType !== "v-bit") return ["; NOTE: v-carve inlay requires a V-bit tool — skipped"];
    addAll(lines, inlayRegionGcode(op, doc, inlaySide, ox, oy, zOff));
    return lines;
  }

  // Region v-carves: resolve each parametric region against live geometry (its
  // enclosed loops become counters/holes) and peel-carve it. Mirrors region
  // pockets and supersedes any entity-based fallback for picked regions.
  if (op.type === "vcarve" && op.regions && op.regions.length > 0) {
    const loops = collectClosedLoops(doc.entities);
    for (const ref of op.regions) {
      if (areaIsHidden(doc, ref)) {
        lines.push(`; NOTE: v-carve region ${describeRegionRef(ref)} is hidden, so it is not cut`);
        continue;
      }
      const region = resolveRegion(ref, loops);
      if (!region) {
        lines.push(
          `; NOTE: v-carve region ${describeRegionRef(ref)} could not be resolved — its boundary ids must name existing geometry forming closed loop(s) — skipped`,
        );
        continue;
      }
      lines.push(
        ...vcarveRegionGcode({ outer: region.outer, holes: region.holes }, op, ox, oy, zOff),
      );
    }
    return lines;
  }

  // On the line follows every line the op names — open or closed, drawn as one
  // shape or as pieces that meet end to end — which the closed-shape machinery
  // below cannot (it skips an open line with a note). See profileOnLineGcode.
  if (op.type === "profile" && op.side === "on")
    return profileOnLineGcode(op, doc, ox, oy, zOff, entityMap);

  // Facing takes its extent from the job, not from geometry — it is the one
  // operation with nothing drawn to point at, so it is handled before the loop
  // over entityIds below (which would find none and emit nothing).
  if (op.type === "face") {
    return faceSurface(op, doc, ox, oy, zOff, bed);
  }

  // Region pockets: resolve each parametric region against live geometry and
  // pocket it (enclosed loops become islands). Supersedes the legacy
  // entityIds/islandIds pocket path.
  if (op.type === "pocket" && op.regions && op.regions.length > 0) {
    const loops = collectClosedLoops(doc.entities);
    for (const ref of op.regions) {
      if (areaIsHidden(doc, ref)) {
        lines.push(`; NOTE: pocket region ${describeRegionRef(ref)} is hidden, so it is not cut`);
        continue;
      }
      const region = resolveRegion(ref, loops);
      if (!region) {
        lines.push(
          `; NOTE: pocket region ${describeRegionRef(ref)} could not be resolved — its boundary ids must name existing geometry forming closed loop(s) — skipped`,
        );
        continue;
      }
      addAll(lines, pocketPolygon(region.outer, region.holes, op, ox, oy, zOff));
    }
    return lines;
  }

  // Collect island polygons for pocket operations.
  const islandSet = new Set(op.islandIds ?? []);
  const islands: Vec2[][] = [];
  if (op.type === "pocket" && islandSet.size > 0) {
    const standing = islandEntityMap(doc);
    for (const id of islandSet) {
      const e = standing.get(id);
      if (!e || e.isConstruction) continue;
      if (e instanceof CircleEntity) {
        const nSegs = circleSegments(e.radius);
        islands.push(
          Array.from({ length: nSegs }, (_, i) => {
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
    // Also chain any line segments in the island set into closed polygons.
    const islandLineEnts = [...islandSet]
      .map((id) => standing.get(id))
      .filter((e): e is LineEntity => e instanceof LineEntity && !e.isConstruction);
    for (const { verts } of chainLinesIntoPolygons(islandLineEnts).polygons) islands.push(verts);
    lines.push(`; islands: ${islands.length} polygon(s) from ${islandSet.size} entity id(s)`);
  }

  // For profile/pocket/chamfer ops, chain the selected open curves (lines,
  // arcs, beziers, open polylines) into closed loops and cut each loop as one
  // contour — so a rounded-rectangle outline authored as 4 lines + 4 fillet
  // arcs profiles as a single closed shape. Loose lines never cut alone and
  // are noted; other unchained open curves fall through to the per-entity
  // handling below (e.g. chamfer's open-edge bevel).
  const chainedIds = new Set<string>();
  if (
    op.type === "profile" ||
    op.type === "pocket" ||
    op.type === "chamfer" ||
    op.type === "vcarve"
  ) {
    const candidates = op.entityIds
      .filter((id) => !islandSet.has(id))
      .map((id) => entityMap.get(id))
      .filter((e): e is Entity => !!e && !e.isConstruction);
    const { loops, leftover } = chainOpenCurvesIntoLoops(candidates);
    const orderedLoops =
      loops.length > 1
        ? orderEntitiesByProximity(loops, (l) => l.verts[0] ?? { x: 0, y: 0 }, { x: ox, y: oy })
        : loops;
    for (const { verts, ids } of orderedLoops) {
      if (op.type === "pocket") addAll(lines, pocketPolygon(verts, islands, op, ox, oy, zOff));
      else if (op.type === "chamfer") addAll(lines, chamferPolygon(verts, op, ox, oy, zOff));
      else if (op.type === "vcarve")
        addAll(lines, vcarveRegionGcode({ outer: verts, holes: [] }, op, ox, oy, zOff));
      else
        lines.push(
          ...profilePolygon(verts, op, ox, oy, zOff, doc.stockThickness, outlineKeepOut(verts, doc.stockThickness)),
        );
      for (const id of ids) chainedIds.add(id);
    }
    // A profile beside an open line: outside runs the tool to the LEFT of the
    // drawing direction, inside to the RIGHT (cam/openOffset.ts). Everything
    // left over here is an open curve, so it is all cut, none skipped.
    if (op.type === "profile" && leftover.length > 0) {
      const ids = leftover.map((e) => e.id);
      for (const id of ids) chainedIds.add(id);
      const { paths, notes } = profileOpenLinePaths(op, doc, ids);
      for (const note of notes) lines.push(`; NOTE: ${note}`);
      if (op.tabs?.enabled && paths.length > 0)
        lines.push(
          `; NOTE: ${paths.length} open line(s) cut without tabs — a tab bridges a closed shape; close the shape to hold it with tabs`,
        );
      const ordered =
        paths.length > 1 ? orderEntitiesByProximity(paths, (p) => p[0], { x: ox, y: oy }) : paths;
      for (const p of ordered) addAll(lines, openLineGcode(p, op, ox, oy, zOff, openSideSign(op)));
    }
    const looseLines = leftover.filter((e): e is LineEntity => e instanceof LineEntity);
    if (op.type !== "profile" && looseLines.length > 0) {
      lines.push(
        `; NOTE: ${looseLines.length} selected line(s) do not form a closed polygon — skipped`,
      );
      for (const e of looseLines) chainedIds.add(e.id);
    }
  }

  // Drilling: collect all drill circle entities, optimize rapid traverse with TSP solver,
  // and emit peck/plunge cycles in the shortest-travel sequence.
  if (op.type === "drill") {
    const circles = op.entityIds
      .filter((id) => !islandSet.has(id))
      .map((id) => entityMap.get(id))
      .filter((e): e is CircleEntity => e instanceof CircleEntity && !e.isConstruction);

    if (circles.length > 0) {
      const past = drillPastDepth(op);
      if (past > 0) lines.push(`; Drill point goes ${n(past)}mm below that depth, so the hole is full width down to it`);
      lines.push(`G0 Z${Z(op.safeZ, zOff)}`);
      const orderedCircles = orderDrillPoints(circles, (c) => c.center, { x: ox, y: oy });
      for (const ent of orderedCircles) {
        addAll(lines, drillPoint(ent.center.x, ent.center.y, op, ox, oy, zOff));
      }
    }
    return lines;
  }

  const unchainedIds = op.entityIds.filter((id) => !chainedIds.has(id) && !islandSet.has(id));
  const candidateEnts = unchainedIds
    .map((id) => entityMap.get(id))
    .filter((e): e is Entity => !!e && !e.isConstruction);

  const getEntityAnchor = (ent: Entity): Vec2 => {
    if (ent instanceof CircleEntity) return ent.center;
    if (ent instanceof RectEntity) return ent.outlinePoints()[0] ?? ent.minPt;
    if (ent instanceof PolylineEntity) return ent.points[0] ?? { x: 0, y: 0 };
    if (ent instanceof LineEntity) return ent.a;
    if (ent instanceof ArcEntity) return ent.startPoint;
    if (ent instanceof BezierEntity) return ent.p0;
    if (ent instanceof TextEntity) return ent.position;
    if (ent instanceof RasterImageEntity) return ent.position;
    return { x: 0, y: 0 };
  };

  const orderedEntities =
    candidateEnts.length > 1
      ? orderEntitiesByProximity(candidateEnts, getEntityAnchor, { x: ox, y: oy })
      : candidateEnts;

  for (const ent of orderedEntities) {
    // Expand TextEntity to glyph contours and re-dispatch
    if (ent instanceof TextEntity) {
      const contours = textToContours(ent);
      if (contours.length === 0) {
        lines.push(`; NOTE: text "${ent.text}" — font not loaded or no glyphs`);
        continue;
      }
      // V-carve and pocket need the glyphs grouped into solids-with-counters so the holes
      // (e.g. the centre of an "O") are carved as holes, not filled.
      if (op.type === "vcarve" || op.type === "pocket") {
        for (const region of groupContoursIntoRegions(contours.map((c) => c.points))) {
          if (op.type === "vcarve") addAll(lines, vcarveRegionGcode(region, op, ox, oy, zOff));
          else
            lines.push(
              ...pocketPolygon(region.outer, [...region.holes, ...islands], op, ox, oy, zOff),
            );
        }
        continue;
      }
      for (const c of contours) {
        if (op.type === "engrave")
          addAll(lines, engravePoints(c.points, c.closed, op, ox, oy, zOff));
        else if (op.type === "chamfer" && c.closed)
          addAll(lines, chamferPolygon(c.points, op, ox, oy, zOff));
        else if (op.type === "profile" && c.closed)
          addAll(lines, profilePolygon(c.points, op, ox, oy, zOff, doc.stockThickness));
      }
      continue;
    }

    // V-carve a directly-selected closed shape as a region with no holes. (Picked
    // regions with counters go through the region block above.)
    if (op.type === "vcarve") {
      let outer: Vec2[] | null = null;
      if (ent instanceof RectEntity) outer = ent.outlinePoints();
      else if (ent instanceof PolylineEntity && ent.closed) outer = ent.outlinePoints();
      else if (ent instanceof CircleEntity) {
        const nSegs = circleSegments(ent.radius);
        outer = Array.from({ length: nSegs }, (_, i) => {
          const a = (i / nSegs) * 2 * Math.PI;
          return {
            x: ent.center.x + ent.radius * Math.cos(a),
            y: ent.center.y + ent.radius * Math.sin(a),
          };
        });
      }
      if (outer) addAll(lines, vcarveRegionGcode({ outer, holes: [] }, op, ox, oy, zOff));
      else
        lines.push(
          `; NOTE: v-carve needs a closed shape (rect, circle, closed polyline, text, or a picked region) — entity ${ent.id} skipped`,
        );
      continue;
    }

    if (op.type === "chamfer") {
      const cop = { ...op, depth: chamferDepth(op) };
      if (ent instanceof CircleEntity)
        addAll(lines, chamferCircle(ent.center.x, ent.center.y, ent.radius, op, ox, oy, zOff));
      else if (ent instanceof RectEntity)
        addAll(lines, chamferPolygon(ent.outlinePoints(), op, ox, oy, zOff));
      else if (ent instanceof PolylineEntity && ent.closed)
        addAll(lines, chamferPolygon(ent.outlinePoints(), op, ox, oy, zOff));
      else if (ent instanceof PolylineEntity)
        addAll(lines, engravePoints(ent.outlinePoints(), false, cop, ox, oy, zOff)); // open edge, centred
      else if (ent instanceof LineEntity)
        addAll(lines, engravePoints([ent.a, ent.b], false, cop, ox, oy, zOff));
      else if (ent instanceof ArcEntity) addAll(lines, engraveArc(ent, cop, ox, oy, zOff));
      else if (ent instanceof BezierEntity)
        addAll(lines, pp.engraveBezier(ent.p0, ent.p1, ent.p2, ent.p3, cop, ox, oy, zOff));
      continue;
    }

    if (op.type === "relief-rough") {
      if (ent instanceof RasterImageEntity)
        // Append element-wise (not push(...)): roughing can emit 100k+ lines.
        for (const l of reliefRoughImage(ent, op, doc, ox, oy, zOff)) lines.push(l);
      else
        lines.push(
          `; NOTE: relief roughing targets a greyscale image — entity ${ent.id} (${ent.type}) skipped`,
        );
      continue;
    }

    if (op.type === "engrave") {
      if (ent instanceof RasterImageEntity) {
        const priorOps = opsBefore.filter(
          (p) => p.type === "relief-rough" && p.entityIds.includes(ent.id),
        );
        // Append element-wise, NOT push(...): a relief can emit 100k+ lines and
        // spreading that as call args overflows the stack (same trap as laser).
        for (const l of reliefImage(ent, op, doc, priorOps, ox, oy, zOff)) lines.push(l);
      } else if (ent instanceof LineEntity)
        addAll(lines, engravePoints([ent.a, ent.b], false, op, ox, oy, zOff));
      else if (ent instanceof CircleEntity)
        addAll(lines, engraveCircle(ent.center.x, ent.center.y, ent.radius, op, ox, oy, zOff));
      else if (ent instanceof RectEntity)
        addAll(lines, engravePoints(ent.outlinePoints(), true, op, ox, oy, zOff));
      else if (ent instanceof PolylineEntity)
        addAll(lines, engravePoints(ent.outlinePoints(), ent.closed, op, ox, oy, zOff));
      else if (ent instanceof ArcEntity) addAll(lines, engraveArc(ent, op, ox, oy, zOff));
      else if (ent instanceof BezierEntity)
        addAll(lines, pp.engraveBezier(ent.p0, ent.p1, ent.p2, ent.p3, op, ox, oy, zOff));
      // A Pen curve and an ellipse were accepted by the dialog and then matched
      // none of the branches above, so they posted NOTHING — no cut, no note.
      else if (ent instanceof PolyBezierEntity)
        addAll(lines, engravePoints(ent.outlinePoints(), ent.closed, op, ox, oy, zOff));
      else if (ent instanceof EllipseEntity)
        addAll(lines, engravePoints(ent.outlinePoints(), true, op, ox, oy, zOff));
      continue;
    }

    // profile / pocket
    if (op.type === "pocket") {
      if (ent instanceof CircleEntity)
        lines.push(
          ...pocketCircle(ent.center.x, ent.center.y, ent.radius, islands, op, ox, oy, zOff),
        );
      else if (ent instanceof RectEntity)
        addAll(lines, pocketPolygon(ent.outlinePoints(), islands, op, ox, oy, zOff));
      else if (ent instanceof PolylineEntity && ent.closed)
        addAll(lines, pocketPolygon(ent.outlinePoints(), islands, op, ox, oy, zOff));
      else if (ent instanceof ArcEntity)
        lines.push(
          `; NOTE: arc (${ent.id}) skipped — pocket requires a closed region (use a closed loop or region pick)`,
        );
    } else {
      if (ent instanceof CircleEntity)
        lines.push(
          ...profileCircle(
            ent.center.x,
            ent.center.y,
            ent.radius,
            op,
            ox,
            oy,
            zOff,
            doc.stockThickness,
          ),
        );
      else if (ent instanceof RectEntity)
        lines.push(
          ...profilePolygon(ent.outlinePoints(), op, ox, oy, zOff, doc.stockThickness, jointKeepOut(ent, doc.stockThickness)),
        );
      else if (ent instanceof PolylineEntity && ent.closed)
        lines.push(
          ...profilePolygon(ent.outlinePoints(), op, ox, oy, zOff, doc.stockThickness, jointKeepOut(ent, doc.stockThickness)),
        );
      else if (ent instanceof PolylineEntity)
        lines.push(`; NOTE: open polyline (${ent.id}) skipped — profile requires closed geometry`);
      else if (ent instanceof LineEntity)
        lines.push("; NOTE: open line skipped — profile requires closed geometry");
      else if (ent instanceof ArcEntity)
        lines.push(
          `; NOTE: arc (${ent.id}) skipped — profile requires closed geometry (use engrave for an open arc)`,
        );
      else if (ent instanceof BezierEntity)
        lines.push(`; NOTE: bezier (${ent.id}) skipped in profile — beziers are open paths`);
    }
  }
  return lines;
}

// --- main entry --------------------------------------------------------------

export interface GCodeOptions {
  /** Machine-wide custom lines injected after the G21/G90/G17 setup block. */
  customStart?: string;
  /** Machine-wide custom lines injected after the final M5, before the program end (M30; M2 on Smoothieware). */
  customEnd?: string;
  /**
   * Whether the machine has coolant. When explicitly false, no M7/M8/M9 is
   * emitted even if the document requests a coolant mode. Undefined = assume
   * supported (so the document's `coolant` drives emission).
   */
  coolantSupported?: boolean;
  /** Laser only: controller max power (GRBL `$30`) that 100% maps to. Default 1000. */
  laserMaxPower?: number;
  /**
   * Post-processor id for this machine. Machine configuration, so it arrives as
   * an option rather than off the document — a `.rcam` is a drawing and must not
   * carry the author's controller (see SETTINGS_MODEL.md). Unset falls back to
   * the head's default, which keeps direct generator calls (tests, fixtures)
   * working without a profile.
   */
  postProcessor?: string;
  /** Machine has an automatic tool changer: emit T/M6 rather than pausing. */
  hasToolChanger?: boolean;
  /** Rotary only: which axis word this machine's 4th axis answers to. */
  rotaryAxisWord?: "A" | "B";
  /** Rotary only: chord tolerance (mm) for flattening arcs into the wrap. */
  arcTolerance?: number;
  /**
   * Inlay only, emit-time hint (never persisted): which board an inlay op emits.
   * "female" (default) carves the pocket; "male" carves the complemented,
   * mirrored plug. generateInlayPrograms sets this on its second pass.
   */
  inlaySide?: "female" | "male";
  /**
   * Machine travel envelope (mm), or null/absent when the user hasn't set one.
   * Not used to GENERATE anything — it reaches the pre-flight fit check, which
   * is part of producing a program, so it rides the same machine channel.
   */
  bed?: { width: number; height: number } | null;
  /**
   * How the machine moves (rapid speeds, acceleration), or null/absent when the
   * owner hasn't said. Like `bed`, it generates nothing: it only reaches the
   * run-time estimate that is printed into the header and shown on each toolpath,
   * and the pre-flight check for a feed the machine cannot reach, which are part
   * of producing a program. Mill only — a laser is usually a
   * different machine, so the laser generator never reads it.
   */
  motion?: MachineMotion | null;
  /**
   * The highest retract (mm above the stock top) the owner allows a toolpath to be
   * raised to so its rapids clear a clamp, or null/absent when they have not said —
   * which is the default and means OFF: a rapid that crosses a clamp stays exactly
   * as generated, and the pre-flight linter reports it as an error.
   *
   * It is a CEILING, not a target. A toolpath is raised only as far as the clamp
   * requires (its top plus a small margin) and only if that fits under this number;
   * we do not know the machine's Z travel or the tool's length, so we never guess.
   * No cutting move is rewritten, and clamps of unknown height, rotary and mirrored
   * programs are left alone. (A toolpath that plunges at feed rate from its retract,
   * like a drill, starts that plunge higher and so takes longer.) See cam/fixtureLift.ts.
   */
  clampCeiling?: number | null;
  /**
   * The owner never said whether the machine has a tool changer, so `hasToolChanger`
   * is the default rather than their answer. Not read by the generator: it is carried
   * so the pre-flight check can say a program's tool change is an assumption.
   */
  toolChangerAssumed?: boolean;
  /**
   * Stop the program with an active M0 at a manual tool change. Undefined means on.
   * Off writes the M0 commented out, for a sender or machine that must not pause there.
   */
  pauseAtManualToolChange?: boolean;
  /**
   * Tufting only: the machine — Z positions, how the gun turns, how it is
   * switched (Machine Settings). Machine configuration, never off the document.
   * Unset = the tufting defaults (see cam/tufting/tuftMachine.ts).
   */
  tufting?: Partial<TuftMachine>;
}

/**
 * The two boards of a v-carve inlay: the female pocket program (the given ops,
 * inlay ops emitting their pocket inline) and the male plug program (only the
 * inlay ops, flipped to the complemented, mirrored plug). Mirrors
 * generateFlipPrograms' side-A/side-B split, but both programs come from the
 * SAME op. Takes an ops list so callers can post a full document or a selection.
 */
export function generateInlayPrograms(
  ops: CAMOperation[],
  doc: CADDocument,
  opts: GCodeOptions = {},
): { female: string; male: string } {
  const inlayOps = ops.filter((op) => op.type === "inlay");
  const female = generateGCode(ops, doc, opts);
  const male = generateGCode(inlayOps, doc, { ...opts, inlaySide: "male" });
  return { female, male };
}

/**
 * Ballpark run time (seconds) for one op. An inlay posts two boards, so it
 * sums both programs; every other op is its single posted program. Lives here
 * (not in the UI estimate manager) so the op-list estimate and any other
 * caller share one definition.
 */
export function estimateOpSeconds(
  op: CAMOperation,
  doc: CADDocument,
  opts: GCodeOptions = {},
): number {
  const est = { motion: opts.motion };
  if (op.type === "inlay") {
    const { female, male } = generateInlayPrograms([op], doc, opts);
    return estimateGCodeTime(female, est).seconds + estimateGCodeTime(male, est).seconds;
  }
  // A relief too big to post on every edit is quoted from its raster length ÷
  // feed instead (see RELIEF_CARD_PROGRAM_BUDGET_MM). That figure knows nothing of
  // the image or the machine's speeds, and its card's tooltip says so. A smaller
  // relief falls through and is timed from its program like everything else.
  const relief = reliefCardFormulaSeconds(op, doc);
  if (relief !== null) return relief;
  return estimateGCodeTime(generateGCode([op], doc, opts), est).seconds;
}

/**
 * Does estimating this op need the document's raster image PIXELS?
 *
 * The mirror of {@link estimateOpSeconds} directly above, and it lives here so
 * the two cannot drift apart. It asks by CALLING the analytic estimator rather
 * than by restating the conditions that pick it — the arithmetic is
 * microseconds, and a second copy of "which ops are analytic" is the drift this
 * repo keeps paying for.
 *
 * The rule is: **the analytic estimator declined, and the op names an image.**
 * This used to say it answers true "exactly when that function falls through to
 * `generateGCode` with an image in play", which is narrower than what actually
 * holds and wrong about one branch — an `inlay` never reaches `generateGCode`
 * at all, it is answered by `generateInlayPrograms` above. The predicate covers
 * it anyway, and not by accident: `reliefImageIds` asks what ENTITIES the op
 * names rather than which branch the estimator took, so an op type that grows a
 * new analytic path is still classified correctly.
 *
 * A relief past the card's budget needs no pixels: its estimate reads the image
 * entity's millimetre size and never looks inside it, so gcodeWorkerClient
 * leaves the base64 out of that payload. A smaller relief is posted, so it does
 * need them (#400) — the encode is cached now, so that measured 20 ms for a
 * 3000×3000 image after the first time, not the 324 ms it once was.
 *
 * A wrong answer is safe in one direction only, and it is the likely one: say
 * "false" when pixels were needed and the generator throws, the worker reports
 * `seconds: null`, and the card keeps its "⏱ …" placeholder. A missing time,
 * never a wrong one.
 */
export function estimateNeedsImagePixels(op: CAMOperation, doc: CADDocument): boolean {
  if (reliefCardFormulaSeconds(op, doc) !== null) return false;
  return reliefImageIds(op, doc).length > 0;
}

/** Split a multi-line custom block into trimmed, non-empty-trailing lines. */
function customLines(block: string | undefined): string[] {
  if (!block?.trim()) return [];
  return block.replace(/\s+$/, "").split(/\r?\n/);
}

/**
 * A program as built, before the finishing touches (the run-time estimate line and
 * the ASCII pass) — kept as lines so the clamp-clearance lift can read it, decide
 * whether any toolpath's retract needs raising, and build it again.
 */
interface EmittedProgram {
  lines: string[];
  /** Index into `lines` of the first line each toolpath contributed. */
  opStart: number[];
  /** The toolpaths as generated: tool resolved, patterns expanded, retract overrides applied. */
  ops: CAMOperation[];
  ox: number;
  oy: number;
  zOffset: number;
}

/** The finishing touches every program gets, whether or not it was built twice. */
function finishProgram(lines: string[], opts: GCodeOptions): string {
  insertTimeEstimateComment(lines, { motion: opts.motion });
  return toAsciiGcode(lines.join("\n"));
}

/**
 * 1-based line number each of `indexes` (into `lines`) starts on once joined with "\n".
 * Exported for its test: an entry that itself holds a newline spans several lines.
 */
export function lineNumbersAt(lines: string[], indexes: number[]): number[] {
  const out: number[] = [];
  let line = 1;
  let at = 0;
  for (const target of indexes) {
    for (; at < target && at < lines.length; at++) {
      line += 1;
      for (let k = lines[at].indexOf("\n"); k >= 0; k = lines[at].indexOf("\n", k + 1)) line += 1;
    }
    out.push(line);
  }
  return out;
}

/**
 * Which toolpaths need a higher retract to clear the clamps, or null when nothing
 * is asked for or applicable. Every reason it declines is a place a lift could
 * invent motion we cannot vouch for:
 *
 *  - no ceiling: the owner has not said how high their machine can go;
 *  - rotary: there is no flat work plane for a clamp to stand on;
 *  - an inlay's mirrored plug: it is cut mirrored, but the clamps are not drawn that way;
 *  - no clamps of finite height: nothing known to lift over.
 *
 * (Side B of a flip is declined by the caller, which is the one that knows it is
 * generating the mirrored side — see generateFlipPrograms.)
 */
function planClampLiftFor(p: EmittedProgram, doc: CADDocument, opts: GCodeOptions): ClampLift | null {
  const ceiling = opts.clampCeiling;
  if (!(ceiling != null && ceiling > 0)) return null;
  if (doc.isRotary || opts.inlaySide === "male") return null;
  const fixtures = emittedFixtures(doc, p.ox, p.oy);
  if (!fixtures.some((f) => Number.isFinite(f.height))) return null;

  // The cutter's width: the widest tool in the program, so a pass beside a clamp
  // that the biggest bit would strike is lifted too.
  const radius = Math.max(0, ...p.ops.map((o) => o.diameter / 2));
  return planClampLift({
    moves: parseMoves(p.lines.join("\n"), p.zOffset),
    fixtures: inflateFixtures(fixtures, radius),
    zTop: p.zOffset,
    opStartLines: lineNumbersAt(p.lines, p.opStart),
    opSafeZ: p.ops.map((o) => o.safeZ),
    ceiling,
  });
}

export function generateGCode(
  rawOps: CAMOperation[],
  doc: CADDocument,
  opts: GCodeOptions = {},
): string {
  // Laser machines have no spindle/Z — route to the fixed-Z beam generator,
  // which reuses the same XY geometry but emits beam on/off instead.
  if (doc.isLaser) {
    return generateLaserGCode(rawOps, doc, {
      customStart: opts.customStart,
      customEnd: opts.customEnd,
      laserMaxPower: opts.laserMaxPower,
      postProcessor: opts.postProcessor,
    });
  }
  // A tufting gun has its own program shape (needle in/out, gun angle, yarn
  // changes) and its own generator; nothing below applies to it.
  if (doc.isTufting) {
    return generateTuftGCode(rawOps, doc, {
      machine: opts.tufting,
      customStart: opts.customStart,
      customEnd: opts.customEnd,
    });
  }

  if (rawOps.length === 0)
    return `; No toolpaths\n${getPostProcessor(opts.postProcessor ?? DEFAULT_MILL_POST).programEnd().split(" ;")[0]}\n`;

  checkPatternExport(rawOps, doc);
  const first = emitProgram(rawOps, doc, opts, new Map(), []);

  // Clamp clearance (opt-in, see GCodeOptions.clampCeiling). Built a second time
  // only when a toolpath's retract really does fly through a clamp and raising it
  // stays inside the owner's limit; every other program is the first build, byte
  // for byte. The pre-flight linter still checks the result independently.
  const lift = planClampLiftFor(first, doc, opts);
  if (!lift || lift.raised.size === 0) return finishProgram(first.lines, opts);

  const override = new Map<string, number>();
  const notes: string[] = [];
  for (const [i, z] of lift.raised) {
    const op = first.ops[i];
    // Instance ordering may emit the same authored operation several times.
    override.set(op.id, Math.max(z, override.get(op.id) ?? z));
    notes.push(
      `; NOTE: retract raised from ${n(op.safeZ)}mm to ${n(z)}mm above the stock for "${op.name}" ` +
        `to clear a clamp (your highest safe retract: ${n(opts.clampCeiling ?? 0)}mm)`,
    );
  }
  return finishProgram(emitProgram(rawOps, doc, opts, override, notes).lines, opts);
}

function emitProgram(
  rawOps: CAMOperation[],
  doc: CADDocument,
  opts: GCodeOptions,
  /** Toolpath id → a retract height to generate it with instead of its own. */
  safeZOverride: Map<string, number>,
  /** Header notes that say a retract was changed. */
  liftNotes: string[],
): EmittedProgram {
  // Expand pattern targets (so a toolpath follows its pattern's count), then
  // resolve each op's tool reference up front so every downstream read of
  // op.diameter/feedrate/etc. sees the embedded tool's values when toolId is set.
  const ops = orderPatternOps(rawOps.map((op) => {
    const resolved = resolveOpTool(expandOpPatternTargets(op, doc), doc.tools);
    const z = safeZOverride.get(op.id);
    return z === undefined ? resolved : { ...resolved, safeZ: z };
  }), doc);

  const { ox, oy, zOffset } = resolveOrigin(doc);
  const foot = stockFootprint(doc);
  // Machine configuration, not document state: the post arrives via options so
  // a shared design never carries the author's controller. Unset = the mill
  // default, which keeps direct generator calls working without a profile.
  const pp = getPostProcessor(opts.postProcessor ?? DEFAULT_MILL_POST);

  const xLabel = { left: "Left", center: "Center", right: "Right" }[doc.origin.x];
  const yLabel = { front: "Front", center: "Center", back: "Back" }[doc.origin.y];
  // A cylinder is always surface-zeroed (no bed) — mirror resolveOrigin so the
  // header label and the inter-op safe-Z retract don't apply a bed offset to it.
  const bedZero = doc.origin.z === "bed" && doc.stock.kind !== "cylinder";
  const zLabel = bedZero ? `Bed (top at Z=${n(doc.stockThickness)}mm)` : "Top of stock";

  const toolsSeen = new Map<number, CAMOperation>();
  for (const op of ops) {
    if (!toolsSeen.has(op.toolNumber)) toolsSeen.set(op.toolNumber, op);
  }
  const toolSummary = [...toolsSeen.entries()]
    .sort(([a], [b]) => a - b)
    .map(([t, op]) => {
      if (op.type === "drag-knife")
        return `T${t} DragKnife(offset ${n(dragKnifeOffset(op))}mm) spindle off`;
      const tl =
        op.toolType === "v-bit"
          ? `V-Bit(${op.vAngle ?? 60}°)`
          : op.toolType === "ball-nose"
            ? "BallNose"
            : op.toolType === "drill"
              ? "Drill"
              : op.toolType === "tapered-ball-nose"
                ? "TaperedBallNose"
                : op.toolType === "thread-mill"
                  ? "ThreadMill"
                  : "EndMill";
      return `T${t} ⌀${op.diameter}mm ${tl} ${op.spindleSpeed}rpm`;
    })
    .join(", ");

  const md = doc.metadata ?? {};
  const metaLines: string[] = [];
  if (md.job?.trim()) metaLines.push(`; Job: ${md.job.trim()}`);
  if (md.revision?.trim()) metaLines.push(`; Revision: ${md.revision.trim()}`);
  if (md.notes?.trim()) metaLines.push(`; Notes: ${md.notes.trim()}`);

  const lines: string[] = [
    "; RapidCAM generated G-code - https://rapidcam.app",
    ...metaLines,
    `; Post-processor: ${pp.name}`,
    `; ${ops.length} toolpath${ops.length !== 1 ? "s" : ""}`,
    `; WCS origin X: ${xLabel}  Y: ${yLabel}  Z: ${zLabel}`,
    // Rounded (not the raw values): a rotary job's wrapped dimension is
    // Math.PI * diameter, an irrational number that otherwise prints its full
    // float precision straight into the header (e.g. "188.49555921538757").
    `; Stock: ${n(foot.width)} × ${n(foot.height)} × ${n(doc.stockThickness)}mm`,
    `; Tools: ${toolSummary}`,
    ...liftNotes,
    ...pp.headerNotes(),
    "G21 ; metric",
    "G90 ; absolute",
    "G17 ; XY plane",
    "",
  ];

  // Machine-wide custom program start (e.g. a shop's safe-start block).
  const startLines = customLines(opts.customStart);
  if (startLines.length > 0) {
    lines.push("; --- custom start ---", ...startLines, "");
  }

  // Coolant is per-operation: each op's mode is turned on after its spindle is
  // running and turned off (M9) when it changes, at a tool change, and at
  // program end. Suppressed entirely when the machine has no coolant.
  const coolantSupported = opts.coolantSupported !== false;
  const coolantOnCode = (m: CoolantMode): string | null =>
    m === "mist" ? "M7 ; mist coolant on" : m === "flood" ? "M8 ; flood coolant on" : null;
  let currentCoolant: CoolantMode = "off";

  let currentTool: number | null = null;
  let currentSpeed: number | null = null;
  // Whether the tool in the collet is a drag knife. A knife is never spun, so
  // swapping between a knife and a cutter is always a tool change — even under
  // one T-number — and the spindle comes on only for the cutter.
  let currentIsKnife = false;
  // Where a loaded knife's blade points; reset when one is loaded (+X, the
  // convention the operator sets it to — see cam/dragKnife.ts).
  const blade: BladeState = { dir: { ...BLADE_LOADED } };

  const opStart: number[] = [];
  for (let i = 0; i < ops.length; i++) {
    const op = ops[i];
    // Everything from here — the tool change, the park, the spindle, the toolpath
    // itself — is this toolpath's, and is travelled at ITS retract height.
    opStart.push(lines.length);
    const knife = op.type === "drag-knife";
    const toolChanged = op.toolNumber !== currentTool || knife !== currentIsKnife;
    const speedChanged = op.spindleSpeed !== currentSpeed;
    const isFirst = currentTool === null;

    if (toolChanged || isFirst) {
      if (!isFirst) {
        lines.push(`G0 Z${n(op.safeZ + (bedZero ? doc.stockThickness : 0))}`);
        if (currentCoolant !== "off") {
          lines.push("M9 ; coolant off");
          currentCoolant = "off";
        }
        lines.push("M5 ; spindle stop");
      }

      if (opts.hasToolChanger && pp.honoursToolChanger) {
        lines.push(`T${op.toolNumber} M6 ; tool change`);
      } else if (!isFirst && toolChanged) {
        // Rapid to the park position (work coords, already at safe Z) so the
        // operator can reach the spindle for the swap.
        if (doc.toolChangePosition) {
          const tp = doc.toolChangePosition;
          lines.push(`G0 X${n(tp.x)} Y${n(tp.y)} ; park for tool change`);
        }
        lines.push(
          knife
            ? `; *** Manual tool change to T${op.toolNumber} (drag knife, blade pointing +X) ***`
            : `; *** Manual tool change to T${op.toolNumber} (⌀${op.diameter}mm) ***`,
        );
        // Active by default: the program stops for the swap. The built-in sender pauses
        // at the marker above and does not send this pause (io/webserial.ts).
        lines.push(opts.pauseAtManualToolChange === false ? pp.manualPauseCommented() : pp.manualPause());
      }

      if (knife) {
        lines.push("; drag knife: spindle stays off");
        blade.dir = { ...BLADE_LOADED };
      } else lines.push(`M3 S${op.spindleSpeed} ; spindle on`);
      lines.push("");
    } else if (speedChanged && !knife) {
      lines.push(pp.spindleSpeedChange(op.spindleSpeed));
    }

    currentTool = op.toolNumber;
    currentSpeed = op.spindleSpeed;
    currentIsKnife = knife;

    // Per-op coolant: switch to this op's mode (spindle is now running). A tool
    // change above already reset it to off, so this re-establishes it; ops that
    // share a tool only emit a command when the mode actually changes.
    // A knife cuts dry: no coolant on vinyl or card, whatever the op carries.
    const opCoolant: CoolantMode = coolantSupported && !knife ? (op.coolant ?? "off") : "off";
    if (opCoolant !== currentCoolant) {
      lines.push(opCoolant === "off" ? "M9 ; coolant off" : coolantOnCode(opCoolant)!);
      currentCoolant = opCoolant;
    }

    const typeLabel =
      op.type === "profile"
        ? `Profile (${op.side === "on" ? "on the line" : op.side})`
        : (OP_HEADER_LABEL[op.type] ?? "Unknown toolpath");
    const toolLabel = knife
      ? `Drag Knife(offset ${n(dragKnifeOffset(op))}mm)`
      : op.toolType === "v-bit"
        ? `V-Bit(${op.vAngle ?? 60}°)`
        : op.toolType === "ball-nose"
          ? "Ball Nose"
          : op.toolType === "drill"
            ? `Drill(tip ${op.tipAngle ?? 118}°)`
            : op.toolType === "tapered-ball-nose"
              ? "Tapered Ball Nose"
              : op.toolType === "thread-mill"
                ? "Thread Mill"
                : "End Mill";
    lines.push(
      knife
        ? `; --- ${typeLabel} "${op.name}"  T${op.toolNumber} ${toolLabel}  depth:${op.depth}mm ---`
        : `; --- ${typeLabel} "${op.name}"  T${op.toolNumber} ⌀${op.diameter}mm ${toolLabel}  depth:${op.depth}mm ---`,
    );
    if (op.toolType === "v-bit" && op.type === "engrave") {
      const halfAngle = ((op.vAngle ?? 60) / 2) * (Math.PI / 180);
      const width = (2 * Math.abs(op.depth) * Math.tan(halfAngle)).toFixed(3);
      lines.push(`; V-Bit effective cut width at ${op.depth}mm: ${width}mm`);
    }
    const body = () =>
      toolpathBody(
        op,
        ops.slice(0, i),
        doc,
        ox,
        oy,
        zOffset,
        pp,
        opts.bed,
        opts.inlaySide ?? "female",
        blade,
      );
    // A tabbed outside profile is posted twice: once to learn where every loop
    // puts its tabs, once for real with each loop also riding over the tabs its
    // neighbours left within a cutter of it. See TabShare.
    let posted: string[];
    // "Skip edges on the stock edge" (cam/stockEdgeSkip.ts): the profile emitter
    // reads the stock rectangle from module state, set for this op only.
    if (
      !knife &&
      op.type === "profile" &&
      op.side === "outside" &&
      op.skipStockEdges === true &&
      headOf(doc.machineKind) === "mill"
    ) {
      const sx = doc.stockRect?.x ?? 0;
      const sy = doc.stockRect?.y ?? 0;
      const { width, height } = stockFootprint(doc);
      stockEdgeSkip = { rect: { x0: sx, y0: sy, x1: sx + width, y1: sy + height }, skipped: false };
    }
    if (!knife && op.type === "profile") leadRoom = { neighbours: leadNeighbours(doc, op), shortened: false };
    try {
      if (!knife && op.type === "profile" && op.side === "outside" && op.tabs?.enabled) {
        tabShare = newTabShare(op.diameter);
        try {
          body();
          tabShare.mode = "apply";
          tabShare.next = 0;
          posted = body();
        } finally {
          tabShare = null;
        }
      } else posted = body();
      if (stockEdgeSkip && !stockEdgeSkip.skipped)
        posted.push(`; NOTE: "${op.name}": ${STOCK_EDGE_NOTHING_NOTE}`);
      if (leadRoom?.shortened) posted.unshift(LEAD_SHORTENED);
    } finally {
      leadRoom = null;
      stockEdgeSkip = null;
    }
    for (const l of posted) lines.push(l); // not spread: a relief op can emit 100k+ lines
    lines.push("");
  }

  // Optional end-of-program park: lift to the last op's safe Z, then rapid to
  // the requested work-coordinate position (e.g. 0,0 = WCS origin). The end
  // position is already in work coords, so it's emitted without the origin
  // offset that X()/Y() apply to model coordinates.
  const ep = doc.endPosition;
  if (ep) {
    const lastSafeZ = ops[ops.length - 1].safeZ;
    lines.push(`G0 Z${Z(lastSafeZ, zOffset)}`);
    lines.push(`G0 X${n(ep.x)} Y${n(ep.y)} ; return to end position`);
  }

  if (currentCoolant !== "off") lines.push("M9 ; coolant off");
  lines.push("M5 ; spindle stop");

  // Machine-wide custom program end (after spindle stop, before the program end).
  const endLines = customLines(opts.customEnd);
  if (endLines.length > 0) {
    lines.push("; --- custom end ---", ...endLines);
  }

  lines.push(pp.programEnd());
  keepCommentsOnOneLine(lines);
  return { lines, opStart, ops, ox, oy, zOffset };
}
