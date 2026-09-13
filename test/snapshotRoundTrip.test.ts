import { describe, it, expect, beforeAll } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { kitchenSinkDoc } from "./kitchenSink";
import { applyFile, parseRcam, serializeDoc } from "../src/io/fileio";
import { registerEmbeddedFont } from "../src/core/fontManager";
import { CADDocument, builtinContext } from "../src/model/document";
import { CircleEntity, RectEntity } from "../src/model/entities";
import { evaluateAll, pinVariableUnits } from "../src/model/variables";
import { History } from "../src/model/history";
import type { DocSnapshot } from "../src/model/document";

/**
 * Undo must put back everything it took away.
 *
 * `snapshot()` and `restore()` are the pair undo is built from, and a field in
 * one but not the other is undo silently dropping it. The suite had plenty of
 * tests calling `snapshot()` — blocks, dimensions, the design tree — but each
 * checked one feature it already suspected. Nothing asked the general question,
 * so a missing field could only be found by someone thinking to look for that
 * particular field. This asks it once, over a corpus wide enough to matter.
 *
 * The corpus is the shipped examples plus `kitchenSinkDoc`, because neither is
 * enough alone and they are wide in different directions:
 *
 *  - `kitchenSinkDoc` is the schema drift guard, and it is a CAM fixture: every
 *    op type and every tool type, but 3 entities and no dimensions,
 *    constraints, variables or patterns.
 *  - the examples are real documents — dimensions, constraints, variables,
 *    patterns, layers — and they grow as examples are added, so this widens on
 *    its own rather than needing a fixture kept up to date by hand.
 *
 * Between them: entities, dimensions, constraints, variables, patterns, layers,
 * operations, tools and every document-level setting. Neither carries groups,
 * features, block definitions or bindings — every example has all four EMPTY —
 * so `blocksAndFeaturesDoc` below exists to cover them.
 *
 * What this shape of test can and cannot see, since it is not obvious:
 * `assertRoundTrips` compares snapshot-derived text on BOTH sides, so it catches
 * a field `snapshot()` keeps and `restore()` drops — the asymmetry that is undo
 * losing your work — and is BLIND to a field `snapshot()` never writes at all.
 * Deleting a field from `cloneGroup`, which both sides call, does not redden
 * anything here; that symmetric case is a persistence bug and belongs to the
 * schema guard in test/rcam-schema.test.ts. Worth knowing before concluding from
 * a green run that a field is carried.
 *
 * It found `displayUnit` on the first run.
 */

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, "..");
const examplesDir = join(repoRoot, "examples");
const exampleFiles = readdirSync(examplesDir).filter((f) => f.endsWith(".rcam"));

beforeAll(() => {
  for (const [id, file] of [
    ["roboto-regular", "roboto-regular.woff"],
    ["roboto-bold", "roboto-bold.woff"],
  ] as const) {
    const bytes = readFileSync(join(repoRoot, "public", "fonts", file));
    registerEmbeddedFont({ id, name: id, format: "woff", data: bytes.toString("base64") });
  }
});

const text = (doc: CADDocument): string => JSON.stringify(serializeDoc(doc, "round-trip"), null, 1);

function load(name: string): CADDocument {
  const file = parseRcam(readFileSync(join(examplesDir, name), "utf8"));
  const doc = new CADDocument(file.canvas);
  applyFile(doc, file);
  return doc;
}

/**
 * The four the corpus above cannot reach.
 *
 * Every shipped example and `kitchenSinkDoc` carries `groups`, `blockDefinitions`,
 * `features` and `bindings` EMPTY — the keys are there, the arrays are not, and an
 * empty array round-trips perfectly whatever `restore` does with it. So the sweep
 * said "the whole document" while four of its collections were never once carried.
 *
 * They are also the four where the loss is most likely. `cloneGroup`'s own comment
 * records six fields added to a group one at a time, each needing to be written
 * twice with nothing making the two agree; `BlockDefinition.children`,
 * `FeatureInstance.paramExprs`/`keyIds` and `ScalarBinding.scale` are the same
 * shape of optional-field-added-later.
 *
 * So every optional field is populated here, not just the required ones — a
 * fixture that sets only what a type demands proves the required half and leaves
 * exactly the half that breaks untested. The groups nest (a child naming a parent)
 * because `parentGroupId` is unreachable otherwise.
 */
function blocksAndFeaturesDoc(): CADDocument {
  const doc = new CADDocument({ width: 300, height: 200 });
  const rect = doc.add(new RectEntity({ x: 10, y: 10 }, { x: 60, y: 50 }));
  const circle = doc.add(new CircleEntity({ x: 100, y: 40 }, 8));
  const member = doc.snapshot().entities.find((e) => e.id === rect.id)!;

  doc.variables = [{ id: "v-plateW", name: "plateW", expr: "120", value: 120 }];
  doc.groups = [
    {
      id: "g-parent",
      name: "Parent",
      entityIds: [rect.id],
      rigid: true,
      origin: { x: 10, y: 10 },
      angle: 0.35,
      definitionId: "bd-plate",
      scale: 2,
    },
    {
      id: "g-child",
      name: "Child",
      entityIds: [circle.id],
      parentGroupId: "g-parent",
      origin: { x: 100, y: 40 },
      angle: -0.2,
      scale: 0.5,
    },
  ];
  doc.blockDefinitions = [
    { id: "bd-hole", name: "Hole", entities: [member] },
    {
      id: "bd-plate",
      name: "Plate",
      entities: [member],
      children: [
        { definitionId: "bd-hole", name: "upper", origin: { x: 5, y: 5 }, angle: 0.1, scale: 3 },
        { definitionId: "bd-hole", origin: { x: 25, y: 5 }, angle: 0 },
      ],
    },
  ];
  doc.features = [
    {
      id: "f1",
      generatorId: "bolt-circle",
      params: { count: 6, radius: 30 },
      groupId: "g-parent",
      offset: { x: 12, y: 7 },
      paramExprs: { radius: "plateW/4" },
      keyIds: { rim: circle.id },
    },
  ];
  doc.bindings = [
    { id: "b1", entityId: circle.id, scalarKey: "r", expr: "plateW/8" },
    { id: "b2", entityId: rect.id, scalarKey: "angle", expr: "45", scale: Math.PI / 180 },
  ];
  return doc;
}

