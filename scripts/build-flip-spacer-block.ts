/**
 * A part machined on BOTH faces — the only bundled example that is two setups.
 *
 * Everything else here cuts one side of a sheet. This one has a recess on the
 * top face and a relief pocket on the bottom, so the stock has to come off the
 * bed, be turned over, and go back down in a known position. That is a different
 * kind of document, and three things carry it:
 *
 * **`doc.flip`.** `axis: "h"` mirrors left↔right about the blank's vertical
 * centreline — the same transform `applyFlipH` performs — and every `face:
 * "bottom"` operation is mirrored through it, so a feature bored from below
 * lands where it should relative to one cut from above. Get the axis wrong and
 * every bottom feature ends up on the wrong side of the part, symmetrically and
 * convincingly.
 *
 * **Registration pins.** `registration: "pins"` bores two dowel holes through
 * the stock and into the spoilboard at the end of the top program; the operator
 * drops dowels in, flips the blank onto them, and the second setup is located.
 * The pin set has to be **invariant under the mirror** or the holes do not line
 * up on the dowels after the flip — two on the flip-axis centreline satisfies
 * that trivially, which is what `defaultPins` places and what this file uses (with an
 * inset chosen to keep the holes in the waste: see where `doc.flip` is set).
 * `validateFlip` refuses an asymmetric set, and the pins here come from the
 * app's own helper rather than from coordinates I typed, so they cannot drift
 * out of symmetry when the blank is resized.
 *
 * **`face` on each operation.** Absent or `"top"` is the first setup, cut as
 * drawn. `"bottom"` is the second. `partitionOps` splits them and
 * `generateFlipPrograms` posts TWO programs — this is the one file where "the
 * G-code" is not a single output.
 *
 * The part is a spacer block: a shallow register recess on top, a lightening
 * pocket underneath, and the outline taken out from the bottom side last. Cut
 * free at the very end, from the second setup, because a part released in setup
 * one cannot be flipped and relocated.
 */
import { defaultFlipSettings, defaultPins } from "../src/cam/flip";
import type { CAMOperation } from "../src/cam/types";
import { makeConstraint } from "../src/model/constraints";
import { makeDimension } from "../src/model/dimensions";
import { CADDocument, stockBox } from "../src/model/document";
import { RectEntity } from "../src/model/entities";
import { type Example, LAYER_COLOR, layer, named, runIfMain, withId } from "./exampleKit";

const M = 20; // sheet margin around the blank
const BLANK_W = 160; // the blank clamped to the bed
const BLANK_H = 110;
// The part is SMALLER than the blank, and has to be. An outside profile walks a
// tool radius plus its lead beyond the outline; a part drawn the same size as
// its stock sends every one of those moves off the material, which pre-flight
// reports as `outside-stock` — it did, on the first version of this file.
const PART_MARGIN = 12;
const PART_W = BLANK_W - 2 * PART_MARGIN;
const PART_H = BLANK_H - 2 * PART_MARGIN;
const STOCK = 18;

const TOP_INSET = 22; // register recess, in from the part edge
const TOP_DEPTH = 4;
const BOT_INSET = 30; // lightening pocket, in from the part edge
const BOT_DEPTH = 6;

const TOOL = 6;
const SAFE_Z = 5;

const PART = "layer-part";
const TOP_F = "layer-top";
const BOT_F = "layer-bottom";

