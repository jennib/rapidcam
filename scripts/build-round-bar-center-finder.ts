/**
 * A round-bar center finder, cut two ways from one sketch: on a mill, and on a laser.
 *
 * The tool is a flat plate with a 90° corner, and a lip along each of the two edges
 * that meet there. The plate lies on the end of the bar; the lips hang down and hug
 * the bar's side. A circle tangent to both faces of a right-angle corner has its
 * center on the corner's bisector, so a slot cut along the bisector shows a scribe
 * exactly where a line through the center runs. Move the tool round the bar, scribe
 * again, and the two lines cross at the center.
 *
 * Cut from sheet, the lips are a second part: an L-shaped strip glued under the plate,
 * flush along its two straight edges. That is why there are two outlines on the sheet.
 * (The pictures this was drawn from are one printed piece with the lips moulded in; a
 * sheet cannot do that, and a mill could only by machining the underside, which is a
 * different example.)
 *
 * Four pin holes register the two parts for gluing: one in each lip of the fence and
 * the matching spot in the plate, each placed from its own part's corner by the same two
 * numbers. A 4mm lip glued by eye slips, and a slipped fence puts the contact faces off
 * the slot's line; pinned through the holes (wire, brads) it cannot.
 *
 * One builder, two files, because a document has one `machineKind` — a mill job and a
 * laser job cannot share a file (hybrid setups are not built). The sketch is written
 * once and each file adds what its machine needs, as `build-mounting-plate.ts` does, so
 * the two cannot drift into different parts.
 *
 * Everything is driven by `barMax` and `barMin`, the bars the tool should seat. Measured
 * from the INSIDE corner of the lips, `seat` from the plate's corner, a bar of radius r
 * has its center r * 2^0.5 along the bisector and touches each lip r along it. So the
 * lips must run past r with something to spare, the slot must reach from the smallest
 * bar's center to the largest bar's far side, and the tail must be long enough to carry
 * it. Those are the derived variables; each one is a line of arithmetic and says why.
 *
 * Every 45° offset here is a pair of equal horizontal and vertical dimensions, not a
 * `perpendicular` or `equal` constraint. The first version of this example was a
 * V-notch plate built that way: it solved from a fresh load and then failed to converge
 * on two of nine ordinary edits, leaving the plate skewed and the status bar red.
 * Perpendicular and equal are nonlinear; dimensions on the same points are linear, and
 * those nine edits all converged. The expression language has no trig, so an angle
 * could not have been a variable anyway, and `2 ^ 0.5` is where the 45° lives.
 *
 * The smallest bar is `barMin`, which sets where the slot starts. The tail's two end
 * corners carry a literal radius, not a bound one: a polyline's `cr` binding rounds every
 * corner at once, which would blunt the 90° corner that does the locating.
 */
import type { CAMOperation } from "../src/cam/types";
import { makeConstraint, segmentRef } from "../src/model/constraints";
import { makeDimension } from "../src/model/dimensions";
import { CADDocument } from "../src/model/document";
import { CircleEntity, LineEntity, PolylineEntity, RectEntity } from "../src/model/entities";
import { makeVariable } from "../src/model/variables";
import { type Example, LAYER_COLOR, layer, named, runIfMain, withId } from "./exampleKit";

const X0 = 20; // the plate's corner on the sheet
const Y0 = 120;
const STOCK = 3; // 3mm sheet, both parts, both files

const BAR_MAX = 50; // largest bar the tool seats
const BAR_MIN = 10; // smallest: sets where the slot starts
const LIP_W = 4; // width of the lip strip
const FENCE_MARGIN = 12; // lip left beyond the largest bar's contact point
const SLOT_W = 2;
const WALL = 4; // plate left each side of the slot, and past its end
const REACH = 2; // how far the slot starts before the smallest bar's center
const GAP = 12; // between the plate and the fence on the sheet
const PIN_AT = 8; // a pin hole's center, back from the lip's far end
const PIN_DIA = 1.5; // wire or brad; a literal dimension, change it with the drill

