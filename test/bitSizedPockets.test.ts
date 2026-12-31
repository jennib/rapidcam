/**
 * Holes and slots about as wide as the bit.
 *
 * With next to no room, everything a pocket does is measured in microns, and rounding
 * used to hide it: the area left for the bit was there or not by chance. Rounding finer
 * brought it out. A hole a hair wider than the bit was a program of 100,000 lines, all at
 * one spot; a slot lost the corner reliefs it was asked for; and the program, the preview
 * and the warning each had an idea of their own about what would be cut.
 */
import { describe, expect, it } from "vitest";
import { pocketParts, slotMoves } from "../src/cam/clearing";
import { generateGCode } from "../src/cam/gcode";
import { checkOpMachinability, regionReach } from "../src/cam/machinability";
import { refsFromSeeds } from "../src/cam/regions";
import { rasterizeStock } from "../src/cam/stockRasterizer";
import { type CAMOperation, DEFAULTS } from "../src/cam/types";
import { distToSegment } from "../src/core/geom";
import type { Vec2 } from "../src/core/vec2";
import { CADDocument } from "../src/model/document";
import { CircleEntity, type Entity, PolylineEntity } from "../src/model/entities";

/** What the bit cuts along in the parts of a pocket that are its own width. */
const slotsOf = (outer: Vec2[], holes: Vec2[][], toolR: number) => slotMoves(pocketParts(outer, holes, toolR).slots);

const D = 6.35;

/** A w × h rectangle turned by `a`, at an odd place: on whole hundredths rounding hides. */
const box = (w: number, h: number, a = 0, x = 24.3377, y = 21.9131): Vec2[] =>
  [
    [0, 0],
    [w, 0],
    [w, h],
    [0, h],
  ].map(([u, v]) => ({
    x: x + u * Math.cos(a) - v * Math.sin(a),
    y: y + u * Math.sin(a) + v * Math.cos(a),
  }));

const ring = (d: number, sides = 64): Vec2[] =>
  Array.from({ length: sides }, (_, i) => {
    const a = (2 * Math.PI * i) / sides;
    return { x: 30.0013 + (d / 2) * Math.cos(a), y: 30.0007 + (d / 2) * Math.sin(a) };
  });

const pocket = (over: Partial<CAMOperation> = {}): CAMOperation => ({
  ...(DEFAULTS as unknown as CAMOperation),
  id: "op",
  name: "Cut",
  type: "pocket",
  toolType: "end-mill",
  diameter: D,
  depth: -2,
  stepdown: 2,
  stepover: 0.4,
  ...over,
});

function program(shape: Vec2[] | Entity, over: Partial<CAMOperation> = {}) {
  const doc = new CADDocument({ width: 90, height: 90 }, "mm");
  doc.stockThickness = 12;
  const e = doc.add(Array.isArray(shape) ? new PolylineEntity(shape, true) : shape);
  const op = pocket({ entityIds: [e.id], ...over });
  return { doc, op, code: generateGCode([op], doc) as string };
}

/** The bit's moves while it is in the wood. */
function cuts(code: string): { a: Vec2; b: Vec2; z0: number; z: number }[] {
  const out: { a: Vec2; b: Vec2; z0: number; z: number }[] = [];
  let [x, y, z] = [0, 0, 9];
  for (const line of code.split("\n")) {
    const word = (c: string) => new RegExp(`^G[0-3]\\b.*${c}(-?[\\d.]+)`).exec(line)?.[1];
    const to = { x: Number(word("X") ?? x), y: Number(word("Y") ?? y) };
    const nz = Number(word("Z") ?? z);
    if (/^G[1-3]\b/.test(line)) out.push({ a: { x, y }, b: to, z0: z, z: nz });
    [x, y, z] = [to.x, to.y, nz];
  }
  return out;
}
const lines = (code: string) => code.split("\n").length;

