import { test, expect } from "vitest";
import { buildChangeRows, describeChange } from "../src/shell/compareChanges";
import type { RcamDiff } from "../src/io/rcamDiff";
import { CircleEntity, RectEntity, type Entity, type EntityId } from "../src/model/entities";

/**
 * The change list's job is the one thing the canvas cannot do: say by HOW MUCH.
 * Forty amber circles are honest and useless; "moved 0.20 mm ×40" is the answer.
 */

const circle = (id: string, x: number, y: number, r = 4): CircleEntity =>
  Object.assign(new CircleEntity({ x, y }, r), { id });

function rows(
  diff: Partial<RcamDiff>,
  before: Entity[] = [],
  after: Entity[] = [],
): ReturnType<typeof buildChangeRows> {
  const full: RcamDiff = {
    entities: [],
    other: [],
    counts: { added: 0, removed: 0, changed: 0 },
    ...diff,
  };
  const map = (l: Entity[]): Map<EntityId, Entity> => new Map(l.map((e) => [e.id, e]));
  return buildChangeRows(full, map(before), map(after), "mm");
}

test("a move is reported with its distance", () => {
  expect(describeChange(circle("a", 0, 0), circle("a", 0.2, 0), "mm")).toBe("moved 0.20 mm");
});

test("a resize is reported as before → after, in the app's own words", () => {
  // Reuses describeEntity, so the sentence matches what the design tree calls
  // it — minus the words both sides share, which the row's own label repeats.
  expect(describeChange(circle("a", 0, 0, 4), circle("a", 0, 0, 6), "mm")).toBe(
    "⌀8.00 mm → ⌀12.00 mm",
  );
});

test("a change of TYPE shares no prefix and is printed whole", () => {
  const rect = Object.assign(new RectEntity({ x: 0, y: 0 }, { x: 8, y: 8 }), { id: "a" });
  const out = describeChange(circle("a", 4, 4, 4), rect, "mm");
  expect(out).toContain("Circle ⌀8.00 mm →");
  expect(out).toContain("Rectangle");
});

test("a move AND a resize says both", () => {
  const d = describeChange(circle("a", 0, 0, 4), circle("a", 5, 0, 6), "mm");
  expect(d).toContain("moved 5.00 mm");
  expect(d).toContain("→");
});

test("a move is reported in the display unit, not raw millimetres", () => {
  // 25.4 mm is exactly one inch. A row printing "25.40 in" is the units bug this
  // codebase has fixed three times.
  expect(describeChange(circle("a", 0, 0), circle("a", 25.4, 0), "in")).toBe("moved 1.000 in");
});

test("added and removed rows say so and carry their geometry", () => {
  const out = rows(
    {
      entities: [
        { id: "a", cls: "added" },
        { id: "b", cls: "removed" },
      ],
    },
    [circle("b", 50, 50)],
    [circle("a", 10, 10)],
  );
  expect(out.map((r) => [r.cls, r.detail])).toEqual([
    ["added", "added"],
    ["removed", "removed"],
  ]);
  expect(out[0].bounds).not.toBeNull();
  expect(out[1].bounds).not.toBeNull(); // the removed one is in the BEFORE map only
});

/**
 * The frame this whole panel exists for: a 40-instance array nudged 0.2 mm is
 * forty amber circles saying nothing. Forty identical ROWS would be no better,
 * so identical changes collapse and carry a count.
 */
test("forty identical changes collapse to one row with a count", () => {
  const before = Array.from({ length: 40 }, (_, i) => circle(`c${i}`, i * 18, 0));
  const after = Array.from({ length: 40 }, (_, i) => circle(`c${i}`, i * 18 + 0.2, 0));
  const out = rows(
    { entities: before.map((e) => ({ id: e.id, cls: "changed" as const })) },
    before,
    after,
  );
  expect(out).toHaveLength(1);
  expect(out[0].detail).toBe("moved 0.20 mm");
  expect(out[0].ids).toHaveLength(40);
  // ...and the row still frames the whole array when you go and look at it.
  expect(out[0].bounds?.max.x).toBeGreaterThan(out[0].bounds!.min.x + 100);
});

test("changes that differ do NOT collapse", () => {
  const before = [circle("a", 0, 0), circle("b", 50, 0)];
  const after = [circle("a", 0.2, 0), circle("b", 53, 0)];
  const out = rows(
    {
      entities: [
        { id: "a", cls: "changed" },
        { id: "b", cls: "changed" },
      ],
    },
    before,
    after,
  );
  expect(out).toHaveLength(2);
  expect(out.map((r) => r.detail)).toEqual(["moved 0.20 mm", "moved 3.00 mm"]);
});

test("different entity types are listed apart even when they moved the same way", () => {
  const rect = (id: string, x: number): RectEntity =>
    Object.assign(new RectEntity({ x, y: 0 }, { x: x + 10, y: 10 }), { id });
  const out = rows(
    {
      entities: [
        { id: "a", cls: "changed" },
        { id: "r", cls: "changed" },
      ],
    },
    [circle("a", 0, 0), rect("r", 40)],
    [circle("a", 3, 0), rect("r", 43)],
  );
  expect(out).toHaveLength(2);
});

/**
 * Changes with no geometry still have to appear. A compare that drew only the
 * canvas would show an empty, reassuring frame on a file whose cut depth had
 * doubled.
 */
test("off-canvas changes are listed, named, and marked unreachable", () => {
  const out = rows({
    other: [
      {
        collection: "operations",
        id: "op1",
        cls: "changed",
        before: { id: "op1", name: "Outline", depth: 3 },
        after: { id: "op1", name: "Outline", depth: 6 },
        fields: ["depth"],
      },
      {
        collection: "document",
        id: "stockThickness",
        cls: "changed",
        before: { value: 12 },
        after: { value: 18 },
        fields: ["value"],
      },
    ],
  });
  expect(out.map((r) => [r.label, r.detail])).toEqual([
    ['Toolpath "Outline"', "changed: depth"],
    ["Document stockThickness", "12.00 mm → 18.00 mm"],
  ]);
  // Nothing to zoom to, so the row must not offer to take you there.
  expect(out.every((r) => r.bounds === null)).toBe(true);
  expect(out.every((r) => r.offCanvas)).toBe(true);
});

test("no differences means no rows — not a row saying there are none", () => {
  expect(rows({})).toEqual([]);
});
