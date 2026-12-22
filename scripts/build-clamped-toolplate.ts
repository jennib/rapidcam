/**
 * A thick plate held down by two clamps, with a deep pocket roughed adaptively.
 *
 * One story, told by four features that no other bundled example carries:
 *
 * **The blank is not the sheet.** `doc.stockRect` positions a 25mm plate inside
 * a larger work area, and the sheet has to be larger — the clamps sit on the bed
 * OUTSIDE the material, and there would be nowhere to draw them otherwise.
 *
 * **The clamps are a real generator feature.** They are built by running the
 * `clamp` generator through `runGenerator`, the same call the Insert dialog
 * makes, so this file is a document the app would actually produce rather than a
 * hand-drawn imitation of one. That means it carries a `FeatureInstance`, a
 * `GroupDef`, and a `keyIds` map — select a clamp and the app offers to edit the
 * feature, change `reach` and the clamp regenerates in place. `clamp` is the
 * first `placement: "stock"` generator: it reads the blank and puts itself on
 * the edge, which is why it is NOT centred in the work area like a gear would be.
 *
 * **The clamps are FIXTURES, not geometry.** The generator puts them on a layer
 * flagged `fixture: true`, which is what makes pre-flight treat them as keep-outs
 * rather than as things to cut. `fixtureHeight` says how tall each one stands, so
 * a toolpath may pass over a clamp at a safe Z but never through it. Drag a clamp
 * onto the pocket and `machined-fixture` reports an error — a check that, before
 * this file, no bundled example exercised.
 *
 * **The pocket is roughed `adaptive`, and here that is the right call.** Adaptive
 * is not a better default; it is several times further to travel. It earns its
 * keep when the load would otherwise spike — and a 14mm-deep pocket taken with a
 * ⌀6 cutter is exactly that case. Contour-parallel clearing runs fully immersed
 * on its first loop and at about 1.5× the straight-wall load in every corner;
 * adaptive keeps the same loops and inserts trochoidal circles wherever that
 * would happen. Before this example, `pocketStrategy: "adaptive"` appeared in no
 * bundled file at all, so the corpus documented a strategy nothing demonstrated.
 *
 * One operation, and then nothing — the plate stays clamped and is never cut
 * free, which is why there is no profile and no tab. That is what a fixtured job
 * looks like, and it is the honest contrast with every other CAM example here,
 * all of which cut their part loose.
 */
import type { CAMOperation } from "../src/cam/types";
import { GENERATORS, runGenerator } from "../src/generators/index";
import { makeConstraint } from "../src/model/constraints";
import { makeDimension } from "../src/model/dimensions";
import { CADDocument } from "../src/model/document";
import { RectEntity } from "../src/model/entities";
import {
  type Example,
  LAYER_COLOR,
  layer,
  named,
  reidGeneratedFeature,
  runIfMain,
  withId,
} from "./exampleKit";

const SHEET_W = 320; // work area — bigger than the blank, so clamps have somewhere to be
const SHEET_H = 220;
const BLANK_X = 40;
const BLANK_Y = 30;
const BLANK_W = 240;
const BLANK_H = 160;
const STOCK = 25; // a thick plate

const POCKET_INSET = 45; // pocket wall, in from the blank edge
const POCKET_DEPTH = 14; // deep enough that the cutter's load matters
const TOOL = 6;

const CLAMP_HEIGHT = 20; // the generator's `height` param: ABOVE THE STOCK TOP
/**
 * Safe Z has to clear the FIXTURES, not the stock — and this is the example
 * where that stops being a detail.
 *
 * Every other bundled file uses `safeZ: 5`, which is fine when the tallest thing
 * on the bed is the material. Here two clamps stand 20mm proud of the plate's
 * top surface, so a rapid at 5 or even 8 would cross one at a third of its
 * height. Derived from the clamp rather than typed, so raising the clamps raises
 * the rapid with them.
 */
const SAFE_Z = CLAMP_HEIGHT + 5;

const PLATE = "layer-plate";

