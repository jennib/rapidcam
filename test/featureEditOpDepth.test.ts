/**
 * Edit… on a generated feature: an operation the generator suggested follows
 * the generator's new value — unless the user has changed it.
 *
 * Found inserting a Finger-Joint Box at 17.6 mm (groove pocket −8.8) and
 * editing it to 12.1 mm: the walls and grooves redrew for 12.1, and the groove
 * pocket stayed −8.8 — three quarters of the way through the new ply instead of
 * half. Suggested ops were built once on insert and never looked at again.
 */
import { describe, expect, it } from "vitest";
import { box } from "../src/generators/box";
import {
  GENERATORS,
  type Generator,
  regenerateFeature,
  registerPluginGenerator,
  runGenerator,
  unregisterPluginGenerator,
} from "../src/generators/index";
import { Sketch } from "../src/generators/sketch";
import { CADDocument, type FeatureInstance } from "../src/model/document";

function insertBox(thickness: number) {
  const doc = new CADDocument({ width: 1000, height: 1000 });
  doc.stockThickness = thickness;
  const { feature } = runGenerator(doc, box, { thickness }, { createOps: true });
  const groove = () => doc.operations.find((o) => o.type === "pocket")!;
  const panels = () => doc.operations.find((o) => o.type === "profile")!;
  return { doc, feature, groove, panels };
}

describe("Edit… on a generated feature", () => {
  it("the box's groove pocket follows a new material thickness", () => {
    const { doc, feature, groove } = insertBox(17.6);
    expect(groove().depth).toBeCloseTo(-8.8, 6);
    regenerateFeature(doc, feature.id, { thickness: 12.1 });
    expect(groove().depth).toBeCloseTo(-6.05, 6);
  });

  it("a depth the user set themselves is theirs: Edit… leaves it alone", () => {
    const { doc, feature, groove } = insertBox(17.6);
    groove().depth = -5;
    regenerateFeature(doc, feature.id, { thickness: 12.1 });
    expect(groove().depth).toBe(-5);
  });

  it("an operation driven by an expression keeps its expression's value", () => {
    const { doc, feature, panels } = insertBox(17.6);
    // "Through" is already `-stock`, so it follows the blank, not the box param.
    expect(panels().paramExprs?.depth).toBe("-stock");
    const before = panels().depth;
    regenerateFeature(doc, feature.id, { thickness: 12.1 });
    expect(panels().depth).toBe(before);
    expect(panels().paramExprs?.depth).toBe("-stock");
  });
});

/**
 * Found changing the range of a Finger Joint Fit Test: with fewer boards and longer
 * numbers, a new digit took the id of a board that was gone, and the toolpath that
 * cuts the boards out would have cut the digit through one. The same edit of a
 * sliding-lid box, a thumb hole made a recess, cut the recess through the lid.
 */
