/**
 * A pocketed lid: a recess cleared around a central boss, then the outline cut
 * free — and the example that demonstrates a region reference surviving reflow.
 *
 * That last part is new, and it is the reason this one needed more than a tidy.
 * The file shipped with THREE `fixed` constraints and not one dimension, so
 * nothing in it could be edited. Meanwhile `RegionRef`'s own contract says a
 * region is "resolved against live geometry at toolpath time so it survives
 * constraint-driven reflow" — a property no bundled file demonstrated, because
 * no file carrying a region could reflow at all.
 *
 * So the lid is properly constrained now. Edit the 120 and the recess follows,
 * keeping its 15mm wall, and the pocket still clears the right face because the
 * region names its boundary LOOPS rather than coordinates.
 *
 * What the geometry says, in constraints rather than in prose:
 *
 *  - the lid is pinned by one corner and sized by two dimensions;
 *  - the recess is held 15mm in from ALL FOUR lid edges, so it is the lid minus
 *    two walls at any lid size — the wall is the parameter, not the recess;
 *  - the boss sits at the midpoint of the lid's diagonal, with one diameter
 *    dimension.
 *
 * Four DOF for the lid, four for the recess, three for the boss, and exactly
 * that many constraints: fully constrained, with no spare freedom for the solver
 * to spend somewhere surprising.
 *
 * The clearing strategy is `offset` — contour-parallel — and deliberately so: a
 * 4mm recess in 10mm stock with a ⌀6 cutter is shallow, and adaptive is for
 * heavy roughing where constant engagement is worth the longer path. (The README
 * used to call this "an adaptive contour-parallel pocket", which named a
 * strategy the file does not use and conflated two that are alternatives.)
 */
import type { CAMOperation } from "../src/cam/types";
import { makeConstraint } from "../src/model/constraints";
import { makeDimension } from "../src/model/dimensions";
import { CADDocument } from "../src/model/document";
import { CircleEntity, RectEntity } from "../src/model/entities";
import { type Example, LAYER_COLOR, layer, named, runIfMain, withId } from "./exampleKit";

const X0 = 15;
const Y0 = 15;
const LID_W = 120;
const LID_H = 80;
const WALL = 15; // recess inset from the lid edge, all round
const BOSS_DIA = 20;
const RECESS_DEPTH = 4;
const STOCK = 10;

const PART = "layer-part";

