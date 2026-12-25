/**
 * Two examples from one sketch — which is what the README has always claimed.
 *
 * `mounting-plate.rcam` is the Tier 1 parametric sketch; `mounting-plate-cam.rcam`
 * is described as "the same sketch as above, plus two ready-to-run operations".
 * That was true by copy-paste: two files, two sets of entity ids, and nothing
 * keeping the geometry in step. Edit one plate and the other quietly becomes a
 * different part while the sentence goes on claiming otherwise — the same shape
 * of defect as any other fact written down twice.
 *
 * `plateSketch` is now the one copy, and the CAM example is literally the sketch
 * plus operations.
 *
 * The DESIGN needed nothing. Its numbers were already the ones a person would
 * type (120 × 80, holes 15mm in, Ø8) and its constraints already say what they
 * mean: the centrelines are held by `midpoint` so they re-centre when the plate
 * resizes, the far holes are `symmetric` about them rather than positioned, and
 * `equal` makes one diameter dimension drive all four. Only one hole is placed.
 * That is the thing the tier is teaching and it was right.
 *
 * What it lacked was everything around the geometry: not one named object, a
 * single layer called "Default", and no metadata. The centrelines in particular
 * are construction geometry on the same layer as the part, where AutoCAD and
 * Fusion users both expect them on their own.
 */
import { makeConstraint } from "../src/model/constraints";
import { makeDimension } from "../src/model/dimensions";
import { CADDocument } from "../src/model/document";
import { CircleEntity, LineEntity, RectEntity } from "../src/model/entities";
import type { CAMOperation } from "../src/cam/types";
import { type Example, LAYER_COLOR, layer, named, runIfMain, withId } from "./exampleKit";

const X0 = 25; // plate bottom-left on the sheet
const Y0 = 25;
const W = 120;
const H = 80;
const INSET = 15; // hole centre from the plate corner
const HOLE_DIA = 8;
const STOCK = 10;

const PART = "layer-part";
const CENTRE = "layer-centrelines";

/** Corner holes, anticlockwise from bottom-left — only the first is positioned. */
const HOLES = [
  ["bl", "Hole, bottom left", INSET, INSET],
  ["br", "Hole, bottom right", W - INSET, INSET],
  ["tr", "Hole, top right", W - INSET, H - INSET],
  ["tl", "Hole, top left", INSET, H - INSET],
] as const;

/**
 * The plate, its centrelines and its four holes, fully constrained.
 *
 * Returns the ids the CAM example needs to hang operations on, so that file
 * names geometry rather than repeating it.
 */
function plateSketch(doc: CADDocument): { plateId: string; holeIds: string[] } {
  doc.stockThickness = STOCK;
  doc.layers = [
    layer(PART, "Part", LAYER_COLOR.part),
    // Construction geometry on its own layer, which is where a CAD user looks
    // for it — and it is what makes the layer list worth opening at all.
    layer(CENTRE, "Centrelines", LAYER_COLOR.construction),
  ];
  doc.activeLayerId = PART;

  const plate = named(
    doc,
    new RectEntity({ x: X0, y: Y0 }, { x: X0 + W, y: Y0 + H }, "ent-plate"),
    "Plate outline",
  );
  plate.layerId = PART;

  const vCentre = named(
    doc,
    new LineEntity({ x: X0 + W / 2, y: Y0 }, { x: X0 + W / 2, y: Y0 + H }, "ent-centreline-v"),
    "Centreline, vertical",
  );
  const hCentre = named(
    doc,
    new LineEntity({ x: X0, y: Y0 + H / 2 }, { x: X0 + W, y: Y0 + H / 2 }, "ent-centreline-h"),
    "Centreline, horizontal",
  );
  for (const l of [vCentre, hCentre]) {
    l.layerId = CENTRE;
    l.isConstruction = true;
  }

  const holes = HOLES.map(([key, label, dx, dy]) => {
    const c = named(
      doc,
      new CircleEntity({ x: X0 + dx, y: Y0 + dy }, HOLE_DIA / 2, `ent-hole-${key}`),
      label,
    );
    c.layerId = PART;
    return c;
  });
  const [bl, br, tr, tl] = holes;

  doc.addConstraint(
    withId(
      makeConstraint("fixedPoint", {
        points: [{ entityId: plate.id, key: "bl" }],
        params: [X0, Y0],
      }),
      "con-plate-pin",
    ),
  );

  // Each centreline's ends sit at the midpoints of the plate edges they span, so
  // both re-centre the moment the plate is resized.
  const mid = (id: string, line: LineEntity, end: "a" | "b", c1: string, c2: string): void => {
    doc.addConstraint(
      withId(
        makeConstraint("midpoint", {
          points: [
            { entityId: line.id, key: end },
            { entityId: plate.id, key: c1 },
            { entityId: plate.id, key: c2 },
          ],
        }),
        id,
      ),
    );
  };
  mid("con-centreline-v-a", vCentre, "a", "bl", "br");
  mid("con-centreline-v-b", vCentre, "b", "tl", "tr");
  mid("con-centreline-h-a", hCentre, "a", "bl", "tl");
  mid("con-centreline-h-b", hCentre, "b", "br", "tr");

  // The other three holes are MIRRORED, not placed. Reflecting bottom-left about
  // the vertical centreline gives bottom-right; about the horizontal gives
  // top-left; and top-right is top-left reflected again.
  const sym = (id: string, a: CircleEntity, b: CircleEntity, about: LineEntity): void => {
    doc.addConstraint(
      withId(
        makeConstraint("symmetric", {
          points: [
            { entityId: a.id, key: "c" },
            { entityId: b.id, key: "c" },
          ],
          entities: [about.id],
        }),
        id,
      ),
    );
  };
  sym("con-hole-mirror-v", bl, br, vCentre);
  sym("con-hole-mirror-h", bl, tl, hCentre);
  sym("con-hole-mirror-v2", tl, tr, vCentre);

  // One diameter dimension drives all four through these.
  for (const [i, other] of [br, tl, tr].entries()) {
    doc.addConstraint(
      withId(makeConstraint("equal", { entities: [bl.id, other.id] }), `con-hole-equal-${i + 1}`),
    );
  }

  for (const [id, d] of [
    [
      "dim-plate-width",
      makeDimension("horizontal", {
        points: [
          { entityId: plate.id, key: "bl" },
          { entityId: plate.id, key: "br" },
        ],
        value: W,
        offset: -12,
      }),
    ],
    [
      "dim-plate-height",
      makeDimension("vertical", {
        points: [
          { entityId: plate.id, key: "bl" },
          { entityId: plate.id, key: "tl" },
        ],
        value: H,
        offset: -12,
      }),
    ],
    [
      "dim-hole-inset-x",
      makeDimension("horizontal", {
        points: [
          { entityId: plate.id, key: "bl" },
          { entityId: bl.id, key: "c" },
        ],
        value: INSET,
        offset: 8,
      }),
    ],
    [
      "dim-hole-inset-y",
      makeDimension("vertical", {
        points: [
          { entityId: plate.id, key: "bl" },
          { entityId: bl.id, key: "c" },
        ],
        value: INSET,
        offset: 8,
      }),
    ],
    [
      "dim-hole-dia",
      makeDimension("diameter", { entities: [bl.id], value: HOLE_DIA, offset: 2.356 }),
    ],
  ] as const) {
    doc.addDimension(withId(d, id));
  }

  return { plateId: plate.id, holeIds: holes.map((h) => h.id) };
}

