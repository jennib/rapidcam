/**
 * Six parts nested on one sheet — the file about ORDER and about holding on.
 *
 * Every other CAM example here cuts one part. A real sheet job cuts many, and
 * almost everything that goes wrong is about the sequence rather than about any
 * single toolpath. Three rules, and the file is arranged so each is visible:
 *
 * **Inside before outside, per part.** Every hole is bored while its part is
 * still attached to the sheet. Cut the outline first and the part is floating on
 * its tabs; a bore taken then is located against something that can move.
 * Pre-flight's `cut-free-before-finish` reports an error on the reversed order,
 * which is the check this file is the natural example for.
 *
 * **Every part keeps tabs.** Four each. A sheet job that releases a part into a
 * running spindle is the classic way to lose a part, a cutter, or a hand — and
 * the tabs are sized from the material, not from a constant: 6mm wide by 2mm of
 * the 12mm thickness.
 *
 * **The outlines come last, all together.** The holes for all six parts are
 * bored first, in one operation, and only then are the six outlines profiled.
 * This is not just tidiness: it is one tool change instead of six, and the sheet
 * stays as rigid as possible for as long as possible.
 *
 * The nest itself is generated from a row/column layout rather than from twelve
 * typed coordinates, so the gap between parts is a parameter. `GAP` is set to
 * 8mm, comfortably over twice the 3mm cutter radius plus a margin — parts nested
 * closer than the tool can fit between them is a real and common mistake, and
 * pre-flight's `profile-collision` is what catches it. Tighten `GAP` to 4 and it
 * fires.
 *
 * Deliberately NOT common-line cut (adjacent parts sharing one pass). That halves
 * the cutting but leaves both neighbours held by half as much material, and rcam
 * has no common-line mode to demonstrate — an example must not imply a feature
 * that does not exist.
 */
import type { CAMOperation } from "../src/cam/types";
import { makeConstraint } from "../src/model/constraints";
import { makeDimension } from "../src/model/dimensions";
import { CADDocument } from "../src/model/document";
import { CircleEntity, RectEntity } from "../src/model/entities";
import { type Example, LAYER_COLOR, layer, named, runIfMain, withId } from "./exampleKit";

const M = 12; // sheet margin
const COLS = 3;
const ROWS = 2;
const PART_W = 70;
const PART_H = 50;
const GAP = 8; // between parts — must clear the cutter, see below
const STOCK = 12;

const TOOL = 3; // small, because the parts are small
const HOLE_DIA = 5;
const HOLE_INSET = 10; // hole centres, in from each part corner

const SHEET_W = 2 * M + COLS * PART_W + (COLS - 1) * GAP;
const SHEET_H = 2 * M + ROWS * PART_H + (ROWS - 1) * GAP;

const PARTS = "layer-parts";
const HOLES = "layer-holes";

