import { test, expect } from "vitest";
import { CADDocument } from "../src/model/document";
import { RasterImageEntity } from "../src/model/entities";
import { rasterizeStock } from "../src/cam/stockRasterizer";
import { registerEmbeddedImage } from "../src/core/imageManager";
import type { CAMOperation, ToolType } from "../src/cam/types";
import { generateGCode } from "../src/cam/gcode";
import { reliefToolSupported } from "../src/cam/reliefEncoding";

let n = 0;
const solid = (gray: number) => {
  const id = `img-rp-${n++}`;
  registerEmbeddedImage({
    id,
    name: id,
    width: 4,
    height: 4,
    data: btoa(String.fromCharCode(...new Array(16).fill(gray))),
  });
  return id;
};

const reliefOp = (entityIds: string[], over: Partial<CAMOperation> = {}): CAMOperation => ({
  id: "r",
  name: "relief",
  type: "engrave",
  entityIds,
  side: "outside",
  toolType: "ball-nose",
  toolNumber: 1,
  diameter: 2,
  feedrate: 1500,
  plungeRate: 300,
  spindleSpeed: 18000,
  safeZ: 5,
  depth: -3,
  stepdown: 3,
  stepover: 0.4,
  rasterLineInterval: 0.5,
  rasterDotPitch: 0.5,
  ...over,
});

function setup(gray: number, over: Partial<CAMOperation> = {}) {
  const id = solid(gray);
  const doc = new CADDocument({ width: 60, height: 60 });
  doc.stockThickness = 10;
  doc.add(new RasterImageEntity(id, { x: 10, y: 10 }, 20, 20, 0));
  const op = reliefOp([doc.entities.find((e) => e.type === "image")!.id], over);
  return rasterizeStock([op], doc);
}

test("relief preview: a black image carves the height field down to the relief depth", () => {
  const hm = setup(0); // black = deepest
  const carved = hm.stockT - Math.min(...hm.data);
  expect(carved).toBeGreaterThan(2.8); // ~3mm deep (a touch shy from the 0.5mm grid)
  expect(carved).toBeLessThanOrEqual(3 + 1e-6); // but never deeper than the relief depth
  // Stock outside the image footprint stays uncut.
  expect(Math.max(...hm.data)).toBeCloseTo(hm.stockT, 6);
});

test("relief preview: a white image removes nothing (stays at the surface)", () => {
  const hm = setup(255);
  expect(Math.min(...hm.data)).toBeCloseTo(hm.stockT, 6);
});

test("relief preview: a flat end mill carves nothing (mirrors the G-code skip)", () => {
  const hm = setup(0, { toolType: "end-mill" });
  expect(Math.min(...hm.data)).toBeCloseTo(hm.stockT, 6);
});

test("relief preview: invert carves the light areas instead", () => {
  const hm = setup(255, { rasterInvert: true }); // white→deep under invert
  expect(hm.stockT - Math.min(...hm.data)).toBeGreaterThan(2.8);
});

// --- steep/shallow split ------------------------------------------------------

/** A 32×32 cone height map (255 = top of model = no cut). */
function coneImage(slope: number, depth: number): string {
  const N = 32;
  const px: number[] = [];
  for (let py = 0; py < N; py++)
    for (let x = 0; x < N; x++) {
      const h = Math.max(0, depth - slope * Math.hypot(x + 0.5 - 16, N - py - 0.5 - 16));
      px.push(Math.round(255 * Math.min(1, h / depth)));
    }
  const id = `img-rp-${n++}`;
  registerEmbeddedImage({
    id,
    name: id,
    width: N,
    height: N,
    data: btoa(String.fromCharCode(...px)),
  });
  return id;
}

function coneStock(over: Partial<CAMOperation> = {}) {
  const doc = new CADDocument({ width: 60, height: 60 });
  doc.stockThickness = 10;
  doc.add(new RasterImageEntity(coneImage(2, 6), { x: 10, y: 10 }, 32, 32, 0));
  const op = reliefOp([doc.entities.find((e) => e.type === "image")!.id], {
    depth: -6,
    stepdown: 6,
    diameter: 3,
    rasterLineInterval: 1,
    rasterDotPitch: 1,
    ...over,
  });
  return rasterizeStock([op], doc);
}