// What the formulas in `plateSketch` evaluate to. Written out, not typed, because a
// dimension's `value` has to equal its `expr` at load or the first solve moves the
// geometry — and these use the same operations in the same order as the expression
// parser, so the floats agree to the last bit.
const SEAT = LIP_W * 2 ** 0.5;
const LIP_DIAG = LIP_W / 2 ** 0.5;
const FENCE_LEN = BAR_MAX / 2 + LIP_W + FENCE_MARGIN;
const RUN = FENCE_LEN / 2 ** 0.5;
const TAIL_W = SLOT_W + 2 * WALL;
const TAIL_R = TAIL_W / 2;
const SLOT_START = SEAT + BAR_MIN / 2 ** 0.5 - REACH;
const SLOT_END = SEAT + (BAR_MAX / 2) * (2 ** 0.5 + 1);
const SLOT_LEN = SLOT_END - SLOT_START;
const TAIL_LEN = SLOT_END + WALL - (2 * RUN - TAIL_R);
// A pin hole sits on the lip's center line, `pinAt` back from its end: along the lip that
// is (fenceLen - pinAt), across it half the lip's width inward, then rotated 45°.
const PIN_X = (FENCE_LEN - PIN_AT + LIP_W / 2) / 2 ** 0.5;
const PIN_Y = (FENCE_LEN - PIN_AT - LIP_W / 2) / 2 ** 0.5;

const PART = "layer-part";
const BISECTOR = "layer-bisector";

/**
 * The plate, anticlockwise from nothing in particular: the corner, up the top fence,
 * back along the barb, out along the tail's top edge, round its end, and home.
 */
const PLATE_POINTS = [
  { x: X0, y: Y0 }, // P0 the corner
  { x: X0 + RUN, y: Y0 + RUN }, // P1 top fence's far end
  { x: X0 + 2 * RUN - TAIL_R, y: Y0 + TAIL_R }, // P2 where the barb meets the tail
  { x: X0 + 2 * RUN - TAIL_R + TAIL_LEN, y: Y0 + TAIL_R }, // P3 tail end, top
  { x: X0 + 2 * RUN - TAIL_R + TAIL_LEN, y: Y0 - TAIL_R }, // P4 tail end, bottom
  { x: X0 + 2 * RUN - TAIL_R, y: Y0 - TAIL_R }, // P5
  { x: X0 + RUN, y: Y0 - RUN }, // P6 bottom fence's far end
];

/** The fence's corner on the sheet: under the plate's lowest point, with a gap. */
const FENCE_Y0 = Y0 - RUN - GAP - RUN;
const FENCE_POINTS = [
  { x: X0, y: FENCE_Y0 }, // Q0 outer corner
  { x: X0 + RUN, y: FENCE_Y0 + RUN }, // Q1 top lip, outer end
  { x: X0 + RUN + LIP_DIAG, y: FENCE_Y0 + RUN - LIP_DIAG }, // Q2 top lip, inner end
  { x: X0 + SEAT, y: FENCE_Y0 }, // Q3 inside corner: what the bar touches
  { x: X0 + RUN + LIP_DIAG, y: FENCE_Y0 - RUN + LIP_DIAG }, // Q4 bottom lip, inner end
  { x: X0 + RUN, y: FENCE_Y0 - RUN }, // Q5 bottom lip, outer end
];

interface Sketch {
  plateId: string;
  fenceId: string;
  slotId: string;
  /** The four registration holes: plate top and bottom, then fence top and bottom. */
  pinIds: string[];
}

/**
 * The plate, the fence, the slot and the pin holes, fully constrained.
 *
 * Returns the ids each machine's operations hang on, so those files name geometry
 * rather than repeating it.
 */