describe("going in", () => {
  // Spiralling round a loop a few microns long takes thousands of laps to lose 2 mm at
  // the angle asked for, all of it at cutting feed and at one spot.
  it.each([
    ["a hole a hair wider than the bit", ring(D + 0.02), {}],
    ["the same as an inside profile", ring(D + 0.02), { type: "profile", side: "inside" }],
    ["a square hole a hair wider", box(D + 0.008, D + 0.008), {}],
    ["a round one", new CircleEntity({ x: 30, y: 30 }, (D + 0.006) / 2), {}],
    [
      "a round one as an inside profile",
      new CircleEntity({ x: 30, y: 30 }, (D + 0.006) / 2),
      { type: "profile", side: "inside" },
    ],
  ] as [string, Vec2[] | Entity, Partial<CAMOperation>][])("%s: straight down, no faster than a plunge", (_, shape, over) => {
    const { code, op } = program(shape, over);
    const down = cuts(code).filter((c) => c.z < c.z0 && c.z < 0);
    expect(down).toHaveLength(1);
    expect(down[0].b).toEqual(down[0].a);
    expect(Number(/^G1 Z-2 F([\d.]+)/m.exec(code)?.[1])).toBeLessThanOrEqual(op.plungeRate);
    expect(lines(code)).toBeLessThan(200);
  });

  // What is left in the middle after the last whole step is a speck when the pocket is a
  // whole number of steps across, and the bit went in by spiralling round it.
  it.each([1, 2, 3, 4, 5])("a square pocket %i whole steps across is not cut round a speck", (steps) => {
    for (const hair of [-0.004, 0.0002, 0.001, 0.004]) {
      const w = D + 2 * 0.4 * D * steps + hair;
      const { code, doc, op } = program(box(w, w, 0, 20.3377, 17.9131));
      expect(lines(code)).toBeLessThan(120);
      // It goes in on the ring outside that, where there is room to come down at an angle.
      const down = cuts(code).filter((c) => c.z < c.z0 && c.z < 0);
      expect(down.length).toBeGreaterThan(0);
      for (const { a, b } of down) expect(Math.hypot(b.x - a.x, b.y - a.y)).toBeGreaterThan(1);
      // Control: nothing is left standing in the middle for it.
      const hm = rasterizeStock([op], doc);
      const cell = hm.stockW / (hm.gridW - 1);
      for (let u = 4; u < w - 4; u += 0.5)
        for (let v = 4; v < w - 4; v += 0.5) {
          const at = Math.round((17.9131 + v) / cell) * hm.gridW + Math.round((20.3377 + u) / cell);
          expect(hm.data[at]).toBeCloseTo(hm.stockT - 2, 5);
        }
    }
  });

  it("a slot the bit's own width is ramped into along its length", () => {
    // Its first move was across the sliver, not along the slot, so there was no room to ramp.
    for (const [w, a] of [[D, 0], [D + 0.006, 0.7], [D - 0.006, 2.1]]) {
      const down = cuts(program(box(40, w, a, 45, 30)).code).filter((c) => c.z < c.z0 && c.z < 0);
      expect(down.length).toBeGreaterThan(0);
      for (const { a: p, b } of down) expect(Math.hypot(b.x - p.x, b.y - p.y)).toBeGreaterThan(3);
    }
  });
});

