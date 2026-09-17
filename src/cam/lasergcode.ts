/**
 * Laser / fixed-Z jet G-code generation. The mill path (gcode.ts) wraps every
 * move in spindle + Z plunge/retract; a laser has no Z — it traces XY contours
 * at a single focus height with the beam gated on (cutting) or off (travel).
 *
 * This reuses the same pure-XY geometry the mill path does (offsetPolygon for
 * kerf compensation, fitArcs for smooth curves, textToContours / chained loops
 * for shapes) and only swaps the wrapper: beam-on per op, `G0` travels (beam
 * off), `G1/G2/G3` cuts, beam-off at the end. The controller-specific bits
 * (on/off command, power encoding, pierce) come from a {@link LaserPost} — one
 * editable file per controller family in cam/laserposts/.
 */

import type { Vec2 } from "../core/vec2";
import { machinableEntityMap } from "./machinable";
import { flattenBezier } from "../core/geom";
import { type CADDocument, resolveOrigin, stockFootprint } from "../model/document";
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
} from "../model/entities";
import { textToContours } from "./textOutlines";
import {
  rasterEngrave,
  type RasterScanRow,
  type RasterXf,
  makeRasterXf,
  xfPoint,
} from "./rasterEngrave";
import { getImageGrid } from "../core/imageManager";
import type { CAMOperation } from "./types";
import { DEFAULTS, resolveOpLaser } from "./types";
import { offsetPolygon, signedArea } from "./offset";
import { chainOpenCurvesIntoLoops } from "./loops";
import { rasterRows, rasterRowsWithIslands } from "./pocket";
import { groupContoursIntoRegions } from "./vcarve";
import { fitArcs } from "./arcfit";
import { expandOpPatternTargets } from "./patternExpand";
import { orderOpenChains } from "./traverseOptimize";
import { insertTimeEstimateComment } from "./timeEstimate";
import { n, toAsciiGcode, X, Y } from "./postprocessors/base";
import { type LaserPost, getLaserPost } from "./laserposts";
import { AIR_ON_DEFAULT, AIR_OFF_DEFAULT } from "./laserposts/base";

export interface LaserGCodeOptions {
  /**
   * Laser controller id. Machine configuration, so it arrives as an option
   * rather than off the document (see SETTINGS_MODEL.md). Unset = the default
   * beam post, which keeps direct generator calls working without a profile.
   */
  postProcessor?: string;
  /** Machine-wide custom lines injected after the G21/G90/G17 setup block. */
  customStart?: string;
  /** Machine-wide custom lines injected after the final beam-off, before M30. */
  customEnd?: string;
  /** Controller maximum power that 100% maps to (GRBL `$30`); overrides the post's default for numeric scales. */
  laserMaxPower?: number;
}

/** Split a multi-line custom block into trimmed, non-empty-trailing lines. */
function customLines(block: string | undefined): string[] {
  if (!block?.trim()) return [];
  return block.replace(/\s+$/, "").split(/\r?\n/);
}

function passCount(op: CAMOperation): number {
  return Math.max(1, Math.round(op.laserPasses ?? DEFAULTS.laserPasses));
}

// --- path tracing (no Z) -----------------------------------------------------

/**
 * The cut parameters threaded into every trace: the feed (on the first cut move
 * of each pass), `sWord` — the inline ` S<power>` appended to each cut move for
 * controllers that carry power per move (Smoothie), `""` for modal heads — and
 * `power`, the bare formatted S value (used by overscan, which sets power per
 * block explicitly for every head).
 */
interface CutCtx {
  feed: number;
  sWord: string;
  power: string;
}

/**
 * Trace a closed contour `passes` times. Each pass travels to the start with the
 * beam off (G0), then cuts the loop with arc-fitted G1/G2/G3 so curved profiles
 * stay smooth. Straight-edged shapes fit to all lines → identical to raw G1.
 */
