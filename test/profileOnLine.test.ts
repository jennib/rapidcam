/**
 * Profile ON the line: the tool centre runs along what was drawn, so the cut is
 * one tool diameter wide, centred on the line — and it follows open lines, which
 * outside and inside profiles cannot.
 *
 * `side` used to have two values, and the code was full of
 * `side === "outside" ? … : …`. Every one of those silently read the new value
 * as "inside" and the compiler flagged three of them. The tests below read the
 * POSTED program and the PREVIEW, and the "settings that do not apply" block
 * checks that the inside-only and outside-only machinery stays out of it.
 *
 * Also here: Engrave used to post NOTHING for a Pen curve or an ellipse — no
 * cut and no note — because no branch of the emitter matched either.
 */

import { describe, expect, it } from "vitest";
import { generateGCode } from "../src/cam/gcode";
import { profileCircleRadius } from "../src/cam/laser/laserGeometry";
import { buildLintContext, lintDocument } from "../src/cam/lint";
import { checkOpMachinability } from "../src/cam/machinability";
import { rasterizeStock } from "../src/cam/stockRasterizer";
import { type CAMOperation, DEFAULTS } from "../src/cam/types";
import type { Vec2 } from "../src/core/vec2";
import { CADDocument, resolveOrigin } from "../src/model/document";
import {
  CircleEntity,
  EllipseEntity,
  type Entity,
  LineEntity,
  PolyBezierEntity,
  PolylineEntity,
  RectEntity,
} from "../src/model/entities";
import { comboOf, defaultCombo, isValidFor, OP_SHAPE_OF_COMBO } from "../src/ui/camBarHelpers";
import { cutPoints } from "./support/cutPoints";

const DIA = 6;
const R = DIA / 2;

const op = (ids: string[], extra: Partial<CAMOperation> = {}): CAMOperation =>
  ({
    ...DEFAULTS,
    id: "p1",
    name: "Profile (on the line) 1",
    type: "profile",
    side: "on",
    entityIds: ids,
    toolType: "end-mill",
    toolNumber: 1,
    diameter: DIA,
    depth: -3,
    stepdown: 1.5,
    feedrate: 1000,
    plungeRate: 300,
    spindleSpeed: 18000,
    safeZ: 5,
    ...extra,
  }) as CAMOperation;

function newDoc(): CADDocument {
  const doc = new CADDocument({ width: 200, height: 120 });
  doc.stockThickness = 10;
  doc.stockRect = { x: 0, y: 0, width: 200, height: 120 };
  return doc;
}

interface P3 {
  x: number;
  y: number;
  z: number;
}
interface Program {
  feeds: { a: P3; b: P3 }[];
  /** XY rapids taken with the tool above the stock. */
  rapidsXY: number;
  arcs: string[];
  notes: string[];
  text: string;
}

function post(doc: CADDocument, ops: CAMOperation[]): Program {
  doc.operations = ops;
  const text = generateGCode(ops, doc);
  const { ox, oy } = resolveOrigin(doc);
  const out: Program = { feeds: [], rapidsXY: 0, arcs: [], notes: [], text };
  let pos: P3 = { x: 0, y: 0, z: 0 };
  for (const raw of text.split("\n")) {
    if (/NOTE/.test(raw)) out.notes.push(raw);
    const line = raw.replace(/;.*$/, "").trim();
    const g = /^G([0123])\b/.exec(line);
    if (!g) continue;
    const w = (c: string) => {
      const m = new RegExp(`${c}(-?[\\d.]+)`).exec(line);
      return m ? Number(m[1]) : null;
    };
    const next = {
      x: w("X") !== null ? w("X")! + ox : pos.x,
      y: w("Y") !== null ? w("Y")! + oy : pos.y,
      z: w("Z") ?? pos.z,
    };
    const movedXY = next.x !== pos.x || next.y !== pos.y;
    if (g[1] === "0" && movedXY) out.rapidsXY++;
    if (g[1] === "1" && movedXY) out.feeds.push({ a: pos, b: next });
    if (g[1] === "2" || g[1] === "3") out.arcs.push(line);
    pos = next;
  }
  return out;
}

