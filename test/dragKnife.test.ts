/**
 * Drag knife: the TIP must cut the drawing, though the program moves the HOLDER.
 *
 * These tests do not read the planner's geometry back. They read the POSTED
 * program, run a model of the knife over it — a blade that trails the holder by
 * its offset and swivels freely, so the tip is dragged straight towards wherever
 * the holder goes (a tractrix) — and measure where the tip went against the
 * drawing itself: exact circles and straight edges, not the generator's
 * flattening. A program that is right by construction but wrong for a real
 * knife fails here.
 *
 * The last block runs the same checks over three deliberately broken programs
 * and asserts they fail, so a green run means the checks can see the defects
 * they exist for.
 */

import { describe, expect, it } from "vitest";
import type { Vec2 } from "../src/core/vec2";
import { DRAG_KNIFE_LEAD_IN_OFFSETS, dragKnifeSwivelZ, knifeTipTrack } from "../src/cam/dragKnife";
import { generateGCode } from "../src/cam/gcode";
import { buildLintContext, lintDocument, lintGCode } from "../src/cam/lint";
import { rasterizeStock } from "../src/cam/stockRasterizer";
import { type CAMOperation, DEFAULTS } from "../src/cam/types";
import { CADDocument, resolveOrigin } from "../src/model/document";
import {
  ArcEntity,
  CircleEntity,
  LineEntity,
  PolylineEntity,
  RectEntity,
} from "../src/model/entities";

const OFFSET = 0.5;
const CUT_Z = -0.2;
/** How far the tip may stray from the drawing, mm. A 5° chord on r10 alone is 0.0095. */
const TOL = 0.03;

function knifeOp(entityIds: string[], extra: Partial<CAMOperation> = {}): CAMOperation {
  return {
    ...DEFAULTS,
    id: "k1",
    name: "Knife",
    type: "drag-knife",
    side: "outside",
    entityIds,
    toolType: "end-mill",
    toolNumber: 2,
    diameter: 1,
    depth: CUT_Z,
    stepdown: 1,
    feedrate: 1500,
    plungeRate: 300,
    spindleSpeed: 0,
    safeZ: 3,
    dragKnifeOffset: OFFSET,
    dragKnifeAngle: 10,
    dragKnifeSwivelDepth: -0.1,
    ...extra,
  } as CAMOperation;
}

function newDoc(): CADDocument {
  const doc = new CADDocument({ width: 200, height: 150 });
  doc.stockThickness = 1;
  doc.stockRect = { x: 0, y: 0, width: 200, height: 150 };
  return doc;
}

// --- the drawing, as exact geometry ------------------------------------------

type Shape =
  | { kind: "poly"; pts: Vec2[]; closed: boolean }
  | { kind: "circle"; c: Vec2; r: number }
  | { kind: "arc"; c: Vec2; r: number; a0: number; a1: number };

function segDist(p: Vec2, a: Vec2, b: Vec2): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const L2 = dx * dx + dy * dy;
  const t = L2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / L2));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

