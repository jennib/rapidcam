/**
 * Programmatic builder for the V-carve inlay example.
 *
 * Hand-authoring this one is a trap: an inlay's numbers are a FIT, not a set of
 * independent preferences, and the file has to show numbers that actually seat.
 * Building it here lets the geometry and the fit be derived and stated once.
 *
 * The design is text, deliberately. A V-carve inlay's hardest case is a closed
 * counter — the hole in an "O" — because the male has to keep the counter as
 * standing material while the field around the letter is cleared away (#81).
 * "OAK" carries one, so the example exercises the thing most likely to be got
 * wrong rather than a shape that would work either way.
 *
 * Run:  npx tsx scripts/build-inlay-coaster.ts
 */
import { readFileSync } from "node:fs";
import type { CAMOperation } from "../src/cam/types";
import { getTextInkBox, loadFromUrl } from "../src/core/fontManager";
import { makeConstraint } from "../src/model/constraints";
import { makeDimension } from "../src/model/dimensions";
import { CADDocument } from "../src/model/document";
import { RectEntity, TextEntity } from "../src/model/entities";
import { writeExample } from "./writeExample";

const BOARD = 120; // square coaster blank, mm
const MARGIN = 10; // canvas margin around the blank
const STOCK = 12; // both boards are 12mm
const FONT = "roboto-bold";
const WORD = "OAK";
const SIZE = 46; // text height, mm

// The bundled face has to be resident before `getTextInkBox` can measure it;
// without this the ink box falls back to an estimate and the word sits visibly
// off-centre in the finished example.
// `loadFromFile` would content-address it as `font-<hash>`, which is NOT the id
// the file references; `loadFromUrl` registers under the id we ask for. It goes
// through `fetch`, and Node's fetch has no `file://` support — a data: URL is
// the one scheme both it and the browser agree on.
const bytes = readFileSync("public/fonts/roboto-bold.woff");
await loadFromUrl(FONT, "Roboto Bold", `data:font/woff;base64,${bytes.toString("base64")}`);

const doc = new CADDocument({ width: BOARD + 2 * MARGIN, height: BOARD + 2 * MARGIN }, "mm");
doc.stockThickness = STOCK;
doc.postProcessor = "grbl";

const board = doc.add(
  new RectEntity({ x: MARGIN, y: MARGIN }, { x: MARGIN + BOARD, y: MARGIN + BOARD }),
);

// Centre the word on the blank from its real ink extents, so the example opens
// looking composed rather than approximately placed. `position` is the text's
// baseline-left anchor, and the ink box is relative to it.
const ink = getTextInkBox(FONT, WORD, SIZE);
if (!ink) throw new Error(`no ink box for ${FONT} — is public/fonts/roboto-bold.woff present?`);
const centre = MARGIN + BOARD / 2;
const textPos = {
  x: centre - (ink.min.x + ink.max.x) / 2,
  y: centre - (ink.min.y + ink.max.y) / 2,
};
const word = doc.add(new TextEntity(WORD, FONT, SIZE, textPos, 0));

// Fully constrained, because a bundled example that opens blue teaches a
// newcomer that "kind of constrained" is normal (test/examplesConstrained).
doc.addConstraint(
  makeConstraint("fixedPoint", {
    points: [{ entityId: board.id, key: "bl" }],
    params: [MARGIN, MARGIN],
  }),
);
doc.addConstraint(
  makeConstraint("fixedPoint", {
    points: [{ entityId: word.id, key: "pos" }],
    params: [textPos.x, textPos.y],
  }),
);
doc.addDimension(
  makeDimension("horizontal", {
    points: [
      { entityId: board.id, key: "bl" },
      { entityId: board.id, key: "br" },
    ],
    value: BOARD,
    offset: -14,
  }),
);
doc.addDimension(
  makeDimension("vertical", {
    points: [
      { entityId: board.id, key: "bl" },
      { entityId: board.id, key: "tl" },
    ],
    value: BOARD,
    offset: -14,
  }),
);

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

const vbit = {
  side: "outside" as const,
  toolId: "tool-vbit-60",
  toolType: "v-bit" as const,
  toolNumber: 1,
  diameter: 12,
  vAngle: 60,
  feedrate: 1200,
  plungeRate: 300,
  spindleSpeed: 18000,
  safeZ: 5,
  stepdown: 3,
  stepover: 0.4,
};

const POCKET_DEPTH = 3; // female floor, mm below the surface

const ops: CAMOperation[] = [
  {
    ...vbit,
    id: "op1",
    name: "Inlay OAK",
    type: "inlay",
    entityIds: [word.id],
    // `depth` is the generic cut depth every op carries; the inlay's own floor
    // is `pocketDepth`, and the male takes that plus the saw allowance.
    depth: -POCKET_DEPTH,
    pocketDepth: POCKET_DEPTH,
    vStep: 0.4,
    // The fit, and the whole reason this example exists:
    glueGap: 0.25, // sinks the male's V so the flanks meet before the apex does
    sawAllowance: 1.5, // extra depth on the MALE only — stock to saw and plane flush
    inlayMargin: 10, // field cleared around the design on the male board
  },
];
doc.operations.push(...ops);

const out = "examples/inlay-coaster.rcam";
writeExample(out, doc, "Inlay Coaster");
console.log(
  `wrote ${out}: ${BOARD}×${BOARD}mm blank, "${WORD}" @ ${SIZE}mm, ` +
    `pocket ${POCKET_DEPTH}mm / gap ${ops[0].glueGap}mm / saw ${ops[0].sawAllowance}mm, ` +
    `${doc.entities.length - 1} entities, ${doc.operations.length} op`,
);