test("relief preview: the steep pass previews the passes it will actually cut", () => {
  // Not a cosmetic difference: with the split on, the wall is cut by contours at
  // discrete Z rather than by rows, so a preview that kept stamping the raster
  // would be a picture of a program that is no longer posted.
  const plain = coneStock();
  const steep = coneStock({ reliefSteepPass: true });
  expect(steep.data).not.toEqual(plain.data);

  // Both still carve the cone to its full depth and no further — the split
  // changes HOW the wall is reached, not where the surface is.
  for (const hm of [plain, steep]) {
    expect(hm.stockT - Math.min(...hm.data)).toBeGreaterThan(5.5);
    expect(Math.min(...hm.data)).toBeGreaterThanOrEqual(hm.stockT - 6 - 1e-6);
  }
});

test("relief preview: with nothing steep, the split leaves the picture untouched", () => {
  // The mirror of the byte-identical G-code guard: a shallow model must preview
  // exactly as before, or the split is perturbing something it shouldn't.
  const doc = () => {
    const d = new CADDocument({ width: 60, height: 60 });
    d.stockThickness = 10;
    d.add(new RasterImageEntity(coneImage(0.2, 3), { x: 10, y: 10 }, 32, 32, 0));
    return d;
  };
  const shallow = (over: Partial<CAMOperation>) => {
    const d = doc();
    return rasterizeStock(
      [
        reliefOp([d.entities.find((e) => e.type === "image")!.id], {
          depth: -3,
          stepdown: 3,
          diameter: 3,
          rasterLineInterval: 1,
          rasterDotPitch: 1,
          ...over,
        }),
      ],
      d,
    );
  };
  const off = shallow({});
  expect(shallow({ reliefSteepPass: true }).data).toEqual(off.data);
  expect(off.stockT - Math.min(...off.data)).toBeGreaterThan(2); // it did carve
});

// ---------------------------------------------------------------------------
// Depth vs stock thickness.
//
// The preview/export used `Math.min(Math.abs(op.depth), stockT)` while both
// emitters use `Math.abs(op.depth)`. That is not "run out of stock" — it
// RESCALES the relief, multiplying every level by stockT/depth. A 19mm model on
// the default 10mm blank previewed and EXPORTED at a uniform 52.6% of its
// height, which reads as lost fidelity rather than as a depth mistake. 2930
// tests passed over it, because none of them made the relief deeper than the
// stock.

import { registerHeightfield } from "../src/core/imageManager";

let hfN = 0;
/** A left-to-right height ramp, as an imported STL heightfield. */
const rampHF = (w = 200, h = 100): string => {
  const gray = new Uint8Array(w * h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) gray[y * w + x] = Math.round((x / (w - 1)) * 255);
  return registerHeightfield(`hf-ramp-${hfN++}`, w, h, gray, { zRangeMM: 19 });
};

/** Carve `depth` into `stockT` stock and sample the surface across the ramp. */
function rampCarve(stockT: number, depth: number) {
  const doc = new CADDocument({ width: 120, height: 80 });
  doc.stockThickness = stockT;
  doc.add(new RasterImageEntity(rampHF(), { x: 10, y: 10 }, 100, 50, 0));
  const img = doc.entities.find((e) => e.type === "image")!;
  const hm = rasterizeStock([reliefOp([img.id], { depth: -depth, stepdown: depth })], doc);
  const row = Math.round(((80 - 35) / 80) * hm.gridH);
  const cut: number[] = [];
  for (let f = 0.05; f <= 0.96; f += 0.1) {
    const col = Math.round(((10 + f * 100) / 120) * hm.gridW);
    cut.push(hm.stockT - hm.data[row * hm.gridW + col]);
  }
  let lowest = Infinity;
  for (const v of hm.data) if (v < lowest) lowest = v;
  return { cut, lowest };
}