function baseDoc(): CADDocument {
  return new CADDocument({ width: 170, height: 130 }, "mm");
}

export const sketchExample: Example = {
  file: "examples/mounting-plate.rcam",
  name: "Mounting Plate",
  build() {
    const doc = baseDoc();
    plateSketch(doc);
    doc.metadata = {
      job: "Mounting plate",
      revision: "A",
      notes:
        "Double-click 120 or 80 and the holes track their corners; double-click Ø8 and all four resize. " +
        "Only the bottom-left hole is positioned — the rest are mirrored about the centrelines, which are themselves held to the plate's midpoints.",
    };
    return doc;
  },
};

export const camExample: Example = {
  file: "examples/mounting-plate-cam.rcam",
  name: "Mounting Plate + CAM",
  build() {
    const doc = baseDoc();
    const { plateId, holeIds } = plateSketch(doc);
    doc.metadata = {
      job: "Mounting plate",
      revision: "A",
      notes:
        "The Tier 1 sketch with two ready-to-run toolpaths. Drill first, then profile: the outline is what frees the part, so it goes last. " +
        "The outline cuts 1mm past the 10mm stock. The holes are full width right through it, so the drill's point goes 2.4mm into the spoilboard.",
    };

    doc.tools.push(
      {
        id: "tool-drill-8",
        name: "8mm Drill",
        toolType: "drill",
        diameter: 8,
        tipAngle: 118,
        feedrate: 200,
        plungeRate: 120,
        spindleSpeed: 6000,
        safeZ: 5,
      },
      {
        id: "tool-em-6",
        name: "6mm End Mill",
        toolType: "end-mill",
        flutes: 2,
        diameter: 6,
        feedrate: 900,
        plungeRate: 250,
        spindleSpeed: 18000,
        safeZ: 5,
      },
    );

    const through = -(STOCK + 1);
    const ops: CAMOperation[] = [
      {
        id: "op-drill",
        name: "Drill holes",
        type: "drill",
        entityIds: holeIds,
        side: "outside",
        toolId: "tool-drill-8",
        toolType: "drill",
        toolNumber: 1,
        diameter: 8,
        tipAngle: 118,
        feedrate: 200,
        plungeRate: 120,
        spindleSpeed: 6000,
        safeZ: 5,
        // Full width to the underside; the drill's point goes on below it.
        depth: -STOCK,
        drillTipThrough: true,
        stepdown: 3,
        stepover: 0.4,
      },
      {
        id: "op-profile",
        name: "Profile outline",
        type: "profile",
        entityIds: [plateId],
        side: "outside",
        toolId: "tool-em-6",
        toolType: "end-mill",
        toolNumber: 2,
        diameter: 6,
        feedrate: 900,
        plungeRate: 250,
        spindleSpeed: 18000,
        safeZ: 5,
        depth: through,
        stepdown: 2,
        stepover: 0.4,
        tabs: { enabled: true, count: 4, width: 10, height: 2 },
        leadIn: { type: "arc", length: 3 },
        leadOut: { type: "arc", length: 3 },
      },
    ];
    doc.operations.push(...ops);
    return doc;
  },
};

await runIfMain(sketchExample, import.meta.url);
