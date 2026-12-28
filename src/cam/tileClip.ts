/**
 * Stitch phase 2b — clip a finished toolpath to one tile.
 *
 * Given a parsed program (see gcodeMotion) and a tile rectangle in the program's
 * own coordinate space, this keeps only the cutting that falls inside the tile,
 * re-entering the material with a straight plunge wherever a cut path crosses a
 * seam. Arcs are linearized to fine chords so they clip cleanly. Pass-through
 * lines (setup, spindle, tool changes, comments) are preserved in order.
 *
 * Seam entry is a plunge at plunge-rate — the same entry the generator already
 * uses at every contour start, and full-depth exactly where this tile's edge
 * must meet the neighbouring tile's. Rapids are regenerated per in-tile run, so
 * the tool never traverses at cutting depth across an excluded region.
 *
 * Scope: 2.5D toolpaths (profile / pocket / engrave / drill). Continuously
 * varying-Z paths (relief, v-carve, helical) still clip, but their entry is
 * approximated by a plunge to the run's first depth — {@link clipProgramToTile}
 * reports them via `warnings` so the export can caution the user.
 */

import type { Vec2 } from "../core/vec2";
import type { Bounds } from "../model/entities";
import { type GProgram, type GMoveEvent, type GEvent, parseProgram } from "./gcodeMotion";
import { wordMap } from "./gcodeWords";
import { addAll } from "./postprocessors/base";

interface P3 {
  x: number;
  y: number;
  z: number;
}

/** A point of a cut, with the feed of the stretch that ARRIVES at it. */
interface CutPoint extends P3 {
  f: number;
}

/** Max chord error (mm) when linearizing an arc for clipping. */
const ARC_CHORD_TOL = 0.02;
/** A run whose Z spans more than this (mm) is a 3D path, not flat 2.5D. */
const FLAT_Z_TOL = 0.01;
/** The rate (mm/min) for a cut whose program never gave one. */
const DEFAULT_FEED = 600;

// ---------------------------------------------------------------------------
// Arc linearization
// ---------------------------------------------------------------------------

/** Points along a G2 (cw) / G3 (ccw) arc from `start` to the move's end, end inclusive. */
function linearizeArc(start: P3, m: GMoveEvent): P3[] {
  const cx = start.x + (m.i ?? 0);
  const cy = start.y + (m.j ?? 0);
  const r = Math.hypot(start.x - cx, start.y - cy);
  if (r < 1e-9) return [{ x: m.x, y: m.y, z: m.z }];

  const a0 = Math.atan2(start.y - cy, start.x - cx);
  const a1 = Math.atan2(m.y - cy, m.x - cx);
  const cw = m.motion === 2;
  let sweep = a1 - a0;
  // Normalize to the correct direction; a full loop (start==end) sweeps 2π.
  if (cw) {
    while (sweep > -1e-9) sweep -= 2 * Math.PI;
  } else {
    while (sweep < 1e-9) sweep += 2 * Math.PI;
  }

  const steps = Math.max(
    1,
    Math.ceil(Math.abs(sweep) / (2 * Math.acos(Math.max(0, 1 - ARC_CHORD_TOL / r)))),
  );
  const pts: P3[] = [];
  for (let k = 1; k <= steps; k++) {
    const t = k / steps;
    const a = a0 + sweep * t;
    pts.push({
      x: cx + r * Math.cos(a),
      y: cy + r * Math.sin(a),
      z: start.z + (m.z - start.z) * t,
    });
  }
  pts[pts.length - 1] = { x: m.x, y: m.y, z: m.z }; // land exactly on the endpoint
  return pts;
}

// ---------------------------------------------------------------------------
// Run extraction — split the program into pass-through lines and cutting runs
// ---------------------------------------------------------------------------

interface CutRun {
  pts: CutPoint[];
  /** The rate to go straight down at, where a tile enters this path at a seam. */
  plunge: number;
}
type Item = { kind: "raw"; text: string } | { kind: "run"; run: CutRun };

interface Extracted {
  items: Item[];
  safeZ: number;
  hasVaryingZ: boolean;
}