function plateSketch(doc: CADDocument, partLayer: string): Sketch {
  doc.stockThickness = STOCK;

  // `makeVariable` mints with `uniqueId`, like the constraint and dimension factories.
  for (const [name, expr] of [
    ["barMax", String(BAR_MAX)],
    ["barMin", String(BAR_MIN)],
    ["lipW", String(LIP_W)],
    ["fenceMargin", String(FENCE_MARGIN)],
    ["slotW", String(SLOT_W)],
    ["wall", String(WALL)],
    ["reach", String(REACH)],
    ["gap", String(GAP)],
    ["pinAt", String(PIN_AT)],
    // Derived. A variable may name others; they resolve in dependency order.
    // The inside corner of the lips, measured along the bisector from the plate's corner.
    ["seat", "lipW * 2 ^ 0.5"],
    // A lip's width as the horizontal and vertical legs of a 45° step.
    ["lipDiag", "lipW / 2 ^ 0.5"],
    // The lip must run past the largest bar's contact point (a radius along it).
    ["fenceLen", "barMax / 2 + lipW + fenceMargin"],
    ["run", "fenceLen / 2 ^ 0.5"],
    ["tailW", "slotW + 2 * wall"],
    // Smallest bar's center is seat + r * 2^0.5 along the bisector; start just before it.
    ["slotStart", "seat + barMin / 2 ^ 0.5 - reach"],
    // The largest bar's far side is seat + r * (2^0.5 + 1).
    ["slotEnd", "seat + barMax / 2 * (2 ^ 0.5 + 1)"],
    ["slotLen", "slotEnd - slotStart"],
    ["tailLen", "slotEnd + wall - (2 * run - tailW / 2)"],
    // A pin hole's offset from its part's corner, in x and in y.
    ["pinX", "(fenceLen - pinAt + lipW / 2) / 2 ^ 0.5"],
    ["pinY", "(fenceLen - pinAt - lipW / 2) / 2 ^ 0.5"],
  ] as const) {
    doc.variables.push(withId(makeVariable(name, expr, "mm"), `var-${name}`));
  }

  const plate = named(doc, new PolylineEntity(PLATE_POINTS, true, "ent-cf-plate"), "Plate outline");
  plate.layerId = partLayer;
  // The tail's end is round: radius half its width, which is what makes it a semicircle
  // here; the app scales a corner down to fit its edges, so a narrower tail stays round.
  for (const i of [3, 4]) {
    plate.cornerRadii.set(plate.vertexIds[i], TAIL_R);
    plate.cornerTypes.set(plate.vertexIds[i], "round");
  }

  const fence = named(doc, new PolylineEntity(FENCE_POINTS, true, "ent-cf-fence"), "Fence (lips)");
  fence.layerId = partLayer;

  const slot = named(
    doc,
    new RectEntity(
      { x: X0 + SLOT_START, y: Y0 - SLOT_W / 2 },
      { x: X0 + SLOT_END, y: Y0 + SLOT_W / 2 },
      "ent-cf-slot",
    ),
    "Scribe slot",
  );
  slot.layerId = partLayer;
  slot.cornerRadii = [SLOT_W / 2, SLOT_W / 2, SLOT_W / 2, SLOT_W / 2];
  // Round ends follow the width through the ƒx channel; nothing on the canvas for it.
  doc.bindings.push({ id: "bind-slot-ends", entityId: slot.id, scalarKey: "cr", expr: "slotW / 2" });

  const bisector = named(
    doc,
    new LineEntity({ x: X0, y: Y0 }, { x: X0 + SLOT_END + WALL, y: Y0 }, "ent-cf-bisector"),
    "Bisector",
  );
  bisector.layerId = BISECTOR;
  bisector.isConstruction = true;

  // The fence is symmetric about its own axis, so it needs one to be symmetric about.
  const fenceAxis = named(
    doc,
    new LineEntity({ x: X0, y: FENCE_Y0 }, { x: X0 + RUN, y: FENCE_Y0 }, "ent-cf-fence-axis"),
    "Fence axis",
  );
  fenceAxis.layerId = BISECTOR;
  fenceAxis.isConstruction = true;

  // One hole per lip, mirrored about the part's axis. The bottom one is the dimensioned
  // one, so its labels land in the empty lower-left of each part.
  const pinHole = (id: string, label: string, cx: number, cy: number) => {
    const hole = named(doc, new CircleEntity({ x: cx, y: cy }, PIN_DIA / 2, id), label);
    hole.layerId = partLayer;
    return hole;
  };
  const plateTop = pinHole("ent-cf-pin-plate-top", "Pin hole, plate, top", X0 + PIN_X, Y0 + PIN_Y);
  const plateBot = pinHole("ent-cf-pin-plate-bottom", "Pin hole, plate, bottom", X0 + PIN_X, Y0 - PIN_Y);
  const fenceTop = pinHole("ent-cf-pin-fence-top", "Pin hole, fence, top", X0 + PIN_X, FENCE_Y0 + PIN_Y);
  const fenceBot = pinHole("ent-cf-pin-fence-bottom", "Pin hole, fence, bottom", X0 + PIN_X, FENCE_Y0 - PIN_Y);

  const p = (i: number) => ({ entityId: plate.id, key: `v${i}` });
  const q = (i: number) => ({ entityId: fence.id, key: `v${i}` });
  const s = (key: string) => ({ entityId: slot.id, key });
  const seg = (i: number) => segmentRef(plate.id, String(i));
  const add = (id: string, c: ReturnType<typeof makeConstraint>) => doc.addConstraint(withId(c, id));

  type Pt = { entityId: string; key: string };
  const dim = (
    id: string,
    type: "horizontal" | "vertical",
    a: Pt,
    b: Pt,
    value: number,
    expr: string,
    offset: number,
  ) => doc.addDimension(withId(makeDimension(type, { points: [a, b], value, offset, expr }), id));

  // --- the plate -----------------------------------------------------------------
  // The lower half is the upper half mirrored about the bisector, so only the upper
  // half is dimensioned: a mirrored point is two equations and no label.
  add("con-plate-pin", makeConstraint("fixedPoint", { points: [p(0)], params: [X0, Y0] }));
  // The top fence is 45° from the bisector: equal horizontal and vertical legs.
  dim("dim-plate-fence-x", "horizontal", p(0), p(1), RUN, "run", 20);
  dim("dim-plate-fence-y", "vertical", p(0), p(1), RUN, "run", -30);
  // The barb steps back toward the tail at 45° the other way.
  dim("dim-plate-barb-x", "horizontal", p(1), p(2), RUN - TAIL_R, "run - tailW / 2", 18);
  dim("dim-plate-barb-y", "vertical", p(2), p(1), RUN - TAIL_R, "run - tailW / 2", 14);
  // The tail's top edge runs level, out to a square end the corner radii round.
  add("con-tail-top-h", makeConstraint("horizontal", { entities: [seg(2)] }));
  dim("dim-tail-len", "horizontal", p(2), p(3), TAIL_LEN, "tailLen", -16);
  for (const [id, a, b] of [
    ["con-mirror-fence", 1, 6],
    ["con-mirror-barb", 2, 5],
    ["con-mirror-tail", 3, 4],
  ] as const) {
    add(id, makeConstraint("symmetric", { points: [p(a), p(b)], entities: [bisector.id] }));
  }

  // --- the slot, placed from the plate's corner ------------------------------------
  dim("dim-slot-start", "horizontal", p(0), s("bl"), SLOT_START, "slotStart", -12);
  dim("dim-slot-length", "horizontal", s("bl"), s("br"), SLOT_LEN, "slotLen", 10);
  dim("dim-slot-width", "vertical", s("br"), s("tr"), SLOT_W, "slotW", 8);
  // Centered on the bisector: half the width below the corner's height.
  dim("dim-slot-centered", "vertical", s("bl"), p(0), SLOT_W / 2, "slotW / 2", -4);

  // --- the bisector, held to the plate's corner and run past the tail's tip --------
  add(
    "con-bisector-start",
    makeConstraint("coincident", { points: [{ entityId: bisector.id, key: "a" }, p(0)] }),
  );
  add("con-bisector-level", makeConstraint("horizontal", { entities: [bisector.id] }));
  dim(
    "dim-bisector-length",
    "horizontal",
    { entityId: bisector.id, key: "a" },
    { entityId: bisector.id, key: "b" },
    SLOT_END + WALL,
    "slotEnd + wall",
    46,
  );

  // --- the fence ---------------------------------------------------------------------
  // Placed from the plate, not by coordinates: its corner follows the plate's across, and
  // it hangs `gap` below the plate's lowest point, so raising `barMax` grows both parts
  // into empty sheet instead of one into the other.
  add("con-fence-follows-plate", makeConstraint("center", { points: [q(0), p(0)], params: [0] }));
  dim("dim-fence-gap", "vertical", q(1), p(6), GAP, "gap", 12);
  add(
    "con-fence-axis-start",
    makeConstraint("coincident", { points: [{ entityId: fenceAxis.id, key: "a" }, q(0)] }),
  );
  add("con-fence-axis-level", makeConstraint("horizontal", { entities: [fenceAxis.id] }));
  dim(
    "dim-fence-axis-length",
    "horizontal",
    { entityId: fenceAxis.id, key: "a" },
    { entityId: fenceAxis.id, key: "b" },
    RUN,
    "run",
    -46,
  );
  dim("dim-fence-outer-x", "horizontal", q(0), q(1), RUN, "run", 19);
  dim("dim-fence-outer-y", "vertical", q(0), q(1), RUN, "run", -30);
  // The lip's end is square to it: a 45° step from the outer edge to the inner.
  dim("dim-fence-end-x", "horizontal", q(1), q(2), LIP_DIAG, "lipDiag", 6);
  dim("dim-fence-end-y", "vertical", q(2), q(1), LIP_DIAG, "lipDiag", 8);
  // The inside corner sits on the axis, and as far from the lip's inner end, across, as
  // the lip is long: with the lip's height above the axis that makes the inner edge 45°.
  add(
    "con-fence-seat-on-axis",
    makeConstraint("pointOnLine", { points: [q(3)], entities: [fenceAxis.id] }),
  );
  dim("dim-fence-seat-x", "horizontal", q(3), q(2), RUN - LIP_DIAG, "run - lipDiag", 14);
  add("con-mirror-lip-end", makeConstraint("symmetric", { points: [q(2), q(4)], entities: [fenceAxis.id] }));
  add("con-mirror-lip-outer", makeConstraint("symmetric", { points: [q(1), q(5)], entities: [fenceAxis.id] }));

  // --- the pin holes: where the two parts register ---------------------------------
  // Each part places its bottom hole from its own corner by the same `pinX`, `pinY`, and
  // mirrors it for the top, so the pairs coincide when the fence is glued flush.
  const centre = (e: CircleEntity) => ({ entityId: e.id, key: "c" });
  for (const [part, bottom, top, corner, axis, dx, dy] of [
    ["plate", plateBot, plateTop, p(0), bisector, -19, -34],
    ["fence", fenceBot, fenceTop, q(0), fenceAxis, -19, -34],
  ] as const) {
    dim(`dim-pin-${part}-x`, "horizontal", corner, centre(bottom), PIN_X, "pinX", dx);
    dim(`dim-pin-${part}-y`, "vertical", centre(bottom), corner, PIN_Y, "pinY", dy);
    doc.addDimension(
      withId(
        makeDimension("diameter", { entities: [bottom.id], value: PIN_DIA, offset: -0.785 }),
        `dim-pin-${part}-dia`,
      ),
    );
    add(
      `con-pin-${part}-mirror`,
      makeConstraint("symmetric", { points: [centre(bottom), centre(top)], entities: [axis.id] }),
    );
    add(`con-pin-${part}-equal`, makeConstraint("equal", { entities: [bottom.id, top.id] }));
  }

  return {
    plateId: plate.id,
    fenceId: fence.id,
    slotId: slot.id,
    pinIds: [plateTop.id, plateBot.id, fenceTop.id, fenceBot.id],
  };
}

