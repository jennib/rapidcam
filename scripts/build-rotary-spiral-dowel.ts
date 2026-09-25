/**
 * Milling on a rotary axis: the canvas is the unrolled surface of a dowel.
 *
 * The sibling of `tumbler-wrap`, and deliberately the MILL version of the same
 * idea — a spindle that emits real Z against a laser that emits none. X runs
 * along the dowel's axis, Y wraps around it, and the canvas height must be
 * π·diameter exactly.
 *
 * **That number was the bug this builder fixes.** The hand-authored file carried
 * a canvas height of `94.2478` — π×30 typed to four decimals. A wrapped line
 * drawn to the top edge then lands 0.00002mm short of the bottom edge, so the
 * seam does not close. It is far too small to see and far too small to cut, and
 * it is still wrong for the one reason that matters here: this file's whole job
 * is to teach that the canvas height IS the circumference. A reader who copies a
 * rounded constant has learned the wrong lesson. Computed, it closes exactly.
 *
 * The geometry is four lines and a name:
 *
 *  - two **rings**, drawn as full-height lines, which close on themselves once
 *    the surface rolls up;
 *  - two **spiral flutes**, which are straight lines on the unrolled sheet and
 *    become helices on the rod — the clearest thing about the whole unrolled
 *    model, and the reason a rotary job is authored flat;
 *  - the name, engraved with a narrow V-bit.
 *
 * A ball nose cuts the flutes because their floor should be round; a 30° V-bit
 * cuts the lettering because it holds a fine line. Two tools, so the job carries
 * a real tool change.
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

const DIAMETER = 30; // the dowel
const CIRC = Math.PI * DIAMETER; // one full revolution — COMPUTED, never typed
const LENGTH = 150; // canvas width = length of dowel in the chuck

const RING_A = 10;
const RING_B = 140;
const STOCK = 12;

const FLUTES = "layer-flutes";
const NAME = "layer-name";

export const example: Example = {
  file: "examples/rotary-spiral-dowel.rcam",
  name: "Rotary Spiral Dowel",
  async build() {
    await useBundledFonts();

    const doc = new CADDocument({ width: LENGTH, height: CIRC }, "mm");
    doc.machineKind = "mill-rotary";
    doc.rotary = { axisWord: "A", diameter: DIAMETER, wrapAxis: "y" };
    doc.stockThickness = STOCK;
    doc.metadata = {
      job: "Spiral-fluted dowel",
      revision: "A",
      notes:
        "The canvas height IS the circumference (π × 30), computed rather than typed — a rounded constant leaves the wrap seam open. " +
        "A straight line on this unrolled sheet is a helix on the rod, which is why a rotary job is drawn flat.",
    };

    doc.layers = [
      layer(FLUTES, "Rings & flutes", LAYER_COLOR.engrave),
      layer(NAME, "Name", LAYER_COLOR.text),
    ];
    doc.activeLayerId = FLUTES;

    // Full-height lines: rings around the dowel once the surface rolls up.
    const rings = ([RING_A, RING_B] as const).map((x, i) => {
      const l = named(
        doc,
        new LineEntity({ x, y: 0 }, { x, y: CIRC }, `ent-ring-${i === 0 ? "start" : "end"}`),
        `Ring, ${i === 0 ? "start" : "end"}`,
      );
      l.layerId = FLUTES;
      return l;
    });

    // Straight here, helical on the rod. Each climbs a third of a turn over its
    // run, which is what makes it a visible spiral rather than a near-axial
    // scratch.
    const flutes = (
      [
        ["a", 18, 50],
        ["b", 100, 132],
      ] as const
    ).map(([tag, x0, x1]) => {
      const l = named(
        doc,
        new LineEntity({ x: x0, y: 0 }, { x: x1, y: CIRC }, `ent-flute-${tag}`),
        `Spiral flute ${tag.toUpperCase()}`,
      );
      l.layerId = FLUTES;
      return l;
    });

    const name = named(
      doc,
      new TextEntity("RAPIDCAM", "roboto-regular", 8, { x: 0, y: 0 }, 0, "ent-name"),
      "Name",
    );
    name.layerId = NAME;
    const b = name.bounds();
    name.translate({
      x: (RING_A + RING_B) / 2 - (b.min.x + b.max.x) / 2,
      y: CIRC / 2 - (b.min.y + b.max.y) / 2,
    });

    // Every mark sits at a deliberate axial/angular position, so one `fixed`
    // holds the layout. An example must not open under-defined
    // (test/examplesConstrained), and constraining these point by point would be
    // a dozen constraints teaching nobody anything.
    doc.addConstraint(
      withId(
        makeConstraint("fixed", {
          entities: [...rings, ...flutes, name].map((e) => e.id),
        }),
        "con-layout-fixed",
      ),
    );

    doc.tools.push(
      {
        id: "tool-bn-3",
        name: "3mm Ball Nose",
        toolType: "ball-nose",
        diameter: 3,
        feedrate: 800,
        plungeRate: 250,
        spindleSpeed: 12000,
        safeZ: 5,
      },
      {
        id: "tool-vb-30",
        name: "30° V-Bit",
        toolType: "v-bit",
        diameter: 6,
        vAngle: 30,
        feedrate: 1000,
        plungeRate: 300,
        spindleSpeed: 18000,
        safeZ: 5,
      },
    );

    const ops: CAMOperation[] = [
      {
        id: "op-rings-and-flutes",
        name: "Rings & spiral flutes",
        type: "engrave",
        entityIds: [...rings, ...flutes].map((e) => e.id),
        side: "outside",
        toolId: "tool-bn-3",
        toolType: "ball-nose",
        toolNumber: 1,
        diameter: 3,
        feedrate: 800,
        plungeRate: 250,
        spindleSpeed: 12000,
        safeZ: 5,
        // Half the ball's radius, so the round floor is cut by the round part.
        depth: -1.5,
        stepdown: 0.75,
        stepover: 0.4,
      },
      {
        id: "op-engrave-name",
        name: "Engrave name",
        type: "engrave",
        entityIds: [name.id],
        side: "outside",
        toolId: "tool-vb-30",
        toolType: "v-bit",
        toolNumber: 2,
        diameter: 6,
        vAngle: 30,
        feedrate: 1000,
        plungeRate: 300,
        spindleSpeed: 18000,
        safeZ: 5,
        depth: -0.6,
        stepdown: 0.6,
        stepover: 0.4,
      },
    ] as CAMOperation[];
    doc.operations.push(...ops);

    return doc;
  },
};

await runIfMain(example, import.meta.url);