export const example: Example = {
  file: "examples/enclosure-lid.rcam",
  name: "Enclosure Lid",
  build() {
    const doc = new CADDocument({ width: 150, height: 110 }, "mm");
    doc.stockThickness = STOCK;
    doc.metadata = {
      job: "Enclosure lid",
      revision: "A",
      notes:
        "Edit the 120 or the 80 and the recess follows, keeping its 15mm wall — and the pocket still clears the right face, because a region reference names its boundary loops rather than coordinates. " +
        "The boss in the middle is an island: the pocket goes around it, it is not cut.",
    };

    doc.layers = [layer(PART, "Lid", LAYER_COLOR.part)];
    doc.activeLayerId = PART;

    const lid = named(
      doc,
      new RectEntity({ x: X0, y: Y0 }, { x: X0 + LID_W, y: Y0 + LID_H }, "ent-lid"),
      "Lid outline",
    );
    const recess = named(
      doc,
      new RectEntity(
        { x: X0 + WALL, y: Y0 + WALL },
        { x: X0 + LID_W - WALL, y: Y0 + LID_H - WALL },
        "ent-recess",
      ),
      "Recess boundary",
    );
    const boss = named(
      doc,
      new CircleEntity({ x: X0 + LID_W / 2, y: Y0 + LID_H / 2 }, BOSS_DIA / 2, "ent-boss"),
      "Boss (island)",
    );
    for (const e of [lid, recess, boss]) e.layerId = PART;

    doc.addConstraint(
      withId(
        makeConstraint("fixedPoint", {
          points: [{ entityId: lid.id, key: "bl" }],
          params: [X0, Y0],
        }),
        "con-lid-pin",
      ),
    );
    // The boss sits at the midpoint of the lid's diagonal — its centre.
    //
    // `midpoint` rather than `center`, though now only on grounds of clarity:
    // naming the two corners it sits between says what the boss is FOR, where a
    // one-way follower says only that something tracks something else.
    //
    // It was once a correctness choice as well. `center` is evaluated against a
    // snapshot of its reference, and that snapshot used to be taken once per
    // solve, so a reference that moved during the solve — editing this lid's
    // width is exactly that — left the mover a whole solve behind. `solve()` now
    // iterates the snapshot to a fixed point, and
    // `test/centerFollowsInOneSolve.test.ts` holds it there, so `center` would
    // work here too.
    doc.addConstraint(
      withId(
        makeConstraint("midpoint", {
          points: [
            { entityId: boss.id, key: "c" },
            { entityId: lid.id, key: "bl" },
            { entityId: lid.id, key: "tr" },
          ],
        }),
        "con-boss-centred",
      ),
    );

    for (const [id, d] of [
      [
        "dim-lid-width",
        makeDimension("horizontal", {
          points: [
            { entityId: lid.id, key: "bl" },
            { entityId: lid.id, key: "br" },
          ],
          value: LID_W,
          offset: -10,
        }),
      ],
      [
        "dim-lid-height",
        makeDimension("vertical", {
          points: [
            { entityId: lid.id, key: "bl" },
            { entityId: lid.id, key: "tl" },
          ],
          value: LID_H,
          offset: -10,
        }),
      ],
      // The WALL is the design parameter, not the recess size: with the recess
      // centred, holding one wall holds the opposite one too, and the recess
      // becomes "the lid minus two walls" for any lid size.
      [
        "dim-wall-x",
        makeDimension("horizontal", {
          points: [
            { entityId: lid.id, key: "bl" },
            { entityId: recess.id, key: "bl" },
          ],
          value: WALL,
          offset: 6,
        }),
      ],
      [
        "dim-wall-y",
        makeDimension("vertical", {
          points: [
            { entityId: lid.id, key: "bl" },
            { entityId: recess.id, key: "bl" },
          ],
          value: WALL,
          offset: 6,
        }),
      ],
      [
        "dim-wall-x2",
        makeDimension("horizontal", {
          points: [
            { entityId: recess.id, key: "tr" },
            { entityId: lid.id, key: "tr" },
          ],
          value: WALL,
          offset: 6,
        }),
      ],
      [
        "dim-wall-y2",
        makeDimension("vertical", {
          points: [
            { entityId: recess.id, key: "tr" },
            { entityId: lid.id, key: "tr" },
          ],
          value: WALL,
          offset: 6,
        }),
      ],
      [
        "dim-boss-dia",
        makeDimension("diameter", { entities: [boss.id], value: BOSS_DIA, offset: 2.356 }),
      ],
    ] as const) {
      doc.addDimension(withId(d, id));
    }

    // Both toolpaths on one tool, so choosing a material in Project Settings
    // reaches them.
    doc.tools.push({
      id: "tool-em-6",
      name: "6mm End Mill",
      toolType: "end-mill",
      flutes: 2,
      diameter: 6,
      feedrate: 900,
      plungeRate: 250,
      spindleSpeed: 18000,
      safeZ: 5,
    });

    const cut = {
      toolId: "tool-em-6",
      toolType: "end-mill",
      toolNumber: 1,
      diameter: 6,
      feedrate: 900,
      plungeRate: 250,
      spindleSpeed: 18000,
      safeZ: 5,
      stepover: 0.4,
    } as const;

    const ops: CAMOperation[] = [
      {
        ...cut,
        id: "op-pocket-recess",
        name: "Pocket recess",
        type: "pocket",
        side: "inside",
        // No entityIds: the face is named by the loops that ENCLOSE it — inside
        // the lid and inside the recess boundary. The boss falls inside that
        // face and becomes an island automatically, which is why nothing here
        // has to name it.
        entityIds: [],
        regions: [{ containingLoops: [[lid.id], [recess.id]] }],
        depth: -RECESS_DEPTH,
        stepdown: 2,
        pocketStrategy: "offset",
      },
      {
        ...cut,
        id: "op-profile-outline",
        name: "Profile outline",
        type: "profile",
        side: "outside",
        entityIds: [lid.id],
        // 1mm into the spoilboard frees the part; more than that and pre-flight
        // rightly complains.
        depth: -(STOCK + 1),
        stepdown: 2.5,
        tabs: { enabled: true, count: 4, width: 10, height: 2 },
      },
    ] as CAMOperation[];
    doc.operations.push(...ops);

    return doc;
  },
};

await runIfMain(example, import.meta.url);
