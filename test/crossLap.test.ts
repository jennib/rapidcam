/**
 * Cross-Lap Boards: do they go together, stand on the table, and come off the
 * machine with nothing left in a slot (benchmark job 9)?
 *
 * The boards are stood up from what the finished piece is (equal spaces, each
 * board on its bottom edge), not from the generator's own layout, and checked in
 * 3D (test/helpers/assemblyFit.ts).
 */
import { describe, expect, test } from "vitest";
import { generateGCode } from "../src/cam/gcode";
import { edgeSlots } from "../src/cam/jointTabs";
import { buildLintContext, lintGCode } from "../src/cam/lint";
import { planTabs } from "../src/cam/tabs";
import type { ToolDef } from "../src/cam/types";
import { crossLap } from "../src/generators/crossLap";
import { regenerateFeature, runGenerator } from "../src/generators/index";
import { Sketch } from "../src/generators/sketch";
import { CADDocument } from "../src/model/document";
import type { PolylineEntity } from "../src/model/entities";
import {
  clashes,
  describeClashes,
  fill,
  type FlatPart,
  keyedOutline,
  local,
  minCorner,
  neg,
  type PlacedPart,
  placed,
  v3,
  worldBounds,
  X,
  Y,
  Z,
} from "./helpers/assemblyFit";
import { bridges, programMoves } from "./helpers/tabBridges";

function build(params: Record<string, number> = {}) {
  const s = new Sketch({ params });
  crossLap.build(s);
  const value = (n: string) => s.params.find((p) => p.name === n)!.value;
  return { s, value, notes: s.noteMessages.map((n) => n.key) };
}

/** The middle of each of `n` boards `t` thick that split `size` into equal spaces. */
const middles = (size: number, n: number, t: number): number[] => {
  const space = (size - n * t) / (n + 1);
  return Array.from({ length: n }, (_, i) => space * (i + 1) + t * (i + 0.5));
};

/** The finished piece on a table at z 0, the crosswise boards held `lifted` above it. */
function assemble(params: Record<string, number>, lifted = 0) {
  const { s, value } = build(params);
  const [L, W, H, t] = ["length", "width", "height", "thickness"].map(value);
  const ys = middles(W, value("lengthwise"), t);
  const xs = middles(L, value("crosswise"), t);
  const part = (name: string): FlatPart => {
    const o = keyedOutline(s, name);
    return { name, outline: local(o, minCorner(o)), holes: [], pockets: [], thickness: t };
  };
  const parts: PlacedPart[] = [
    ...ys.map((y, i) => placed(part(`lengthwise-${i}`), { origin: v3(0, y - t / 2, 0), u: X, v: Z, w: Y })),
    ...xs.map((x, i) =>
      placed(part(`crosswise-${i}`), { origin: v3(x + t / 2, 0, lifted), u: Y, v: Z, w: neg(X) }),
    ),
  ];
  return { s, parts, L, W, H, t, xs, ys };
}

const CASES: Record<string, number>[] = [
  {},
  // Job 9's X stand.
  { length: 300, width: 300, height: 200, lengthwise: 1, crosswise: 1, thickness: 18 },
  { length: 330, width: 210, height: 70, lengthwise: 2, crosswise: 3, thickness: 9 },
  { length: 90, width: 160, height: 41, lengthwise: 3, crosswise: 1, thickness: 5 },
];

