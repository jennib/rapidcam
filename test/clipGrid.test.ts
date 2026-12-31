/**
 * Is a part cut where it is drawn?
 *
 * The library that offsets outlines rounds to a hundredth of a millimetre unless it is
 * asked for finer, and almost nothing asked. Each wall was cut up to a hundredth out,
 * always by a different amount. A finger joint has four walls, and in the fit test the
 * pair marked 18 thousandths of an inch was once posted with 16.9 of room. That was put
 * right first, for profiles with notches only (#640), and is held here with the rest.
 *
 * Every shape here is at an odd place on purpose. On whole hundredths the fault was zero.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { registerBundledFonts } from "../cli/core";
import { adaptiveClear } from "../src/cam/adaptive";
import { contourParallelClear, pocketParts, slotMoves } from "../src/cam/clearing";
import { generateGCode } from "../src/cam/gcode";
import { collectClosedLoops } from "../src/cam/loops";
import { regionReach } from "../src/cam/machinability";
import { offsetPolygons, unionPolygons } from "../src/cam/offset";
import { restCentreRegions } from "../src/cam/rest";
import { textToContours } from "../src/cam/textOutlines";
import { type CAMOperation, DEFAULTS } from "../src/cam/types";
import { vcarveRegion } from "../src/cam/vcarve";
import { distToSegment } from "../src/core/geom";
import type { Vec2 } from "../src/core/vec2";
import { GENERATORS, runGenerator } from "../src/generators/index";
import { CADDocument } from "../src/model/document";
import { type PolylineEntity, RectEntity, TextEntity } from "../src/model/entities";

/** What the bit cuts along in the parts of a pocket that are its own width. */
const slotsOf = (outer: Vec2[], holes: Vec2[][], toolR: number) => slotMoves(pocketParts(outer, holes, toolR).slots);

/** G-code is written to a thousandth, so a posted number may be half of one out. */
const POSTED = 0.0006;

/** A w × h rectangle, turned by `a` about its first corner. */
const rect = (w: number, h: number, a = 0, x = 13.3377, y = 7.9131): Vec2[] =>
  [
    [0, 0],
    [w, 0],
    [w, h],
    [0, h],
  ].map(([u, v]) => ({
    x: x + u * Math.cos(a) - v * Math.sin(a),
    y: y + u * Math.sin(a) + v * Math.cos(a),
  }));

const toWall = (p: Vec2, ring: Vec2[]) =>
  Math.min(...ring.map((a, i) => distToSegment(p, a, ring[(i + 1) % ring.length])));

const op = (over: Partial<CAMOperation>): CAMOperation => ({
  ...(DEFAULTS as unknown as CAMOperation),
  id: "op",
  name: "Cut",
  toolType: "end-mill",
  diameter: 3.175,
  depth: -3,
  stepdown: 3,
  stepover: 0.4,
  ...over,
});

