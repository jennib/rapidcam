// @vitest-environment happy-dom
import { IDBFactory } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { loadDraft, saveDraft } from "../src/io/draftStore";
import {
  forgetHubOrigin,
  hubOriginRef,
  ownedHubDesign,
  rememberHubOrigin,
  rememberOwnedDesign,
} from "../src/io/hubLink";
import { ProjectManager } from "../src/io/projectManager";
import type { OwnedHubDesign } from "../src/io/rcamhub";
import { CADDocument } from "../src/model/document";

/**
 * A document that IS one of your rcamhub designs stays that design across a reload.
 *
 * The link is saved WITH the autosave draft and restored from it. What must never
 * happen is the opposite pairing — a document restored under a link that belongs to
 * some other document — because Save then offers to write it over that design. The
 * way that could happen without a reload is a second TAB: its autosave replaces the
 * single draft row, and this tab's "Restore Unsaved Draft" would then restore the
 * other tab's document while this tab's in-memory link still named its own design.
 * restoreDraft() has its own load path (it does not go through loadDocument, which
 * is where every other load forgets the link), so it has to forget it itself.
 */

function manager(): ProjectManager {
  return new ProjectManager(new CADDocument({ width: 200, height: 160 }, "mm"), {
    onDocumentChange: () => {},
    onDirtyChanged: () => {},
    onSolve: () => {},
    onFitView: () => {},
    onCloseEditors: () => {},
    onDiagnostics: () => {},
  });
}

const A: OwnedHubDesign = { username: "jenni", slug: "design-a", title: "Design A", status: "draft", version: 3 };
const B: OwnedHubDesign = { username: "jenni", slug: "design-b", title: "Design B", status: "published", version: 7 };

const doc = (name: string, over: Record<string, unknown> = {}) =>
  ({
    version: 3,
    name,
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

beforeEach(() => {
  vi.stubGlobal("indexedDB", new IDBFactory());
  localStorage.clear();
  forgetHubOrigin();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  forgetHubOrigin();
});

describe("autosave writes the link with the document", () => {
  test("the document's link goes into the draft", async () => {
    const pm = manager();
    pm.currentFileName = "Design A";
    rememberOwnedDesign(A);
    await pm.performAutosave();
    expect((await loadDraft())?.hubLink).toEqual(A);
  });

  test("a later autosave of a document with NO link replaces it (null on every write)", async () => {
    const pm = manager();
    rememberOwnedDesign(A);
    await pm.performAutosave();
    forgetHubOrigin(); // e.g. New Project
    await pm.performAutosave();
    expect((await loadDraft())?.hubLink).toBeNull();
  });
});

describe("restoreDraft", () => {
  test("re-links the document, as opening it from rcamhub does", async () => {
    await saveDraft("Design A", doc("Design A"), A);
    const pm = manager();
    await pm.restoreDraft();
    expect(ownedHubDesign()).toEqual(A);
    expect(hubOriginRef()).toBe("jenni/design-a");
    expect(pm.currentFileName).toBe("Design A");
  });

  test("a draft with no link leaves the document unlinked", async () => {
    await saveDraft("Scratch", doc("Scratch"), null);
    const pm = manager();
    await pm.restoreDraft();
    expect(ownedHubDesign()).toBeNull();
  });

  test("TWO TABS: a draft from the other tab never inherits THIS tab's link", async () => {
    // This tab has design A open and linked...
    rememberOwnedDesign(A);
    rememberHubOrigin({ username: A.username, slug: A.slug });
    // ...while the other tab autosaved a different document, with no link.
    await saveDraft("Other tab's drawing", doc("Other tab's drawing"), null);

    const pm = manager();
    await pm.restoreDraft();

    // Kept, A's link would offer to save the other tab's drawing over design A.
    expect(ownedHubDesign(), "the other tab's document must not be saveable over A").toBeNull();
    expect(hubOriginRef()).toBeNull();
  });

  test("TWO TABS: a draft the other tab linked to a different design takes THAT link, not this tab's", async () => {
    rememberOwnedDesign(A);
    await saveDraft("Design B", doc("Design B"), B);
    const pm = manager();
    await pm.restoreDraft();
    expect(ownedHubDesign()).toEqual(B);
  });

  test("a draft that cannot be restored leaves the open design, and its own link, as they were", async () => {
    // `constraints` as a non-array makes the restore throw part-way, after it has started.
    const pm = manager();
    pm.loadDocument(doc("design a", { canvas: { width: 321, height: 123 } }), "design a");
    rememberOwnedDesign(A);
    // The load above clears the stored draft, so this one is written after it.
    await saveDraft("broken", doc("broken", { constraints: "garbage" }), B);
    const before = JSON.stringify(pm.serializeCurrentFile());
    vi.spyOn(console, "error").mockImplementation(() => {});
    await pm.restoreDraft();
    // Link and document still belong together: A's link is right only because this is A.
    expect(JSON.stringify(pm.serializeCurrentFile())).toBe(before);
    expect(pm.currentFileName).toBe("design a");
    expect(ownedHubDesign()).toEqual(A);
    expect(pm.isDirty).toBe(false);
  });

  test("nothing to restore changes nothing (the link is not touched)", async () => {
    rememberOwnedDesign(A);
    await manager().restoreDraft();
    expect(ownedHubDesign()).toEqual(A);
  });
});

describe("hubLinkChanged: a Save to rcamhub changes the link, not the document", () => {
  test("rewrites a draft that is already there, so it does not keep the old link", () => {
    const pm = manager();
    const schedule = vi.spyOn(pm, "scheduleAutosave");
    localStorage.setItem("rcam:autosave-draft", JSON.stringify({ name: "x", savedAt: 1 }));
    pm.hubLinkChanged();
    expect(schedule).toHaveBeenCalledTimes(1);
  });

  test("and unsaved work, which has a draft coming", () => {
    const pm = manager();
    const schedule = vi.spyOn(pm, "scheduleAutosave");
    pm.markDirty();
    schedule.mockClear();
    pm.hubLinkChanged();
    expect(schedule).toHaveBeenCalledTimes(1);
  });

  test("but not for a clean document with no draft — that would invent an 'unsaved draft' to restore", () => {
    const pm = manager();
    const schedule = vi.spyOn(pm, "scheduleAutosave");
    pm.hubLinkChanged();
    expect(schedule).not.toHaveBeenCalled();
  });
});
