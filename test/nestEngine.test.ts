import { describe, expect, it } from "vitest";
import {
  type NestItem,
  type NestOptions,
  nestParts,
  placeShape,
  rotQuarter,
  verifyNest,
} from "../src/cam/nest/nestEngine";
import type { Vec2 } from "../src/core/vec2";

const rect = (w: number, h: number, x = 0, y = 0): Vec2[] => [
  { x, y },
  { x: x + w, y },
  { x: x + w, y: y + h },
  { x, y: y + h },
];
const item = (id: string, outer: Vec2[], holes: Vec2[][] = []): NestItem => ({
  id,
  shape: { outer, holes },
});
/** An L: a `w`×`t` foot and a `t`×`h` upright. */
const ell = (w: number, h: number, t: number, x = 0, y = 0): Vec2[] => [
  { x, y },
  { x: x + w, y },
  { x: x + w, y: y + t },
  { x: x + t, y: y + t },
  { x: x + t, y: y + h },
  { x, y: y + h },
];

const base: NestOptions = {
  sheetW: 600,
  sheetH: 400,
  spacing: 6.35,
  margin: 10,
  rotations: [0, 90, 180, 270],
  cell: 1,
};

/** A seeded PRNG, so a failing layout can be reproduced. */
function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

describe("nestParts", () => {
  it("places every part with the kerf between them — checked exactly, not on the grid", () => {
    for (const seed of [1, 2, 3, 4, 5]) {
      const rnd = lcg(seed);
      const items: NestItem[] = [];
      for (let k = 0; k < 14; k++) {
        const w = 20 + rnd() * 160;
        const h = 20 + rnd() * 120;
        items.push(
          rnd() < 0.5
            ? item(`r${k}`, rect(w, h, rnd() * 900, rnd() * 900))
            : item(`l${k}`, ell(w, h, Math.min(w, h) / 3, rnd() * 900, rnd() * 900)),
        );
      }
      const res = nestParts(items, base);
      expect(res.tooBig).toEqual([]);
      expect(res.overflow).toEqual([]);
      expect(res.placements).toHaveLength(items.length);
      expect(verifyNest(items, res.placements, base)).toEqual([]);
    }
  });

  it("the exact check is not vacuous: it catches two parts a hair too close", () => {
    const items = [item("a", rect(100, 100)), item("b", rect(100, 100))];
    const ok = [
      { id: "a", sheet: 0, angle: 0, x: 20, y: 20 },
      { id: "b", sheet: 0, angle: 0, x: 120 + 6.35, y: 20 },
    ];
    expect(verifyNest(items, ok, base)).toEqual([]);
    const tight = [ok[0], { ...ok[1], x: 120 + 6.0 }];
    expect(verifyNest(items, tight, base)).toEqual(["a and b are closer than 6.35mm"]);
    const offEdge = [{ ...ok[0], x: 5 }, ok[1]];
    expect(verifyNest(items, offEdge, base)[0]).toMatch(/edge of sheet 1/);
  });

  it("interlocks L-shapes that could not share the sheet as rectangles", () => {
    // Two 300×300 L's with 60mm legs. Their bounding boxes need 600 + gap —
    // more than the sheet — but turned 180° into each other they nest easily.
    const items = [item("a", ell(300, 300, 60)), item("b", ell(300, 300, 60))];
    const opts = { ...base, sheetW: 420, sheetH: 420, margin: 5 };
    const res = nestParts(items, opts);
    expect(res.sheets).toBe(1);
    expect(res.placements).toHaveLength(2);
    expect(verifyNest(items, res.placements, opts)).toEqual([]);
  });

  it("puts overflow on a second sheet rather than dropping it", () => {
    const items = [0, 1, 2].map((k) => item(`p${k}`, rect(250, 350)));
    const opts = { ...base, sheetW: 600, sheetH: 400 };
    const res = nestParts(items, opts);
    expect(res.sheets).toBe(2);
    expect(res.placements.filter((p) => p.sheet === 0)).toHaveLength(2);
    expect(res.placements.filter((p) => p.sheet === 1)).toHaveLength(1);
    expect(verifyNest(items, res.placements, opts)).toEqual([]);
  });

  it("names a part bigger than the sheet instead of placing it", () => {
    const items = [item("huge", rect(2440, 1220)), item("ok", rect(100, 100))];
    const res = nestParts(items, base);
    expect(res.tooBig).toEqual(["huge"]);
    expect(res.placements.map((p) => p.id)).toEqual(["ok"]);
  });

  it("a part only fits turned: allowed with rotation, refused with the grain kept", () => {
    const items = [item("tall", rect(100, 500))];
    expect(nestParts(items, base).placements[0].angle % 180).toBe(90);
    // 0 and 180 keep the grain running the same way, so neither stands it up.
    const kept = nestParts(items, { ...base, rotations: [0, 180] });
    expect(kept.tooBig).toEqual(["tall"]);
    // ...and it says WHY: it would fit, turned. "Bigger than the sheet" was a lie.
    expect(kept.fitsTurned).toEqual(["tall"]);
    // A part too big however it turns is not one of those.
    const huge = nestParts([item("huge", rect(2440, 1220))], { ...base, rotations: [0, 180] });
    expect(huge.fitsTurned).toEqual([]);
    // The same through a per-part lock, and on a landscape sheet (the mirrored path).
    const locked = nestParts([{ ...items[0], rotations: [0] }], {
      ...base,
      sheetW: 600,
      sheetH: 400,
    });
    expect(locked.fitsTurned).toEqual(["tall"]);
  });

  it("uses a cut-out only when asked, and still clears its edge", () => {
    const frame = item("frame", rect(300, 300), [rect(260, 260, 20, 20)]);
    const small = item("small", rect(150, 150));
    const opts = { ...base, sheetW: 330, sheetH: 330, margin: 5 };
    // Without holes the small part has nowhere to go on one sheet.
    expect(nestParts([frame, small], opts).sheets).toBe(2);
    const inHole = { ...opts, useHoles: true };
    const res = nestParts([frame, small], inHole);
    expect(res.sheets).toBe(1);
    expect(verifyNest([frame, small], res.placements, inHole)).toEqual([]);
  });

  it("lands neighbours one gap apart, not a grid cell over it — on a landscape sheet too", () => {
    // What the grid alone gave: 6mm asked, 6.93mm cut, which pre-flight reads
    // as two overlapping passes. Between rectangles the clear gap is plain
    // arithmetic, so this needs no polygon code to check.
    for (const [sheetW, sheetH] of [
      [1219, 610],
      [610, 1219],
    ]) {
      const items = [0, 1, 2, 3, 4, 5, 6, 7].map((k) => item(`r${k}`, rect(280 + k * 7, 180)));
      const opts = { ...base, sheetW, sheetH, spacing: 6, cell: undefined };
      const res = nestParts(items, opts);
      expect(res.tooBig).toEqual([]);
      expect(verifyNest(items, res.placements, opts)).toEqual([]);
      const boxes = res.placements.map((pl) => {
        const o = placeShape(items.find((it) => it.id === pl.id)!.shape, pl).outer;
        const xs = o.map((p) => p.x);
        const ys = o.map((p) => p.y);
        return {
          s: pl.sheet,
          x0: Math.min(...xs),
          x1: Math.max(...xs),
          y0: Math.min(...ys),
          y1: Math.max(...ys),
        };
      });
      const loose: string[] = [];
      for (const a of boxes)
        for (const b of boxes) {
          if (a === b || a.s !== b.s) continue;
          // b directly right of a, or directly above it.
          const side = a.y0 < b.y1 && b.y0 < a.y1 ? b.x0 - a.x1 : Number.NaN;
          const over = a.x0 < b.x1 && b.x0 < a.x1 ? b.y0 - a.y1 : Number.NaN;
          for (const gap of [side, over])
            if (gap > 6.05 && gap < 12) loose.push(`${sheetW}x${sheetH}: ${gap.toFixed(2)}`);
        }
      expect(loose).toEqual([]);
    }
  });

  it("is deterministic", () => {
    const items = [item("a", rect(120, 80)), item("b", ell(200, 150, 40)), item("c", rect(60, 60))];
    expect(nestParts(items, base)).toEqual(nestParts(items, base));
  });
});

describe("placeShape / rotQuarter", () => {
  it("turns exactly, with no floating-point creep", () => {
    expect(rotQuarter({ x: 3, y: 1 }, 90)).toEqual({ x: -1, y: 3 });
    expect(rotQuarter({ x: 3, y: 1 }, 270)).toEqual({ x: 1, y: -3 });
    expect(rotQuarter({ x: 3, y: 1 }, -90)).toEqual({ x: 1, y: -3 });
    const s = placeShape({ outer: rect(10, 20), holes: [] }, { angle: 180, x: 5, y: 5 });
    expect(s.outer[2]).toEqual({ x: -5, y: -15 });
  });
});