function shapeDist(p: Vec2, s: Shape): number {
  if (s.kind === "circle") return Math.abs(Math.hypot(p.x - s.c.x, p.y - s.c.y) - s.r);
  if (s.kind === "arc") {
    const a = Math.atan2(p.y - s.c.y, p.x - s.c.x);
    const span = (((s.a1 - s.a0) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
    const rel = (((a - s.a0) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
    if (rel <= span) return Math.abs(Math.hypot(p.x - s.c.x, p.y - s.c.y) - s.r);
    const e0 = { x: s.c.x + s.r * Math.cos(s.a0), y: s.c.y + s.r * Math.sin(s.a0) };
    const e1 = { x: s.c.x + s.r * Math.cos(s.a1), y: s.c.y + s.r * Math.sin(s.a1) };
    return Math.min(Math.hypot(p.x - e0.x, p.y - e0.y), Math.hypot(p.x - e1.x, p.y - e1.y));
  }
  let d = Infinity;
  const n = s.pts.length;
  for (let i = 0; i + 1 < n; i++) d = Math.min(d, segDist(p, s.pts[i], s.pts[i + 1]));
  if (s.closed) d = Math.min(d, segDist(p, s.pts[n - 1], s.pts[0]));
  return d;
}

/** Points every `step` mm along a shape. */
function samples(s: Shape, step = 0.05): Vec2[] {
  const out: Vec2[] = [];
  if (s.kind === "circle" || s.kind === "arc") {
    const span =
      s.kind === "circle"
        ? 2 * Math.PI
        : (((s.a1 - s.a0) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
    const a0 = s.kind === "circle" ? 0 : s.a0;
    const k = Math.ceil((span * s.r) / step);
    for (let i = 0; i <= k; i++) {
      const a = a0 + (span * i) / k;
      out.push({ x: s.c.x + s.r * Math.cos(a), y: s.c.y + s.r * Math.sin(a) });
    }
    return out;
  }
  const pts = s.closed ? [...s.pts, s.pts[0]] : s.pts;
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    const k = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / step));
    for (let j = 0; j <= k; j++) out.push({ x: a.x + ((b.x - a.x) * j) / k, y: a.y + ((b.y - a.y) * j) / k });
  }
  return out;
}

/** The sharp corners of a polyline: vertices where it turns at least `deg`. */
function sharpCorners(s: Shape, deg: number): Vec2[] {
  if (s.kind !== "poly") return [];
  const out: Vec2[] = [];
  const n = s.pts.length;
  for (let i = 0; i < n; i++) {
    if (!s.closed && (i === 0 || i === n - 1)) continue;
    const a = s.pts[(i - 1 + n) % n];
    const b = s.pts[i];
    const c = s.pts[(i + 1) % n];
    const u = { x: b.x - a.x, y: b.y - a.y };
    const v = { x: c.x - b.x, y: c.y - b.y };
    const t = Math.abs(Math.atan2(u.x * v.y - u.y * v.x, u.x * v.x + u.y * v.y)) * (180 / Math.PI);
    if (t >= deg) out.push(b);
  }
  return out;
}

// --- the knife, simulated over the posted program ----------------------------

interface Run {
  /** Where the tip was while the holder was at cutting depth. */
  cut: Vec2[];
  /** Every swivel arc: its centre and radius, design mm. */
  arcs: { c: Vec2; r: number }[];
}

/**
 * Drive a trailing blade along the program's holder moves. Below the surface
 * the tip is dragged towards the holder, staying `offset` away; above it the
 * blade is carried along as it points. `blade0` is where it points at the start.
 */
function simulate(gcode: string, doc: CADDocument, offset: number, blade0: Vec2 = { x: 1, y: 0 }): Run {
  const { ox, oy, zOffset } = resolveOrigin(doc);
  let h = { x: 0, y: 0, z: 10 };
  let tip = { x: -offset * blade0.x, y: -offset * blade0.y };
  const cut: Vec2[] = [];
  const arcs: Run["arcs"] = [];
  const num = (l: string, k: string): number | undefined => {
    const m = new RegExp(`${k}(-?\\d+(?:\\.\\d+)?)`).exec(l);
    return m ? Number(m[1]) : undefined;
  };
  const step = (to: { x: number; y: number; z: number }): void => {
    if (to.z < -1e-9) {
      const vx = tip.x - to.x;
      const vy = tip.y - to.y;
      const L = Math.hypot(vx, vy);
      tip = L > 1e-12 ? { x: to.x + (vx * offset) / L, y: to.y + (vy * offset) / L } : { x: to.x, y: to.y };
    } else {
      tip = { x: tip.x + to.x - h.x, y: tip.y + to.y - h.y };
    }
    h = to;
    if (h.z <= CUT_Z + 1e-6) cut.push({ ...tip });
  };
  for (const raw of gcode.split("\n")) {
    const l = raw.replace(/;.*$/, "").trim();
    const g = /^G([0-3])\b/.exec(l);
    if (!g) continue;
    const motion = Number(g[1]);
    const xr = num(l, "X");
    const yr = num(l, "Y");
    const zr = num(l, "Z");
    const to = {
      x: xr === undefined ? h.x : xr + ox,
      y: yr === undefined ? h.y : yr + oy,
      z: zr === undefined ? h.z : zr - zOffset,
    };
    if (motion <= 1) {
      const k = Math.max(1, Math.ceil(Math.hypot(to.x - h.x, to.y - h.y, to.z - h.z) / 0.002));
      const from = { ...h };
      for (let i = 1; i <= k; i++)
        step({
          x: from.x + ((to.x - from.x) * i) / k,
          y: from.y + ((to.y - from.y) * i) / k,
          z: from.z + ((to.z - from.z) * i) / k,
        });
    } else {
      const c = { x: h.x + (num(l, "I") ?? 0), y: h.y + (num(l, "J") ?? 0) };
      const r = Math.hypot(h.x - c.x, h.y - c.y);
      arcs.push({ c, r });
      const a0 = Math.atan2(h.y - c.y, h.x - c.x);
      let a1 = Math.atan2(to.y - c.y, to.x - c.x);
      if (motion === 3 && a1 <= a0) a1 += 2 * Math.PI;
      if (motion === 2 && a1 >= a0) a1 -= 2 * Math.PI;
      const k = Math.max(4, Math.ceil((Math.abs(a1 - a0) * r) / 0.002));
      for (let i = 1; i <= k; i++) {
        const a = a0 + ((a1 - a0) * i) / k;
        step({ x: c.x + r * Math.cos(a), y: c.y + r * Math.sin(a), z: h.z });
      }
      h = { ...to, z: h.z };
    }
  }
  return { cut, arcs };
}

/** Grid lookup: is some point of `pts` within `tol` of `p`? */
function nearIndex(pts: Vec2[], tol: number): (p: Vec2) => boolean {
  const cell = Math.max(tol, 0.05);
  const grid = new Map<string, Vec2[]>();
  for (const q of pts) {
    const key = `${Math.floor(q.x / cell)},${Math.floor(q.y / cell)}`;
    const b = grid.get(key);
    if (b) b.push(q);
    else grid.set(key, [q]);
  }
  return (p) => {
    const cx = Math.floor(p.x / cell);
    const cy = Math.floor(p.y / cell);
    for (let i = -1; i <= 1; i++)
      for (let j = -1; j <= 1; j++)
        for (const q of grid.get(`${cx + i},${cy + j}`) ?? [])
          if (Math.hypot(q.x - p.x, q.y - p.y) <= tol) return true;
    return false;
  };
}

interface Verdict {
  /** The furthest the tip strayed from the drawing (and allowed lead-ins), mm. */
  maxStray: number;
  /** Drawn points no cut came within TOL of. */
  uncut: Vec2[];
}

function judge(run: Run, shapes: Shape[], allowed: Shape[] = []): Verdict {
  const all = [...shapes, ...allowed];
  let maxStray = 0;
  for (const p of run.cut) maxStray = Math.max(maxStray, Math.min(...all.map((s) => shapeDist(p, s))));
  const near = nearIndex(run.cut, TOL);
  const uncut = shapes.flatMap((s) => samples(s)).filter((p) => !near(p));
  return { maxStray, uncut };
}

/** An open line's lead-in: its first segment run on backwards, the documented slit. */
function openLeadIn(pts: Vec2[], offset: number): Shape {
  const d = { x: pts[1].x - pts[0].x, y: pts[1].y - pts[0].y };
  const L = Math.hypot(d.x, d.y);
  const k = (DRAG_KNIFE_LEAD_IN_OFFSETS.open * offset) / L;
  return { kind: "poly", pts: [{ x: pts[0].x - d.x * k, y: pts[0].y - d.y * k }, pts[0]], closed: false };
}

// --- fixtures ------------------------------------------------------------------

const SQUARE: Vec2[] = [
  { x: 20, y: 20 },
  { x: 60, y: 20 },
  { x: 60, y: 60 },
  { x: 20, y: 60 },
];
const TRIANGLE: Vec2[] = [
  { x: 80, y: 20 },
  { x: 120, y: 20 },
  { x: 100, y: 54.64 },
];
/** Open, with an acute 150° turn and then a gentle 8° one the knife must NOT swivel at. */
const ZIGZAG: Vec2[] = [
  { x: 20, y: 90 },
  { x: 50, y: 90 },
  { x: 50 + 30 * Math.cos((150 * Math.PI) / 180), y: 90 + 30 * Math.sin((150 * Math.PI) / 180) },
  {
    x: 50 + 30 * Math.cos((150 * Math.PI) / 180) + 20 * Math.cos((158 * Math.PI) / 180),
    y: 90 + 30 * Math.sin((150 * Math.PI) / 180) + 20 * Math.sin((158 * Math.PI) / 180),
  },
];

function squareJob() {
  const doc = newDoc();
  const r = doc.add(new RectEntity(SQUARE[0], SQUARE[2]));
  const shape: Shape = { kind: "poly", pts: SQUARE, closed: true };
  doc.operations = [knifeOp([r.id])];
  return { doc, shapes: [shape] };
}

// --- tests -----------------------------------------------------------------------

describe("drag knife: the tip follows the drawing", () => {
  it("a square: every edge cut, corners sharp, nothing off the line", () => {
    const { doc, shapes } = squareJob();
    const g = generateGCode(doc.operations, doc);
    const v = judge(simulate(g, doc, OFFSET), shapes);
    expect(v.uncut, "drawn points the tip never reached").toEqual([]);
    expect(v.maxStray).toBeLessThan(TOL);
  });

  it("a triangle, an open zig-zag and a circle in one toolpath", () => {
    const doc = newDoc();
    const tri = doc.add(new PolylineEntity(TRIANGLE, true));
    const zig = doc.add(new PolylineEntity(ZIGZAG, false));
    const circ = doc.add(new CircleEntity({ x: 150, y: 90 }, 10));
    doc.operations = [knifeOp([tri.id, zig.id, circ.id])];
    const shapes: Shape[] = [
      { kind: "poly", pts: TRIANGLE, closed: true },
      { kind: "poly", pts: ZIGZAG, closed: false },
      { kind: "circle", c: { x: 150, y: 90 }, r: 10 },
    ];
    const g = generateGCode(doc.operations, doc);
    // The zig-zag may be cut from either end; both ends' lead-ins are allowed.
    const allowed = [openLeadIn(ZIGZAG, OFFSET), openLeadIn([...ZIGZAG].reverse(), OFFSET)];
    const v = judge(simulate(g, doc, OFFSET), shapes, allowed);
    expect(v.uncut).toEqual([]);
    expect(v.maxStray).toBeLessThan(TOL);
  });

  it("lines and arcs drawn separately are cut as one shape (a rounded rectangle)", () => {
    const doc = newDoc();
    const r = 4;
    const [x0, y0, x1, y1] = [30, 30, 90, 70];
    const ents = [
      new LineEntity({ x: x0 + r, y: y0 }, { x: x1 - r, y: y0 }),
      new ArcEntity({ x: x1 - r, y: y0 + r }, r, -Math.PI / 2, 0),
      new LineEntity({ x: x1, y: y0 + r }, { x: x1, y: y1 - r }),
      new ArcEntity({ x: x1 - r, y: y1 - r }, r, 0, Math.PI / 2),
      new LineEntity({ x: x1 - r, y: y1 }, { x: x0 + r, y: y1 }),
      new ArcEntity({ x: x0 + r, y: y1 - r }, r, Math.PI / 2, Math.PI),
      new LineEntity({ x: x0, y: y1 - r }, { x: x0, y: y0 + r }),
      new ArcEntity({ x: x0 + r, y: y0 + r }, r, Math.PI, (3 * Math.PI) / 2),
    ].map((e) => doc.add(e));
    doc.operations = [knifeOp(ents.map((e) => e.id))];
    const shapes: Shape[] = ents.map((e) =>
      e instanceof LineEntity
        ? { kind: "poly", pts: [e.a, e.b], closed: false }
        : { kind: "arc", c: (e as ArcEntity).center, r, a0: (e as ArcEntity).startAngle, a1: (e as ArcEntity).endAngle },
    );
    const g = generateGCode(doc.operations, doc);
    const run = simulate(g, doc, OFFSET);
    const v = judge(run, shapes);
    expect(v.uncut).toEqual([]);
    expect(v.maxStray).toBeLessThan(TOL);
    // One shape, so one plunge to depth from the surface: never a lift at a join.
    expect(g.match(/^G0 X/gm)?.length).toBe(1);
    // And no swivel anywhere but the start: the fillets are gentle curves.
    expect(run.arcs.length).toBeLessThanOrEqual(1);
  });

  it("a blade that comes down well out of line still cuts the whole closed shape", () => {
    // The program assumes +X; the lead-in on a closed shape (6 offsets, on the
    // shape itself) must straighten a blade that is in fact pointing elsewhere.
    // Measured when this was written: a 3-offset lead-in left the first
    // millimetre of the first edge uncut from 45° out; 6 offsets cuts it all
    // from anywhere up to 150°.
    const { doc, shapes } = squareJob();
    const g = generateGCode(doc.operations, doc);
    for (const deg of [30, 90, 150]) {
      const a = (deg * Math.PI) / 180;
      const run = simulate(g, doc, OFFSET, { x: Math.cos(a), y: Math.sin(a) });
      const v = judge(run, shapes);
      expect(v.uncut, `${deg}° out`).toEqual([]);
      // It may stray within the lead-in, never by more than the blade's reach…
      expect(v.maxStray).toBeLessThanOrEqual(OFFSET + 1e-6);
      // …and once past it, it is on the line. The lead-in is 3 of ~163mm cut.
      const after = { cut: run.cut.slice(Math.ceil(run.cut.length * 0.05)), arcs: run.arcs };
      expect(judge(after, shapes).maxStray, `${deg}° out, after the lead-in`).toBeLessThan(TOL);
    }
  });
});

describe("drag knife: swivels", () => {
  it("every corner sharper than the tolerance angle gets a swivel about the corner itself", () => {
    const doc = newDoc();
    const sq = doc.add(new RectEntity(SQUARE[0], SQUARE[2]));
    const tri = doc.add(new PolylineEntity(TRIANGLE, true));
    const zig = doc.add(new PolylineEntity(ZIGZAG, false));
    doc.operations = [knifeOp([sq.id, tri.id, zig.id])];
    const run = simulate(generateGCode(doc.operations, doc), doc, OFFSET);
    const corners = [
      ...sharpCorners({ kind: "poly", pts: SQUARE, closed: true }, 10),
      ...sharpCorners({ kind: "poly", pts: TRIANGLE, closed: true }, 10),
      ...sharpCorners({ kind: "poly", pts: ZIGZAG, closed: false }, 10),
    ];
    // Control: the fixture has the corners it claims (4 + 3 + the zig-zag's one acute).
    expect(corners).toHaveLength(8);
    expect(sharpCorners({ kind: "poly", pts: ZIGZAG, closed: false }, 7)).toHaveLength(2);
    for (const c of corners) {
      const sw = run.arcs.filter((a) => Math.hypot(a.c.x - c.x, a.c.y - c.y) < 0.002);
      expect(sw.length, `swivels about (${c.x}, ${c.y})`).toBeGreaterThanOrEqual(1);
      for (const a of sw) expect(a.r).toBeCloseTo(OFFSET, 3);
    }
    // The zig-zag's 8° bend is gentle: no swivel there.
    expect(run.arcs.some((a) => Math.hypot(a.c.x - ZIGZAG[2].x, a.c.y - ZIGZAG[2].y) < 0.01)).toBe(false);
  });

  it("swivels at the swivel depth and cuts at the cut depth", () => {
    const { doc } = squareJob();
    const g = generateGCode(doc.operations, doc);
    const { zOffset } = resolveOrigin(doc);
    const zs = new Set<number>();
    let z = 0;
    for (const l of g.split("\n")) {
      const m = /Z(-?\d+(?:\.\d+)?)/.exec(l);
      if (m) z = Number(m[1]) - zOffset;
      if (/^G[23] /.test(l)) zs.add(Number(z.toFixed(3)));
    }
    expect([...zs]).toEqual([dragKnifeSwivelZ(doc.operations[0])]);
    expect(Math.min(...[...g.matchAll(/Z(-?\d+(?:\.\d+)?)/g)].map((m) => Number(m[1]) - zOffset))).toBeCloseTo(CUT_Z, 6);
  });

  it("a circle is cut without a single mid-path swivel", () => {
    const doc = newDoc();
    const c = doc.add(new CircleEntity({ x: 100, y: 75 }, 3));
    doc.operations = [knifeOp([c.id])];
    const run = simulate(generateGCode(doc.operations, doc), doc, OFFSET);
    // The one swivel allowed turns the blade from +X to the circle's start.
    expect(run.arcs.length).toBeLessThanOrEqual(1);
    const v = judge(run, [{ kind: "circle", c: { x: 100, y: 75 }, r: 3 }]);
    expect(v.uncut).toEqual([]);
    expect(v.maxStray).toBeLessThan(TOL);
  });

  it("a curve posts as a smooth path: no tiny sideways moves, no sharp junctions", () => {
    // The exact answer at a slight turn — run on past the point, then step
    // sideways — posts a ~0.02mm move at right angles to the cut at every point
    // of a flattened curve, which a controller has to all but stop for.
    for (const offset of [0.25, 0.5, 1.5]) {
      const doc = newDoc();
      const c = doc.add(new CircleEntity({ x: 100, y: 75 }, 20));
      doc.operations = [knifeOp([c.id], { dragKnifeOffset: offset })];
      const g = generateGCode(doc.operations, doc);
      const pts: Vec2[] = [];
      let cutting = false;
      for (const l of g.split("\n")) {
        const z = /^G1 Z(-?[\d.]+)/.exec(l);
        if (z) cutting = Number(z[1]) <= CUT_Z + 1e-9;
        const m = /^G1 X(-?[\d.]+) Y(-?[\d.]+)/.exec(l);
        if (m && cutting) pts.push({ x: Number(m[1]), y: Number(m[2]) });
      }
      expect(pts.length, `${offset}: control, the cut was read`).toBeGreaterThan(100);
      let worst = 0;
      for (let i = 1; i + 1 < pts.length; i++) {
        const u = { x: pts[i].x - pts[i - 1].x, y: pts[i].y - pts[i - 1].y };
        const w = { x: pts[i + 1].x - pts[i].x, y: pts[i + 1].y - pts[i].y };
        worst = Math.max(worst, Math.abs(Math.atan2(u.x * w.y - u.y * w.x, u.x * w.x + u.y * w.y)) * (180 / Math.PI));
      }
      expect(worst, `${offset}: sharpest junction on the circle, degrees`).toBeLessThan(10);
      // And the tip still cuts the circle.
      const v = judge(simulate(g, doc, offset), [{ kind: "circle", c: { x: 100, y: 75 }, r: 20 }]);
      expect(v.uncut, `${offset}`).toEqual([]);
      expect(v.maxStray, `${offset}`).toBeLessThan(TOL);
    }
  });

  it("a closed shape starts at its sharpest corner, with a lead-in on its own last edge", () => {
    const track = knifeTipTrack({ pts: TRIANGLE, closed: true }, OFFSET, 10)!;
    const lead = DRAG_KNIFE_LEAD_IN_OFFSETS.closed * OFFSET;
    // Every point of the track is on the triangle — the lead-in marks nothing new.
    for (const p of track) expect(shapeDist(p, { kind: "poly", pts: TRIANGLE, closed: true })).toBeLessThan(1e-9);
    const corner = track.find((p) => TRIANGLE.some((q) => Math.hypot(p.x - q.x, p.y - q.y) < 1e-9))!;
    expect(Math.hypot(track[0].x - corner.x, track[0].y - corner.y)).toBeCloseTo(lead, 6);
  });
});

describe("drag knife: the spindle", () => {
  it("a knife program never starts the spindle", () => {
    const { doc } = squareJob();
    const g = generateGCode(doc.operations, doc);
    expect(g).not.toMatch(/^M[34]\b/m);
    expect(g).toMatch(/spindle stays off/);
    expect(g).toMatch(/DragKnife\(offset 0\.5mm\) spindle off/);
  });

  it("a cutter after a knife under the SAME T-number is a tool change, and only then does the spindle start", () => {
    const { doc } = squareJob();
    const profile: CAMOperation = {
      ...knifeOp(doc.operations[0].entityIds),
      id: "p1",
      name: "Cut out",
      type: "profile",
      toolNumber: 2,
      diameter: 3,
      depth: -1,
      spindleSpeed: 16000,
      coolant: "flood",
    };
    const knife: CAMOperation = { ...doc.operations[0], coolant: "flood" };
    const g = generateGCode([knife, profile], doc);
    const lines = g.split("\n");
    const change = lines.findIndex((l) => /Manual tool change to T2 \(dia 3mm\)/.test(l));
    const m3 = lines.findIndex((l) => /^M3\b/.test(l));
    expect(change, "a tool change before the cutter").toBeGreaterThan(0);
    expect(m3).toBeGreaterThan(change);
    // The knife ran dry, whatever coolant its op carried.
    expect(lines.slice(0, change).some((l) => /^M[78]\b/.test(l))).toBe(false);

    // And the other way: a knife after a spinning cutter stops the spindle first.
    const g2 = generateGCode([profile, knife], doc).split("\n");
    const knifeChange = g2.findIndex((l) => /Manual tool change to T2 \(drag knife/.test(l));
    expect(knifeChange).toBeGreaterThan(0);
    const m5 = g2.slice(0, knifeChange).lastIndexOf("M5 ; spindle stop");
    expect(m5).toBeGreaterThan(0);
    expect(g2.slice(knifeChange).some((l) => /^M3\b/.test(l))).toBe(false);
  });

  it("one pass at the knife's depth: stepdown and start depth change nothing", () => {
    const { doc } = squareJob();
    const plain = generateGCode(doc.operations, doc);
    const stepped = generateGCode([{ ...doc.operations[0], stepdown: 0.05, startDepth: -0.1 }], doc);
    expect(stepped).toBe(plain);
  });

  it("refuses a rotary job", () => {
    const { doc } = squareJob();
    doc.machineKind = "mill-rotary";
    const g = generateGCode(doc.operations, doc);
    expect(g).toMatch(/drag knife cuts flat sheet/);
  });
});

describe("drag knife: the checks catch a broken generator", () => {
  // Each mutant is a program a plausible bug would post. The checks above must
  // fail on every one, by more than their tolerance.

  it("no offset compensation (the holder run along the drawn line) cuts corners short", () => {
    const { doc, shapes } = squareJob();
    // An Engrave on the same square is exactly "follow the line" — the bug.
    const engrave: CAMOperation = { ...doc.operations[0], type: "engrave", stepdown: 1 };
    const g = generateGCode([engrave], doc);
    const v = judge(simulate(g, doc, OFFSET), shapes);
    expect(v.uncut.length + (v.maxStray > TOL ? 1 : 0)).toBeGreaterThan(0);
    expect(v.uncut.length).toBeGreaterThan(10);
  });

  it("offset but no swivel arcs (a straight step across each corner) cuts the corner off", () => {
    const { doc, shapes } = squareJob();
    const g = generateGCode(doc.operations, doc).replace(
      /^G[23] (X-?[\d.]+ Y-?[\d.]+) I-?[\d.]+ J-?[\d.]+/gm,
      "G1 $1",
    );
    expect(g).not.toMatch(/^G[23] /m); // control: the mutation took
    const v = judge(simulate(g, doc, OFFSET), shapes);
    expect(v.maxStray).toBeGreaterThan(TOL);
    expect(v.uncut.length).toBeGreaterThan(0);
  });

  it("the wrong offset (posted for 1mm, knife is 0.5mm) misses the line", () => {
    const { doc, shapes } = squareJob();
    const g = generateGCode([knifeOp(doc.operations[0].entityIds, { dragKnifeOffset: 1 })], doc);
    const v = judge(simulate(g, doc, OFFSET), shapes);
    expect(v.maxStray).toBeGreaterThan(TOL);
  });
});


describe("drag knife: pre-flight and preview", () => {
  function job() {
    const doc = newDoc();
    const sq = doc.add(new RectEntity(SQUARE[0], SQUARE[2]));
    const zig = doc.add(new PolylineEntity(ZIGZAG, false));
    doc.operations = [knifeOp([sq.id, zig.id])];
    return doc;
  }

  it("pre-flight finds nothing wrong with a knife job", () => {
    const doc = job();
    const ctx = buildLintContext(doc, {});
    const findings = [...lintGCode(generateGCode(doc.operations, doc), ctx), ...lintDocument(ctx)];
    expect(findings.map((f) => `${f.severity} ${f.code}`)).toEqual([]);
  });

  it("the 3-D preview slits the drawing at the knife's depth, and only the drawing", () => {
    const doc = job();
    const hm = rasterizeStock(doc.operations, doc);
    expect(hm.silentOpIds).toEqual([]);
    const cell = hm.cellMM ?? 0.25;
    const at = (p: Vec2): number => hm.data[Math.round(p.y / cell) * hm.gridW + Math.round(p.x / cell)];
    let lowest = Infinity;
    for (const v of hm.data) lowest = Math.min(lowest, v);
    expect(lowest).toBeCloseTo(hm.stockT + CUT_Z, 3);
    // On an edge of the square: cut. Its middle, and a corner's outside: not.
    expect(at({ x: 40, y: 20 })).toBeCloseTo(hm.stockT + CUT_Z, 3);
    expect(at({ x: 40, y: 40 })).toBe(hm.stockT);
    expect(at({ x: 19, y: 19 })).toBe(hm.stockT);
  });
});