function distToSeg(p: Vec2, a: Vec2, b: Vec2): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const L2 = dx * dx + dy * dy;
  const t = L2 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / L2)) : 0;
  return Math.hypot(a.x + t * dx - p.x, a.y + t * dy - p.y);
}
const distToPolyline = (p: Vec2, pts: Vec2[], closed = false): number => {
  let d = Infinity;
  const n = closed ? pts.length : pts.length - 1;
  for (let i = 0; i < n; i++) d = Math.min(d, distToSeg(p, pts[i], pts[(i + 1) % pts.length]));
  return d;
};

// --- open lines --------------------------------------------------------------

describe("an open line, tool on the line", () => {
  it("cuts along the line itself to the depth asked, in stepdown passes", () => {
    const doc = newDoc();
    const a = { x: 20, y: 20 };
    const b = { x: 120, y: 60 };
    const line = doc.add(new LineEntity(a, b));
    const prog = post(doc, [op([line.id])]);
    expect(prog.feeds.length).toBeGreaterThan(0);
    for (const m of prog.feeds) expect(distToSeg(m.b, a, b)).toBeLessThan(1e-3);
    expect([...new Set(prog.feeds.map((m) => m.b.z))].sort((p, q) => p - q)).toEqual([-3, -1.5]);
    expect(prog.notes).toEqual([]);
  });

  it("goes back and forth: one rapid to the start, none between passes", () => {
    const doc = newDoc();
    const line = doc.add(new LineEntity({ x: 20, y: 20 }, { x: 120, y: 20 }));
    const prog = post(doc, [op([line.id], { depth: -6, stepdown: 1.5 })]);
    expect(prog.rapidsXY).toBe(1);
    expect(prog.feeds.map((m) => m.b.x)).toEqual([120, 20, 120, 20]);
  });

  it("follows lines drawn end to end as ONE line", () => {
    const doc = newDoc();
    const pts = [
      { x: 10, y: 10 },
      { x: 50, y: 10 },
      { x: 50, y: 50 },
      { x: 90, y: 50 },
    ];
    const ids = [0, 1, 2].map((i) => doc.add(new LineEntity(pts[i], pts[i + 1])).id);
    const prog = post(doc, [op(ids, { depth: -1.5 })]);
    expect(prog.rapidsXY).toBe(1);
    for (const m of prog.feeds) expect(distToPolyline(m.b, pts)).toBeLessThan(1e-3);
  });

  it("follows a Pen curve", () => {
    const doc = newDoc();
    const node = (x: number, y: number) => ({
      id: `n${x}`,
      pos: { x, y },
      inH: { x: x - 8, y },
      outH: { x: x + 8, y },
      smooth: true,
      symmetric: true,
    });
    const pen = doc.add(
      new PolyBezierEntity([node(20, 30), node(60, 70), node(100, 30)] as never, false),
    ) as PolyBezierEntity;
    const prog = post(doc, [op([pen.id], { depth: -1.5 })]);
    expect(prog.feeds.length).toBeGreaterThan(10);
    const curve = pen.outlinePoints();
    for (const m of prog.feeds) expect(distToPolyline(m.b, curve)).toBeLessThan(1e-3);
  });

  it("says so when an open line cannot take tabs", () => {
    const doc = newDoc();
    const line = doc.add(new LineEntity({ x: 20, y: 20 }, { x: 120, y: 20 }));
    const prog = post(doc, [
      op([line.id], { depth: -10, tabs: { enabled: true, count: 2, width: 4, height: 1 } }),
    ]);
    expect(prog.notes.join("\n")).toMatch(/open line\(s\) cut without tabs/);
    expect(Math.min(...prog.feeds.map((m) => m.b.z))).toBe(-10);
  });
});

// --- closed shapes -----------------------------------------------------------

