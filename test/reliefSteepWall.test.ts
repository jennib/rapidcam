/**
 * Does a vertical wall actually get machined, and by which tools?
 *
 * This pins the table in `reliefToolSupported`'s doc comment. It was prose
 * citing a script, and the script was wrong twice — `reliefSteepPass` left unset
 * (so the contours never existed) and a Z-requiring regex (so the contours were
 * invisible even once they did). Both errors said "the wall is not cut", and one
 * of them reached `main` as a claim about the code.
 *
 * A sentence in a doc comment cannot fail. This can.
 */
import { describe, expect, test } from "vitest";
import { generateGCode } from "../src/cam/gcode";
import { stlHeightfield } from "../src/cam/stlHeightfield";
import type { CAMOperation, ToolType } from "../src/cam/types";
import { registerHeightfield } from "../src/core/imageManager";
import { parseSTL } from "../src/io/stlImport";
import { CADDocument } from "../src/model/document";
import { RasterImageEntity } from "../src/model/entities";
import { cuttingMoves } from "./gcodeMoves";
import { binarySTL, box } from "./stlFixtures";

const PLATE = 60;
const BOX_H = 20;

/** A 20mm box on a 1mm plate: four vertical walls with ground all round them. */
function walledBoxProgram(toolType: ToolType, steep: boolean): { g: string; depth: number } {
  const tris = [...box(0, 0, 0, PLATE, PLATE, 1), ...box(20, 20, 0, 40, 40, BOX_H)];
  const hf = stlHeightfield(parseSTL(binarySTL(tris)), { up: "+Z", scale: 1, cellMM: 0.5 });
  const depth = hf.zMaxMM - hf.zMinMM;
  const id = registerHeightfield("wall-test", hf.width, hf.height, hf.gray, { zRangeMM: depth });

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
    diameter: 3,
    feedrate: 1500,
    plungeRate: 300,
    spindleSpeed: 18000,
    safeZ: 5,
    depth: -depth,
    stepdown: depth,
    stepover: 0.5,
    rasterLineInterval: 0.5,
    rasterDotPitch: 0.5,
    reliefSteepPass: steep,
  };
  return { g: generateGCode([op], doc), depth };
}

/** Cutting moves on the wall face — between the box top and the ground. */
function wallMoves(g: string, depth: number) {
  return cuttingMoves(g).filter((m) => m.z <= -1 && m.z >= -(depth - 2));
}

describe("a vertical wall, through the shipped emitter", () => {
  test("the steep pass is what machines it — off, the raster leaves it untouched", () => {
    const off = walledBoxProgram("ball-nose", false);
    const on = walledBoxProgram("ball-nose", true);

    const bare = wallMoves(off.g, off.depth);
    const cut = wallMoves(on.g, on.depth);
    const levelsOf = (ms: { z: number }[]) => new Set(ms.map((m) => Math.round(m.z * 100) / 100));

    // A raster follows a surface; it cannot descend a vertical face. It is not
    // literally zero — the wall crosses a cell or two, and those samples land
    // partway down it — so the claim is stated as the gap rather than as an
    // absolute, which also keeps it true at any grid resolution.
    expect(bare.length).toBeLessThan(cut.length / 20);
    expect(levelsOf(bare).size).toBeLessThan(10);

    // With the contours on, the wall is finished by constant-Z rings. Both halves
    // matter: asserting only the "off" side is satisfied by an emitter that cuts
    // nothing at all.
    expect(cut.length).toBeGreaterThan(100);
    expect(levelsOf(cut).size).toBeGreaterThan(10);
  });

  test("THE READER: the wall moves are the ones a Z-requiring regex cannot see", () => {
    // The bug that produced a wrong finding, pinned so it cannot come back
    // quietly. A constant-Z contour sets Z once and then emits G1 X Y, so a
    // parser demanding X, Y and Z on one line reports this wall as untouched.
    const { g, depth } = walledBoxProgram("ball-nose", true);
    expect(wallMoves(g, depth).length).toBeGreaterThan(100);

    const zRequiring = [...g.matchAll(/G1 X(-?[\d.]+) Y(-?[\d.]+) Z(-?[\d.]+)/g)]
      .map((m) => Number(m[3]))
      .filter((z) => z <= -1 && z >= -(depth - 2));
    expect(zRequiring).toHaveLength(0);
  });

  test("a flat end mill machines the wall exactly as well, once the pass is on", () => {
    // The reason the tool gate is conditioned on the pass rather than the bit.
    const ball = walledBoxProgram("ball-nose", true);
    const flat = walledBoxProgram("end-mill", true);

    const ballWall = wallMoves(ball.g, ball.depth);
    const flatWall = wallMoves(flat.g, flat.depth);
    expect(flatWall.length).toBeGreaterThan(100);
    // The contours are the same rings — the tool changes what the corner at the
    // foot of the wall looks like, not where the wall is.
    expect(flatWall.length).toBe(ballWall.length);

    // Control: without the pass the flat tool is refused outright, so this is
    // not passing because the tool type is ignored.
    expect(walledBoxProgram("end-mill", false).g).toMatch(/needs the steep contour pass/);
  });
});
