/**
 * A laser job on a rotary axis — where the canvas IS the unrolled surface.
 *
 * This is the file that explains the diameter↔canvas lock, and it has to be
 * built rather than hand-authored because of it: the wrapped extent must equal
 * π·diameter EXACTLY (251.32741228718345mm for ⌀80), and a number typed to three
 * decimals is a seam that does not close. X runs along the tumbler's axis, Y
 * wraps around it, and `y = CIRC` is the same line on the rod as `y = 0`.
 *
 * Two consequences the geometry is chosen to show:
 *
 *  - a line spanning the full wrapped extent **closes on itself** once the sheet
 *    is rolled up, which is why the two rings are drawn as plain lines and not
 *    as circles;
 *  - there are TWELVE ticks, not thirteen. Every 30° of rotation means
 *    circumference ÷ 12, and a tick at `y = CIRC` would be the twelfth one
 *    engraved twice.
 *
 * The name reads AROUND the tumbler, so its baseline runs along the wrapped axis
 * — a quarter turn CCW from the usual left-to-right, which is how artwork for a
 * rotary job is laid out whenever you want it to read around the part.
 *
 * `stockThickness` is the tumbler wall and is informational here: a beam emits
 * no Z. The three jobs live on two layers carrying their own beam recipes, the
 * way a laser user organises a job.
 *
 * This builder predates the example kit, was registered by nothing, and wrote
 * `serializeDoc` output straight to disk rather than going through
 * `writeExample` — the exact bypass the kit's own docstring warns about. It had
 * drifted from the file it claimed to build.
 */
import type { CAMOperation } from "../src/cam/types";
import { makeConstraint } from "../src/model/constraints";
import { CADDocument } from "../src/model/document";
import { LineEntity, TextEntity } from "../src/model/entities";
import {
  type Example,
  LAYER_COLOR,
  layer,
  named,
  runIfMain,
  useBundledFonts,
  withId,
} from "./exampleKit";

const DIAMETER = 80; // mm — a 20oz-ish tumbler
const CIRC = Math.PI * DIAMETER; // one full revolution of surface
const LENGTH = 120; // mm of engravable height, along the rotary axis

const RING_A = 25;
const RING_B = 95;
const TICKS = 12;

const MARKS = "layer-marks";
const NAME = "layer-name";

export const example: Example = {
  file: "examples/tumbler-wrap.rcam",
  name: "Tumbler Wrap",
  async build() {
    await useBundledFonts();

    // The canvas IS the unrolled surface, so its height must be the
    // circumference exactly — computed, never typed.
    const doc = new CADDocument({ width: LENGTH, height: CIRC }, "mm");
    doc.machineKind = "laser-rotary";
    doc.rotary = { axisWord: "A", diameter: DIAMETER, wrapAxis: "y" };
    doc.stockThickness = 1.2; // the tumbler wall; a beam emits no Z
    doc.metadata = {
      job: "Tumbler wrap, ⌀80",
      revision: "A",
      notes:
        "The canvas height IS the circumference (π × 80), so a line spanning it closes on itself when the sheet rolls up — that is why the rings are lines, not circles. " +
        "Twelve ticks, not thirteen: a tick at the top edge is the same line on the rod as the one at the bottom. Change the diameter and the canvas height must follow.",
    };

    doc.layers = [
      layer(MARKS, "Rings & ticks", LAYER_COLOR.engrave, {
        laser: { kind: "engrave", feedrate: 1500, laserPower: 40, laserPasses: 1 },
      }),
      layer(NAME, "Name", LAYER_COLOR.text, {
        laser: { kind: "fill", feedrate: 2000, laserPower: 65, laserPasses: 1 },
      }),
    ];
    doc.activeLayerId = MARKS;

    // Full-width lines: rings around the tumbler once the surface is rolled up.
    const rings = ([RING_A, RING_B] as const).map((x, i) => {
      const l = named(
        doc,
        new LineEntity({ x, y: 0 }, { x, y: CIRC }, `ent-ring-${i === 0 ? "start" : "end"}`),
        `Band ring, ${i === 0 ? "start" : "end"}`,
      );
      l.layerId = MARKS;
      return l;
    });

    // One tick every 30° of rotation = circumference ÷ 12. No tick at y = CIRC.
    const ticks = Array.from({ length: TICKS }, (_, k) => {
      const y = (k * CIRC) / TICKS;
      const l = named(
        doc,
        new LineEntity({ x: RING_A, y }, { x: RING_A + 6, y }, `ent-tick-${k}`),
        `Tick, ${k * 30}°`,
      );
      l.layerId = MARKS;
      return l;
    });

    const name = named(
      doc,
      new TextEntity("RAPIDCAM", "roboto-bold", 18, { x: 0, y: 0 }, Math.PI / 2, "ent-name"),
      "Name",
    );
    name.layerId = NAME;
    // Centre it in the band using the real ink box, both along the axis and
    // around the circumference.
    const b = name.bounds();
    name.translate({
      x: (RING_A + RING_B) / 2 - (b.min.x + b.max.x) / 2,
      y: CIRC / 2 - (b.min.y + b.max.y) / 2,
    });

    // Every mark sits at a deliberate axial/angular position, so the layout is
    // fixed rather than under-defined — and constraining 15 entities point by
    // point would be dozens of constraints teaching nobody anything. An example
    // must not open under-defined (test/examplesConstrained).
    doc.addConstraint(
      withId(
        makeConstraint("fixed", {
          entities: [...rings, ...ticks, name].map((e) => e.id),
        }),
        "con-layout-fixed",
      ),
    );

    // Inline numbers mirror each layer's recipe: the layer wins at toolpath
    // time, these are the last resolved values and the fallback.
    const beam = {
      side: "outside",
      toolType: "end-mill",
      toolNumber: 1,
      diameter: 0.2, // beam kerf, not a cutter
      plungeRate: 300,
      spindleSpeed: 0,
      safeZ: 5,
      depth: -1,
      stepdown: 1,
      stepover: 0.4,
      laserPasses: 1,
    } as const;

    const ops: CAMOperation[] = [
      {
        ...beam,
        id: "op-engrave-rings",
        name: "Engrave rings",
        type: "engrave",
        entityIds: rings.map((e) => e.id),
        feedrate: 1500,
        laserPower: 40,
      },
      {
        ...beam,
        id: "op-engrave-ticks",
        name: "Engrave 30° ticks",
        type: "engrave",
        entityIds: ticks.map((e) => e.id),
        feedrate: 1500,
        laserPower: 40,
      },
      {
        ...beam,
        id: "op-fill-name",
        name: "Fill-engrave name",
        type: "engrave",
        entityIds: [name.id],
        feedrate: 2000,
        laserPower: 65,
        laserFill: true,
        laserFillSpacing: 0.2,
        laserOverscan: 2,
      },
    ] as CAMOperation[];
    doc.operations.push(...ops);

    return doc;
  },
};

await runIfMain(example, import.meta.url);
