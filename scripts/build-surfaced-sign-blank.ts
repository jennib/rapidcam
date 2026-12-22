/**
 * Facing, and the only example whose first operation selects nothing.
 *
 * `face` refuses every entity — `isValidFor` says no to all of them — and ships
 * with an empty `entityIds`, because its extent comes from the BLANK rather than
 * from anything you drew. So it cannot be demonstrated on its own: there would
 * be nothing on screen. It has to appear in the workflow it belongs to, which is
 * this one. A rough-sawn board arrives cupped and over-thickness, you skim the
 * top flat, and only then do you cut a part out of it.
 *
 * **The blank is an explicit `stockRect`, not the whole sheet.** That is the
 * whole point of the file: `stockBox()` reads the blank, so the skim covers the
 * material and stops at its edge instead of sweeping the empty drawing area
 * around it. Drag the board's edges and the facing pass follows. No other
 * bundled example carries a positioned blank, so nothing else showed that the
 * sheet and the stock are two different things.
 *
 * **The two depths are both measured from the ORIGINAL top.** Skimming does not
 * move the Z datum, so the profile has to be told that the first millimetre is
 * already gone — that is `startDepth: -SKIM`. Delete it and the cutter spends
 * its first pass plunging through the air the facing pass removed, which
 * pre-flight reports as `air-cut`.
 *
 * Deliberately NOT a spoilboard pass (`faceTarget: "bed"`). That one needs the
 * machine's bed size from Machine Settings, which no `.rcam` carries, so the op
 * would post as a skipped NOTE. It is also refused in the same program as
 * cutting toolpaths — one Z zero cannot be right for both.
 *
 * This builder existed before the example kit and was imported by nothing, so
 * nothing ever checked it still produced the file it claimed to. Running it
 * proved it did not. `test/examplesReproducible.test.ts` now fails on any
 * builder the registry does not import, which is the check that would have
 * caught this the day it drifted.
 */
import type { CAMOperation } from "../src/cam/types";
import { makeConstraint } from "../src/model/constraints";
import { makeDimension } from "../src/model/dimensions";
import { CADDocument } from "../src/model/document";
import { RectEntity } from "../src/model/entities";
import { type Example, LAYER_COLOR, layer, named, runIfMain, withId } from "./exampleKit";

const BLANK_W = 200; // the rough board, as it arrives
const BLANK_H = 120;
const M = 10; // sheet margin around the blank
const STOCK = 20; // board thickness before skimming
const SKIM = 1; // how much comes off the top

const PART_W = 160; // the sign blank cut from it
const PART_H = 90;
const CORNER = 10;

const PART = "layer-part";

export const example: Example = {
  file: "examples/surfaced-sign-blank.rcam",
  name: "Surfaced Sign Blank",
  build() {
    const doc = new CADDocument({ width: BLANK_W + 2 * M, height: BLANK_H + 2 * M }, "mm");
    doc.stockThickness = STOCK;
    // The blank sits INSIDE the sheet. The facing pass takes its extent from
    // this rectangle, not from the canvas.
    doc.stockRect = { x: M, y: M, width: BLANK_W, height: BLANK_H };
    doc.metadata = {
      job: "Sign blank from rough stock",
      revision: "A",
      notes:
        "The blank is a positioned stockRect, so the skim covers the board and stops at its edge — move or resize the blank and the facing pass follows. " +
        "Both depths are measured from the original top: skimming does not move the Z datum, which is why the profile carries startDepth -1.",
    };

    doc.layers = [layer(PART, "Sign blank", LAYER_COLOR.part)];
    doc.activeLayerId = PART;

    const px = M + (BLANK_W - PART_W) / 2;
    const py = M + (BLANK_H - PART_H) / 2;
    const part = named(
      doc,
      new RectEntity({ x: px, y: py }, { x: px + PART_W, y: py + PART_H }, "ent-sign-blank"),
      "Sign blank outline",
    );
    part.cornerRadii = [CORNER, CORNER, CORNER, CORNER];
    part.layerId = PART;

    doc.addConstraint(
      withId(
        makeConstraint("fixedPoint", {
          points: [{ entityId: part.id, key: "bl" }],
          params: [px, py],
        }),
        "con-blank-pin",
      ),
    );
    doc.addDimension(
      withId(
        makeDimension("horizontal", {
          points: [
            { entityId: part.id, key: "bl" },
            { entityId: part.id, key: "br" },
          ],
          value: PART_W,
          offset: -14,
        }),
        "dim-blank-width",
      ),
    );
    doc.addDimension(
      withId(
        makeDimension("vertical", {
          points: [
            { entityId: part.id, key: "bl" },
            { entityId: part.id, key: "tl" },
          ],
          value: PART_H,
          offset: -14,
        }),
        "dim-blank-height",
      ),
    );

    // Two real tools, because this job genuinely needs two and the tool library
    // is where a user keeps them. `toolNumber` is SEEDED into each op rather
    // than resolved through `toolId` at post time.
    doc.tools.push(
      {
        id: "tool-surf-25",
        name: "25mm Surfacing Bit",
        toolType: "end-mill",
        flutes: 2,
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
        flutes: 2,
        diameter: 6,
        feedrate: 1200,
        plungeRate: 300,
        spindleSpeed: 18000,
        safeZ: 5,
      },
    );

    const ops: CAMOperation[] = [
      {
        id: "op-skim-blank",
        name: "Skim the blank flat",
        type: "face",
        // Empty on purpose: a facing op has no geometry, and adding some would
        // not change where it cuts. The extent is `doc.stockRect`.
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
        stepover: 0.6, // flat-bottomed, so it can overlap wide
        faceTarget: "stock",
        faceDirection: "x",
      },
      {
        id: "op-cut-blank",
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
        // The skim did not move the datum — say so, or the first pass cuts air.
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
    ] as CAMOperation[];
    doc.operations.push(...ops);

    return doc;
  },
};

await runIfMain(example, import.meta.url);
