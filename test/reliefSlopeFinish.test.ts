/**
 * A relief's finishing pass leaves a slope as thick as it leaves flat ground: the
 * ridge a round bit cannot help leaving between two rows, and next to nothing else.
 *
 * It left up to 0.44 mm on a 44° slope, at the row spacing an imported model starts
 * with, where that ridge is 0.09 mm. Each sample of the surface was taken for a flat
 * block one row spacing wide and the bit kept clear of the block's near edge, which
 * is right beside a wall and lifts the bit half a row's worth of climb on a slope.
 *
 * So these cut the posted program into a block and measure the block against the
 * shape that was asked for.
 */
import { beforeAll, describe, expect, test } from "vitest";
import { generateGCode } from "../src/cam/gcode";
import { rasterizeStock } from "../src/cam/stockRasterizer";
import { stlHeightfield } from "../src/cam/stlHeightfield";
import type { CAMOperation } from "../src/cam/types";
import { registerGrey, registerHeightfield } from "../src/core/imageManager";
import { parseSTL } from "../src/io/stlImport";
import { CADDocument } from "../src/model/document";
import { RasterImageEntity } from "../src/model/entities";
import { carveBall, type CarvedBlock } from "./carveProgram";
import { binarySTL, hemisphere } from "./stlFixtures";

const SIZE = 40; // mm, square
const BALL = 1.5; // radius of the finishing bit
const ROWS = 0.6; // what an imported model sets up by itself
const CELL = 0.1;
const DOME = 20; // radius of the dome

type Height = (x: number, y: number) => number; // mm, 0 = the top of the stock

const dome: Height = (x, y) =>
  Math.sqrt(Math.max(0, DOME ** 2 - (x - SIZE / 2) ** 2 - (y - SIZE / 2) ** 2)) - DOME;

function post(imageId: string, depth: number, over: Partial<CAMOperation> = {}) {
  const doc = new CADDocument({ width: SIZE, height: SIZE });
  doc.stockThickness = depth + 5;
  const image = new RasterImageEntity(imageId, { x: 0, y: 0 }, SIZE, SIZE);
  doc.add(image);
  doc.operations = [
    {
      id: "finish",
      name: "Finish",
      type: "engrave",
      side: "outside",
      entityIds: [image.id],
      toolType: "ball-nose",
      toolNumber: 1,
      diameter: BALL * 2,
      spindleSpeed: 18000,
      feedrate: 1200,
      plungeRate: 300,
      safeZ: 5,
      depth: -depth,
      stepdown: depth,
      stepover: 0.4,
      rasterLineInterval: ROWS,
      ...over,
    },
  ];
  return { doc, program: generateGCode(doc.operations, doc) };
}

const carve = (program: string): CarvedBlock =>
  carveBall(program, { width: SIZE, height: SIZE, cell: CELL, ballRadius: BALL });

/**
 * Waves in a picture, running along one axis, as steep as 45° halfway down. Wide enough
 * at the bottom for the bit to fit in with room to spare, and clear of the whitest
 * tones, which a picture keeps for its background.
 */
const wave = (axis: "x" | "y"): Height => (x, y) => -5.2 - 4 * Math.sin((axis === "x" ? x : y) / 4);
const WAVE_DEPTH = 10;

/** A shape as a greyscale picture: white is the top, black is `depth` down. */
function picture(height: Height, depth: number, px = 400): string {
  const g = new Uint8Array(px * px);
  for (let j = 0; j < px; j++)
    for (let i = 0; i < px; i++) {
      const z = height(((i + 0.5) * SIZE) / px, SIZE - ((j + 0.5) * SIZE) / px);
      g[j * px + i] = Math.round(255 * Math.min(1, Math.max(0, 1 + z / depth)));
    }
  return registerGrey("picture", px, px, g);
}

/**
 * The ridge a ball leaves between rows `ROWS` apart on ground of this slope, measured
 * straight up. Rows lie farther apart along a slope than they do on the flat, and a
 * ridge that stands square to the slope is taller again when measured upright.
 */
function ridge(deg: number): number {
  const cos = Math.cos((deg * Math.PI) / 180);
  return (BALL - Math.sqrt(BALL ** 2 - (ROWS / cos / 2) ** 2)) / cos;
}

/** Most wood left, and deepest cut below, in a 1 mm square round a point. */
function look(block: CarvedBlock, want: Height, x: number, y: number) {
  let left = -Infinity;
  let under = -Infinity;
  for (let dy = -0.5; dy <= 0.5; dy += CELL)
    for (let dx = -0.5; dx <= 0.5; dx += CELL) {
      const cx = (Math.floor((x + dx) / CELL) + 0.5) * CELL;
      const cy = (Math.floor((y + dy) / CELL) + 0.5) * CELL;
      const d = block.at(cx, cy) - want(cx, cy);
      left = Math.max(left, d);
      under = Math.max(under, -d);
    }
  return { left, under };
}

