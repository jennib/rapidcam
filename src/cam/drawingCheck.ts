/**
 * Does the G-code cut what the drawing says? An independent check, for the
 * Adversary spike. Test-only: nothing here ships, and it is not in `validate`.
 *
 * It reads the program TEXT with its own small parser (not src/cam/moveStream,
 * the parser pre-flight already trusts), simulates a flat cutter as discs on a
 * grid, and compares what was cut with an intent built from the drawn shapes
 * using clipper2 directly.
 *
 * What it shares with the generator, and only this: the origin offset
 * (resolveOrigin), the `; --- <Type> "<name>" T1 dia …` header that names each
 * operation, and the drawn outline of a rectangle or polyline (outlinePoints,
 * fillets included), which is the drawing itself rather than CAM. A bug in the
 * origin or the header would show as every operation misaligned, which the
 * examples test would report at once.
 *
 * Per operation it reports these kinds of disagreement:
 *   outside   cut material the drawing keeps: inside a shape it leaves standing, or
 *             outside a pocket or drill
 *   overshoot a profile cut past its kerf into empty space, at sharp corners. This is
 *             information, not a finding: it removes waste, and matters only near a
 *             kept shape
 *   missing   material the drawing says to remove that the program did not cut
 *             to the operation's depth (tab bridges are not missing: see below)
 *   tabs      the number of tab bridges left standing differs from the spec
 *   depth     the program's depth differs from the operation's
 *   tool      the program's cutter differs from the operation's
 * Counts are in cells of CELL mm. Within BAND of an edge neither side is judged.
 *
 * Tabs: a bridge is a patch of the kerf cut only down to the tab top
 * (floor + height), so it is recognised by its depth, not by where it sits. The
 * spec sets how many there are; their positions and widths are not compared.
 *
 * Not judged, and reported as skipped with the reason. A skip is not a pass:
 * text and multi-entity region loops, flood-fill pockets without loops,
 * V-bits and ball nose, laser, rotary, flip, inlay, relief, facing, and tabs on
 * several outlines. Ops with no header in the program are reported as absent.
 *
 * DECISION (to confirm with the owner): a picked outline lying inside another
 * picked outline is an island. The help text promised that; the generator clears
 * it and lint warns. The oracle judges the drawing, so it flags the generator.
 */

import {
  differenceD,
  EndType,
  FillRule,
  inflatePathsD,
  intersectD,
  JoinType,
  unionD,
} from "clipper2-ts";
import { type CADDocument, resolveOrigin } from "../model/document";
import { EXACT_FIT_EPS } from "./clearing";
import { drillBottom } from "./drillTip";
import { outlineKeepOut } from "./jointTabs";
import { nameInProgram } from "./postprocessors/base";
import { tabsStayOn } from "./tabs";
import { type CAMOperation, resolveOpTool } from "./types";
import {
  CircleEntity,
  EllipseEntity,
  type Entity,
  PolyBezierEntity,
  PolylineEntity,
  RectEntity,
} from "../model/entities";

export interface P {
  x: number;
  y: number;
}
type Polys = P[][];

/** mm per grid cell. */
export const CELL = 0.2;
/** Cutter must reach this far below the top to count as cutting. */
export const CUT_BELOW_TOP = 0.05;
/** Edge fuzz (mm) neither side is judged within. */
export const BAND = 2 * CELL;
/** Fewer cells than this is aliasing, not a finding. */
export const MIN_CELLS = 3;
/** mm: a cut within this of the operation's depth (or tab top) counts as there. */
export const DEPTH_TOL = 0.05;
const CIRCLE_SEGS = 96;

export interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface TabCheck {
  /** Tab bridges found in the cut. */
  found: number;
  /** Tab bridges the spec sets. */
  expected: number;
  /**
   * The fewest and the most that still match the spec. Both are the count itself when
   * the spec sets one and nothing keeps tabs off part of an outline.
   */
  least: number;
  most: number;
}

export interface OpReport {
  name: string;
  type: string;
  status: "checked" | "skipped" | "absent";
  reason?: string;
  /**
   * Cells the program cut that the drawing keeps: material inside a shape the
   * drawing leaves standing, or outside a pocket or drill's drawn area. A finding.
   */
  outside: number;
  /**
   * Profile only: cells cut past the kerf into empty space, away from any kept
   * shape. This is the sharp-corner overshoot. Information, not a finding: it
   * removes waste, and it matters only where a kept shape is close to the corner.
   */
  overshoot: number;
  /** Cells the drawing removes that the program did not cut to depth. */
  missing: number;
  /** Cutter diameter the program posted for this op (mm), if read. */
  programTool?: number;
  /** The op's own diameter (mm), the design's view of the cutter. */
  designTool: number;
  /** Depth the program posted (mm), if read. */
  programDepth?: number;
  /** The op's own depth (mm). */
  designDepth: number;
  /**
   * Profile only: how far the cut stops above the bottom of the stock, in mm. Above
   * zero, the part stays attached: nothing frees it.
   */
  stopsShort?: number;
  /** The stock thickness the check used, in mm. */
  stockMm?: number;
  /** The op's shapes, so a report row can light them on the canvas. */
  entityIds: string[];
  tabs?: TabCheck;
  outsideAt?: Box;
  overshootAt?: Box;
  missingAt?: Box;
}