describe("a slot the bit's own width", () => {
  const L = 50;
  /** Along the slot and across it, from its middle. */
  const inSlot = (p: Vec2, o: Vec2[], a: number, w: number) => {
    const d = { x: p.x - o[0].x, y: p.y - o[0].y };
    return {
      u: d.x * Math.cos(a) + d.y * Math.sin(a) - L / 2,
      v: -d.x * Math.sin(a) + d.y * Math.cos(a) - w / 2,
    };
  };

  it("runs down the middle, from a radius off one end to a radius off the other", () => {
    for (const bit of [D, 3.175])
      for (const extra of [-0.01, -0.004, 0, 0.0007, 0.004, 0.01])
        for (let i = 0; i < 25; i++) {
          const [a, w] = [i * 0.1277, bit + extra];
          const outline = box(L, w, a, 60 + i * 1.2347, 30 + i * 0.7773);
          const moves = slotsOf(outline, [], bit / 2);
          expect(moves).toHaveLength(1);
          const at = moves[0].loop.map((p) => inSlot(p, outline, a, w));
          for (const { v } of at) expect(Math.abs(v)).toBeLessThan(0.0005);
          const half = (L - bit) / 2;
          expect(Math.abs(Math.max(...at.map((p) => p.u)) - half)).toBeLessThan(0.006);
          expect(Math.abs(Math.min(...at.map((p) => p.u)) + half)).toBeLessThan(0.006);
        }
  });

  it("is within a hundredth of it either way, whatever the angle", () => {
    for (let i = 0; i < 60; i++) {
      const one = (extra: number) =>
        slotsOf(box(L, D + extra, i * 0.0777, 60 + i, 30 + i * 0.7773), [], D / 2).length;
      expect([one(-0.012), one(-0.01), one(0.01), one(0.012)]).toEqual([0, 1, 1, 0]);
    }
  });

  it.each(["dogbone", "tbone"] as const)("gets the %s it was asked for in all four corners", (cornerStyle) => {
    const a = 0.31;
    for (const extra of [-0.01, -0.004, 0, 0.004, 0.01]) {
      const w = D + extra;
      const outline = box(L, w, a, 22.3377, 25.9131);
      const { code, doc, op } = program(outline, { cornerStyle });
      const at = cuts(code).map((c) => inSlot(c.b, outline, a, w));
      for (const su of [-1, 1])
        for (const sv of [-1, 1]) {
          // A bit reaches a corner when its centre has been a radius from it, or nearer.
          const near = Math.min(...at.map((p) => Math.hypot(p.u - (su * L) / 2, p.v - (sv * w) / 2)));
          // In a slot narrower than the bit it is past the walls already, by as much.
          expect(Math.abs(near - D / 2)).toBeLessThan(0.001 + Math.max(0, -extra));
        }
      // Off the centre line only at the ends: nothing more is taken off the walls.
      for (const p of at.filter((q) => Math.abs(q.u) < (L - D) / 2 - 0.02))
        expect(Math.abs(p.v)).toBeLessThan(0.0015);
      // Control: without the reliefs the bit never gets to a corner.
      const plain = cuts(program(outline).code).map((c) => inSlot(c.b, outline, a, w));
      expect(Math.min(...plain.map((p) => Math.hypot(p.u - L / 2, p.v - w / 2)))).toBeGreaterThan(D / 2 + 0.9);
      // And the preview shows them.
      const removed = (o: CAMOperation) => {
        const hm = rasterizeStock([o], doc);
        return hm.data.reduce((n, z) => n + (z < hm.stockT - 1e-6 ? 1 : 0), 0);
      };
      expect(removed(op)).toBeGreaterThan(removed({ ...op, cornerStyle: undefined }) + 20);
    }
  });

  it("gets its finishing pass: once more at full depth", () => {
    for (const extra of [-0.005, 0, 0.005]) {
      const outline = box(L, D + extra, 0, 20.3377, 25.9131);
      const { code } = program(outline, { depth: -6, stepdown: 2, finishPass: true });
      const finish = code.slice(code.indexOf("; finishing pass"));
      expect(code).toMatch(/; finishing pass \(full-depth wall\) Z-6/);
      expect(cuts(finish).filter((c) => c.z === -6 && Math.abs(c.a.x - c.b.x) > L - D - 0.1).length).toBeGreaterThan(0);
    }
  });
});

