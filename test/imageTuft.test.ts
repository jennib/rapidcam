/**
 * Picture → yarns → tufting job (cam/tufting/imageColours.ts, imageTuftJob.ts).
 *
 * The property that matters most is the last describe's: the traced outlines
 * of every yarn, taken together, cover the rug exactly once — no bare sliver
 * between two colours, no strip tufted twice. It is checked by sampling points
 * across the whole rug against every yarn's rings, on random pictures.
 */

import { describe, expect, it } from "vitest";
import { pointInPolygon } from "../src/cam/loops";
import {
  fromHex,
  groupColours,
  type LabelMap,
  majorityFilter,
  mergeSmallPatches,
  removeDiagonalTouches,
  resampleLabels,
  rgbToLab,
  traceLabelRings,
  tuftGrid,
} from "../src/cam/tufting/imageColours";
import {
  addImageTuftJob,
  type ImageYarn,
  planImageTuft,
  thinYarns,
  tuftGridSize,
  yarnGrid,
  yarnLabels,
} from "../src/cam/tufting/imageTuftJob";
import { lintTuftProgram } from "../src/cam/tufting/tuftLint";
import { sanitizeTuftMachine } from "../src/cam/tufting/tuftMachine";
import { generateTuftGCode, planTuftOps } from "../src/cam/tuftgcode";
import type { Vec2 } from "../src/core/vec2";
import { CADDocument } from "../src/model/document";
import { PolylineEntity } from "../src/model/entities";

// --- pictures -------------------------------------------------------------

type Rgba = [number, number, number, number];

function picture(w: number, h: number, paint: (x: number, y: number) => Rgba) {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) data.set(paint(x, y), (y * w + x) * 4);
  return { width: w, height: h, data };
}

const WHITE: Rgba = [255, 255, 255, 255];
const RED: Rgba = [220, 30, 30, 255];
const BLUE: Rgba = [30, 60, 200, 255];
const CLEAR: Rgba = [0, 0, 0, 0];

/** A red square with a blue disc in it, on white. */
const flag = () =>
  picture(120, 80, (x, y) => {
    if (Math.hypot(x - 60, y - 40) < 15) return BLUE;
    if (x >= 30 && x < 90 && y >= 15 && y < 65) return RED;
    return WHITE;
  });

function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Random overlapping blobs in up to five colours — every awkward border a picture can have. */
function blobs(seed: number, w = 90, h = 70) {
  const r = rng(seed);
  const palette: Rgba[] = [WHITE, RED, BLUE, [40, 160, 60, 255], [240, 200, 40, 255]];
  const discs = Array.from({ length: 14 }, () => ({
    x: r() * w,
    y: r() * h,
    rad: 3 + r() * 18,
    c: palette[1 + Math.floor(r() * 4)],
  }));
  return picture(w, h, (x, y) => {
    let c = palette[0];
    for (const d of discs) if (Math.hypot(x - d.x, y - d.y) < d.rad) c = d.c;
    return c;
  });
}

const labelOf = (m: LabelMap, x: number, y: number): number => m.labels[y * m.width + x];

/** Does `m` still have a colour touching itself only across a corner? */
function hasDiagonalTouch(m: LabelMap): boolean {
  for (let y = 0; y + 1 < m.height; y++)
    for (let x = 0; x + 1 < m.width; x++) {
      const a = labelOf(m, x, y);
      const b = labelOf(m, x + 1, y);
      const c = labelOf(m, x, y + 1);
      const d = labelOf(m, x + 1, y + 1);
      if ((a === d && a !== b && a !== c) || (b === c && b !== a && b !== d)) return true;
    }
  return false;
}

/** Even–odd: is `p` inside this set of rings? The rule a Tuft Fill uses. */
const insideRings = (p: Vec2, rings: Vec2[][]): boolean =>
  rings.reduce((inside, ring) => (pointInPolygon(p, ring) ? !inside : inside), false);

// --- colour ---------------------------------------------------------------

