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

import { flattenBezier } from "../core/geom";
import { getImageGrid } from "../core/imageManager";
import type { Vec2 } from "../core/vec2";
import { type CADDocument, stockFootprint } from "../model/document";
import type { Entity } from "../model/entities";
import {
  ArcEntity,
  BezierEntity,
  CircleEntity,
  LineEntity,
  PolylineEntity,
  RasterImageEntity,
  RectEntity,
  TextEntity,
} from "../model/entities";
import { addCornerReliefs } from "./dogbone";
import { facePlan } from "./facing";
import { finishAllowance } from "./gcode";
import { halfAngleRad, reliefSpacing } from "./halftone";
import { inlayFitForOp } from "./inlay";
import { laserFillGeometry } from "./lasergcode";
import { chainOpenCurvesIntoLoops, collectClosedLoops } from "./loops";
import { machinableEntityMap } from "./machinable";
import {
  offsetPolygon,
  signedArea,
  startAtLongestEdgeMid,
  subtractPolygonSets,
} from "./offset";
import { expandOpPatternTargets } from "./patternExpand";
import { rasterRows, rasterRowsWithIslands } from "./pocket";
import { depthPasses } from "./postprocessors/base";
import { levelDepthEps, makeRasterXf, rasterField, xfPoint } from "./rasterEngrave";
import { resolveRegion } from "./regions";
import { reliefEncodingFor, reliefToolSupported } from "./reliefEncoding";
import { clipReliefField } from "./reliefBoundary";
import { reliefRest, restCentreRegions } from "./rest";
import { steepSplit } from "./steep";
import { computeTabRegions, pathLengths, resolveTabCount, splitPathForTabs } from "./tabs";
import { textToContours } from "./textOutlines";
import { ballHeight, coneHeight, taperedBallHeight, toolContactField } from "./toolProfile";
import {
  type CAMOperation,
  chamferDepth,
  chamferSharpSequence,
  DEFAULTS,
  resolveOpTool,
  startDepthOf,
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
 * deep enough to register as material removed (above webglPreview's cut
 * threshold) and to give the burn edges a hint of relief, but not so deep it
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
   * Physical size of one grid cell (mm). The rasterizer stamps at a uniform
   * `1/RES` mm per cell; the WebGL preview must map cells back to world mm with
   * THIS size (not `stockW/(gridW-1)` per axis) or a square cut on non-square
   * stock renders squished. Omitted only by synthetic height maps (tests) that
   * build the field by hand — the preview then falls back to the legacy mapping.
   */
  cellMM?: number;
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
    resolve: (op: CAMOperation): CAMOperation =>
      resolveOpTool(expandOpPatternTargets(op, doc), doc.tools),
  };
}

