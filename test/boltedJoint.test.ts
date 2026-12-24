/**
 * Bolted Joint: do the two boards go together, does the bolt reach its nut and the
 * nut sit where it can't turn, and does it come off the machine that way
 * (benchmark job 12)?
 *
 * The base lies on a table and the upright stands on it. The bolt and the nut are
 * put in from what they are (a head under the base, a length, a hexagon), not from
 * where the generator drew their slot.
 */
import { describe, expect, test } from "vitest";
import { generateGCode } from "../src/cam/gcode";
import { nutSlots, outlineKeepOut } from "../src/cam/jointTabs";
import { buildLintContext, lintGCode } from "../src/cam/lint";
import { planTabs } from "../src/cam/tabs";
import type { ToolDef } from "../src/cam/types";
import type { Vec2 } from "../src/core/vec2";
import { boltedJoint } from "../src/generators/boltedJoint";
import { SCREWS } from "../src/generators/hardware";
import { regenerateFeature, runGenerator } from "../src/generators/index";
import { Sketch } from "../src/generators/sketch";
import { CADDocument } from "../src/model/document";
import { CircleEntity, type PolylineEntity } from "../src/model/entities";
import {
  clashes,
  describeClashes,
  type FlatPart,
  fill,
  keyedOutline,
  local,
  minCorner,
  neg,
  type PlacedPart,
  placed,
  solidAt,
  v3,
  worldBounds,
  X,
  Y,
  Z,
} from "./helpers/assemblyFit";
import { bridges, programMoves } from "./helpers/tabBridges";

function build(params: Record<string, number> = {}) {
  const s = new Sketch({ params });
  boltedJoint.build(s);
  const value = (n: string) => s.params.find((p) => p.name === n)!.value;
  return { s, value, notes: s.noteMessages.map((n) => n.key) };
}

/** The upright standing on the base, held `lifted` above where it ends up. */
function assemble(params: Record<string, number>, lifted = 0) {
  const { s, value } = build(params);
  const t = value("thickness");
  const holesOf = (kind: string) => s.entityKeys.filter((k) => k?.startsWith(kind)) as string[];
  const baseOutline = keyedOutline(s, "base");
  const at = minCorner(baseOutline);
  const base: FlatPart = {
    name: "base",
    outline: local(baseOutline, at),
    holes: [...holesOf("slot-"), ...holesOf("bolt-")].map((k) => local(keyedOutline(s, k), at)),
    pockets: [],
    thickness: t,
  };
  const o = keyedOutline(s, "upright");
  const upright: FlatPart = { name: "upright", outline: local(o, minCorner(o)), holes: [], pockets: [], thickness: t };
  const x = value("fromEnd");
  const parts: PlacedPart[] = [
    placed(base, { origin: v3(0, 0, t), u: X, v: Y, w: neg(Z) }),
    placed(upright, { origin: v3(x + t, 0, lifted), u: Y, v: Z, w: neg(X) }),
  ];
  const n = value("boltCount");
  // Between the tabs: the odd ones of the equal cells the width is split into.
  const cell = value("width") / (2 * n + 1);
  const bolts = Array.from({ length: n }, (_, i) => ({ x: x + t / 2, y: cell * (2 * i + 1.5) }));
  return { s, value, parts, t, bolts };
}

/** A nut `across` wide, its corners at the board's two faces: is (dx, dy) in it? */
const inNut = (across: number, dx: number, dy: number): boolean =>
  [90, 30, -30].every((deg) => {
    const a = (deg * Math.PI) / 180;
    return Math.abs(dx * Math.cos(a) + dy * Math.sin(a)) < across / 2 - 1e-6;
  });

const CASES: Record<string, number>[] = [
  {},
  // Job 12: a bracket in 12 mm ply, M5 x 30.
  { width: 100, height: 80, length: 80, thickness: 12, screw: 5, boltLength: 30, jointClearance: 0.1 },
  { width: 160, height: 120, length: 90, thickness: 18, boltCount: 2, fromEnd: 40, jointClearance: 0.2 },
  { width: 60, thickness: 6, screw: 3 },
  { width: 240, thickness: 18, screw: 8, boltCount: 3, height: 140 },
];