/**
 * Leave nothing that could come back right by accident: a restore that quietly
 * skips a field has to show up as a difference, not as an untouched value.
 */
function wreck(doc: CADDocument): void {
  doc.entities = doc.entities.slice(0, 1);
  doc.dimensions = [];
  doc.constraints = [];
  doc.operations = [];
  doc.groups = [];
  doc.blockDefinitions = [];
  doc.features = [];
  doc.bindings = [];
  doc.variables = [];
  doc.patterns = [];
  doc.tools = [];
  doc.layers = doc.layers.slice(0, 1);
  doc.stockThickness = 999;
  doc.displayUnit = doc.displayUnit === "mm" ? "in" : "mm";
  doc.canvas = { width: 1, height: 1 };
  doc.machineKind = "laser";
}

function assertRoundTrips(doc: CADDocument, what: string): void {
  const before = text(doc);
  const snap = doc.snapshot();
  wreck(doc);
  expect(
    text(doc),
    `CONTROL (${what}): the wrecking must actually change the document, or ` +
      "restoring an untouched one would pass this perfectly",
  ).not.toBe(before);
  doc.restore(snap);
  expect(text(doc), what).toBe(before);
}

describe("snapshot and restore carry the whole document", () => {
  it("there is a corpus to sweep at all", () => {
    // A mistyped directory resolves to an empty list, and a `for` over nothing
    // is a green run that tested nothing.
    expect(exampleFiles.length).toBeGreaterThan(10);
  });

  it("the kitchen sink, which is where the op and tool breadth lives", () => {
    const doc = kitchenSinkDoc();
    expect(doc.operations.length, "control: the CAM fixture is still full").toBeGreaterThan(5);
    expect(doc.tools.length).toBeGreaterThan(3);
    assertRoundTrips(doc, "kitchenSinkDoc");
  });

  it("groups, block definitions, features and bindings", () => {
    const doc = blocksAndFeaturesDoc();
    // Control. The whole point of this case is that the corpus leaves these four
    // empty, so a fixture that had quietly stopped populating them would pass by
    // being empty too — the exact hole it exists to close.
    expect(doc.groups.length, "control: the fixture still carries groups").toBe(2);
    expect(doc.blockDefinitions.length).toBe(2);
    expect(doc.features.length).toBe(1);
    expect(doc.bindings.length).toBe(2);
    assertRoundTrips(doc, "blocksAndFeaturesDoc");
  });

  for (const name of exampleFiles) {
    it(`${name}`, () => {
      assertRoundTrips(load(name), name);
    });
  }
});

/**
 * The bug the sweep above found, kept separately because a round trip can only
 * show that a field went missing — not what the loss DOES.
 */
describe("undoing a unit switch", () => {
  it("puts the variable back in the unit it was authored in", () => {
    const doc = new CADDocument({ width: 200, height: 150 });
    doc.displayUnit = "mm";
    doc.variables = [{ name: "w", expr: "10", value: 10 }] as never;
    const value = () => {
      evaluateAll(
        doc.variables,
        doc.dimensions,
        doc.displayUnit,
        builtinContext(doc),
        doc.operations,
      );
      return doc.variables[0].value;
    };
    expect(value(), "10 in a mm project is 10mm").toBe(10);

    // Exactly what SettingsBar's unit handler does, in its order.
    const history = new History<DocSnapshot>();
    history.push(doc.snapshot());
    pinVariableUnits(doc.variables, doc.displayUnit);
    doc.displayUnit = "in";

    // The switch itself is correct and always was: pinning rewrites "10" to
    // "10mm" so the value survives the flip. The positive control — without it
    // a "fix" that simply broke the pinning would satisfy everything below.
    expect(doc.variables[0].expr).toBe("10mm");
    expect(value(), "the switch must not move the variable").toBe(10);

    doc.restore(history.undo(doc.snapshot())!);

    // Undo restores the expr to a bare "10". Leave the document in inches and
    // that "10" is read as 254mm on the next solve — the exact corruption
    // pinVariableUnits exists to prevent, reintroduced by the undo meant to
    // reverse it, and invisible until something triggers a solve.
    expect(doc.displayUnit, "the unit switch is part of what undo reverses").toBe("mm");
    expect(doc.variables[0].expr).toBe("10");
    expect(value(), "10mm must not come back as 254mm").toBe(10);
  });

  it("leaves the unit alone for a snapshot that predates the field", () => {
    // Old .rcam files carry snapshots with no `displayUnit`, which is why every
    // neighbour in `restore` guards on `!== undefined`. Opening one must not
    // silently reset the project to millimetres.
    const doc = new CADDocument({ width: 200, height: 150 });
    doc.displayUnit = "in";
    const snap = doc.snapshot();
    delete (snap as { displayUnit?: unknown }).displayUnit;
    doc.restore(snap);
    expect(doc.displayUnit).toBe("in");
  });
});