function baseDoc(): CADDocument {
  return new CADDocument({ width: 140, height: 175 }, "mm");
}

/** The depth that clears the sheet and goes a shade into the spoilboard. */
const THROUGH = -(STOCK + 0.5);

const NOTES_USE =
  "Glue the fence under the plate, flush along the plate's two straight edges, so the lips hang down; pin the parts together through the four ⌀1.5 alignment holes (wire or brads) while the glue sets, then pull the pins. " +
  "Set the plate on the end of the bar and push the corner against it: the lips' inside faces touch the bar, so its center is on the slot's line. " +
  "Scribe along the slot, move the tool round the bar, scribe again; the lines cross at the center. ";

export const millExample: Example = {
  file: "examples/round-bar-center-finder.rcam",
  name: "Round Bar Center Finder",
  build() {
    const doc = baseDoc();
    doc.metadata = {
      job: "Round bar center finder",
      revision: "B",
      notes:
        NOTES_USE +
        "barMax and barMin set the largest and smallest bar (50 and 10mm); the plate, the slot and the fence follow. Keep barMax at 20 or more: below about 16 the tail's length goes negative, which the app ignores, so the plate stops following the variable. " +
        "Keep lipW at 3 or more so the pin holes stay inside the lip; the hole diameter is a plain dimension, so change it together with the drill. " +
        "The holes are drilled first, the slot cleared next and the outlines last, because an outline is what frees a part. " +
        "No tabs: hold the sheet down with double-sided tape. " +
        "Feeds are starting points for 3mm aluminium on a rigid hobby mill; tune them for your own machine.",
    };
    doc.layers = [
      layer(PART, "Part", LAYER_COLOR.part),
      layer(BISECTOR, "Bisector", LAYER_COLOR.construction),
    ];
    doc.activeLayerId = PART;

    const { plateId, fenceId, slotId, pinIds } = plateSketch(doc, PART);

    doc.tools.push(
      {
        id: "tool-drill-1p5",
        name: "1.5mm Drill",
        toolType: "drill",
        diameter: 1.5,
        tipAngle: 118,
        feedrate: 60,
        plungeRate: 60,
        spindleSpeed: 10000,
        safeZ: 5,
      },
      {
        id: "tool-em-1p5",
        name: "1.5mm End Mill",
        toolType: "end-mill",
        flutes: 2,
        diameter: 1.5,
        feedrate: 300,
        plungeRate: 80,
        spindleSpeed: 16000,
        safeZ: 5,
      },
      {
        id: "tool-em-3",
        name: "3mm End Mill",
        toolType: "end-mill",
        flutes: 2,
        diameter: 3,
        feedrate: 600,
        plungeRate: 150,
        spindleSpeed: 14000,
        safeZ: 5,
      },
    );

    const outline = {
      type: "profile",
      side: "outside",
      toolId: "tool-em-3",
      toolType: "end-mill",
      toolNumber: 3,
      diameter: 3,
      feedrate: 600,
      plungeRate: 150,
      spindleSpeed: 14000,
      safeZ: 5,
      depth: THROUGH,
      paramExprs: { depth: "-(stock + 0.5)" },
      stepdown: 0.75,
      stepover: 0.4,
    } as const;

    const ops: CAMOperation[] = [
      {
        id: "op-drill-pins",
        name: "Drill alignment holes",
        type: "drill",
        side: "outside",
        entityIds: pinIds,
        toolId: "tool-drill-1p5",
        toolType: "drill",
        toolNumber: 1,
        diameter: 1.5,
        tipAngle: 118,
        feedrate: 60,
        plungeRate: 60,
        spindleSpeed: 10000,
        safeZ: 5,
        // A millimetre into the spoilboard: the drill's cone is still cutting at the
        // bottom of the sheet, and the full diameter has to get all the way through.
        depth: -(STOCK + 1),
        paramExprs: { depth: "-(stock + 1)" },
        stepdown: 1,
        stepover: 0.4,
      },
      {
        id: "op-slot",
        name: "Clear scribe slot",
        type: "pocket",
        side: "inside",
        // The face is named by the loop that encloses it rather than by coordinates,
        // so it survives `slotW` and `barMax` being edited.
        entityIds: [],
        regions: [{ containingLoops: [[slotId]] }],
        toolId: "tool-em-1p5",
        toolType: "end-mill",
        toolNumber: 2,
        diameter: 1.5,
        feedrate: 300,
        plungeRate: 80,
        spindleSpeed: 16000,
        safeZ: 5,
        depth: THROUGH,
        paramExprs: { depth: "-(stock + 0.5)" },
        stepdown: 0.3,
        stepover: 0.4,
        pocketStrategy: "offset",
      },
      { ...outline, id: "op-profile-plate", name: "Profile plate", entityIds: [plateId] },
      { ...outline, id: "op-profile-fence", name: "Profile fence", entityIds: [fenceId] },
    ] as CAMOperation[];
    doc.operations.push(...ops);
    return doc;
  },
};