describe("the boards go together", () => {
  test.each(CASES)("no wood is claimed twice, and the tabs fill their slots: %o", (params) => {
    const { s, value, parts, t } = assemble(params);
    expect(s.entityKeys.filter((k) => k?.startsWith("slot-"))).toHaveLength(value("boltCount") + 1);
    const cs = clashes(parts, 1);
    expect(cs, describeClashes(cs)).toEqual([]);
    const boxes = parts.map(worldBounds);
    // The tabs end flush with the underside of the base, and the whole is as high as asked.
    expect(Math.min(...boxes.map((b) => b.min.z))).toBeCloseTo(0, 6);
    expect(Math.max(...boxes.map((b) => b.max.z))).toBeCloseTo(value("height"), 6);
    if (value("jointClearance") === 0) {
      const [x, tab] = [value("fromEnd"), value("tabWidth")];
      const mid = value("width") / (2 * value("boltCount") + 1) / 2;
      const f = fill(parts, { min: v3(x, mid - tab / 2, 0), max: v3(x + t, mid + tab / 2, t) }, 0.5);
      expect(f.empty, `gap at ${JSON.stringify(f.firstEmpty)}`).toBe(0);
    }
  });

  test("the grain runs up the upright and along the base, so no tab has it crosswise", () => {
    for (const params of [{}, { width: 60 }, { width: 80 }, { width: 50, height: 60, length: 40 }] as Record<string, number>[]) {
      const { s } = build(params);
      for (const [key, along] of [["upright", "y"], ["base", "x"]] as const) {
        const e = s.entities[s.entityKeys.indexOf(key)] as PolylineEntity;
        const b = e.bounds();
        const [w, h] = [b.max.x - b.min.x, b.max.y - b.min.y];
        // "length" is along the longer side, and X on a square part.
        const runs = (h > w + 1e-3 ? "y" : "x") === along ? "length" : "width";
        expect(e.grain, `${key} ${JSON.stringify(params)}`).toBe(runs);
      }
    }
  });

  test("the upright goes straight down into the base", () => {
    for (let z = 0; z <= 20; z += 4) {
      const cs = clashes(assemble(CASES[2], z).parts, 1);
      expect(cs, `held ${z} up:\n${describeClashes(cs)}`).toEqual([]);
    }
    // Control: moved along by half a tab, it does not.
    const { parts } = assemble(CASES[2]);
    const off = { ...parts[1], frame: { ...parts[1].frame, origin: v3(58, 9, 0) } };
    expect(clashes([parts[0], off], 1).length).toBeGreaterThan(0);
  });
});

