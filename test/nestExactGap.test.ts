/**
 * Nested parts are the asked gap apart: not nearer, and not a little further.
 *
 * With every default taken, a cabinet's parts were warned about as "6.11mm
 * apart, more than the 6mm this cut needs". They were really 5.989mm apart,
 * corner to corner: the nester measured with rounded-off corners and went under
 * the gap, and pre-flight measured with an area threshold and read over it.
 *
 * The distances here come from this file's own arithmetic, not cam/ringGap.ts.
 */
import { describe, expect, test } from "vitest";
import { buildLintContext, lintDocumentFast } from "../src/cam/lint";
import { applyNest, defaultSpacing, nestItemsOf, scanParts } from "../src/cam/nest/nestDoc";
import {
  type NestItem,
  type NestOptions,
  type NestPlacement,
  nestParts,
  placeShape,
  verifyNest,
} from "../src/cam/nest/nestEngine";
import { layoutFor, setNestSheets } from "../src/cam/nest/nestSheets";
import { grainTurns } from "../src/cam/parts";
import type { Vec2 } from "../src/core/vec2";
import { GENERATORS, runGenerator } from "../src/generators/index";
import { CADDocument } from "../src/model/document";
import { solve } from "../src/solver/solver";

function toEdge(p: Vec2, a: Vec2, b: Vec2): number {
  const d = { x: b.x - a.x, y: b.y - a.y };
  const l2 = d.x * d.x + d.y * d.y;
  const t = l2 === 0 ? 0 : ((p.x - a.x) * d.x + (p.y - a.y) * d.y) / l2;
  const k = Math.max(0, Math.min(1, t));
  return Math.hypot(p.x - a.x - k * d.x, p.y - a.y - k * d.y);
}

/** Shortest distance between outlines that do not cross. */
function apart(a: Vec2[][], b: Vec2[][]): number {
  let best = Infinity;
  for (const [from, to] of [
    [a, b],
    [b, a],
  ])
    for (const p of from.flat())
      for (const r of to)
        for (let i = 0; i < r.length; i++)
          best = Math.min(best, toEdge(p, r[i], r[(i + 1) % r.length]));
  return best;
}

/** For each pair of parts sharing a sheet, how far apart they are. */
function gaps(items: readonly NestItem[], placements: readonly NestPlacement[]): number[] {
  const placed = placements.map((pl) => {
    const s = placeShape(items.find((it) => it.id === pl.id)!.shape, pl);
    return { sheet: pl.sheet, rings: [s.outer, ...s.holes] };
  });
  return placed.flatMap((a, i) =>
    placed
      .slice(i + 1)
      .filter((b) => b.sheet === a.sheet)
      .map((b) => apart(a.rings, b.rings)),
  );
}

describe("a cabinet nested with every default", () => {
  for (const shelfWidth of [400, 500])
    for (const depth of [300, 250])
      test(`shelves ${shelfWidth} wide, ${depth} deep: nothing to warn about`, () => {
        const doc = new CADDocument({ width: 1220, height: 610 });
        doc.stockThickness = 18;
        const params = { height: 600, depth, shelfCount: 2, shelfWidth };
        runGenerator(doc, GENERATORS["cabinet-shelf"], params, { createOps: true });
        const scan = scanParts(doc);
        const opts = {
          sheetW: 1220,
          sheetH: 610,
          spacing: defaultSpacing(doc),
          margin: 10,
          rotations: [0, 90, 180, 270],
        };
        expect(opts.spacing).toBe(6);
        const items = nestItemsOf(scan, doc, grainTurns(doc, scan, "x").turns);
        const res = nestParts(items, opts);
        expect(res.placements).toHaveLength(6);
        expect(verifyNest(items, res.placements, opts)).toEqual([]);

        const between = gaps(items, res.placements);
        expect(between.length, "control: some parts share a sheet").toBeGreaterThan(0);
        expect(Math.min(...between)).toBeGreaterThanOrEqual(6);
        expect(Math.min(...between)).toBeLessThan(6.001);

        const layout = layoutFor({ x: 0, y: 0 }, 1220, 610, 25);
        applyNest(doc, scan, res.placements, layout);
        setNestSheets(doc, layout, res.sheets);
        solve(doc);
        const found = lintDocumentFast(buildLintContext(doc)).filter((f) =>
          ["profile-gap-nearly-shared", "profile-collision"].includes(f.code),
        );
        expect(found.map((f) => f.message)).toEqual([]);
      });
});

/** Repeatable random numbers, so a failure is the same failure next time. */
function random(seed: number): () => number {
  let s = seed;
  return () => {
    s = (s * 1664525 + 1013904223) % 4294967296;
    return s / 4294967296;
  };
}

const rect = (x: number, y: number, w: number, h: number): Vec2[] => [
  { x, y },
  { x: x + w, y },
  { x: x + w, y: y + h },
  { x, y: y + h },
];

