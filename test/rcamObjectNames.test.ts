import { test, expect } from "vitest";
import { readFileSync } from "node:fs";
import { describeObject, describeScalar } from "../src/io/rcamObjectNames";

/**
 * A conflict has to name the SHAPE, not just its id. `entities[ent-mfk3-a7b2]`
 * is exact and unfindable — nobody can pick that out of a canvas.
 */

const circle = { type: "circle", id: "e1", center: { x: 120, y: 45 }, radius: 4 };

test("an entity is named by what it is, how big, and where", () => {
  expect(describeObject("entities", circle, "mm")).toBe("Circle ⌀8.00 mm at (120.0, 45.0) mm");
});

test("the size is reported, so two identical holes are told apart", () => {
  // A bolt circle is a dozen circles at different positions. Position alone
  // would name them; diameter is what says WHICH ONE CHANGED SIZE.
  const bigger = describeObject("entities", { ...circle, radius: 6 }, "mm");
  expect(bigger).toContain("⌀12.00 mm");
  expect(bigger).not.toBe(describeObject("entities", circle, "mm"));
});

test("lengths and coordinates are in the file's own display unit", () => {
  // 25.4 mm is exactly one inch. Reporting raw millimetres to someone working
  // in inches is the units bug this codebase has fixed three times.
  const inches = describeObject(
    "entities",
    { type: "circle", id: "e1", center: { x: 25.4, y: 50.8 }, radius: 12.7 },
    "in",
  );
  expect(inches).toBe("Circle ⌀1.000 in at (1.000, 2.000) in");
});

test("a user's own name for a shape is used when they gave it one", () => {
  expect(describeObject("entities", { ...circle, name: "mounting hole" }, "mm")).toContain(
    'Circle "mounting hole"',
  );
});

test("non-entity collections are named by their noun and their name", () => {
  expect(describeObject("operations", { id: "op1", name: "Outline", type: "profile" }, "mm")).toBe(
    'Toolpath "Outline"',
  );
  // No name of its own: the type is the next most useful thing.
  expect(describeObject("constraints", { id: "c1", type: "pointOnLine" }, "mm")).toBe(
    "Constraint (pointOnLine)",
  );
});

test("document fields read as settings, not as variable names", () => {
  expect(describeScalar("stockThickness")).toBe("Stock thickness");
  // A dotted path names the field it belongs to.
  expect(describeScalar("stockRect.x")).toBe("Stock position");
  expect(describeScalar("notAField")).toBeNull();
});

test("nothing to say returns null rather than an empty parenthetical", () => {
  expect(describeObject("entities", null, "mm")).toBeNull();
  expect(describeObject("nosuchcollection", { id: "x" }, "mm")).toBeNull();
});

/**
 * The drift guard, and the reason this file exists as a SECOND description of
 * the same nine types.
 *
 * `describeEntity` in ../src/ui/designTree does this job for the app, but it
 * needs real `Entity` instances with computed getters; the merge driver only
 * ever has persisted JSON, and building a document is the dependency weight it
 * exists to avoid. So the duplication is deliberate — which makes it exactly
 * the drift this codebase keeps getting bitten by. The list is driven off the
 * SCHEMA, the thing that decides what a `.rcam` may contain, so a tenth entity
 * type cannot be added without this test failing.
 */
test("every entity type in the schema is described", () => {
  const schema = JSON.parse(readFileSync("public/schema/rcam-v3.schema.json", "utf8")) as {
    $defs: Record<string, { properties?: { type?: { const?: string; enum?: string[] } } }>;
  };
  const types = Object.entries(schema.$defs)
    .filter(([k]) => /Entity$/.test(k))
    .map(([, v]) => v.properties?.type?.const ?? v.properties?.type?.enum?.[0])
    .filter((t): t is string => typeof t === "string");

  expect(types.length).toBeGreaterThanOrEqual(9); // the guard itself must not go vacuous
  for (const type of types) {
    const described = describeObject("entities", { type, id: "x" }, "mm");
    expect(described, `no description for entity type "${type}"`).not.toBeNull();
    expect(described, `description for "${type}" is empty`).not.toBe("");
  }
});