describe("the bolt and its nut", () => {
  test.each(CASES)("the bolt goes in, reaches through the nut, and the nut has its seat: %o", (params) => {
    const { value, parts, t, bolts } = assemble(params);
    const screw = SCREWS.find((k) => k.value === value("screw"))!;
    const length = value("boltLength");
    const [across, thick] = [screw.nut, screw.nutThickness];
    // The wood the nut is pulled against: straight up its flat sides, where it can't turn away.
    for (const b of bolts) {
      const wood = (dx: number, dy: number, z: number) =>
        parts.some((p) => solidAt(p, v3(b.x + dx, b.y + dy, z)));
      // The seat, found the way a nut finds it: the first height its flats have air.
      const flat = across / 2 - 0.05;
      let seat = t + 0.01;
      while (wood(0, flat, seat) && seat < length) seat += 0.01;
      expect(wood(0, -flat, seat - 0.02), "wood under the nut, one side").toBe(true);
      expect(wood(0, flat, seat - 0.02), "wood under the nut, the other").toBe(true);
      expect(seat - t, "wood between the nut and the base").toBeGreaterThanOrEqual(screw.value);
      expect(length - (seat + thick), "bolt past the nut").toBeGreaterThanOrEqual(1);

      const r = screw.value / 2 - 0.01;
      for (let z = 0.05; z <= length; z += 0.5)
        for (const [dx, dy] of [[r, 0], [-r, 0], [0, r], [0, -r]])
          expect(wood(dx, dy, z), `side of the bolt at ${dx}, ${dy}, ${z}`).toBe(false);
      for (let dx = -across; dx <= across; dx += 0.5)
        for (let dy = -across; dy <= across; dy += 0.5) {
          // The shank, up from its head under the base.
          if (Math.hypot(dx, dy) < screw.value / 2)
            for (let z = 0.05; z <= length; z += 0.5) expect(wood(dx, dy, z), `bolt at ${dx}, ${dy}, ${z}`).toBe(false);
          if (inNut(across, dx, dy))
            for (let z = seat + 0.02; z < seat + thick; z += 0.4)
              expect(wood(dx, dy, z), `nut at ${dx}, ${dy}, ${z}`).toBe(false);
        }
      // It can't turn: the slot is narrower than the nut from corner to corner.
      const corner = across / Math.sqrt(3) - 0.05;
      expect(wood(0, corner, seat + thick / 2) && wood(0, -corner, seat + thick / 2)).toBe(true);
    }
  });

  test("a longer bolt puts the nut further up, by as much", () => {
    const seat = (boltLength: number) => {
      const { s } = build({ boltLength });
      return nutSlots(keyedOutline(s, "upright"), 12)[0].b.y;
    };
    expect(seat(40) - seat(30)).toBeCloseTo(10, 9);
  });

  test("every screw starts with a bolt that is sold and long enough", () => {
    for (const { value: screw } of SCREWS)
      for (const thickness of [3, 6, 12, 18]) {
        const { value, notes } = build({ screw, thickness, width: 200, height: 200, length: 200 });
        expect(notes, `M${screw} in ${thickness}`).toEqual(["nutSlot"]);
        expect(value("boltLength") % 5 === 0 || value("boltLength") < 20).toBe(true);
      }
  });
});

describe("sizes that do not work", () => {
  test("a bolt that leaves the nut little wood is said, with one that is long enough", () => {
    const { s, notes } = build({ boltLength: 20 });
    expect(notes).toContain("boltShort");
    expect(s.noteMessages[0].params).toEqual({ need: "25.00 mm" });
    expect(build({ boltLength: 25 }).notes).toEqual(["nutSlot"]);
  });

  test.each([
    [{ boltLength: 12 }, "a bolt that does not reach"],
    [{ boltLength: 90 }, "a bolt longer than the upright is high"],
    [{ width: 30, boltCount: 4 }, "more bolts than there is width for"],
  ] as [Record<string, number>, string][])("%o: %s leaves two plain boards, and says so", (params) => {
    const { s, notes } = build(params);
    expect(notes).toContain("jointNoRoom");
    expect(notes).not.toContain("nutSlot");
    expect(s.entityKeys).toEqual(["upright", "base"]);
    for (const e of s.entities) expect((e as PolylineEntity).points).toHaveLength(4);
    expect(s.opSuggestions).toHaveLength(1);
  });

  test("slots close to the end of the base are said, with the wood that is left", () => {
    const { s } = build({ fromEnd: 4 });
    expect(s.noteMessages.find((n) => n.key === "jointEndWall")?.params).toEqual({ wall: "4.00 mm" });
    expect(build().notes).not.toContain("jointEndWall");
  });
});

function sheet(kind: "mill" | "laser", thickness: number): CADDocument {
  const doc = new CADDocument({ width: 700, height: 500 }, "mm");
  doc.machineKind = kind;
  doc.stockRect = { x: 30, y: 40, width: 600, height: 400 };
  doc.stockThickness = thickness;
  return doc;
}

const lint = (doc: CADDocument) =>
  lintGCode(generateGCode(doc.operations, doc), buildLintContext(doc)).map((f) => f.message);

