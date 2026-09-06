/**
 * Programmatic builder for the laser score/fold example.
 *
 * Scoring is the one laser operation whose point is NOT to cut through, so an
 * example needs a part that is useless without the fold: a tray net. The four
 * score lines are where the card bends; the outline is cut right through. Same
 * machine, same file, two different powers — which is the whole idea.
 *
 * The net is a cross: a base with a flap on each side. Its outline is one closed
 * 12-vertex polyline, and the four folds are the base's own edges, so the score
 * lines sit exactly on the boundary between base and flap.
 *
 * Run:  npx tsx scripts/build-fold-tray.ts
 */
import type { CAMOperation } from "../src/cam/types";
import { makeConstraint } from "../src/model/constraints";
import { makeDimension } from "../src/model/dimensions";
import { CADDocument } from "../src/model/document";
import { LineEntity, PolylineEntity } from "../src/model/entities";
import { writeExample } from "./writeExample";

const W = 80; // tray base, mm
const H = 60;
const D = 25; // flap depth = the finished tray's wall height
const M = 10; // margin from the sheet edge
const CARD = 1.5; // 1.5mm card: thin enough to fold on a score

const doc = new CADDocument({ width: W + 2 * D + 2 * M, height: H + 2 * D + 2 * M }, "mm");
doc.machineKind = "laser";
doc.stockThickness = CARD;

// Base corners, which are also the four fold lines.
const x0 = M + D;
const y0 = M + D;
const x1 = x0 + W;
const y1 = y0 + H;

// The cross, counter-clockwise from the bottom flap's left corner. Each flap is
// a D-deep rectangle hanging off one base edge.
const net = doc.add(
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
  ),
);

const folds = [
  new LineEntity({ x: x0, y: y0 }, { x: x1, y: y0 }), // bottom
  new LineEntity({ x: x1, y: y0 }, { x: x1, y: y1 }), // right
  new LineEntity({ x: x1, y: y1 }, { x: x0, y: y1 }), // top
  new LineEntity({ x: x0, y: y1 }, { x: x0, y: y0 }), // left
].map((l) => doc.add(l));

// One `fixed` per entity pins every vertex at once — the same escape hatch
// box-joint-tab-slot uses for its 14-vertex panel. Constraining a 12-vertex net
// point by point would be 24 constraints teaching nobody anything, and an
// example must not open under-defined (test/examplesConstrained).
for (const e of [net, ...folds]) {
  doc.addConstraint(makeConstraint("fixed", { entities: [e.id] }));
}
doc.addDimension(
  makeDimension("horizontal", {
    points: [
      { entityId: folds[0].id, key: "a" },
      { entityId: folds[0].id, key: "b" },
    ],
    value: W,
    offset: -12,
  }),
);

const beam = {
  side: "outside" as const,
  toolType: "end-mill" as const,
  toolNumber: 1,
  diameter: 0.2, // beam width, not a cutter
  plungeRate: 300,
  spindleSpeed: 0,
  safeZ: 5,
  stepdown: CARD,
  stepover: 0.4,
  depth: -CARD,
  laserPasses: 1,
};

// Score BEFORE cutting. Once the outline is severed the part is loose on the
// bed, and a scoring pass over a part that has already moved is scrap.
const ops: CAMOperation[] = [
  {
    ...beam,
    id: "op1",
    name: "Score the fold lines",
    type: "score",
    entityIds: folds.map((f) => f.id),
    feedrate: 2400, // fast and weak: mark the surface, do not sever it
    laserPower: 22,
  },
  {
    ...beam,
    id: "op2",
    name: "Cut the net",
    type: "profile",
    entityIds: [net.id],
    feedrate: 600,
    laserPower: 95,
  },
];
doc.operations.push(...ops);

writeExample("examples/fold-tray.rcam", doc, "Fold-Up Tray");
console.log(
  `wrote examples/fold-tray.rcam: ${W}×${H}mm base, ${D}mm walls, ` +
    `net ${W + 2 * D}×${H + 2 * D}mm in ${CARD}mm card, ` +
    `${doc.entities.length - 1} entities, ${doc.operations.length} ops`,
);
