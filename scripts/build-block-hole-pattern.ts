/**
 * A rigid BLOCK, defined once and placed four times — the drawing idea every
 * other bundled example is missing.
 *
 * A block is not a copy. The four mounting feet here are four *instances* of one
 * `BlockDefinition`: edit the definition and all four change, which is the whole
 * reason CAD has blocks and the reason AutoCAD users look for them first. The
 * file carries the definition in `doc.blockDefinitions` and one `GroupDef` per
 * instance, each naming the definition through `definitionId`.
 *
 * **Rigid is a solver property, not a styling one.** A block group with
 * `rigid: true` hands its degrees of freedom to the block as a whole: the
 * members move together, and the DOFs belong to the outermost frozen ancestor
 * rather than to the individual circles. Each instance here is three DOF — x, y
 * and angle — however many circles it contains.
 *
 * **And there is a trap in how you hold one, which this file is the place to
 * record.** A constraint whose references all fall INSIDE one block is internal
 * to it, and `solve()` drops internal constraints deliberately. So a `fixedPoint`
 * on a member's centre — the obvious way to pin anything else in this editor —
 * does *nothing at all* on a block member. Measured on this very document: four
 * `fixedPoint` constraints on the four bosses left the sketch at `dof: 12`,
 * exactly where it started, with no error and nothing on screen to say why.
 *
 * `fixed` is what holds a block. It does not add equations; it removes the
 * block's variables outright (dof 12 -> 0, variables 16 -> 4), and naming any one
 * member freezes the whole instance because the DOFs were never the members' to
 * begin with. All the members are named below anyway, because a reader should
 * not have to know that one would have done.
 *
 * **The instances are ROTATED, not scaled.** Each foot carries an anti-rotation
 * dowel offset from its bore, so the block is not rotationally symmetric and the
 * `angle` on each instance does visible work: every dowel points in toward the
 * plate's centre, which is how the part would actually be drawn.
 *
 * Scale was the obvious thing to demonstrate instead, and it was wrong. A
 * `scale: 0.75` instance bakes down to a ⌀4.875 bore — while the drill operation
 * naming all four bores is a ⌀6.5. The file would have shipped a hole being cut
 * 1.6mm oversize by a tool that does not fit it, and no user scales a mounting
 * foot to three-quarters anyway. Blocks support uniform baked scale (it is what
 * keeps nesting composable — scale multiplies, angle adds); this part has no
 * reason to use it.
 *
 * The geometry goes through the app's OWN block path: `captureIntoDefinition`
 * builds the definition from real drawn entities, and `materializeDefinitionTree`
 * places each further instance — the same calls the Insert Block command makes.
 * A hand-assembled `blockDefinitions` array would look identical in the file and
 * would prove nothing about whether the app can read it back, so
 * `validateBlockTree` is run over the result and the builder refuses to write a
 * file it rejects.
 *
 * The CAM side is deliberately thin: two drill ops, one per hole size. The point of
 * the file is the drawing structure, and a block's members are ordinary entities
 * to a toolpath — which is itself worth showing, because it means blocks cost
 * nothing at the CAM end.
 */
import type { CAMOperation } from "../src/cam/types";
import { captureIntoDefinition, materializeDefinitionTree } from "../src/model/blockLibrary";
import { validateBlockTree } from "../src/model/blockTree";
import { makeConstraint } from "../src/model/constraints";
import { makeDimension } from "../src/model/dimensions";
import { CADDocument, type BlockDefinition, type GroupDef } from "../src/model/document";
import { CircleEntity, RectEntity } from "../src/model/entities";
import { type Example, LAYER_COLOR, layer, named, reid, runIfMain, withId } from "./exampleKit";

const M = 15;
const PLATE_W = 200;
const PLATE_H = 140;
const STOCK = 10;

const FOOT_INSET = 28; // instance origins, in from the plate corners
const BORE_DIA = 6.5; // clearance for an M6
const BOSS_DIA = 16; // the raised pad the bore sits in
const DOWEL_DIA = 4; // anti-rotation dowel
const DOWEL_OFFSET = 5.5; // from the bore centre, on the diagonal
const DEF_ID = "blk-mounting-foot";

const PLATE = "layer-plate";
const FEET = "layer-feet";

