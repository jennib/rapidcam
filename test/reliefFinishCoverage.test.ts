/**
 * After roughing, the finishing pass still finishes the WHOLE relief.
 *
 * It did not, from 1.9.0 to 3.5.0. The passes were flat planes counted up from the
 * deepest point of the relief, and every cell shallower than the first one was taken
 * for already cut: a third of an ordinary photo, and the whole of a tall model, came
 * off the machine with the steps roughing leaves. Nothing said so. The 3-D preview
 * stamps the finished surface straight from the picture and showed a smooth part.
 *
 * So these cut the posted program into a block and measure the block. The reference
 * is the same finishing toolpath with no roughing in front of it, which has no stock
 * to reason about and always covered everything: roughing first may save time, and
 * must not change the part.
 */
import { describe, expect, test } from "vitest";
import { generateGCode } from "../src/cam/gcode";
import { rasterizeStock } from "../src/cam/stockRasterizer";
import type { CAMOperation } from "../src/cam/types";
import { registerGrey, registerHeightfield } from "../src/core/imageManager";
import { CADDocument } from "../src/model/document";
import { RasterImageEntity } from "../src/model/entities";

const SIZE = 30; // mm, square
const PX = 150;
const CELL = 0.5; // mm, the simulated block
const N = SIZE / CELL;

const ROUGH = { diameter: 6, toolNumber: 9 };
const FINISH = { diameter: 3, toolNumber: 5 };
const STEPDOWN = 1.5;

/** A picture from a height in 0..1 (1 = the top of the stock) at each point of -1..1. */
function picture(height: (u: number, v: number) => number): Uint8Array {
  const g = new Uint8Array(PX * PX);
  for (let j = 0; j < PX; j++)
    for (let i = 0; i < PX; i++) {
      const h = height((2 * (i + 0.5)) / PX - 1, 1 - (2 * (j + 0.5)) / PX);
      g[j * PX + i] = Math.round(255 * Math.min(1, Math.max(0, h)));
    }
  return g;
}

interface Job {
  gray: Uint8Array;
  depth: number;
  model?: boolean;
  finishStepdown?: number;
}

function build(job: Job, roughFirst: boolean): CADDocument {
  const doc = new CADDocument({ width: SIZE, height: SIZE });
  doc.stockThickness = job.depth + 5;
  const id = job.model
    ? registerHeightfield("model", PX, PX, job.gray, { zRangeMM: job.depth })
    : registerGrey("photo", PX, PX, job.gray);
  const image = new RasterImageEntity(id, { x: 0, y: 0 }, SIZE, SIZE);
  doc.add(image);
  const shared = {
    side: "outside" as const,
    entityIds: [image.id],
    spindleSpeed: 18000,
    safeZ: 5,
    depth: -job.depth,
    stepover: 0.4,
  };
  const rough: CAMOperation = {
    ...shared,
    ...ROUGH,
    id: "rough",
    name: "Rough",
    type: "relief-rough",
    toolType: "end-mill",
    feedrate: 1500,
    plungeRate: 400,
    stepdown: STEPDOWN,
    finishAllowance: 0.2,
  };
  const finish: CAMOperation = {
    ...shared,
    ...FINISH,
    id: "finish",
    name: "Finish",
    type: "engrave",
    toolType: "ball-nose",
    feedrate: 1000,
    plungeRate: 300,
    stepdown: job.finishStepdown ?? STEPDOWN,
    rasterLineInterval: 0.5,
  };
  doc.operations = roughFirst ? [rough, finish] : [finish];
  return doc;
}

function post(job: Job, roughFirst: boolean): string {
  const doc = build(job, roughFirst);
  return generateGCode(doc.operations, doc);
}

/**
 * Cut a program into a block. Returns the block's surface (Z per cell, 0 = the top),
 * and the deepest the finishing bit ever bit into standing stock while feeding.
 */
function cut(program: string): { surface: Float64Array; bite: number } {
  const surface = new Float64Array(N * N);
  let bite = 0;
  let x = 0;
  let y = 0;
  let z = 99;
  let ball = true;
  const at = (px: number, py: number, pz: number, sideways: boolean): void => {
    const R = ball ? FINISH.diameter / 2 : ROUGH.diameter / 2;
    const lo = (v: number) => Math.max(0, Math.ceil((v - R) / CELL - 0.5));
    const hi = (v: number) => Math.min(N - 1, Math.floor((v + R) / CELL - 0.5));
    for (let r = lo(py); r <= hi(py); r++)
      for (let c = lo(px); c <= hi(px); c++) {
        const d2 = ((c + 0.5) * CELL - px) ** 2 + ((r + 0.5) * CELL - py) ** 2;
        if (d2 > R * R) continue;
        const bottom = pz + (ball ? R - Math.sqrt(R * R - d2) : 0);
        const was = surface[r * N + c];
        if (bottom >= was) continue;
        if (ball && sideways) bite = Math.max(bite, was - bottom);
        surface[r * N + c] = bottom;
      }
  };
  for (const line of program.split("\n")) {
    if (line.startsWith("; ---")) ball = line.includes("Engrave");
    if (!/^G[01] /.test(line)) continue;
    const word = (k: string, was: number): number => {
      const m = line.match(new RegExp(`${k}(-?[\\d.]+)`));
      return m ? Number(m[1]) : was;
    };
    const nx = word("X", x);
    const ny = word("Y", y);
    const nz = word("Z", z);
    if (line.startsWith("G1")) {
      const d = Math.hypot(nx - x, ny - y);
      const steps = Math.max(1, Math.ceil(d / 0.25));
      for (let i = 1; i <= steps; i++) {
        const t = i / steps;
        at(x + (nx - x) * t, y + (ny - y) * t, z + (nz - z) * t, d > 0);
      }
    }
    x = nx;
    y = ny;
    z = nz;
  }
  return { surface, bite };
}

