/**
 * Programmatic builder for the facing/surfacing example.
 *
 * Facing is the one operation that selects nothing: `isValidFor` refuses every
 * entity and the op ships with an empty `entityIds`, because its extent comes
 * from the BLANK rather than from anything you drew. An example therefore has
 * to show it in a sequence, or there is nothing on screen to look at — so this
 * is the real workflow it belongs to: a rough-sawn board arrives cupped and
 * over-thickness, you skim it flat, and only then do you cut a part out of it.
 *
 * The blank is an explicit `stockRect`, not the whole sheet. That is the point
 * the facing pass depends on: `stockBox()` reads the blank, so the skim covers
 * the material and not the drawing area around it.
 *
 * Deliberately NOT a spoilboard pass (`faceTarget: "bed"`). That needs the
 * machine's bed size from Machine Settings, which no `.rcam` carries, so the
 * op would post as a skipped NOTE. It is also refused in the same program as
 * cutting toolpaths — one Z zero cannot be right for both.
 *
 * Run:  npx tsx scripts/build-surfaced-sign-blank.ts
 */
import type { CAMOperation } from "../src/cam/types";
import { makeConstraint } from "../src/model/constraints";
import { makeDimension } from "../src/model/dimensions";
import { CADDocument } from "../src/model/document";
import { RectEntity } from "../src/model/entities";
import { writeExample } from "./writeExample";

const BLANK_W = 200; // the rough board
const BLANK_H = 120;
const M = 10; // sheet margin around the blank
const STOCK = 20; // board thickness before skimming
const SKIM = 1; // how much comes off the top

const PART_W = 160; // the sign blank cut from it
const PART_H = 90;
const CORNER = 10;

const doc = new CADDocument({ width: BLANK_W + 2 * M, height: BLANK_H + 2 * M }, "mm");
doc.stockThickness = STOCK;
doc.postProcessor = "grbl";
// The blank sits inside the sheet. Facing takes its extent from THIS.
doc.stockRect = { x: M, y: M, width: BLANK_W, height: BLANK_H };

const px = M + (BLANK_W - PART_W) / 2;
const py = M + (BLANK_H - PART_H) / 2;
const part = doc.add(new RectEntity({ x: px, y: py }, { x: px + PART_W, y: py + PART_H }));
part.cornerRadii = [CORNER, CORNER, CORNER, CORNER];

doc.addConstraint(
  makeConstraint("fixedPoint", { points: [{ entityId: part.id, key: "bl" }], params: [px, py] }),
);
doc.addDimension(
  makeDimension("horizontal", {
    points: [
      { entityId: part.id, key: "bl" },
      { entityId: part.id, key: "br" },
    ],
    value: PART_W,
    offset: -14,
  }),
);
doc.addDimension(
  makeDimension("vertical", {
    points: [
      { entityId: part.id, key: "bl" },
      { entityId: part.id, key: "tl" },
    ],
    value: PART_H,
    offset: -14,
  }),
);

doc.tools.push(
  {
    id: "tool-surf-25",
    name: "25mm Surfacing Bit",
    toolType: "end-mill",
    diameter: 25,
    feedrate: 3000,
    plungeRate: 500,
    spindleSpeed: 15000,
    safeZ: 5,
  },
  {
    id: "tool-em-6",
    name: "6mm End Mill",
    toolType: "end-mill",
    diameter: 6,
    feedrate: 1200,
    plungeRate: 300,
    spindleSpeed: 18000,
    safeZ: 5,
  },
);

const ops: CAMOperation[] = [
  {
    id: "op1",
    name: "Skim the blank flat",
    type: "face",
    // Empty on purpose: a facing op has no geometry, and adding some would not
    // change where it cuts.
    entityIds: [],
    side: "inside",
    toolId: "tool-surf-25",
    toolType: "end-mill",
    toolNumber: 1,
    diameter: 25,
    feedrate: 3000,
    plungeRate: 500,
    spindleSpeed: 15000,
    safeZ: 5,
    depth: -SKIM,
    stepdown: SKIM,
    stepover: 0.6, // a surfacing bit is flat-bottomed, so it can overlap wide
    faceTarget: "stock",
    faceDirection: "x",
  },
  {
    id: "op2",
    name: "Cut the sign blank",
    type: "profile",
    entityIds: [part.id],
    side: "outside",
    toolId: "tool-em-6",
    toolType: "end-mill",
    toolNumber: 2,
    diameter: 6,
    feedrate: 1200,
    plungeRate: 300,
    spindleSpeed: 18000,
    safeZ: 5,
    // Both depths are measured from the ORIGINAL top: the skim does not move the
    // datum. So the profile has to be TOLD the first millimetre is already gone,
    // or it plunges through the air the facing pass removed — which pre-flight
    // reports as `air-cut`, and which is exactly what start depth is for.
    startDepth: -SKIM,
    // Through the board and 1mm into the spoilboard, so the part comes free
    // rather than leaving a skin.
    depth: -(STOCK + 1),
    stepdown: 5,
    stepover: 0.4,
    tabs: { enabled: true, count: 4, width: 8, height: 3 },
    leadIn: { type: "arc", length: 3 },
    leadOut: { type: "arc", length: 3 },
  },
];
doc.operations.push(...ops);

writeExample("examples/surfaced-sign-blank.rcam", doc, "Surfaced Sign Blank");
console.log(
  `wrote examples/surfaced-sign-blank.rcam: ${BLANK_W}×${BLANK_H}mm blank skimmed ${SKIM}mm, ` +
    `${PART_W}×${PART_H}mm part with r${CORNER} corners, ${doc.operations.length} ops`,
);
