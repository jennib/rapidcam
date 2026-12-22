import { describe, expect, test } from "vitest";
import { nestParts, rotQuarter } from "../src/cam/nest/nestEngine";
import { applyNest, nestItemsOf, scanParts, type SheetLayout } from "../src/cam/nest/nestDoc";
import {
  GENERATORS,
  regenerateFeature,
  regenerateStaleFeatures,
  runGenerator,
} from "../src/generators/index";
import { fitRigidMove, layoutParts } from "../src/generators/keepPlacement";
import { Sketch } from "../src/generators/sketch";
import { CADDocument } from "../src/model/document";
import type { Entity, PolylineEntity } from "../src/model/entities";
import type { Vec2 } from "../src/core/vec2";
import { buildLintContext, lintGCode } from "../src/cam/lint";

/**
 * A generator's parts keep where they were put when it rebuilds.
 *
 * Measured before this (benchmark F2): nest a Finger-Joint Box, then Edit… its
 * thickness, and every panel went back into the generator's column, half of it
 * off the stock. With the thickness bound to the stock, changing the board did
 * the same without anyone opening the generator.
 *
 * The oracle is the nester's own record: each placement says how it turned a
 * part, and the part's box says where it sat. The rebuilt part must be the FRESH
 * layout, turned the same way, with the lower-left corner of its box where the
 * nested part's was. Not shifted by the nester's whole move: the generator's
 * layout reflows with the parameters, and carrying that along walked parts off
 * the sheet (seen in the app: 17.6 → 12.1 put the bottom 22 mm lower).
 */

const layout: SheetLayout = { origin: { x: 0, y: 0 }, sheetW: 1219, sheetH: 610, gap: 50 };
const BOX = { length: 300, width: 200, height: 120, thickness: 17.6, fingerWidth: 25, jointClearance: 0.2 };

function boxDoc(params = BOX, paramExprs: Record<string, string> = { thickness: "stock" }) {
  const doc = new CADDocument({ width: 1300, height: 1300 });
  doc.stockThickness = 17.6;
  doc.stockRect = { x: 0, y: 0, width: 1219, height: 610 };
  const { feature } = runGenerator(doc, GENERATORS["finger-box"], params, {
    paramExprs,
    createOps: true,
  });
  return { doc, feature };
}

function nest(doc: CADDocument) {
  const scan = scanParts(doc);
  const res = nestParts(nestItemsOf(scan, doc), {
    sheetW: 1219,
    sheetH: 610,
    spacing: 10,
    margin: 10,
    rotations: [0, 90, 180, 270],
  });
  applyNest(doc, scan, res.placements, layout);
  return { scan, placements: res.placements };
}

const pts = (e: Entity): Vec2[] => e.pickablePoints().map((p) => ({ ...p.pos }));

/** The generator's own layout for `params`, placed by `offset`, by key. */
function freshLayout(params: Record<string, number>, offset: Vec2): Map<string, Entity> {
  const s = new Sketch({ params });
  GENERATORS["finger-box"].build(s);
  const out = new Map<string, Entity>();
  s.entities.forEach((e, i) => {
    e.translate(offset);
    const k = s.entityKeys[i];
    if (k) out.set(k, e);
  });
  return out;
}

/** Lower-left corner of the box round these entities. */
function cornerOf(ents: readonly Entity[]): Vec2 {
  return {
    x: Math.min(...ents.map((e) => e.bounds().min.x)),
    y: Math.min(...ents.map((e) => e.bounds().min.y)),
  };
}

/** Each nested part's corner, by part id, read before the rebuild. */
function corners(doc: CADDocument, nested: ReturnType<typeof nest>): Map<string, Vec2> {
  return new Map(
    nested.scan.parts.map((p) => {
      const ids = new Set(p.entityIds);
      return [p.id, cornerOf(doc.entities.filter((e) => ids.has(e.id)))] as const;
    }),
  );
}