/** The worst place where `got` stands proud of `want` (left uncut), and below it (gouged). */
function compare(got: Float64Array, want: Float64Array): { proud: number; gouged: number } {
  let proud = 0;
  let gouged = 0;
  for (let i = 0; i < got.length; i++) {
    proud = Math.max(proud, got[i] - want[i]);
    gouged = Math.max(gouged, want[i] - got[i]);
  }
  return { proud, gouged };
}

const dome = (u: number, v: number) => 1 - (u * u + v * v) / 2;
const ripples = (u: number, v: number) => 0.7 + 0.25 * Math.sin(5 * u) * Math.cos(4 * v);

const JOBS: [string, Job][] = [
  ["a photo at the default 3 mm", { gray: picture(dome), depth: 3 }],
  ["a deep photo", { gray: picture(dome), depth: 9 }],
  ["a model", { gray: picture(dome), depth: 9.6, model: true }],
  // The one that came out with no finishing at all: nothing on its surface is
  // anywhere near the bottom of the model.
  ["a tall model that is all near the top", { gray: picture(ripples), depth: 15, model: true }],
  // Passes of the two toolpaths that do not fall on the same depths.
  ["a finish with its own stepdown", { gray: picture(dome), depth: 7, finishStepdown: 0.8 }],
  // The foot of a wall: a run that stops at the last cell with stock under it
  // leaves a sliver standing between there and the wall.
  ["a cliff the roughing bit stands away from", { gray: picture((u) => (u < 0.2 ? 0.9 : 0.1)), depth: 8 }],
  // Narrower than one cell of roughing. Sampled as an average it read as mostly low
  // ground, and roughing cut 1.5 mm off the top of it.
  ["a thin raised line", { gray: picture((u) => (Math.abs(u) < 1 / SIZE ? 1 : 0.2)), depth: 5, model: true }],
];

describe("a relief is finished all over, roughed first or not", () => {
  for (const [name, job] of JOBS)
    test(name, () => {
      const alone = cut(post(job, false));
      const both = cut(post(job, true));
      // The control: the reference really did cut the relief, and roughing alone
      // would not pass for it.
      expect(Math.min(...alone.surface)).toBeLessThan(-1.5);
      const roughOnly = cut(post(job, true).split(/; --- Engrave/)[0]);
      expect(compare(roughOnly.surface, alone.surface).proud).toBeGreaterThan(0.5);

      const { proud, gouged } = compare(both.surface, alone.surface);
      expect(proud).toBeLessThan(0.05);
      expect(gouged).toBeLessThan(0.05);
    });
});

describe("the finishing bit takes no more than its stepdown", () => {
  for (const [name, job] of JOBS)
    test(name, () => {
      const { bite } = cut(post(job, true));
      // Over the edge of a roughing step the bit moves in a straight line from one
      // cell to the next while the stock drops sheer, so a little more is fair. A
      // whole second step is not.
      expect(bite).toBeLessThan((job.finishStepdown ?? STEPDOWN) + 0.6);
    });
});

test("the 3-D preview shows the roughing the program does", () => {
  // The thin raised line: the program leaves it standing, and a preview that samples
  // the picture its own way draws it cut down.
  const job = JOBS[JOBS.length - 1][1];
  const doc = build(job, true);
  const map = rasterizeStock([doc.operations[0]], doc);
  const perMM = map.gridW / map.stockW;
  const preview = (x: number, y: number): number =>
    map.data[Math.floor(y * perMM) * map.gridW + Math.floor(x * perMM)] - doc.stockThickness;
  const { surface } = cut(post(job, true).split(/; --- Engrave/)[0]);
  const program = (x: number, y: number): number =>
    surface[Math.floor(y / CELL) * N + Math.floor(x / CELL)];

  expect(program(SIZE / 2, SIZE / 2)).toBe(0);
  expect(preview(SIZE / 2, SIZE / 2)).toBeCloseTo(0, 5);
  // The control: both really did clear the low ground beside it.
  expect(program(4, SIZE / 2)).toBeLessThan(-2);
  expect(preview(4, SIZE / 2)).toBeCloseTo(program(4, SIZE / 2), 1);
});
