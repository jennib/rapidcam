/**
 * Profile outside / inside on an OPEN line: the tool runs one radius to the
 * LEFT (outside) or RIGHT (inside) of the line, looking along the direction it
 * was drawn, so one edge of the cut lands exactly on the line. Vectric's
 * "Outside / Left" and "Inside / Right".
 *
 * Before this, outside and inside SKIPPED every open line with a note, and the
 * only way to cut one was centred on it (Profile on the line).
 *
 * Every assertion reads the POSTED program or the PREVIEW, with "on the line"
 * as the control: the same line, the same tool, no offset.
 */

import { describe, expect, it } from "vitest";
import { generateGCode } from "../src/cam/gcode";
import { offsetOpenPath } from "../src/cam/openOffset";
import { rasterizeStock } from "../src/cam/stockRasterizer";
import { type CAMOperation, DEFAULTS } from "../src/cam/types";
import type { Vec2 } from "../src/core/vec2";
import { CADDocument, resolveOrigin } from "../src/model/document";
import { ArcEntity, LineEntity, RectEntity } from "../src/model/entities";

const DIA = 6;
const R = DIA / 2;

const op = (ids: string[], side: CAMOperation["side"], extra: Partial<CAMOperation> = {}) =>
  ({
    ...DEFAULTS,
    id: "p1",
    name: "Profile 1",
    type: "profile",
    side,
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
interface Move {
  g: string;
  a: P3;
  b: P3;
}

function post(doc: CADDocument, ops: CAMOperation[]) {
  doc.operations = ops;
  const text = generateGCode(ops, doc);
  const { ox, oy } = resolveOrigin(doc);
  const moves: Move[] = [];
  const notes: string[] = [];
  let pos: P3 = { x: 0, y: 0, z: 0 };
  for (const raw of text.split("\n")) {
    if (/NOTE/.test(raw)) notes.push(raw);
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
    moves.push({ g: g[1], a: pos, b: next });
    pos = next;
  }
  const feeds = moves.filter((m) => m.g === "1" && (m.a.x !== m.b.x || m.a.y !== m.b.y));
  return { moves, feeds, notes, text };
}

function distToSeg(p: Vec2, a: Vec2, b: Vec2): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const L2 = dx * dx + dy * dy;
  const t = L2 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / L2)) : 0;
  return Math.hypot(a.x + t * dx - p.x, a.y + t * dy - p.y);
}
const distToPolyline = (p: Vec2, pts: Vec2[]): number => {
  let d = Infinity;
  for (let i = 0; i < pts.length - 1; i++) d = Math.min(d, distToSeg(p, pts[i], pts[i + 1]));
  return d;
};

/** Points along every feed, not just its ends: a gouge can sit mid-segment. */
function sampled(feeds: { a: P3; b: P3 }[]): Vec2[] {
  const out: Vec2[] = [];
  for (const m of feeds)
    for (let i = 0; i <= 10; i++)
      out.push({ x: m.a.x + ((m.b.x - m.a.x) * i) / 10, y: m.a.y + ((m.b.y - m.a.y) * i) / 10 });
  return out;
}

describe("a straight open line", () => {
  const a = { x: 20, y: 60 };
  const b = { x: 120, y: 60 };

  it.each([
    ["outside", 60 + R, "left"],
    ["inside", 60 - R, "right"],
    ["on", 60, "on it (control)"],
  ] as const)("%s puts the tool centre at y=%d — %s of a line drawn +X", (side, y, _where) => {
    const doc = newDoc();
    const line = doc.add(new LineEntity(a, b));
    const prog = post(doc, [op([line.id], side)]);
    expect(prog.notes).toEqual([]);
    expect(prog.feeds.length).toBeGreaterThan(0);
    for (const m of prog.feeds) expect(m.b.y).toBeCloseTo(y, 6);
    expect([...new Set(prog.feeds.map((m) => m.b.z))].sort((p, q) => p - q)).toEqual([-3, -1.5]);
  });

  it("follows the DRAWING direction: the same line drawn backwards swaps the sides", () => {
    const doc = newDoc();
    const line = doc.add(new LineEntity(b, a));
    const prog = post(doc, [op([line.id], "outside")]);
    for (const m of prog.feeds) expect(m.b.y).toBeCloseTo(60 - R, 6);
  });

  it("used to be skipped; now it is cut, alongside a closed shape in the same toolpath", () => {
    const doc = newDoc();
    const rect = doc.add(new RectEntity({ x: 140, y: 20 }, { x: 180, y: 60 }));
    const line = doc.add(new LineEntity({ x: 20, y: 100 }, { x: 120, y: 100 }));
    const prog = post(doc, [op([rect.id, line.id], "outside", { depth: -1.5 })]);
    expect(prog.notes).toEqual([]);
    expect(prog.feeds.some((m) => Math.abs(m.b.y - (100 + R)) < 1e-6)).toBe(true);
    // The rectangle still gets its usual outside profile.
    expect(prog.feeds.some((m) => Math.abs(m.b.x - (180 + R)) < 1e-6)).toBe(true);
  });
});