function expectNestKept(
  doc: CADDocument,
  nested: ReturnType<typeof nest>,
  before: Map<string, Vec2>,
  params: Record<string, number>,
) {
  const f = doc.features[0];
  const fresh = freshLayout(params, f.offset ?? { x: 0, y: 0 });
  const keyOf = new Map(Object.entries(f.keyIds ?? {}).map(([k, id]) => [id, k] as const));
  let checked = 0;
  for (const pl of nested.placements) {
    const part = nested.scan.parts.find((p) => p.id === pl.id)!;
    const wants = part.entityIds.map((id) => {
      const key = keyOf.get(id);
      return key ? fresh.get(key) : undefined;
    });
    // The fresh part, turned as the nester turned it...
    const turned = wants.map((w) => w && pts(w).map((p) => rotQuarter(p, pl.angle)));
    const turnedBox = wants.flatMap((w) => {
      if (!w) return [];
      const r = w.bounds();
      return [r.min, r.max, { x: r.min.x, y: r.max.y }, { x: r.max.x, y: r.min.y }].map((p) =>
        rotQuarter(p, pl.angle),
      );
    });
    // ...with its corner where the nested part's corner was.
    const at = before.get(part.id)!;
    const d = {
      x: at.x - Math.min(...turnedBox.map((p) => p.x)),
      y: at.y - Math.min(...turnedBox.map((p) => p.y)),
    };
    part.entityIds.forEach((id, i) => {
      const key = keyOf.get(id);
      const got = doc.entities.find((e) => e.id === id);
      if (!turned[i] || !got) return;
      const a = turned[i]!.map((p) => ({ x: p.x + d.x, y: p.y + d.y }));
      const b = pts(got);
      expect(b.length, key).toBe(a.length);
      a.forEach((p, j) => {
        expect(b[j].x, key).toBeCloseTo(p.x, 6);
        expect(b[j].y, key).toBeCloseTo(p.y, 6);
      });
      checked++;
    });
  }
  // Positive control: the walls and bottom were all compared, not skipped.
  expect(checked).toBeGreaterThanOrEqual(5);
}

describe("a nested generator part rebuilds where the nest put it", () => {
  test("a new stock thickness", () => {
    const { doc } = boxDoc();
    const nested = nest(doc);
    // The nest must actually have turned something, or this proves little.
    expect(nested.placements.some((p) => p.angle % 360 !== 0)).toBe(true);
    const before = corners(doc, nested);
    doc.stockThickness = 12.1;
    expect(regenerateStaleFeatures(doc)).toBe(true);
    expectNestKept(doc, nested, before, { ...BOX, thickness: 12.1 });
  });

  test("a thinner board keeps every part inside the sheet margin", () => {
    const { doc } = boxDoc();
    const nested = nest(doc);
    doc.stockThickness = 12.1;
    regenerateStaleFeatures(doc);
    for (const p of nested.scan.parts) {
      const ids = new Set(p.entityIds);
      const lo = cornerOf(doc.entities.filter((e) => ids.has(e.id)));
      expect(lo.x, p.id).toBeGreaterThanOrEqual(10 - 1e-6);
      expect(lo.y, p.id).toBeGreaterThanOrEqual(10 - 1e-6);
    }
  });

  test("Edit… with new parameters", () => {
    const { doc, feature } = boxDoc();
    const nested = nest(doc);
    const before = corners(doc, nested);
    regenerateFeature(doc, feature.id, { fingerWidth: 30 });
    expectNestKept(doc, nested, before, { ...BOX, fingerWidth: 30 });
  });

  test("a part that grows into its neighbour is a pre-flight error, not silence", () => {
    const { doc, feature } = boxDoc();
    nest(doc);
    const collisions = () =>
      lintGCode("", buildLintContext(doc)).filter((f) => f.code === "profile-collision");
    // Control: the nest itself leaves room for the cutter.
    expect(collisions()).toHaveLength(0);
    // Bigger walls, same corners: they run into what was nested beside them.
    regenerateFeature(doc, feature.id, { length: 420, width: 300 });
    expect(collisions().length).toBeGreaterThan(0);
  });

  test("the control: without the nest, a rebuild is what a fresh insert would be", () => {
    const { doc, feature } = boxDoc();
    regenerateFeature(doc, feature.id, { thickness: 12.1 });
    const other = boxDoc({ ...BOX, thickness: 12.1 }, {});
    let compared = 0;
    for (const [key, id] of Object.entries(feature.keyIds ?? {})) {
      const got = doc.entities.find((e) => e.id === id)!;
      const want = other.doc.entities.find((e) => e.id === other.feature.keyIds![key])!;
      expect(pts(got), key).toEqual(pts(want));
      compared++;
    }
    expect(compared).toBe(9);
  });
});

