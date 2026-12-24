/**
 * Tabs keep out of a slot cut into a part's edge, the half of a cross-lap joint.
 *
 * Another board has to slide into it, so a tab's stub on a wall or on the floor
 * is a stub on the one face that has to fit, down a slot too narrow to sand.
 * Vectric and Fusion leave moving it to the user; the finger joints already kept
 * theirs clear (test/tabsOffDrawnFingers.test.ts) and these did not. Benchmark
 * job 9's parts, 300 × 200 with an 18.1 slot 100 deep, had a tab in the slot at
 * every tab count tried but one.
 */
import { describe, expect, it } from "vitest";
import { generateGCode } from "../src/cam/gcode";
import { edgeSlots, outlineKeepOut } from "../src/cam/jointTabs";
import { type RasterEventSpec, rasterizeStock } from "../src/cam/stockRasterizer";
import { planTabs } from "../src/cam/tabs";
import type { CAMOperation } from "../src/cam/types";
import type { Vec2 } from "../src/core/vec2";
import { buildOp } from "../src/generators/suggestOps";
import { CADDocument } from "../src/model/document";
import { LineEntity, PolylineEntity } from "../src/model/entities";
import { bridges, programMoves, type Seg } from "./helpers/tabBridges";

const T = 18;
const D = 6;
/** The slot, before the part is turned: 18.1 wide, 100 deep, down from the top edge. */
const SLOT = { x0: 140.95, x1: 159.05, y0: 100, y1: 200 };
const LAP: [number, number][] = [
  [0, 0], [300, 0], [300, 200], [SLOT.x1, 200], [SLOT.x1, 100], [SLOT.x0, 100], [SLOT.x0, 200], [0, 200],
];

interface Case {
  turn?: number;
  start?: number;
  reverse?: boolean;
  lines?: boolean;
  tabs?: number;
}

function lapDoc(c: Case = {}) {
  const doc = new CADDocument({ width: 900, height: 900 });
  doc.stockThickness = T;
  const cos = Math.cos(c.turn ?? 0);
  const sin = Math.sin(c.turn ?? 0);
  const place = ([x, y]: [number, number]): Vec2 => ({
    x: 450 + cos * (x - 150) - sin * (y - 100),
    y: 450 + sin * (x - 150) + cos * (y - 100),
  });
  const back = (p: Vec2): Vec2 => ({
    x: 150 + cos * (p.x - 450) + sin * (p.y - 450),
    y: 100 - sin * (p.x - 450) + cos * (p.y - 450),
  });
  const k = c.start ?? 0;
  let pts = [...LAP.slice(k), ...LAP.slice(0, k)].map(place);
  if (c.reverse) pts = pts.reverse();
  const ents = c.lines
    ? pts.map((p, i) => new LineEntity({ ...p }, { ...pts[(i + 1) % pts.length] }))
    : [new PolylineEntity(pts, true)];
  for (const e of ents) doc.add(e);
  const op = buildOp(
    doc,
    { name: "Cutout", kind: "profile-outside", depth: "through", toolDiameter: D },
    ents.map((e) => e.id),
  )!;
  if (c.tabs) op.tabs = { ...op.tabs!, strategy: "count", count: c.tabs };
  return { doc, op, back };
}

const floorOf = (doc: CADDocument, op: CAMOperation) =>
  planTabs(op.tabs, op.depth, doc.stockThickness).floorZ;

const posted = (doc: CADDocument, op: CAMOperation): Seg[] =>
  bridges(programMoves(doc, generateGCode([op], doc, { postProcessor: "grbl" })), floorOf(doc, op));

function previewed(doc: CADDocument, op: CAMOperation): Seg[] {
  const rec: RasterEventSpec[] = [];
  rasterizeStock([op], doc, rec);
  const sweeps = rec
    .filter((s): s is Extract<RasterEventSpec, { kind: "sweep" }> => s.kind === "sweep")
    .map((s) => ({ a: { x: s.x0, y: s.y0 }, b: { x: s.x1, y: s.y1 }, z: s.tip - doc.stockThickness }));
  return bridges(sweeps, floorOf(doc, op));
}

/** None of what the tabs leave standing is in the slot or at its mouth. */
function expectOutOfSlot(tabs: Seg[], back: (p: Vec2) => Vec2, atLeast: number): void {
  expect(tabs.length).toBeGreaterThanOrEqual(atLeast);
  for (const t of tabs)
    for (const p of [back(t.a), back(t.b)]) {
      const inSlot = p.x > SLOT.x0 - D && p.x < SLOT.x1 + D && p.y > SLOT.y0 - D;
      expect(inSlot, `tab end at ${p.x.toFixed(1)}, ${p.y.toFixed(1)}`).toBe(false);
    }
}