export const example: Example = {
  file: "examples/clamped-toolplate.rcam",
  name: "Clamped Toolplate",
  build() {
    const doc = new CADDocument({ width: SHEET_W, height: SHEET_H }, "mm");
    doc.stockThickness = STOCK;
    // The blank sits inside the work area. The clamps land on its edges, and the
    // sheet is larger so they have bed to sit on.
    doc.stockRect = { x: BLANK_X, y: BLANK_Y, width: BLANK_W, height: BLANK_H };
    doc.metadata = {
      job: "Clamped toolplate",
      revision: "A",
      notes:
        "The clamps are a generator feature on a fixture layer, so pre-flight treats them as keep-outs — drag one over the pocket and machined-fixture reports an error. " +
        "The pocket is roughed adaptive because 14mm deep with a ⌀6 cutter is where contour-parallel loading spikes. The plate is never cut free: it stays clamped.",
    };

    doc.layers = [layer(PLATE, "Plate", LAYER_COLOR.part)];
    doc.activeLayerId = PLATE;

    const plate = named(
      doc,
      new RectEntity(
        { x: BLANK_X, y: BLANK_Y },
        { x: BLANK_X + BLANK_W, y: BLANK_Y + BLANK_H },
        "ent-plate",
      ),
      "Plate outline",
    );
    plate.layerId = PLATE;

    const pocket = named(
      doc,
      new RectEntity(
        { x: BLANK_X + POCKET_INSET, y: BLANK_Y + POCKET_INSET },
        { x: BLANK_X + BLANK_W - POCKET_INSET, y: BLANK_Y + BLANK_H - POCKET_INSET },
        "ent-pocket",
      ),
      "Pocket boundary",
    );
    pocket.layerId = PLATE;

    doc.addConstraint(
      withId(
        makeConstraint("fixedPoint", {
          points: [{ entityId: plate.id, key: "bl" }],
          params: [BLANK_X, BLANK_Y],
        }),
        "con-plate-pin",
      ),
    );
    // The pocket is centred on the plate, so editing the plate keeps the wall
    // even all round instead of moving the pocket off to one side.
    doc.addConstraint(
      withId(
        makeConstraint("midpoint", {
          points: [
            { entityId: pocket.id, key: "center" },
            { entityId: plate.id, key: "bl" },
            { entityId: plate.id, key: "tr" },
          ],
        }),
        "con-pocket-centred",
      ),
    );

    for (const [id, ent, key, value, offset] of [
      ["dim-plate-width", plate, "br", BLANK_W, -14],
      ["dim-plate-height", plate, "tl", BLANK_H, -14],
      ["dim-pocket-width", pocket, "br", BLANK_W - 2 * POCKET_INSET, 8],
      ["dim-pocket-height", pocket, "tl", BLANK_H - 2 * POCKET_INSET, 8],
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

    // Two clamps, through the REAL generator path — the same call the Insert
    // dialog makes.
    //
    // `edge` is 0=Left, 1=Right, 2=Front, 3=Back, and the pair matters: OPPOSING
    // edges, so the plate is pinched and cannot pivot. Two adjacent edges would
    // leave it free to swing about the corner they share, which is the classic
    // way to find a part has moved halfway through a roughing pass.
    //
    // Each reaches 12mm onto the blank (x 40-52 and 268-280). The pocket wall
    // starts at x = 85, so there is 33mm of clearance — the clamps are keep-outs
    // the toolpath never has to negotiate, which is the point of putting them
    // where a machinist would.
    for (const [prefix, edge] of [
      ["clamp-left", 0],
      ["clamp-right", 1],
    ] as const) {
      const layersBefore = new Set(doc.layers.map((l) => l.id));
      const res = runGenerator(doc, GENERATORS.clamp, {
        edge,
        along: 0,
        width: 70,
        reach: 40,
        overhang: 12,
        height: CLAMP_HEIGHT,
      });
      // The generator mints ids with `uniqueId` — entity, group, feature AND the
      // Workholding layer it declares. Re-run the builder and every one would
      // churn. Named by generator KEY, which is the id a regenerate pairs on.
      reidGeneratedFeature(doc, res, prefix, layersBefore);
    }

    doc.tools.push({
      id: "tool-em-6",
      name: "6mm End Mill",
      toolType: "end-mill",
      flutes: 2,
      diameter: TOOL,
      feedrate: 1400,
      plungeRate: 300,
      spindleSpeed: 18000,
      safeZ: SAFE_Z,
    });

    const cut = {
      toolId: "tool-em-6",
      toolType: "end-mill",
      toolNumber: 1,
      diameter: TOOL,
      feedrate: 1400,
      plungeRate: 300,
      spindleSpeed: 18000,
      safeZ: SAFE_Z,
    } as const;

    const ops: CAMOperation[] = [
      {
        ...cut,
        id: "op-pocket-recess",
        name: "Pocket recess (adaptive)",
        type: "pocket",
        side: "inside",
        entityIds: [],
        regions: [{ containingLoops: [[pocket.id]] }],
        depth: -POCKET_DEPTH,
        stepdown: 4, // a deep axial bite is exactly what adaptive makes safe
        stepover: 0.35,
        // THE field this example exists for.
        pocketStrategy: "adaptive",
        // Roughing and finishing are ONE operation, not two. `finishPass` leaves
        // `finishAllowance` of radial skin on the wall through every stepdown and
        // takes it off in a single full-depth lap at the end, which is what
        // cleans the ridges between depth levels.
        //
        // Worth stating because getting it wrong is silent: `finishAllowance` is
        // read ONLY when `finishPass` is true. Set the allowance alone and the
        // rough clears right up to the wall — a separate finishing profile then
        // runs through empty air for its whole length. Pre-flight's `air-cut`
        // catches it, which is how this very file was corrected.
        finishPass: true,
        finishAllowance: 0.3,
      },
    ] as CAMOperation[];
    doc.operations.push(...ops);

    return doc;
  },
};

await runIfMain(example, import.meta.url);