describe("colour groups", () => {
  it("measures colour as the eye does", () => {
    const [Lw, aw, bw] = rgbToLab(255, 255, 255);
    expect(Lw).toBeCloseTo(100, 1);
    expect(Math.abs(aw)).toBeLessThan(0.5);
    expect(Math.abs(bw)).toBeLessThan(0.5);
    expect(rgbToLab(0, 0, 0)[0]).toBeCloseTo(0, 5);
  });

  it("finds a picture's colours, largest first, each at its own colour", () => {
    const { groups, map } = groupColours(flag(), 3);
    expect(groups.map((g) => g.transparent)).toEqual([false, false, false]);
    const near = (hex: string, c: Rgba) => fromHex(hex).every((v, i) => Math.abs(v - c[i]) <= 2);
    expect(near(groups[0].hex, WHITE)).toBe(true);
    expect(near(groups[1].hex, RED)).toBe(true);
    expect(near(groups[2].hex, BLUE)).toBe(true);
    expect(groups.reduce((s, g) => s + g.share, 0)).toBeCloseTo(1, 9);
    expect(labelOf(map, 0, 0)).toBe(0);
    expect(labelOf(map, 35, 20)).toBe(1);
    expect(labelOf(map, 60, 40)).toBe(2);
  });

  it("gives back no more groups than the picture has colours", () => {
    expect(groupColours(flag(), 8).groups).toHaveLength(3);
  });

  it("keeps a small but distinct colour", () => {
    // A 4×4 red dot on 100×100 white: 0.16% of the picture.
    const dot = picture(100, 100, (x, y) => (x >= 48 && x < 52 && y >= 48 && y < 52 ? RED : WHITE));
    const { groups } = groupColours(dot, 2);
    expect(groups).toHaveLength(2);
    expect(fromHex(groups[1].hex)[0]).toBeGreaterThan(200);
  });

  it("puts see-through pixels in a group of their own, last", () => {
    const logo = picture(40, 40, (x, y) => (Math.hypot(x - 20, y - 20) < 12 ? RED : CLEAR));
    const { groups, map } = groupColours(logo, 4);
    expect(groups.map((g) => g.transparent)).toEqual([false, true]);
    expect(labelOf(map, 0, 0)).toBe(1);
    expect(labelOf(map, 20, 20)).toBe(0);
  });

  it("groups the same picture the same way every time", () => {
    const a = groupColours(blobs(7), 5);
    const b = groupColours(blobs(7), 5);
    expect(b.groups).toEqual(a.groups);
    expect(Array.from(b.map.labels)).toEqual(Array.from(a.map.labels));
  });
});

// --- grid -------------------------------------------------------------------

describe("the tufting grid", () => {
  it("shrinks by majority, never averaging two colours into a third", () => {
    // Columns 0,1 → label 0 and 2,3 → label 1, shrunk 2×.
    const m: LabelMap = { width: 4, height: 2, labels: Int32Array.from([0, 0, 1, 1, 0, 0, 1, 1]) };
    expect(Array.from(resampleLabels(m, 2, 1).labels)).toEqual([0, 1]);
  });

  it("is half a row per pixel, and never finer than the picture", () => {
    expect(tuftGridSize({ width: 1000, height: 500 }, { widthMM: 800, heightMM: 400 }, 4)).toEqual({ width: 400, height: 200 });
    expect(tuftGridSize({ width: 100, height: 50 }, { widthMM: 800, heightMM: 400 }, 4)).toEqual({ width: 100, height: 50 });
  });

  it("takes a one-pixel whisker off an edge", () => {
    const labels = new Int32Array(10 * 10);
    for (let x = 0; x < 10; x++) labels[5 * 10 + x] = 1; // a line one pixel thick
    const out = majorityFilter({ width: 10, height: 10, labels });
    expect(out.labels.every((l) => l === 0)).toBe(true);
  });

  it("joins a patch too small to tuft to the colour around it, and leaves a big one", () => {
    const w = 30;
    const labels = new Int32Array(w * w);
    labels[5 * w + 5] = 1; // one speck
    for (let y = 10; y < 25; y++) for (let x = 10; x < 25; x++) labels[y * w + x] = 2; // a real patch
    const out = mergeSmallPatches({ width: w, height: w, labels }, 9);
    expect(labelOf(out, 5, 5)).toBe(0);
    expect(labelOf(out, 15, 15)).toBe(2);
  });

  it("joins two specks side by side to their surroundings, not to each other", () => {
    const w = 20;
    const labels = new Int32Array(w * w);
    labels[10 * w + 10] = 1;
    labels[10 * w + 11] = 2;
    const out = mergeSmallPatches({ width: w, height: w, labels }, 4);
    expect(out.labels.every((l) => l === 0)).toBe(true);
  });

  it("leaves no colour touching itself only across a corner", () => {
    const check: LabelMap = { width: 2, height: 2, labels: Int32Array.from([0, 1, 1, 0]) };
    expect(hasDiagonalTouch(removeDiagonalTouches(check))).toBe(false);
    for (let seed = 1; seed <= 20; seed++) {
      const r = rng(seed);
      const noise: LabelMap = { width: 40, height: 30, labels: Int32Array.from({ length: 1200 }, () => Math.floor(r() * 3)) };
      expect(hasDiagonalTouch(removeDiagonalTouches(noise))).toBe(false);
    }
  });
});

