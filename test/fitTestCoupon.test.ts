// @vitest-environment happy-dom
import { afterEach, describe, expect, test } from "vitest";
import { buildLintContext, lintDocument } from "../src/cam/lint";
import { GENERATORS, regenerateStaleFeatures, runGenerator } from "../src/generators/index";
import { Sketch } from "../src/generators/sketch";
import { CADDocument } from "../src/model/document";
import type { PolylineEntity } from "../src/model/entities";
import { openGeneratorDialog } from "../src/ui/generatorDialog";

/**
 * The Fit Test Coupon (generators/fitTest.ts): a plate of closed slots, each
 * `board + gap` wide, and a key from the same board. The first slot the key
 * goes into is the project's Joint clearance.
 */

const gen = GENERATORS["fit-test"];

function build(params: Record<string, number> = {}, displayUnit: "mm" | "in" = "mm"): Sketch {
  const s = new Sketch({ params, displayUnit });
  gen.build(s);
  return s;
}

const pointsOf = (s: Sketch, key: string) => (s.entities[s.entityKeys.indexOf(key)] as PolylineEntity).points;
const box = (pts: { x: number; y: number }[]) => ({
  x0: Math.min(...pts.map((p) => p.x)),
  x1: Math.max(...pts.map((p) => p.x)),
  y0: Math.min(...pts.map((p) => p.y)),
  y1: Math.max(...pts.map((p) => p.y)),
});

afterEach(() => {
  for (const el of document.querySelectorAll(".tp-backdrop")) el.remove();
});

describe("what it draws", () => {
  test("seven slots, the board plus 0 to 0.30 mm, in order from the clipped corner", () => {
    const s = build({ thickness: 6 });
    const slots = Array.from({ length: 7 }, (_, i) => box(pointsOf(s, `slot-${i + 1}`)));
    for (const [i, b] of slots.entries()) expect(b.x1 - b.x0, `slot ${i + 1}`).toBeCloseTo(6 + 0.05 * i, 9);
    for (let i = 1; i < 7; i++) expect(slots[i].x0).toBeGreaterThan(slots[i - 1].x1);

    // The clip is the one corner off the rectangle, and it is at the first slot's end.
    const plate = pointsOf(s, "plate");
    expect(plate).toHaveLength(5);
    const p = box(plate);
    const corners = [
      { x: p.x0, y: p.y0 },
      { x: p.x1, y: p.y0 },
      { x: p.x1, y: p.y1 },
      { x: p.x0, y: p.y1 },
    ];
    const missing = corners.filter((c) => !plate.some((q) => Math.abs(q.x - c.x) < 1e-9 && Math.abs(q.y - c.y) < 1e-9));
    expect(missing).toEqual([{ x: p.x0, y: p.y1 }]);
    expect(Math.abs(missing[0].x - slots[0].x0)).toBeLessThan(Math.abs(missing[0].x - slots[6].x0));
  });

  test("every slot is closed, inside the plate, with a rim and walls at least 6 mm", () => {
    for (const t of [3, 6, 18]) {
      const s = build({ thickness: t });
      const p = box(pointsOf(s, "plate"));
      const slots = Array.from({ length: 7 }, (_, i) => box(pointsOf(s, `slot-${i + 1}`)));
      const wall = Math.max(6, t);
      expect(slots[0].x0 - p.x0).toBeCloseTo(wall, 9);
      expect(p.x1 - slots[6].x1).toBeCloseTo(wall, 9);
      for (const b of slots) {
        expect(b.y0 - p.y0, `t ${t}`).toBeCloseTo(wall, 9);
        expect(p.y1 - b.y1, `t ${t}`).toBeCloseTo(wall, 9);
      }
      for (let i = 1; i < 7; i++) expect(slots[i].x0 - slots[i - 1].x1).toBeCloseTo(wall, 9);
    }
  });

  test("the key only goes in edge first: its edge is longer than the widest slot, and the slot is longer than its edge", () => {
    for (const t of [6, 19, 25]) {
      const s = build({ thickness: t, step: 0.1, slots: 12 });
      const key = box(pointsOf(s, "key"));
      const widest = box(pointsOf(s, "slot-12"));
      const keyEdge = Math.min(key.x1 - key.x0, key.y1 - key.y0);
      expect(keyEdge, `t ${t}`).toBeGreaterThan(widest.x1 - widest.x0 + 4);
      // Room past both ends of the key for a ½" bit's rounded corners.
      expect(widest.y1 - widest.y0 - keyEdge).toBeGreaterThanOrEqual(2 * 6.35);
    }
  });

  test("the key sits clear of the plate by more than a bit's width", () => {
    const s = build();
    const plate = box(pointsOf(s, "plate"));
    const key = box(pointsOf(s, "key"));
    expect(plate.y0 - key.y1).toBeGreaterThanOrEqual(12.7);
  });
});

