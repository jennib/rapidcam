/**
 * The RapidCAM mark, drawn with the editor's own primitives.
 *
 * The one bundled example with **no operations at all**, deliberately. It is a
 * drawing, and it is here to show the sketch side on its own: circles held
 * concentric, a construction circle that guides without being cut, a Bézier, and
 * three diameter dimensions that actually drive.
 *
 * Two things in it that no other example shows:
 *
 *  - **`isConstruction`**. The 80mm ring is construction geometry — it is what
 *    the cross arms are laid out against, it is dimensioned, and it is not part
 *    of the artwork. A construction entity draws dashed, never posts, and is
 *    exactly how you carry a reference circle without cutting it.
 *  - **A Bézier as real geometry**, with its end node marked by a small circle,
 *    which is the mark's whole idea: a curve and the node that shapes it.
 *
 * `concentric` rather than three pinned centres: edit the ring's diameter and
 * the hub and the construction circle stay with it. The cross arms and the curve
 * are held by one `fixed`, because they sit at deliberate positions and
 * constraining a four-arm cross point by point would be two dozen constraints
 * teaching nobody anything — an example must not open under-defined
 * (test/examplesConstrained).
 *
 * The geometry is symmetric about the centre, so every arm is derived from a
 * single reach/length pair rather than from eight typed coordinates. Change
 * `ARM_IN` and all four arms move together — which is the property the
 * hand-authored file, with its eight literal endpoints, silently did not have.
 */
import { makeConstraint } from "../src/model/constraints";
import { makeDimension } from "../src/model/dimensions";
import { CADDocument } from "../src/model/document";
import { BezierEntity, CircleEntity, LineEntity } from "../src/model/entities";
import { type Example, LAYER_COLOR, layer, named, runIfMain, withId } from "./exampleKit";

const SIZE = 192; // square canvas
const C = SIZE / 2; // centre, 96
const R_RING = 60; // ⌀120 outer ring
const R_INNER = 40; // ⌀80 construction ring
const R_HUB = 7; // ⌀14 hub
const ARM_IN = 44; // where each cross arm starts, from centre
const ARM_OUT = 78; // and where it ends
const R_NODE = 2.5; // the node dot on the curve's end
const STOCK = 3;

const MARK = "layer-mark";
const GUIDE = "layer-guide";

export const example: Example = {
  file: "examples/rcam-logo.rcam",
  name: "RapidCAM Logo",
  build() {
    const doc = new CADDocument({ width: SIZE, height: SIZE }, "mm");
    doc.stockThickness = STOCK;
    doc.metadata = {
      job: "RapidCAM mark",
      revision: "A",
      notes:
        "A drawing, not a job — the one bundled example with no operations. The 80mm ring is construction geometry: dimensioned and drawn dashed, never cut. " +
        "Concentric rather than three pinned centres, so editing the outer diameter carries the hub and the guide with it.",
    };

    doc.layers = [
      layer(MARK, "Mark", LAYER_COLOR.part),
      layer(GUIDE, "Guides", LAYER_COLOR.construction),
    ];
    doc.activeLayerId = MARK;

    const ring = named(doc, new CircleEntity({ x: C, y: C }, R_RING, "ent-ring"), "Outer ring");
    ring.layerId = MARK;

    const innerRing = named(
      doc,
      new CircleEntity({ x: C, y: C }, R_INNER, "ent-inner-ring"),
      "Guide ring (construction)",
    );
    innerRing.layerId = GUIDE;
    // Construction: drawn dashed, dimensioned, never posted.
    innerRing.isConstruction = true;

    const hub = named(doc, new CircleEntity({ x: C, y: C }, R_HUB, "ent-hub"), "Hub");
    hub.layerId = MARK;

    // Four arms derived from one reach/length pair, not eight typed endpoints.
    const arms = (
      [
        ["top", 0, 1],
        ["bottom", 0, -1],
        ["left", -1, 0],
        ["right", 1, 0],
      ] as const
    ).map(([tag, dx, dy]) => {
      const l = named(
        doc,
        new LineEntity(
          { x: C + dx * ARM_IN, y: C + dy * ARM_IN },
          { x: C + dx * ARM_OUT, y: C + dy * ARM_OUT },
          `ent-arm-${tag}`,
        ),
        `Cross arm, ${tag}`,
      );
      l.layerId = MARK;
      return l;
    });

    // The curve, and the node that shapes it — the mark's actual idea.
    const curve = named(
      doc,
      new BezierEntity(
        { x: 56, y: 56 },
        { x: 82.667, y: 112 },
        { x: 109.333, y: 112 },
        { x: 136, y: 56 },
        "ent-curve",
      ),
      "Curve",
    );
    curve.layerId = MARK;

    const node = named(doc, new CircleEntity({ x: 136, y: 56 }, R_NODE, "ent-node"), "Node dot");
    node.layerId = MARK;

    doc.addConstraint(
      withId(
        makeConstraint("fixedPoint", {
          points: [{ entityId: ring.id, key: "c" }],
          params: [C, C],
        }),
        "con-ring-pin",
      ),
    );
    for (const [tag, ent] of [
      ["guide", innerRing],
      ["hub", hub],
    ] as const) {
      doc.addConstraint(
        withId(
          makeConstraint("concentric", { entities: [ent.id, ring.id] }),
          `con-${tag}-concentric`,
        ),
      );
    }
    doc.addConstraint(
      withId(
        makeConstraint("fixed", {
          entities: [...arms, curve, node].map((e) => e.id),
        }),
        "con-mark-fixed",
      ),
    );

    for (const [id, ent, value, offset] of [
      ["dim-ring-dia", ring, R_RING * 2, 2.356],
      ["dim-guide-dia", innerRing, R_INNER * 2, -2.356],
      ["dim-hub-dia", hub, R_HUB * 2, 1.571],
    ] as const) {
      doc.addDimension(
        withId(makeDimension("diameter", { entities: [ent.id], value, offset }), id),
      );
    }

    return doc;
  },
};

await runIfMain(example, import.meta.url);
