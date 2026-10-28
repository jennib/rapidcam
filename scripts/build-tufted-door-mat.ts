/**
 * A tufted door mat — the bundled example for the tufting machine type.
 *
 * "HELLO" on a mat is the first thing most people tuft, and it happens to show
 * the three things a tufting job is about:
 *
 * - **One toolpath per yarn.** Yellow lettering, a blue background, a grey
 *   border row: three toolpaths, three layers named for the yarn, and the
 *   program stops to change yarn before the second and third.
 * - **Holes.** The background names the mat AND the lettering, so the even–odd
 *   fill leaves every letter open for the yellow — and fills the counter of
 *   each letter (there are none in HELLO, but an O or an A would get one)
 *   back in blue, the way a tufter would.
 * - **Why the program is mirrored.** A rug is tufted from its back. Drawn the
 *   way the mat should read, HELLO posts mirrored, and comes out the right way
 *   round on the front. Lettering is where getting that wrong is unmissable.
 *
 * The background is posted with its outline switched OFF: the border toolpath
 * tufts that edge in its own yarn, and outlining it in blue as well would put
 * two rows on one line.
 *
 * The frame (the stock) is the area of cloth the machine can reach; the mat
 * sits inside it with a margin, so the pre-flight's frame check has something
 * real to say.
 */
import type { CAMOperation } from "../src/cam/types";
import { opSeedDefaults } from "../src/cam/types";
import { makeConstraint } from "../src/model/constraints";
import { makeDimension } from "../src/model/dimensions";
import { CADDocument } from "../src/model/document";
import { RectEntity, TextEntity } from "../src/model/entities";
import { type Example, layer, named, runIfMain, useBundledFonts, withId } from "./exampleKit";

// Every number a person would have typed.
const MAT_W = 600;
const MAT_H = 400;
const FRAME_MARGIN = 50; // cloth around the mat, inside the frame
const SHEET_MARGIN = 30; // drawing area around the frame
const LETTER_MM = 140;
const ROWS = 4; // gauge, mm between rows of yarn
const STITCH = 1200; // mm/min — a starting point to match to the gun

const FRAME_W = MAT_W + 2 * FRAME_MARGIN;
const FRAME_H = MAT_H + 2 * FRAME_MARGIN;
const X0 = SHEET_MARGIN + FRAME_MARGIN; // the mat's bottom-left corner
const Y0 = SHEET_MARGIN + FRAME_MARGIN;

// Layers are named and coloured for the yarn on them, which is how a tufter
// thinks about a design: by colour.
const LETTERS = "layer-yarn-yellow";
const BACKGROUND = "layer-yarn-blue";
const BORDER = "layer-yarn-grey";

export const example: Example = {
  file: "examples/tufted-door-mat.rcam",
  name: "Tufted Door Mat",
  async build() {
    await useBundledFonts();

    const doc = new CADDocument(
      { width: FRAME_W + 2 * SHEET_MARGIN, height: FRAME_H + 2 * SHEET_MARGIN },
      "mm",
    );
    doc.machineKind = "tufting";
    doc.stockRect = { x: SHEET_MARGIN, y: SHEET_MARGIN, width: FRAME_W, height: FRAME_H };
    doc.origin = { x: "left", y: "front", z: "top" };
    doc.metadata = {
      job: "HELLO door mat",
      revision: "A",
      notes:
        "Three yarns, three toolpaths: the program stops to change yarn before the blue and the grey. " +
        "It is posted mirrored, because a rug is tufted from its back - the front reads HELLO. " +
        "Stitch speed 1200 mm/min and 4 mm rows are starting points; set the needle Z and gun angles in Machine Settings.",
    };

    doc.layers = [
      layer(LETTERS, "Yellow yarn", "#ffd43b"),
      layer(BACKGROUND, "Blue yarn", "#4dabf7"),
      layer(BORDER, "Grey yarn", "#cdd2da"),
    ];
    doc.activeLayerId = BACKGROUND;

    const mat = named(
      doc,
      new RectEntity({ x: X0, y: Y0 }, { x: X0 + MAT_W, y: Y0 + MAT_H }, "ent-mat"),
      "Mat",
    );
    mat.layerId = BORDER;

    const word = named(
      doc,
      new TextEntity("HELLO", "roboto-bold", LETTER_MM, { x: 0, y: 0 }, 0, "ent-hello"),
      "Lettering",
    );
    word.layerId = LETTERS;
    // Baseline-left origin: centre the real ink box on the mat, so the file
    // opens at the solution rather than jumping to it.
    const ink = word.bounds();
    word.translate({
      x: X0 + MAT_W / 2 - (ink.min.x + ink.max.x) / 2,
      y: Y0 + MAT_H / 2 - (ink.min.y + ink.max.y) / 2,
    });

    doc.addConstraint(
      withId(
        makeConstraint("fixedPoint", {
          points: [{ entityId: mat.id, key: "bl" }],
          params: [X0, Y0],
        }),
        "con-mat-pin",
      ),
    );
    // The word follows the mat's centre, so resizing the mat keeps it centred.
    doc.addConstraint(
      withId(
        makeConstraint("center", {
          points: [
            { entityId: word.id, key: "center" },
            { entityId: mat.id, key: "bl" },
            { entityId: mat.id, key: "tr" },
          ],
        }),
        "con-hello-centred",
      ),
    );
    for (const [id, d] of [
      [
        "dim-mat-width",
        makeDimension("horizontal", {
          points: [
            { entityId: mat.id, key: "bl" },
            { entityId: mat.id, key: "br" },
          ],
          value: MAT_W,
          offset: -25,
        }),
      ],
      [
        "dim-mat-height",
        makeDimension("vertical", {
          points: [
            { entityId: mat.id, key: "bl" },
            { entityId: mat.id, key: "tl" },
          ],
          value: MAT_H,
          offset: -25,
        }),
      ],
    ] as const) {
      doc.addDimension(withId(d, id));
    }

    // The fields a new tufting toolpath is seeded with in the dialog. The tool
    // and depth fields are required by the format and ignored by a tufting gun.
    const seed = opSeedDefaults("mm");
    const base = {
      side: "outside",
      toolType: seed.toolType,
      toolNumber: seed.toolNumber,
      diameter: seed.diameter,
      plungeRate: seed.plungeRate,
      spindleSpeed: seed.spindleSpeed,
      safeZ: seed.safeZ,
      depth: seed.depth,
      stepdown: seed.stepdown,
      stepover: seed.stepover,
      feedrate: STITCH,
    } as const;

    const ops: CAMOperation[] = [
      {
        ...base,
        id: "op-letters",
        name: "Lettering, yellow",
        type: "tuft-fill",
        entityIds: [word.id],
        tuftRowSpacing: ROWS,
        tuftFillAngle: 90,
      },
      {
        ...base,
        id: "op-background",
        name: "Background, blue",
        type: "tuft-fill",
        // The mat AND the lettering: even–odd leaves the letters open.
        entityIds: [mat.id, word.id],
        tuftRowSpacing: ROWS,
        tuftFillAngle: 90,
        // The border toolpath tufts this edge in grey.
        tuftOutline: false,
      },
      {
        ...base,
        id: "op-border",
        name: "Border, grey",
        type: "tuft-line",
        entityIds: [mat.id],
      },
    ];
    doc.operations.push(...ops);

    return doc;
  },
};

await runIfMain(example, import.meta.url);