describe("a shape that is new takes nothing over from one that is gone", () => {
  function insert(id: string, params: Record<string, number> = {}) {
    const doc = new CADDocument({ width: 2400, height: 2400 });
    doc.stockThickness = 12;
    const { feature } = runGenerator(doc, GENERATORS[id], params, { createOps: true });
    return { doc, feature, op: (name: string) => doc.operations.find((o) => o.name.includes(name))! };
  }

  it("a lid's recess is not cut through by the toolpath of the hole it had before", () => {
    const { doc, feature, op } = insert("sliding-box");
    const hole = op("Lid thumb hole");
    expect(hole.entityIds).toEqual([feature.keyIds?.["thumb-hole"]]);
    regenerateFeature(doc, feature.id, { thumbPull: 2 });
    const recess = feature.keyIds?.["thumb-recess"] ?? "";
    expect(doc.entities.some((e) => e.id === recess), "control: the recess is drawn").toBe(true);
    expect(doc.operations.filter((o) => o.entityIds.includes(recess)).map((o) => o.name)).toEqual([]);
    // Back to a hole, and its toolpath cuts it again.
    regenerateFeature(doc, feature.id, { thumbPull: 1 });
    expect(hole.entityIds).toEqual([feature.keyIds?.["thumb-hole"]]);
  });

  it("one toolpath's shapes all drawn anew are all cut by it, unless you had left one out", () => {
    const slits = (f: FeatureInstance) =>
      Object.entries(f.keyIds ?? {}).filter(([k]) => k.startsWith("slit-")).map(([, id]) => id);
    const { doc, feature, op } = insert("living-hinge");
    const cut = op("Slit cuts");
    expect([...cut.entityIds].sort()).toEqual(slits(feature).sort());
    regenerateFeature(doc, feature.id, { pattern: 2 }); // straight slits are lines, wavy ones are not
    expect(cut.entityIds.length).toBeGreaterThan(10);
    expect([...cut.entityIds].sort()).toEqual(slits(feature).sort());

    cut.entityIds.pop();
    regenerateFeature(doc, feature.id, { pattern: 1 });
    expect(cut.entityIds, "a choice of yours is not undone").toEqual([]);
  });

  it("nor from one a plugin can no longer draw", () => {
    // A plugin has answers only for what it has just run, so there may be nothing to compare with.
    let forgot = false;
    const gen: Generator = {
      id: "test-forgetful-lid",
      name: "Lid",
      description: "",
      build(s) {
        const pull = s.param("pull", 1, { min: 1, max: 2 });
        if (forgot && pull === 1) throw new Error("not run");
        s.key("lid");
        const lid = s.polyline([{ x: 0, y: 0 }, { x: 80, y: 0 }, { x: 80, y: 60 }, { x: 0, y: 60 }], { closed: true });
        s.key(pull === 1 ? "hole" : "recess");
        const it = s.circle({ x: 40, y: 30 }, 8);
        s.suggestOp({ name: "Lid", kind: "profile-outside", targets: [lid], depth: "through" });
        if (pull === 1) s.suggestOp({ name: "Hole", kind: "profile-inside", targets: [it], depth: "through" });
        return [lid, it];
      },
    };
    registerPluginGenerator(gen);
    try {
      const doc = new CADDocument({ width: 400, height: 400 });
      const { feature } = runGenerator(doc, gen, {}, { createOps: true });
      const was = { ...feature.keyIds };
      const op = (name: string) => doc.operations.find((o) => o.name === name)!;
      expect(op("Hole").entityIds).toEqual([was.hole]);
      forgot = true;
      regenerateFeature(doc, feature.id, { pull: 2 });
      expect(feature.keyIds?.recess, "control: the recess is drawn").toBeDefined();
      expect(op("Hole").entityIds).toEqual([]);
      expect(op("Lid").entityIds).toEqual([was.lid]);
      expect(feature.keyIds?.lid).toBe(was.lid);
    } finally {
      unregisterPluginGenerator(gen.id);
    }
  });

  it.each([
    ["had no names", () => undefined],
    ["had other names", (ids: Record<string, string>) => Object.fromEntries(Object.entries(ids).map(([k, id]) => [`v1-${k}`, id]))],
  ])("but in a file whose shapes %s, they are told by their order, and stay cut", (_, saved) => {
    const { doc, feature } = insert("sliding-box");
    const cuts = () => doc.operations.map((o) => [...o.entityIds]);
    const was = cuts();
    expect(was.flat().length, "control").toBeGreaterThan(10);
    feature.keyIds = saved(feature.keyIds ?? {});
    regenerateFeature(doc, feature.id, { height: 60 });
    expect(cuts()).toEqual(was);
  });

  it.each([
    ["with fewer slots, and no name for the key alone", 3, ({ key: _, ...ids }: Record<string, string>) => ids],
    ["with more slots, and no names at all", 9, () => undefined],
  ])("in such a file a coupon %s, keeps the key out of the slots' toolpath", (_, slots, saved) => {
    const { doc, feature, op } = insert("fit-test");
    const key = feature.keyIds?.key ?? "";
    expect(op("plate and key").entityIds, "control").toContain(key);
    feature.keyIds = saved(feature.keyIds ?? {});
    regenerateFeature(doc, feature.id, { slots });
    expect(feature.keyIds?.key).toBe(key);
    expect(op("plate and key").entityIds).toEqual([feature.keyIds?.plate, key]);
    expect(op("slots").entityIds).toHaveLength(slots);
    expect(op("slots").entityIds).not.toContain(key);
  });

  it("in every generator, whichever answer you change", () => {
    const tried: string[] = [];
    for (const gen of Object.values(GENERATORS)) {
      const drawnFor = (params: Record<string, number>): Sketch | null => {
        const s = new Sketch({ params });
        try {
          gen.build(s);
          return s;
        } catch {
          return null; // a size it refuses
        }
      };
      const first = drawnFor({})!;
      const shapes = (s: Sketch) => new Set(s.entities.map((e, i) => `${s.entityKeys[i]} ${e.type}`));
      for (const p of first.params) {
        for (const v of p.choices?.map((c) => c.value) ?? [p.value * 0.6, p.value * 1.7]) {
          const then = drawnFor({ [p.name]: v });
          if (!then) continue;
          // Only where one shape goes and another comes can one take over from the other.
          const [had, has] = [shapes(first), shapes(then)];
          if ([...had].every((k) => has.has(k)) || [...has].every((k) => had.has(k))) continue;
          const { doc, feature } = insert(gen.id);
          const names = () => new Map(Object.entries(feature.keyIds ?? {}).map(([k, id]) => [id, k]));
          const was = names();
          const cuts = doc.operations.map((o) => [o, [...o.entityIds]] as const);
          regenerateFeature(doc, feature.id, { [p.name]: v });
          const now = names();
          for (const [op, before] of cuts)
            for (const id of op.entityIds.filter((x) => before.includes(x)))
              expect(now.get(id), `${gen.id}, ${p.name} ${v}: "${op.name}" cut ${was.get(id)}`).toBe(was.get(id));
          tried.push(gen.id);
        }
      }
    }
    expect(new Set(tried).size, `control: ${tried.join(", ")}`).toBeGreaterThanOrEqual(3);
  });
});
