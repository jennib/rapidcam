/**
 * A carved sign — three operations, three different things a V-bit does.
 *
 * The same 60° bit runs twice for two unrelated reasons, which is the point of
 * putting them in one file:
 *
 *  - **V-carve** cuts the LETTERS. Depth varies with the width of the shape, so
 *    the stroke comes to a point in the tight corners of an S and opens out in
 *    the middle. `depth` is the flat-bottom floor — the depth at which a wide
 *    area stops going deeper — and `vStep` is the offset-peeling step.
 *  - **Chamfer** cuts the BORDER, and is not a v-carve at all: it follows one
 *    path at a fixed depth to break the board's top edge. `chamferWidth` is what
 *    you actually want to control, and the depth follows from the bit angle.
 *
 * Then the profile cuts the board out with a straight end mill, so the job needs
 * a real tool change. Both tools live in the document's tool library and each op
 * carries its `toolNumber` seeded rather than resolved through `toolId` at post
 * time.
 *
 * The lettering is held by a `center` constraint rather than pinned at the
 * coordinate a measurement happened to produce — resize the board and the word
 * re-centres. The committed file used to carry `fixedPoint` at x = 72.8, a
 * number with no meaning outside the exact board it was measured on.
 *
 * Order is load-bearing: both carving passes run BEFORE the outline. Once the
 * board is cut free it is loose on the spoilboard, and pre-flight's
 * `cut-free-before-finish` reports an error if these are reordered.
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

const X0 = 30;
const Y0 = 30;
const BOARD_W = 160;
const BOARD_H = 60;
const STOCK = 18;
const WORD = "SHOP";
const SIZE = 28;

const BOARD = "layer-board";
const LETTERING = "layer-lettering";

export const example: Example = {
  file: "examples/vcarve-sign.rcam",
  name: "V-Carve Sign",
  async build() {
    await useBundledFonts();

    const doc = new CADDocument({ width: 220, height: 120 }, "mm");
    doc.stockThickness = STOCK;
    doc.metadata = {
      job: "Carved shop sign",
      revision: "A",
      notes:
        "The same 60° bit does two different jobs: v-carve varies its depth with the width of each letter, while chamfer follows the border at one fixed depth to break the edge. " +
        "Both run before the profile — once the board is cut free it is loose on the spoilboard.",
    };

    doc.layers = [
      layer(BOARD, "Board", LAYER_COLOR.part),
      layer(LETTERING, "Lettering", LAYER_COLOR.text),
    ];
    doc.activeLayerId = LETTERING;

    const board = named(
      doc,
      new RectEntity({ x: X0, y: Y0 }, { x: X0 + BOARD_W, y: Y0 + BOARD_H }, "ent-board"),
      "Sign board",
    );
    board.layerId = BOARD;

    const word = named(
      doc,
      new TextEntity(WORD, "roboto-bold", SIZE, { x: 0, y: 0 }, 0, "ent-lettering"),
      "Lettering",
    );
    word.layerId = LETTERING;
    const ink = word.bounds();
    word.translate({
      x: X0 + BOARD_W / 2 - (ink.min.x + ink.max.x) / 2,
      y: Y0 + BOARD_H / 2 - (ink.min.y + ink.max.y) / 2,
    });

    doc.addConstraint(
      withId(
        makeConstraint("fixedPoint", {
          points: [{ entityId: board.id, key: "bl" }],
          params: [X0, Y0],
        }),
        "con-board-pin",
      ),
    );
    doc.addConstraint(
      withId(
        makeConstraint("center", {
          points: [
            { entityId: word.id, key: "center" },
            { entityId: board.id, key: "center" },
          ],
        }),
        "con-lettering-centred",
      ),
    );

    doc.addDimension(
      withId(
        makeDimension("horizontal", {
          points: [
            { entityId: board.id, key: "bl" },
            { entityId: board.id, key: "br" },
          ],
          value: BOARD_W,
          offset: -14,
        }),
        "dim-board-width",
      ),
    );
    doc.addDimension(
      withId(
        makeDimension("vertical", {
          points: [
            { entityId: board.id, key: "bl" },
            { entityId: board.id, key: "tl" },
          ],
          value: BOARD_H,
          offset: -14,
        }),
        "dim-board-height",
      ),
    );

    doc.tools.push(
      {
        id: "tool-vbit-60",
        name: '60° V-Bit (1/2")',
        toolType: "v-bit",
        diameter: 12,
        vAngle: 60,
        feedrate: 1200,
        plungeRate: 300,
        spindleSpeed: 18000,
        safeZ: 5,
      },
      {
        id: "tool-em-6",
        name: "6mm End Mill",
        toolType: "end-mill",
        flutes: 2,
        diameter: 6,
        feedrate: 900,
        plungeRate: 250,
        spindleSpeed: 18000,
        safeZ: 5,
      },
    );

    const vbit = {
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
      stepover: 0.4,
    } as const;

    const ops: CAMOperation[] = [
      {
        ...vbit,
        id: "op-vcarve-lettering",
        name: "V-carve lettering",
        type: "vcarve",
        entityIds: [word.id],
        // The FLAT-BOTTOM floor: where a wide area stops going deeper. Narrow
        // strokes never reach it and come to a point instead.
        depth: -5,
        stepdown: 5,
        vStep: 0.4,
      },
      {
        ...vbit,
        id: "op-chamfer-border",
        name: "Chamfer border",
        type: "chamfer",
        entityIds: [board.id],
        // Not a v-carve: one pass at a fixed depth to break the top edge.
        // `chamferWidth` is the number you want; the depth follows from the
        // 60° included angle.
        depth: -3.5,
        stepdown: 3.5,
        chamferWidth: 2,
        chamferSide: "inside",
      },
      {
        id: "op-cut-board",
        name: "Cut out board",
        type: "profile",
        entityIds: [board.id],
        side: "outside",
        toolId: "tool-em-6",
        toolType: "end-mill",
        toolNumber: 2,
        diameter: 6,
        feedrate: 900,
        plungeRate: 250,
        spindleSpeed: 18000,
        safeZ: 5,
        depth: -(STOCK + 1),
        stepdown: 3,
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
