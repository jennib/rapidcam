/**
 * "We do not get vertical walls when they are called for."
 *
 * Three claims stacked, with different answers. Measured end to end through
 * `generateGCode` on a 20 mm box standing on a plate — the shipped program, not
 * the field behind it.
 *
 * ## Two traps this probe fell into first, both of which framed the app
 *
 * **`reliefSteepPass` defaults to false.** The contours that finish a wall exist
 * only under that flag — `steepSplit` returns `"off"` without it. An op built
 * without setting it measures the raster alone, which is not the feature.
 *
 * **G-code is MODAL.** A constant-Z contour sets Z once and then emits `G1 X Y`
 * with no Z word at all. Matching `G1 X.. Y.. Z..` on one line therefore sees
 * every raster move and NO contour move — which is precisely how an earlier
 * version of this file concluded that a vertical wall gets no passes.
 *
 * Both made the app look broken when it was not. The parser below tracks modal
 * state, and the flag is a parameter so the difference is visible rather than
 * assumed.
 *
 * Run: npx tsx scripts/vertical-wall-probe.ts
 */
import { generateGCode } from "../src/cam/gcode";
import { stlHeightfield } from "../src/cam/stlHeightfield";
import type { CAMOperation, ToolType } from "../src/cam/types";
import { registerHeightfield } from "../src/core/imageManager";
import { parseSTL } from "../src/io/stlImport";
import { CADDocument } from "../src/model/document";
import { RasterImageEntity } from "../src/model/entities";
import { cuttingMoves, type GMove } from "../test/gcodeMoves";
import { binarySTL, box } from "../test/stlFixtures";

const PLATE = 60; // mm square base plate, 1mm thick
const WALL_LO = 20; // the box spans 20..40 in X and Y
const BOX_H = 20; // mm tall, vertical sides
const TOOL_D = 3;

/** A 20mm box standing on a thin plate: four vertical walls, ground all round. */
function walledBox(): number[][] {
  return [...box(0, 0, 0, PLATE, PLATE, 1), ...box(WALL_LO, WALL_LO, 0, 40, 40, BOX_H)];
}

function program(
  toolType: ToolType,
  stepover: number,
  steep: boolean,
): { moves: GMove[]; depth: number; notes: string[] } {
  const hf = stlHeightfield(parseSTL(binarySTL(walledBox())), {
    up: "+Z",
    scale: 1,
    quality: "standard",
  });
  const depth = hf.zMaxMM - hf.zMinMM;
  const id = registerHeightfield("wall", hf.width, hf.height, hf.gray, { zRangeMM: depth });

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
    reliefSteepPass: steep,
  };

  const g = generateGCode([op], doc);
  const notes = (g.match(/^;.*(steep|NOTE).*$/gm) ?? []).map((l) => l.trim());
  return { moves: cuttingMoves(g), depth, notes };
}

function report(toolType: ToolType, stepover: number, steep: boolean): void {
  const { moves, depth, notes } = program(toolType, stepover, steep);
  const top = moves.filter((m) => m.z > -1).length;
  // The WALL band is the whole question: a raster following a surface cannot
  // machine a vertical face, so anything here is the constant-Z contours.
  const wall = moves.filter((m) => m.z <= -1 && m.z >= -(depth - 2)).length;
  const ground = moves.filter((m) => m.z < -(depth - 2)).length;

  console.log(`\n${"=".repeat(72)}`);
  console.log(
    `${toolType}  ⌀${TOOL_D}  stepover ${stepover}mm  reliefSteepPass=${steep}  ` +
      `(${moves.length} cutting moves)`,
  );
  console.log(
    `  top(>-1mm)=${top}   WALL(-1..-${(depth - 2).toFixed(0)})=${wall}   ground=${ground}`,
  );
  for (const nt of notes) console.log(`  ${nt.slice(0, 150)}`);

  // The distinct Z levels inside the wall band: one per contour ring if the
  // steep pass is doing its job, none if the raster is on its own.
  const levels = new Set(
    moves.filter((m) => m.z <= -1 && m.z >= -(depth - 2)).map((m) => Math.round(m.z * 100) / 100),
  );
  console.log(`  distinct Z levels on the wall: ${levels.size}`);
}

/**
 * Refuse to report unless a fact this probe is certain of still holds.
 *
 * Every wrong finding this file has produced came from the READER, not the app —
 * an unset `reliefSteepPass`, and a Z-requiring regex — and both failed by
 * showing NOTHING, which reads as "the feature is broken" rather than as "the
 * measurement is broken". A control that must be non-empty separates those two,
 * and it is the check neither earlier version had.
 */
function assertBaseline(): void {
  const { moves, depth } = program("ball-nose", 0.4, true);
  const wall = moves.filter((m) => m.z <= -1 && m.z >= -(depth - 2));
  const levels = new Set(wall.map((m) => Math.round(m.z * 100) / 100));
  const fail = (why: string): never => {
    throw new Error(
      `BASELINE FAILED: ${why}.
` +
        "A ball-nose with the steep pass on MUST machine this wall. Reading nothing " +
        "here means the probe is broken, not the emitter — check that the op sets " +
        "reliefSteepPass and that the parser tracks modal Z. Every number this file " +
        "would print is void until this passes.",
    );
  };
  if (moves.length === 0) fail("no cutting moves parsed at all");
  if (wall.length < 100) fail(`only ${wall.length} moves on the wall`);
  if (levels.size < 10) fail(`only ${levels.size} distinct Z levels on the wall`);
  console.log(
    `baseline ok: ball-nose + steep pass puts ${wall.length} moves across ` +
      `${levels.size} Z levels on the wall.`,
  );
}

assertBaseline();
console.log("A 20mm box on a plate: four vertical walls, ground all round.");
report("ball-nose", 0.4, false); // what the first version of this probe measured
report("ball-nose", 0.4, true); // the steep contours actually switched on
report("ball-nose", 0.15, true);
report("end-mill", 0.4, false); // refused: the raster alone cannot use a flat tool
report("end-mill", 0.4, true); // admitted by the steep pass, and cuts the wall square