export const example: Example = {
  file: "examples/nested-sheet.rcam",
  name: "Nested Sheet",
  build() {
    const doc = new CADDocument({ width: SHEET_W, height: SHEET_H }, "mm");
    doc.stockThickness = STOCK;
    doc.stockRect = { x: 0, y: 0, width: SHEET_W, height: SHEET_H };
    doc.metadata = {
      job: "Six-up nested sheet",
      revision: "A",
      notes:
        "Order is the whole lesson: every hole is bored while its part is still attached, and all six outlines are profiled last, so the sheet stays rigid as long as possible and there is one tool change instead of six. " +
        "Every part keeps four tabs. The 8mm gap has to clear the ⌀3 cutter — tighten it and profile-collision fires.",
    };

    doc.layers = [
      layer(PARTS, "Part outlines", LAYER_COLOR.part),
      layer(HOLES, "Holes", LAYER_COLOR.pocket),
    ];
    doc.activeLayerId = PARTS;

    const outlines: RectEntity[] = [];
    const holes: CircleEntity[] = [];

    // The nest, from a layout rather than from twelve typed coordinates.
    for (let r = 0; r < ROWS; r++) {
      for (let c = 0; c < COLS; c++) {
        const n = r * COLS + c + 1;
        const x = M + c * (PART_W + GAP);
        const y = M + r * (PART_H + GAP);

        const part = named(
          doc,
          new RectEntity({ x, y }, { x: x + PART_W, y: y + PART_H }, `ent-part-${n}`),
          `Part ${n} outline`,
        );
        part.layerId = PARTS;
        part.cornerRadii = [4, 4, 4, 4];
        outlines.push(part);

        // Two holes per part, on the long centreline.
        for (const [tag, hx] of [
          ["a", x + HOLE_INSET],
          ["b", x + PART_W - HOLE_INSET],
        ] as const) {
          const h = named(
            doc,
            new CircleEntity(
              { x: hx, y: y + PART_H / 2 },
              HOLE_DIA / 2,
              `ent-hole-${n}${tag}`,
            ),
            `Part ${n} hole ${tag.toUpperCase()}`,
          );
          h.layerId = HOLES;
          holes.push(h);
        }
      }
    }

    // One `fixed` over the nest. Every part sits at a position the layout
    // decided, so there is nothing for the solver to work out — and constraining
    // six rectangles and twelve circles individually would be dozens of
    // constraints teaching nobody anything. An example must not open
    // under-defined (test/examplesConstrained).
    doc.addConstraint(
      withId(
        makeConstraint("fixed", { entities: [...outlines, ...holes].map((e) => e.id) }),
        "con-nest-fixed",
      ),
    );

    // Two reference dimensions: the part size, and the GAP — which is the number
    // a reader needs, because it is the one that has to clear the cutter.
    doc.addDimension(
      withId(
        makeDimension("horizontal", {
          points: [
            { entityId: outlines[0].id, key: "bl" },
            { entityId: outlines[0].id, key: "br" },
          ],
          value: PART_W,
          driving: false,
          offset: -8,
        }),
        "dim-part-width",
      ),
    );
    doc.addDimension(
      withId(
        makeDimension("horizontal", {
          points: [
            { entityId: outlines[0].id, key: "br" },
            { entityId: outlines[1].id, key: "bl" },
          ],
          value: GAP,
          driving: false,
          offset: -18,
        }),
        "dim-nest-gap",
      ),
    );

    doc.tools.push({
      id: "tool-em-3",
      name: "3mm End Mill",
      toolType: "end-mill",
      diameter: TOOL,
      feedrate: 900,
      plungeRate: 250,
      spindleSpeed: 20000,
      safeZ: 5,
    });

    const cut = {
      toolId: "tool-em-3",
      toolType: "end-mill",
      toolNumber: 1,
      diameter: TOOL,
      feedrate: 900,
      plungeRate: 250,
      spindleSpeed: 20000,
      safeZ: 5,
      stepdown: 3,
      stepover: 0.4,
    } as const;

    const ops: CAMOperation[] = [
      {
        ...cut,
        id: "op-bore-holes",
        name: "Bore all holes",
        type: "profile",
        side: "inside",
        // Every hole in the sheet, in ONE operation and BEFORE any outline.
        // Each part is still solidly attached while its holes are bored.
        entityIds: holes.map((h) => h.id),
        depth: -(STOCK + 0.5),
      },
      {
        ...cut,
        id: "op-cut-outlines",
        name: "Cut all outlines (tabbed)",
        type: "profile",
        side: "outside",
        entityIds: outlines.map((o) => o.id),
        depth: -(STOCK + 0.5),
        // Sized against the material, not a constant: 2mm of a 12mm sheet is
        // enough to hold a part this size and easy to part off by hand.
        tabs: { enabled: true, count: 4, width: 6, height: 2 },
      },
    ] as CAMOperation[];
    doc.operations.push(...ops);

    return doc;
  },
};

await runIfMain(example, import.meta.url);