const CUT = "layer-cut";

export const laserExample: Example = {
  file: "examples/round-bar-center-finder-laser.rcam",
  name: "Round Bar Center Finder (Laser)",
  build() {
    const doc = baseDoc();
    doc.machineKind = "laser";
    doc.metadata = {
      job: "Round bar center finder",
      revision: "B",
      notes:
        NOTES_USE +
        "The mill file's two parts, cut on a laser: same variables, same sketch. " +
        "The Cut layer carries the beam recipe, so re-tuning it re-tunes every operation. " +
        "The holes and the slot are cut first and the outlines last: once an outline is severed the part is loose on the bed. " +
        "Power and speed are starting points for 3mm cast acrylic on a CO2 laser; test on offcuts. " +
        "The beam has width, so the layer compensates by its kerf: the path runs half a kerf outside each outline and half a kerf inside the slot, which puts the lips' faces and the slot on the drawn lines.",
    };
    doc.layers = [
      layer(CUT, "Cut", LAYER_COLOR.cut, {
        laser: {
          kind: "cut",
          feedrate: 600,
          laserPower: 70,
          laserPasses: 1,
          kerfWidth: 0.2,
          airAssist: true,
        },
      }),
      layer(BISECTOR, "Bisector", LAYER_COLOR.construction),
    ];
    doc.activeLayerId = CUT;

    const { plateId, fenceId, slotId, pinIds } = plateSketch(doc, CUT);

    // Inline numbers mirror the layer's recipe: the layer wins at toolpath time,
    // these are the last resolved values and the fallback.
    const cut = {
      type: "profile",
      toolType: "end-mill",
      toolNumber: 1,
      diameter: 0.2,
      plungeRate: 300,
      spindleSpeed: 0,
      safeZ: 5,
      depth: -STOCK,
      stepdown: STOCK,
      stepover: 0.4,
      feedrate: 600,
      laserPower: 70,
      laserPasses: 1,
      kerfWidth: 0.2,
      airAssist: true,
    } as const;

    const ops: CAMOperation[] = [
      { ...cut, id: "op-cut-pins", name: "Cut alignment holes", side: "inside", entityIds: pinIds },
      { ...cut, id: "op-cut-slot", name: "Cut scribe slot", side: "inside", entityIds: [slotId] },
      { ...cut, id: "op-cut-plate", name: "Cut plate", side: "outside", entityIds: [plateId] },
      { ...cut, id: "op-cut-fence", name: "Cut fence", side: "outside", entityIds: [fenceId] },
    ] as CAMOperation[];
    doc.operations.push(...ops);
    return doc;
  },
};

await runIfMain(millExample, import.meta.url);