describe("a groove the bit's own width that bends, branches or closes on itself", () => {
  type P = [number, number];
  /** What is drawn, islands after the outline, and the middle of each arm. */
  const shapes: Record<string, (w: number) => { rings: P[][]; arms: [P, P][] }> = {
    "an L": (w) => ({
      rings: [[[0, 0], [40, 0], [40, 30], [40 - w, 30], [40 - w, w], [0, w]]],
      arms: [[[w / 2, w / 2], [40 - w / 2, w / 2]], [[40 - w / 2, w / 2], [40 - w / 2, 30 - w / 2]]],
    }),
    "a T": (w) => ({
      rings: [[[0, 0], [40, 0], [40, w], [20 + w, w], [20 + w, 25], [20, 25], [20, w], [0, w]]],
      arms: [[[w / 2, w / 2], [40 - w / 2, w / 2]], [[20 + w / 2, w / 2], [20 + w / 2, 25 - w / 2]]],
    }),
    // The middle is an island. One side of the ring can be there when another has gone.
    "a square ring": (w) => {
      const [a, b, c] = [w / 2, 40 - w / 2, 30 - w / 2];
      return {
        rings: [
          [[0, 0], [40, 0], [40, 30], [0, 30]],
          [[w, w], [40 - w, w], [40 - w, 30 - w], [w, 30 - w]],
        ],
        arms: [[[a, a], [b, a]], [[b, a], [b, c]], [[b, c], [a, c]], [[a, c], [a, a]]],
      };
    },
  };
  it.each(Object.entries(shapes))("%s: all of it, and nothing else", (_, make) => {
    for (const extra of [-0.006, 0, 0.003, 0.008])
      for (let i = 0; i < 12; i++) {
        const a = i * 0.263;
        const at = ([u, v]: P): Vec2 => ({
          x: 60 + a + u * Math.cos(a) - v * Math.sin(a),
          y: 50 + a / 3 + u * Math.sin(a) + v * Math.cos(a),
        });
        const { rings, arms } = make(D + extra);
        const doc = new CADDocument({ width: 140, height: 120 }, "mm");
        const drawn = rings.map((r) => r.map(at));
        const ids = drawn.map((r) => doc.add(new PolylineEntity(r, true)).id);
        const op = pocket({ entityIds: [ids[0]], islandIds: ids.slice(1) });
        const run = cuts(generateGCode([op], doc) as string).filter((c) => c.z === -2);
        const along = (p: Vec2, q: Vec2) =>
          Array.from({ length: 41 }, (_, k) => ({ x: p.x + ((q.x - p.x) * k) / 40, y: p.y + ((q.y - p.y) * k) / 40 }));
        const walls = drawn.flatMap((r) => r.map((p, k): [Vec2, Vec2] => [p, r[(k + 1) % r.length]]));
        for (const p of run.flatMap((c) => along(c.a, c.b)))
          expect(Math.min(...walls.map(([q, r]) => distToSegment(p, q, r)))).toBeGreaterThan(D / 2 - 0.006);
        for (const p of arms.flatMap(([q, r]) => along(at(q), at(r))))
          expect(Math.min(...run.map((c) => distToSegment(p, c.a, c.b)))).toBeLessThan(0.006);
      }
  });

  it("warns of the part of a wedge that is too narrow", () => {
    // From 0.02 mm too narrow to an exact fit: the narrow half is refused, and says so.
    const wedge = (narrow: number): Vec2[] =>
      [[0, 0], [40, 0], [40, D + narrow], [0, D]].map(([u, v]) => ({ x: 20.3377 + u, y: 25.9131 + v }));
    const reach = (shape: Vec2[]) => {
      const { code, doc, op } = program(shape);
      const xs = cuts(code).filter((c) => c.z === -2).map((c) => c.b.x);
      return { to: Math.max(...xs) - 20.3377, warned: checkOpMachinability(doc, op).length > 0 };
    };
    const half = reach(wedge(-0.02));
    expect(half.to).toBeGreaterThan(15);
    expect(half.to).toBeLessThan(25);
    expect(half.warned).toBe(true);
    // Control: narrower by less than the tolerance is cut to the end, without a word.
    expect(reach(wedge(-0.006)).to).toBeCloseTo(40 - D / 2, 1);
    expect(reach(wedge(-0.006)).warned).toBe(false);
  });
});

describe("the program, the preview and the warning agree on whether it is cut", () => {
  const shapes: [string, (d: number, i: number) => Vec2[] | Entity][] = [
    ["a circle", (d) => new CircleEntity({ x: 30.0013, y: 30.0007 }, d / 2)],
    ["a hole of 64 sides", (d) => ring(d)],
    ["a square", (d, i) => box(d, d, i * 0.7)],
    ["a slot", (d, i) => box(20, d, i * 0.7)],
  ];
  const ways: [string, Partial<CAMOperation>, boolean?][] = [
    ["pocket in rings", {}],
    ["pocket in rows", { pocketStrategy: "raster" }],
    ["adaptive pocket", { pocketStrategy: "adaptive" }],
    ["pocket with a finish and reliefs", { finishPass: true, finishAllowance: 0.3, cornerStyle: "dogbone" }],
    ["pocket picked as an area", {}, true],
    ["inside profile", { type: "profile", side: "inside" }],
    ["inside profile with tabs", { type: "profile", side: "inside", tabs: { enabled: true, count: 2, width: 8, height: 1 } }],
  ];
  const run = (shape: Vec2[] | Entity, over: Partial<CAMOperation>, area?: boolean) => {
    const doc = new CADDocument({ width: 60, height: 60 }, "mm");
    doc.stockThickness = 12;
    const e = doc.add(Array.isArray(shape) ? new PolylineEntity(shape, true) : shape);
    const mid = Array.isArray(shape)
      ? { x: (shape[0].x + shape[shape.length / 2].x) / 2, y: (shape[0].y + shape[shape.length / 2].y) / 2 }
      : (shape as CircleEntity).center;
    const op = pocket({
      ...over,
      ...(area ? { entityIds: [], regions: refsFromSeeds(doc, [mid]) } : { entityIds: [e.id] }),
    });
    const hm = rasterizeStock([op], doc);
    return {
      program: cuts(generateGCode([op], doc) as string).some((c) => c.z < 0),
      preview: hm.data.some((z) => z < hm.stockT - 1e-6),
      warning: !checkOpMachinability(doc, op).some((f) => f.i18nKey === "unreachable-features-dead"),
    };
  };
  it.each(ways)("%s", (_, over, area) => {
    for (const [name, make] of shapes) {
      const cut: Record<string, boolean> = {};
      for (const extra of [-0.02, -0.012, -0.005, 0, 0.001, 0.002, 0.004, 0.005, 0.008, 0.012, 0.05])
        for (let i = 0; i < 3; i++) {
          const got = run(make(D + extra, i), over, area);
          expect([name, extra, got]).toEqual([
            name,
            extra,
            { program: got.program, preview: got.program, warning: got.program },
          ]);
          cut[extra] = got.program;
        }
      // Controls: too small is not cut, and with room it is.
      expect([name, cut[-0.02], cut[0.05]]).toEqual([name, false, true]);
      // A hole the bit's own size, round or square, is a drill's. A slot is not.
      if (over.type !== "profile") expect([name, cut[0]]).toEqual([name, name === "a slot"]);
    }
  });
});

