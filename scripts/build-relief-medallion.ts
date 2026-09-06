/**
 * Programmatic builder for the 3-D relief example.
 *
 * The height map is GENERATED, not embedded from a photo or a real STL, for two
 * reasons. A bundled example is inlined into the app bundle at build time
 * (`examples/*.rcam` via a `?raw` glob), so a real scan would cost far more than
 * every other example put together. And a closed-form surface is honest about
 * what it demonstrates: the shape is stated here in eight numbers instead of
 * being a blob nobody can re-derive.
 *
 * The bytes are a HEIGHT MAP, not a picture: `zRangeMM` is set, so 255 is the
 * model's top surface (no cut) and 0 its base (full depth). That flag suppresses
 * every tone control in the relief path — gamma, the white threshold, linear
 * light — because these bytes are lengths, and a gamma curve applied to a length
 * is a geometry error.
 *
 * The surface is a cabochon chosen to exercise the parts of a relief job that
 * differ from each other:
 *   - a vertical outer wall, which a raster finish smears and the steep-area
 *     contour pass exists to cut;
 *   - a flat land, where the finish should do nothing;
 *   - a dome, shallow at the apex and steepening toward its spring, which is
 *     where cusp-sized row spacing shows up;
 *   - one concentric groove, deliberately wider than the ball that finishes it,
 *     so the tool reaches the bottom instead of bridging it.
 *
 * Run:  npx tsx scripts/build-relief-medallion.ts
 */
import { FINISH_STEPOVER_FRACTION } from "../src/cam/scallop";
import type { CAMOperation } from "../src/cam/types";
import { registerHeightfield } from "../src/core/imageManager";
import { makeConstraint } from "../src/model/constraints";
import { CADDocument } from "../src/model/document";
import { RasterImageEntity } from "../src/model/entities";
import { writeExample } from "./writeExample";

const PX = 128; // height-map resolution, square
const SIZE = 100; // placed size, mm square  → 0.78mm per sample
const MARGIN = 10; // canvas margin around the medallion
const Z_RANGE = 12; // the model's full height, mm — the carve depth at true scale
const STOCK = 20; // 8mm carved out of 20mm stock leaves plenty under it
const BALL = 6; // finishing ball nose, mm
// Derived, not chosen: the relief dialog seeds finish row spacing at this
// fraction of the cutter (Vectric's 8-12% band), so a hand-built example that
// picked its own number would drift from what the app creates.
const ROWS = BALL * FINISH_STEPOVER_FRACTION;

// The surface, in normalised units (radius 1 = half the image, height 1 = top).
const RIM = 0.92; // dome springs from here; outside it is the flat land
const LAND = 0.25; // land height, so the outer wall is a real vertical step
const GROOVE_R = 0.6; // groove centre
const GROOVE_W = 0.09; // groove half-width (Gaussian sigma)
const GROOVE_D = 0.18; // groove depth

const gray = new Uint8Array(PX * PX);
for (let j = 0; j < PX; j++) {
  for (let i = 0; i < PX; i++) {
    // Row 0 is the TOP row of the buffer, which is the +Y edge on the canvas.
    const x = ((i + 0.5) / PX) * 2 - 1;
    const y = ((j + 0.5) / PX) * 2 - 1;
    const r = Math.hypot(x, y);

    let h: number;
    if (r > 1) {
      h = 0; // background: cut to full depth
    } else if (r > RIM) {
      h = LAND; // flat land between the wall and the dome
    } else {
      const t = r / RIM;
      h = LAND + (1 - LAND) * Math.sqrt(Math.max(0, 1 - t * t));
      h -= GROOVE_D * Math.exp(-(((r - GROOVE_R) / GROOVE_W) ** 2));
    }
    gray[j * PX + i] = Math.max(0, Math.min(255, Math.round(h * 255)));
  }
}

const imageId = registerHeightfield("Medallion", PX, PX, gray, { zRangeMM: Z_RANGE });

