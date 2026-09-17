// @vitest-environment happy-dom
import { describe, expect, test } from "vitest";
import { ProjectManager } from "../src/io/projectManager";
import { CADDocument } from "../src/model/document";

/**
 * A malformed `.rcam` must not wedge the open path.
 *
 * `loadDocument` sets `isDocumentLoading` true and calls `applyFile`, which
 * trusts a file's shape (File -> Open does not schema-check). A field `restore`
 * does not guard used to throw, leaving the flag latched true forever — and
 * `markDirty`/autosave both silently stop. The observable consequence: after a
 * failed open, the next edit cannot mark the document dirty.
 */

function manager(): ProjectManager {
  const doc = new CADDocument({ width: 200, height: 160 }, "mm");
  return new ProjectManager(doc, {
    onDocumentChange: () => {},
    onDirtyChanged: () => {},
    onSolve: () => {},
    onFitView: () => {},
    onCloseEditors: () => {},
    onDiagnostics: () => {},
  });
}

const file = (over: Record<string, unknown> = {}) =>
  ({
    version: 3,
    name: "bad",
    canvas: { width: 200, height: 160 },
    displayUnit: "mm",
    layers: [{ id: "layer-0", name: "Default", color: "#cdd2da", visible: true, locked: false }],
    activeLayerId: "layer-0",
    entities: [],
    constraints: [],
    dimensions: [],
    variables: [],
    bindings: [],
    patterns: [],
    operations: [],
    ...over,
  }) as never;

describe("loadDocument with a malformed file", () => {
  test("resets the loading latch so a later edit can mark the doc dirty", () => {
    const pm = manager();
    // `constraints` as a non-array makes restore throw after the loading flag is
    // already set — the exact "wedged" shape this guards against. clearDraft is
    // off so the draft store (IndexedDB) is not exercised.
    expect(() =>
      pm.loadDocument(file({ constraints: "garbage" }), "bad", null, false),
    ).not.toThrow();

    pm.markDirty();
    // If the latch were still true, markDirty would return early and isDirty
    // would stay false.
    expect(pm.isDirty).toBe(true);
  });

  test("a well-formed file still loads and lands clean (positive control)", () => {
    const pm = manager();
    pm.loadDocument(file(), "ok", null, false);
    expect(pm.currentFileName).toBe("ok");
    expect(pm.isDirty).toBe(false);
  });
});