/**
 * What is allowed on top of the ridge, mm. The picture stores height in 255 steps: that
 * is half a step of rounding, the half step the bit keeps clear because of it, and half
 * a step between one sample and the next. And the program moves the bit in steps the
 * size of the flat-ground ridge.
 */
const steps = (depth: number): number => (1.5 * depth) / 255 + ridge(0);
/** The deepest cut below the shape, mm: what the carved block itself is measured to. */
const TOO_DEEP = 0.02;

const DIRECTIONS: [string, number][] = [
  ["across the rows", 90],
  ["along the rows", 0],
  ["at an angle to the rows", 45],
];

describe("wood left on the slopes of a dome", () => {
  const blocks = new Map<string, CarvedBlock>();
  beforeAll(() => {
    const hf = stlHeightfield(parseSTL(binarySTL(hemisphere(DOME, 96, 192))), { cellMM: 0.1 });
    const model = registerHeightfield("dome", hf.width, hf.height, hf.gray, { zRangeMM: DOME });
    blocks.set("a model", carve(post(model, DOME).program));
    blocks.set("a model with the steep walls split off", carve(post(model, DOME, { reliefSteepPass: true }).program));
  });

  for (const kind of ["a model", "a model with the steep walls split off"])
    for (const [name, dir] of DIRECTIONS)
      test(`${kind}, ${name}`, () => {
        const block = blocks.get(kind) as CarvedBlock;
        const a = (dir * Math.PI) / 180;
        for (const slope of [0, 10, 24, 37, 44]) {
          const r = DOME * Math.sin((slope * Math.PI) / 180);
          for (const s of [1, -1]) {
            const x = SIZE / 2 + s * r * Math.cos(a);
            const y = SIZE / 2 + s * r * Math.sin(a);
            const { left, under } = look(block, dome, x, y);
            expect(left, `wood left at ${slope}°`).toBeLessThan(ridge(slope) + steps(DOME));
            expect(under, `cut too deep at ${slope}°`).toBeLessThan(TOO_DEEP);
          }
        }
        // The control: the block really was cut down to the dome, not merely near it.
        expect(block.at(SIZE / 2 + 14, SIZE / 2)).toBeLessThan(-5);
      });
});

describe("wood left on the slopes of a picture", () => {
  for (const [name, axis] of [
    ["across the rows", "y"],
    ["along the rows", "x"],
  ] as const)
    for (const steep of [false, true])
      test(`${name}${steep ? ", with the steep walls split off" : ""}`, () => {
        const want = wave(axis);
        const block = carve(
          post(picture(want, WAVE_DEPTH), WAVE_DEPTH, { reliefSteepPass: steep }).program,
        );
        // Rows that run up and down a slope stay as close together as on the flat, and
        // the same ridge is only taller for being measured upright. The contours that
        // take over at 45° lie across the slope whichever way it faces.
        const allowed =
          (axis === "y" || steep ? ridge(45) : ridge(0) * Math.SQRT2) + steps(WAVE_DEPTH);
        let left = -Infinity;
        let under = -Infinity;
        for (const { x, y, z } of block.cells()) {
          if (Math.min(x, y, SIZE - x, SIZE - y) < 2) continue;
          left = Math.max(left, z - want(x, y));
          under = Math.max(under, want(x, y) - z);
        }
        expect(left).toBeLessThan(allowed);
        expect(under).toBeLessThan(TOO_DEEP);
      });
});

/**
 * A step in the picture is not a slope. Going by the middle of a sample there would
 * shave the edge, and a low step is the easy one to mistake.
 *
 * The edge of a tall wall is shaved all the same, by the straight move from the dot on
 * top of it to the dot beside it. Here that is 1.0 mm down, a fraction of a millimetre
 * in; it was 1.15. Keeping clear of it altogether is what makes raised lines fat.
 */
describe("a step keeps its edge", () => {
  const edge = (x: number, y: number): number => x * 0.96 + y * 0.28 - 25; // mm past it
  for (const [name, depth, low, tooDeep] of [
    ["a low step", 3, 0.85, TOO_DEEP],
    ["a wall", 12, 0.1, 1.05],
  ] as const)
    test(name, () => {
      const want: Height = (x, y) => ((edge(x, y) > 0 ? 0.9 : low) - 1) * depth;
      const block = carve(post(picture(want, depth), depth).program);
      let under = -Infinity;
      let left = -Infinity;
      for (const { x, y, z } of block.cells()) {
        if (Math.min(x, y, SIZE - x, SIZE - y) < 2) continue;
        // The edge itself is somewhere within a pixel, across its corner.
        if (edge(x, y) > 0.15) under = Math.max(under, want(x, y) - z);
        // Clear of the bit's radius and a row, the floor is down where it should be.
        if (edge(x, y) < -(BALL + ROWS)) left = Math.max(left, z - want(x, y));
      }
      expect(under).toBeLessThan(tooDeep);
      expect(left).toBeLessThan(ridge(0) + steps(depth));
    });
});

