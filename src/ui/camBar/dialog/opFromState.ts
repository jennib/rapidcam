/**
 * The form's state as the operations it describes.
 *
 * The form is not the only thing that makes toolpaths: an imported picture or model
 * arrives with its own ({@link imageToolpaths}), and those have to be exactly what the
 * form would have written. So the writing lives here, and both read it.
 */

import { type CAMOperation, OP_HONOURS_START_DEPTH, type ToolDef } from "../../../cam/types";
import { assignToolNumbers } from "../../../generators/suggestOps";
import type { CADDocument } from "../../../model/document";
import { RasterImageEntity } from "../../../model/entities";
import { uniqueId } from "../../../model/ids";
import { autoName, OP_SHAPE_OF_COMBO, refsFromSeeds } from "../../camBarHelpers";
import { createInitialOpState, type OpState, usesRegionPick } from "./opDialogState";

/**
 * The operation the form describes: a relief's finishing pass, or the whole of any
 * other toolpath. `ids` are the shapes it cuts, `existing` the operation being edited.
 */
export function opFromState(
  doc: CADDocument,
  state: OpState,
  ids: string[],
  existing: CAMOperation | null = null,
): CAMOperation {
  const isLaser = doc.isLaser;
  const regionBased = usesRegionPick(state);
  const opTargetsImage = (targets: Set<string>): boolean =>
    doc.entities.some((e) => targets.has(e.id) && e instanceof RasterImageEntity);

  // One table, both directions: `comboOf` reads it back. See OP_SHAPE_OF_COMBO.
  const { type, side } = OP_SHAPE_OF_COMBO[state.combo];

  const isProfile = type === "profile";
  // Image engrave: laser raster OR mill relief — both carry the same raster
  // resolution fields (rasterLineInterval/DotPitch/Invert).
  const imageEngrave = type === "engrave" && opTargetsImage(state.entityIds);
  const raster = isLaser && imageEngrave;
  const rasterFields = imageEngrave;
  // Invert / tone curve apply to the mill relief finish.
  const reliefImageFields = imageEngrave;

  return {
    id: existing?.id ?? uniqueId("cam"),
    name: state.name || autoName(state.combo, doc),
    type,
    side,
    entityIds: ids,
    // Still waiting for the shapes of the part it was made for.
    emptiedFrom: ids.length === 0 ? existing?.emptiedFrom : undefined,
    followPattern: state.followPattern ? undefined : false,
    // Double-sided: persist "bottom" only; "top" is the default, so omit it.
    face: doc.flip && state.face === "bottom" ? "bottom" : undefined,
    // A knife is not a library cutter: a tool link would overwrite its feeds.
    toolId: type === "drag-knife" ? undefined : state.toolId,
    toolType: state.toolType,
    toolNumber: state.toolNumber,
    diameter: state.diameter,
    vAngle:
      state.toolType === "v-bit" || state.toolType === "tapered-ball-nose"
        ? state.vAngle
        : undefined,
    tipDiameter: state.toolType === "tapered-ball-nose" ? state.tipDiameter : undefined,
    tipAngle: state.toolType === "drill" ? state.tipAngle : undefined,
    ...(state.toolType === "thread-mill"
      ? {
          tipFlat: state.tipFlat,
          neckDiameter: state.neckDiameter || undefined,
          reach: state.reach || undefined,
        }
      : {}),
    feedrate: state.feedrate,
    plungeRate: state.plungeRate,
    spindleSpeed: state.spindleSpeed,
    safeZ: state.safeZ,
    depth:
      type === "inlay"
        ? -Math.abs(state.pocketDepth)
        : type === "drag-knife"
          ? -Math.abs(state.dragKnifeDepth)
          : type === "thread"
            ? -Math.abs(state.threadDepth)
            : state.depth,
    // Omitted unless it is doing something, so a saved file gains the field
    // only where it changes the cut — and so an op type that ignores it (or a
    // laser job) cannot carry a number that looks like it works. `cam/lint.ts`
    // reports one that arrives anyway from a hand-authored file.
    startDepth:
      OP_HONOURS_START_DEPTH[type] &&
      !isLaser &&
      !(type === "face" && state.faceTarget === "region") &&
      state.startDepth < 0
        ? state.startDepth
        : undefined,
    stepdown: state.stepdown,
    stepover: state.stepover,
    peckDepth: type === "drill" && state.peckDepth > 0 ? state.peckDepth : undefined,
    // Only with a drill bit: an end mill has no point to send through.
    drillTipThrough:
      type === "drill" && state.toolType === "drill" && state.drillTipThrough ? true : undefined,
    finishPass: (type === "profile" || type === "pocket") && state.finishPass ? true : undefined,
    // Outside profiles on a mill only: the emitter ignores it anywhere else, and
    // a field that does nothing must not be saved looking like it does.
    skipStockEdges:
      state.combo === "profile-outside" && !isLaser && state.skipStockEdges ? true : undefined,
    // Dog-bone corner relief applies to female corners (inside pocket, or concave corners on outside profile).
    cornerStyle:
      ((state.combo.startsWith("profile") && state.combo !== "profile-on") ||
        state.combo === "pocket") &&
      (state.cornerStyle === "dogbone" || state.cornerStyle === "tbone")
        ? state.cornerStyle
        : undefined,
    // Plunge ramp angle override — only for ops that ramp (a mill's pocket or
    // profile; a relief's ramp lives on its roughing op, written below). It was
    // pocket only, so opening a profile that arrived with an angle and pressing
    // Apply threw the angle away.
    rampAngle: (type === "pocket" || type === "profile") && !isLaser ? state.rampAngle : undefined,
    // Cut direction — mill profile contours only (a laser cut has no climb/conventional).
    cutDirection: type === "profile" && !isLaser ? state.cutDirection : undefined,
    // A finishing lap leaves a wall skin for the finish pass.
    finishAllowance:
      (type === "profile" || type === "pocket") && state.finishPass
        ? state.finishAllowance
        : undefined,
    chamferWidth: type === "chamfer" ? state.chamferWidth : undefined,
    chamferSide: type === "chamfer" ? state.chamferSide : undefined,
    sharpenCorners: type === "chamfer" && state.sharpenCorners ? true : undefined,
    vStep: type === "vcarve" ? state.vStep : undefined,
    vHopClearance: type === "vcarve" && state.vHopClearance > 0 ? state.vHopClearance : undefined,
    pocketDepth: type === "inlay" ? state.pocketDepth : undefined,
    glueGap: type === "inlay" ? state.glueGap : undefined,
    sawAllowance: type === "inlay" ? state.sawAllowance : undefined,
    inlayMargin: type === "inlay" ? state.inlayMargin : undefined,
    coolant: state.coolant !== "off" && type !== "drag-knife" ? state.coolant : undefined,
    pocketStrategy: type === "pocket" ? state.pocketStrategy : undefined,
    faceTarget: type === "face" ? state.faceTarget : undefined,
    faceOverhang: type === "face" && state.faceOverhang > 0 ? state.faceOverhang : undefined,
    faceDirection: type === "face" ? state.faceDirection : undefined,
    // A drawn area's own fields, saved only for it: on the blank or the bed
    // they would be numbers in the file that nothing reads.
    faceTop: type === "face" && state.faceTarget === "region" ? state.faceTop : undefined,
    faceStayInside:
      type === "face" && state.faceTarget === "region" && state.faceStayInside ? true : undefined,
    restToolDiameter:
      type === "pocket" && state.restToolDiameter > 0 ? state.restToolDiameter : undefined,
    regions: regionBased ? refsFromSeeds(doc, state.regionSeeds) : undefined,
    tabs: isProfile
      ? {
          enabled: state.tabsEnabled,
          strategy: state.tabStrategy !== "count" ? state.tabStrategy : undefined,
          count: state.tabCount,
          spacing: state.tabStrategy === "spacing" ? state.tabSpacing : undefined,
          width: state.tabWidth,
          height: state.tabHeight,
          // Written only when on: a file that never asked for it stays as it was.
          removePass: state.tabRemovePass ? true : undefined,
        }
      : undefined,
    leadIn:
      isProfile && state.leadInType !== "none"
        ? { type: state.leadInType, length: state.leadInLen }
        : undefined,
    leadOut:
      isProfile && state.leadOutType !== "none"
        ? { type: state.leadOutType, length: state.leadOutLen }
        : undefined,
    laserPower: isLaser ? state.laserPower : undefined,
    laserPasses: isLaser ? state.laserPasses : undefined,
    laserOverride: isLaser && state.laserOverride ? true : undefined,
    kerfWidth: isLaser && isProfile ? state.kerfWidth : undefined,
    perforate:
      isLaser && isProfile && state.perforateEnabled
        ? {
            enabled: true,
            strategy: state.perforateStrategy !== "count" ? state.perforateStrategy : undefined,
            count: state.perforateCount,
            spacing: state.perforateStrategy === "spacing" ? state.perforateSpacing : undefined,
            gapWidth: state.perforateGapWidth,
          }
        : undefined,
    laserFill: isLaser && type === "engrave" && !raster && state.laserFill ? true : undefined,
    laserFillSpacing:
      isLaser && type === "engrave" && !raster && state.laserFill
        ? state.laserFillSpacing
        : undefined,
    // Overscan serves both vector fill and raster rows.
    laserOverscan:
      isLaser && type === "engrave" && (raster || state.laserFill) && state.laserOverscan > 0
        ? state.laserOverscan
        : undefined,
    airAssist: isLaser && state.airAssist ? true : undefined,
    // A halftone DERIVES its row pitch, so writing this field would leave a
    // number in the file that describes nothing the program does.
    rasterLineInterval:
      rasterFields && !(imageEngrave && state.toolType === "v-bit" && state.halftone)
        ? Math.max(0.001, state.rasterLineInterval)
        : undefined,
    rasterDotPitch: rasterFields && state.rasterDotPitch > 0 ? state.rasterDotPitch : undefined,
    rasterMinPower:
      raster && state.rasterDither === "none" && state.rasterMinPower > 0
        ? state.rasterMinPower
        : undefined,
    // Dithering is laser-only (a mill relief carves graded depth, not 1-bit dots).
    rasterDither: raster && state.rasterDither !== "none" ? state.rasterDither : undefined,
    rasterInvert: reliefImageFields && state.rasterInvert ? true : undefined,
    // Tone curve is a mill-relief control (a laser raster uses min/max power instead).
    reliefGamma:
      !isLaser && reliefImageFields && state.reliefGamma > 0 && state.reliefGamma !== 1
        ? state.reliefGamma
        : undefined,
    // V-carve halftone: the relief FINISH pass only (roughing clears bulk with
    // a flat tool — there is no groove to widen), and only with a V-bit.
    halftone:
      !isLaser && imageEngrave && state.toolType === "v-bit" && state.halftone ? true : undefined,
    halftoneLand:
      !isLaser && imageEngrave && state.halftone && state.halftoneLand > 0
        ? state.halftoneLand
        : undefined,
    // The steep pass belongs to the mill relief FINISH: roughing already cuts
    // in flat Z-planes, and a halftone has no surface for a contour to mean
    // anything on.
    reliefSteepPass:
      !isLaser && imageEngrave && !state.halftone && state.reliefSteepPass ? true : undefined,
    // Photo relief: white = background, skipped rather than air-cut. A heightmap
    // ignores this (reliefEncoding forces the height-map threshold).
    reliefWhiteThreshold:
      !isLaser && reliefImageFields && state.reliefWhiteThreshold !== 0.96
        ? state.reliefWhiteThreshold
        : undefined,
    // Carve region: clip the raster to these closed loops (Vectric's machining
    // boundary). Shared with the roughing stage so the two cannot disagree.
    reliefBoundaryIds:
      !isLaser && reliefImageFields && state.reliefBoundaryIds.size > 0
        ? [...state.reliefBoundaryIds]
        : undefined,
    reliefBoundaryOffset:
      !isLaser && reliefImageFields && state.reliefBoundaryOffset !== 0
        ? state.reliefBoundaryOffset
        : undefined,
    // Tufting: written only for the types that read them, and the two
    // default-on switches only when switched off (see CAMOperation).
    tuftRowSpacing: type === "tuft-fill" ? state.tuftRowSpacing : undefined,
    tuftFillAngle: type === "tuft-fill" ? state.tuftFillAngle : undefined,
    tuftOutline: type === "tuft-fill" && !state.tuftOutline ? false : undefined,
    tuftPause: (type === "tuft-fill" || type === "tuft-line") && !state.tuftPause ? false : undefined,
    dragKnifeOffset: type === "drag-knife" ? state.dragKnifeOffset : undefined,
    dragKnifeAngle: type === "drag-knife" ? state.dragKnifeAngle : undefined,
    dragKnifeSwivelDepth: type === "drag-knife" ? state.dragKnifeSwivelDepth : undefined,
    ...(type === "thread"
      ? {
          threadDiameter: state.threadDiameter,
          threadPitch: state.threadPitch,
          threadHand: state.threadHand === "left" ? ("left" as const) : undefined,
          threadLarger: state.threadLarger !== 0 ? state.threadLarger : undefined,
          threadPasses: state.threadPasses,
          threadSpringPass: state.threadSpringPass ? undefined : false,
        }
      : {}),
    paramExprs: Object.keys(state.paramExprs).length > 0 ? { ...state.paramExprs } : undefined,
  };
}