describe("a cross-lap slot", () => {
  for (const lines of [false, true]) {
    const what = lines ? "drawn as separate lines" : "one outline";
    for (const n of [2, 3, 4, 5, 6, 8])
      it(`${what}, ${n} tabs: none in the slot`, () => {
        const { doc, op, back } = lapDoc({ lines, tabs: n });
        expectOutOfSlot(posted(doc, op), back, n);
      });

    it(`${what}: the toolpath's own spacing, any way round and turned`, () => {
      for (const c of [{}, { turn: Math.PI / 2 }, { turn: 0.5 }, { start: 3 }, { start: 5, reverse: true }]) {
        const { doc, op, back } = lapDoc({ ...c, lines });
        expectOutOfSlot(posted(doc, op), back, 4);
      }
    });

    it(`${what}: the 3-D preview shows the tabs where the program leaves them`, () => {
      const { doc, op, back } = lapDoc({ lines });
      const key = (s: Seg) => [(s.a.x + s.b.x) / 2, (s.a.y + s.b.y) / 2].map((v) => v.toFixed(1)).join(",");
      const shown = previewed(doc, op);
      expectOutOfSlot(shown, back, 4);
      expect(shown.map(key).sort()).toEqual(posted(doc, op).map(key).sort());
    });
  }
});

const poly = (...xy: [number, number][]): Vec2[] => xy.map(([x, y]) => ({ x, y }));

/** An egg-crate divider: `n` slots 12 wide and 30 deep down from the top edge, `pitch` apart. */
function divider(n: number, pitch: number): Vec2[] {
  const w = pitch * (n + 1);
  const pts: [number, number][] = [[0, 0], [w, 0], [w, 60]];
  for (let i = n; i >= 1; i--) {
    const x = i * pitch;
    pts.push([x + 6, 60], [x + 6, 30], [x - 6, 30], [x - 6, 60]);
  }
  pts.push([0, 60]);
  return poly(...pts);
}

describe("what counts as an edge slot", () => {
  it("a slot in an edge: one strip, down its middle, from the mouth to the floor", () => {
    const [s, ...more] = edgeSlots(poly(...LAP), T);
    expect(more).toEqual([]);
    expect(s.a).toEqual({ x: 150, y: 200 });
    expect(s.b).toEqual({ x: 150, y: 100 });
    expect(s.reach).toBeCloseTo(9.05, 9);
  });

  it("the same slot drawn the other way round, started anywhere, or with a point halfway down a wall", () => {
    const pts = poly(...LAP);
    for (let k = 0; k < pts.length; k++) {
      const from = [...pts.slice(k), ...pts.slice(0, k)];
      expect(edgeSlots(from, T), `started at ${k}`).toEqual(edgeSlots(pts, T));
      expect(edgeSlots([...from].reverse(), T), `reversed at ${k}`).toHaveLength(1);
    }
    const extra = [...pts.slice(0, 4), { x: SLOT.x1, y: 150 }, ...pts.slice(4)];
    expect(edgeSlots(extra, T)).toEqual(edgeSlots(pts, T));
  });

  it("every slot of a divider", () => {
    expect(edgeSlots(divider(5, 60), 12)).toHaveLength(5);
  });

  it("not slots: a rectangle, a tenon, an L, a wide gap between two legs, a shallow nick", () => {
    expect(edgeSlots(poly([0, 0], [200, 0], [200, 100], [0, 100]), 12)).toEqual([]);
    // A tongue sticking OUT has the same three edges, turned the other way.
    const tenon = poly([0, 0], [200, 0], [200, 100], [106, 100], [106, 150], [94, 150], [94, 100], [0, 100]);
    expect(edgeSlots(tenon, 12)).toEqual([]);
    expect(edgeSlots(poly([0, 0], [200, 0], [200, 50], [80, 50], [80, 100], [0, 100]), 12)).toEqual([]);
    const legs = poly([0, 0], [200, 0], [200, 100], [130, 100], [130, 40], [70, 40], [70, 100], [0, 100]);
    expect(edgeSlots(legs, 12)).toEqual([]);
    const nick = poly([0, 0], [200, 0], [200, 100], [106, 100], [106, 97], [94, 97], [94, 100], [0, 100]);
    expect(edgeSlots(nick, 12)).toEqual([]);
  });

  it("the slots of a drawn finger joint stay the comb's", () => {
    const panel = poly(
      [0, 0], [200, 0], [200, 20], [188, 20], [188, 36], [200, 36],
      [200, 60], [188, 60], [188, 76], [200, 76], [200, 100], [0, 100],
    );
    expect(edgeSlots(panel, 12), "control: they are slots too").toHaveLength(2);
    expect(outlineKeepOut(panel, 12)).toHaveLength(1);
  });
});

describe("a part with little edge clear of its slots", () => {
  it("still gets its tabs, on anything but a slot", () => {
    // Slots 24 apart leave 12 between them on top: no room there for a tab
    // clear of both, and the bottom edge has all of it.
    const doc = new CADDocument({ width: 400, height: 300 });
    doc.stockThickness = 12;
    const at = divider(6, 24).map((p) => ({ x: p.x + 100, y: p.y + 100 }));
    const e = new PolylineEntity(at, true);
    doc.add(e);
    const op = buildOp(
      doc,
      { name: "Cutout", kind: "profile-outside", depth: "through", toolDiameter: 6 },
      [e.id],
    )!;
    const tabs = posted(doc, op);
    expect(tabs.length).toBeGreaterThanOrEqual(3);
    for (const t of tabs)
      for (const p of [t.a, t.b]) {
        const x = p.x - 100;
        const y = p.y - 100;
        const i = Math.round(x / 24);
        const inSlot = i >= 1 && i <= 6 && Math.abs(x - i * 24) < 6 && y > 24;
        expect(inSlot, `tab end at ${x.toFixed(1)}, ${y.toFixed(1)}`).toBe(false);
      }
  });
});