describe("the boards go together", () => {
  test.each(CASES)("no two claim the same wood, and every crossing is solid: %o", (params) => {
    const { s, parts, H, t, xs, ys } = assemble(params);
    expect(parts).toHaveLength(s.entities.length);
    const cs = clashes(parts, 1);
    expect(cs, describeClashes(cs)).toEqual([]);
    for (const x of xs)
      for (const y of ys) {
        const f = fill(parts, { min: v3(x - t / 2, y - t / 2, 0), max: v3(x + t / 2, y + t / 2, H) }, 0.5);
        expect(f.empty, `gap at ${JSON.stringify(f.firstEmpty)}`).toBe(0);
        expect(f.single).toBeGreaterThan(0);
      }
  });

  test.each([0, 0.4])("the crosswise ones slide down onto the others, with %s mm of clearance", (jointClearance) => {
    const params = { ...CASES[2], jointClearance };
    for (let z = 0; z <= 72; z += 6) {
      const cs = clashes(assemble(params, z).parts, 1);
      expect(cs, `held ${z} up:\n${describeClashes(cs)}`).toEqual([]);
    }
    // Control: upside down they do not go in at all.
    const { parts, H } = assemble(params);
    const wrong = parts.map((p) =>
      p.name.startsWith("crosswise")
        ? { ...p, outline: p.outline.map((q) => ({ x: q.x, y: H - q.y })) }
        : p,
    );
    expect(clashes(wrong, 1).length).toBeGreaterThan(0);
  });

  test.each(CASES)("it is the size asked for, and its spaces are the size the dialog says: %o", (params) => {
    const { s, parts, L, W, H, t, xs, ys } = assemble(params);
    const boxes = parts.map(worldBounds);
    for (const [k, size] of [["x", L], ["y", W], ["z", H]] as const) {
      expect(Math.min(...boxes.map((b) => b.min[k])), k).toBeCloseTo(0, 6);
      expect(Math.max(...boxes.map((b) => b.max[k])), k).toBeCloseTo(size, 6);
    }
    // The first space, walls of the drawer included: from the end to the first board.
    const [a, b] = [xs[0] - t / 2, ys[0] - t / 2];
    const f = fill(parts, { min: v3(0, 0, 0), max: v3(a, b, H) }, 2);
    expect(f.single + f.multi).toBe(0);
    expect(s.noteMessages.find((n) => n.key === "lapSpaces")?.params).toEqual({
      size: `${a.toFixed(2)} mm × ${b.toFixed(2)} mm`,
    });
  });

  test("the grain runs along each board, also one that is taller than it is long", () => {
    const { s } = build({ length: 300, width: 80, height: 120 });
    const grain = (k: string) => (s.entities[s.entityKeys.indexOf(k)] as PolylineEntity).grain;
    expect([grain("lengthwise-0"), grain("crosswise-0")]).toEqual(["length", "width"]);
    const square = build({ length: 300, width: 120, height: 120 }).s;
    expect((square.entities[square.entityKeys.indexOf("crosswise-0")] as PolylineEntity).grain).toBe("length");
  });
});

describe("sizes that do not work", () => {
  test("too many boards: said, and no outline crosses itself", () => {
    const tooMuch: Record<string, number>[] = [{ crosswise: 20, length: 120 }, { thickness: 110 }, { lengthwise: 20 }];
    for (const params of tooMuch) {
      const { s, notes } = build(params);
      expect(notes).toEqual(["lapNoRoom"]);
      for (const e of s.entities) expect((e as PolylineEntity).points).toHaveLength(4);
    }
    expect(build().notes).toEqual(["lapSpaces"]);
  });

  test("wood thinner than the board between two slots is said, with how much there is", () => {
    // 16 boards of 6 in 200 leave 17 spaces of 6.12.
    expect(build({ crosswise: 16 }).notes).toEqual(["lapSpaces"]);
    const { s } = build({ crosswise: 16, jointClearance: 0.2 });
    expect(s.noteMessages[1]).toMatchObject({ key: "lapThinWall", params: { wall: "5.92 mm" } });
  });
});

function sheet(kind: "mill" | "laser", width: number, height: number, thickness: number): CADDocument {
  const doc = new CADDocument({ width: width + 100, height: height + 100 }, "mm");
  doc.machineKind = kind;
  doc.stockRect = { x: 30, y: 40, width, height };
  doc.stockThickness = thickness;
  return doc;
}

const lint = (doc: CADDocument) =>
  lintGCode(generateGCode(doc.operations, doc), buildLintContext(doc)).map((f) => f.message);