/**
 * A relief's roughing pass, sharing the one model (depth / invert / tone curve) with
 * its finish so the two passes cannot drift. Null when the form leaves it out.
 */
export function roughOpFromState(
  doc: CADDocument,
  state: OpState,
  ids: string[],
  existing: CAMOperation | null = null,
): CAMOperation | null {
  const rr = state.reliefRough;
  if (!state.includeRough || !rr) return null;
  return {
    id: existing?.id ?? uniqueId("cam"),
    name: `${state.name || autoName(state.combo, doc)} Rough`,
    type: "relief-rough",
    side: "outside",
    entityIds: ids,
    toolId: rr.toolId,
    toolType: rr.toolType,
    toolNumber: rr.toolNumber,
    diameter: rr.diameter,
    vAngle:
      rr.toolType === "v-bit" || rr.toolType === "tapered-ball-nose"
        ? rr.vAngle
        : undefined,
    tipDiameter: rr.toolType === "tapered-ball-nose" ? rr.tipDiameter : undefined,
    tipAngle: rr.toolType === "drill" ? rr.tipAngle : undefined,
    feedrate: rr.feedrate,
    plungeRate: rr.plungeRate,
    spindleSpeed: rr.spindleSpeed,
    safeZ: rr.safeZ,
    depth: state.depth,
    stepdown: rr.stepdown,
    stepover: rr.stepover,
    finishAllowance: rr.finishAllowance,
    rampAngle: rr.rampAngle,
    rasterInvert: state.rasterInvert ? true : undefined,
    reliefGamma:
      state.reliefGamma > 0 && state.reliefGamma !== 1 ? state.reliefGamma : undefined,
    reliefWhiteThreshold:
      state.reliefWhiteThreshold !== 0.96 ? state.reliefWhiteThreshold : undefined,
    reliefBoundaryIds:
      state.reliefBoundaryIds.size > 0 ? [...state.reliefBoundaryIds] : undefined,
    reliefBoundaryOffset:
      state.reliefBoundaryOffset !== 0 ? state.reliefBoundaryOffset : undefined,
    paramExprs: (() => {
      const out: Record<string, string> = { ...rr.paramExprs };
      if (state.paramExprs.depth) out.depth = state.paramExprs.depth; // shared model
      return Object.keys(out).length > 0 ? out : undefined;
    })(),
  };
}