function traceClosed(path: Vec2[], passes: number, cut: CutCtx, ox: number, oy: number): string[] {
  if (path.length < 2) return [];
  const s = path[0];
  const lines: string[] = [];
  for (let p = 0; p < passes; p++) {
    lines.push(`G0 X${X(s.x, ox)} Y${Y(s.y, oy)}`);
    let cur = s,
      first = true;
    for (const mv of fitArcs([...path, s])) {
      const f = first ? ` F${n(cut.feed)}` : "";
      if (mv.kind === "line") {
        lines.push(`G1 X${X(mv.to.x, ox)} Y${Y(mv.to.y, oy)}${f}${cut.sWord}`);
      } else {
        const cmd = mv.cw ? "G2" : "G3";
        lines.push(
          `${cmd} X${X(mv.to.x, ox)} Y${Y(mv.to.y, oy)} I${n(mv.cx - cur.x)} J${n(mv.cy - cur.y)}${f}${cut.sWord}`,
        );
      }
      cur = mv.to;
      first = false;
    }
  }
  return lines;
}

/** Trace an open polyline `passes` times on its centreline (engrave). */
function traceOpen(pts: Vec2[], passes: number, cut: CutCtx, ox: number, oy: number): string[] {
  if (pts.length < 2) return [];
  const s = pts[0];
  const lines: string[] = [];
  for (let p = 0; p < passes; p++) {
    lines.push(`G0 X${X(s.x, ox)} Y${Y(s.y, oy)}`);
    for (let i = 1; i < pts.length; i++) {
      const f = i === 1 ? ` F${n(cut.feed)}` : "";
      lines.push(`G1 X${X(pts[i].x, ox)} Y${Y(pts[i].y, oy)}${f}${cut.sWord}`);
    }
  }
  return lines;
}

/** Trace a full circle `passes` times (one G2 per pass). */
function traceCircle(
  cx: number,
  cy: number,
  r: number,
  passes: number,
  cut: CutCtx,
  ox: number,
  oy: number,
): string[] {
  if (r <= 0) return [];
  const sx = cx + r;
  const lines: string[] = [];
  for (let p = 0; p < passes; p++) {
    lines.push(`G0 X${X(sx, ox)} Y${Y(cy, oy)}`);
    lines.push(`G2 X${X(sx, ox)} Y${Y(cy, oy)} I${n(-r)} J0 F${n(cut.feed)}${cut.sWord}`);
  }
  return lines;
}