describe("a closed shape, tool on the line", () => {
  it("runs on the rectangle itself — not a tool radius outside it like Profile (outside)", () => {
    const doc = newDoc();
    const rect = doc.add(new RectEntity({ x: 40, y: 30 }, { x: 140, y: 90 })) as RectEntity;
    const outline = rect.outlinePoints();
    const on = post(doc, [op([rect.id], { depth: -1.5 })]);
    expect(on.feeds.length).toBeGreaterThan(0);
    for (const m of on.feeds) expect(distToPolyline(m.b, outline, true)).toBeLessThan(1e-3);
    // Control: the same rectangle, outside, sits a radius off it.
    const out = post(doc, [op([rect.id], { depth: -1.5, side: "outside" })]);
    // (its vertices sit at the mitred corners, R·√2 out; none on the line).
    const offsets = out.feeds.map((m) => distToPolyline(m.b, outline, true));
    expect(Math.min(...offsets)).toBeGreaterThanOrEqual(R - 1e-3);
  });

  it("cuts a circle on its own radius, as a true arc", () => {
    const doc = newDoc();
    const c = doc.add(new CircleEntity({ x: 100, y: 60 }, 20));
    const prog = post(doc, [op([c.id], { depth: -1.5 })]);
    expect(prog.arcs.length).toBeGreaterThan(0);
    // Every arc, the ramp's as well as the lap's, is about the circle's own centre
    // at its own radius.
    const pts = cutPoints(prog.text);
    expect(pts.length).toBeGreaterThan(200); // 126 mm round, sampled every 0.5
    const { ox, oy } = resolveOrigin(doc);
    for (const p of pts) expect(Math.hypot(p.x + ox - 100, p.y + oy - 60)).toBeCloseTo(20, 2);
  });

  it("leaves tabs on a closed shape cut through", () => {
    const doc = newDoc();
    const rect = doc.add(new RectEntity({ x: 40, y: 30 }, { x: 140, y: 90 }));
    const prog = post(doc, [
      op([rect.id], { depth: -10, tabs: { enabled: true, count: 4, width: 6, height: 2 } }),
    ]);
    const zs = new Set(prog.feeds.map((m) => m.b.z));
    expect(zs.has(-10)).toBe(true);
    expect(zs.has(-8)).toBe(true); // the tab tops: 2mm of the 10mm left standing
  });

  it("an ellipse is followed on the line too", () => {
    const doc = newDoc();
    const e = doc.add(new EllipseEntity({ x: 100, y: 60 }, 30, 15)) as EllipseEntity;
    const prog = post(doc, [op([e.id], { depth: -1.5 })]);
    for (const m of prog.feeds)
      expect(distToPolyline(m.b, e.outlinePoints(), true)).toBeLessThan(1e-3);
    // The lap itself is posted as arcs: follow them, within the arc fitter's 0.05.
    const pts = cutPoints(prog.text);
    expect(pts.length).toBeGreaterThan(250); // about 145 mm round
    const { ox, oy } = resolveOrigin(doc);
    for (const p of pts)
      expect(
        distToPolyline({ x: p.x + ox, y: p.y + oy }, e.outlinePoints(), true),
      ).toBeLessThan(0.06);
  });
});

// --- settings that belong to the other two sides ----------------------------

describe("outside/inside-only settings stay out of an on-the-line cut", () => {
  it("leads, a finish pass, a cut direction and corner reliefs change nothing", () => {
    const doc = newDoc();
    const rect = doc.add(new RectEntity({ x: 40, y: 30 }, { x: 140, y: 90 }));
    const line = doc.add(new LineEntity({ x: 10, y: 110 }, { x: 190, y: 110 }));
    const plain = post(doc, [op([rect.id, line.id])]).text;
    const loaded = post(doc, [
      op([rect.id, line.id], {
        leadIn: { type: "arc", length: 4 },
        leadOut: { type: "arc", length: 4 },
        finishPass: true,
        finishAllowance: 0.3,
        cutDirection: "climb",
        cornerStyle: "dogbone",
      }),
    ]).text;
    // Control: the same settings DO change an outside profile.
    const outPlain = post(doc, [op([rect.id], { side: "outside" })]).text;
    const outLoaded = post(doc, [
      op([rect.id], { side: "outside", leadIn: { type: "arc", length: 4 }, finishPass: true }),
    ]).text;
    expect(outLoaded).not.toBe(outPlain);
    const diff = (x: string, y: string) => {
      const xs = x.split("\n");
      const ys = y.split("\n");
      return xs.map((l, i) => (l === ys[i] ? null : `${i}: ${l}  |  ${ys[i]}`)).filter(Boolean);
    };
    expect(diff(loaded, plain).slice(0, 6)).toEqual([]);
  });

  it("names itself in the program header", () => {
    const doc = newDoc();
    const line = doc.add(new LineEntity({ x: 20, y: 20 }, { x: 120, y: 20 }));
    expect(post(doc, [op([line.id])]).text).toMatch(/Profile \(on the line\)/);
  });

  it("a laser kerf moves an on-the-line cut nowhere", () => {
    const o = op([], { kerfWidth: 0.4 });
    expect(profileCircleRadius(10, o, true)).toBe(10);
    expect(profileCircleRadius(10, { ...o, side: "outside" }, true)).toBeCloseTo(10.2, 9);
  });
});