/** Boards, L shapes, discs, tilted boards, triangles and frames, in mixed sizes. */
function mixedParts(n: number, rnd: () => number): NestItem[] {
  const size = (lo: number, hi: number) => lo + rnd() * (hi - lo);
  return Array.from({ length: n }, (_, k) => {
    const w = size(20, 160);
    const h = size(20, 160);
    const [a, b, c, d] = rect(0, 0, w, h);
    const tilt = size(0.1, 1.4);
    const kinds: NestItem["shape"][] = [
      { outer: [a, b, c, d], holes: [] },
      {
        outer: [a, b, { x: w, y: h / 2 }, { x: w / 3, y: h / 2 }, { x: w / 3, y: h }, d],
        holes: [],
      },
      {
        outer: Array.from({ length: 48 }, (_u, i) => ({
          x: (w / 2) * Math.cos((i * Math.PI) / 24),
          y: (w / 2) * Math.sin((i * Math.PI) / 24),
        })),
        holes: [],
      },
      {
        outer: [a, b, c, d].map((p) => ({
          x: p.x * Math.cos(tilt) - p.y * Math.sin(tilt),
          y: p.x * Math.sin(tilt) + p.y * Math.cos(tilt),
        })),
        holes: [],
      },
      { outer: [a, b, d], holes: [] },
      { outer: rect(0, 0, w + 80, h + 80), holes: [rect(15, 15, w + 50, h + 50)] },
    ];
    return { id: `p${k}`, shape: kinds[k % kinds.length] };
  });
}

describe("parts are never nearer than the gap", () => {
  for (const spacing of [0.2, 3.175, 6, 12.7])
    for (const useHoles of [false, true])
      test(`${spacing}mm${useHoles ? ", parts inside cut-outs" : ""}`, () => {
        for (let seed = 1; seed <= 4; seed++) {
          const items = mixedParts(24, random(seed));
          const opts: NestOptions = {
            sheetW: 700,
            sheetH: seed % 2 ? 500 : 900,
            spacing,
            margin: 10,
            rotations: [0, 90, 180, 270],
            useHoles,
          };
          const res = nestParts(items, opts);
          expect(res.placements).toHaveLength(24);
          expect(verifyNest(items, res.placements, opts)).toEqual([]);
          const between = gaps(items, res.placements);
          expect(between.length, "control: parts share sheets").toBeGreaterThan(20);
          expect(Math.min(...between), `seed ${seed}`).toBeGreaterThanOrEqual(spacing);
          for (const pl of res.placements) {
            const { outer } = placeShape(items.find((it) => it.id === pl.id)!.shape, pl);
            const xs = outer.map((p) => p.x);
            const ys = outer.map((p) => p.y);
            expect(Math.min(...xs, ...ys)).toBeGreaterThanOrEqual(10 - 1e-9);
            expect(Math.max(...xs)).toBeLessThanOrEqual(opts.sheetW - 10 + 1e-9);
            expect(Math.max(...ys)).toBeLessThanOrEqual(opts.sheetH - 10 + 1e-9);
          }
        }
      });
});

test("no part is left with room to move down or left", () => {
  for (let seed = 1; seed <= 6; seed++) {
    const items = mixedParts(24, random(seed));
    const opts = { sheetW: 700, sheetH: 900, spacing: 6, margin: 10, rotations: [0, 90, 180, 270] };
    const { placements } = nestParts(items, opts);
    expect(verifyNest(items, placements, opts, 1e-6)).toEqual([]);
    for (const pl of placements)
      for (const axis of ["x", "y"] as const) {
        const nudged = placements.map((q) => (q === pl ? { ...q, [axis]: q[axis] - 0.01 } : q));
        const problems = verifyNest(items, nudged, opts, 1e-6);
        expect(problems.length, `seed ${seed}: ${pl.id} along ${axis}`).toBeGreaterThan(0);
      }
  }
});

test("verifyNest sees two corners a hundredth too near, and a part lying on another", () => {
  const square = (id: string, s: number): NestItem => ({
    id,
    shape: { outer: rect(0, 0, s, s), holes: [] },
  });
  const items = [square("a", 100), square("b", 100), square("small", 20)];
  const opts = { sheetW: 500, sheetH: 500, spacing: 6, margin: 10 };
  const at = (id: string, x: number, y: number) => ({ id, sheet: 0, angle: 0, x, y });
  const pair = (gap: number) => {
    const k = 110 + gap / Math.SQRT2;
    return [at("a", 10, 10), at("b", k, k)];
  };
  expect(verifyNest(items, pair(6), opts)).toEqual([]);
  expect(verifyNest(items, pair(5.99), opts)).toEqual(["a and b are closer than 6mm"]);
  expect(verifyNest(items, [at("a", 10, 10), at("small", 50, 50)], opts)).toHaveLength(1);
});