export function isFinding(r: OpReport): boolean {
  if (r.status === "absent") return true;
  if (r.status !== "checked") return false;
  return (
    r.outside >= MIN_CELLS ||
    r.missing >= MIN_CELLS ||
    toolMismatch(r) ||
    depthMismatch(r) ||
    tabMismatch(r) ||
    (r.stopsShort ?? 0) > 0.01
  );
}

export function toolMismatch(r: OpReport): boolean {
  return r.programTool !== undefined && Math.abs(r.programTool - r.designTool) > 0.01;
}

export function depthMismatch(r: OpReport): boolean {
  return r.programDepth !== undefined && Math.abs(r.programDepth - r.designDepth) > 0.01;
}

export function tabMismatch(r: OpReport): boolean {
  if (!r.tabs) return false;
  return r.tabs.found < r.tabs.least || r.tabs.found > r.tabs.most;
}

// ---------------------------------------------------------------- program text

export type Item =
  | {
      kind: "header";
      line: number;
      name: string | null;
      dia: number | null;
      depth: number | null;
      tool: string;
    }
  | {
      kind: "move";
      line: number;
      motion: 0 | 1 | 2 | 3;
      x0: number;
      y0: number;
      z0: number;
      x1: number;
      y1: number;
      z1: number;
      cx: number;
      cy: number;
    }
  | { kind: "unsupported"; line: number; code: string };

// `; --- Pocket "Pocket recess"  T1 dia 6mm End Mill  depth:-4mm ---` (mill) and
// `; --- Engrave "Engrave rings"  power:45% (S450)  passes:1  feed:1500mm/min ---`
// (laser). Any `; --- ` line delimits a block; only the mill form carries a cutter.
const OP_HEADER = /^; --- (.+?) "(.*)"\s+(.*?)\s*---\s*$/;
const MILL_CUTTER = /^T\d+ dia ([\d.]+)mm\s+(.*?)\s+depth:(-?[\d.]+)mm/;
const ANY_HEADER = /^; --- /;
const WORD = /([A-Za-z])\s*(-?\d*\.?\d+)/g;

export function parseProgram(text: string): Item[] {
  const out: Item[] = [];
  let x = 0;
  let y = 0;
  let z = 0;
  let motion: 0 | 1 | 2 | 3 = 0;
  text.split(/\r?\n/).forEach((raw, idx) => {
    const line = idx + 1;
    const t = raw.trim();
    if (ANY_HEADER.test(t)) {
      const m = OP_HEADER.exec(t);
      const c = m ? MILL_CUTTER.exec(m[3]) : null;
      out.push(
        m
          ? {
              kind: "header",
              line,
              name: m[2],
              dia: c ? Number(c[1]) : null,
              depth: c ? Number(c[3]) : null,
              tool: c ? c[2] : m[3],
            }
          : { kind: "header", line, name: null, dia: null, depth: null, tool: "" },
      );
      return;
    }
    const body = t
      .replace(/\([^)]*\)/g, "")
      .replace(/;.*$/, "")
      .trim();
    if (!body) return;

    const words: Record<string, number> = {};
    const gcodes: number[] = [];
    for (const m of body.matchAll(WORD)) {
      const letter = m[1].toUpperCase();
      const v = Number(m[2]);
      if (letter === "G") gcodes.push(v);
      else words[letter] = v;
    }
    for (const g of gcodes) {
      if (g === 0 || g === 1 || g === 2 || g === 3) motion = g;
      else if (g === 18 || g === 19 || g === 20 || g === 91) {
        out.push({ kind: "unsupported", line, code: `G${g}` });
      }
    }
    if (out.length > 0) {
      const last = out[out.length - 1];
      if (last.kind === "unsupported" && last.line === line) return;
    }
    const isArc = motion === 2 || motion === 3;
    const hasMove =
      "X" in words || "Y" in words || "Z" in words || (isArc && ("I" in words || "J" in words));
    // A line that moves nothing (`M5`, `F900`) leaves a modal G2 active; skip it.
    if (!hasMove) return;
    if (isArc && !("I" in words) && !("J" in words)) {
      out.push({ kind: "unsupported", line, code: "R-form arc or arc without I/J" });
      return;
    }
    const nx = words.X ?? x;
    const ny = words.Y ?? y;
    const nz = words.Z ?? z;
    out.push({
      kind: "move",
      line,
      motion,
      x0: x,
      y0: y,
      z0: z,
      x1: nx,
      y1: ny,
      z1: nz,
      cx: isArc ? x + (words.I ?? 0) : x,
      cy: isArc ? y + (words.J ?? 0) : y,
    });
    x = nx;
    y = ny;
    z = nz;
  });
  return out;
}

interface Header {
  line: number;
  name: string | null;
  dia: number | null;
  depth: number | null;
  tool: string;
}
interface Block {
  header: Header;
  items: Item[];
}

function splitBlocks(items: Item[]): Block[] {
  const blocks: Block[] = [];
  for (const it of items) {
    if (it.kind === "header") {
      blocks.push({ header: it, items: [] });
    } else if (blocks.length > 0) {
      blocks[blocks.length - 1].items.push(it);
    }
  }
  return blocks;
}

type MoveItem = Extract<Item, { kind: "move" }>;

/**
 * A Z-only move: a plunge (down) or a retract (up). It stays where it stands, so
 * the cutter is in the material for its whole length, and at a lead point that is
 * off the kerf.
 */
function isZOnly(m: MoveItem): boolean {
  return m.x0 === m.x1 && m.y0 === m.y1 && m.z0 !== m.z1;
}

