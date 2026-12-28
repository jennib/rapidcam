// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { GENERATORS } from "../src/generators/index";
import { type LiveEntitySpec, ProjectManager } from "../src/io/projectManager";
import { CADDocument, ORIGIN_ENTITY_ID } from "../src/model/document";

/**
 * The live tools (the desktop MCP server's `create_entity`, `run_generator`,
 * `regenerate_feature`) and the undo stack.
 *
 * `History.push` clears the redo stack. These tools used to push their undo entry BEFORE the
 * work that could fail, so a call that failed on a bad parameter left a no-op undo step AND
 * threw away whatever the user had to redo — in an agent session: undo, the agent's call
 * fails, redo is gone.
 *
 * Every failure test first builds a redo stack (one real edit, one undo), because "nothing
 * was pushed" is invisible without something for a push to destroy. The control test shows
 * that a SUCCESSFUL edit clears that same redo stack, so "redo survived" in the failure cases
 * is the tool declining to push — not a stack that could never have been cleared.
 */

const LINE: LiveEntitySpec = { type: "line", a: { x: 0, y: 0 }, b: { x: 10, y: 0 } };

function harness() {
  const doc = new CADDocument({ width: 400, height: 300 }, "mm");
  const pm = new ProjectManager(doc, {
    onDocumentChange: () => {},
    onDirtyChanged: () => {},
    onSolve: () => {},
    onFitView: () => {},
    onCloseEditors: () => {},
    onDiagnostics: () => {},
  });
  return { doc, pm };
}
type Harness = ReturnType<typeof harness>;

/** The user's objects: everything but the hidden origin point every document carries. */
const userEntityCount = (doc: CADDocument) =>
  doc.entities.filter((e) => e.id !== ORIGIN_ENTITY_ID).length;

/**
 * How many undo steps the stack holds. `History` keeps `past` private and exposes only
 * `canUndo`, so this reads it directly — the tests need "exactly one step", not "some".
 */
const undoDepth = (pm: ProjectManager) => (pm.history as unknown as { past: unknown[] }).past.length;

/** One real edit, then undo it: the stack holds a redo entry and no undo entry. */
async function withRedoPending(h: Harness) {
  const made = await h.pm.createEntity(LINE);
  expect(made.ok).toBe(true);
  h.pm.undoRedo("undo");
  expect(h.pm.history.canRedo).toBe(true); // the precondition every failure test relies on
  expect(undoDepth(h.pm)).toBe(0);
}

/** Make the next `build` of the real panel generator throw, as a bad parameter would. */
function nextPanelBuildThrows() {
  vi.spyOn(GENERATORS.panel, "build").mockImplementationOnce(() => {
    throw new Error("bad parameter");
  });
}

/**
 * Throw from the document's next change notification — stands in for any failure downstream
 * of the first `doc.add` (a repaint listener, a constraint solve), which is the case where
 * the document HAS changed even though the call reports an error.
 */
function throwOnNextChange(doc: CADDocument) {
  let armed = true;
  doc.onChange(() => {
    if (!armed) return;
    armed = false;
    throw new Error("downstream failure");
  });
}

