/**
 * A box-joint panel: the example where the CUTTER's shape, not the drawing,
 * decides whether the parts go together.
 *
 * Two things make this one worth having, and neither is the outline.
 *
 * **`cornerStyle: "tbone"`.** A round cutter cannot cut a square inside corner.
 * Drawn as-is, every slot would keep a fillet of the tool's radius in each
 * corner and the mating finger — which has square corners, because it is an
 * OUTSIDE profile — would not seat. A T-bone overcuts into the wall so the
 * corner clears. This is the single most common reason a joint cut on a router
 * "measures right and does not fit", and no other bundled example shows it.
 *
 * **The finger depth is the mating panel's THICKNESS.** That is what a box joint
 * is: the fingers pass through the other panel and finish flush with its face.
 * So it is `stock`, not a number somebody liked.
 *
 * That second point was wrong in the shipped file. It declared
 * `fingerDepth = stock` (6mm) as a variable, and then drew fingers 10mm deep —
 * the variable and the geometry disagreed, the variable was read by nothing, and
 * the joint as drawn would have stood 4mm proud of a 6mm panel. The geometry is
 * derived from the parameters here, so the two cannot drift apart again: change
 * `TAB` or the stock and the outline follows.
 *
 * The panel is held by one `fixed` and carries a REFERENCE dimension (`driving:
 * false`) reporting the tab width. A driving dimension on a fixed polyline would
 * be a conflict, and constraining fourteen vertices point by point would be
 * twenty-eight constraints teaching nobody anything — the same escape hatch
 * `fold-tray` uses, for the same reason. An example must not open under-defined
 * (test/examplesConstrained).
 *
 * `stock` reaches the toolpath for real through `paramExprs`: the profile's
 * depth is `-(stock + 0.5)`, so it always cuts half a millimetre into the
 * spoilboard whatever the material becomes.
 */
import type { CAMOperation } from "../src/cam/types";
import { makeConstraint } from "../src/model/constraints";
import { makeDimension } from "../src/model/dimensions";
import { CADDocument } from "../src/model/document";
import { PolylineEntity } from "../src/model/entities";
import { type Example, LAYER_COLOR, layer, named, runIfMain, withId } from "./exampleKit";

const X0 = 10;
const Y0 = 10;
const PANEL_W = 120;
const BASE_H = 50; // solid height below the fingers
const TAB = 20; // finger/slot pitch — the design parameter
const STOCK = 6; // and the finger depth, because that is what a box joint is
const FINGERS = PANEL_W / TAB; // 6 alternating bays

const TOP = Y0 + BASE_H; // y of the root of the fingers
const PANEL = "layer-panel";

/**
 * The outline, derived rather than typed.
 *
 * Up the right edge, then left along the top in `FINGERS` bays of `TAB`,
 * alternating between the root line and the finger tips, and back down the left
 * edge to close. Each bay contributes its two ends, so the vertical step between
 * bays falls out of the alternation instead of being placed by hand.
 */
function panelOutline(): { x: number; y: number }[] {
  const pts = [
    { x: X0, y: Y0 },
    { x: X0 + PANEL_W, y: Y0 },
  ];
  for (let k = 0; k < FINGERS; k++) {
    const y = k % 2 === 0 ? TOP : TOP + STOCK;
    pts.push({ x: X0 + PANEL_W - k * TAB, y });
    pts.push({ x: X0 + PANEL_W - (k + 1) * TAB, y });
  }
  return pts;
}

export const example: Example = {
  file: "examples/box-joint-tab-slot.rcam",
  name: "Box-Joint Tab & Slot Panel",
  build() {
    const doc = new CADDocument({ width: 140, height: 80 }, "mm");
    doc.stockThickness = STOCK;
    doc.metadata = {
      job: "Box-joint panel",
      revision: "B",
      notes:
        "cornerStyle 'tbone' is what makes this joint fit: a round cutter leaves a fillet in every square inside corner, and the mating finger has square ones. " +
        "Finger depth IS the mating panel's thickness — it is driven by stock, not chosen.",
    };

    doc.variables = [
      { id: "var-tabwidth", name: "tabWidth", expr: String(TAB), value: TAB },
      { id: "var-fingerdepth", name: "fingerDepth", expr: "stock", value: STOCK },
    ];

    doc.layers = [layer(PANEL, "Panel", LAYER_COLOR.part)];
    doc.activeLayerId = PANEL;

    const panel = named(
      doc,
      new PolylineEntity(panelOutline(), true, "ent-panel"),
      "Box-joint panel",
    );
    panel.layerId = PANEL;

    doc.addConstraint(withId(makeConstraint("fixed", { entities: [panel.id] }), "con-panel-fixed"));

    // A REFERENCE dimension: it reports the tab width rather than driving it.
    // The panel is `fixed`, so a driving dimension here would conflict.
    doc.addDimension(
      withId(
        makeDimension("horizontal", {
          points: [
            { entityId: panel.id, key: "v4" },
            { entityId: panel.id, key: "v5" },
          ],
          value: TAB,
          driving: false,
          offset: 12,
        }),
        "dim-tab-width",
      ),
    );

    const ops: CAMOperation[] = [
      {
        id: "op-cut-panel",
        name: "Cut panel outline",
        type: "profile",
        entityIds: [panel.id],
        side: "outside",
        // On a tool, so choosing a material in Project Settings reaches it.
        toolId: "tool-em-3",
        toolType: "end-mill",
        toolNumber: 1,
        // A 3mm cutter, so the T-bone relief stays small enough to hide in the
        // joint line. A 6mm one would eat half a finger.
        diameter: 3,
        feedrate: 800,
        plungeRate: 250,
        spindleSpeed: 18000,
        safeZ: 5,
        depth: -(STOCK + 0.5),
        // `stock` genuinely drives the cut: change the material and the depth
        // follows, instead of the number above going stale.
        paramExprs: { depth: "-(stock + 0.5)" },
        stepdown: 2,
        stepover: 0.4,
        // THE field this example exists for.
        cornerStyle: "tbone",
        tabs: { enabled: true, count: 4, width: 5, height: 1.5 },
      },
    ] as CAMOperation[];
    doc.tools.push({
      id: "tool-em-3",
      name: "3mm End Mill",
      toolType: "end-mill",
      flutes: 2,
      diameter: 3,
      feedrate: 800,
      plungeRate: 250,
      spindleSpeed: 18000,
      safeZ: 5,
    });
    doc.operations.push(...ops);

    return doc;
  },
};

await runIfMain(example, import.meta.url);