export const example: Example = {
  file: "examples/flip-spacer-block.rcam",
  name: "Flip Spacer Block",
  build() {
    const doc = new CADDocument({ width: BLANK_W + 2 * M, height: BLANK_H + 2 * M }, "mm");
    doc.stockThickness = STOCK;
    doc.stockRect = { x: M, y: M, width: BLANK_W, height: BLANK_H };
    doc.metadata = {
      job: "Two-sided spacer block",
      revision: "A",
      notes:
        "Two setups, two programs. Bottom-face ops are mirrored about the flip axis, and the two dowel holes are what locates the blank after it is turned over — they sit on the centreline, so the set is unchanged by the mirror. " +
        "The outline is cut LAST, from the second setup: a part released in setup one cannot be flipped and relocated.",
    };

    // Separate layers per face, so it is visible at a glance which geometry
    // belongs to which setup. The face is decided by the OPERATION, not by the
    // layer — the layers are here to make a two-sided drawing readable.
    doc.layers = [
      layer(PART, "Part outline", LAYER_COLOR.part),
      layer(TOP_F, "Top face", LAYER_COLOR.pocket),
      layer(BOT_F, "Bottom face", LAYER_COLOR.engrave),
    ];
    doc.activeLayerId = PART;

    const part = named(
      doc,
      new RectEntity(
        { x: M + PART_MARGIN, y: M + PART_MARGIN },
        { x: M + PART_MARGIN + PART_W, y: M + PART_MARGIN + PART_H },
        "ent-part",
      ),
      "Part outline",
    );
    part.layerId = PART;

    const topRecess = named(
      doc,
      new RectEntity(
        { x: M + PART_MARGIN + TOP_INSET, y: M + PART_MARGIN + TOP_INSET },
        { x: M + PART_MARGIN + PART_W - TOP_INSET, y: M + PART_MARGIN + PART_H - TOP_INSET },
        "ent-top-recess",
      ),
      "Register recess (top)",
    );
    topRecess.layerId = TOP_F;

    const botPocket = named(
      doc,
      new RectEntity(
        { x: M + PART_MARGIN + BOT_INSET, y: M + PART_MARGIN + BOT_INSET },
        { x: M + PART_MARGIN + PART_W - BOT_INSET, y: M + PART_MARGIN + PART_H - BOT_INSET },
        "ent-bottom-pocket",
      ),
      "Lightening pocket (bottom)",
    );
    botPocket.layerId = BOT_F;

    doc.addConstraint(
      withId(
        makeConstraint("fixedPoint", {
          points: [{ entityId: part.id, key: "bl" }],
          params: [M + PART_MARGIN, M + PART_MARGIN],
        }),
        "con-part-pin",
      ),
    );
    // Both recesses stay centred on the part, so resizing it keeps the walls
    // even instead of sliding a pocket toward one edge.
    for (const [tag, ent] of [
      ["top-recess", topRecess],
      ["bottom-pocket", botPocket],
    ] as const) {
      doc.addConstraint(
        withId(
          makeConstraint("midpoint", {
            points: [
              { entityId: ent.id, key: "center" },
              { entityId: part.id, key: "bl" },
              { entityId: part.id, key: "tr" },
            ],
          }),
          `con-${tag}-centred`,
        ),
      );
    }

    for (const [id, ent, key, value, offset] of [
      ["dim-part-width", part, "br", PART_W, -14],
      ["dim-part-height", part, "tl", PART_H, -14],
      ["dim-top-recess-width", topRecess, "br", PART_W - 2 * TOP_INSET, 8],
      ["dim-top-recess-height", topRecess, "tl", PART_H - 2 * TOP_INSET, 8],
      ["dim-bottom-pocket-width", botPocket, "br", PART_W - 2 * BOT_INSET, -8],
      ["dim-bottom-pocket-height", botPocket, "tl", PART_H - 2 * BOT_INSET, -8],
    ] as const) {
      doc.addDimension(
        withId(
          makeDimension(key === "br" ? "horizontal" : "vertical", {
            points: [
              { entityId: ent.id, key: "bl" },
              { entityId: ent.id, key },
            ],
            value,
            offset,
          }),
          id,
        ),
      );
    }

    // From the app's own helper, so the pins are symmetric about the flip axis
    // BY CONSTRUCTION. `validateFlip` rejects an asymmetric set, and a pair of
    // coordinates typed by hand is exactly the thing that stops being symmetric
    // the moment somebody resizes the blank.
    //
    // The INSET is not the default. A pin hole is bored through the whole stock, so it has to
    // be in the waste, and there is only 12 mm of blank round this part: the default inset
    // of 15 put both holes INSIDE the part, tangent to its edge, and `validateFlip` now says
    // so. 6 mm puts each hole (6 mm across) 3 mm from the blank's edge and 3 mm clear of the part.
    doc.flip = { ...defaultFlipSettings(doc), pins: defaultPins(stockBox(doc), "h", 6) };

    doc.tools.push({
      id: "tool-em-6",
      name: "6mm End Mill",
      toolType: "end-mill",
      flutes: 2,
      diameter: TOOL,
      feedrate: 1200,
      plungeRate: 300,
      spindleSpeed: 18000,
      safeZ: SAFE_Z,
    });

    const cut = {
      toolId: "tool-em-6",
      toolType: "end-mill",
      toolNumber: 1,
      diameter: TOOL,
      feedrate: 1200,
      plungeRate: 300,
      spindleSpeed: 18000,
      safeZ: SAFE_Z,
      stepover: 0.4,
    } as const;

    const ops: CAMOperation[] = [
      {
        ...cut,
        id: "op-top-recess",
        name: "Recess, top face",
        type: "pocket",
        side: "inside",
        entityIds: [],
        regions: [{ containingLoops: [[topRecess.id]] }],
        // `face` absent would mean top; stated explicitly because in a flip
        // document the reader should never have to infer which setup an op is in.
        face: "top",
        depth: -TOP_DEPTH,
        stepdown: 2,
      },
      {
        ...cut,
        id: "op-bottom-pocket",
        name: "Lightening pocket, bottom face",
        type: "pocket",
        side: "inside",
        entityIds: [],
        regions: [{ containingLoops: [[botPocket.id]] }],
        face: "bottom",
        depth: -BOT_DEPTH,
        stepdown: 2,
      },
      {
        ...cut,
        id: "op-cut-free",
        name: "Cut outline free, bottom face",
        type: "profile",
        side: "outside",
        entityIds: [part.id],
        // LAST, and on the second setup. Release the part in setup one and there
        // is nothing left to flip and relocate.
        face: "bottom",
        depth: -(STOCK + 1),
        stepdown: 3,
        tabs: { enabled: true, count: 4, width: 8, height: 3 },
      },
    ] as CAMOperation[];
    doc.operations.push(...ops);

    return doc;
  },
};

await runIfMain(example, import.meta.url);