test("the 3D preview shows the slopes the program cuts", () => {
  const want = wave("y");
  const { doc, program } = post(picture(want, WAVE_DEPTH), WAVE_DEPTH);
  const block = carve(program);
  const seen = rasterizeStock(doc.operations, doc);
  let apart = 0;
  let sum = 0;
  let n = 0;
  for (let j = 0; j < seen.gridH; j++)
    for (let i = 0; i < seen.gridW; i++) {
      const x = ((i + 0.5) * seen.stockW) / seen.gridW;
      const y = ((j + 0.5) * seen.stockH) / seen.gridH;
      if (Math.min(x, y, SIZE - x, SIZE - y) < 2) continue;
      const d = seen.data[j * seen.gridW + i] - seen.stockT - block.at(x, y);
      apart = Math.max(apart, Math.abs(d));
      sum += d;
      n++;
    }
  expect(n).toBeGreaterThan(1000);
  expect(Math.abs(sum / n)).toBeLessThan(0.01);
  // At any one place it is a cell of the preview out, which on a 45° slope is as much height.
  expect(apart).toBeLessThan(seen.stockW / seen.gridW + 0.01);
});

/**
 * The bit cannot stand closer to a wall than its own flank lets it, and between two dots
 * it needs some room more. Too much of that and raised lettering comes out fat. The
 * limits are what the pass left when it kept clear of every sample by half a row.
 */
describe("a raised line stays as narrow as the bit can leave it", () => {
  // 1 mm wide, 2.7 mm high, 6 mm apart, slanted to the rows.
  const across = (x: number, y: number): number => Math.abs(((x * 0.9 + 0.43 * y) % 6) - 3);
  const want: Height = (x, y) => (across(x, y) < 0.5 ? -0.03 : -2.7);
  for (const [rows, limit] of [
    [0.6, 1.76],
    [0.3, 1.48],
  ])
    test(`rows ${rows} mm apart`, () => {
      const id = picture(want, 3);
      const { program } = post(id, 3, { rasterLineInterval: rows });
      let high = 0;
      let line = 0;
      for (const { x, y, z } of carve(program).cells()) {
        if (Math.min(x, y, SIZE - x, SIZE - y) < 2) continue;
        if (z > -1.5) high++;
        if (want(x, y) > -1.5) line++;
      }
      expect(line).toBeGreaterThan(10_000);
      expect(high / line, "width at half height, mm").toBeLessThan(limit);
      expect(high / line, "the line is there at all").toBeGreaterThan(1);
    });
});

/** Closer rows cost cutting time, and what they buy is less wood left. On any slope. */
describe("closer rows leave less wood on a slope", () => {
  const cone =
    (deg: number): Height =>
    (x, y) =>
      Math.max(
        -10,
        Math.min(0, (11 - Math.hypot(x - SIZE / 2, y - SIZE / 2)) * Math.tan((deg * Math.PI) / 180) - 10),
      );
  for (const [name, want] of [
    ["waves", wave("y")],
    ["a 45° cone", cone(45)],
    ["a 60° cone", cone(60)],
  ] as const)
    test(name, () => {
      const px = 800;
      const model = new Uint8Array(px * px);
      for (let j = 0; j < px; j++)
        for (let i = 0; i < px; i++)
          model[j * px + i] = Math.round(
            255 * (1 + want(((i + 0.5) * SIZE) / px, SIZE - ((j + 0.5) * SIZE) / px) / 10),
          );
      const id = registerHeightfield("slope", px, px, model, { zRangeMM: 10 });
      const mean = (rows: number): number => {
        let sum = 0;
        let n = 0;
        for (const { x, y, z } of carve(post(id, 10, { rasterLineInterval: rows }).program).cells()) {
          if (Math.hypot(x - SIZE / 2, y - SIZE / 2) > 10) continue;
          sum += Math.max(0, z - want(x, y));
          n++;
        }
        return sum / n;
      };
      const wide = mean(0.6);
      const close = mean(0.29); // an exact 0.3 does not fit 40 mm, and comes out a hair wider
      expect(wide).toBeGreaterThan(0); // the control: there is a ridge to measure
      expect(close).toBeLessThan(wide * 0.75);
    });
});