describe("its toolpaths", () => {
  function inserted(thickness = 6) {
    const doc = new CADDocument({ width: 400, height: 300 });
    doc.stockThickness = thickness;
    runGenerator(doc, gen, { thickness }, { createOps: true });
    return { doc, ops: doc.operations };
  }

  test("the slots are pockets, so no hold-down tab can stand in one", () => {
    const { doc, ops } = inserted();
    expect(ops).toHaveLength(2);
    const [pocket, profile] = ops;
    expect(pocket.type).toBe("pocket");
    expect(pocket.tabs).toBeUndefined();
    const slotIds = new Set(
      Object.entries(doc.features[0].keyIds ?? {})
        .filter(([k]) => k.startsWith("slot-"))
        .map(([, id]) => id),
    );
    expect(slotIds.size).toBe(7);
    expect(new Set(pocket.entityIds)).toEqual(slotIds);
    // The profile frees the plate and the key, and only it carries tabs: on
    // outlines no tested face lies on.
    expect(profile.type).toBe("profile");
    expect(profile.side).toBe("outside");
    expect(profile.tabs?.enabled).toBe(true);
    for (const id of profile.entityIds) expect(slotIds.has(id)).toBe(false);
  });

  test("one bit for the whole coupon: pockets first, then the cut-out", () => {
    const { ops } = inserted();
    expect(ops[0].diameter).toBe(ops[1].diameter);
    expect(ops[0].toolNumber).toBe(ops[1].toolNumber);
    expect(ops[0].diameter).toBeLessThan(6); // fits the tightest slot, the board itself
  });

  test("pre-flight has nothing to say about it as inserted, not even a warning", () => {
    for (const t of [3, 6, 12.1, 18]) {
      const { doc } = inserted(t);
      expect(doc.operations, `t ${t}`).toHaveLength(2);
      const said = lintDocument(buildLintContext(doc)).map((f) => `${f.severity} ${f.code}`);
      expect(said, `t ${t}`).toEqual([]);
    }
  });
});

describe("what it says", () => {
  test("lists every gap, in order, in the project's unit", () => {
    expect(build().notes[0]).toBe(
      "From the clipped corner, the slots are wider than the board by 0.00, 0.05, 0.10, 0.15, 0.20, 0.25, 0.30 mm.",
    );
    // An inch project steps 0.002" by default, so every gap is a round number there too.
    expect(build({}, "in").notes[0]).toBe(
      "From the clipped corner, the slots are wider than the board by 0.000, 0.002, 0.004, 0.006, 0.008, 0.010, 0.012 in.",
    );
  });

  test("shows as many decimals as the step needs, so the number read is the number cut", () => {
    expect(build({ step: 0.025, slots: 3 }).notes[0]).toContain("0.000, 0.025, 0.050 mm");
  });
});

describe("in the dialog", () => {
  function insert(doc: CADDocument) {
    openGeneratorDialog({ doc, pushHistory: () => {}, solve: () => {}, gen });
    const dialogs = [...document.querySelectorAll(".tp-dialog")];
    (dialogs[dialogs.length - 1].querySelector(".tp-apply-btn") as HTMLButtonElement).click();
  }

  test("follows the board, and never the Joint clearance it is there to measure", () => {
    const doc = new CADDocument({ width: 400, height: 300 });
    doc.stockThickness = 12.1;
    doc.fitAllowance = 0.15;
    insert(doc);
    const f = doc.features[0];
    expect(f.paramExprs).toEqual({ thickness: "stock" });
    expect(f.params.firstGap).toBe(0);

    // A re-measured board rebuilds it; a new clearance does not.
    doc.fitAllowance = 0.3;
    expect(regenerateStaleFeatures(doc)).toBe(false);
    doc.stockThickness = 11.8;
    expect(regenerateStaleFeatures(doc)).toBe(true);
    const slot1 = doc.entities.find((e) => e.id === doc.features[0].keyIds?.["slot-1"]) as PolylineEntity;
    const b = box(slot1.points);
    expect(b.x1 - b.x0).toBeCloseTo(11.8, 9);
  });
});
