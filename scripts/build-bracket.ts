/**
 * An L-bracket: one closed polyline driven to "Fully constrained".
 *
 * Tier 2's constraint example, and the design was already right — six segments,
 * each pinned horizontal or vertical, and four dimensions that between them fix
 * the overall size and both leg thicknesses. Edit any of the four and the whole
 * outline reflows while staying square, which is the thing being taught.
 *
 * Worth noticing how few dimensions that is. Six vertices are twelve degrees of
 * freedom; the H/V constraints take six and the pin takes two, leaving exactly
 * the four the dimensions supply. Adding a fifth would over-constrain it. That
 * economy is the lesson, and it only reads as a lesson once the constraints are
 * named in the Design Tree rather than sitting anonymously in a list.
 *
 * So the geometry is untouched; what this adds is the presentation the rest of
 * the examples got — a named part, a real layer, metadata, and ids that survive
 * a rebuild.
 */
import { makeConstraint, segmentRef } from "../src/model/constraints";
import { makeDimension } from "../src/model/dimensions";
import { CADDocument } from "../src/model/document";
import { PolylineEntity } from "../src/model/entities";
import { type Example, LAYER_COLOR, layer, named, runIfMain, withId } from "./exampleKit";

const X0 = 20;
const Y0 = 20;
const SPAN = 80; // overall width
const RISE = 60; // overall height
const LEG = 25; // thickness of both legs

/** The L, anticlockwise from the pinned bottom-left corner. */
const POINTS = [
  { x: X0, y: Y0 },
  { x: X0 + SPAN, y: Y0 },
  { x: X0 + SPAN, y: Y0 + LEG },
  { x: X0 + LEG, y: Y0 + LEG },
  { x: X0 + LEG, y: Y0 + RISE },
  { x: X0, y: Y0 + RISE },
];

/** Segment i runs from vertex i; even ones lie flat, odd ones stand up. */
const ORTHO = [
  "horizontal",
  "vertical",
  "horizontal",
  "vertical",
  "horizontal",
  "vertical",
] as const;

export const example: Example = {
  file: "examples/bracket.rcam",
  name: "L-Bracket",
  build() {
    const doc = new CADDocument({ width: 130, height: 110 }, "mm");
    doc.stockThickness = 6;
    doc.metadata = {
      job: "L-bracket",
      revision: "A",
      notes:
        "Fully constrained by six horizontal/vertical constraints plus four dimensions — edit any of them and the outline reflows while staying square. " +
        "A fifth dimension would over-constrain it: the H/V constraints and the corner pin already account for eight of the twelve degrees of freedom.",
    };

    doc.layers = [layer("layer-part", "Part", LAYER_COLOR.part)];
    doc.activeLayerId = "layer-part";

    // Vertex ids are left to default to their index strings. They are stable —
    // the same physical vertex has the same id in every copy of this file — and
    // `spliceVertices` is the only thing that mints fresh ones, which nothing
    // here does.
    const outline = named(doc, new PolylineEntity(POINTS, true, "ent-bracket"), "Bracket outline");
    outline.layerId = "layer-part";

    doc.addConstraint(
      withId(
        makeConstraint("fixedPoint", {
          points: [{ entityId: outline.id, key: "v0" }],
          params: [X0, Y0],
        }),
        "con-bracket-pin",
      ),
    );
    for (const [i, kind] of ORTHO.entries()) {
      doc.addConstraint(
        withId(
          makeConstraint(kind, { entities: [segmentRef(outline.id, String(i))] }),
          `con-bracket-seg${i}-${kind}`,
        ),
      );
    }

    const span = (a: number, b: number) => [
      { entityId: outline.id, key: `v${a}` },
      { entityId: outline.id, key: `v${b}` },
    ];
    for (const [id, d] of [
      [
        "dim-bracket-span",
        makeDimension("horizontal", { points: span(0, 1), value: SPAN, offset: -10 }),
      ],
      [
        "dim-bracket-rise",
        makeDimension("vertical", { points: span(0, 5), value: RISE, offset: -10 }),
      ],
      [
        "dim-bracket-leg-h",
        makeDimension("vertical", { points: span(1, 2), value: LEG, offset: 10 }),
      ],
      [
        "dim-bracket-leg-v",
        makeDimension("horizontal", { points: span(4, 5), value: LEG, offset: 10 }),
      ],
    ] as const) {
      doc.addDimension(withId(d, id));
    }

    return doc;
  },
};

await runIfMain(example, import.meta.url);