/**
 * Lead-in and lead-out arcs: an arc that is the first cut after a plunge, or the
 * last before a retract. They start and end off the outline by design (the
 * drawing's lead spec, not the kerf), so a profile's outside check leaves them
 * out rather than call them overshoot. Everything else is simulated as written.
 */
function isLeadArc(moves: MoveItem[], i: number): boolean {
  const m = moves[i];
  if (m.motion !== 2 && m.motion !== 3) return false;
  const prev = moves[i - 1];
  const next = moves[i + 1];
  const plunged =
    prev !== undefined &&
    prev.motion === 1 &&
    prev.x0 === prev.x1 &&
    prev.y0 === prev.y1 &&
    prev.z0 !== prev.z1;
  const retracts = next !== undefined && next.motion === 0;
  return plunged || retracts;
}

/**
 * Points along one move, in order, z interpolated. Arcs are sampled by angle
 * from their centre; a start equal to the end is a full circle.
 */
function samplePoints(m: MoveItem, step: number, emit: (x: number, y: number, z: number) => void): void {
  if (m.motion === 2 || m.motion === 3) {
    const r = Math.hypot(m.x0 - m.cx, m.y0 - m.cy);
    const a0 = Math.atan2(m.y0 - m.cy, m.x0 - m.cx);
    const a1 = Math.atan2(m.y1 - m.cy, m.x1 - m.cx);
    const cw = m.motion === 2;
    let sweep = cw ? a0 - a1 : a1 - a0;
    sweep = ((sweep % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
    if (sweep < 1e-9) sweep = 2 * Math.PI;
    const n = Math.max(1, Math.ceil((sweep * r) / step));
    for (let k = 0; k <= n; k++) {
      const t = k / n;
      const ang = cw ? a0 - sweep * t : a0 + sweep * t;
      emit(m.cx + r * Math.cos(ang), m.cy + r * Math.sin(ang), m.z0 + (m.z1 - m.z0) * t);
    }
    return;
  }
  const len = Math.hypot(m.x1 - m.x0, m.y1 - m.y0);
  const n = Math.max(1, Math.ceil(len / step));
  for (let k = 0; k <= n; k++) {
    const t = k / n;
    emit(m.x0 + (m.x1 - m.x0) * t, m.y0 + (m.y1 - m.y0) * t, m.z0 + (m.z1 - m.z0) * t);
  }
}

// ------------------------------------------------------------------ geometry

const toP = (path: { x: number; y: number }[]): P[] => path.map((p) => ({ x: p.x, y: p.y }));
const signedArea = (pts: P[]): number => {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const q = pts[(i + 1) % pts.length];
    a += p.x * q.y - q.x * p.y;
  }
  return a / 2;
};
const ccw = (pts: P[]): P[] => (signedArea(pts) < 0 ? [...pts].reverse() : pts);
const perimeter = (pts: P[]): number => {
  let s = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const q = pts[(i + 1) % pts.length];
    s += Math.hypot(q.x - p.x, q.y - p.y);
  }
  return s;
};

/** Disc-exact offset of a region: round joins are a Minkowski sum with a disc. */
function grow(s: Polys, d: number): Polys {
  if (s.length === 0) return [];
  return inflatePathsD(s, d, JoinType.Round, EndType.Polygon).map(toP);
}
const shrink = (s: Polys, d: number): Polys => grow(s, -d);
/** Sharp-cornered offset: where a tool's centre path actually runs. */
function miterOffset(s: Polys, d: number): Polys {
  if (s.length === 0) return [];
  return inflatePathsD(s, d, JoinType.Miter, EndType.Polygon, 10).map(toP);
}
function diff(a: Polys, b: Polys): Polys {
  if (a.length === 0) return [];
  if (b.length === 0) return a;
  return differenceD(a, b, FillRule.NonZero).map(toP);
}
function intersect(a: Polys, b: Polys): Polys {
  if (a.length === 0 || b.length === 0) return [];
  return intersectD(a, b, FillRule.NonZero).map(toP);
}
function uni(a: Polys, b: Polys): Polys {
  if (a.length === 0) return b;
  if (b.length === 0) return a;
  return unionD(a, b, FillRule.NonZero).map(toP);
}
/** Points within d of the boundary of a region (not of its filled interior). */
function band(s: Polys, d: number): Polys {
  return diff(grow(s, d), shrink(s, d));
}

function discPoly(cx: number, cy: number, r: number): P[] {
  const pts: P[] = [];
  for (let k = 0; k < CIRCLE_SEGS; k++) {
    const a = (2 * Math.PI * k) / CIRCLE_SEGS;
    pts.push({ x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) });
  }
  return pts;
}

function insidePoly(p: P, poly: P[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const b = poly[j];
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) {
      inside = !inside;
    }
  }
  return inside;
}

/**
 * Closed loop of an entity, in drawing coordinates, or null if it is not one.
 * Rectangles and polylines use their drawn outline, fillets included (the same
 * ring CAM reads). The first oracle read the sharp vertices and flagged a
 * filleted plate as wrong; the drawing is the reference, not the vertex list.
 */
function loopOf(e: Entity | undefined): P[] | null {
  if (e instanceof RectEntity) return e.outlinePoints(0.02).map((p) => ({ x: p.x, y: p.y }));
  if (e instanceof CircleEntity) return discPoly(e.center.x, e.center.y, e.radius);
  if (e instanceof PolylineEntity && e.closed && e.points.length >= 3) {
    const ring = e.outlinePoints(0.02);
    return ring.length >= 3 ? ring.map((p) => ({ x: p.x, y: p.y })) : null;
  }
  if (e instanceof EllipseEntity || (e instanceof PolyBezierEntity && e.closed))
    return e.outlinePoints(0.02).map((p) => ({ x: p.x, y: p.y }));
  return null;
}

