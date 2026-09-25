/**
 * Tier 1, and the example promoted to the welcome screen's Featured slot — so
 * this is the first RapidCAM document most people ever open, and the reference the
 * other builders follow.
 *
 * **The tag grows with the name.** That is the demo, and it is why the width is
 * not dimensioned: the two margin dimensions hold the name a fixed distance from
 * the hole on one side and from the right edge on the other, so retyping NAME as
 * a longer name lengthens the tag. Tier 1 is meant to teach "edit a dimension,
 * the drawing reflows"; this teaches the better version, which is that geometry
 * can follow content.
 *
 * Worth recording because it nearly got deleted: the previous file's odd-looking
 * numbers — a 59.6873 width, two dimensions both reading 11.35 — read at first
 * like a sketch somebody dragged until it looked right, and the first version of
 * this builder "fixed" them into a fixed 60mm tag. They were nothing of the
 * kind. 59.6873 is the DERIVED width of "NAME" at 10mm plus its two margins, in
 * exactly the same way the text's stored `position` is derived (a text's origin
 * is its baseline-left, so position is `centre − inkWidth/2` and the ink width
 * comes from the font). `test/examplesOrder.test.ts` is what caught it.
 *
 * So what was actually wrong here was presentation, not design: nothing named,
 * one layer called "Default", no metadata saying any of the above, and a margin
 * of 11.35 where a person would have typed 12.
 */
import { CADDocument } from "../src/model/document";
import { CircleEntity, RectEntity, TextEntity } from "../src/model/entities";
import { makeConstraint } from "../src/model/constraints";
import { makeDimension } from "../src/model/dimensions";
import {
  type Example,
  LAYER_COLOR,
  layer,
  named,
  runIfMain,
  withId,
  useBundledFonts,
} from "./exampleKit";

// Every number a user would have typed, in one place — which is also what makes
// the file worth editing: these are the fields the dimensions drive.
const TAG_H = 24;
const HOLE_DIA = 6;
const HOLE_INSET = 10; // hole centre from the left edge
const MARGIN = 12; // hole centre → name, and name → right edge
const TEXT_MM = 10;
const X0 = 15; // where the tag sits on the sheet
const Y0 = 12;
// Not a constant: the width is what the two margins and the name add up to.
const NOMINAL_W = 60;

export const example: Example = {
  file: "examples/keychain-tag.rcam",
  name: "Keychain Tag",
  async build() {
    await useBundledFonts();

    const doc = new CADDocument({ width: 90, height: 50 }, "mm");
    doc.stockThickness = 3;
    doc.metadata = {
      job: "Keychain tag",
      revision: "A",
      notes:
        "Double-click NAME and type a longer name — the tag grows to fit it. " +
        "The 12mm margins either side of the name are what drive the length, so the tag has no width dimension of its own.",
    };

    // Two layers, because the tag is cut and the name is engraved, and they are
    // not the same operation on any machine. One "Default" layer taught nobody
    // that.
    doc.layers = [
      layer("layer-cut", "Cut", LAYER_COLOR.cut),
      layer("layer-engrave", "Engrave", LAYER_COLOR.engrave),
    ];
    doc.activeLayerId = "layer-cut";

    const body = named(
      doc,
      new RectEntity({ x: X0, y: Y0 }, { x: X0 + NOMINAL_W, y: Y0 + TAG_H }, "ent-tag-body"),
      "Tag body",
    );
    body.layerId = "layer-cut";

    const hole = named(
      doc,
      new CircleEntity({ x: X0 + HOLE_INSET, y: Y0 + TAG_H / 2 }, HOLE_DIA / 2, "ent-tag-hole"),
      "Keyring hole",
    );
    hole.layerId = "layer-cut";

    const name = named(
      doc,
      new TextEntity("NAME", "roboto-regular", TEXT_MM, { x: 0, y: 0 }, 0, "ent-tag-name"),
      "Name text",
    );
    name.layerId = "layer-engrave";
    // Baseline-left origin, so centre the real ink box on the target point
    // rather than trusting the nominal size.
    const ink = name.bounds();
    name.translate({
      x: X0 + HOLE_INSET + MARGIN - ink.min.x,
      y: Y0 + TAG_H / 2 - (ink.min.y + ink.max.y) / 2,
    });
    // Store the file already at the solution, so opening it does not jump. The
    // right edge is the name's right margin — the derived width the demo is about.
    body.p1 = { x: name.bounds().max.x + MARGIN, y: Y0 + TAG_H };

    // Pin the sketch by one corner; everything else is relative to it.
    doc.addConstraint(
      withId(
        makeConstraint("fixedPoint", {
          points: [{ entityId: body.id, key: "bl" }],
          params: [X0, Y0],
        }),
        "con-tag-pin",
      ),
    );
    // The hole rides on the tag's vertical centreline. A `center` constraint
    // rather than a 12mm dimension because 12 is not a fact about the design —
    // it is half of 24, and saying so keeps the hole centred when the tag height
    // is edited, which is the whole promise of Tier 1. Without this the hole's Y
    // is a free DOF and the app reports the sketch under-constrained.
    doc.addConstraint(
      withId(
        makeConstraint("center", {
          points: [
            { entityId: hole.id, key: "c" },
            { entityId: body.id, key: "bl" },
            { entityId: body.id, key: "tl" },
          ],
          params: [1], // Y-only: the horizontal dimension below owns X.
        }),
        "con-tag-hole-centred",
      ),
    );
    // The name rides at the hole's height, so moving the hole moves the text.
    doc.addConstraint(
      withId(
        makeConstraint("horizontal", {
          points: [
            { entityId: hole.id, key: "c" },
            { entityId: name.id, key: "center" },
          ],
        }),
        "con-tag-name-level",
      ),
    );

    for (const [id, d] of [
      [
        "dim-tag-height",
        makeDimension("vertical", {
          points: [
            { entityId: body.id, key: "bl" },
            { entityId: body.id, key: "tl" },
          ],
          value: TAG_H,
          offset: -10,
        }),
      ],
      [
        "dim-tag-hole-inset",
        makeDimension("horizontal", {
          points: [
            { entityId: body.id, key: "bl" },
            { entityId: hole.id, key: "c" },
          ],
          value: HOLE_INSET,
          offset: 7,
        }),
      ],
      [
        "dim-tag-hole-dia",
        makeDimension("diameter", { entities: [hole.id], value: HOLE_DIA, offset: 2.356 }),
      ],
      // The two that make the tag grow. Left margin holds the name off the hole;
      // right margin holds the tag's right edge off the name. Neither the width
      // nor the name's position is dimensioned — both fall out of these.
      [
        "dim-tag-margin-left",
        makeDimension("horizontal", {
          points: [
            { entityId: hole.id, key: "c" },
            { entityId: name.id, key: "mid_l" },
          ],
          value: MARGIN,
          offset: 14,
        }),
      ],
      [
        "dim-tag-margin-right",
        makeDimension("horizontal", {
          points: [
            { entityId: name.id, key: "mid_r" },
            { entityId: body.id, key: "br" },
          ],
          value: MARGIN,
          offset: 14,
        }),
      ],
    ] as const) {
      doc.addDimension(withId(d, id));
    }

    return doc;
  },
};

await runIfMain(example, import.meta.url);