describe("corners and curves stay exactly one radius from the line", () => {
  // An L turning LEFT, then a zigzag: inner corners on both sides.
  const pts = [
    { x: 20, y: 20 },
    { x: 80, y: 20 },
    { x: 80, y: 80 },
    { x: 110, y: 40 },
    { x: 140, y: 90 },
  ];

  it.each(["outside", "inside"] as const)("%s: never closer than a radius, never farther", (side) => {
    const doc = newDoc();
    const ids = [0, 1, 2, 3].map((i) => doc.add(new LineEntity(pts[i], pts[i + 1])).id);
    const prog = post(doc, [op(ids, side, { depth: -1.5 })]);
    expect(prog.feeds.length).toBeGreaterThan(3);
    for (const p of sampled(prog.feeds)) {
      const d = distToPolyline(p, pts);
      expect(d).toBeGreaterThan(R - 0.01); // no gouge into the far side of a corner
      expect(d).toBeLessThan(R + 0.01); // nothing left standing proud of the line
    }
  });

  it("trims an inner corner to the miter point; rounds an outer one about the corner", () => {
    const L = pts.slice(0, 3);
    // Turning left: the LEFT side is the inside of the corner.
    const left = offsetOpenPath(L, R);
    expect(left).toContainEqual({ x: 80 - R, y: 20 + R });
    expect(left).toHaveLength(3);
    const right = offsetOpenPath(L, -R);
    const round = right.filter((p) => Math.abs(Math.hypot(p.x - 80, p.y - 20) - R) < 1e-9);
    expect(round.length).toBeGreaterThan(3);
  });

  it("an open arc: the tool runs at radius ± R, by side", () => {
    const doc = newDoc();
    // CCW arc: travelling CCW, LEFT is toward the centre.
    const arc = doc.add(new ArcEntity({ x: 100, y: 60 }, 30, 0, Math.PI));
    const out = post(doc, [op([arc.id], "outside", { depth: -1.5 })]);
    const inn = post(doc, [op([arc.id], "inside", { depth: -1.5 })]);
    for (const m of out.feeds) expect(Math.hypot(m.b.x - 100, m.b.y - 60)).toBeCloseTo(30 - R, 1);
    for (const m of inn.feeds) expect(Math.hypot(m.b.x - 100, m.b.y - 60)).toBeCloseTo(30 + R, 1);
  });
});

describe("cut direction beside a line", () => {
  const a = { x: 20, y: 60 };
  const b = { x: 120, y: 60 };

  it("unset: back and forth, one rapid", () => {
    const doc = newDoc();
    const line = doc.add(new LineEntity(a, b));
    const prog = post(doc, [op([line.id], "outside", { depth: -6 })]);
    expect(prog.feeds.map((m) => m.b.x)).toEqual([120, 20, 120, 20]);
  });

  it.each([
    ["outside", "climb", 120],
    ["outside", "conventional", 20],
    ["inside", "climb", 20],
    ["inside", "conventional", 120],
  ] as const)("%s + %s: every pass runs the same way (ends at x=%d)", (side, dir, endX) => {
    const doc = newDoc();
    const line = doc.add(new LineEntity(a, b));
    const prog = post(doc, [op([line.id], side, { depth: -6, cutDirection: dir })]);
    expect(prog.feeds.map((m) => m.b.x)).toEqual([endX, endX, endX, endX]);
  });

  it("lifts to safe Z before every rapid back across the stock", () => {
    const doc = newDoc();
    const line = doc.add(new LineEntity(a, b));
    const prog = post(doc, [op([line.id], "outside", { depth: -6, cutDirection: "climb" })]);
    const xyRapids = prog.moves.filter(
      (m) => m.g === "0" && (m.a.x !== m.b.x || m.a.y !== m.b.y),
    );
    expect(xyRapids.length).toBe(4);
    for (const m of xyRapids) expect(m.a.z).toBe(5);
  });
});

