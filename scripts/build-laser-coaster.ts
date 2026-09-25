/**
 * A laser drink coaster — and the first example to organise a laser job the way
 * a laser user already does.
 *
 * Every bundled laser file shipped with a single layer called "Default", which
 * is backwards for this audience specifically: LightBurn, where most of these
 * users come from, is built around a layer per operation — cut on one colour,
 * engrave on another — and the layer carries the power and speed. RapidCAM supports
 * exactly that (`LayerDef.laser`, resolved by `resolveOpLaser`), and no example
 * demonstrated it.
 *
 * So the three jobs live on three layers, each carrying its own recipe, and the
 * operations take their numbers from those layers at toolpath time. Re-tune the
 * Engrave layer's power and BOTH rings change — which is the point of a recipe
 * and is invisible when everything sits on "Default".
 *
 * The operations still carry their resolved numbers inline. That is the
 * documented contract rather than belt-and-braces: the layer wins, the op's
 * fields are the fallback, and a file never needs a recipe resolved in order to
 * load. `laserOverride: true` is how a single op opts out, which nothing here
 * does.
 *
 * Order is load-bearing and is the one thing that would scrap the part: both
 * engraves run BEFORE the cut, because once the outline is severed the coaster
 * is loose on the bed and anything that touches it afterwards lands somewhere
 * else. Pre-flight's `cut-free-before-finish` enforces it — reverse these three
 * and it reports an error.
 */
import type { CAMOperation } from "../src/cam/types";
import { makeConstraint } from "../src/model/constraints";
import { makeDimension } from "../src/model/dimensions";
import { CADDocument } from "../src/model/document";
import { CircleEntity, TextEntity } from "../src/model/entities";
import {
  type Example,
  LAYER_COLOR,
  layer,
  named,
  runIfMain,
  useBundledFonts,
  withId,
} from "./exampleKit";

const CX = 55;
const CY = 55;
const R_CUT = 45; // Ø90 coaster
const R_RING_OUTER = 40;
const R_RING_INNER = 36;
const STOCK = 3; // 3mm ply

const CUT = "layer-cut";
const ENGRAVE = "layer-engrave";
const FILL = "layer-fill";

export const example: Example = {
  file: "examples/laser-coaster.rcam",
  name: "Laser Coaster",
  async build() {
    await useBundledFonts();

    const doc = new CADDocument({ width: 110, height: 110 }, "mm");
    doc.stockThickness = STOCK;
    doc.machineKind = "laser";
    doc.metadata = {
      job: "Drink coaster",
      revision: "A",
      notes:
        "Each job is a layer with its own beam recipe, the way LightBurn organises one. Re-tune the Engrave layer's power and both rings follow — the operations read their numbers from the layer. " +
        "Both engraves run before the cut: once the outline is severed the coaster is loose on the bed.",
    };

    doc.layers = [
      layer(CUT, "Cut", LAYER_COLOR.cut, {
        laser: {
          kind: "cut",
          feedrate: 350,
          laserPower: 90,
          laserPasses: 2,
          // A beam has width. Compensating outward by half of it leaves the
          // coaster at the drawn Ø90 instead of 0.15mm under.
          kerfWidth: 0.15,
          airAssist: true,
        },
      }),
      layer(ENGRAVE, "Engrave", LAYER_COLOR.engrave, {
        laser: { kind: "engrave", feedrate: 1500, laserPower: 45, laserPasses: 1 },
      }),
      layer(FILL, "Fill", LAYER_COLOR.text, {
        laser: { kind: "fill", feedrate: 2000, laserPower: 60, laserPasses: 1 },
      }),
    ];
    doc.activeLayerId = CUT;

    const outline = named(
      doc,
      new CircleEntity({ x: CX, y: CY }, R_CUT, "ent-coaster-edge"),
      "Coaster edge",
    );
    outline.layerId = CUT;

    const rings = (
      [
        ["ent-ring-outer", "Ring, outer", R_RING_OUTER],
        ["ent-ring-inner", "Ring, inner", R_RING_INNER],
      ] as const
    ).map(([id, label, r]) => {
      const c = named(doc, new CircleEntity({ x: CX, y: CY }, r, id), label);
      c.layerId = ENGRAVE;
      return c;
    });

    const word = named(
      doc,
      new TextEntity("COFFEE", "roboto-bold", 12, { x: 0, y: 0 }, 0, "ent-word"),
      "Lettering",
    );
    word.layerId = FILL;
    const ink = word.bounds();
    word.translate({
      x: CX - (ink.min.x + ink.max.x) / 2,
      y: CY - (ink.min.y + ink.max.y) / 2,
    });

    doc.addConstraint(
      withId(
        makeConstraint("fixedPoint", {
          points: [{ entityId: outline.id, key: "c" }],
          params: [CX, CY],
        }),
        "con-coaster-pin",
      ),
    );
    for (const [i, ring] of rings.entries()) {
      doc.addConstraint(
        withId(
          makeConstraint("concentric", { entities: [outline.id, ring.id] }),
          `con-ring${i + 1}-concentric`,
        ),
      );
    }
    // The word follows the coaster's centre rather than being pinned at a
    // coordinate, so it stays centred if the diameter is edited.
    doc.addConstraint(
      withId(
        makeConstraint("center", {
          points: [
            { entityId: word.id, key: "center" },
            { entityId: outline.id, key: "c" },
          ],
        }),
        "con-word-centred",
      ),
    );

    for (const [id, ent, value, offset] of [
      ["dim-coaster-dia", outline, R_CUT * 2, 2.356],
      ["dim-ring-outer", rings[0], R_RING_OUTER * 2, 0.9],
      ["dim-ring-inner", rings[1], R_RING_INNER * 2, -0.9],
    ] as const) {
      doc.addDimension(
        withId(makeDimension("diameter", { entities: [ent.id], value, offset }), id),
      );
    }

    // Inline numbers mirror each layer's recipe: the layer wins at toolpath
    // time, these are the last resolved values and the fallback.
    const beam = {
      side: "outside",
      toolType: "end-mill",
      toolNumber: 1,
      diameter: 0.2,
      plungeRate: 300,
      spindleSpeed: 0,
      safeZ: 5,
      depth: -STOCK,
      stepdown: STOCK,
      stepover: 0.4,
    } as const;

    const ops: CAMOperation[] = [
      {
        ...beam,
        id: "op-engrave-rings",
        name: "Engrave rings",
        type: "engrave",
        entityIds: rings.map((r) => r.id),
        feedrate: 1500,
        laserPower: 45,
        laserPasses: 1,
      },
      {
        ...beam,
        id: "op-fill-lettering",
        name: "Fill-engrave lettering",
        type: "engrave",
        entityIds: [word.id],
        feedrate: 2000,
        laserPower: 60,
        laserPasses: 1,
        laserFill: true,
      },
      {
        ...beam,
        id: "op-cut-coaster",
        name: "Cut coaster",
        type: "profile",
        entityIds: [outline.id],
        feedrate: 350,
        laserPower: 90,
        laserPasses: 2,
        kerfWidth: 0.15,
        airAssist: true,
      },
    ] as CAMOperation[];
    doc.operations.push(...ops);

    return doc;
  },
};

await runIfMain(example, import.meta.url);
