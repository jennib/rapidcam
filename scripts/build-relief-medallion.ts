/**
 * A 3-D relief, and the example that shows a relief is ONE job stored as TWO
 * operations.
 *
 * The height map is GENERATED in closed form, not embedded from a photo or a
 * real STL, for two reasons. A bundled example is inlined into the app bundle at
 * build time (`examples/*.rcam` via a `?raw` glob), so a real scan would cost
 * more than every other example put together. And a closed-form surface is
 * honest about what it demonstrates: the shape is stated here in eight numbers
 * rather than being a blob nobody can re-derive. The image id is a content hash
 * of those bytes, so the same eight numbers always produce the same file.
 *
 * The bytes are a HEIGHT MAP, not a picture. `zRangeMM` is set, which makes 255
 * the model's top surface (no cut) and 0 its base (full depth), and suppresses
 * every tone control in the relief path — gamma, white threshold, linear light.
 * These bytes are LENGTHS, and a gamma curve applied to a length is a geometry
 * error, not a look.
 *
 * The surface is a cabochon chosen so each part of a relief job has something to
 * act on:
 *
 *  - a vertical outer wall, which a raster finish smears and which is the reason
 *    `reliefSteepPass` exists;
 *  - a flat land, where the finish should do nothing at all;
 *  - a dome, shallow at the apex and steepening toward its spring, which is
 *    where cusp-sized row spacing shows up;
 *  - one concentric groove, deliberately WIDER than the ball that finishes it,
 *    so the tool reaches the bottom instead of bridging it.
 *
 * Two numbers here are derived rather than chosen, and both were bugs first:
 * `rasterLineInterval` (not `stepover`) is what sets a relief finish's row
 * spacing, and the finish `stepdown` must stay under the ball's own RADIUS.
 * Their comments below carry the measurements.
 *
 * This builder predates the example kit and was registered by nothing, so it had
 * drifted from the file it claimed to build.
 */
import { FINISH_STEPOVER_FRACTION } from "../src/cam/scallop";
import type { CAMOperation } from "../src/cam/types";
import { registerHeightfield } from "../src/core/imageManager";
import { makeConstraint } from "../src/model/constraints";
import { CADDocument } from "../src/model/document";
import { RasterImageEntity } from "../src/model/entities";
import { type Example, LAYER_COLOR, layer, named, runIfMain, withId } from "./exampleKit";

const PX = 128; // height-map resolution, square
const SIZE = 100; // placed size, mm square → 0.78mm per sample
const MARGIN = 10; // canvas margin around the medallion
const Z_RANGE = 12; // the model's full height, mm — the carve depth at true scale
const STOCK = 20; // 12mm carved out of 20mm stock leaves plenty under it
const BALL = 6; // finishing ball nose, mm
// Derived, not chosen: the relief dialog seeds finish row spacing at this
// fraction of the cutter (Vectric's 8-12% band), so a hand-picked number here
// would drift from what the app itself creates.
const ROWS = BALL * FINISH_STEPOVER_FRACTION;

// The surface, in normalised units (radius 1 = half the image, height 1 = top).
const RIM = 0.92; // dome springs from here; outside it is the flat land
const LAND = 0.25; // land height, so the outer wall is a real vertical step
const GROOVE_R = 0.6; // groove centre
const GROOVE_W = 0.09; // groove half-width (Gaussian sigma)
const GROOVE_D = 0.18; // groove depth

const MEDALLION = "layer-medallion";

/** The cabochon, as a greyscale height map. */
function cabochon(): Uint8Array {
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
  return gray;
}

export const example: Example = {
  file: "examples/relief-medallion.rcam",
  name: "Relief Medallion",
  build() {
    const imageId = registerHeightfield("Medallion", PX, PX, cabochon(), { zRangeMM: Z_RANGE });

    const doc = new CADDocument({ width: SIZE + 2 * MARGIN, height: SIZE + 2 * MARGIN }, "mm");
    doc.stockThickness = STOCK;
    doc.metadata = {
      job: "Relief medallion",
      revision: "A",
      notes:
        "A relief is one job stored as two operations, and the rough must run first — the finish is only cheap because the rough already took the bulk. " +
        "The image is a height map, not a picture: zRangeMM makes 255 the top surface and 0 the base, and switches off every tone control, because these bytes are lengths.",
    };

    doc.layers = [layer(MEDALLION, "Medallion", LAYER_COLOR.part)];
    doc.activeLayerId = MEDALLION;

    const medallion = named(
      doc,
      // `id` is the EIGHTH parameter — flipX/flipY come first, and passing the
      // id in their place is a string where a boolean belongs.
      new RasterImageEntity(
        imageId,
        { x: MARGIN, y: MARGIN },
        SIZE,
        SIZE,
        0,
        false,
        false,
        "ent-medallion",
      ),
      "Medallion height map",
    );
    medallion.layerId = MEDALLION;

    // An image is a rigid body by default (`constraintResize`/`constraintRotate`
    // are off), so pinning its centre fully defines it — no size dimensions are
    // needed, and none would be honoured. Examples must not open blue
    // (test/examplesConstrained).
    doc.addConstraint(
      withId(
        makeConstraint("fixedPoint", {
          points: [{ entityId: medallion.id, key: "center" }],
          params: [MARGIN + SIZE / 2, MARGIN + SIZE / 2],
        }),
        "con-medallion-pin",
      ),
    );

    doc.tools.push(
      {
        id: "tool-em-6",
        name: "6mm End Mill",
        toolType: "end-mill",
        flutes: 2,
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

    // The roughing pass must come first: the two share depth and geometry, and
    // the finish is only affordable because the rough already took the bulk
    // (see camBarHelpers.comboOf).
    const ops: CAMOperation[] = [
      {
        ...common,
        id: "op-relief-rough",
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
        stepdown: 2, // flat Z-levels through the relief
        stepover: 0.5,
        finishAllowance: 0.4, // what the ball nose is left to skim off
        rampAngle: 3,
      },
      {
        ...common,
        id: "op-relief-finish",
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
        // Under the ball's own RADIUS (3mm on a ⌀6). A ball nose cannot cut
        // deeper than that in one axial bite, and pre-flight's
        // `relief-engagement` check says so. This shipped at 8 once and was
        // caught by POSTING the example — not by the schema, which was perfectly
        // happy with it.
        stepdown: 2,
        stepover: 0.4,
        // THE field that sets a relief finish's row spacing. `stepover` does
        // NOT: measured across 0.08/0.15/0.25 it moved the estimate by zero
        // minutes. Omit this and it falls back to DEFAULTS.rasterLineInterval —
        // 0.1mm, the LASER raster default, which put this 100mm medallion at
        // 1,000 rows and 230 minutes for a 0.4µm cusp no spindle can hold. At
        // 0.6mm it is 42 minutes and 15µm.
        rasterLineInterval: ROWS,
        reliefSteepPass: true, // contour the wall a raster pass smears
      },
    ] as CAMOperation[];
    doc.operations.push(...ops);

    return doc;
  },
};

await runIfMain(example, import.meta.url);