// --- tracing ------------------------------------------------------------------

describe("tracing each colour", () => {
  it("traces a picture of one colour as its frame", () => {
    const one: LabelMap = { width: 6, height: 4, labels: new Int32Array(24) };
    const rings = traceLabelRings(one, 0.75);
    expect([...rings.keys()]).toEqual([0]);
    const [ring] = rings.get(0)!;
    expect(ring).toHaveLength(4);
    expect(ring.map((p) => `${p.x},${p.y}`).sort()).toEqual(["0,0", "0,4", "6,0", "6,4"]);
  });

  it("refuses a colour touching itself across a corner rather than trace a pinch", () => {
    const check: LabelMap = { width: 2, height: 2, labels: Int32Array.from([0, 1, 1, 0]) };
    expect(() => traceLabelRings(check, 0.75)).toThrow(/share a corner/);
  });

  it("an island in one colour is a hole in it, and a shape of its own", () => {
    const w = 20;
    const labels = new Int32Array(w * w);
    for (let y = 5; y < 15; y++) for (let x = 5; x < 15; x++) labels[y * w + x] = 1;
    const rings = traceLabelRings({ width: w, height: w, labels }, 0.75);
    expect(rings.get(0)).toHaveLength(2); // the frame and the hole
    expect(rings.get(1)).toHaveLength(1);
    // The hole and the island are the same four corners.
    const key = (r: Vec2[]) => r.map((p) => `${p.x},${p.y}`).sort().join(" ");
    const hole = rings.get(0)!.find((r) => r.every((p) => p.x >= 5 && p.x <= 15))!;
    expect(key(hole)).toBe(key(rings.get(1)![0]));
  });

  it("every border is the same points from both sides", () => {
    for (let seed = 1; seed <= 6; seed++) {
      const { map } = groupColours(blobs(seed), 5);
      const grid = tuftGrid(map, 60, 46, 4);
      const rings = traceLabelRings(grid, 0.75);
      // Each undirected segment of a border appears exactly twice in all — once
      // per side — or once on the picture's edge.
      const seg = new Map<string, number>();
      for (const rs of rings.values())
        for (const r of rs)
          for (let i = 0; i < r.length; i++) {
            const a = r[i];
            const b = r[(i + 1) % r.length];
            const k = [`${a.x},${a.y}`, `${b.x},${b.y}`].sort().join("|");
            seg.set(k, (seg.get(k) ?? 0) + 1);
          }
      for (const [k, n] of seg) {
        const onFrame = k.split("|").every((s) => {
          const [x, y] = s.split(",").map(Number);
          return x === 0 || y === 0 || x === grid.width || y === grid.height;
        });
        const [p, q] = k.split("|").map((s) => s.split(",").map(Number));
        const alongFrame = onFrame && (p[0] === q[0] || p[1] === q[1]) && (p[0] === 0 || p[0] === grid.width || p[1] === 0 || p[1] === grid.height);
        expect(n, `segment ${k}`).toBe(alongFrame ? 1 : 2);
      }
    }
  });
});

// --- the whole job --------------------------------------------------------------