// -------------------------------------------------------------------- raster

interface Grid {
  x0: number;
  y0: number;
  w: number;
  h: number;
}

function gridFor(polys: Polys, pts: P[], margin: number): Grid {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const take = (p: P) => {
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x);
    maxY = Math.max(maxY, p.y);
  };
  for (const ring of polys) for (const p of ring) take(p);
  for (const p of pts) take(p);
  if (!Number.isFinite(minX)) {
    minX = 0;
    minY = 0;
    maxX = 0;
    maxY = 0;
  }
  const x0 = minX - margin;
  const y0 = minY - margin;
  return {
    x0,
    y0,
    w: Math.ceil((maxX + margin - x0) / CELL) + 1,
    h: Math.ceil((maxY + margin - y0) / CELL) + 1,
  };
}

/** Cells whose centre lies inside the polygon set (even-odd, scanline). */
function fillMask(polys: Polys, g: Grid): Uint8Array {
  const m = new Uint8Array(g.w * g.h);
  for (let j = 0; j < g.h; j++) {
    const y = g.y0 + (j + 0.5) * CELL;
    const xs: number[] = [];
    for (const ring of polys) {
      for (let k = 0; k < ring.length; k++) {
        const a = ring[k];
        const b = ring[(k + 1) % ring.length];
        if (a.y > y !== b.y > y) xs.push(a.x + ((y - a.y) * (b.x - a.x)) / (b.y - a.y));
      }
    }
    xs.sort((p, q) => p - q);
    for (let t = 0; t + 1 < xs.length; t += 2) {
      const i0 = Math.max(0, Math.ceil((xs[t] - g.x0) / CELL - 0.5));
      const i1 = Math.min(g.w - 1, Math.ceil((xs[t + 1] - g.x0) / CELL - 0.5) - 1);
      for (let i = i0; i <= i1; i++) m[j * g.w + i] = 1;
    }
  }
  return m;
}

/**
 * Simulate a flat cutter of radius `toolR` over the moves. Returns, per cell,
 * the lowest Z the cutter reached while touching it (Infinity if never touched).
 */
function simulate(moves: MoveItem[], g: Grid, toolR: number): Float32Array {
  const low = new Float32Array(g.w * g.h).fill(Infinity);
  const rc = toolR / CELL;
  // The disc as rows: for each row offset, the half-width of the disc in cells. A
  // cell is in the disc when di² + dj² ≤ rc² + 0.25, so the same cells as the old
  // per-offset list, visited as contiguous runs, which is what makes this quick.
  const rows: { dj: number; half: number }[] = [];
  const reach = Math.ceil(rc);
  for (let dj = -reach; dj <= reach; dj++) {
    const r2 = rc * rc + 0.25 - dj * dj;
    if (r2 >= 0) rows.push({ dj, half: Math.floor(Math.sqrt(r2)) });
  }
  for (const m of moves) {
    samplePoints(m, CELL / 2, (x, y, z) => {
      if (z > -CUT_BELOW_TOP) return;
      const ci = Math.round((x - g.x0) / CELL - 0.5);
      const cj = Math.round((y - g.y0) / CELL - 0.5);
      for (const row of rows) {
        const j = cj + row.dj;
        if (j < 0 || j >= g.h) continue;
        const i0 = Math.max(0, ci - row.half);
        const i1 = Math.min(g.w - 1, ci + row.half);
        const base = j * g.w;
        for (let i = i0; i <= i1; i++) {
          if (z < low[base + i]) low[base + i] = z;
        }
      }
    });
  }
  return low;
}

/** Bridges: 8-connected patches of cells at least MIN_CELLS big. */
function countBridges(mask: Uint8Array, g: Grid): number {
  const seen = new Uint8Array(mask.length);
  let bridges = 0;
  for (let k = 0; k < mask.length; k++) {
    if (!mask[k] || seen[k]) continue;
    let size = 0;
    const stack = [k];
    seen[k] = 1;
    while (stack.length > 0) {
      const c = stack.pop() as number;
      size++;
      const i = c % g.w;
      const j = (c - i) / g.w;
      for (let dj = -1; dj <= 1; dj++) {
        for (let di = -1; di <= 1; di++) {
          if (di === 0 && dj === 0) continue;
          const ni = i + di;
          const nj = j + dj;
          if (ni < 0 || nj < 0 || ni >= g.w || nj >= g.h) continue;
          const nk = nj * g.w + ni;
          if (mask[nk] && !seen[nk]) {
            seen[nk] = 1;
            stack.push(nk);
          }
        }
      }
    }
    if (size >= MIN_CELLS) bridges++;
  }
  return bridges;
}

function boxOf(mask: Uint8Array, g: Grid, ox: number, oy: number): Box | undefined {
  let i0 = Infinity;
  let j0 = Infinity;
  let i1 = -Infinity;
  let j1 = -Infinity;
  for (let j = 0; j < g.h; j++) {
    for (let i = 0; i < g.w; i++) {
      if (!mask[j * g.w + i]) continue;
      i0 = Math.min(i0, i);
      i1 = Math.max(i1, i);
      j0 = Math.min(j0, j);
      j1 = Math.max(j1, j);
    }
  }
  if (!Number.isFinite(i0)) return undefined;
  return {
    x0: g.x0 + i0 * CELL + ox,
    y0: g.y0 + j0 * CELL + oy,
    x1: g.x0 + (i1 + 1) * CELL + ox,
    y1: g.y0 + (j1 + 1) * CELL + oy,
  };
}