export const example: Example = {
  file: "examples/block-hole-pattern.rcam",
  name: "Block Hole Pattern",
  build() {
    const doc = new CADDocument({ width: PLATE_W + 2 * M, height: PLATE_H + 2 * M }, "mm");
    doc.stockThickness = STOCK;
    doc.metadata = {
      job: "Plate with four mounting feet",
      revision: "A",
      notes:
        "The four feet are INSTANCES of one block definition, not copies — edit the definition and all four follow. " +
        "Rigid means the solver gives the degrees of freedom to the block as a whole — three per instance, x/y/angle, however many circles it holds. Hold one with `fixed`: a fixedPoint on a member lives INSIDE the block, and internal constraints are dropped, so it does nothing at all. " +
        "Each instance is rotated a quarter turn more, so every anti-rotation dowel points in toward the plate centre.",
    };

    doc.layers = [
      layer(PLATE, "Plate", LAYER_COLOR.part),
      layer(FEET, "Mounting feet", LAYER_COLOR.pocket),
    ];
    doc.activeLayerId = PLATE;

    const plate = named(
      doc,
      new RectEntity({ x: M, y: M }, { x: M + PLATE_W, y: M + PLATE_H }, "ent-plate"),
      "Plate outline",
    );
    plate.layerId = PLATE;

    doc.addConstraint(
      withId(
        makeConstraint("fixedPoint", {
          points: [{ entityId: plate.id, key: "bl" }],
          params: [M, M],
        }),
        "con-plate-pin",
      ),
    );
    for (const [id, key, value] of [
      ["dim-plate-width", "br", PLATE_W],
      ["dim-plate-height", "tl", PLATE_H],
    ] as const) {
      doc.addDimension(
        withId(
          makeDimension(key === "br" ? "horizontal" : "vertical", {
            points: [
              { entityId: plate.id, key: "bl" },
              { entityId: plate.id, key },
            ],
            value,
            offset: -12,
          }),
          id,
        ),
      );
    }

    // --- the master foot, drawn once -------------------------------------
    // Drawn at the first instance's position, then captured. The definition
    // stores its members relative to the group's ORIGIN, so where it is drawn
    // decides the block's insertion point — here, the centre of the boss, which
    // is the point a machinist would locate from.
    const o0 = { x: M + FOOT_INSET, y: M + FOOT_INSET };
    const boss = named(doc, new CircleEntity(o0, BOSS_DIA / 2, "ent-foot-boss"), "Foot boss");
    const bore = named(doc, new CircleEntity(o0, BORE_DIA / 2, "ent-foot-bore"), "Foot bore");
    // Offset from the bore, so the block is NOT rotationally symmetric and the
    // `angle` on each instance is visible rather than decorative.
    const dowel = named(
      doc,
      new CircleEntity(
        { x: o0.x + DOWEL_OFFSET, y: o0.y + DOWEL_OFFSET },
        DOWEL_DIA / 2,
        "ent-foot-dowel",
      ),
      "Anti-rotation dowel",
    );
    for (const e of [boss, bore, dowel]) e.layerId = FEET;

    const masterGroup: GroupDef = {
      id: "grp-foot-1",
      name: "Mounting foot",
      entityIds: [boss.id, bore.id, dowel.id],
      rigid: true,
      origin: { ...o0 },
      angle: 0,
      definitionId: DEF_ID,
    };
    doc.groups.push(masterGroup);

    const def: BlockDefinition = { id: DEF_ID, name: "Mounting foot", entities: [] };
    doc.blockDefinitions.push(def);
    // Capture the drawn geometry INTO the definition, through the app's own
    // call — the definition's members are snapshots taken relative to the
    // group's origin, which is exactly what makes the other instances placeable.
    captureIntoDefinition(doc, masterGroup, def);
    // `captureBlock` snapshots the members with fresh `uniqueId`s, and those ids
    // live INSIDE the definition — easy to miss, because every visible entity in
    // the document already has a semantic id and the file still churns on every
    // rebuild. Named by role, in the order the definition emits them.
    (["boss", "bore", "dowel"] as const).forEach((role, i) => {
      const member = def.entities[i];
      if (member) member.id = `ent-def-${role}`;
    });

    // --- three more instances ---------------------------------------------
    // Placed by the app's own materialiser, not by copying entities: scale about
    // the origin, rotate, then translate.
    // Each dowel points IN toward the plate centre, which is what the angle is
    // for. The master is drawn at the bottom-left corner pointing up-right, so
    // the other three are that same block turned a quarter, a half and
    // three-quarters of a turn.
    const instances = [
      {
        id: "grp-foot-2",
        at: { x: M + PLATE_W - FOOT_INSET, y: M + FOOT_INSET },
        angle: Math.PI / 2,
      },
      {
        id: "grp-foot-3",
        at: { x: M + PLATE_W - FOOT_INSET, y: M + PLATE_H - FOOT_INSET },
        angle: Math.PI,
      },
      {
        id: "grp-foot-4",
        at: { x: M + FOOT_INSET, y: M + PLATE_H - FOOT_INSET },
        // -pi/2, NOT 3pi/2. The solver wraps a rigid group's angle into
        // (-pi, pi] (see normalizeImageAngles), so the larger spelling is the
        // same rotation written a way the file cannot keep: saving, loading and
        // solving rewrites it, and `rcamSolveDrift` fails on the round trip.
        angle: -Math.PI / 2,
      },
    ] as const;

    for (const [i, inst] of instances.entries()) {
      const mat = materializeDefinitionTree(
        doc,
        def,
        { origin: inst.at, angle: inst.angle },
        { groupId: inst.id, name: "Mounting foot" },
      );
      // The materialiser mints entity ids with `uniqueId`, so re-running the
      // builder would churn every one. Named for the instance and the member's
      // role — the definition emits boss then bore, in that order.
      const roles = ["boss", "bore", "dowel"] as const;
      mat.entities.forEach((e, k) => {
        reid(e, `ent-foot${i + 2}-${roles[k] ?? k}`);
        e.layerId = FEET;
        e.name = ["Foot boss", "Foot bore", "Anti-rotation dowel"][k] ?? "Foot member";
        doc.entities.push(e);
      });
      for (const g of mat.groups) {
        g.entityIds = mat.entities.map((e) => e.id);
        g.rigid = true;
        doc.groups.push(g);
      }
    }

    // Hold each instance. `fixed` and not `fixedPoint`: see the header — a
    // constraint living entirely inside one block is internal, and the solver
    // drops internal constraints, so a fixedPoint on a member is a silent no-op.
    for (const g of doc.groups) {
      doc.addConstraint(
        withId(makeConstraint("fixed", { entities: [...g.entityIds] }), `con-${g.id}-fixed`),
      );
    }

    // The app's own checker, over the result. A builder that hand-assembles a
    // block tree and never validates it can write a file the app refuses to
    // open, and the round-trip test would not notice — it compares the document
    // to itself.
    const problems = validateBlockTree(doc);
    if (problems.length > 0) {
      throw new Error(`block tree is invalid:\n  ${problems.join("\n  ")}`);
    }

    // One op per hole SIZE, because a drill cuts the hole it is. Grouping all
    // eight holes under one ⌀6.5 tool would cut the ⌀4 dowel holes 2.5mm
    // oversize — the same mistake as scaling an instance, in a different place.
    const bores = doc.entities.filter((e) => e.id.includes("bore"));
    const dowels = doc.entities.filter((e) => e.id.includes("dowel"));

    doc.tools.push(
      {
        id: "tool-drill-65",
        name: "6.5mm Drill",
        toolType: "drill",
        diameter: BORE_DIA,
        feedrate: 300,
        plungeRate: 150,
        spindleSpeed: 4000,
        safeZ: 5,
      },
      {
        id: "tool-drill-4",
        name: "4mm Drill",
        toolType: "drill",
        diameter: DOWEL_DIA,
        feedrate: 250,
        plungeRate: 120,
        spindleSpeed: 5000,
        safeZ: 5,
      },
    );

    const drill = {
      side: "inside",
      toolType: "drill",
      feedrate: 300,
      plungeRate: 150,
      spindleSpeed: 4000,
      safeZ: 5,
      // Full width to the underside; the drill's point goes on below it.
      depth: -STOCK,
      drillTipThrough: true,
      stepdown: 3,
      stepover: 0.4,
      peckDepth: 3,
    } as const;

    const ops: CAMOperation[] = [
      {
        ...drill,
        id: "op-drill-bores",
        name: "Drill M6 clearance bores",
        type: "drill",
        // A block's members are ordinary entities to a toolpath — the block
        // structure costs the CAM side nothing.
        entityIds: bores.map((e) => e.id),
        toolId: "tool-drill-65",
        toolNumber: 1,
        diameter: BORE_DIA,
      },
      {
        ...drill,
        id: "op-drill-dowels",
        name: "Drill dowel holes",
        type: "drill",
        entityIds: dowels.map((e) => e.id),
        toolId: "tool-drill-4",
        toolNumber: 2,
        diameter: DOWEL_DIA,
        feedrate: 250,
        plungeRate: 120,
        spindleSpeed: 5000,
      },
    ] as CAMOperation[];
    doc.operations.push(...ops);

    return doc;
  },
};

await runIfMain(example, import.meta.url);