const doc = new CADDocument({ width: SIZE + 2 * MARGIN, height: SIZE + 2 * MARGIN }, "mm");
doc.stockThickness = STOCK;
doc.postProcessor = "grbl";

const medallion = doc.add(
  new RasterImageEntity(imageId, { x: MARGIN, y: MARGIN }, SIZE, SIZE, 0),
);

// An image is a rigid body by default (`constraintResize`/`constraintRotate` are
// off), so pinning its centre fully defines it — no size dimensions needed, and
// none would be honoured. Examples must not open blue (test/examplesConstrained).
doc.addConstraint(
  makeConstraint("fixedPoint", {
    points: [{ entityId: medallion.id, key: "center" }],
    params: [MARGIN + SIZE / 2, MARGIN + SIZE / 2],
  }),
);

doc.tools.push(
  {
    id: "tool-em-6",
    name: "6mm End Mill",
    toolType: "end-mill",
    diameter: 6,
    feedrate: 1800,
    plungeRate: 400,
    spindleSpeed: 18000,
    safeZ: 5,
  },
  {
    id: "tool-bn-6",
    name: "6mm Ball Nose",
    toolType: "ball-nose",
    diameter: 6,
    feedrate: 2400,
    plungeRate: 400,
    spindleSpeed: 20000,
    safeZ: 5,
  },
);

const common = { side: "outside" as const, entityIds: [medallion.id], depth: -Z_RANGE };

// A relief is ONE job stored as TWO operations, and the roughing pass must come
// first: they share the depth and the geometry, and the finish is only cheap
// because the rough already took the bulk (see camBarHelpers.comboOf).
const ops: CAMOperation[] = [
  {
    ...common,
    id: "op1",
    name: "3-D Relief 1 Rough",
    type: "relief-rough",
    toolId: "tool-em-6",
    toolType: "end-mill",
    toolNumber: 1,
    diameter: 6,
    feedrate: 1800,
    plungeRate: 400,
    spindleSpeed: 18000,
    safeZ: 5,
    stepdown: 2, // flat Z-levels through the 8mm of relief
    stepover: 0.5,
    finishAllowance: 0.4, // what the ball nose is left to skim off
    rampAngle: 3,
  },
  {
    ...common,
    id: "op2",
    name: "3-D Relief 1",
    type: "engrave", // an engrave on a height map IS the relief finish
    toolId: "tool-bn-6",
    toolType: "ball-nose",
    toolNumber: 2,
    diameter: 6,
    feedrate: 2400,
    plungeRate: 400,
    spindleSpeed: 20000,
    safeZ: 5,
    // Under the ball's own RADIUS (3mm on a ⌀6). A ball nose cannot cut deeper
    // than that in one axial bite, and the pre-flight `relief-engagement` check
    // says so: this shipped at 8 and was caught by posting the example, not by
    // the schema, which was perfectly happy with it.
    stepdown: 2,
    stepover: 0.4,
    // THE field that sets a relief finish's row spacing. `stepover` does NOT:
    // measured across 0.08/0.15/0.25 it moved the estimate by zero minutes.
    // Omit this and it falls back to DEFAULTS.rasterLineInterval — 0.1mm, which
    // is the LASER raster default and put this 100mm medallion at 1,000 rows and
    // 230 minutes for a 0.4um cusp no spindle can hold. At 0.6mm it is 42 minutes
    // and 15um.
    rasterLineInterval: ROWS,
    reliefSteepPass: true, // contour the vertical outer wall a raster pass smears
  },
];
doc.operations.push(...ops);

const out = "examples/relief-medallion.rcam";
writeExample(out, doc, "Relief Medallion");
console.log(
  `wrote ${out}: ${PX}×${PX} height map over ${SIZE}×${SIZE}mm ` +
    `(${(SIZE / PX).toFixed(2)}mm/sample), ${Z_RANGE}mm tall in ${STOCK}mm stock, ` +
    `${doc.operations.length} ops`,
);