/** Where the straight stretch a→b, one end below the surface, crosses it. */
function atSurface(a: P3, b: P3): P3 {
  const t = a.z / (a.z - b.z);
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, z: 0 };
}

function extractRuns(program: GProgram): Extracted {
  const items: Item[] = [];
  let prev: P3 = { x: 0, y: 0, z: 0 };
  let safeZ = -Infinity;
  let hasVaryingZ = false;

  // The feed in force. F is modal: a move without one runs at the last one given,
  // whichever line that was on.
  let f = 0;
  // The slowest rates it went down at since the last rapid. A path that ramps in is
  // first fed straight down to the surface at the plunge rate, and the ramp may run
  // faster than that along its slope, so a straight descent is the better evidence.
  let straightDown = Infinity;
  let slopingDown = Infinity;

  let run: CutRun | null = null;
  // A move that only changes Z gets its own point, so it stays vertical.
  // It once REPLACED the previous point instead ("keep the deeper point",
  // which it never did — it kept the newer one). On a tab lift the newer
  // point is the tab top, so the whole span before the tab became a long
  // climb to tab height, and the drop after it a diagonal through the tab:
  // tiled parts were left joined by wedges of uncut stock. A point that
  // changes nothing (same XY and Z) is the only one dropped.
  const cutTo = (p: P3, rate: number) => {
    if (!run) run = { pts: [], plunge: 0 };
    const last = run.pts[run.pts.length - 1];
    if (!last || Math.hypot(last.x - p.x, last.y - p.y) > 1e-9 || Math.abs(last.z - p.z) > 1e-9)
      run.pts.push({ ...p, f: rate });
  };
  const closeRun = () => {
    if (run && run.pts.length >= 1) {
      if (Number.isFinite(straightDown)) run.plunge = straightDown;
      else if (Number.isFinite(slopingDown)) run.plunge = slopingDown;
      else run.plunge = run.pts.reduce((low, p) => Math.min(low, p.f), Infinity);
      let zmin = Infinity,
        zmax = -Infinity;
      for (const p of run.pts) {
        if (p.z < zmin) zmin = p.z;
        if (p.z > zmax) zmax = p.z;
      }
      if (zmax - zmin > FLAT_Z_TOL) hasVaryingZ = true;
      items.push({ kind: "run", run });
    }
    run = null;
  };

  for (const ev of program.events) {
    if (ev.kind === "raw") {
      items.push({ kind: "raw", text: ev.text });
      f = wordMap(ev.text).get("F") ?? f;
      continue;
    }
    const m = ev;
    if (m.f !== undefined) f = m.f;
    const rate = f > 0 ? f : DEFAULT_FEED;
    const end: P3 = { x: m.x, y: m.y, z: m.z };
    const seg = m.motion === 2 || m.motion === 3 ? linearizeArc(prev, m) : [end];

    if (m.motion !== 0 && m.z < prev.z - 1e-9) {
      const straight = m.motion === 1 && Math.hypot(m.x - prev.x, m.y - prev.y) < 1e-9;
      if (straight) straightDown = Math.min(straightDown, rate);
      else slopingDown = Math.min(slopingDown, rate);
    }

    if (m.motion === 0) {
      closeRun();
      straightDown = Infinity;
      slopingDown = Infinity;
      if (m.hasZ) safeZ = Math.max(safeZ, m.z);
    } else {
      // The cut is what lies below the surface, from the point where it goes in to the
      // point where it comes out. A run once began at the first END below the surface, so
      // a ramp from Z0 lost its first stretch, and a chamfer the points of its corners.
      let a = prev;
      for (const b of seg) {
        const sideways = Math.hypot(b.x - a.x, b.y - a.y) > 1e-9;
        if (b.z < 0) {
          if (!run && sideways) cutTo(a.z < 0 ? a : atSurface(a, b), rate);
          cutTo(b, rate);
        } else {
          if (a.z < 0 && sideways) {
            if (!run) cutTo(a, rate);
            cutTo(atSurface(a, b), rate);
          }
          closeRun();
        }
        a = b;
      }
      if (end.z >= 0 && m.hasZ) safeZ = Math.max(safeZ, m.z);
    }
    prev = end;
  }
  closeRun();

  if (!Number.isFinite(safeZ)) safeZ = 5;
  return { items, safeZ, hasVaryingZ };
}

