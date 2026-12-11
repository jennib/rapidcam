/**
 * A kitchen drawer box, finger-jointed, cut flat from one half sheet of ½ in
 * plywood — the example for the Finger Joint tool.
 *
 * Sized for a 24 in base cabinet at counter depth, behind a 6 in drawer front:
 *
 *   - **boxW 21½ in.** A 24 in cabinet with ¾ in sides opens 22½ in; side-mount
 *     slides take ½ in a side.
 *   - **boxD 21 in.** Counter depth leaves room for 21 in slides behind the face.
 *   - **boxH 5 in.** The 6 in front is applied over the box and overhangs it by
 *     about ½ in top and bottom, so the box clears the rail above.
 *
 * Five panels: the bottom, and four walls at full length. Eight joints, exactly
 * as Vectric's Finger Joint tutorial joins its tray: every wall to the bottom
 * (walls get the fingers, the bottom the slots), and the walls to each other
 * round the ring, each wall fingered at one end and slotted at the other.
 * `test/fingerJointDrawerExample.test.ts` folds this file's own panels up into
 * the box and checks every point of it belongs to exactly one panel.
 *
 * The joints are LIVE, which is the point of the example: `boxW`, `boxD` and
 * `boxH` drive the panels through dimensions, and the walls are chained off the
 * bottom panel (`partGap` apart), so changing a size re-cuts every joint and
 * slides the walls clear. Depth follows the material thickness, so measuring
 * the actual sheet (½ in ply is often 0.47 in) and entering it in Machine
 * Settings re-cuts every finger to fit.
 *
 * Border + gap is 1¼ in, comfortably over the ½ in material: below the
 * thickness, the fingers of the two joints at a corner collide (pre-flight
 * warns; the tray fold test measured it).
 */
import type { CAMOperation } from "../src/cam/types";
import { makeConstraint } from "../src/model/constraints";
import { makeDimension } from "../src/model/dimensions";
import { CADDocument } from "../src/model/document";
import { RectEntity } from "../src/model/entities";
import type { FingerJointDef } from "../src/model/fingerJoint";
import { makeVariable } from "../src/model/variables";
import { type Example, LAYER_COLOR, layer, named, runIfMain, withId } from "./exampleKit";

const IN = 25.4;
const BOX_W = 21.5 * IN;
const BOX_D = 21 * IN;
const BOX_H = 5 * IN;
const STOCK = 0.5 * IN;
const GAP = 0.75 * IN; // between parts on the sheet: a ¼ in cutter plus room
const MARGIN = 0.75 * IN;

const CUT = "layer-cut";

interface Panel {
  key: string;
  name: string;
  w: number;
  h: number;
  wExpr: string;
  hExpr: string;
}

const BOTTOM: Panel = { key: "bottom", name: "Bottom", w: BOX_W, h: BOX_D, wExpr: "boxW", hExpr: "boxD" };
/** Stacked in a column right of the bottom, in this order, `partGap` apart. */
const WALLS: Panel[] = [
  { key: "front", name: "Front", w: BOX_W, h: BOX_H, wExpr: "boxW", hExpr: "boxH" },
  { key: "back", name: "Back", w: BOX_W, h: BOX_H, wExpr: "boxW", hExpr: "boxH" },
  { key: "left", name: "Left side", w: BOX_D, h: BOX_H, wExpr: "boxD", hExpr: "boxH" },
  { key: "right", name: "Right side", w: BOX_D, h: BOX_H, wExpr: "boxD", hExpr: "boxH" },
];

/** One setting for all eight joints — the form's, as a user would leave it. */
const JOINT = {
  fingerW: 0.75 * IN,
  gapW: 0.75 * IN,
  borderW: 0.5 * IN,
  allowance: 0.01 * IN,
  depthA: STOCK,
  depthB: STOCK,
  depthFromSheet: true,
  fillet: "dogbone" as const,
  // Just over the ¼ in cutter's radius, so the relief clears the corner.
  filletR: 0.13 * IN,
};