describe("a slot at the limit of an exact fit", () => {
  // 0.01 mm either way over the whole width. At the limit itself the program cut the slot
  // and the warning said that nothing would be cut.
  it.each(["offset", "raster", "adaptive"] as const)("%s: what is cut is not called unreachable", (pocketStrategy) => {
    const extras = [-0.012, -0.011, -0.0105, -0.01, -0.0095, 0, 0.01, 0.0105, 0.012];
    const cut = Object.fromEntries(extras.map((extra) => [extra, new Set<boolean>()]));
    for (const extra of extras)
      for (const angle of [0, 0.37, 0.718, 1.25, 1.57, 2.48]) {
        const shape = box(25, D + extra, angle, 34.3377, 21.9131);
        const { doc, op, code } = program(shape, { pocketStrategy });
        const is = cuts(code).some((c) => c.z === -2);
        const hm = rasterizeStock([op], doc);
        expect([extra, angle, {
          preview: hm.data.some((z) => z < hm.stockT - 1e-6),
          warning: checkOpMachinability(doc, op).length === 0,
          picker: regionReach(shape, [], D) !== "dead",
        }]).toEqual([extra, angle, { preview: is, warning: is, picker: is }]);
        cut[extra].add(is);
      }
    // And at any angle alike.
    for (const extra of [-0.012, -0.011]) expect([extra, ...cut[extra]]).toEqual([extra, false]);
    for (const extra of [-0.01, -0.0095, 0, 0.01, 0.0105, 0.012]) expect([extra, ...cut[extra]]).toEqual([extra, true]);
    // At -0.0105, half a thousandth past the limit, rounding decides. Whichever it is, they agree.
  });
});