/** Where the bit's centre goes while it cuts: [least x, greatest x, least y, greatest y]. */
function reach(code: string): number[] {
  const xs: number[] = [];
  const ys: number[] = [];
  for (const l of code.split("\n")) {
    if (!/^G[1-3]\b/.test(l)) continue;
    const x = /X(-?[\d.]+)/.exec(l);
    const y = /Y(-?[\d.]+)/.exec(l);
    if (x) xs.push(Number(x[1]));
    if (y) ys.push(Number(y[1]));
  }
  return [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
}

describe("the program puts the edge of the bit on the drawn line", () => {
  const p0 = { x: 20.3377, y: 15.9131 };
  const p1 = { x: 81.7718, y: 52.4464 };
  const R = 3.175 / 2;
  it.each([
    ["an outside profile", { type: "profile", side: "outside" }, R],
    ["an inside profile", { type: "profile", side: "inside" }, -R],
    ["a pocket cut in rings", { type: "pocket", pocketStrategy: "offset" }, -R],
    ["a pocket cut in rows", { type: "pocket", pocketStrategy: "raster" }, -R],
    ["an adaptive pocket", { type: "pocket", pocketStrategy: "adaptive" }, -R],
  ] as [string, Partial<CAMOperation>, number][])("%s", (_, over, d) => {
    const doc = new CADDocument({ width: 120, height: 80 }, "mm");
    const e = doc.add(new RectEntity(p0, p1));
    const got = reach(generateGCode([op({ ...over, entityIds: [e.id] })], doc) as string);
    [p0.x - d, p1.x + d, p0.y - d, p1.y + d].forEach((want, i) => {
      expect(Math.abs(got[i] - want)).toBeLessThan(POSTED);
    });
  });
});

describe("the routines that lay out a cut keep the bit off the wall by its radius", () => {
  const wall = rect(60.4567, 41.2345, 0.37);
  const R = 3.175;
  /** Nothing goes past the wall, and something reaches it. */
  const nearest = (pts: Vec2[], d: number) =>
    expect(Math.abs(Math.min(...pts.map((p) => toWall(p, wall))) - d)).toBeLessThan(0.0003);

  it("rings", () => {
    nearest(
      contourParallelClear(wall, [], R, 2.5).flatMap((m) => m.loop),
      R,
    );
  });
  it("adaptive", () => {
    nearest(
      adaptiveClear(wall, [], R, { stepover: 2.5 }).flatMap((m) => m.loop),
      R,
    );
  });
  it("what a bigger bit left in the corners", () => {
    const rest = restCentreRegions(wall, [], 6, 1.5, 0);
    expect(rest.length).toBeGreaterThan(0);
    nearest(
      rest.flatMap((r) => r.outer),
      1.5,
    );
  });
  it("a V-carve, which goes as deep as the walls let it", () => {
    for (const { depth, loops } of vcarveRegion(wall, [], { vAngle: 60, maxDepth: 0, stepMM: 0.7 }))
      nearest(loops.flat(), -depth * Math.tan(Math.PI / 6));
  });
  it("an offset drawn with round corners", () => {
    nearest(offsetPolygons([wall], 2.2222, { join: "round", arcTolerance: 0.0001 }).flat(), 2.2222);
  });
});

/** The bit's cuts at the bottom, straight ones only: the walls of a joint are straight. */
function bottomCuts(code: string): [Vec2, Vec2][] {
  const zs = [...code.matchAll(/Z(-?[\d.]+)/g)].map((m) => Number(m[1]));
  const floor = Math.min(...zs) + 1e-6;
  const cuts: [Vec2, Vec2][] = [];
  let [x, y, z, g] = [0, 0, 9, 0];
  for (const line of code.split("\n")) {
    const l = line.replace(/;.*/, "");
    const word = (c: string) => new RegExp(`${c}(-?[\\d.]+)`).exec(l)?.[1];
    const m = /^G([0-3])\b/.exec(l);
    if (m) g = Number(m[1]);
    else if (l.startsWith("G")) continue;
    const to = { x: Number(word("X") ?? x), y: Number(word("Y") ?? y) };
    const nz = Number(word("Z") ?? z);
    if (g === 1 && nz <= floor && z <= floor) cuts.push([{ x, y }, to]);
    [x, y, z] = [to.x, to.y, nz];
  }
  return cuts;
}

it("cuts each pair of the fit test with the clearance it is marked with", () => {
  const T = 6;
  const D = 3.175;
  const doc = new CADDocument({ width: 900, height: 600 }, "mm");
  doc.displayUnit = "in";
  doc.stockThickness = T;
  const asked = { thickness: T, minClearance: 0.254, maxClearance: 0.762, step: 0.1016 };
  runGenerator(doc, GENERATORS["finger-fit-test"], asked, { createOps: true });
  const boards = doc.operations.find((o) => /boards/.test(o.name)) as CAMOperation;
  Object.assign(boards, { diameter: D, stepdown: 2, tabs: undefined, finishPass: false });
  const cuts = bottomCuts(generateGCode([boards], doc) as string);
  const ids = doc.features[0].keyIds as Record<string, string>;

  /** The walls the bit leaves along the line x = `x`, from the lengthwise cuts across it. */
  const walls = (key: string, along: (xs: number[]) => number) => {
    const pts = (doc.entities.find((e) => e.id === ids[key]) as PolylineEntity).points;
    const x = along(pts.map((p) => p.x));
    const [y0, y1] = [Math.min(...pts.map((p) => p.y)), Math.max(...pts.map((p) => p.y))];
    const ys = cuts
      .filter(([a, b]) => Math.abs(a.y - b.y) < 1e-6 && Math.min(a.x, b.x) < x && Math.max(a.x, b.x) > x)
      .map(([a]) => a.y)
      .filter((y) => y > y0 - D && y < y1 + D);
    return [...new Set(ys)].sort((a, b) => a - b);
  };
  for (let i = 1; i <= 6; i++) {
    const f = walls(`fingers-${i}`, (xs) => Math.max(...xs) - T / 2);
    const s = walls(`slots-${i}`, (xs) => Math.min(...xs) + T / 2);
    // Three fingers. Three slots, and the two ends of the board beside them.
    expect([f.length, s.length]).toEqual([6, 8]);
    const side = (0.254 + (i - 1) * 0.1016) / 2;
    // Up from the bottom edge the boards share once they are put together, each wall of
    // the one stands against its own wall of the other. The bit was outside the wood
    // both times: above a wall facing up, and below one facing down.
    const [bottomF, bottomS] = [`fingers-${i}`, `slots-${i}`].map((key) =>
      Math.min(...(doc.entities.find((e) => e.id === ids[key]) as PolylineEntity).points.map((p) => p.y)),
    );
    f.forEach((y, k) => {
      const up = k % 2 ? 1 : -1; // the first wall of each finger faces down, the second up
      const finger = y - bottomF - (up * D) / 2;
      const slot = s[k + 1] - bottomS + (up * D) / 2;
      expect(Math.abs((slot - finger) * up - side)).toBeLessThan(2 * POSTED);
    });
  }
});

describe("a slot as wide as the bit", () => {
  const D = 6.35;
  const L = 50;
  // Finer rounding on its own made this worse: a slot a micron wider than the bit had
  // an "inside" again, a loop a micron wide, and was cut twice at every depth.
  it.each([-0.005, 0, 0.001, 0.004, 0.008])("%s mm over is one pass, all of its length", (extra) => {
    for (let i = 0; i < 40; i++) {
      const a = i * 0.0777;
      const outline = rect(L, D + extra, a, 10 + i * 1.2347, 30 + i * 0.7773);
      const moves = slotsOf(outline, [], D / 2);
      expect(moves).toHaveLength(1);
      expect(moves[0].closed).toBe(false);
      const u = moves[0].loop.map(
        (p) => (p.x - outline[0].x) * Math.cos(a) + (p.y - outline[0].y) * Math.sin(a),
      );
      expect(Math.max(...u) - Math.min(...u)).toBeGreaterThan(L - D - 0.03);
    }
  });

  it("takes no longer to cut a hair over", () => {
    const travel = (w: number) => {
      const doc = new CADDocument({ width: 120, height: 80 }, "mm");
      const e = doc.add(new RectEntity({ x: 20.3377, y: 30.9131 }, { x: 70.3377, y: 30.9131 + w }));
      const code = generateGCode([op({ type: "pocket", entityIds: [e.id], diameter: D })], doc) as string;
      return bottomCuts(code).reduce((sum, [a, b]) => sum + Math.hypot(a.x - b.x, a.y - b.y), 0);
    };
    expect(travel(D + 0.004)).toBeCloseTo(travel(D), 1);
    expect(travel(D + 0.03)).toBeGreaterThan(travel(D) + 10);
  });

  it("is not a round hole, and that says it will not be cut", () => {
    const hole = (d: number): Vec2[] =>
      Array.from({ length: 96 }, (_, i) => {
        const a = (i * Math.PI) / 48;
        return { x: 25.0013 + (d / 2) * Math.cos(a), y: 24.0007 + (d / 2) * Math.sin(a) };
      });
    expect(slotsOf(hole(6), [], 3)).toEqual([]);
    expect(contourParallelClear(hole(6), [], 3, 2)).toEqual([]);
    expect(regionReach(hole(6), [], 6)).toBe("dead");
    // Control: one with room is cut, and says so.
    expect(contourParallelClear(hole(9), [], 3, 2).length).toBeGreaterThan(0);
    expect(regionReach(hole(9), [], 6)).toBe("ok");
  });
});

describe("letters keep the names that saved toolpaths know them by", () => {
  beforeAll(() => registerBundledFonts());
  const text = () => new TextEntity("Bob & Zoë 38", "roboto-regular", 40, { x: 10, y: 10 });

  it("the same as before the rounding of everything else changed", () => {
    // Read off RapidCAM as it was then. A name is centre x : centre y : area, in letter heights.
    expect(collectClosedLoops([text()]).map((l) => l.sub)).toEqual(NAMES);
  });

  it("because text is still rounded as it was", () => {
    const rings = textToContours(text()).map((c) => c.points);
    const coarse = (v: number) => Math.abs(v * 100 - Math.round(v * 100)) < 1e-6;
    expect(rings.flat().every((p) => coarse(p.x) && coarse(p.y))).toBe(true);
    // Control: the same rings through the ordinary union, moved off the grid, are finer.
    const moved = rings.map((r) => r.map((p) => ({ x: p.x + 0.0033, y: p.y })));
    expect(unionPolygons(moved).flat().every((p) => coarse(p.x))).toBe(false);
  });
});

it("nothing but clip.ts talks to the library, so nothing can forget to ask for finer", () => {
  const root = join(__dirname, "..", "src");
  const users = (readdirSync(root, { recursive: true }) as string[])
    .map((f) => f.replace(/\\/g, "/"))
    .filter((f) => f.endsWith(".ts") && /from\s+["']clipper2-ts["']|import\(\s*["']clipper2-ts/.test(readFileSync(join(root, f), "utf8")));
  expect(users).toEqual(["cam/clip.ts"]);
});

const NAMES = [
  "1.458:0.296:0.236",
  "4.201:0.670:0.009",
  "2.295:0.317:0.246",
  "4.411:0.669:0.009",
  "5.112:0.354:0.130",
  "5.649:0.349:0.264",
  "0.303:0.353:0.311",
  "3.166:0.352:0.137",
  "2.283:0.552:0.026",
  "5.649:0.524:0.047",
  "0.304:0.521:0.057",
  "0.908:0.264:0.212",
  "3.744:0.264:0.212",
  "4.292:0.292:0.153",
  "0.908:0.264:0.097",
  "3.744:0.264:0.097",
  "4.303:0.377:0.032",
  "1.480:0.264:0.090",
  "0.313:0.205:0.069",
  "5.649:0.195:0.058",
  "2.258:0.174:0.043",
];
