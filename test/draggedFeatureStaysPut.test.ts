import { describe, expect, it } from "vitest";
import {
  GENERATORS,
  noteFeatureTranslation,
  regenerateFeature,
  runGenerator,
} from "../src/generators/index";
import { CADDocument } from "../src/model/document";
import { CircleEntity, type Entity, PolylineEntity, RectEntity } from "../src/model/entities";

/**
 * Dragging a generated feature has to STICK.
 *
 * `FeatureInstance.offset` is the translation applied to a generator's
 * origin-based output, and its documented purpose is that editing a parameter
 * "rebuilds the feature WHERE IT SITS, not back at the origin". Nothing kept it
 * current. Drag an inserted box and the geometry moved while the offset did not,
 * so the next parameter edit quietly snapped it back:
 *
 *     inserted at   x = 91
 *     dragged to    x = 116
 *     regenerated   x = 91     <- the drag is gone
 *
 * The first attempt at this fixed it the wrong way round — by refusing to move
 * generated geometry at all, on the grounds that the move was not durable.
 * `e2e/insert-then-drag` caught that immediately, and rightly: placing an
 * inserted part by dragging it is the natural gesture and a designed capability.
 * The move was never the problem. Not RECORDING it was.
 *
 * This also settles what the DOF analysis has always claimed. It treats a
 * feature's output as `defined` rather than loose, which is correct — the
 * feature owns the position — but that was only half true while a drag could
 * move the geometry out from under it. Now the feature really does own it.
 */

/** Build a document with one centred generator feature, and return the handles. */
function docWithBox(): { doc: CADDocument; featureId: string; ids: string[] } {
  const doc = new CADDocument({ width: 400, height: 300 }, "mm");
  doc.stockThickness = 12;
  const res = runGenerator(doc, GENERATORS["finger-box"], {
    length: 100,
    width: 60,
    height: 40,
  });
  return { doc, featureId: res.feature.id, ids: [...res.group.entityIds] };
}

const entsOf = (doc: CADDocument, ids: string[]): Entity[] =>
  ids.map((id) => doc.entities.find((e) => e.id === id)!);

const minXOf = (doc: CADDocument, id: string): number =>
  +doc.entities
    .find((e) => e.id === id)!
    .bounds()
    .min.x.toFixed(3);

describe("a dragged feature stays where it was put", () => {
  it("still lets you move generated geometry at all", () => {
    // The capability `e2e/insert-then-drag` exists to protect, pinned here too
    // so a unit run catches its removal rather than a four-minute e2e suite.
    const { doc, ids } = docWithBox();
    for (const e of entsOf(doc, ids)) expect(doc.isMovable(e)).toBe(true);
  });

  it("records the move, so a later parameter edit rebuilds it where it sits", () => {
    const { doc, featureId, ids } = docWithBox();
    const startX = minXOf(doc, ids[0]);

    const moved = entsOf(doc, ids);
    for (const e of moved) e.translate({ x: 25, y: 0 });
    noteFeatureTranslation(doc, moved, { x: 25, y: 0 });
    expect(minXOf(doc, ids[0])).toBeCloseTo(startX + 25, 3);

    regenerateFeature(doc, featureId, { length: 110 });
    const after = doc.entities.find((e) => e.id === ids[0]);
    expect(after, "regenerate should keep the feature's entities").toBeDefined();
    expect(minXOf(doc, ids[0]), "the drag was discarded by the regenerate").toBeCloseTo(
      startX + 25,
      3,
    );
  });

  // Since a rebuild keeps each part where it sits (keepPlacement.ts), the two
  // tests above pass with or without the record: the parts are carried either
  // way. The record still decides where a part goes when it CANNOT be carried,
  // because its outline no longer matches what the generator drew. So the guard
  // and its control edit one outline by hand.
  const pullAVertex = (doc: CADDocument, ids: string[]): string => {
    const poly = entsOf(doc, ids).find((e): e is PolylineEntity => e instanceof PolylineEntity)!;
    poly.points[0].x += 3;
    return poly.id;
  };

  it("a part that cannot be carried still rebuilds where the feature was dragged", () => {
    const { doc, featureId, ids } = docWithBox();
    const moved = entsOf(doc, ids);
    for (const e of moved) e.translate({ x: 25, y: 0 });
    noteFeatureTranslation(doc, moved, { x: 25, y: 0 });
    const edited = pullAVertex(doc, ids);
    const fresh = docWithBox();
    regenerateFeature(doc, featureId, { length: 110 });
    regenerateFeature(fresh.doc, fresh.featureId, { length: 110 });
    expect(minXOf(doc, edited)).toBeCloseTo(minXOf(fresh.doc, fresh.ids[ids.indexOf(edited)]) + 25, 3);
  });

  it("is a real guard: WITHOUT the record, that part goes back to where it was inserted", () => {
    // The control: same moves and edit, minus the one call.
    const { doc, featureId, ids } = docWithBox();
    for (const e of entsOf(doc, ids)) e.translate({ x: 25, y: 0 });
    // deliberately NOT calling noteFeatureTranslation
    const edited = pullAVertex(doc, ids);
    const fresh = docWithBox();
    regenerateFeature(doc, featureId, { length: 110 });
    regenerateFeature(fresh.doc, fresh.featureId, { length: 110 });
    expect(minXOf(doc, edited)).toBeCloseTo(minXOf(fresh.doc, fresh.ids[ids.indexOf(edited)]), 3);
  });

  it("ignores a partial move — one member is not a translation of the feature", () => {
    // Shifting the offset when only part of a feature moved would relocate
    // everything else the next time the generator ran.
    const { doc, featureId, ids } = docWithBox();
    const before = doc.features.find((f) => f.id === featureId)!.offset;

    const one = entsOf(doc, [ids[0]]);
    one[0].translate({ x: 25, y: 0 });
    noteFeatureTranslation(doc, one, { x: 25, y: 0 });

    expect(doc.features.find((f) => f.id === featureId)!.offset).toEqual(before);
  });

  it("leaves a stock-placed feature's offset alone", () => {
    // The clamp reads the blank rather than carrying an offset, so `runGenerator`
    // gives it none and regeneration keeps owning its position. Nothing here
    // should invent one.
    const doc = new CADDocument({ width: 320, height: 220 }, "mm");
    doc.stockThickness = 25;
    doc.stockRect = { x: 40, y: 30, width: 240, height: 160 };
    const res = runGenerator(doc, GENERATORS.clamp, { edge: 0, width: 70, reach: 40 });

    const moved = entsOf(doc, [...res.group.entityIds]);
    for (const e of moved) e.translate({ x: 25, y: 0 });
    noteFeatureTranslation(doc, moved, { x: 25, y: 0 });

    const f = doc.features.find((x) => x.id === res.feature.id)!;
    expect(f.offset).toEqual({ x: 0, y: 0 });
  });

  it("still refuses a locked entity, and still allows a plain one", () => {
    // Pre-existing behaviour, pinned so the churn above cannot have quietly
    // altered it.
    const doc = new CADDocument({ width: 200, height: 200 }, "mm");
    const plain = doc.add(new RectEntity({ x: 10, y: 10 }, { x: 50, y: 40 }, "ent-plain"));
    const locked = doc.add(new CircleEntity({ x: 80, y: 25 }, 8, "ent-locked"));
    locked.locked = true;

    expect(doc.isMovable(plain)).toBe(true);
    expect(doc.isMovable(locked)).toBe(false);
  });
});