describe("a hole with next to no room for its finishing allowance or its tabs", () => {
  /** Arcs whose centre is written at their own start, or a thousandth from it. */
  const noSize = (code: string): string[] =>
    code.split("\n").filter((l) => {
      const word = (c: string): number => Number(new RegExp(`${c}(-?[\\d.]+)`).exec(l)?.[1] ?? 0);
      return /^G[23]\b/.test(l) && Math.hypot(word("I"), word("J")) < 0.0014;
    });
  const hole = (d: number, over: Partial<CAMOperation>) =>
    program(new CircleEntity({ x: 30, y: 40 }, d / 2), { type: "profile", side: "inside", ...over });
  const tabs = { enabled: true, count: 2, width: 8, height: 1 };

  it("is roughed to its wall when the allowance is all the room there is", () => {
    // 6.55 less 6.35 is twice 0.1, and what was left of it was a circle of no size.
    for (const [d, finishAllowance] of [[6.55, 0.1], [6.75, 0.2], [6.7504, 0.2], [6.7539, 0.2], [6.5, 0.2]]) {
      const { code } = hole(d, { finishPass: true, finishAllowance, depth: -6 });
      expect([d, noSize(code)]).toEqual([d, []]);
      expect(code).toContain("too narrow to leave the finishing allowance");
      const at = cuts(code);
      for (const depth of [-2, -4, -6]) {
        const lap = at.filter((c) => c.z === depth && c.z0 === depth);
        expect([d, depth, lap.length > 0]).toEqual([d, depth, true]);
        for (const { b } of lap) expect(Math.hypot(b.x - 30, b.y - 40)).toBeCloseTo((d - D) / 2, 2);
      }
    }
  });

  it("keeps its allowance as soon as there is a circle to rough round", () => {
    const { code } = hole(6.7545, { finishPass: true, finishAllowance: 0.2 });
    expect(noSize(code)).toEqual([]);
    expect(code).not.toContain("too narrow to leave the finishing allowance");
    const radii = cuts(code).filter((c) => c.z === -2).map((c) => Math.hypot(c.b.x - 30, c.b.y - 40));
    expect(Math.min(...radii)).toBeCloseTo(0.002, 3);
    expect(Math.max(...radii)).toBeCloseTo(0.202, 3);
  });

  it("never has an arc round its own start, whatever its shape", () => {
    for (const extra of [0, 0.002, 0.004, 0.006, 0.01, 0.02, 0.05])
      for (const over of [{}, { tabs, depth: -12 }, { type: "pocket", side: undefined }] as Partial<CAMOperation>[]) {
        const how = { type: "profile", side: "inside", ...over } as Partial<CAMOperation>;
        expect([extra, noSize(program(ring(D + extra), how).code)]).toEqual([extra, []]);
        expect([extra, noSize(hole(D + extra, over).code)]).toEqual([extra, []]);
      }
  });

  it("is cut as deep in the preview as in the program when it has tabs", () => {
    for (const d of [6.352, 6.354, 6.36, 6.4, 6.45, 7, 20]) {
      const { doc, op, code } = hole(d, { tabs, depth: -12 });
      const deepest = Math.min(0, ...cuts(code).map((c) => c.z));
      const hm = rasterizeStock([op], doc);
      expect([d, hm.data.reduce((m, z) => Math.min(m, z), 12)]).toEqual([d, 12 + deepest]);
      expect([d, deepest]).toEqual([d, d < 6.353 ? 0 : -12]);
      // The bit's centre goes where it goes without tabs.
      const reach = cuts(code).map((c) => Math.hypot(c.b.x - 30, c.b.y - 40));
      if (deepest < 0) expect(Math.max(...reach)).toBeCloseTo((d - D) / 2, 2);
    }
  });
});

describe("a hole the bit's own size is a drill's", () => {
  it("a square one at any angle", () => {
    // At an exact fit there is an area left for the bit or not by chance, about one time in ten.
    for (const pocketStrategy of ["offset", "raster", "adaptive"] as const)
      for (let i = 0; i < 60; i++) {
        const hole = box(D, D, i * 0.0523, 24.3377 + i * 0.1377, 21.9131 + i * 0.0773);
        expect([i, cuts(program(hole, { pocketStrategy }).code)]).toEqual([i, []]);
      }
  });

  it("a round one, until there is a circle to go round that a controller can draw", () => {
    const radii = (extra: number, over: Partial<CAMOperation> = {}) =>
      [...program(new CircleEntity({ x: 30, y: 30 }, (D + extra) / 2), over).code.matchAll(/^G2 .*I(-?[\d.]+)/gm)].map(
        (m) => Math.abs(Number(m[1])),
      );
    for (const over of [{}, { type: "profile", side: "inside" }] as Partial<CAMOperation>[]) {
      for (const extra of [0, 0.001, 0.002, 0.003]) expect([extra, radii(extra, over)]).toEqual([extra, []]);
      expect(Math.min(...radii(0.004, over))).toBe(0.002);
    }
  });
});

it("a slot too narrow for a row is still cut in rows, round its walls", () => {
  // Rows start half a step in from the wall. In a slot 0.01 to 0.3 mm wider than the bit
  // none fell inside it, and nothing at all was posted, without a word.
  for (const extra of [0.012, 0.05, 0.3]) {
    const outline = box(50, D + extra, 0, 20.3377, 25.9131);
    const at = cuts(program(outline, { pocketStrategy: "raster" }).code).filter((c) => c.z === -2);
    const ys = at.map((c) => c.b.y);
    expect(Math.min(...ys)).toBeCloseTo(25.9131 + D / 2, 2);
    expect(Math.max(...ys)).toBeCloseTo(25.9131 + D / 2 + extra, 2);
  }
});