// -------------------------------------------------------------------- intent

interface Intent {
  /** Cells that must be cut to depth (inside the band). */
  must: Polys;
  /** Cells that may be cut. Anything cut outside this is `outside`. */
  may: Polys;
}

interface TabSpec {
  count: number;
  least: number;
  most: number;
  /** mm above the cut floor the bridges are left standing to. */
  height: number;
}

type IntentResult = { intent: Intent; tabs?: TabSpec } | { skip: string };

/** Drawing coordinates → program coordinates (the G-code's zero). */
function toProgram(polys: Polys, ox: number, oy: number): Polys {
  return polys.map((ring) => ring.map((p) => ({ x: p.x - ox, y: p.y - oy })));
}

function pickedLoop(doc: CADDocument, id: string): P[] | null {
  const pts = loopOf(doc.entities.find((e) => e.id === id));
  return pts ? ccw(pts) : null;
}

/**
 * Entity ids whose interior an operation removes. Everything else is material
 * the drawing keeps: a profile's own part, islands, other parts.
 */
function removalIds(op: CAMOperation, doc: CADDocument): string[] {
  if (op.type === "drill") {
    return op.entityIds.filter((id) => doc.entities.find((e) => e.id === id) instanceof CircleEntity);
  }
  if (op.type !== "pocket") return [];
  if ((op.regions?.length ?? 0) > 0) {
    return (op.regions ?? []).flatMap((r) => r.containingLoops.flat().map((id) => id.split("#")[0]));
  }
  const islandIds = new Set(op.islandIds ?? []);
  const picked = op.entityIds.flatMap((id) => {
    const pts = pickedLoop(doc, id);
    return pts ? [{ id, pts }] : [];
  });
  return picked
    .filter((L, i) => {
      if (islandIds.has(L.id)) return false;
      // Nested in another picked outline: an island (see the DECISION above).
      return !picked.some((O, j) => j !== i && L.pts.every((p) => insidePoly(p, O.pts)));
    })
    .map((L) => L.id);
}

/** Everything the drawing keeps: every closed shape not removed by any operation. */
function keptArea(doc: CADDocument, removed: Set<string>): Polys {
  const rings: Polys = [];
  for (const e of doc.entities) {
    if (removed.has(e.id)) continue;
    const pts = loopOf(e);
    if (pts) rings.push(ccw(pts));
  }
  // One union over every ring: clipper does that in a single pass, where adding
  // rings one at a time repeats the work for each shape already added.
  return rings.length === 0 ? [] : unionD(rings, FillRule.NonZero).map(toP);
}

function pocketIntent(op: CAMOperation, doc: CADDocument, toolR: number): IntentResult {
  if ((op.regions?.length ?? 0) > 0) return regionIntent(op, doc, toolR);
  const picked: { id: string; pts: P[] }[] = [];
  for (const id of op.entityIds) {
    const pts = pickedLoop(doc, id);
    if (!pts) return { skip: "a picked outline is open or not a simple shape" };
    picked.push({ id, pts });
  }
  if (picked.length === 0) return { skip: "no outlines" };
  const islandIds = new Set(op.islandIds ?? []);
  for (const id of islandIds) {
    if (op.entityIds.includes(id)) continue;
    const pts = pickedLoop(doc, id);
    if (!pts) return { skip: "an island is open or not a simple shape" };
    picked.push({ id, pts });
  }
  const isIsland = picked.map(
    (L, i) =>
      islandIds.has(L.id) ||
      picked.some((O, j) => j !== i && L.pts.every((p) => insidePoly(p, O.pts))),
  );
  let outer: Polys = [];
  let islands: Polys = [];
  picked.forEach((L, i) => {
    if (isIsland[i]) islands = uni(islands, [L.pts]);
    else outer = uni(outer, [L.pts]);
  });
  return { intent: clearingIntent(outer, islands, op, toolR) };
}

/**
 * A region reference names the loops that enclose one seed. The area is their
 * intersection, less every other closed loop lying inside it: those are islands,
 * left standing. A loop that crosses the area's edge is not something this check
 * models, so it skips the op rather than guess.
 */
function regionIntent(op: CAMOperation, doc: CADDocument, toolR: number): IntentResult {
  let region: Polys = [];
  let may: Polys = [];
  for (const ref of op.regions ?? []) {
    let area: Polys | null = null;
    const containing: P[][] = [];
    const named = new Set<string>();
    for (const inner of ref.containingLoops) {
      if (inner.length !== 1 || inner[0].includes("#")) {
        return { skip: "text or multi-entity region loop is not modelled" };
      }
      const pts = pickedLoop(doc, inner[0]);
      if (!pts) return { skip: "a region loop is open or not a simple shape" };
      containing.push(pts);
      named.add(inner[0]);
      area = area === null ? [pts] : intersect(area, [pts]);
    }
    if (area === null || area.length === 0) return { skip: "a region names no loop" };
    const inArea = (p: P) => containing.every((c) => insidePoly(p, c));
    let islands: Polys = [];
    for (const e of doc.entities) {
      if (named.has(e.id)) continue;
      const pts = loopOf(e);
      if (!pts) continue;
      const n = pts.filter(inArea).length;
      if (n === pts.length) islands = uni(islands, [ccw(pts)]);
      else if (n > 0) return { skip: "an outline crosses the region's edge" };
    }
    region = uni(region, diff(area, islands));
    may = uni(may, clearingIntent(area, islands, op, toolR).may);
  }
  return { intent: { must: shrink(region, toolR), may } };
}

