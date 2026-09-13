import { describe, it, expect, beforeAll } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { kitchenSinkDoc } from "./kitchenSink";
import { applyFile, parseRcam, serializeDoc } from "../src/io/fileio";
import { registerEmbeddedFont } from "../src/core/fontManager";
import { CADDocument, builtinContext } from "../src/model/document";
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
 * operations, tools and every document-level setting. Nothing here carries
 * groups, features, block definitions or bindings, so those are NOT covered —
 * said plainly rather than left to be assumed from the word "round trip".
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
 * Leave nothing that could come back right by accident: a restore that quietly
 * skips a field has to show up as a difference, not as an untouched value.
 */
function wreck(doc: CADDocument): void {
  doc.entities = doc.entities.slice(0, 1);
  doc.dimensions = [];
  doc.constraints = [];
  doc.operations = [];
  doc.groups = [];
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