/**
 * Which edge meets which. On the bottom panel, x runs across the drawer and y
 * front to back, so its bottom edge is the front. Every wall is drawn with its
 * bottom edge (`mid_b`) on the drawer bottom; the side walls run front (left
 * end, `mid_l`) to back (`mid_r`), and the front and back walls left to right.
 */
const JOINTS: [string, string, string, string, string][] = [
  // [id, fingers panel, edge, slots panel, edge]
  ["fj-front-bottom", "front", "mid_b", "bottom", "mid_b"],
  ["fj-back-bottom", "back", "mid_b", "bottom", "mid_t"],
  ["fj-left-bottom", "left", "mid_b", "bottom", "mid_l"],
  ["fj-right-bottom", "right", "mid_b", "bottom", "mid_r"],
  // Round the ring: front → left → back → right → front.
  ["fj-front-left", "front", "mid_l", "left", "mid_l"],
  ["fj-left-back", "left", "mid_r", "back", "mid_l"],
  ["fj-back-right", "back", "mid_r", "right", "mid_r"],
  ["fj-right-front", "right", "mid_l", "front", "mid_r"],
];

const sizeDims = (doc: CADDocument, id: string, p: Panel) => {
  doc.addDimension(
    withId(
      makeDimension("horizontal", {
        points: [
          { entityId: id, key: "bl" },
          { entityId: id, key: "br" },
        ],
        value: p.w,
        offset: -0.5 * IN,
        expr: p.wExpr,
      }),
      `dim-${p.key}-w`,
    ),
  );
  // The bottom's height goes on its left, in the margin. A wall's goes on its
  // RIGHT: on the left it would crowd the gap between the bottom and the walls.
  const left = p.key === "bottom";
  doc.addDimension(
    withId(
      makeDimension("vertical", {
        points: left
          ? [
              { entityId: id, key: "bl" },
              { entityId: id, key: "tl" },
            ]
          : [
              { entityId: id, key: "br" },
              { entityId: id, key: "tr" },
            ],
        value: p.h,
        offset: left ? -0.5 * IN : 0.5 * IN,
        expr: p.hExpr,
      }),
      `dim-${p.key}-h`,
    ),
  );
};