export function rasterizeStock(ops: CAMOperation[], doc: CADDocument): HeightMap {
  const s = rasterSetup(doc);
  const { gridW, gridH, stockT, isLaser } = s;
  const data = new Float32Array(gridW * gridH).fill(stockT);

  for (const op of ops) {
    rasterizeOp(s.resolve(op), s.entityMap, doc, data, gridW, gridH, stockT, isLaser, s.offX, s.offY);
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

function rasterizeOp(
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
): void {
  if (op.type === "chamfer") {
    rasChamfer(op, entityMap, data, gridW, gridH, stockT, offX, offY);
    return;
  }

  if (op.type === "vcarve") {
    rasVcarve(op, entityMap, data, gridW, gridH, stockT, offX, offY);
    return;
  }

  if (op.type === "inlay") {
    // The female pocket is exactly a v-carve to the pocket floor; the male is a
    // second board, so the 3D preview shows board A (the design's board).
    rasVcarve(
      { ...op, depth: -inlayFitForOp(op).pocketDepth },
      entityMap,
      data,
      gridW,
      gridH,
      stockT,
      offX,
      offY,
    );
    return;
  }

  const stamp = makeStampFn(op, data, gridW, gridH, stockT, isLaser, offX, offY);
  const stepR = makeStepFn(op, stockT, isLaser);
  const lineSegIds = new Set<string>();

  // Area-fill engrave: the beam floods the interior, so the height field must
  // too. This asks the LASER GENERATOR for the very geometry it will burn
  // (cam/lasergcode.ts), rather than deriving a second opinion here — left to
  // the per-entity walk below, a solid fill stroked only its outlines and
  // previewed as hollow lettering while the posted program filled it solid.
  if (isLaser && op.type === "engrave" && op.laserFill) {
    const { outlines, segments } = laserFillGeometry(op, entityMap as Map<string, Entity>);
    for (const ring of outlines)
      sweepPolyline(op, data, gridW, gridH, stockT, ring, true, stamp, stepR);
    for (const [a, b] of segments)
      sweepPolyline(op, data, gridW, gridH, stockT, [a, b], false, stamp, stepR);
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
        Math.max(0.01, (op.stepover ?? 0.4) * op.diameter),
        op.faceOverhang ?? 0,
        op.faceDirection ?? "x",
      );
      if (plan) {
        for (const row of plan.rows)
          sweepPolyline(op, data, gridW, gridH, stockT, row, false, stamp, stepR);
      }
    }
    return;
  }

  // Region pockets (mirrors gcode.ts): resolve each parametric region from live
  // geometry and pocket it with enclosed loops as islands.
  if (op.type === "pocket" && op.regions && op.regions.length > 0) {
    const loops = collectClosedLoops(entityMap.values() as Iterable<Entity>);
    for (const ref of op.regions) {
      const region = resolveRegion(ref, loops);
      if (region)
        rasPocketPolygon(region.outer, region.holes, op, data, gridW, gridH, stockT, stamp, stepR);
    }
    return;
  }

  // Collect island polygons for pocket operations.
  const islandSet = new Set(op.islandIds ?? []);
  const islands: Vec2[][] = [];
  if (op.type === "pocket" && islandSet.size > 0) {
    for (const id of islandSet) {
      const e = entityMap.get(id) as any;
      if (!e || e.isConstruction) continue;
      if (e instanceof CircleEntity) {
        const nSegs = Math.max(64, Math.ceil((2 * Math.PI * e.radius) / 0.5));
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
      .map((id) => entityMap.get(id))
      .filter((e): e is Entity => !!e && !(e as Entity).isConstruction);
    for (const { verts } of chainOpenCurvesIntoLoops(islandCurveEnts).loops) islands.push(verts);
  }

  // Chain any selected open curves into closed polygons for profile/pocket ops.
  if (op.type === "profile" || op.type === "pocket") {
    const curveEnts = op.entityIds
      .filter((id) => !islandSet.has(id))
      .map((id) => entityMap.get(id))
      .filter((e): e is Entity => !!e && !(e as Entity).isConstruction);
    if (curveEnts.length > 0) {
      const { loops } = chainOpenCurvesIntoLoops(curveEnts);
      for (const { verts, ids } of loops) {
        if (op.type === "pocket")
          rasPocketPolygon(verts, islands, op, data, gridW, gridH, stockT, stamp, stepR);
        else rasProfilePolygon(verts, op, data, gridW, gridH, stockT, stamp, stepR);

        for (const id of ids) lineSegIds.add(id);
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
            stamp,
            stepR,
          );
        continue;
      }
      const contours = textToContours(ent);
      for (const c of contours) {
        if (op.type === "engrave")
          sweepPolyline(op, data, gridW, gridH, stockT, c.points, c.closed, stamp, stepR);
        else if (op.type === "profile" && c.closed)
          rasProfilePolygon(c.points, op, data, gridW, gridH, stockT, stamp, stepR);
      }
      continue;
    }

    if (op.type === "drill") {
      if (ent instanceof CircleEntity) {
        const cx = ent.center.x * RES;
        const cy = ent.center.y * RES;
        for (const z of depthPasses(op)) stamp(cx, cy, stockT + z);
      }
    } else if (op.type === "relief-rough") {
      if (ent instanceof RasterImageEntity) rasReliefRough(ent, op, doc, stamp, stockT);
    } else if (op.type === "engrave") {
      if (ent instanceof RasterImageEntity) {
        // Relief needs a depth-shaping bit, or a laser which we simulate with a
        // fake depth. The SAME predicate the emitter screens on — previewing a
        // carve the program then refuses is the divergence this guards.
        if (reliefToolSupported(op) || isLaser)
          rasRelief(ent, op, doc, stamp, stockT, isLaser);
      } else if (ent instanceof LineEntity)
        sweepPolyline(op, data, gridW, gridH, stockT, [ent.a, ent.b], false, stamp, stepR);
      else if (ent instanceof CircleEntity)
        sweepCircle(
          op,
          data,
          gridW,
          gridH,
          stockT,
          ent.center.x,
          ent.center.y,
          ent.radius,
          stamp,
          stepR,
        );
      else if (ent instanceof RectEntity)
        sweepPolyline(op, data, gridW, gridH, stockT, ent.outlinePoints(), true, stamp, stepR);
      else if (ent instanceof PolylineEntity)
        sweepPolyline(
          op,
          data,
          gridW,
          gridH,
          stockT,
          ent.outlinePoints(),
          ent.closed,
          stamp,
          stepR,
        );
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
          stamp,
          stepR,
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
          stamp,
          stepR,
        );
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
          stamp,
          stepR,
        );
      else if (ent instanceof RectEntity)
        rasPocketPolygon(
          ent.outlinePoints(),
          islands,
          op,
          data,
          gridW,
          gridH,
          stockT,
          stamp,
          stepR,
        );
      else if (ent instanceof PolylineEntity && ent.closed)
        rasPocketPolygon(
          ent.outlinePoints(),
          islands,
          op,
          data,
          gridW,
          gridH,
          stockT,
          stamp,
          stepR,
        );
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
          stamp,
          stepR,
        );
      else if (ent instanceof RectEntity)
        rasProfilePolygon(ent.outlinePoints(), op, data, gridW, gridH, stockT, stamp, stepR);
      else if (ent instanceof PolylineEntity && ent.closed)
        rasProfilePolygon(ent.outlinePoints(), op, data, gridW, gridH, stockT, stamp, stepR);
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
): void {
  if (op.toolType !== "v-bit" || (op.chamferWidth ?? 0) <= 0) return;
  const cop = { ...op, depth: chamferDepth(op) };
  const stamp = makeStampFn(cop, data, gridW, gridH, stockT, false, offX, offY);
  const stepR = makeStepFn(cop, stockT);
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
        sweepPolyline(cop, data, gridW, gridH, stockT, p, true, stamp, stepR);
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
      sweepCircle(cop, data, gridW, gridH, stockT, ent.center.x, ent.center.y, r, stamp, stepR);
    } else if (ent instanceof RectEntity) {
      closed(ent.outlinePoints());
    } else if (ent instanceof PolylineEntity && ent.closed) {
      closed(ent.outlinePoints());
    } else if (ent instanceof PolylineEntity) {
      sweepPolyline(cop, data, gridW, gridH, stockT, ent.outlinePoints(), false, stamp, stepR);
    } else if (ent instanceof LineEntity) {
      sweepPolyline(cop, data, gridW, gridH, stockT, [ent.a, ent.b], false, stamp, stepR);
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
        stamp,
        stepR,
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
        stamp,
        stepR,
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
  data: Float32Array,
  gridW: number,
  gridH: number,
  stockT: number,
  offX: number,
  offY: number,
): void {
  if (op.toolType !== "v-bit") return;
  // The height of the surface this carve starts from -- the stock top, or the
  // floor an earlier op left. `stampVCone` measures the cone's lateral reach as
  // `surface - depth`, so handing it the stock top for a carve on a pocket floor
  // paints a footprint `|startDepth| * tan(halfAngle)` wider than the bit can
  // actually make (harmless to the result, since the stamp takes a min, but it
  // scans a box ~2x too big on every stamp).
  const surfaceT = stockT - Math.abs(startDepthOf(op));
  const stamp = makeStampFn(op, data, gridW, gridH, surfaceT, false, offX, offY);
  const halfTan = Math.tan(halfAngleRad(op));
  const tipR = Math.min(op.diameter / 2, Math.max(0, op.tipDiameter ?? 0) / 2);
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
      // NB: the footprint rule ALONE -- deliberately without the scallop cap
      // `makeStepFn` puts on a lone swept path. A peel's rings sit `vStep`
      // apart, so neighbouring rings fill each other's scallops and the ripple
      // here is already 0.107mm, under half a cell. Capping this too took the
      // 40mm-square peel from 39ms to 196ms for no visible gain (2026-09-01).
      const footR = tipR + Math.max(0, surfaceT - depth) * halfTan;
      const stepR = Math.max(1 / RES, footR);
      for (const loop of pass.loops) {
        const np = loop.length;
        if (np < 2) continue;
        for (let i = 0; i < np; i++) walkSegment(loop[i], loop[(i + 1) % np], stepR, depth, stamp);
      }
    }
  };

  // Picked regions take precedence (they carry counters as holes).
  if (op.regions && op.regions.length > 0) {
    const loops = collectClosedLoops(entityMap.values() as Iterable<Entity>);
    for (const ref of op.regions) {
      const region = resolveRegion(ref, loops);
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
      const nSegs = Math.max(64, Math.ceil((2 * Math.PI * ent.radius) / 0.5));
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
  const cut = isLaser ? field : clipReliefField(toolContactField(field, op, maxDepth), op, doc, ent);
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

function makeStampFn(
  op: CAMOperation,
  data: Float32Array,
  w: number,
  h: number,
  stockT: number,
  isLaser: boolean = false,
  offX: number = 0,
  offY: number = 0,
): StampFn {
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
    return (cx, cy, d) => stampDisc(data, w, h, cx - offX, cy - offY, dotR, Math.max(d, floorH));
  }
  const R = op.diameter / 2;
  const Rcell = R * RES;
  const tt = op.toolType ?? "end-mill";

  if (tt === "ball-nose") {
    return (cx, cy, d) => stampBallNose(data, w, h, cx - offX, cy - offY, R, d);
  }
  if (tt === "v-bit") {
    // Same half-angle law (and degenerate-angle clamp) as `grooveWidth` and the
    // tool profile the toolpath is dilated by — one definition, three readers.
    const halfTan = Math.tan(halfAngleRad(op));
    const tipR = Math.min(R, Math.max(0, op.tipDiameter ?? 0) / 2);
    return (cx, cy, d) =>
      stampVCone(data, w, h, cx - offX, cy - offY, halfTan, d, stockT, Infinity, tipR);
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
    return (cx, cy, d) => stampVCone(data, w, h, cx - offX, cy - offY, tipHalfTan, d, stockT, R);
  }
  if (tt === "tapered-ball-nose") {
    // CompositeCutter: ball tip + cone body. Same flank law the toolpath is
    // dilated by (taperedBallHeight) — not a second copy — so the preview cannot
    // disagree with the program it previews.
    const halfTan = Math.tan(halfAngleRad(op));
    const r = Math.min(R, Math.max(0, op.tipDiameter ?? 0) / 2);
    return (cx, cy, d) =>
      stampTaperedBallNose(data, w, h, cx - offX, cy - offY, R, r, halfTan, d, stockT);
  }
  // end-mill (and any unrecognised type): flat disc
  return (cx, cy, d) => stampDisc(data, w, h, cx - offX, cy - offY, Rcell, d);
}

/**
 * Step radius for a tool whose footprint is the SAME at every depth, which is
 * every tool but the V-bit — see {@link makeStepFn} for that one.
 */
function flatToolR(op: CAMOperation, isLaser: boolean): number {
  // The laser mark is floored at one cell wide (see makeStampFn), so stepping by
  // a fraction of a cell keeps swept lines solid without oversampling far below
  // the grid resolution (the old raw dot-pitch stepped ~10× finer than a cell).
  if (isLaser) return Math.max((op.rasterDotPitch ?? 0.1) / 2, 1 / RES);
  return op.diameter / 2;
}

/**
 * How far apart to space stamps along a swept path, as a function of the DEPTH
 * the pass is cutting at. Built once per op, next to {@link makeStampFn} and
 * reading `isLaser` ahead of `toolType` exactly as that does, so the spacing and
 * the stamp it spaces can never disagree about which tool this is.
 *
 * Every tool but the V-bit has one footprint at every depth, so this hands back
 * the constant {@link flatToolR} gives and nothing about those paths changes.
 * The V-cone is the exception, and needs its own law for two reasons:
 *
 *  1. Its contact radius SHRINKS with depth, so a spacing taken from the
 *     deepest pass leaves the shallow ones as disconnected craters — the same
 *     DOTS the peel was fixed for in `rasVcarve`.
 *
 *  2. More importantly, the leftover scallop between two stamps is
 *     `(spacing / 2 - tipR) / tanHalf` deep on the centreline (invert
 *     `coneHeight` — but see the flat-tip note below, where the worst point is
 *     NOT the centreline), so spacing at a FRACTION OF THE FOOTPRINT makes the
 *     ripple grow in proportion to depth:
 *     a 5mm-deep 60° groove stepped at half its 2.93mm footprint scallops by
 *     1.27mm at the centreline. That is the surface ripple, and no amount of
 *     per-pass shrinking touches it, because the deepest pass's own footprint IS
 *     the number the old rule used. Measured 0.644mm -> 0.035mm.
 *
 * So cap the spacing at the scallop budget — one grid cell, below which nothing
 * the preview can draw changes — and keep the footprint as the ceiling and one
 * cell as the floor. `walkSegment` spaces at HALF what we return, hence the 2x.
 *
 * That cap costs ~5x the stamps, which is only worth paying where the swept
 * groove IS the surface. An op that CLEARS AN AREA lays its passes a stepover
 * apart and the ridges between them dwarf the scallop: a 12mm 60° bit pocketing
 * at 0.4 stepover leaves 4.157mm of corduroy, against the 0.25mm the cap would
 * buy back — an artefact 6% the size of the one beside it, for 11x the time
 * (68ms -> 764ms on a 160mm pocket). The floor's ASCII cross-section is
 * identical with and without. So area clearing keeps the footprint rule, the
 * same call `rasVcarve` makes for the same reason. Measured 2026-09-01.
 */
type StepFn = (depth: number) => number;

/**
 * Ops that clear an area with passes a stepover apart, rather than sweeping a
 * lone path. Their own between-pass ridges are far larger than one cell, so the
 * scallop cap is invisible on them and only costs time — see `makeStepFn`.
 */
const CLEARS_AN_AREA: Partial<Record<CAMOperation["type"], true>> = {
  pocket: true,
  face: true,
};

function makeStepFn(op: CAMOperation, stockT: number, isLaser: boolean = false): StepFn {
  if (isLaser || (op.toolType ?? "end-mill") !== "v-bit") {
    const flat = flatToolR(op, isLaser);
    return () => flat;
  }

  const halfTan = Math.tan(halfAngleRad(op));
  const tipR = Math.min(op.diameter / 2, Math.max(0, op.tipDiameter ?? 0) / 2);
  // The surface this cut starts from -- the stock top, or the floor an earlier
  // op left. The cone only reaches out from where it ENTERS material: a carve
  // that starts on a -3mm floor and ends at -5 only puts 2mm of cone in, and
  // sizing from the full 5 spaces the stamps ~2.4x too far apart. Same
  // measurement `rasVcarve` makes.
  const surfaceT = stockT - Math.abs(startDepthOf(op));
  const footAt = (depth: number): number =>
    Math.max(1 / RES, tipR + Math.max(0, surfaceT - depth) * halfTan);
  if (CLEARS_AN_AREA[op.type]) return footAt;

  // Spacing whose worst-case scallop is one cell deep, doubled because
  // `walkSegment` halves what it is given.
  //
  // For a SHARP cone the worst point is the centreline, giving `4*tanHalf/RES`.
  // A FLAT TIP moves it: out to `tipR` the tool cuts flat, so a stamp reads 0
  // there while the midpoint between two stamps has already climbed the cone,
  // and the gap peaks at exactly `y = tipR` rather than at 0. Solving
  // `[hypot(s/2, tipR) - tipR] / tanHalf <= 1/RES` for the spacing gives the
  // form below, which reduces to `4*tanHalf/RES` when `tipR` is 0. Assuming the
  // centreline was the maximum here was wrong by 1.5x -- a 0.5mm-tip bit rippled
  // 0.376mm against a 0.25mm cell. Measured, not derived on paper.
  const t = halfTan * (1 / RES);
  const scallopR = 4 * Math.sqrt(t * (2 * tipR + t));
  return (depth) => Math.min(footAt(depth), scallopR);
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

/** Stamp along a segment p0→p1, spaced at half the effective tool radius. */
function walkSegment(p0: Vec2, p1: Vec2, stepR_mm: number, depth: number, stamp: StampFn): void {
  const dx = p1.x - p0.x,
    dy = p1.y - p0.y;
  const lenMM = Math.sqrt(dx * dx + dy * dy);
  if (lenMM < 1e-9) {
    stamp(p0.x * RES, p0.y * RES, depth);
    return;
  }
  const steps = Math.max(1, Math.ceil(lenMM / (stepR_mm * 0.5)));
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    stamp((p0.x + t * dx) * RES, (p0.y + t * dy) * RES, depth);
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
  stamp: StampFn,
  stepR: StepFn,
): void {
  if (pts.length < 2) return;
  const n = pts.length;
  const segs = closed ? n : n - 1;
  for (const z of depthPasses(op)) {
    const depth = stockT + z;
    const r = stepR(depth);
    for (let i = 0; i < segs; i++) walkSegment(pts[i], pts[(i + 1) % n], r, depth, stamp);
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
  stamp: StampFn,
  stepR: StepFn,
): void {
  if (radius <= 0) return;
  for (const z of depthPasses(op)) {
    const depth = stockT + z;
    // Inside the pass loop: a V-cone's spacing is a function of the depth it is
    // cutting at, so the segment count is too.
    const steps = Math.max(32, Math.ceil((2 * Math.PI * radius) / (stepR(depth) * 0.5)));
    for (let i = 0; i <= steps; i++) {
      const a = (i / steps) * 2 * Math.PI;
      stamp((cx + radius * Math.cos(a)) * RES, (cy + radius * Math.sin(a)) * RES, depth);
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
  stamp: StampFn,
  stepR: StepFn,
): void {
  if (radius <= 0) return;
  let span = (((endAngle - startAngle) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
  if (span < 1e-9) span = 2 * Math.PI;
  for (const z of depthPasses(op)) {
    const depth = stockT + z;
    const steps = Math.max(4, Math.ceil((radius * span) / (stepR(depth) * 0.5)));
    for (let i = 0; i <= steps; i++) {
      const a = startAngle + (i / steps) * span;
      stamp((cx + radius * Math.cos(a)) * RES, (cy + radius * Math.sin(a)) * RES, depth);
    }
  }
}

// ---------------------------------------------------------------------------
// Profile helpers (offset then sweep)

function rasProfilePolygon(
  verts: Vec2[],
  op: CAMOperation,
  _data: Float32Array,
  _gridW: number,
  _gridH: number,
  stockT: number,
  stamp: StampFn,
  stepR: StepFn,
): void {
  const toolR = op.diameter / 2;
  const paths = offsetPolygon(verts, op.side === "outside" ? toolR : -toolR);
  // Mirror the G-code so the preview shows dog-bone corner relief (inside only).
  const dogbone = op.cornerStyle === "dogbone" || op.cornerStyle === "tbone";

  const tabs = op.tabs;
  const tabsBySpacing = tabs?.strategy === "spacing" && (tabs.spacing ?? 0) > 0;
  const hasTabs = !!(
    tabs?.enabled &&
    (tabs.count > 0 || tabsBySpacing) &&
    tabs.width > 0 &&
    tabs.height > 0
  );
  // Match the G-code: tab height is measured from the stock bottom, not the cut
  // floor, so a through-cut's tabs stay in real material. See cam/gcode.ts.
  const tabZOff = hasTabs ? Math.max(op.depth, -stockT) + tabs!.height : 0;

  // Lead-in/out lengths (linear approximation of the cut path — enough to carve
  // the lead grooves into the height field so the preview matches the G-code).
  const liLen = op.leadIn && op.leadIn.type !== "none" ? (op.leadIn.length ?? 2) : 0;
  const loLen = op.leadOut && op.leadOut.type !== "none" ? (op.leadOut.length ?? 2) : 0;

  const useLead = liLen > 0 || loLen > 0;
  const unit = (a: Vec2, b: Vec2): Vec2 => {
    const dx = b.x - a.x,
      dy = b.y - a.y,
      L = Math.hypot(dx, dy) || 1;
    return { x: dx / L, y: dy / L };
  };
  for (const rawPath of paths) {
    if (rawPath.length < 2) continue;
    // Mirror the G-code: dog-bone the wall, then mid-side start only for a lead.
    const dogboneSide = op.type === "profile" && op.side === "outside" ? "outside" : "inside";
    const db = dogbone
      ? addCornerReliefs(rawPath, toolR, dogboneSide, op.cornerStyle as "dogbone" | "tbone")
      : rawPath;
    const path = useLead ? startAtLongestEdgeMid(db) : db;
    const np = path.length;

    const tIn = unit(path[0], path[1]); // entry tangent
    const tOut = unit(path[np - 1], path[0]); // exit (arrival) tangent
    const leadInP =
      liLen > 0 ? { x: path[0].x - tIn.x * liLen, y: path[0].y - tIn.y * liLen } : null;
    const leadOutP =
      loLen > 0 ? { x: path[0].x + tOut.x * loLen, y: path[0].y + tOut.y * loLen } : null;

    for (const z of depthPasses(op)) {
      const depth = stockT + z;
      const useTabsThisPass = hasTabs && z < tabZOff;

      const r = stepR(depth);
      if (leadInP) walkSegment(leadInP, path[0], r, depth, stamp);

      if (!useTabsThisPass) {
        for (let i = 0; i < np; i++) walkSegment(path[i], path[(i + 1) % np], r, depth, stamp);
      } else {
        const tabDepth = stockT + tabZOff;
        const cumLens = pathLengths(path);
        const totalLen = cumLens[path.length];
        const tabN = resolveTabCount(
          totalLen,
          tabs!.count,
          tabsBySpacing ? tabs!.spacing : undefined,
        );
        const regions = computeTabRegions(totalLen, tabN, tabs!.width);
        const segs = splitPathForTabs(path, cumLens, regions);
        // A tab rides at `tabDepth`, not `depth`, so it gets the spacing for the
        // depth it is actually cut at.
        for (const seg of segs) {
          const d = seg.isTab ? tabDepth : depth;
          walkSegment(seg.p0, seg.p1, stepR(d), d, stamp);
        }
      }

      if (leadOutP) walkSegment(path[0], leadOutP, r, depth, stamp);
    }
  }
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
  stamp: StampFn,
  stepR: StepFn,
): void {
  const toolR = op.diameter / 2;
  const cutR = op.side === "outside" ? r + toolR : r - toolR;
  if (cutR <= 0) return;
  sweepCircle(op, data, gridW, gridH, stockT, cx, cy, cutR, stamp, stepR);
}

function rasPocketPolygon(
  verts: Vec2[],
  islands: Vec2[][],
  op: CAMOperation,
  _data: Float32Array,
  _gridW: number,
  _gridH: number,
  stockT: number,
  stamp: StampFn,
  stepR: StepFn,
): void {
  const toolR = op.diameter / 2;
  const stepover = Math.max(0.01, (op.stepover ?? 0.4) * op.diameter);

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
  if (centre.length === 0) return;

  for (const region of groupContoursIntoRegions(centre)) {
    if (region.outer.length < 2) continue;
    const rows =
      region.holes.length > 0
        ? rasterRowsWithIslands(region.outer, region.holes, stepover)
        : rasterRows(region.outer, stepover);
    for (const z of depthPasses(op)) {
      const depth = stockT + z;
      const r = stepR(depth);
      for (const row of rows)
        for (let i = 0; i + 1 < row.length; i += 2)
          walkSegment(row[i], row[i + 1], r, depth, stamp);
      // Finish pass along the walls of the machinable area — its own outer
      // boundary and the island walls it actually has, with dog-bone relief when
      // set, matching the G-code's wall lap. Interior clearing rows stay plain.
      const dogboneSide = op.type === "profile" && op.side === "outside" ? "outside" : "inside";
      const wall =
        op.cornerStyle === "dogbone" || op.cornerStyle === "tbone"
          ? addCornerReliefs(
              region.outer,
              toolR,
              dogboneSide,
              op.cornerStyle as "dogbone" | "tbone",
            )
          : region.outer;
      for (const ring of [wall, ...region.holes]) {
        const n = ring.length;
        for (let i = 0; i < n; i++) walkSegment(ring[i], ring[(i + 1) % n], r, depth, stamp);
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
  stamp: StampFn,
  stepR: StepFn,
): void {
  const toolR = op.diameter / 2;
  // Same rule the emitter applies: a round tool that fits a round pocket sweeps
  // all of it, so a rest pass over one removes nothing and must preview as
  // removing nothing. (Islands put corners back, so those fall through.)
  const restD = op.restToolDiameter ?? 0;
  if (restD > op.diameter && islands.length === 0 && restD / 2 <= r) return;
  if (islands.length > 0) {
    const nSegs = Math.max(64, Math.ceil((2 * Math.PI * r) / 0.5));
    const verts: Vec2[] = Array.from({ length: nSegs }, (_, i) => {
      const a = (i / nSegs) * 2 * Math.PI;
      return { x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) };
    });
    rasPocketPolygon(verts, islands, op, data, gridW, gridH, stockT, stamp, stepR);
    return;
  }
  const cutR = r - toolR;
  if (cutR <= 0) return;
  const nSegs = Math.max(64, Math.ceil((2 * Math.PI * cutR) / 0.5));
  const verts: Vec2[] = Array.from({ length: nSegs }, (_, i) => {
    const a = (i / nSegs) * 2 * Math.PI;
    return { x: cx + cutR * Math.cos(a), y: cy + cutR * Math.sin(a) };
  });
  rasPocketPolygon(verts, [], op, data, gridW, gridH, stockT, stamp, stepR);
}