const bit = (diameter: number): ToolDef => ({
  id: String(diameter),
  name: String(diameter),
  toolType: "end-mill",
  diameter,
  feedrate: 1000,
  plungeRate: 300,
  spindleSpeed: 18000,
  safeZ: 5,
});

describe("cut out", () => {
  test.each([CASES[1], CASES[2]])("on a router: the outline last, tabs off the joint, room for the nut's corners (%o)", (params) => {
    const doc = sheet("mill", params.thickness);
    const { group, fits } = runGenerator(doc, boltedJoint, params, { createOps: true, library: [bit(6.35), bit(4.95), bit(3)] });
    expect(fits).toBe(true);
    expect(doc.operations.map((o) => [o.type, (o as { side?: string }).side, o.diameter])).toEqual([
      ["profile", "inside", 3],
      ["profile", "inside", 3],
      ["profile", "outside", 3],
    ]);
    // The 4.95 goes in the bolt hole, but not in the nut's slot.
    expect(doc.operations.slice(1).map((o) => o.cornerStyle)).toEqual(["dogbone", "dogbone"]);
    expect(lint(doc)).toEqual([]);

    const op = doc.operations[2];
    const upright = doc.entities.find((e) => e.id === group.entityIds[0]) as PolylineEntity;
    const box = upright.bounds();
    const moves = programMoves(doc, generateGCode([op], doc, { postProcessor: "grbl" }));
    const tabs = bridges(moves, planTabs(op.tabs, op.depth, doc.stockThickness).floorZ);
    const mine = tabs.filter((s) => s.a.x < box.max.x + 3);
    expect(mine.length).toBeGreaterThanOrEqual(3);
    expect(tabs.length, "control: the base has its own").toBeGreaterThan(mine.length);
    for (const s of mine) for (const p of [s.a, s.b]) expect(p.y).toBeGreaterThan(box.min.y + params.thickness);

    // Where the bit has been, at full depth: every corner of the nut's seat.
    const deep = moves.filter((m) => m.z <= -params.thickness + 1e-6);
    const reached = (p: Vec2) =>
      deep.some((m) => {
        const [dx, dy] = [m.b.x - m.a.x, m.b.y - m.a.y];
        const l2 = dx * dx + dy * dy;
        const k = l2 > 0 ? Math.max(0, Math.min(1, ((p.x - m.a.x) * dx + (p.y - m.a.y) * dy) / l2)) : 0;
        return Math.hypot(p.x - m.a.x - k * dx, p.y - m.a.y - k * dy) <= op.diameter / 2 + 0.02;
      });
    const wide = 8 + (params.jointClearance ?? 0);
    const seats = upright.points.filter((p, i, all) => {
      const q = all[(i + 1) % all.length];
      return Math.abs(p.x - q.x) < 1e-6 && Math.abs(Math.abs(p.y - q.y) - 4.7 - params.jointClearance) < 1e-6;
    });
    expect(seats, "two sides of a nut's seat for each bolt").toHaveLength(2 * (params.boltCount ?? 1));
    for (const p of seats) {
      expect(reached(p), `corner of the nut at ${p.x}, ${p.y}`).toBe(true);
      expect([p.x - wide, p.x + wide].some((x) => seats.some((q) => Math.abs(q.x - x) < 1e-6))).toBe(true);
    }
    expect(reached({ x: box.min.x + 40, y: box.max.y - 20 }), "control: the board itself is not cut").toBe(false);
  });

  test("on a laser: M3 in thin ply, the kerf, no dog-bones and no tabs in the joint", () => {
    const doc = sheet("laser", 6);
    runGenerator(doc, boltedJoint, { thickness: 6, screw: 3, width: 60 }, { createOps: true, kerfWidth: 0.15 });
    expect(doc.operations).toHaveLength(3);
    for (const o of doc.operations) {
      expect(o).toMatchObject({ type: "profile", kerfWidth: 0.15 });
      expect(o.cornerStyle ?? "none").toBe("none");
    }
    expect(lint(doc)).toEqual([]);
  });

  test("one more bolt on Edit: its hole and slot are cut with the others", () => {
    const doc = sheet("mill", 12);
    const { feature } = runGenerator(doc, boltedJoint, { width: 160 }, { createOps: true });
    regenerateFeature(doc, feature.id, { boltCount: 2 });
    const kind = (id: string) => doc.entities.find((e) => e.id === id);
    const [holes, slots, outlines] = doc.operations.map((o) => o.entityIds.map(kind));
    expect(holes).toHaveLength(2);
    expect(holes.every((e) => e instanceof CircleEntity)).toBe(true);
    expect(slots).toHaveLength(3);
    expect(outlines).toHaveLength(2);
    expect(lint(doc)).toEqual([]);
  });
});