/**
 * The toolpaths an imported picture or model arrives with: what + Add Toolpath would
 * have written for it with nothing changed. A mill carves it (roughing, then the
 * finish), a laser engraves it, and a tufting gun has nothing of the kind.
 *
 * `image` must be in the document already. The operations are not added to it: the
 * caller knows what else arrives with them. The tools they use are.
 */
export function imageToolpaths(
  doc: CADDocument,
  image: RasterImageEntity,
  opts: {
    library?: readonly ToolDef[];
    /** Instead of the automatic "Relief 1". */
    name?: string;
    /** Carve only inside these closed shapes, and the finishing bit's radius past them. */
    within?: readonly string[];
  } = {},
): CAMOperation[] {
  if (doc.isTufting) return [];
  const state = createInitialOpState(null, doc, [image], doc.isLaser ? undefined : opts.library);
  if (opts.name) state.name = opts.name;
  if (opts.within && opts.within.length > 0 && !doc.isLaser) {
    state.reliefBoundaryIds = new Set(opts.within);
    // The boundary holds the CENTRE of the bit. To round off an edge that falls away
    // at the outline, the ball has to go a radius past it.
    state.reliefBoundaryOffset = state.diameter / 2;
  }
  const ids = [image.id];
  const op = opFromState(doc, state, ids);
  const rough = state.combo === "relief" ? roughOpFromState(doc, state, ids) : null;
  const ops = rough ? [rough, op] : [op];
  // A laser has one head and no tool numbers to hand out.
  if (!doc.isLaser) assignToolNumbers(doc, ops, opts.library);
  return ops;
}