describe("the 3-D preview", () => {
  it("cuts the slot beside the line: from the line to one tool width left of it", () => {
    const doc = newDoc();
    const line = doc.add(new LineEntity({ x: 20, y: 60 }, { x: 180, y: 60 }));
    doc.operations = [op([line.id], "outside", { depth: -2 })];
    const hm = rasterizeStock(doc.operations, doc);
    expect(hm.silentOpIds).toEqual([]);
    const cell = hm.cellMM ?? 0.25;
    const at = (x: number, y: number) =>
      hm.data[Math.round(y / cell) * hm.gridW + Math.round(x / cell)];
    expect(at(100, 60 + 0.5)).toBeCloseTo(hm.stockT - 2, 3);
    expect(at(100, 60 + DIA - 0.5)).toBeCloseTo(hm.stockT - 2, 3);
    expect(at(100, 60 - 0.5)).toBe(hm.stockT); // the line's other side is untouched
    expect(at(100, 60 + DIA + 0.5)).toBe(hm.stockT);
  });
});

describe("an outline with a gap in it", () => {
  // Used to be skipped with a note, so the gap got noticed. Now it is cut beside
  // the line; a line whose ends nearly meet must still say so.
  const U = [
    { x: 20, y: 20 },
    { x: 80, y: 20 },
    { x: 80, y: 80 },
    { x: 20, y: 80 },
    { x: 20, y: 21 }, // 1 mm short of closing
  ];

  it("warns when the ends are closer than the tool is wide", () => {
    const doc = newDoc();
    const ids = [0, 1, 2, 3].map((i) => doc.add(new LineEntity(U[i], U[i + 1])).id);
    const prog = post(doc, [op(ids, "outside", { depth: -1.5 })]);
    expect(prog.notes.join("\n")).toMatch(/ends are 1\.000mm apart.*join its ends/);
  });

  it("does not warn on a line that is open on purpose (control)", () => {
    const doc = newDoc();
    const ids = [0, 1, 2].map((i) => doc.add(new LineEntity(U[i], U[i + 1])).id);
    const prog = post(doc, [op(ids, "outside", { depth: -1.5 })]);
    expect(prog.notes).toEqual([]);
  });
});

describe("the toolpath dialog offers it", () => {
  it("accepts an open Pen curve for outside and inside, and cuts beside it", async () => {
    const { isValidFor } = await import("../src/ui/camBarHelpers");
    const { PolyBezierEntity } = await import("../src/model/entities");
    const node = (x: number, y: number) => ({
      id: `n${x}`,
      pos: { x, y },
      inH: { x: x - 8, y },
      outH: { x: x + 8, y },
      smooth: true,
      symmetric: true,
    });
    const doc = newDoc();
    const pen = doc.add(
      new PolyBezierEntity([node(20, 30), node(60, 70), node(100, 30)] as never, false),
    ) as InstanceType<typeof PolyBezierEntity>;
    expect(isValidFor(pen, "profile-outside")).toBe(true);
    expect(isValidFor(pen, "profile-inside")).toBe(true);
    const prog = post(doc, [op([pen.id], "outside", { depth: -1.5 })]);
    expect(prog.notes).toEqual([]);
    const curve = pen.outlinePoints();
    expect(prog.feeds.length).toBeGreaterThan(10);
    for (const m of prog.feeds) expect(distToPolyline(m.b, curve)).toBeCloseTo(R, 1);
  });
});
