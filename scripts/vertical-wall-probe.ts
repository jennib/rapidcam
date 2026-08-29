/**
 * "We do not get vertical walls when they are called for."
 *
 * A height map stores one Z per cell, so the claim that it cannot hold a vertical
 * face is easy to make and easy to get wrong. `steep.ts` already splits at
 * slope > 45° and machines everything above it with CONTOURS rather than the
 * raster, and a vertical wall is infinitely steep — so the wall is not ignored,
 * and the question is what actually comes out.
 *
 * Measured end to end, through `generateGCode`, on a 20 mm box standing on a
 * plate: the shipped program, not the field behind it. Two things are separated
 * that the complaint runs together:
 *
 *   1. WHERE the wall lands — an error in the grid, bounded by the cell size.
 *   2. HOW SQUARE it is — an error in the TOOL, bounded by its own geometry.
 *      A ball-nose is a hemisphere: it physically cannot cut an inside corner
 *      sharper than its radius, so it leaves a fillet at the foot of every wall
 *      no matter how fine the grid is. A flat end mill can.
 *
 * Run: npx tsx scripts/vertical-wall-probe.ts
 */
import { generateGCode } from "../src/cam/gcode";
import type { CAMOperation, ToolType } from "../src/cam/types";
import { stlHeightfield } from "../src/cam/stlHeightfield";
import { registerHeightfield } from "../src/core/imageManager";
import { CADDocument } from "../src/model/document";
import { RasterImageEntity } from "../src/model/entities";
import { parseSTL } from "../src/io/stlImport";
import { binarySTL } from "../test/stlFixtures";

/** An axis-aligned box as 12 triangles. Local so this probe stands alone. */
function box(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number): number[][] {
  const v = [
    [x0, y0, z0],
    [x1, y0, z0],
    [x1, y1, z0],
    [x0, y1, z0],
    [x0, y0, z1],
    [x1, y0, z1],
    [x1, y1, z1],
    [x0, y1, z1],
  ];
  const q = (a: number, b: number, c: number, d: number): number[][] => [
    [...v[a], ...v[b], ...v[c]],
    [...v[a], ...v[c], ...v[d]],
  ];
  return [
    ...q(0, 3, 2, 1),
    ...q(4, 5, 6, 7),
    ...q(0, 1, 5, 4),
    ...q(1, 2, 6, 5),
    ...q(2, 3, 7, 6),
    ...q(3, 0, 4, 7),
  ];
}

const PLATE = 60; // mm square
const WALL_LO = 20; // the box spans 20..40 in X and Y
const WALL_HI = 40;
const BOX_H = 20; // mm tall, vertical sides
const TOOL_D = 3;

/** A 20mm box standing on a thin plate: four vertical walls, and ground around them. */
function walledBox(): number[][] {
  return [...box(0, 0, 0, PLATE, PLATE, 1), ...box(WALL_LO, WALL_LO, 0, WALL_HI, WALL_HI, BOX_H)];
}

interface Move {
  x: number;
  y: number;
  z: number;
}

function program(toolType: ToolType, stepover: number): { moves: Move[]; depth: number } {
  const mesh = parseSTL(binarySTL(walledBox()));
  const hf = stlHeightfield(mesh, { up: "+Z", scale: 1, quality: "standard" });
  const depth = hf.zMaxMM - hf.zMinMM;
  const id = registerHeightfield(`wall-${toolType}`, hf.width, hf.height, hf.gray, {
    zRangeMM: depth,
  });

  const doc = new CADDocument({ width: 200, height: 200 });
  doc.stockThickness = depth;
  doc.add(new RasterImageEntity(id, { x: 0, y: 0 }, hf.widthMM, hf.heightMM, 0));
  const entId = doc.entities.find((e) => e.type === "image")!.id;

  const op: CAMOperation = {
    id: "r1",
    name: "relief",
    type: "engrave",
    entityIds: [entId],
    side: "outside",
    toolType,
    toolNumber: 1,
    diameter: TOOL_D,
    feedrate: 1500,
    plungeRate: 300,
    spindleSpeed: 18000,
    safeZ: 5,
    depth: -depth,
    stepdown: depth,
    stepover,
    rasterLineInterval: stepover,
    rasterDotPitch: stepover,
  };

  const g = generateGCode([op], doc);
  const moves = [...g.matchAll(/G1 X(-?[\d.]+) Y(-?[\d.]+) Z(-?[\d.]+)/g)].map((m) => ({
    x: +m[1],
    y: +m[2],
    z: +m[3],
  }));
  return { moves, depth };
}