// --- engrave: Pen curves and ellipses ---------------------------------------

describe("Engrave on a Pen curve or an ellipse", () => {
  it("cuts them (it used to post nothing at all)", () => {
    const doc = newDoc();
    const node = (x: number, y: number) => ({
      id: `n${x}`,
      pos: { x, y },
      inH: { x: x - 5, y },
      outH: { x: x + 5, y },
      smooth: true,
      symmetric: true,
    });
    const pen = doc.add(new PolyBezierEntity([node(20, 20), node(50, 50)] as never, false));
    const ell = doc.add(new EllipseEntity({ x: 120, y: 60 }, 20, 10));
    for (const e of [pen, ell]) {
      const prog = post(doc, [op([e.id], { type: "engrave", depth: -1 })]);
      expect(prog.feeds.length).toBeGreaterThan(5);
      const hm = rasterizeStock(doc.operations, doc);
      expect(hm.silentOpIds).toEqual([]);
    }
  });
});

// --- preview -----------------------------------------------------------------

describe("the 3-D preview", () => {
  it("cuts a slot one tool wide, centred on an open line", () => {
    const doc = newDoc();
    const line = doc.add(new LineEntity({ x: 20, y: 60 }, { x: 180, y: 60 }));
    doc.operations = [op([line.id], { depth: -2 })];
    const hm = rasterizeStock(doc.operations, doc);
    expect(hm.silentOpIds).toEqual([]);
    const cell = hm.cellMM ?? 0.25;
    const at = (x: number, y: number) =>
      hm.data[Math.round(y / cell) * hm.gridW + Math.round(x / cell)];
    expect(at(100, 60)).toBeCloseTo(hm.stockT - 2, 3);
    expect(at(100, 60 + R - 0.5)).toBeCloseTo(hm.stockT - 2, 3);
    expect(at(100, 60 - R + 0.5)).toBeCloseTo(hm.stockT - 2, 3);
    expect(at(100, 60 + R + 0.5)).toBe(hm.stockT);
    expect(at(100, 60 - R - 0.5)).toBe(hm.stockT);
  });

  it("centres the slot on a closed shape's outline, not outside it", () => {
    const doc = newDoc();
    const rect = doc.add(new RectEntity({ x: 40, y: 30 }, { x: 140, y: 90 }));
    doc.operations = [op([rect.id], { depth: -2 })];
    const hm = rasterizeStock(doc.operations, doc);
    const cell = hm.cellMM ?? 0.25;
    const at = (x: number, y: number) =>
      hm.data[Math.round(y / cell) * hm.gridW + Math.round(x / cell)];
    expect(at(90, 30)).toBeCloseTo(hm.stockT - 2, 3); // on the bottom edge
    expect(at(90, 30 + R + 0.5)).toBe(hm.stockT); // inside, past the slot
    expect(at(90, 30 - R - 0.5)).toBe(hm.stockT); // outside, past the slot
  });
});

// --- checks ------------------------------------------------------------------