/**
 * Discs of radius `reach` around the corners a dogbone or T-bone relief spurs
 * from: the inner corners of an outside profile, the convex corners of an inside
 * one. A spur is what lets a square mating corner seat (box-joint-tab-slot.rcam is
 * the example: its notch corners are T-bone reliefs, and the drawing asks for them),
 * so cutting one is the drawing's intent. Without this the oracle would call the
 * spur an overshoot into kept material, and it is not.
 */
function reliefZones(ring: P[], reflex: boolean, reach: number): Polys {
  const discs = reliefCorners(ring, reflex).map((v) => discPoly(v.x, v.y, reach));
  return discs.length === 0 ? [] : unionD(discs, FillRule.NonZero).map(toP);
}

/** The corners of a counter-clockwise ring that turn inward (`reflex`), or outward. */
function reliefCorners(ring: P[], reflex: boolean): P[] {
  const corners: P[] = [];
  const n = ring.length;
  for (let i = 0; i < n; i++) {
    const p = ring[(i - 1 + n) % n];
    const v = ring[i];
    const q = ring[(i + 1) % n];
    // Counter-clockwise ring: a right turn (negative cross) is a reflex corner.
    const cross = (v.x - p.x) * (q.y - v.y) - (v.y - p.y) * (q.x - v.x);
    if ((cross < 0) === reflex) corners.push(v);
  }
  return corners;
}

/**
 * What a pocket must clear and may touch. The reliefs it asks for go into the corners
 * of the area itself, past the drawn wall, as a profile's do; islands get none.
 */
function clearingIntent(outer: Polys, islands: Polys, op: CAMOperation, toolR: number): Intent {
  const region = diff(outer, islands);
  let may = grow(region, BAND);
  if (op.cornerStyle === "dogbone" || op.cornerStyle === "tbone") {
    for (const ring of outer) may = uni(may, diff(reliefZones(ccw(ring), false, 2 * toolR), islands));
  }
  return { must: shrink(region, toolR), may };
}

function profileIntent(op: CAMOperation, doc: CADDocument, toolR: number): IntentResult {
  if (op.side !== "inside" && op.side !== "outside") return { skip: `side "${op.side}" is not modelled` };
  const outside = op.side === "outside";
  // Tabs cut off by a last lap are not left standing: the cut is a plain
  // through-cut, and counting tabs there would report every one "missing".
  const tabsOn = tabsStayOn(op.tabs);
  const t = BAND;
  let must: Polys = [];
  let may: Polys = [];
  // Tabs are placed on each outline, so the count in the spec is per outline.
  let tabCount = 0;
  let tabLeast = 0;
  let tabMost = 0;
  // Corner reliefs the op asks for (dogbone or T-bone) are allowed, not overshoot.
  const relief = op.cornerStyle === "dogbone" || op.cornerStyle === "tbone";
  let reliefs: Polys = [];
  for (const id of op.entityIds) {
    const pts = pickedLoop(doc, id);
    if (!pts) return { skip: "a profile is open or not a simple shape" };
    const O: Polys = [pts];
    if (relief) reliefs = uni(reliefs, reliefZones(pts, outside, 2 * toolR));
    if (outside) {
      must = uni(must, diff(grow(O, 2 * toolR - t), grow(O, t)));
      may = uni(may, diff(grow(O, 2 * toolR + t), shrink(O, t)));
    } else {
      const centre = miterOffset(O, -toolR);
      must = uni(must, band(centre, toolR - t));
      may = uni(may, band(centre, toolR + t));
    }
    if (tabsOn && op.tabs) {
      const spacing = op.tabs.strategy === "spacing" ? (op.tabs.spacing ?? 0) : 0;
      let count = op.tabs.count;
      let least = count;
      let most = count;
      if (spacing > 0) {
        // The path goes into a notch exactly as wide as the bit, too.
        const r = toolR - EXACT_FIT_EPS;
        const centre = miterOffset(O, outside ? r : -r);
        const len = centre.length > 0 ? perimeter(centre[0]) : 0;
        // Corner reliefs lengthen the path the tabs are spaced along: into each and
        // back out, a tool radius at the most.
        const reliefLength = relief ? reliefCorners(pts, outside).length * 2 * toolR : 0;
        count = Math.max(1, Math.round(len / spacing));
        least = Math.max(1, count - 1);
        most = Math.round((len + reliefLength) / spacing) + 1;
      }
      // Tabs keep off a joint, so a part with joints gets as many as the rest of its
      // edge has room for.
      if (outlineKeepOut(pts, doc.stockThickness).length > 0) least = Math.min(1, least);
      tabCount += count;
      tabLeast += least;
      tabMost += most;
    }
  }
  may = uni(may, reliefs);
  if (tabsOn && op.tabs) {
    return {
      intent: { must, may },
      tabs: { count: tabCount, least: tabLeast, most: tabMost, height: op.tabs.height },
    };
  }
  return { intent: { must, may } };
}

