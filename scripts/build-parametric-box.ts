/**
 * A flat-pack box's three panels, all driven by four variables.
 *
 * This exists because **no shipped example used `bindings`**, and only two of
 * sixteen used variables at all — in an app whose whole pitch is parametric CAD.
 * An LLM authoring a `.rcam` had never seen either field carry a value.
 *
 * Three parametric channels appear here, and the distinction between them is the
 * lesson, because it is not guessable:
 *
 *  - a **dimension with an `expr`** drives a measurement that is not a scalar DOF
 *    (a rectangle's width and height are exactly this — see `model/bindings.ts`,
 *    which says so);
 *  - a **`ScalarBinding`** drives a true scalar DOF and draws nothing on the
 *    canvas. `cr` (corner radius) is one, so one `cornerR` variable rounds all
 *    three panels at once;
 *  - **`stock`** is a built-in, not a variable anyone declared. The end panel is
 *    `boxD - 2 * stock` because it sits BETWEEN the sides, so its width follows
 *    the material thickness with nothing to keep in sync by hand. Change the
 *    stock in Settings and the panel resizes, and so does the cut: the profile's
 *    depth is `-(stock + 0.5)` (see the operation below).
 *
 * The depth was a typed -9.5 until a guide was written by changing the thickness
 * from 9 to 12 in the real app: the end panel resized to 96 mm as advertised and
 * the toolpath kept cutting 9.5 mm into 12 mm ply. Pre-flight caught it ("tabs are
 * on, but the cut only reaches 9.5mm into 12mm stock"), but an example whose one
 * advertised edit needs a second manual fix is a bad demonstration of "change one
 * number and the part follows".
 *
 * Not finger-jointed, deliberately. Fingers cannot be parametric in a static
 * file — the count changes the vertex count, and no dimension does that; the
 * existing box-joint example's own note says as much. So the joint is butt-and-
 * screw and the parametrics are real, rather than fingers that lie about being
 * editable.
 */
import { makeConstraint } from "../src/model/constraints";
import { makeDimension } from "../src/model/dimensions";
import { CADDocument } from "../src/model/document";
import { RectEntity, TextEntity } from "../src/model/entities";
import { makeVariable } from "../src/model/variables";
import type { CAMOperation } from "../src/cam/types";
import {
  type Example,
  LAYER_COLOR,
  layer,
  named,
  runIfMain,
  useBundledFonts,
  withId,
} from "./exampleKit";

const BOX_W = 180; // internal width
const BOX_D = 120; // internal depth
const BOX_H = 60; // height
const CORNER_R = 4;
const STOCK = 9; // 9mm ply

/**
 * Panel: [id, label, x, y, width, height, widthExpr, heightExpr].
 *
 * Stacked in a column sharing one left edge, which is a layout decision the
 * parametrics force rather than a stylistic one. Side by side, raising `boxW`
 * from 180 to 240 — the first edit this example invites — drove the SIDE panel
 * straight through the END panel. A sheet layout that collides on its own demo
 * teaches the wrong thing twice: that parts may overlap, and that nothing warns.
 * In a column every panel grows into empty space.
 */
const PANELS = [
  ["base", "BASE", 20, 190, BOX_W, BOX_D, "boxW", "boxD"],
  ["side", "SIDE", 20, 105, BOX_W, BOX_H, "boxW", "boxH"],
  // Sits between the two sides, so the material thickness is part of its size.
  ["end", "END", 20, 20, BOX_D - 2 * STOCK, BOX_H, "boxD - 2 * stock", "boxH"],
] as const;