beforeEach(() => {
  // Every edit arms ProjectManager's 2 s autosave debounce, which writes to IndexedDB. Fake
  // the clock so it is discarded with the test instead of firing into the next one.
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("a failed live call leaves history alone", () => {
  test("create_entity of a type that cannot be built", async () => {
    const h = harness();
    await withRedoPending(h);

    const res = await h.pm.createEntity({ type: "bogus" } as unknown as LiveEntitySpec);

    expect(res.ok).toBe(false);
    expect(h.pm.history.canRedo).toBe(true);
    expect(undoDepth(h.pm)).toBe(0);
  });

  test("run_generator with an unknown generator id", async () => {
    const h = harness();
    await withRedoPending(h);

    const res = await h.pm.runGenerator("no-such-generator", {});

    expect(res.ok).toBe(false);
    expect(h.pm.history.canRedo).toBe(true);
    expect(undoDepth(h.pm)).toBe(0);
  });

  test("run_generator whose generator throws changes nothing at all", async () => {
    const h = harness();
    await withRedoPending(h);
    const entities = userEntityCount(h.doc);
    nextPanelBuildThrows();

    const res = await h.pm.runGenerator("panel", {});

    expect(res.ok).toBe(false);
    expect(res.ok === false && res.error).toContain("bad parameter");
    expect(h.pm.history.canRedo).toBe(true);
    expect(undoDepth(h.pm)).toBe(0);
    expect(userEntityCount(h.doc)).toBe(entities);
    expect(h.doc.features).toHaveLength(0);
  });

  test("regenerate_feature of an unknown feature id", async () => {
    const h = harness();
    await withRedoPending(h);

    const res = await h.pm.regenerateFeature("feat-nope", {});

    expect(res.ok).toBe(false);
    expect(h.pm.history.canRedo).toBe(true);
    expect(undoDepth(h.pm)).toBe(0);
  });

  test("regenerate_feature whose generator throws leaves the feature as it was", async () => {
    const h = harness();
    const ran = await h.pm.runGenerator("panel", { width: 120 });
    expect(ran.ok).toBe(true);
    const featureId = ran.ok ? ran.featureId : "";
    await h.pm.createEntity(LINE);
    h.pm.undoRedo("undo"); // the line is now the redo entry; the panel is the one undo step
    expect(h.pm.history.canRedo).toBe(true);
    expect(undoDepth(h.pm)).toBe(1);
    nextPanelBuildThrows();

    const res = await h.pm.regenerateFeature(featureId, { width: 999 });

    expect(res.ok).toBe(false);
    expect(h.pm.history.canRedo).toBe(true);
    expect(undoDepth(h.pm)).toBe(1);
    expect(h.doc.features[0].params.width).toBe(120);
  });

  test("regenerate_feature whose group has gone missing", async () => {
    const h = harness();
    const ran = await h.pm.runGenerator("panel", {});
    expect(ran.ok).toBe(true);
    const featureId = ran.ok ? ran.featureId : "";
    await h.pm.createEntity(LINE);
    h.pm.undoRedo("undo");
    expect(h.pm.history.canRedo).toBe(true);
    h.doc.groups.length = 0; // the feature record survives, its group does not

    const res = await h.pm.regenerateFeature(featureId, { width: 999 });

    expect(res.ok).toBe(false);
    expect(res.ok === false && res.error).toContain("could not be regenerated");
    expect(h.pm.history.canRedo).toBe(true);
    expect(undoDepth(h.pm)).toBe(1);
  });
});

describe("a successful live call is exactly one undo step", () => {
  test("control: a successful edit DOES clear the redo stack, so the cases above show a decision", async () => {
    const h = harness();
    await withRedoPending(h);

    const res = await h.pm.createEntity(LINE);

    expect(res.ok).toBe(true);
    expect(h.pm.history.canRedo).toBe(false);
  });

  test("create_entity: one step, and undo removes the entity", async () => {
    const h = harness();
    const before = userEntityCount(h.doc);

    const res = await h.pm.createEntity(LINE);

    expect(res.ok).toBe(true);
    expect(userEntityCount(h.doc)).toBe(before + 1);
    expect(undoDepth(h.pm)).toBe(1);
    h.pm.undoRedo("undo");
    expect(userEntityCount(h.doc)).toBe(before);
  });

  test("run_generator: one step, and undo removes the whole feature", async () => {
    const h = harness();
    const before = userEntityCount(h.doc);

    const res = await h.pm.runGenerator("panel", { panelInset: 10 });

    expect(res.ok).toBe(true);
    expect(userEntityCount(h.doc)).toBeGreaterThan(before);
    expect(h.doc.features).toHaveLength(1);
    expect(undoDepth(h.pm)).toBe(1);
    h.pm.undoRedo("undo");
    expect(userEntityCount(h.doc)).toBe(before);
    expect(h.doc.features).toHaveLength(0);
    expect(h.doc.groups).toHaveLength(0);
  });

  test("regenerate_feature: one step, and undo restores the old parameters", async () => {
    const h = harness();
    const ran = await h.pm.runGenerator("panel", { width: 120 });
    expect(ran.ok).toBe(true);
    const featureId = ran.ok ? ran.featureId : "";
    expect(undoDepth(h.pm)).toBe(1);

    const res = await h.pm.regenerateFeature(featureId, { width: 200 });

    expect(res.ok).toBe(true);
    expect(h.doc.features[0].params.width).toBe(200);
    expect(undoDepth(h.pm)).toBe(2);
    h.pm.undoRedo("undo");
    expect(h.doc.features[0].params.width).toBe(120);
  });

  test("regenerate_feature: a cut the part did not have gets its toolpath, and is named", async () => {
    const h = harness();
    h.doc.stockThickness = 12;
    const size = { openingWidth: 400, openingDepth: 340, openingHeight: 135, thickness: 12 };
    const ran = await h.pm.runGenerator("drawer", { ...size, joinery: 0 }, true);
    const featureId = ran.ok ? ran.featureId : "";
    const made = h.doc.operations.length;
    expect(made).toBeGreaterThan(0);

    const res = await h.pm.regenerateFeature(featureId, { joinery: 1 });

    expect(res.ok && res.addedToolpaths).toEqual(["Side rabbets"]);
    expect(h.doc.operations).toHaveLength(made + 1);
    h.pm.undoRedo("undo");
    expect(h.doc.operations).toHaveLength(made);
  });

  test("the snapshot pushed is the state BEFORE the edit, not after it", async () => {
    const h = harness();
    await h.pm.createEntity(LINE);
    const withJustTheLine = userEntityCount(h.doc);

    await h.pm.runGenerator("panel", {});
    h.pm.undoRedo("undo");

    // One undo returns to "just the line" — the generator's pre-state — not to the empty
    // document, and not to a state that already contains the panel.
    expect(userEntityCount(h.doc)).toBe(withJustTheLine);
    expect(h.doc.features).toHaveLength(0);
  });
});

describe("a call that fails AFTER it changed the document stays undoable", () => {
  test("run_generator: a failure once the geometry has started to land", async () => {
    const h = harness();
    const before = userEntityCount(h.doc);
    throwOnNextChange(h.doc);

    const res = await h.pm.runGenerator("panel", {});

    expect(res.ok).toBe(false);
    expect(userEntityCount(h.doc)).toBeGreaterThan(before); // the stray geometry is really there
    expect(undoDepth(h.pm)).toBe(1);
    h.pm.undoRedo("undo");
    expect(userEntityCount(h.doc)).toBe(before);
  });

  test("regenerate_feature: the same, for a rebuild that dies half-way", async () => {
    const h = harness();
    const ran = await h.pm.runGenerator("panel", { width: 120 });
    expect(ran.ok).toBe(true);
    const featureId = ran.ok ? ran.featureId : "";
    const entities = userEntityCount(h.doc);
    throwOnNextChange(h.doc);

    // An inset adds the inner rectangle, so the rebuild adds geometry before it dies.
    const res = await h.pm.regenerateFeature(featureId, { panelInset: 10 });

    expect(res.ok).toBe(false);
    expect(userEntityCount(h.doc)).toBeGreaterThan(entities);
    expect(undoDepth(h.pm)).toBe(2);
    h.pm.undoRedo("undo");
    expect(userEntityCount(h.doc)).toBe(entities);
  });
});
