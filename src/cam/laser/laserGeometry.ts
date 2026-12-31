/**
 * Laser geometry extraction and expansion.
 *
 * Separates the pure 2D geometry kernels (kerf polygon offsetting, loop chaining,
 * arc sampling, text outlines, area fills, and raster dithering) from G-code and
 * binary format emitters.
 */

import type { Vec2 } from "../../core/vec2";
import { flattenBezier } from "../../core/geom";
import { type CADDocument, resolveOrigin } from "../../model/document";
import {
  type Entity,
  LineEntity,
  CircleEntity,
  RectEntity,
  PolylineEntity,
  BezierEntity,
  TextEntity,
  ArcEntity,
  RasterImageEntity,
} from "../../model/entities";
import { machinableEntityMap } from "../machinable";
import { addAll } from "../postprocessors/base";
import { textToContours } from "../textOutlines";
import {
  rasterEngrave,
  type RasterScanRow,
  type RasterXf,
  makeRasterXf,
  xfPoint,
} from "../rasterEngrave";
import { getImageGrid } from "../../core/imageManager";
import type { CAMOperation } from "../types";
import { DEFAULTS } from "../types";
import { offsetPolygon, signedArea } from "../offset";
import { chainOpenCurvesIntoLoops } from "../loops";
import { perforateRuns } from "./laserPerforate";
import { rasterRows, rasterRowsWithIslands } from "../pocket";
import { groupContoursIntoRegions } from "../vcarve";
import { orderOpenChains } from "../traverseOptimize";
import type { ToolpathSegment, ToolpathBounds } from "../gcodePath";
import { expandOpPatternTargets } from "../patternExpand";
import { orderPatternOps } from "../patternPlan";

/** A drawable/cuttable primitive produced by an op's geometry dispatch. */
export type LaserPrim =
  | { kind: "poly"; pts: Vec2[]; closed: boolean }
  | { kind: "circle"; cx: number; cy: number; r: number }
  | { kind: "arc"; arc: ArcEntity }
  | { kind: "fill"; segs: Vec2[][]; overscan: number }
  | { kind: "raster"; rows: RasterScanRow[]; overscan: number; xf: RasterXf };

/** One dispatch result: a cut primitive or a skip note, kept in entity order. */
export type LaserItem = LaserPrim | { kind: "note"; text: string };

/** Sample a circle into a closed polyline for toolpaths / previews. */
export function circlePolyline(cx: number, cy: number, r: number): Vec2[] {
  const segs = Math.max(48, Math.ceil((2 * Math.PI * r) / 0.5));
  return Array.from({ length: segs }, (_, i) => {
    const a = (i / segs) * 2 * Math.PI;
    return { x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) };
  });
}