describe("other ways a part moves", () => {
  test("one wall dragged on its own stays dragged", () => {
    const { doc, feature } = boxDoc();
    const parts = scanParts(doc).parts;
    const wall = parts[0];
    const ids = new Set(wall.entityIds);
    for (const e of doc.entities) if (ids.has(e.id)) e.translate({ x: 40, y: -25 });
    const before = doc.entities.filter((e) => ids.has(e.id)).map((e) => e.bounds().min);
    regenerateFeature(doc, feature.id, { height: 120 }); // same params: a no-op rebuild
    const after = doc.entities.filter((e) => ids.has(e.id)).map((e) => e.bounds().min);
    after.forEach((p, i) => {
      expect(p.x).toBeCloseTo(before[i].x, 6);
      expect(p.y).toBeCloseTo(before[i].y, 6);
    });
  });

  test("a part whose outline was edited by hand goes back to the generator's layout", () => {
    const { doc, feature } = boxDoc();
    const wall = scanParts(doc).parts[0];
    const ids = new Set(wall.entityIds);
    for (const e of doc.entities) if (ids.has(e.id)) e.translate({ x: 40, y: 0 });
    // Pull one vertex: no rigid move takes the old outline onto this one.
    const outline = doc.entities.find(
      (e) => ids.has(e.id) && e.type === "polyline" && (e as PolylineEntity).closed,
    ) as PolylineEntity;
    outline.points[0].x += 5;
    regenerateFeature(doc, feature.id, {});
    const fresh = freshLayout(BOX, feature.offset ?? { x: 0, y: 0 });
    const key = Object.entries(feature.keyIds ?? {}).find(([, id]) => id === outline.id)![0];
    expect(pts(doc.entities.find((e) => e.id === outline.id)!)).toEqual(pts(fresh.get(key)!));
  });
});

describe("the pieces", () => {
  test("fitRigidMove recovers a turn and a shift", () => {
    const from = [
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 10, y: 4 },
    ];
    const to = from.map((p) => ({ x: -p.y + 100, y: p.x + 7 }));
    const m = fitRigidMove(from, to)!;
    expect(m.angle).toBeCloseTo(Math.PI / 2, 12);
    expect(m.tx).toBeCloseTo(100, 9);
    expect(m.ty).toBeCloseTo(7, 9);
  });

  test("fitRigidMove refuses a mirror", () => {
    const from = [
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 10, y: 4 },
    ];
    expect(fitRigidMove(from, from.map((p) => ({ x: -p.x, y: p.y })))).toBeNull();
  });

  test("layoutParts puts each groove with its wall", () => {
    const s = new Sketch({ params: BOX });
    GENERATORS["finger-box"].build(s);
    const parts = layoutParts(s.entities);
    // Four walls and the bottom; every entity in exactly one part.
    expect(parts).toHaveLength(5);
    expect(parts.flatMap((p) => p.members).sort((a, b) => a - b)).toEqual(
      s.entities.map((_, i) => i),
    );
  });
});