describe("a nut's slot, read from an outline", () => {
  const upright = (params: Record<string, number> = {}): Vec2[] =>
    keyedOutline(build(params).s, "upright").map((p) => ({ x: p.x, y: p.y }));
  const turned = (pts: Vec2[], a: number, flip = 1): Vec2[] =>
    pts.map((p) => ({
      x: 50 + flip * p.x * Math.cos(a) - p.y * Math.sin(a),
      y: 20 + flip * p.x * Math.sin(a) + p.y * Math.cos(a),
    }));

  test("the slot and the edge it is in, wherever the outline starts and whichever way it runs", () => {
    const pts = upright();
    const [slot, edge] = nutSlots(pts, 12);
    expect(slot).toMatchObject({ a: { x: 50, y: 12 }, b: { x: 50, y: 32 }, reach: 4, slot: true });
    expect(edge.reach).toBeCloseTo(6, 9);
    expect([edge.a.y, edge.b.y]).toEqual([6, 6]);
    expect([edge.a.x, edge.b.x].sort((p, q) => p - q)).toEqual([0, 100]);
    for (let k = 0; k < pts.length; k++) {
      const from = [...pts.slice(k), ...pts.slice(0, k)];
      expect(nutSlots(from, 12), `started at ${k}`).toHaveLength(2);
      expect(nutSlots([...from].reverse(), 12), `reversed at ${k}`).toHaveLength(2);
    }
    for (const a of [Math.PI / 2, Math.PI / 6, -2])
      for (const flip of [1, -1]) expect(nutSlots(turned(pts, a, flip), 12), `${a} ${flip}`).toHaveLength(2);
    expect(nutSlots(upright({ width: 160, boltCount: 2 }), 12)).toHaveLength(4);
  });

  test("an outline drawn as separate lines has them too", () => {
    expect(outlineKeepOut(upright(), 12)).toEqual(expect.arrayContaining(nutSlots(upright(), 12)));
  });

  test("not one: a T of wood, an arm out of square, a slot wider than any nut, a plain board", () => {
    const pts = upright();
    for (const x of [46, 54]) {
      const i = pts.findIndex((p) => p.x === x);
      expect(i, "control: a corner of the nut's seat").toBeGreaterThan(0);
      for (const j of [i, i + 1]) {
        const bent = pts.map((p, k) => (k === j ? { x: p.x, y: p.y + 1 } : p));
        expect(nutSlots(bent, 12), `corner ${j}`).toEqual([]);
      }
    }
    // The same corners with the wood on the other side of them.
    const plug = pts.slice(5, 17);
    expect(plug[0].y, "control: from the slot's mouth").toBe(12);
    expect(plug[11].y, "control: to its mouth").toBe(12);
    const tee = [...plug, { x: 90, y: 12 }, { x: 90, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 12 }];
    expect(nutSlots(tee, 12)).toEqual([]);
    expect(nutSlots(pts.map((p) => ({ x: p.x * 4, y: p.y * 4 })), 48)).toEqual([]);
    expect(nutSlots([{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 50 }, { x: 0, y: 50 }], 12)).toEqual([]);
  });

  test("a slot at the bottom of a deep notch: only the slot is kept clear, not the legs beside it", () => {
    const pts = upright().map((p) => (p.y === 0 ? { x: p.x, y: -40 } : p));
    expect(nutSlots(pts, 12)).toHaveLength(1);
  });
});