/** Sample an arc into an open polyline for toolpaths / previews. */
export function arcPolyline(arc: ArcEntity): Vec2[] {
  const span = (((arc.endAngle - arc.startAngle) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
  const segs = Math.max(2, Math.ceil((arc.radius * span) / 0.5));
  return Array.from({ length: segs + 1 }, (_, i) => {
    const a = arc.startAngle + span * (i / segs);
    return {
      x: arc.center.x + arc.radius * Math.cos(a),
      y: arc.center.y + arc.radius * Math.sin(a),
    };
  });
}

/** Which way the kerf moves the beam: out, in, or not at all on the line. */
function kerfSign(op: CAMOperation): number {
  return op.side === "on" ? 0 : op.side === "outside" ? 1 : -1;
}

/** Circle radius after profile kerf compensation (engrave = on the centreline). */
export function profileCircleRadius(r: number, op: CAMOperation, kerfCompensated: boolean): number {
  const kerf = kerfCompensated ? (op.kerfWidth ?? 0) : 0;
  return r + kerfSign(op) * (kerf / 2);
}

/** Closed contour rings of an entity for area fill, or null if it isn't closed. */
export function fillableContours(ent: Entity): Vec2[][] | null {
  if (ent instanceof CircleEntity) return [circlePolyline(ent.center.x, ent.center.y, ent.radius)];
  if (ent instanceof RectEntity) return [ent.outlinePoints()];
  if (ent instanceof PolylineEntity) return ent.closed ? [ent.outlinePoints()] : null;
  if (ent instanceof TextEntity) {
    const cs = textToContours(ent)
      .filter((c) => c.closed)
      .map((c) => c.points);
    return cs.length ? cs : null;
  }
  return null; // line / arc / bezier are open — nothing to fill
}

/** Scan-line fill of a region as a list of beam-on segments (each [a, b]). */
export function fillSegments(outer: Vec2[], holes: Vec2[][], spacing: number): Vec2[][] {
  const rows =
    holes.length > 0 ? rasterRowsWithIslands(outer, holes, spacing) : rasterRows(outer, spacing);
  const segs: Vec2[][] = [];
  for (const row of rows)
    for (let i = 0; i + 1 < row.length; i += 2) segs.push([row[i], row[i + 1]]);
  return segs;
}

/** What an area-fill engrave actually burns: region outlines plus the flood. */
export interface LaserFillGeometry {
  /** Closed rings burned as crisp edges — outer boundaries and their holes. */
  outlines: Vec2[][];
  /** Beam-on scan segments flooding the interiors (each `[a, b]`), world mm. */
  segments: Vec2[][];
  /** Ids of targeted entities that aren't closed, so can't be filled. */
  skipped: string[];
}

/**
 * Resolve what an `laserFill` engrave burns, in world mm: every targeted closed
 * contour grouped even–odd into solids-with-holes, each region outlined, and the
 * interiors flooded with scan segments.
 */
export function laserFillGeometry(
  op: CAMOperation,
  entityMap: Map<string, Entity>,
): LaserFillGeometry {
  const contours: Vec2[][] = [];
  const skipped: string[] = [];
  for (const id of op.entityIds) {
    const ent = entityMap.get(id);
    if (!ent || ent.isConstruction) continue;
    const cs = fillableContours(ent);
    if (cs) contours.push(...cs);
    else skipped.push(ent.id);
  }
  const spacing = Math.max(0.01, op.laserFillSpacing ?? DEFAULTS.laserFillSpacing);
  const outlines: Vec2[][] = [];
  const segments: Vec2[][] = [];
  for (const region of groupContoursIntoRegions(contours)) {
    outlines.push(region.outer, ...region.holes);
    addAll(segments, fillSegments(region.outer, region.holes, spacing));
  }
  return { outlines, segments, skipped };
}

/**
 * Build the raster-engrave primitive for one image entity.
 */
export function rasterItemsForImage(ent: RasterImageEntity, op: CAMOperation): LaserItem[] {
  const grid = getImageGrid(ent.imageId);
  if (!grid) return [{ kind: "note", text: `image (${ent.id}) pixels not loaded — skipped` }];

  const rows = rasterEngrave(grid, {
    widthMM: ent.widthMM,
    heightMM: ent.heightMM,
    lineIntervalMM:
      op.rasterLineInterval && op.rasterLineInterval > 0
        ? op.rasterLineInterval
        : DEFAULTS.rasterLineInterval,
    dotPitchMM: op.rasterDotPitch,
    maxPower: op.laserPower ?? DEFAULTS.laserPower,
    minPower: op.rasterMinPower ?? DEFAULTS.rasterMinPower,
    invert: op.rasterInvert,
    dither: op.rasterDither,
    flipX: ent.flipX,
    flipY: ent.flipY,
  });
  if (rows.length === 0)
    return [
      { kind: "note", text: `image (${ent.id}) engraved nothing (blank or zero size) — skipped` },
    ];

  return [
    {
      kind: "raster",
      rows,
      overscan: Math.max(0, op.laserOverscan ?? 0),
      xf: makeRasterXf(ent.position, ent.angle),
    },
  ];
}

/**
 * Kerf-compensate a closed contour for a profile cut: offset outward ("outside")
 * or inward ("inside") by half the op's kerf width. 0 kerf = cut on the line.
 */
export function kerfPaths(verts: Vec2[], op: CAMOperation, kerfCompensated: boolean): Vec2[][] {
  const kerf = op.kerfWidth ?? 0;
  if (!kerfCompensated || kerf <= 0) return [verts];
  const ccw = signedArea(verts) >= 0 ? verts : [...verts].reverse();
  const d = kerfSign(op) * (kerf / 2);
  const offs = offsetPolygon(ccw, d);
  return offs.length ? offs : [];
}

/**
 * Push one closed ring, splitting it into perforated beam-ON runs (open
 * polylines, so the generator/preview naturally travel beam-off through each
 * gap) when the op asks for perforation, or as a single closed loop otherwise.
 */
function pushClosedRing(items: LaserItem[], ring: Vec2[], op: CAMOperation): void {
  if (op.type !== "profile" || !op.perforate?.enabled) {
    items.push({ kind: "poly", pts: ring, closed: true });
    return;
  }
  const runs = perforateRuns(ring, op.perforate);
  if (runs === null) {
    items.push({ kind: "poly", pts: ring, closed: true }); // gapWidth <= 0, no-op
    return;
  }
  if (runs.length === 0) {
    items.push({
      kind: "note",
      text:
        `a perforated profile vanished — ${op.perforate.count} gap(s) of ${op.perforate.gapWidth}mm ` +
        `consume the whole cut — skipped`,
    });
    return;
  }
  for (const run of runs) items.push({ kind: "poly", pts: run, closed: false });
}

/**
 * Push the kerf-compensated ring(s) of a closed profile contour.
 */
export function pushClosedProfile(
  items: LaserItem[],
  verts: Vec2[],
  op: CAMOperation,
  kerfCompensated: boolean,
): void {
  const paths = kerfPaths(verts, op, kerfCompensated);
  if (paths.length === 0) {
    items.push({
      kind: "note",
      text: `a closed profile vanished under inside kerf ${op.kerfWidth}mm (wider than the feature) — skipped`,
    });
    return;
  }
  for (const p of paths) pushClosedRing(items, p, op);
}

export interface LaserOpItemOptions {
  kerfCompensated?: boolean;
}

/**
 * Expand an operation's entities into ordered cut primitives (kerf applied for
 * closed profiles) plus any skip notes. Shared by the G-code emitter, DSP encoders,
 * and preview backplot.
 */
export function laserOpItems(
  op: CAMOperation,
  doc: CADDocument,
  opts: LaserOpItemOptions = {},
): LaserItem[] {
  const kerfCompensated = opts.kerfCompensated ?? true;

  if (op.type !== "profile" && op.type !== "engrave" && op.type !== "score")
    return [
      {
        kind: "note",
        text: `${op.type} has no laser equivalent — use Cut, Score, or Engrave; skipped`,
      },
    ];

  const entityMap = machinableEntityMap(doc);
  const profile = op.type === "profile";
  const items: LaserItem[] = [];

  // Raster engrave: an Engrave op targeting image entities.
  if (op.type === "engrave") {
    const live = op.entityIds
      .map((id) => entityMap.get(id))
      .filter((e): e is Entity => !!e && !e.isConstruction);
    const images = live.filter((e): e is RasterImageEntity => e instanceof RasterImageEntity);
    if (images.length > 0) {
      for (const img of images) items.push(...rasterItemsForImage(img, op));
      const others = live.length - images.length;
      if (others > 0)
        items.push({
          kind: "note",
          text: `raster engrave ignores ${others} non-image entit${others === 1 ? "y" : "ies"} in this op`,
        });
      return items;
    }
  }

  // Area-fill engrave: gather every closed contour.
  if (op.type === "engrave" && op.laserFill) {
    const { outlines, segments, skipped } = laserFillGeometry(op, entityMap);
    for (const id of skipped)
      items.push({ kind: "note", text: `${id} skipped — fill needs a closed shape` });
    for (const ring of outlines) items.push({ kind: "poly", pts: ring, closed: true });
    if (segments.length > 0)
      items.push({ kind: "fill", segs: segments, overscan: Math.max(0, op.laserOverscan ?? 0) });
    return items;
  }

  // Chain selected open curves into closed loops for profile cuts.
  const chainedIds = new Set<string>();
  if (profile) {
    const candidates = op.entityIds
      .map((id) => entityMap.get(id))
      .filter((e): e is Entity => !!e && !e.isConstruction);
    const { loops, leftover } = chainOpenCurvesIntoLoops(candidates);
    for (const { verts, ids } of loops) {
      pushClosedProfile(items, verts, op, kerfCompensated);
      for (const id of ids) chainedIds.add(id);
    }
    const looseLines = leftover.filter((e): e is LineEntity => e instanceof LineEntity);
    if (looseLines.length > 0) {
      items.push({
        kind: "note",
        text: `${looseLines.length} selected line(s) do not form a closed polygon — skipped`,
      });
      for (const e of looseLines) chainedIds.add(e.id);
    }
  }

  for (const id of op.entityIds) {
    if (chainedIds.has(id)) continue;
    const ent = entityMap.get(id);
    if (!ent || ent.isConstruction) continue;

    if (ent instanceof TextEntity) {
      const contours = textToContours(ent);
      if (contours.length === 0) {
        items.push({ kind: "note", text: `text "${ent.text}" — font not loaded or no glyphs` });
        continue;
      }
      for (const c of contours) {
        if (profile && c.closed) pushClosedProfile(items, c.points, op, kerfCompensated);
        else items.push({ kind: "poly", pts: c.points, closed: c.closed });
      }
      continue;
    }
    if (ent instanceof CircleEntity) {
      const r = profile ? profileCircleRadius(ent.radius, op, kerfCompensated) : ent.radius;
      if (r > 0) {
        // A perforated circle needs its gaps, so it can't stay the cheap "circle"
        // primitive (one G2 sweep) — sample it to a ring first, same as any other
        // perforated profile.
        if (profile && op.perforate?.enabled) {
          pushClosedRing(items, circlePolyline(ent.center.x, ent.center.y, r), op);
        } else {
          items.push({ kind: "circle", cx: ent.center.x, cy: ent.center.y, r });
        }
      } else
        items.push({
          kind: "note",
          text: `circle (${ent.id}) vanished under inside kerf ${op.kerfWidth}mm (radius ≤ 0) — skipped`,
        });
      continue;
    }
    if (ent instanceof RectEntity) {
      const base = ent.outlinePoints();
      if (profile) pushClosedProfile(items, base, op, kerfCompensated);
      else items.push({ kind: "poly", pts: base, closed: true });
      continue;
    }
    if (ent instanceof PolylineEntity) {
      const base = ent.outlinePoints();
      if (ent.closed) {
        if (profile) pushClosedProfile(items, base, op, kerfCompensated);
        else items.push({ kind: "poly", pts: base, closed: true });
      } else if (profile) {
        items.push({
          kind: "note",
          text: `open polyline (${ent.id}) skipped — profile requires closed geometry`,
        });
      } else {
        items.push({ kind: "poly", pts: base, closed: false });
      }
      continue;
    }
    if (ent instanceof LineEntity) {
      if (!profile) items.push({ kind: "poly", pts: [ent.a, ent.b], closed: false });
      continue;
    }
    if (ent instanceof ArcEntity) {
      if (profile)
        items.push({
          kind: "note",
          text: `arc (${ent.id}) skipped — profile requires closed geometry (use Engrave for an open arc)`,
        });
      else items.push({ kind: "arc", arc: ent });
      continue;
    }
    if (ent instanceof BezierEntity) {
      if (profile)
        items.push({
          kind: "note",
          text: `bezier (${ent.id}) skipped in profile — beziers are open paths`,
        });
      else
        items.push({
          kind: "poly",
          pts: flattenBezier(ent.p0, ent.p1, ent.p2, ent.p3, 0.05),
          closed: false,
        });
    }
  }

  // Optimize rapid travel across multiple open score/engrave paths:
  if (items.length > 1 && (op.type === "score" || op.type === "engrave")) {
    const openPolys = items.filter(
      (it): it is { kind: "poly"; pts: Vec2[]; closed: boolean } =>
        it.kind === "poly" && !it.closed,
    );
    if (openPolys.length > 1) {
      const otherItems = items.filter((it) => it.kind !== "poly" || it.closed);
      const { ox, oy } = resolveOrigin(doc);
      const chains = openPolys.map((it) => ({ pts: it.pts, data: it }));
      const ordered = orderOpenChains(chains, { x: ox, y: oy }, true);
      const orderedPolys: LaserItem[] = ordered.map((ch) => ({
        kind: "poly",
        pts: ch.pts,
        closed: false,
      }));
      return [...otherItems, ...orderedPolys];
    }
  }

  return items;
}

export interface LaserToolpathPreview {
  segments: ToolpathSegment[];
  bounds: ToolpathBounds | null;
  cutSeconds: number;
  rapidSeconds: number;
  totalSeconds: number;
}

/**
 * Generate preview segments, bounds, and duration estimate directly from
 * laser operations and geometry without generating G-code text.
 */
export function laserToolpathPreview(doc: CADDocument, ops: CAMOperation[]): LaserToolpathPreview {
  const segments: ToolpathSegment[] = [];
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  const expand = (p: Vec2): void => {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  };

  const { ox, oy } = resolveOrigin(doc);

  let cutSeconds = 0;
  let rapidSeconds = 0;
  const rapidFeed = 5000 / 60; // 5000 mm/min = ~83.3 mm/s
  let pos: Vec2 = { x: 0, y: 0 };

  const opsToRun = orderPatternOps(ops.map((o) => expandOpPatternTargets(o, doc)), doc);

  for (const op of opsToRun) {
    const feed = op.feedrate ?? DEFAULTS.feedrate;
    const cutFeed = Math.max(1, feed) / 60;
    const passes = Math.max(1, Math.round(op.laserPasses ?? DEFAULTS.laserPasses));
    const items = laserOpItems(op, doc);

    const polylines: Vec2[][] = [];
    for (const item of items) {
      if (item.kind === "poly") {
        if (item.pts.length > 0) {
          const pts = item.pts.map((p) => ({ x: p.x - ox, y: p.y - oy }));
          if (item.closed && pts.length > 1) pts.push({ ...pts[0] });
          polylines.push(pts);
        }
      } else if (item.kind === "circle") {
        const pts = circlePolyline(item.cx, item.cy, item.r).map((p) => ({
          x: p.x - ox,
          y: p.y - oy,
        }));
        if (pts.length > 0) pts.push({ ...pts[0] });
        polylines.push(pts);
      } else if (item.kind === "arc") {
        const pts = arcPolyline(item.arc).map((p) => ({
          x: p.x - ox,
          y: p.y - oy,
        }));
        polylines.push(pts);
      } else if (item.kind === "fill") {
        for (const seg of item.segs) {
          if (seg.length === 2) {
            polylines.push([
              { x: seg[0].x - ox, y: seg[0].y - oy },
              { x: seg[1].x - ox, y: seg[1].y - oy },
            ]);
          }
        }
      } else if (item.kind === "raster") {
        for (const row of item.rows) {
          for (const run of row.runs) {
            const p1 = xfPoint(item.xf, run.x0, row.y);
            const p2 = xfPoint(item.xf, run.x1, row.y);
            polylines.push([
              { x: p1.x - ox, y: p1.y - oy },
              { x: p2.x - ox, y: p2.y - oy },
            ]);
          }
        }
      }
    }

    let opCutTime = 0;
    for (const poly of polylines) {
      if (poly.length === 0) continue;
      const start = poly[0];
      const jumpDist = Math.hypot(start.x - pos.x, start.y - pos.y);
      if (jumpDist > 1e-4) {
        segments.push({ rapid: true, pts: [pos, start] });
        rapidSeconds += jumpDist / rapidFeed;
        expand(pos);
        expand(start);
      }
      segments.push({ rapid: false, pts: poly });
      for (let i = 0; i < poly.length; i++) {
        expand(poly[i]);
        if (i > 0) {
          opCutTime += Math.hypot(poly[i].x - poly[i - 1].x, poly[i].y - poly[i - 1].y) / cutFeed;
        }
      }
      pos = poly[poly.length - 1];
    }
    cutSeconds += opCutTime * passes;
  }

  const bounds =
    minX <= maxX && minY <= maxY
      ? { min: { x: minX, y: minY }, max: { x: maxX, y: maxY } }
      : null;

  return {
    segments,
    bounds,
    cutSeconds,
    rapidSeconds,
    totalSeconds: cutSeconds + rapidSeconds,
  };
}
