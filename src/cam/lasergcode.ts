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
import { type CADDocument, resolveOrigin, stockFootprint } from "../model/document";
import { type ArcEntity, RasterImageEntity } from "../model/entities";
import { type RasterScanRow, type RasterXf, xfPoint } from "./rasterEngrave";
import type { CAMOperation } from "./types";
import { DEFAULTS, resolveOpLaser } from "./types";
import { fitArcs } from "./arcfit";
import { expandOpPatternTargets } from "./patternExpand";
import { insertTimeEstimateComment } from "./timeEstimate";
import { keepCommentsOnOneLine, n, toAsciiGcode, X, Y } from "./postprocessors/base";
import { type LaserGCodePost, DEFAULT_LASER_POST, getLaserPost } from "./laserposts";
import { AIR_ON_DEFAULT, AIR_OFF_DEFAULT, isBinaryLaserPost } from "./laserposts/base";
import {
  type LaserFillGeometry,
  type LaserPrim,
  laserFillGeometry,
  laserOpItems,
  circlePolyline,
  arcPolyline,
} from "./laser/laserGeometry";

export { type LaserFillGeometry, laserFillGeometry, laserOpItems };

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
  post: LaserGCodePost,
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
  post: LaserGCodePost,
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

/**
 * Adds one traced line, with the beam switched to what that line needs, for a controller that
 * keeps it lit through a G0 (`litInTravel`). Power per block (` S…`, from fills and images)
 * becomes the M3 before it: Marlin takes no power from a G1 unless it was put in inline mode.
 */
function beamSwitcher(lines: string[], post: LaserGCodePost, power: string) {
  let now = "0";
  return (line: string): void => {
    const cut = /^G[123] /.test(line);
    const s = / S([\d.]+)$/.exec(line)?.[1];
    const want = cut ? (s ?? power) : "0";
    if (cut || line.startsWith("G0 ")) {
      if (Number(want) !== Number(now))
        lines.push(...(Number(want) > 0 ? post.beamOn(want) : post.beamOff()));
      now = want;
    }
    lines.push(cut ? line.replace(/ S[\d.]+$/, "") : line);
  };
}

function laserOpBody(
  op: CAMOperation,
  doc: CADDocument,
  ox: number,
  oy: number,
  post: LaserGCodePost,
  maxPower: number | undefined,
): string[] {
  const items = laserOpItems(op, doc, { kerfCompensated: post.kerfCompensated });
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
  if (!post.litInTravel) lines.push(...post.beamOn(power));
  const add = post.litInTravel
    ? beamSwitcher(lines, post, power)
    : (line: string) => void lines.push(line);
  if (post.pierce) lines.push(...post.pierce());
  for (const it of items) {
    if (it.kind === "note") {
      lines.push(`; NOTE: ${it.text}`);
      continue;
    }
    // Append element-by-element, NOT `push(...emitPrim())`: a raster prim can
    // emit millions of lines, and spreading that as call arguments overflows the
    // stack. (Other emitters are small, but this keeps one safe path.)
    for (const l of emitPrim(it, passes, cut, ox, oy, post, maxPower)) add(l);
  }
  lines.push(...post.beamOff());
  return lines;
}

// --- flat preview ------------------------------------------------------------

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
    for (const it of laserOpItems(op, doc, { kerfCompensated: post.kerfCompensated })) {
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
  if (rawOps.length === 0) {
    const p = getLaserPost(opts.postProcessor);
    const end = isBinaryLaserPost(p) ? undefined : (p as LaserGCodePost).programEnd?.();
    return `; No toolpaths\n${end?.split(" ;")[0] ?? "M30"}\n`;
  }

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
  const rawPost = getLaserPost(opts.postProcessor);
  const post: LaserGCodePost = isBinaryLaserPost(rawPost)
    ? DEFAULT_LASER_POST
    : (rawPost as unknown as LaserGCodePost);
  const maxPower = opts.laserMaxPower;

  const xLabel = { left: "Left", center: "Center", right: "Right" }[doc.origin.x];
  const yLabel = { front: "Front", center: "Center", back: "Back" }[doc.origin.y];

  const md = doc.metadata ?? {};
  const metaLines: string[] = [];
  if (md.job?.trim()) metaLines.push(`; Job: ${md.job.trim()}`);
  if (md.revision?.trim()) metaLines.push(`; Revision: ${md.revision.trim()}`);
  if (md.notes?.trim()) metaLines.push(`; Notes: ${md.notes.trim()}`);

  const lines: string[] = [
    "; RapidCAM generated G-code - https://rapidcam.app",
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
        ? `Profile (${op.side === "on" ? "on the line" : op.side})`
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

  lines.push(post.programEnd?.() ?? "M30 ; end program");
  keepCommentsOnOneLine(lines);
  insertTimeEstimateComment(lines);
  return toAsciiGcode(lines.join("\n"));
}
