/**
 * A V-carve inlay, which is the one operation whose numbers are a FIT rather
 * than a set of independent preferences.
 *
 * Three values have to agree or the inlay does not seat, and none of them means
 * anything alone:
 *
 *  - `glueGap` sinks the male's V so the flanks meet before the apex bottoms
 *    out — without it the points touch first and the joint stands proud;
 *  - `sawAllowance` is extra depth on the MALE only, the stock you saw off and
 *    plane flush once the glue is dry;
 *  - `pocketDepth` is the female floor, and `depth` is the generic per-op depth
 *    that every operation carries. They are not the same field.
 *
 * The design is text on purpose. A V-carve inlay's hardest case is a closed
 * counter — the hole in an "O" — because the male has to keep that counter as
 * standing material while the field around the letter is cleared away. "OAK"
 * carries one, so the example exercises the case most likely to be got wrong
 * instead of a shape that would work either way.
 *
 * The word is held by a `center` constraint rather than pinned at the
 * coordinate a measurement happened to produce. Resize the board and the
 * lettering re-centres. (That constraint used to lag a solve behind when the
 * thing it follows was itself being resized; `solve()` now iterates its snapshot
 * to a fixed point, so this file re-centres in the one solve an edit gets.)
 *
 * This builder existed before the example kit and was registered by nothing, so
 * it had drifted from the file it claimed to build.
 * `test/examplesReproducible.test.ts` now fails on any builder the registry does
 * not import.
 */
import type { CAMOperation } from "../src/cam/types";
import { makeConstraint } from "../src/model/constraints";
import { makeDimension } from "../src/model/dimensions";
import { CADDocument } from "../src/model/document";
import { RectEntity, TextEntity } from "../src/model/entities";
import {
  type Example,
  LAYER_COLOR,
  layer,
  named,
  runIfMain,
  useBundledFonts,
  withId,
} from "./exampleKit";

const BOARD = 120; // square coaster blank, mm
const MARGIN = 10; // canvas margin around the blank
const STOCK = 12; // both boards are 12mm
const FONT = "roboto-bold";
const WORD = "OAK";
const SIZE = 46; // cap height, mm
const POCKET_DEPTH = 3; // female floor, mm below the surface

const BOARD_LAYER = "layer-board";
const DESIGN = "layer-design";

export const example: Example = {
  file: "examples/inlay-coaster.rcam",
  name: "Inlay Coaster",
  async build() {
    await useBundledFonts();

    const doc = new CADDocument({ width: BOARD + 2 * MARGIN, height: BOARD + 2 * MARGIN }, "mm");
    doc.stockThickness = STOCK;
    doc.metadata = {
      job: "V-carve inlay coaster",
      revision: "A",
      notes:
        "One operation cuts BOTH halves: the female pocket in this board and the male plug from a second board of the same thickness. " +
        "glueGap sinks the male's V so the flanks seat before the apex, sawAllowance is the stock you plane off afterwards, and the O's counter has to survive as standing material on the male.",
    };

    doc.layers = [
      layer(BOARD_LAYER, "Coaster blank", LAYER_COLOR.part),
      layer(DESIGN, "Inlay design", LAYER_COLOR.text),
    ];
    doc.activeLayerId = DESIGN;

    const board = named(
      doc,
      new RectEntity(
        { x: MARGIN, y: MARGIN },
        { x: MARGIN + BOARD, y: MARGIN + BOARD },
        "ent-coaster-blank",
      ),
      "Coaster blank",
    );
    board.layerId = BOARD_LAYER;

    const word = named(
      doc,
      new TextEntity(WORD, FONT, SIZE, { x: 0, y: 0 }, 0, "ent-inlay-word"),
      "Inlay lettering",
    );
    word.layerId = DESIGN;
    // Seed it centred from its REAL ink extents, measured through the same
    // glyphs the app will draw, so the file opens composed. The constraint below
    // is what keeps it centred afterwards.
    const ink = word.bounds();
    const centre = MARGIN + BOARD / 2;
    word.translate({
      x: centre - (ink.min.x + ink.max.x) / 2,
      y: centre - (ink.min.y + ink.max.y) / 2,
    });

    doc.addConstraint(
      withId(
        makeConstraint("fixedPoint", {
          points: [{ entityId: board.id, key: "bl" }],
          params: [MARGIN, MARGIN],
        }),
        "con-blank-pin",
      ),
    );
    // A relationship, not the coordinate a measurement produced: the lettering
    // follows the blank's centre when the blank is resized.
    doc.addConstraint(
      withId(
        makeConstraint("center", {
          points: [
            { entityId: word.id, key: "center" },
            { entityId: board.id, key: "center" },
          ],
        }),
        "con-word-centred",
      ),
    );

    for (const [id, key, value] of [
      ["dim-blank-width", "br", BOARD],
      ["dim-blank-height", "tl", BOARD],
    ] as const) {
      doc.addDimension(
        withId(
          makeDimension(key === "br" ? "horizontal" : "vertical", {
            points: [
              { entityId: board.id, key: "bl" },
              { entityId: board.id, key },
            ],
            value,
            offset: -14,
          }),
          id,
        ),
      );
    }

    doc.tools.push({
      id: "tool-vbit-60",
      name: '60° V-Bit (1/2")',
      toolType: "v-bit",
      diameter: 12,
      vAngle: 60,
      feedrate: 1200,
      plungeRate: 300,
      spindleSpeed: 18000,
      safeZ: 5,
    });

    const ops: CAMOperation[] = [
      {
        id: "op-inlay-word",
        name: "Inlay OAK",
        type: "inlay",
        entityIds: [word.id],
        side: "outside",
        toolId: "tool-vbit-60",
        toolType: "v-bit",
        toolNumber: 1,
        diameter: 12,
        vAngle: 60,
        feedrate: 1200,
        plungeRate: 300,
        spindleSpeed: 18000,
        safeZ: 5,
        stepdown: 3,
        stepover: 0.4,
        // `depth` is the generic per-op depth; the inlay's own floor is
        // `pocketDepth`, and the male takes that plus the saw allowance.
        depth: -POCKET_DEPTH,
        pocketDepth: POCKET_DEPTH,
        vStep: 0.4,
        // The fit, and the whole reason this example exists:
        glueGap: 0.25,
        sawAllowance: 1.5,
        inlayMargin: 10, // field cleared around the design on the male board
      },
    ] as CAMOperation[];
    doc.operations.push(...ops);

    return doc;
  },
};

await runIfMain(example, import.meta.url);