function drillIntent(op: CAMOperation, doc: CADDocument, others: CAMOperation[]): IntentResult {
  const circles: CircleEntity[] = [];
  for (const id of op.entityIds) {
    const e = doc.entities.find((x) => x.id === id);
    if (!(e instanceof CircleEntity) || e.isConstruction) continue;
    // A circle another op also names is a pilot or a mark (lint's own rule).
    if (others.some((o) => o !== op && o.entityIds.includes(id))) continue;
    circles.push(e);
  }
  if (circles.length === 0) return { skip: "no circles to drill" };
  let must: Polys = [];
  let may: Polys = [];
  const t = BAND;
  for (const c of circles) {
    if (c.radius - t > 0) must = uni(must, [discPoly(c.center.x, c.center.y, c.radius - t)]);
    may = uni(may, [discPoly(c.center.x, c.center.y, c.radius + t)]);
  }
  return { intent: { must, may } };
}

// ---------------------------------------------------------------------- check

function skip(op: CAMOperation, reason: string, status: "skipped" | "absent" = "skipped"): OpReport {
  return {
    name: op.name,
    type: op.type,
    status,
    reason,
    outside: 0,
    overshoot: 0,
    missing: 0,
    designTool: op.diameter,
    designDepth: op.depth,
    entityIds: op.entityIds,
  };
}

/**
 * Check every operation in the document against the program text. The caller
 * gets one report per op, in document order.
 */
export function checkProgram(doc: CADDocument, program: string, ops: CAMOperation[] = doc.operations): OpReport[] {
  const { ox, oy } = resolveOrigin(doc);
  const blocks = splitBlocks(parseProgram(program));
  const key = nameInProgram;
  const opNames = ops.map((o) => key(o.name));

  // The kept area is the same for every operation in this check: build it once, here.
  const removedIds = new Set<string>();
  for (const o of doc.operations) for (const id of removalIds(o, doc)) removedIds.add(id);
  const keptPolys = doc.operations.some((o) => o.type === "profile") ? keptArea(doc, removedIds) : [];

  return ops.map((op): OpReport => {
    const same = blocks.filter((b) => b.header.name !== null && key(b.header.name) === key(op.name));
    if (opNames.filter((n) => n === key(op.name)).length > 1) return skip(op, "op name is not unique");
    if (same.length === 0) return skip(op, "no header for this op in the program", "absent");
    if (same.length > 1) return skip(op, "program has the op more than once");
    const block = same[0];

    const bad = block.items.find((it) => it.kind === "unsupported");
    if (bad && bad.kind === "unsupported") return skip(op, `program uses ${bad.code}`);

    const dia = block.header.dia;
    const tool = block.header.tool;
    if (dia === null && /power:/.test(tool)) return skip(op, "laser job is not modelled");
    const flat = /End Mill/i.test(tool) || /^Drill/i.test(tool);
    if (dia === null || !flat) return skip(op, `cutter not modelled: ${tool || "unknown"}`);

    const toolR = op.diameter / 2;
    let result: IntentResult;
    if (op.type === "pocket") result = pocketIntent(op, doc, toolR);
    else if (op.type === "profile") result = profileIntent(op, doc, toolR);
    else if (op.type === "drill") result = drillIntent(op, doc, doc.operations);
    else return skip(op, `op type "${op.type}" is not modelled`);
    if ("skip" in result) return skip(op, result.skip);

    const moves = block.items.filter((it): it is MoveItem => it.kind === "move");
    const must = toProgram(result.intent.must, ox, oy);
    const may = toProgram(result.intent.may, ox, oy);
    const pathPts = moves.flatMap((m) => [
      { x: m.x0, y: m.y0 },
      { x: m.x1, y: m.y1 },
    ]);
    const g = gridFor([...must, ...may], pathPts, dia / 2 + 2 * CELL);
    const low = simulate(moves, g, dia / 2);
    // For profiles, the outside check ignores cells that only a lead arc touched:
    // the lead is simulated (it still counts for depth), but its placement is the
    // drawing's lead spec, not the kerf. Counting it would call every lead overshoot.
    const low2 =
      op.type === "profile"
        ? simulate(
            moves.filter((m, i) => !isLeadArc(moves, i) && !isZOnly(m)),
            g,
            dia / 2,
          )
        : low;
    const n = g.w * g.h;

    // Where the tool's end has to get to: below the depth for a drill whose point goes through.
    const floor = drillBottom(resolveOpTool(op, doc.tools));
    const mustMask = fillMask(must, g);
    const mayMask = fillMask(may, g);
    const keptMask = op.type === "profile" ? fillMask(toProgram(keptPolys, ox, oy), g) : null;
    const overshootMask = new Uint8Array(n);
    let overshoot = 0;
    // A through cut goes past the stock's bottom into the spoilboard, and the
    // tab is measured from the stock's bottom, not from that deeper floor: the
    // program's tabs sit at max(depth, -thickness) + height (checked against
    // mounting-plate-cam: depth -11, 10 mm stock, height 2 gives Z -8).
    const tabFloor = Math.max(floor, -doc.stockThickness);
    const tabTop = result.tabs ? tabFloor + result.tabs.height : NaN;
    const tabCell = new Uint8Array(n);
    const outsideMask = new Uint8Array(n);
    const missingMask = new Uint8Array(n);
    let outside = 0;
    let missing = 0;
    for (let k = 0; k < n; k++) {
      const cut = low2[k] !== Infinity;
      const through = low[k] <= floor + DEPTH_TOL;
      if (cut && !mayMask[k]) {
        // A profile's overshoot past the kerf into empty space is information;
        // cutting something the drawing keeps is a finding. Pockets and drills
        // have no such allowance: everything outside their drawn area is kept.
        if (op.type !== "profile" || keptMask?.[k]) {
          outsideMask[k] = 1;
          outside++;
        } else {
          overshootMask[k] = 1;
          overshoot++;
        }
      }
      if (!mustMask[k] || through) continue;
      if (result.tabs && Math.abs(low[k] - tabTop) <= DEPTH_TOL) {
        tabCell[k] = 1; // a bridge: left standing on purpose
        continue;
      }
      missingMask[k] = 1;
      missing++;
    }

    const tabs: TabCheck | undefined = result.tabs
      ? {
          found: countBridges(tabCell, g),
          expected: result.tabs.count,
          least: result.tabs.least,
          most: result.tabs.most,
        }
      : undefined;

    return {
      name: op.name,
      type: op.type,
      status: "checked",
      outside,
      overshoot,
      missing,
      programTool: dia,
      designTool: op.diameter,
      programDepth: block.header.depth ?? undefined,
      designDepth: op.depth,
      entityIds: op.entityIds,
      tabs,
      stopsShort: op.type === "profile" && op.depth + doc.stockThickness > 0.01 ? op.depth + doc.stockThickness : undefined,
      stockMm: doc.stockThickness,
      outsideAt: outside ? boxOf(outsideMask, g, ox, oy) : undefined,
      overshootAt: overshoot ? boxOf(overshootMask, g, ox, oy) : undefined,
      missingAt: missing ? boxOf(missingMask, g, ox, oy) : undefined,
    };
  });
}