// ---------------------------------------------------------------------------
// Polyline ∩ rectangle (Liang–Barsky per segment, z interpolated)
// ---------------------------------------------------------------------------

const EPS = 1e-6;

/** Inside portion [t0,t1] of segment a→b within rect, or null if fully outside. */
function clipParams(a: Vec2, b: Vec2, r: Bounds): [number, number] | null {
  let t0 = 0,
    t1 = 1;
  const p = [-(b.x - a.x), b.x - a.x, -(b.y - a.y), b.y - a.y];
  const q = [a.x - r.min.x, r.max.x - a.x, a.y - r.min.y, r.max.y - a.y];
  for (let i = 0; i < 4; i++) {
    if (Math.abs(p[i]) < EPS) {
      if (q[i] < 0) return null;
      continue;
    }
    const t = q[i] / p[i];
    if (p[i] < 0) {
      if (t > t1) return null;
      if (t > t0) t0 = t;
    } else {
      if (t < t0) return null;
      if (t < t1) t1 = t;
    }
  }
  return [t0, t1];
}

/** The point `t` of the way along the stretch a→b, which is cut at `b`'s feed. */
const lerp = (a: CutPoint, b: CutPoint, t: number): CutPoint => ({
  x: a.x + (b.x - a.x) * t,
  y: a.y + (b.y - a.y) * t,
  z: a.z + (b.z - a.z) * t,
  f: b.f,
});

/** Split a cut polyline into the connected sub-paths that lie inside the rect. */
function clipPolyline(pts: CutPoint[], r: Bounds): CutPoint[][] {
  const out: CutPoint[][] = [];
  let cur: CutPoint[] = [];
  const flush = () => {
    if (cur.length >= 2) out.push(cur);
    cur = [];
  };

  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i],
      b = pts[i + 1];
    const c = clipParams(a, b, r);
    if (!c) {
      flush();
      continue;
    }
    const [t0, t1] = c;
    const a2 = lerp(a, b, t0),
      b2 = lerp(a, b, t1);
    if (cur.length === 0) cur.push(a2);
    else if (Math.hypot(cur[cur.length - 1].x - a2.x, cur[cur.length - 1].y - a2.y) > 1e-6) {
      flush();
      cur.push(a2);
    }
    cur.push(b2);
    if (t1 < 1 - EPS) flush(); // segment left the rect at b2
  }
  flush();
  return out;
}

// ---------------------------------------------------------------------------
// Emission
// ---------------------------------------------------------------------------

const rapid = (over: Partial<GMoveEvent>): GMoveEvent => ({
  kind: "move",
  motion: 0,
  x: 0,
  y: 0,
  z: 0,
  hasX: false,
  hasY: false,
  hasZ: false,
  ...over,
});
const feed = (over: Partial<GMoveEvent>): GMoveEvent => ({
  kind: "move",
  motion: 1,
  x: 0,
  y: 0,
  z: 0,
  hasX: false,
  hasY: false,
  hasZ: false,
  ...over,
});

/**
 * Retract, rapid to the sub-path start, straight-plunge, then cut through it, each
 * stretch at the feed it had in the source. A path has more than one: the drop off
 * the far side of a tab goes down at the plunge rate, between two cuts at the feed.
 */
function emitSubPath(
  sub: CutPoint[],
  safeZ: number,
  run: CutRun,
  prevZ: { v: number },
): GMoveEvent[] {
  const out: GMoveEvent[] = [];
  const s = sub[0];
  out.push(rapid({ z: safeZ, hasZ: true }));
  out.push(rapid({ x: s.x, y: s.y, hasX: true, hasY: true }));
  out.push(feed({ z: s.z, hasZ: true, f: run.plunge })); // plunge to depth at the seam
  prevZ.v = s.z;
  let f = run.plunge;
  for (let i = 1; i < sub.length; i++) {
    const p = sub[i];
    const zChanged = Math.abs(p.z - prevZ.v) > 1e-9;
    out.push(
      feed({
        x: p.x,
        y: p.y,
        z: p.z,
        hasX: true,
        hasY: true,
        hasZ: zChanged,
        f: p.f !== f ? p.f : undefined,
      }),
    );
    f = p.f;
    prevZ.v = p.z;
  }
  return out;
}