export const example: Example = {
  file: "examples/parametric-box.rcam",
  name: "Parametric Box Panels",
  async build() {
    await useBundledFonts();

    const doc = new CADDocument({ width: 300, height: 340 }, "mm");
    doc.stockThickness = STOCK;
    doc.metadata = {
      job: "Flat-pack box",
      revision: "A",
      notes:
        "Edit boxW, boxD or boxH in the Variables panel and all three panels resize together. " +
        "cornerR drives every corner through a binding (no dimension on the canvas). " +
        "The end panel is boxD - 2 * stock and the cut depth is -(stock + 0.5), so changing the material thickness in Settings resizes the panel and keeps the cut going all the way through.",
    };

    doc.layers = [
      layer("layer-cut", "Cut", LAYER_COLOR.cut),
      layer("layer-label", "Label", LAYER_COLOR.engrave),
    ];
    doc.activeLayerId = "layer-cut";

    // `makeVariable` mints with `uniqueId` like the constraint and dimension
    // factories, so these need stamping too — the reproducibility guard caught
    // them churning on every rebuild.
    for (const [name, value] of [
      ["boxW", BOX_W],
      ["boxD", BOX_D],
      ["boxH", BOX_H],
      ["cornerR", CORNER_R],
    ] as const) {
      doc.variables.push(withId(makeVariable(name, String(value), "mm"), `var-${name}`));
    }

    const panelIds: string[] = [];
    for (const [key, label, x, y, w, h, wExpr, hExpr] of PANELS) {
      const rect = named(
        doc,
        new RectEntity({ x, y }, { x: x + w, y: y + h }, `ent-${key}-panel`),
        `${label[0]}${label.slice(1).toLowerCase()} panel`,
      );
      rect.layerId = "layer-cut";
      rect.cornerRadii = [CORNER_R, CORNER_R, CORNER_R, CORNER_R];
      panelIds.push(rect.id);

      const text = named(
        doc,
        new TextEntity(label, "roboto-bold", 12, { x: 0, y: 0 }, 0, `ent-${key}-label`),
        `${label[0]}${label.slice(1).toLowerCase()} label`,
      );
      text.layerId = "layer-label";
      const ink = text.bounds();
      text.translate({
        x: x + w / 2 - (ink.min.x + ink.max.x) / 2,
        y: y + h / 2 - (ink.min.y + ink.max.y) / 2,
      });

      // Organisational, not rigid: a frozen block owns its members' DOFs, which
      // is exactly what would stop the dimensions below from driving anything.
      doc.groups.push({
        id: `grp-${key}`,
        name: `${label[0]}${label.slice(1).toLowerCase()} panel`,
        entityIds: [rect.id, text.id],
      });

      doc.addConstraint(
        withId(
          makeConstraint("fixedPoint", {
            points: [{ entityId: rect.id, key: "bl" }],
            params: [x, y],
          }),
          `con-${key}-pin`,
        ),
      );
      // The label follows the panel's centre. Without this each text keeps two
      // free DOFs — the app reports the sketch under-constrained, and the label
      // sits still while its panel resizes around it, which is the one thing
      // this example is meant to demonstrate.
      doc.addConstraint(
        withId(
          makeConstraint("center", {
            points: [
              { entityId: text.id, key: "center" },
              { entityId: rect.id, key: "bl" },
              { entityId: rect.id, key: "tr" },
            ],
          }),
          `con-${key}-label-centred`,
        ),
      );
      doc.addDimension(
        withId(
          makeDimension("horizontal", {
            points: [
              { entityId: rect.id, key: "bl" },
              { entityId: rect.id, key: "br" },
            ],
            value: w,
            offset: -9,
            expr: wExpr,
          }),
          `dim-${key}-w`,
        ),
      );
      doc.addDimension(
        withId(
          makeDimension("vertical", {
            points: [
              { entityId: rect.id, key: "bl" },
              { entityId: rect.id, key: "tl" },
            ],
            value: h,
            offset: -9,
            expr: hExpr,
          }),
          `dim-${key}-h`,
        ),
      );
      // The binding. No canvas annotation — the corner radius follows `cornerR`
      // through the ƒx channel, which is what a ScalarBinding is for.
      doc.bindings.push({
        id: `bind-${key}-corner`,
        entityId: rect.id,
        scalarKey: "cr",
        expr: "cornerR",
      });
    }

    doc.tools.push({
      id: "tool-em-6",
      name: "6mm End Mill",
      toolType: "end-mill",
      flutes: 2,
      diameter: 6,
      feedrate: 1800,
      plungeRate: 400,
      spindleSpeed: 18000,
      safeZ: 5,
    });

    const cut: CAMOperation = {
      id: "op-cut-panels",
      name: "Cut panels",
      type: "profile",
      entityIds: panelIds,
      side: "outside",
      toolId: "tool-em-6",
      toolType: "end-mill",
      toolNumber: 1,
      diameter: 6,
      feedrate: 1800,
      plungeRate: 400,
      spindleSpeed: 18000,
      safeZ: 5,
      // Through the ply and a shade into the spoilboard so the panels come free.
      // The number is what the expression gives at the stock above; `paramExprs`
      // re-derives it whenever the material changes (the same binding
      // box-joint-tab-slot uses), so the cut cannot stop short of the new thickness.
      depth: -(STOCK + 0.5),
      paramExprs: { depth: "-(stock + 0.5)" },
      stepdown: 4.5,
      stepover: 0.4,
      tabs: { enabled: true, count: 4, width: 10, height: 3 },
      leadIn: { type: "arc", length: 3 },
      leadOut: { type: "arc", length: 3 },
    };
    doc.operations.push(cut);

    return doc;
  },
};

await runIfMain(example, import.meta.url);