// ------------------------------------------------------------------- summary

/** One line the export preview shows for an operation. */
/** `attached`: a profile whose cut stops short of the stock bottom, so the part stays attached. */
export type CheckKind = "outside" | "missing" | "tabs" | "depth" | "tool" | "absent" | "attached";

export interface CheckRow {
  op: string;
  kind: CheckKind;
  /** Cells for outside and missing; tab bridges found and expected; mm for depth and tool. */
  cells?: number;
  found?: number;
  expected?: number;
  programValue?: number;
  designValue?: number;
  at?: Box;
  entityIds: string[];
}

/** A translation key and its parameters, for a reason the oracle could not check. */
export interface ReasonKey {
  key: string;
  params?: Record<string, string>;
}

export interface DrawingCheckSummary {
  /** Operations the oracle judged. Skipped ones are not passes. */
  judged: number;
  total: number;
  findings: CheckRow[];
  /** Profile overshoot past the kerf: information, not a finding. */
  overshoot: { op: string; cells: number; at?: Box; entityIds: string[] }[];
  skipped: { op: string; why: ReasonKey }[];
}

/** Map the oracle's English skip reason to a translation key the dialog can show. */
export function reasonKey(reason: string): ReasonKey {
  if (/laser job/.test(reason)) return { key: "exportPreview.drawingCheckReasonLaser" };
  const cutter = /^cutter not modelled: (.*)$/.exec(reason);
  if (cutter) return { key: "exportPreview.drawingCheckReasonCutter", params: { tool: cutter[1] } };
  if (/region/.test(reason)) return { key: "exportPreview.drawingCheckReasonRegion" };
  const op = /^op type "(.*)" is not modelled$/.exec(reason);
  if (op) return { key: "exportPreview.drawingCheckReasonOpType", params: { type: op[1] } };
  return { key: "exportPreview.drawingCheckReasonOther", params: { reason } };
}

/**
 * The rows the export preview shows, from the reports. One row per kind of
 * finding per operation, so a single op can have several.
 */
export function summarize(reports: OpReport[]): DrawingCheckSummary {
  const findings: CheckRow[] = [];
  const overshoot: DrawingCheckSummary["overshoot"] = [];
  const skipped: DrawingCheckSummary["skipped"] = [];
  let judged = 0;
  for (const r of reports) {
    if (r.status === "skipped" || r.status === "absent") {
      skipped.push({ op: r.name, why: reasonKey(r.reason ?? "not checked") });
      if (r.status === "absent") {
        findings.push({ op: r.name, kind: "absent", entityIds: r.entityIds });
      }
      continue;
    }
    judged++;
    if (r.outside >= MIN_CELLS) {
      findings.push({ op: r.name, kind: "outside", cells: r.outside, at: r.outsideAt, entityIds: r.entityIds });
    }
    if (r.missing >= MIN_CELLS) {
      findings.push({ op: r.name, kind: "missing", cells: r.missing, at: r.missingAt, entityIds: r.entityIds });
    }
    if (r.tabs && tabMismatch(r)) {
      findings.push({ op: r.name, kind: "tabs", found: r.tabs.found, expected: r.tabs.expected, entityIds: r.entityIds });
    }
    if (depthMismatch(r)) {
      findings.push({
        op: r.name,
        kind: "depth",
        programValue: r.programDepth,
        designValue: r.designDepth,
        entityIds: r.entityIds,
      });
    }
    if (toolMismatch(r)) {
      findings.push({
        op: r.name,
        kind: "tool",
        programValue: r.programTool,
        designValue: r.designTool,
        entityIds: r.entityIds,
      });
    }
    if ((r.stopsShort ?? 0) > 0.01) {
      findings.push({
        op: r.name,
        kind: "attached",
        programValue: r.stopsShort,
        designValue: r.stockMm,
        entityIds: r.entityIds,
      });
    }
    if (r.overshoot >= MIN_CELLS) {
      overshoot.push({ op: r.name, cells: r.overshoot, at: r.overshootAt, entityIds: r.entityIds });
    }
  }
  return { judged, total: reports.length, findings, overshoot, skipped };
}