export const example: Example = {
  file: "examples/finger-joint-drawer.rcam",
  name: "Finger-Jointed Kitchen Drawer",
  build() {
    // A 48 × 24 in half sheet.
    const doc = new CADDocument({ width: 48 * IN, height: 24 * IN }, "in");
    doc.stockThickness = STOCK;
    doc.metadata = {
      job: "Kitchen drawer box — 24 in base cabinet, 6 in front",
      revision: "A",
      notes:
        "Drawer box for a 24 in base cabinet at counter depth, behind a 6 in applied front: 21½ wide (22½ opening less ½ in a side for side-mount slides) × 21 deep (21 in slides) × 5 tall. " +
        "Eight finger joints, made with the Finger Joint tool: the walls are fingered into the bottom, and each wall into the next round the box. " +
        "Edit boxW, boxD or boxH in Variables and every joint re-cuts. Measure your plywood (½ in is often 0.47 in) and enter it in Machine Settings: the finger depth follows it. " +
        "Cut with a ¼ in end mill; the dog-bone relief is sized for it. Glue up square; the 6 in front screws on from inside.",
    };

    doc.layers = [layer(CUT, "Cut", LAYER_COLOR.cut)];
    doc.activeLayerId = CUT;

    for (const [name, mm] of [
      ["boxW", BOX_W],
      ["boxD", BOX_D],
      ["boxH", BOX_H],
      ["partGap", GAP],
    ] as const) {
      doc.variables.push(withId(makeVariable(name, String(+(mm / IN).toFixed(4)), "in"), `var-${name}`));
    }

    const rect = (p: Panel, x: number, y: number) => {
      const r = named(doc, new RectEntity({ x, y }, { x: x + p.w, y: y + p.h }, `ent-${p.key}`), p.name);
      r.layerId = CUT;
      sizeDims(doc, r.id, p);
      return r;
    };

    // The bottom is the one pinned part; everything else hangs off it.
    const bottom = rect(BOTTOM, MARGIN, MARGIN);
    doc.addConstraint(
      withId(
        makeConstraint("fixedPoint", { points: [{ entityId: bottom.id, key: "bl" }], params: [MARGIN, MARGIN] }),
        "con-bottom-pin",
      ),
    );

    const wallX = MARGIN + BOX_W + GAP;
    let y = MARGIN;
    let prev: RectEntity | null = null;
    const ids = new Map<string, string>([["bottom", bottom.id]]);
    for (const p of WALLS) {
      const r = rect(p, wallX, y);
      ids.set(p.key, r.id);
      if (!prev) {
        // The column starts level with the bottom panel, `partGap` to its right.
        doc.addConstraint(
          withId(
            makeConstraint("center", {
              points: [
                { entityId: r.id, key: "bl" },
                { entityId: bottom.id, key: "bl" },
              ],
              params: [1],
            }),
            `con-${p.key}-level`,
          ),
        );
        doc.addDimension(
          withId(
            makeDimension("horizontal", {
              points: [
                { entityId: bottom.id, key: "br" },
                { entityId: r.id, key: "bl" },
              ],
              value: GAP,
              offset: -0.3 * IN,
              expr: "partGap",
            }),
            `dim-${p.key}-gap`,
          ),
        );
      } else {
        // Each wall sits `partGap` above the last, left edges in line.
        doc.addConstraint(
          withId(
            makeConstraint("center", {
              points: [
                { entityId: r.id, key: "bl" },
                { entityId: prev.id, key: "bl" },
              ],
              params: [0],
            }),
            `con-${p.key}-aligned`,
          ),
        );
        doc.addDimension(
          withId(
            makeDimension("vertical", {
              points: [
                { entityId: prev.id, key: "tr" },
                { entityId: r.id, key: "br" },
              ],
              value: GAP,
              offset: 0.5 * IN,
              expr: "partGap",
            }),
            `dim-${p.key}-gap`,
          ),
        );
      }
      prev = r;
      y += p.h + GAP;
    }

    for (const [id, a, ae, b, be] of JOINTS) {
      const j: FingerJointDef = {
        id,
        ...JOINT,
        a: { entityId: ids.get(a)!, edgeKey: ae },
        b: { entityId: ids.get(b)!, edgeKey: be },
      };
      doc.fingerJoints.push(j);
    }
    doc.syncJoints();

    doc.tools.push({
      id: "tool-em-quarter",
      name: "¼ in End Mill",
      toolType: "end-mill",
      diameter: 0.25 * IN,
      feedrate: 60 * IN,
      plungeRate: 20 * IN,
      spindleSpeed: 18000,
      safeZ: 0.2 * IN,
    });

    const cut: CAMOperation = {
      id: "op-cut-panels",
      name: "Cut out panels",
      type: "profile",
      entityIds: [...ids.values()],
      side: "outside",
      toolId: "tool-em-quarter",
      toolType: "end-mill",
      toolNumber: 1,
      diameter: 0.25 * IN,
      feedrate: 60 * IN,
      plungeRate: 20 * IN,
      spindleSpeed: 18000,
      safeZ: 0.2 * IN,
      // Through the ply and half a millimetre into the spoilboard, whatever
      // thickness the sheet turns out to be.
      depth: -(STOCK + 0.5),
      paramExprs: { depth: "-(stock + 0.5)" },
      stepdown: 0.125 * IN,
      stepover: 0.4,
      // Holds each panel to the sheet until the last pass; snap and sand.
      // Tabs are spaced evenly round each outline, and three or four edges of
      // every panel are fingered, so some tabs land on a joint face whatever
      // the count. Four at ½ in (¼ in left standing after a ¼ in cutter) is
      // the choice where no tab straddles a corner on any panel at THESE
      // sizes. At 0.4 in one did on the left side and was cut into two scraps
      // (the cut oracle, test/adversary/examples.test.ts, counted it). After a
      // resize, check the 3D preview: the app cannot yet keep tabs off joints.
      tabs: { enabled: true, count: 4, width: 0.5 * IN, height: 0.125 * IN },
    } as CAMOperation;
    doc.operations.push(cut);

    return doc;
  },
};

await runIfMain(example, import.meta.url);