/** Trace a circular arc `passes` times (G3, CCW like the mill engrave). */
function traceArc(arc: ArcEntity, passes: number, cut: CutCtx, ox: number, oy: number): string[] {
  const span = (((arc.endAngle - arc.startAngle) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
  if (span < 1e-6) return [`; NOTE: arc (${arc.id}) has zero sweep — skipped`];
  const s = arc.startPoint,
    e = arc.endPoint;
  const iOff = arc.center.x - s.x,
    jOff = arc.center.y - s.y;
  const lines: string[] = [];
  for (let p = 0; p < passes; p++) {
    lines.push(`G0 X${X(s.x, ox)} Y${Y(s.y, oy)}`);
    lines.push(
      `G3 X${X(e.x, ox)} Y${Y(e.y, oy)} I${n(iOff)} J${n(jOff)} F${n(cut.feed)}${cut.sWord}`,
    );
  }
  return lines;
}

/**
 * Kerf-compensate a closed contour for a profile cut: offset outward ("outside")
 * or inward ("inside") by half the op's kerf width. 0 kerf = cut on the line.
 */
function kerfPaths(verts: Vec2[], op: CAMOperation, post: LaserPost): Vec2[][] {
  const kerf = op.kerfWidth ?? 0;
  if (!post.kerfCompensated || kerf <= 0) return [verts];
  const ccw = signedArea(verts) >= 0 ? verts : [...verts].reverse();
  const d = (op.side === "outside" ? 1 : -1) * (kerf / 2);
  const offs = offsetPolygon(ccw, d);
  return offs.length ? offs : [];
}

// --- per-operation geometry --------------------------------------------------

/** A drawable/cuttable primitive produced by an op's geometry dispatch. */
type LaserPrim =
  | { kind: "poly"; pts: Vec2[]; closed: boolean }
  | { kind: "circle"; cx: number; cy: number; r: number }
  | { kind: "arc"; arc: ArcEntity }
  | { kind: "fill"; segs: Vec2[][]; overscan: number }
  | { kind: "raster"; rows: RasterScanRow[]; overscan: number; xf: RasterXf };

/** One dispatch result: a cut primitive or a skip note, kept in entity order. */
type LaserItem = LaserPrim | { kind: "note"; text: string };

/** Circle radius after profile kerf compensation (engrave = on the centreline). */
function profileCircleRadius(r: number, op: CAMOperation, post: LaserPost): number {
  const kerf = post.kerfCompensated ? (op.kerfWidth ?? 0) : 0;
  return r + (op.side === "outside" ? 1 : -1) * (kerf / 2);
}

/** Closed contour rings of an entity for area fill, or null if it isn't closed. */
function fillableContours(ent: Entity): Vec2[][] | null {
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
function fillSegments(outer: Vec2[], holes: Vec2[][], spacing: number): Vec2[][] {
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
 * contour grouped even–odd into solids-with-holes (so letter counters stay
 * clear), each region outlined, and the interiors flooded with scan segments.
 *
 * Exported because the 3-D preview must remove exactly the material the beam
 * removes. When the height-map rasterizer computed its own idea of an engrave it
 * only ever stroked the outline, so a solid fill previewed as hollow lettering —
 * the program and the picture disagreed. One implementation, one answer.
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
    segments.push(...fillSegments(region.outer, region.holes, spacing));
  }
  return { outlines, segments, skipped };
}

/**
 * Build the raster-engrave primitive for one image entity: resolve its greyscale
 * pixels, sweep them into power-modulated scan rows at the op's resolution, and
 * attach the entity's local→world transform (so the emitter rotates each point).
 * The rows stay in image-local mm; a rotated image engraves along its own tilted
 * rows. Returns a skip note if the pixels are missing or it produces no burn.
 */
function rasterItemsForImage(ent: RasterImageEntity, op: CAMOperation): LaserItem[] {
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
 * Push the kerf-compensated ring(s) of a closed profile contour. If an inside
 * kerf is wider than the feature, the offset collapses to nothing — emit a note
 * instead of silently dropping the cut (mirrors the mill path's warnings).
 */
function pushClosedProfile(
  items: LaserItem[],
  verts: Vec2[],
  op: CAMOperation,
  post: LaserPost,
): void {
  const paths = kerfPaths(verts, op, post);
  if (paths.length === 0) {
    items.push({
      kind: "note",
      text: `a closed profile vanished under inside kerf ${op.kerfWidth}mm (wider than the feature) — skipped`,
    });
    return;
  }
  for (const p of paths) items.push({ kind: "poly", pts: p, closed: true });
}

/**
 * Expand an operation's entities into ordered cut primitives (kerf applied for
 * closed profiles) plus any skip notes. Shared by the G-code emitter and the
 * flat preview so the two can never drift — see {@link laserOpBody} and
 * {@link laserPreviewPaths}. Volumetric op types yield a single note.
 */
function laserOpItems(op: CAMOperation, doc: CADDocument, post: LaserPost): LaserItem[] {
  if (op.type !== "profile" && op.type !== "engrave" && op.type !== "score")
    return [
      {
        kind: "note",
        text: `${op.type} has no laser equivalent — use Cut, Score, or Engrave; skipped`,
      },
    ];

  const entityMap = machinableEntityMap(doc);
  // A score/fold follows the geometry centreline with no kerf offset (like a
  // vector engrave) — only "profile" is a kerf-compensated cut.
  const profile = op.type === "profile";
  const items: LaserItem[] = [];

  // Raster engrave: an Engrave op targeting image entities. Each image is swept as
  // a greyscale raster (power per dot). Images are handled exclusively — any other
  // entity in the same op is noted and ignored, since a raster sweep and a vector
  // trace don't mix in one op.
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

  // Area-fill engrave: gather every closed contour, group even–odd into solids
  // with holes (so letter counters stay clear), outline each, then flood the
  // interior with scan-line segments. Replaces the centreline dispatch below.
  if (op.type === "engrave" && op.laserFill) {
    const { outlines, segments, skipped } = laserFillGeometry(op, entityMap);
    for (const id of skipped)
      items.push({ kind: "note", text: `${id} skipped — fill needs a closed shape` });
    // Outline every region first (crisp edges), then flood. Keeping the flood
    // last matters for overscan on modal heads: its per-block S leaves power at 0,
    // which is fine right before the op's beam-off but would starve a later cut.
    for (const ring of outlines) items.push({ kind: "poly", pts: ring, closed: true });
    if (segments.length > 0)
      items.push({ kind: "fill", segs: segments, overscan: Math.max(0, op.laserOverscan ?? 0) });
    return items;
  }

  // Chain selected open curves (lines, arcs, beziers, open polylines) into
  // closed loops (profile only) — so a rounded-rectangle outline of lines +
  // fillet arcs cuts as one closed shape. Loose lines are noted; other
  // unchained open curves fall through to the per-entity notes below.
  const chainedIds = new Set<string>();
  if (profile) {
    const candidates = op.entityIds
      .map((id) => entityMap.get(id))
      .filter((e): e is Entity => !!e && !e.isConstruction);
    const { loops, leftover } = chainOpenCurvesIntoLoops(candidates);
    for (const { verts, ids } of loops) {
      pushClosedProfile(items, verts, op, post);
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

    // Text → glyph contours (closed for profile; each contour for engrave).
    if (ent instanceof TextEntity) {
      const contours = textToContours(ent);
      if (contours.length === 0) {
        items.push({ kind: "note", text: `text "${ent.text}" — font not loaded or no glyphs` });
        continue;
      }
      for (const c of contours) {
        if (profile && c.closed) pushClosedProfile(items, c.points, op, post);
        else items.push({ kind: "poly", pts: c.points, closed: c.closed });
      }
      continue;
    }
    if (ent instanceof CircleEntity) {
      const r = profile ? profileCircleRadius(ent.radius, op, post) : ent.radius;
      if (r > 0) items.push({ kind: "circle", cx: ent.center.x, cy: ent.center.y, r });
      else
        items.push({
          kind: "note",
          text: `circle (${ent.id}) vanished under inside kerf ${op.kerfWidth}mm (radius ≤ 0) — skipped`,
        });
      continue;
    }
    if (ent instanceof RectEntity) {
      const base = ent.outlinePoints();
      if (profile) pushClosedProfile(items, base, op, post);
      else items.push({ kind: "poly", pts: base, closed: true });
      continue;
    }
    if (ent instanceof PolylineEntity) {
      const base = ent.outlinePoints();
      if (ent.closed) {
        if (profile) pushClosedProfile(items, base, op, post);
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
      // Profile-chained lines were handled above; a leftover single line can only
      // be engraved (it's an open path).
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

/**
 * Trace area-fill scan segments `passes` times. With overscan, each lit run is
 * bracketed by beam-off run-up / run-down moves (explicit `S0`/`S<power>`, which
 * works for both modal and inline-power heads) so the head is already at feed
 * when the beam fires and decelerates after it stops — no over-burned edges.
 * Without overscan it's a plain travel + lit move per segment.
 */
function traceFill(
  segs: Vec2[][],
  overscan: number,
  passes: number,
  cut: CutCtx,
  ox: number,
  oy: number,
): string[] {
  const lines: string[] = [];
  for (let p = 0; p < passes; p++) {
    for (const [a, b] of segs) {
      if (overscan > 0) {
        const dx = b.x - a.x,
          dy = b.y - a.y,
          len = Math.hypot(dx, dy) || 1;
        const ux = (dx / len) * overscan,
          uy = (dy / len) * overscan;
        lines.push(`G0 X${X(a.x - ux, ox)} Y${Y(a.y - uy, oy)}`); // rapid before the start
        lines.push(`G1 X${X(a.x, ox)} Y${Y(a.y, oy)} F${n(cut.feed)} S0`); // run-up, beam off
        lines.push(`G1 X${X(b.x, ox)} Y${Y(b.y, oy)} S${cut.power}`); // lit pass
        lines.push(`G1 X${X(b.x + ux, ox)} Y${Y(b.y + uy, oy)} S0`); // run-down, beam off
      } else {
        lines.push(`G0 X${X(a.x, ox)} Y${Y(a.y, oy)}`);
        lines.push(`G1 X${X(b.x, ox)} Y${Y(b.y, oy)} F${n(cut.feed)}${cut.sWord}`);
      }
    }
  }
  return lines;
}

/**
 * Trace power-modulated raster rows. The head sweeps each row in alternating
 * directions (boustrophedon — no return-to-start travel) and the beam is gated
 * per run: `G0` travels (off) to the run start, then a lit `G1` carries the run's
 * power as an explicit ` S<power>` so it works on modal and inline-power heads
 * alike. Feed is set once (modal). Blank gaps between runs are just the `G0`s.
 */
function traceRaster(
  rows: RasterScanRow[],
  xf: RasterXf,
  passes: number,
  feed: number,
  overscan: number,
  post: LaserPost,
  maxPower: number | undefined,
  ox: number,
  oy: number,
): string[] {
  const lines: string[] = [];
  let setFeed = true;
  // Each row is horizontal in the image's local frame; `xf` rotates + translates
  // it into world space. `at(lx, ly)` formats one transformed point — for an
  // unrotated image this reduces to the old axis-independent X/Y (byte-identical).
  const at = (lx: number, ly: number): string => {
    const w = xfPoint(xf, lx, ly);
    return `X${X(w.x, ox)} Y${Y(w.y, oy)}`;
  };
  for (let p = 0; p < passes; p++) {
    rows.forEach((row, ri) => {
      const ltr = ri % 2 === 0;
      const runs = ltr ? row.runs : [...row.runs].reverse();
      for (const run of runs) {
        const aX = ltr ? run.x0 : run.x1;
        const bX = ltr ? run.x1 : run.x0;
        const s = post.formatPower(run.power, maxPower);
        if (overscan > 0) {
          // Beam-off run-up / run-down so the head is at feed before the dot
          // burns and decelerates after — no over-burnt run edges. The S0/S<power>
          // blocks make this work on modal and inline-power heads alike. Overscan
          // extends along the row's local +X, which `xf` rotates with the row.
          const os = ltr ? overscan : -overscan;
          lines.push(`G0 ${at(aX - os, row.y)}`);
          const f = setFeed ? ` F${n(feed)}` : "";
          lines.push(`G1 ${at(aX, row.y)}${f} S0`);
          lines.push(`G1 ${at(bX, row.y)} S${s}`);
          lines.push(`G1 ${at(bX + os, row.y)} S0`);
        } else {
          lines.push(`G0 ${at(aX, row.y)}`);
          const f = setFeed ? ` F${n(feed)}` : "";
          lines.push(`G1 ${at(bX, row.y)}${f} S${s}`);
        }
        setFeed = false;
      }
    });
  }
  return lines;
}

/** Emit the G-code trace for one cut primitive. */
function emitPrim(
  prim: LaserPrim,
  passes: number,
  cut: CutCtx,
  ox: number,
  oy: number,
  post: LaserPost,
  maxPower: number | undefined,
): string[] {
  switch (prim.kind) {
    case "poly":
      return prim.closed
        ? traceClosed(prim.pts, passes, cut, ox, oy)
        : traceOpen(prim.pts, passes, cut, ox, oy);
    case "circle":
      return traceCircle(prim.cx, prim.cy, prim.r, passes, cut, ox, oy);
    case "arc":
      return traceArc(prim.arc, passes, cut, ox, oy);
    case "fill":
      return traceFill(prim.segs, prim.overscan, passes, cut, ox, oy);
    case "raster":
      return traceRaster(
        prim.rows,
        prim.xf,
        passes,
        cut.feed,
        prim.overscan,
        post,
        maxPower,
        ox,
        oy,
      );
  }
}

// --- per-operation body ------------------------------------------------------

function laserOpBody(
  op: CAMOperation,
  doc: CADDocument,
  ox: number,
  oy: number,
  post: LaserPost,
  maxPower: number | undefined,
): string[] {
  const items = laserOpItems(op, doc, post);
  // Nothing cuttable (only notes, e.g. a volumetric op type): surface the notes
  // without firing the beam.
  if (!items.some((it) => it.kind !== "note"))
    return items.map((it) => `; NOTE: ${(it as { text: string }).text}`);

  const passes = passCount(op);
  const power = post.formatPower(op.laserPower ?? DEFAULTS.laserPower, maxPower);
  // Modal heads set power once in beamOn; inline-power heads (Smoothie) carry it
  // on every cut move instead.
  const cut: CutCtx = { feed: op.feedrate, sWord: post.inlinePower ? ` S${power}` : "", power };
  const lines: string[] = [];
  lines.push(...post.beamOn(power));
  if (post.pierce) lines.push(...post.pierce());
  for (const it of items) {
    if (it.kind === "note") {
      lines.push(`; NOTE: ${it.text}`);
      continue;
    }
    // Append element-by-element, NOT `push(...emitPrim())`: a raster prim can
    // emit millions of lines, and spreading that as call arguments overflows the
    // stack. (Other emitters are small, but this keeps one safe path.)
    for (const l of emitPrim(it, passes, cut, ox, oy, post, maxPower)) lines.push(l);
  }
  lines.push(...post.beamOff());
  return lines;
}

// --- flat preview ------------------------------------------------------------

/** Sample a circle into a closed polyline for the on-canvas preview. */
function circlePolyline(cx: number, cy: number, r: number): Vec2[] {
  const segs = Math.max(48, Math.ceil((2 * Math.PI * r) / 0.5));
  return Array.from({ length: segs }, (_, i) => {
    const a = (i / segs) * 2 * Math.PI;
    return { x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) };
  });
}

/** Sample an arc into an open polyline for the on-canvas preview. */
function arcPolyline(arc: ArcEntity): Vec2[] {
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

/** A cut path for the flat preview, in model/world coordinates. `intensity`
 *  (0..1) is set for raster-engrave runs so the preview can shade each dot by
 *  its beam power (darker image area ⇒ higher power ⇒ stronger mark); it is
 *  undefined for vector cut/engrave paths, which draw at full strength.
 *  `thickness` (mm) is the physical scan-row height for a raster run, so the
 *  renderer can stroke it at true size — that makes a dithered pattern's dots
 *  average into correct tone by coverage when zoomed out, instead of smearing. */
export interface LaserPreviewPath {
  pts: Vec2[];
  closed: boolean;
  intensity?: number;
  thickness?: number;
}

/**
 * Flatten the given laser ops into world-space cut polylines for an on-canvas
 * preview (cut paths only — travel rapids aren't drawn). Reuses the same
 * geometry dispatch as the G-code, so the preview shows exactly what the beam
 * will trace. Coordinates are in model space (no WCS offset); the renderer maps
 * them to screen.
 */
export function laserPreviewPaths(
  rawOps: CAMOperation[],
  doc: CADDocument,
  /** Machine's laser post; unset = the default beam post. */
  postProcessor?: string,
): LaserPreviewPath[] {
  const post = getLaserPost(postProcessor);
  const paths: LaserPreviewPath[] = [];
  for (const raw of rawOps) {
    // Same order as the generator, so the preview shows the layer's numbers.
    const op = expandOpPatternTargets(resolveOpLaser(raw, doc.layers, doc.entities), doc);
    for (const it of laserOpItems(op, doc, post)) {
      if (it.kind === "note") continue;
      if (it.kind === "circle")
        paths.push({ pts: circlePolyline(it.cx, it.cy, it.r), closed: true });
      else if (it.kind === "arc") paths.push({ pts: arcPolyline(it.arc), closed: false });
      else if (it.kind === "fill") {
        for (const s of it.segs) if (s.length >= 2) paths.push({ pts: s, closed: false });
      } else if (it.kind === "raster") {
        // Normalise each run's power by the op's max power so the preview shows
        // tonal contrast within the image regardless of the chosen power ceiling.
        // Runs are local; `it.xf` rotates each endpoint so the preview tilts too.
        const maxP = Math.max(1, op.laserPower ?? DEFAULTS.laserPower);
        const rowThickness =
          op.rasterLineInterval && op.rasterLineInterval > 0
            ? op.rasterLineInterval
            : DEFAULTS.rasterLineInterval;
        for (const row of it.rows)
          for (const run of row.runs)
            paths.push({
              pts: [xfPoint(it.xf, run.x0, row.y), xfPoint(it.xf, run.x1, row.y)],
              closed: false,
              intensity: Math.min(1, run.power / maxP),
              thickness: rowThickness,
            });
      } else if (it.pts.length >= 2) paths.push({ pts: it.pts, closed: it.closed });
    }
  }
  return paths;
}

// --- main entry --------------------------------------------------------------

export function generateLaserGCode(
  rawOps: CAMOperation[],
  doc: CADDocument,
  opts: LaserGCodeOptions = {},
): string {
  if (rawOps.length === 0) return "; No toolpaths\nM30\n";

  // Resolve each op's layer recipe FIRST (the layer is a property of the
  // authored geometry, and expansion mints target ids the document doesn't
  // hold), then expand pattern targets so a toolpath follows its pattern's
  // count. There is no tool resolution here — a laser's "tool" is the beam
  // recipe, which lives on the layer or inline on the op.
  const ops = rawOps.map((op) =>
    expandOpPatternTargets(resolveOpLaser(op, doc.layers, doc.entities), doc),
  );
  const { ox, oy } = resolveOrigin(doc); // Z origin is irrelevant for a laser
  const foot = stockFootprint(doc);
  const post = getLaserPost(opts.postProcessor);
  const maxPower = opts.laserMaxPower;

  const xLabel = { left: "Left", center: "Center", right: "Right" }[doc.origin.x];
  const yLabel = { front: "Front", center: "Center", back: "Back" }[doc.origin.y];

  const md = doc.metadata ?? {};
  const metaLines: string[] = [];
  if (md.job?.trim()) metaLines.push(`; Job: ${md.job.trim()}`);
  if (md.revision?.trim()) metaLines.push(`; Revision: ${md.revision.trim()}`);
  if (md.notes?.trim()) metaLines.push(`; Notes: ${md.notes.trim().replace(/\r?\n/g, " ")}`);

  const lines: string[] = [
    "; rcam generated G-code - https://rcamhub.com",
    ...metaLines,
    `; Laser post-processor: ${post.name}`,
    `; ${ops.length} toolpath${ops.length !== 1 ? "s" : ""}`,
    `; WCS origin X: ${xLabel}  Y: ${yLabel}`,
    // Rounded (not the raw values) — a laser-rotary job's wrapped dimension is
    // Math.PI * diameter and would otherwise print its full float precision.
    `; Stock: ${n(foot.width)} × ${n(foot.height)}mm`,
    "G21 ; metric",
    "G90 ; absolute",
    "G17 ; XY plane",
    ...post.programStart(),
    "",
  ];

  const startLines = customLines(opts.customStart);
  if (startLines.length > 0) lines.push("; --- custom start ---", ...startLines, "");

  // Air assist is per-op: turn it on for the first op that wants it, leave it on
  // across consecutive ops that do, and switch it off when one doesn't (or at
  // program end). Only cuttable ops can request it.
  const airOnLines = post.airOn?.() ?? AIR_ON_DEFAULT;
  const airOffLines = post.airOff?.() ?? AIR_OFF_DEFAULT;
  let airActive = false;

  for (const op of ops) {
    const isRaster =
      op.type === "engrave" &&
      op.entityIds.some((id) => doc.entities.find((e) => e.id === id) instanceof RasterImageEntity);
    const typeLabel =
      op.type === "profile"
        ? `Profile (${op.side})`
        : op.type === "score"
          ? "Score / Fold"
          : isRaster
            ? "Engrave (raster)"
            : op.laserFill
              ? "Engrave (fill)"
              : "Engrave";
    const pct = Math.max(0, Math.min(100, op.laserPower ?? DEFAULTS.laserPower));
    lines.push(
      `; --- ${typeLabel} "${op.name}"  power:${pct}% (S${post.formatPower(pct, maxPower)})  ` +
        `passes:${passCount(op)}  feed:${op.feedrate}mm/min ---`,
    );
    const wantAir = (op.type === "profile" || op.type === "engrave") && !!op.airAssist;
    if (wantAir !== airActive) {
      lines.push(...(wantAir ? airOnLines : airOffLines));
      airActive = wantAir;
    }
    for (const l of laserOpBody(op, doc, ox, oy, post, maxPower)) lines.push(l); // not spread: a raster op can emit millions of lines
    lines.push("");
  }

  if (airActive) lines.push(...airOffLines);

  // Optional end-of-program park (work coords; already in the G-code frame).
  const ep = doc.endPosition;
  if (ep) lines.push(`G0 X${n(ep.x)} Y${n(ep.y)} ; return to end position`);

  lines.push(...post.beamOff());

  const endLines = customLines(opts.customEnd);
  if (endLines.length > 0) lines.push("; --- custom end ---", ...endLines);

  lines.push("M30 ; end program");
  insertTimeEstimateComment(lines);
  return toAsciiGcode(lines.join("\n"));
}
