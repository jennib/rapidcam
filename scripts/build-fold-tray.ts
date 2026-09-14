/**
 * The laser score/fold example: a tray net.
 *
 * Scoring is the one laser operation whose point is NOT to cut through, so the
 * example needs a part that is useless without the fold. The four score lines
 * are where the card bends; the outline is cut right through. Same machine, same
 * file, two powers — which is the whole idea, and is why the two jobs now live
 * on two layers carrying their own beam recipes rather than sharing a layer
 * called "Default". Re-tune the Score layer and both the power and the feed
 * follow, which is what a laser user expects of a layer.
 *
 * The net is a cross: a base with a flap on each side. Its outline is one closed
 * 12-vertex polyline, and the four folds are the base's own edges, so the score
 * lines sit exactly on the boundary between base and flap.
 *
 * Order is the thing that would scrap it. The score runs FIRST: once the outline
 * is severed the net is loose on the bed, and scoring a part that has already
 * shifted is scrap. `cut-free-before-finish` reports an error if these two are
 * swapped.
 */
import type { CAMOperation } from "../src/cam/types";
import { makeConstraint } from "../src/model/constraints";
import { makeDimension } from "../src/model/dimensions";
import { CADDocument } from "../src/model/document";
import { LineEntity, PolylineEntity } from "../src/model/entities";
import { type Example, LAYER_COLOR, layer, named, runIfMain, withId } from "./exampleKit";

const W = 80; // tray base, mm
const H = 60;
const D = 25; // flap depth = the finished tray's wall height
const M = 10; // margin from the sheet edge
const CARD = 1.5; // 1.5mm card: thin enough to fold on a score

const CUT = "layer-cut";
const SCORE = "layer-score";

export const example: Example = {
  file: "examples/fold-tray.rcam",
  name: "Fold-Up Tray",
  build() {
    const doc = new CADDocument(
      { width: W + 2 * D + 2 * M, height: H + 2 * D + 2 * M },
      "mm",
    );
    doc.machineKind = "laser";
    doc.stockThickness = CARD;
    doc.metadata = {
      job: "Fold-up tray",
      revision: "A",
      notes:
        "Two jobs, two layers, two powers: Score marks the fold lines at 22% without severing them, Cut takes the outline out at 95%. " +
        "Score runs first — once the outline is cut the net is loose on the bed, and scoring a part that has shifted is scrap.",
    };

    doc.layers = [
      layer(SCORE, "Score", LAYER_COLOR.score, {
        // Fast and weak: mark the surface, do not sever it.
        laser: { kind: "score", feedrate: 2400, laserPower: 22, laserPasses: 1 },
      }),
      layer(CUT, "Cut", LAYER_COLOR.cut, {
        laser: { kind: "cut", feedrate: 600, laserPower: 95, laserPasses: 1 },
      }),
    ];
    doc.activeLayerId = CUT;

    // Base corners, which are also the four fold lines.
    const x0 = M + D;
    const y0 = M + D;
    const x1 = x0 + W;
    const y1 = y0 + H;

    // The cross, counter-clockwise from the bottom flap's left corner. Each flap
    // is a D-deep rectangle hanging off one base edge.
    const net = named(
      doc,
      new PolylineEntity(
        [
          { x: x0, y: M },
          { x: x1, y: M },
          { x: x1, y: y0 },
          { x: x1 + D, y: y0 },
          { x: x1 + D, y: y1 },
          { x: x1, y: y1 },
          { x: x1, y: y1 + D },
          { x: x0, y: y1 + D },
          { x: x0, y: y1 },
          { x: M, y: y1 },
          { x: M, y: y0 },
          { x: x0, y: y0 },
        ],
        true,
        "ent-net",
      ),
      "Net outline",
    );
    net.layerId = CUT;

    const folds = (
      [
        ["bottom", { x: x0, y: y0 }, { x: x1, y: y0 }],
        ["right", { x: x1, y: y0 }, { x: x1, y: y1 }],
        ["top", { x: x1, y: y1 }, { x: x0, y: y1 }],
        ["left", { x: x0, y: y1 }, { x: x0, y: y0 }],
      ] as const
    ).map(([side, a, b]) => {
      const l = named(doc, new LineEntity(a, b, `ent-fold-${side}`), `Fold line, ${side}`);
      l.layerId = SCORE;
      return l;
    });

    // One `fixed` per entity pins every vertex at once — the same escape hatch
    // box-joint-tab-slot uses for its 14-vertex panel. Constraining a 12-vertex
    // net point by point would be 24 constraints teaching nobody anything, and
    // an example must not open under-defined (test/examplesConstrained).
    for (const e of [net, ...folds]) {
      doc.addConstraint(
        withId(makeConstraint("fixed", { entities: [e.id] }), `con-fixed-${e.id}`),
      );
    }
    doc.addDimension(
      withId(
        makeDimension("horizontal", {
          points: [
            { entityId: folds[0].id, key: "a" },
            { entityId: folds[0].id, key: "b" },
          ],
          value: W,
          offset: -12,
        }),
        "dim-base-width",
      ),
    );

    const beam = {
      side: "outside",
      toolType: "end-mill",
      toolNumber: 1,
      diameter: 0.2, // beam width, not a cutter
      plungeRate: 300,
      spindleSpeed: 0,
      safeZ: 5,
      stepdown: CARD,
      stepover: 0.4,
      depth: -CARD,
      laserPasses: 1,
    } as const;

    // Inline numbers mirror each layer's recipe: the layer wins at toolpath
    // time, these are the last resolved values and the fallback.
    const ops: CAMOperation[] = [
      {
        ...beam,
        id: "op-score-folds",
        name: "Score the fold lines",
        type: "score",
        entityIds: folds.map((f) => f.id),
        feedrate: 2400,
        laserPower: 22,
      },
      {
        ...beam,
        id: "op-cut-net",
        name: "Cut the net",
        type: "profile",
        entityIds: [net.id],
        feedrate: 600,
        laserPower: 95,
      },
    ] as CAMOperation[];
    doc.operations.push(...ops);

    return doc;
  },
};

await runIfMain(example, import.meta.url);