describe("a picture as a tufting job", () => {
  const place = { x: 10, y: 20, widthMM: 360, heightMM: 280 };
  const settings = { rowSpacing: 4, smallestPatchMM: 8 };

  it("covers the rug exactly once: no bare sliver, no strip tufted twice", () => {
    for (let seed = 1; seed <= 8; seed++) {
      const { groups, map } = groupColours(blobs(seed), 5);
      const yarns: ImageYarn[] = groups.map((g, i) => ({ name: `Y${i}`, color: g.hex, groups: [i] }));
      const grid = yarnGrid(map, yarns, groups.length, place, settings);
      const planned = planImageTuft(grid, yarns, place);
      // Off any whole-pixel line, so no sample sits exactly on an edge.
      for (let sy = 0.37; sy < place.heightMM; sy += 3.1)
        for (let sx = 0.29; sx < place.widthMM; sx += 3.3) {
          const p = { x: place.x + sx, y: place.y + sy };
          const covering = planned.filter((py) => insideRings(p, py.rings)).length;
          expect(covering, `seed ${seed} at ${sx.toFixed(2)},${sy.toFixed(2)}`).toBe(1);
        }
    }
  });

  it("tufts nothing where no yarn is asked for", () => {
    const { groups, map } = groupColours(flag(), 3);
    // Red and blue only: the white background is bare cloth.
    const yarns: ImageYarn[] = [
      { name: "Red", color: groups[1].hex, groups: [1] },
      { name: "Blue", color: groups[2].hex, groups: [2] },
    ];
    const planned = planImageTuft(yarnGrid(map, yarns, groups.length, place, settings), yarns, place);
    expect(planned.map((p) => p.yarn.name)).toEqual(["Red", "Blue"]);
    const corner = { x: place.x + 2, y: place.y + 2 };
    expect(planned.some((p) => insideRings(corner, p.rings))).toBe(false);
    // The disc is blue, and a hole in the red.
    const centre = { x: place.x + place.widthMM / 2, y: place.y + place.heightMM / 2 };
    expect(planned.filter((p) => insideRings(centre, p.rings)).map((p) => p.yarn.name)).toEqual(["Blue"]);
  });

  it("says which yarns were mostly too thin to tuft, and only those", () => {
    // Red stripes 3 px wide every 12 px across a 240 px picture: on a 120 mm
    // rug a stripe is 1.5 mm, under one 4 mm row; on a 1200 mm rug, 15 mm.
    const stripes = picture(240, 120, (x) => (x % 12 < 3 ? RED : WHITE));
    const { groups, map } = groupColours(stripes, 2);
    const yarns: ImageYarn[] = groups.map((g, i) => ({ name: ["White", "Red"][i], color: g.hex, groups: [i] }));
    const shares = groups.map((g) => g.share);
    const thinAt = (widthMM: number) => {
      const p = { x: 0, y: 0, widthMM, heightMM: widthMM / 2 };
      return thinYarns(yarnGrid(map, yarns, groups.length, p, settings), yarns, shares).map((y) => y.name);
    };
    expect(thinAt(120)).toEqual(["Red"]);
    expect(thinAt(1200)).toEqual([]);
  });

  it("one yarn can tuft several colour groups", () => {
    const { groups, map } = groupColours(flag(), 3);
    const merged = yarnLabels(map, [{ name: "Both", color: "#ff0000", groups: [1, 2] }], groups.length);
    expect(labelOf(merged, 60, 40)).toBe(0);
    expect(labelOf(merged, 35, 20)).toBe(0);
    expect(labelOf(merged, 0, 0)).toBe(1); // bare
  });

  it("adds a layer, its outlines and a Tuft Fill per yarn, largest first, that post and pass the pre-flight", () => {
    const doc = new CADDocument({ width: 400, height: 320 });
    doc.machineKind = "tufting";
    doc.origin = { x: "left", y: "front", z: "top" };
    const { groups, map } = groupColours(flag(), 3);
    const yarns: ImageYarn[] = groups.map((g, i) => ({ name: ["White", "Red", "Blue"][i], color: g.hex, groups: [i] }));
    const planned = planImageTuft(yarnGrid(map, yarns, groups.length, place, settings), yarns, place);
    const added = addImageTuftJob(doc, planned, settings);

    expect(added.ops.map((o) => o.name)).toEqual(["White", "Red", "Blue"]);
    expect(added.layers.map((l) => [l.name, l.color])).toEqual(yarns.map((y) => [y.name, y.color]));
    for (const [i, op] of added.ops.entries()) {
      expect(op.type).toBe("tuft-fill");
      expect(op.tuftOutline).toBe(false);
      expect(op.tuftRowSpacing).toBe(4);
      for (const id of op.entityIds) {
        const e = doc.entities.find((x) => x.id === id);
        expect(e).toBeInstanceOf(PolylineEntity);
        expect(e?.layerId).toBe(added.layers[i].id);
      }
    }

    // Every fill finds its shapes, and the program is one the machine can run.
    const plans = planTuftOps(added.ops, doc, {});
    for (const p of plans) expect(p.runs.length).toBeGreaterThan(0);
    const g = generateTuftGCode(added.ops, doc);
    const bounds = { xMin: 0, xMax: 400, yMin: 0, yMax: 320 };
    expect(lintTuftProgram(g, { bounds, machine: sanitizeTuftMachine({}) })).toEqual([]);
    expect(g.split("\n").filter((l) => l.startsWith("M0"))).toHaveLength(2);
  });

  it("puts the picture under the outlines, locked, when asked", () => {
    const doc = new CADDocument({ width: 400, height: 320 });
    doc.machineKind = "tufting";
    const added = addImageTuftJob(doc, [], { rowSpacing: 4 }, { imageId: "img-x", name: "Picture", place });
    expect(added.layers).toHaveLength(1);
    expect(added.layers[0]).toMatchObject({ name: "Picture", locked: true });
    expect(doc.entities.some((e) => e.layerId === added.layers[0].id)).toBe(true);
  });
});