test("relief preview: a carve deeper than the stock CLIPS at the table, it does not rescale", () => {
  const deep = rampCarve(10, 19); // 19mm model, RapidCAM's default 10mm blank
  const room = rampCarve(25, 19); // the same model with stock to spare

  // Wherever the model fits in the blank, the two carves are the SAME surface.
  // Under the old clamp every one of these was 0.526x the thick-stock depth.
  for (let i = 5; i < deep.cut.length; i++) {
    expect(room.cut[i]).toBeLessThan(10);
    // 4dp, not 6: the height field is Float32Array. Still four orders of
    // magnitude tighter than the 0.526x rescale this is here to catch.
    expect(deep.cut[i]).toBeCloseTo(room.cut[i], 4);
  }

  // Where it does not fit, the tool goes through: the surface stops at the
  // table rather than the model getting shorter.
  for (let i = 0; i < 5; i++) {
    expect(room.cut[i]).toBeGreaterThan(10);
    // Never deeper than the blank, and right up against it — not exactly 10,
    // because a ball-nose leaves its own scallop between stamps (~0.065mm on a
    // 1mm radius). The point is that it stops at the table instead of the whole
    // relief getting shorter.
    expect(deep.cut[i]).toBeLessThanOrEqual(10 + 1e-4);
    expect(deep.cut[i]).toBeGreaterThan(9.9);
  }
  expect(deep.lowest).toBe(0);
});

test("relief preview: the depth the preview uses is the depth the emitter commands", () => {
  // Same op, two blanks. The shallow end of the relief is untouched by how much
  // stock is underneath it — which is the property that broke, and the reason
  // `reliefImage` in gcode.ts and `rasRelief` must read one number.
  const thin = rampCarve(12, 19);
  const thick = rampCarve(30, 19);
  const shallowest = thin.cut[thin.cut.length - 1];
  expect(shallowest).toBeGreaterThan(0);
  expect(shallowest).toBeCloseTo(thick.cut[thick.cut.length - 1], 4);
});

/**
 * The emitter and the preview each decide whether a bit can carve a relief. They
 * were two hand-written tool lists agreeing by inspection; they now read one
 * predicate, and this is the behavioural guard on the pairing rather than on the
 * list. Getting it wrong shows the user a carve the program refuses to cut — or,
 * worse, the reverse.
 */
const overrides = (toolType: ToolType, steep: boolean): Partial<CAMOperation> => ({
  toolType,
  reliefSteepPass: steep,
  ...(toolType === "v-bit" ? { vAngle: 60 } : {}),
});

function programCarves(toolType: ToolType, steep: boolean): boolean {
  const id = solid(0);
  const doc = new CADDocument({ width: 60, height: 60 });
  doc.stockThickness = 10;
  doc.add(new RasterImageEntity(id, { x: 10, y: 10 }, 20, 20, 0));
  const op = reliefOp(
    [doc.entities.find((e) => e.type === "image")!.id],
    overrides(toolType, steep),
  );
  // Modal G-code: a constant-Z contour sets Z once and then emits G1 X Y with no
  // Z word, so requiring Z on the same line misses every contour move.
  return /^G1 (X|Y)-?[\d.]/m.test(generateGCode([op], doc));
}

test("preview and program agree on every tool type AND both steep-pass settings", () => {
  const tools: ToolType[] = ["ball-nose", "v-bit", "tapered-ball-nose", "end-mill", "drill"];
  for (const toolType of tools) {
    for (const steep of [false, true]) {
      const hm = setup(0, overrides(toolType, steep));
      const previewCarves = hm.stockT - Math.min(...hm.data) > 1e-6;
      const label = `${toolType} steep=${steep}`;

      expect(previewCarves, `preview vs program disagree for ${label}`).toBe(
        programCarves(toolType, steep),
      );
      expect(previewCarves, `${label} does not match the shared predicate`).toBe(
        reliefToolSupported({ toolType, reliefSteepPass: steep }),
      );
    }
  }
});

test("a flat end mill is admitted by the steep pass, and only by it", () => {
  // The whole point of the rule, stated as its own claim: the condition is the
  // PASS, not the bit. On the raster alone a flat tool posts a program that
  // travels the floor across the part; with the contours on it cuts the wall
  // square. See reliefToolSupported for the measurement.
  expect(reliefToolSupported({ toolType: "end-mill", reliefSteepPass: true })).toBe(true);
  expect(reliefToolSupported({ toolType: "end-mill", reliefSteepPass: false })).toBe(false);
  expect(reliefToolSupported({ toolType: "end-mill" })).toBe(false);

  // A ball-nose does not depend on the pass, and a drill is refused either way —
  // otherwise the test above could pass by making the flag decide everything.
  for (const steep of [false, true]) {
    expect(reliefToolSupported({ toolType: "ball-nose", reliefSteepPass: steep })).toBe(true);
    expect(reliefToolSupported({ toolType: "drill", reliefSteepPass: steep })).toBe(false);
  }
});
