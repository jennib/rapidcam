/**
 * A bolt flange: variables and a circular pattern, which is what Tier 2 teaches.
 *
 * This example already had a builder, and it is worth saying why it needed
 * rewriting rather than registering. It wrote `serializeDoc` output straight to
 * disk, skipping `writeExample`'s canonical round trip, and every id came from
 * `uniqueId` — so re-running it produced a 34-line diff against its own
 * committed output and nobody ever did. It was also never wired into an npm
 * script or checked by anything.
 *
 * The GEOMETRY is unchanged and was already right: a flange pinned at its
 * centre, a concentric bore, and one source hole whose distance and diameter are
 * driven by `pcd` and `holeDia`. Change `pcd` in the Variables panel and the
 * bolt circle re-spreads.
 *
 * The pattern copies still come from the model's own `duplicate()` +
 * `applyRotate` — the same path `spawnCircularInstances` uses in the dialog —
 * because a builder that hand-places them would stop proving the pattern works.
 * Only their ids are replaced, so a rebuild is byte-identical.
 *
 * The copies are deliberately NOT constraint-solved, which is why they read as
 * under-defined: a pattern is regenerated geometry that follows its source. The
 * README says so, and the colour difference on the canvas is the clue.
 */
import { applyRotate } from "../src/core/transform";
import { makeConstraint } from "../src/model/constraints";
import { makeDimension } from "../src/model/dimensions";
import { CADDocument } from "../src/model/document";
import { CircleEntity, type Entity } from "../src/model/entities";
import {
  computeSourceSnapshot,
  makeCircularPattern,
  type CircularPatternParams,
} from "../src/model/patterns";
import { makeVariable } from "../src/model/variables";
import { type Example, LAYER_COLOR, layer, named, reid, runIfMain, withId } from "./exampleKit";

const CX = 75;
const CY = 65;
const PCD = 80; // pitch-circle diameter
const HOLE_DIA = 8;
const COUNT = 6;
const FLANGE_R = 55;
const BORE_R = 15;

export const example: Example = {
  file: "examples/bolt-circle.rcam",
  name: "Bolt Circle Flange",
  build() {
    const doc = new CADDocument({ width: 150, height: 130 }, "mm");
    doc.stockThickness = 8;
    doc.metadata = {
      job: "Bolt flange",
      revision: "A",
      notes:
        "Change pcd in the Variables panel and the bolt circle re-spreads; change holeDia and every hole resizes. " +
        "Only the green hole is parametric — the other five are pattern copies, regenerated from it rather than solved, which is why they read as under-defined.",
    };

    doc.layers = [layer("layer-part", "Flange", LAYER_COLOR.part)];
    doc.activeLayerId = "layer-part";

    for (const [name, value] of [
      ["pcd", PCD],
      ["holeDia", HOLE_DIA],
    ] as const) {
      doc.variables.push(withId(makeVariable(name, String(value), "mm"), `var-${name}`));
    }

    const outer = named(
      doc,
      new CircleEntity({ x: CX, y: CY }, FLANGE_R, "ent-flange-od"),
      "Flange outside",
    );
    const bore = named(doc, new CircleEntity({ x: CX, y: CY }, BORE_R, "ent-bore"), "Centre bore");
    const hole = named(
      doc,
      new CircleEntity({ x: CX + PCD / 2, y: CY }, HOLE_DIA / 2, "ent-bolt-hole-0"),
      "Bolt hole (pattern source)",
    );
    for (const e of [outer, bore, hole]) e.layerId = "layer-part";

    doc.addConstraint(
      withId(
        makeConstraint("fixedPoint", {
          points: [{ entityId: outer.id, key: "c" }],
          params: [CX, CY],
        }),
        "con-flange-pin",
      ),
    );
    doc.addConstraint(
      withId(
        makeConstraint("concentric", { entities: [outer.id, bore.id] }),
        "con-bore-concentric",
      ),
    );
    doc.addConstraint(
      withId(
        makeConstraint("horizontal", {
          points: [
            { entityId: bore.id, key: "c" },
            { entityId: hole.id, key: "c" },
          ],
        }),
        "con-hole-on-axis",
      ),
    );

    for (const [id, d] of [
      [
        "dim-flange-od",
        makeDimension("diameter", { entities: [outer.id], value: FLANGE_R * 2, offset: -0.7 }),
      ],
      [
        "dim-bore",
        makeDimension("diameter", { entities: [bore.id], value: BORE_R * 2, offset: 2.2 }),
      ],
      [
        "dim-pcd",
        makeDimension("horizontal", {
          points: [
            { entityId: bore.id, key: "c" },
            { entityId: hole.id, key: "c" },
          ],
          value: PCD / 2,
          offset: -42,
          expr: "pcd / 2",
        }),
      ],
      [
        "dim-hole-dia",
        makeDimension("diameter", {
          entities: [hole.id],
          value: HOLE_DIA,
          offset: 0.6,
          expr: "holeDia",
        }),
      ],
    ] as const) {
      doc.addDimension(withId(d, id));
    }

    // The circular pattern, generated the way the dialog generates it.
    const params: CircularPatternParams = {
      count: COUNT,
      cx: CX,
      cy: CY,
      totalAngle: Math.PI * 2,
    };
    const step = params.totalAngle / params.count;
    const instanceIds: string[][] = [];
    for (let k = 1; k < params.count; k++) {
      const copies: Entity[] = [hole.duplicate()];
      applyRotate(copies, CX, CY, k * step);
      const ids: string[] = [];
      for (const c of copies) {
        reid(c, `ent-bolt-hole-${k}`);
        c.name = `Bolt hole ${k + 1}`;
        c.layerId = "layer-part";
        doc.add(c);
        ids.push(c.id);
      }
      instanceIds.push(ids);
    }
    doc.addPattern(
      withId(
        makeCircularPattern(
          [hole.id],
          instanceIds,
          params,
          computeSourceSnapshot(doc.entities, [hole.id]),
        ),
        "pat-bolt-circle",
      ),
    );

    return doc;
  },
};

await runIfMain(example, import.meta.url);