describe("pre-flight", () => {
  const collisions = (doc: CADDocument) =>
    lintDocument(buildLintContext(doc, {})).filter((f) => f.code === "profile-collision");

  it("flags a neighbour the slot reaches, and not one clear of it", () => {
    const near = newDoc();
    const a = near.add(new RectEntity({ x: 40, y: 30 }, { x: 80, y: 70 }));
    near.add(new RectEntity({ x: 80 + R - 1, y: 30 }, { x: 120, y: 70 }));
    near.operations = [op([a.id])];
    expect(collisions(near)).toHaveLength(1);

    const far = newDoc();
    const b = far.add(new RectEntity({ x: 40, y: 30 }, { x: 80, y: 70 }));
    far.add(new RectEntity({ x: 80 + R + 1, y: 30 }, { x: 120, y: 70 }));
    far.operations = [op([b.id])];
    expect(collisions(far)).toEqual([]);
    // Control: Profile (outside) reaches a whole diameter, so it DOES hit that one.
    far.operations = [op([b.id], { side: "outside" })];
    expect(collisions(far)).toHaveLength(1);
  });

  it("does not report the plate an on-the-line cut sits in", () => {
    const doc = newDoc();
    doc.add(new RectEntity({ x: 5, y: 5 }, { x: 195, y: 115 }));
    const part = doc.add(new RectEntity({ x: 60, y: 40 }, { x: 120, y: 80 }));
    doc.operations = [op([part.id])];
    expect(collisions(doc)).toEqual([]);
  });

  it("has no wall for the corner checks to measure", () => {
    const doc = newDoc();
    const rect = doc.add(new RectEntity({ x: 40, y: 30 }, { x: 45, y: 35 }));
    expect(checkOpMachinability(doc, op([rect.id], { diameter: 12 }))).toEqual([]);
    // Control: the same tiny square inside is too small for a 12mm tool.
    expect(
      checkOpMachinability(doc, op([rect.id], { diameter: 12, side: "inside" })).length,
    ).toBeGreaterThan(0);
  });

  it("does not ask a slot to reach into a gap narrower than the tool", () => {
    // A U whose 2mm gap a 6mm tool cannot get into from OUTSIDE. On the line the
    // tool runs down the middle of the outline — there is no outside to reach.
    const doc = newDoc();
    const u = doc.add(
      new PolylineEntity(
        [
          { x: 40, y: 30 },
          { x: 100, y: 30 },
          { x: 100, y: 90 },
          { x: 71, y: 90 },
          { x: 71, y: 50 },
          { x: 69, y: 50 },
          { x: 69, y: 90 },
          { x: 40, y: 90 },
        ],
        true,
      ),
    );
    expect(checkOpMachinability(doc, op([u.id], { side: "outside" })).length).toBeGreaterThan(0);
    expect(checkOpMachinability(doc, op([u.id]))).toEqual([]);
  });
});

// --- dialog ------------------------------------------------------------------

describe("toolpath dialog", () => {
  it("reads the op back as 'profile-on' and writes it as side 'on'", () => {
    expect(comboOf(op([]))).toBe("profile-on");
    expect(comboOf(op([], { side: "inside" }))).toBe("profile-inside");
    expect(OP_SHAPE_OF_COMBO["profile-on"]).toEqual({ type: "profile", side: "on" });
  });

  it("opens on 'on the line' when everything selected is an open line", () => {
    const doc = newDoc();
    const line: Entity = doc.add(new LineEntity({ x: 0, y: 0 }, { x: 10, y: 0 }));
    const rect: Entity = doc.add(new RectEntity({ x: 20, y: 20 }, { x: 30, y: 30 }));
    expect(defaultCombo(null, [line], false, doc)).toBe("profile-on");
    expect(defaultCombo(null, [rect], false, doc)).toBe("profile-outside");
    expect(defaultCombo(null, [line, rect], false, doc)).toBe("profile-outside");
    // A laser has no "on the line" type to open on.
    expect(defaultCombo(null, [line], true, doc)).toBe("profile-outside");
  });

  it("takes lines, Pen curves and ellipses", () => {
    const doc = newDoc();
    const ents: Entity[] = [
      doc.add(new LineEntity({ x: 0, y: 0 }, { x: 10, y: 0 })),
      doc.add(
        new PolylineEntity(
          [
            { x: 0, y: 0 },
            { x: 5, y: 5 },
          ],
          false,
        ),
      ),
      doc.add(new EllipseEntity({ x: 50, y: 50 }, 10, 5)),
    ];
    for (const e of ents) expect(isValidFor(e, "profile-on")).toBe(true);
  });
});