describe("cut out", () => {
  const STAND = { length: 300, width: 300, height: 200, lengthwise: 1, crosswise: 1, thickness: 18, jointClearance: 0.1 };
  const DIVIDER = { length: 330, width: 210, height: 70, lengthwise: 2, crosswise: 3, thickness: 9, jointClearance: 0.1 };

  test.each([STAND, DIVIDER])("on a router: dog-bones, tabs clear of every slot, nothing for pre-flight to say (%o)", (params) => {
    const doc = sheet("mill", 900, 600, params.thickness);
    const { fits, group } = runGenerator(doc, crossLap, params, { createOps: true });
    expect(fits).toBe(true);
    expect(doc.operations).toHaveLength(1);
    const op = doc.operations[0];
    expect(op).toMatchObject({ type: "profile", side: "outside", cornerStyle: "dogbone" });
    expect(lint(doc)).toEqual([]);

    const floor = planTabs(op.tabs, op.depth, doc.stockThickness).floorZ;
    const tabs = bridges(programMoves(doc, generateGCode([op], doc, { postProcessor: "grbl" })), floor);
    const boards = group.entityIds.map((id) => doc.entities.find((e) => e.id === id) as PolylineEntity);
    const r = op.diameter / 2;
    const near = (b: PolylineEntity, p: { x: number; y: number }, by: number) => {
      const bb = b.bounds();
      return p.x > bb.min.x - by && p.x < bb.max.x + by && p.y > bb.min.y - by && p.y < bb.max.y + by;
    };
    let slots = 0;
    let held = 0;
    for (const b of boards) {
      const mine = tabs.filter((s) => near(b, s.a, r + 1));
      expect(mine.length, "tabs holding this board").toBeGreaterThanOrEqual(2);
      held += mine.length;
      for (const slot of edgeSlots(b.points, params.thickness)) {
        slots++;
        const [lo, hi] = [Math.min(slot.a.y, slot.b.y), Math.max(slot.a.y, slot.b.y)];
        for (const s of tabs)
          for (const p of [s.a, s.b]) {
            const inside = Math.abs(p.x - slot.a.x) < slot.reach && p.y > lo - r && p.y < hi + r;
            expect(inside, `tab at ${p.x.toFixed(1)}, ${p.y.toFixed(1)}`).toBe(false);
          }
      }
    }
    expect(held, "control: every tab found beside a board").toBe(tabs.length);
    // Every crossing is two slots.
    expect(slots).toBe(2 * params.lengthwise * params.crosswise);
  });

  test("the bit goes into the slots, whatever the library holds", () => {
    const bit = (id: string, diameter: number): ToolDef => ({
      id,
      name: id,
      toolType: "end-mill",
      diameter,
      feedrate: 1000,
      plungeRate: 300,
      spindleSpeed: 18000,
      safeZ: 5,
    });
    const doc = sheet("mill", 900, 600, 6);
    const library = [bit("quarter", 6.35), bit("eighth", 3.175)];
    runGenerator(doc, crossLap, { jointClearance: 0.1 }, { createOps: true, library });
    expect(doc.operations.map((o) => o.diameter)).toEqual([3.175]);
  });

  test("on a laser: one cut with the kerf, and square corners", () => {
    const doc = sheet("laser", 600, 400, 3);
    runGenerator(doc, crossLap, { thickness: 3 }, { createOps: true, kerfWidth: 0.15 });
    expect(doc.operations).toHaveLength(1);
    expect(doc.operations[0]).toMatchObject({ type: "profile", side: "outside", kerfWidth: 0.15 });
    expect(doc.operations[0].cornerStyle ?? "none").toBe("none");
    expect(lint(doc)).toEqual([]);
  });

  test("one more board on Edit is cut out with the others", () => {
    const doc = sheet("mill", 900, 600, 6);
    const { feature, group } = runGenerator(doc, crossLap, {}, { createOps: true });
    const before = [...group.entityIds];
    regenerateFeature(doc, feature.id, { crosswise: 3 });
    const now = doc.groups.find((g) => g.id === feature.groupId)!.entityIds;
    expect(now).toHaveLength(before.length + 1);
    expect(now).toEqual(expect.arrayContaining(before));
    expect(new Set(doc.operations[0].entityIds)).toEqual(new Set(now));
  });
});