/**
 * The deepest Z commanded near each X, along the band through the model's middle.
 * The floor of the cut is what the part measures, so the deepest pass at each X
 * is the surface — not the average, and not the first pass over it.
 */
function floorProfile(moves: Move[], bandMM = 1.5): Map<number, number> {
  const mid = PLATE / 2;
  const floor = new Map<number, number>();
  const put = (x: number, z: number) => {
    const key = Math.round(x * 20) / 20; // 0.05mm buckets
    const cur = floor.get(key);
    if (cur === undefined || z < cur) floor.set(key, z);
  };
  // Walk the SEGMENTS, not their endpoints. Equal-Z runs are collinear-merged in
  // the emitted program, so a flat stretch is two points however long it is —
  // sampling endpoints alone reads a 60mm floor as a handful of columns and makes
  // any cross-section drawn from it a fiction.
  for (let i = 1; i < moves.length; i++) {
    const a = moves[i - 1];
    const b = moves[i];
    if (Math.abs(a.y - mid) > bandMM && Math.abs(b.y - mid) > bandMM) continue;
    const span = Math.abs(b.x - a.x);
    const steps = Math.max(1, Math.ceil(span / 0.05));
    for (let k = 0; k <= steps; k++) {
      const t = k / steps;
      put(a.x + (b.x - a.x) * t, a.z + (b.z - a.z) * t);
    }
  }
  return floor;
}

/** Where the cut floor crosses half the wall height, scanning outward→in. */
function wallCrossing(floor: Map<number, number>, depth: number): number {
  const xs = [...floor.keys()].sort((a, b) => a - b);
  const halfway = -(depth - BOX_H / 2 - 1); // Z of the wall's midpoint
  let prev: number | null = null;
  for (const x of xs) {
    const z = floor.get(x)!;
    if (prev !== null && z >= halfway) return x;
    if (z < halfway) prev = x;
  }
  return Number.NaN;
}

function report(toolType: ToolType, stepover: number): void {
  const { moves, depth } = program(toolType, stepover);
  const floor = floorProfile(moves);
  const xs = [...floor.keys()].sort((a, b) => a - b);

  const cross = wallCrossing(floor, depth);
  console.log(`\n${"=".repeat(70)}`);
  console.log(`${toolType}  ⌀${TOOL_D}  stepover ${stepover} mm   (${moves.length} moves)`);
  console.log(`  true wall at x = ${WALL_LO}`);
  // NOT an error: this is the tool CENTRE, and a gouge-corrected path is meant
  // to hold the centre one radius clear of the wall. Reported against R for that
  // reason — a standoff of R is the path being right, not wrong.
  const R = TOOL_D / 2;
  console.log(`  tool CENTRE crosses mid-height at x = ${cross.toFixed(2)}`);
  console.log(`    standoff from the wall ${(WALL_LO - cross).toFixed(2)} mm, vs tool radius ${R.toFixed(2)} mm`);
  console.log(`    => ${Math.abs(WALL_LO - cross - R) < 0.25 ? "as it should be: the centre holds one radius clear" : "NOT the expected radius standoff"}`);

  // Draw the cross-section: X across, Z down.
  const lo = WALL_LO - 6;
  const hi = WALL_LO + 6;
  const cols = xs.filter((x) => x >= lo && x <= hi);
  const rowsHigh = 16;
  console.log(`\n  cross-section through the wall, x ${lo}..${hi} mm:`);
  for (let r = 0; r < rowsHigh; r++) {
    const zTop = -(depth * r) / rowsHigh;
    const zBot = -(depth * (r + 1)) / rowsHigh;
    let line = "";
    for (const x of cols) {
      const z = floor.get(x)!;
      line += z <= zTop && z > zBot ? "#" : " ";
    }
    console.log(`   |${line}|`);
  }
}

console.log("A 20mm box on a plate: four vertical walls, ground all round.");
report("ball-nose", 0.4);
report("ball-nose", 0.15);
// The tool that COULD leave a square wall, for comparison.
report("end-mill", 0.4);