export interface ClipResult {
  program: GProgram;
  /** True if the tile contains any cutting. */
  hasCuts: boolean;
  /** Safe retract height (program coords) recovered from the source rapids. */
  safeZ: number;
  warnings: string[];
}

/**
 * Clip a parsed program to `rect` (in the program's coordinate space). Returns a
 * new program (still in that space — translate on emit) containing only the
 * in-tile cutting, with pass-through lines preserved.
 */
export function clipProgramToTile(program: GProgram, rect: Bounds): ClipResult {
  const { items, safeZ, hasVaryingZ } = extractRuns(program);
  const events: GEvent[] = [];
  const prevZ = { v: safeZ };
  let hasCuts = false;

  // Track whether the tool is in the material so we always lift before a
  // pass-through line (M5 / tool change) and at program end — never stop or
  // finish with the tool buried in the stock.
  let penDown = false;
  const retract = () => {
    if (penDown) {
      events.push(rapid({ z: safeZ, hasZ: true }));
      penDown = false;
      prevZ.v = safeZ;
    }
  };
  const inRect = (p: P3) =>
    p.x >= rect.min.x - EPS &&
    p.x <= rect.max.x + EPS &&
    p.y >= rect.min.y - EPS &&
    p.y <= rect.max.y + EPS;

  for (const it of items) {
    if (it.kind === "raw") {
      retract();
      events.push({ kind: "raw", text: it.text });
      continue;
    }
    const run = it.run;
    if (run.pts.length === 1) {
      // A drill / peck plunge — one point, no segments for clipPolyline to keep.
      if (inRect(run.pts[0])) {
        addAll(events, emitSubPath(run.pts, safeZ, run, prevZ));
        penDown = true;
        hasCuts = true;
      }
      continue;
    }
    for (const sub of clipPolyline(run.pts, rect)) {
      addAll(events, emitSubPath(sub, safeZ, run, prevZ));
      penDown = true;
      hasCuts = true;
    }
  }
  retract(); // lift at program end

  const warnings: string[] = [];
  if (hasVaryingZ) {
    warnings.push(
      "a toolpath varies continuously in Z (relief / v-carve / helical) — its seam entry is approximated by a plunge",
    );
  }
  return { program: { events }, hasCuts, safeZ, warnings };
}

/** Convenience: clip raw G-code text to a tile and return the parsed result. */
export function clipGCodeToTile(gcode: string, rect: Bounds): ClipResult {
  return clipProgramToTile(parseProgram(gcode), rect);
}

/**
 * Bounding box of all *cutting* in a program (arc-linearized), or null if it
 * cuts nothing. This is the true toolpath extent — including tool-offset and
 * lead overhang — so tiling can plan from it directly, in the G-code's own
 * coordinate space.
 */
/**
 * Every cutting run of the program as an XY polyline (arcs linearised), in the
 * program's own coordinates. Stitch keeps registration marks clear of these, so
 * a dowel hole is never drilled into a groove or a pocket floor.
 */
export function programCutPaths(program: GProgram): Vec2[][] {
  return extractRuns(program)
    .items.filter((it) => it.kind === "run")
    .map((it) => (it as { kind: "run"; run: CutRun }).run.pts.map((p) => ({ x: p.x, y: p.y })));
}

export function programCutBounds(program: GProgram): Bounds | null {
  const { items } = extractRuns(program);
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity,
    any = false;
  for (const it of items) {
    if (it.kind !== "run") continue;
    for (const p of it.run.pts) {
      any = true;
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }
  }
  return any ? { min: { x: minX, y: minY }, max: { x: maxX, y: maxY } } : null;
}
