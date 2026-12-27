// @vitest-environment happy-dom
/**
 * Opening and saving take time, and can fail half way.
 *
 * Every case here ended with work lost and nothing said: a file that could not be read left
 * its shapes mixed into the open project, under that project's name and file; an autosave
 * waiting for permission wrote the project opened meanwhile over the first one's file; and a
 * save marked as saved the changes drawn while it was still writing.
 */
import { IDBFactory } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import * as draftStore from "../src/io/draftStore";
import type { RcamFile } from "../src/io/fileio";
import { forgetHubOrigin, hubOriginRef, rememberHubOrigin } from "../src/io/hubLink";
import { ProjectManager } from "../src/io/projectManager";
import { CADDocument } from "../src/model/document";
import { CircleEntity } from "../src/model/entities";

function manager() {
  const doc = new CADDocument({ width: 200, height: 160 }, "mm");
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

const file = (name: string, over: Record<string, unknown> = {}): RcamFile =>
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

const circle = (id: string, x: number) => ({ id, type: "circle", center: { x, y: 10 }, radius: 3 });

/** A file whose write, or whose permission, waits until the test lets it go. */
function slowHandle(name: string) {
  const written: string[] = [];
  let allow = () => {};
  let finish = () => {};
  const allowed = new Promise<void>((r) => (allow = r));
  const finished = new Promise<void>((r) => (finish = r));
  const handle = {
    name,
    queryPermission: vi.fn(async () => {
      await allowed;
      return "granted" as PermissionState;
    }),
    createWritable: vi.fn(async () => ({
      write: vi.fn(async (text: string) => {
        await finished;
        written.push(text);
      }),
      close: vi.fn(async () => {}),
    })),
  };
  return { handle: handle as never as FileSystemFileHandle, written, allow, finish };
}

const ids = (text: string): string[] =>
  (JSON.parse(text) as { entities: { id: string }[] }).entities.map((e) => e.id);

beforeEach(() => {
  vi.stubGlobal("indexedDB", new IDBFactory());
  // A browser that can write to files; without it Save is a download.
  vi.stubGlobal("showSaveFilePicker", vi.fn());
  localStorage.clear();
  forgetHubOrigin();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

describe("a file that cannot be read", () => {
  /** Throws inside the load, after some of the document has been replaced. */
  const broken = file("broken", {
    displayUnit: "in",
    entities: [circle("bad", 1)],
    groups: 7,
    cutsView: { show: 1 },
  });

  test("leaves the open project as it was: shapes, unit, undo, file and hub link", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { doc, pm } = manager();
    const { handle } = slowHandle("mine.rcam");
    pm.loadDocument(file("mine", { entities: [circle("c1", 50)] }), "mine", handle);
    rememberHubOrigin({ username: "someone", slug: "a-design" });
    pm.pushHistory();
    doc.add(new CircleEntity({ x: 80, y: 80 }, 5, "drawn"));
    doc.emitChange();
    doc.cutsView = { show: 0.35 };
    const before = JSON.stringify(doc.snapshot());

    pm.loadDocument(broken, "broken");

    expect(JSON.stringify(doc.snapshot())).toBe(before);
    expect(doc.displayUnit).toBe("mm");
    expect(doc.cutsView).toEqual({ show: 0.35 });
    expect(pm.currentFileName).toBe("mine");
    expect(pm.currentFileHandle).toBe(handle);
    expect(hubOriginRef()).toBe("someone/a-design");
    pm.undoRedo("undo");
    expect(doc.entities.some((e) => e.id === "drawn"), "undo still goes back").toBe(false);
    expect(doc.entities.some((e) => e.id === "c1")).toBe(true);
  });

  test("control: a good file replaces the project", () => {
    const { doc, pm } = manager();
    pm.loadDocument(file("mine", { entities: [circle("c1", 50)] }), "mine");
    pm.loadDocument(file("next", { entities: [circle("c2", 50)] }), "next");
    expect(doc.entities.map((e) => e.id)).toContain("c2");
    expect(doc.entities.map((e) => e.id)).not.toContain("c1");
    expect(pm.currentFileName).toBe("next");
  });
});

describe("another project opened while the first is being written", () => {
  test("the first one's file gets the first project, however long permission takes", async () => {
    const { pm } = manager();
    const first = slowHandle("first.rcam");
    pm.loadDocument(file("first", { entities: [circle("c1", 50)] }), "first", first.handle);
    const saving = pm.writeToHandle(first.handle, false);
    pm.loadDocument(file("second", { entities: [circle("c2", 50)] }), "second");
    first.allow();
    first.finish();
    await saving;
    expect(first.written).toHaveLength(1);
    expect(ids(first.written[0])).toContain("c1");
    expect(ids(first.written[0])).not.toContain("c2");
  });

  test("its autosave leaves no draft of the first project behind", async () => {
    const { doc, pm } = manager();
    const first = slowHandle("first.rcam");
    pm.loadDocument(file("first", { entities: [circle("c1", 50)] }), "first", first.handle);
    const save = vi.spyOn(draftStore, "saveDraft");
    doc.add(new CircleEntity({ x: 80, y: 80 }, 5, "drawn"));
    doc.emitChange();
    const autosave = (pm as never as { performAutosave(): Promise<void> }).performAutosave();
    pm.loadDocument(file("second"), "second");
    first.allow();
    first.finish();
    await autosave;
    expect(first.written, "the first project's file is still written").toHaveLength(1);
    expect(save).not.toHaveBeenCalled();
  });
});

describe("drawing while a save is still writing", () => {
  test("what was drawn meanwhile is still unsaved", async () => {
    const { doc, pm } = manager();
    const f = slowHandle("mine.rcam");
    pm.loadDocument(file("mine"), "mine", f.handle);
    doc.add(new CircleEntity({ x: 20, y: 20 }, 5, "before"));
    doc.emitChange();
    const saving = pm.fileSave();
    doc.add(new CircleEntity({ x: 80, y: 80 }, 5, "during"));
    doc.emitChange();
    f.allow();
    f.finish();
    await saving;
    expect(ids(f.written[0])).toContain("before");
    expect(ids(f.written[0])).not.toContain("during");
    expect(pm.isDirty).toBe(true);
  });

  test("control: with nothing drawn meanwhile, the project is saved", async () => {
    const { doc, pm } = manager();
    const f = slowHandle("mine.rcam");
    pm.loadDocument(file("mine"), "mine", f.handle);
    doc.add(new CircleEntity({ x: 20, y: 20 }, 5));
    doc.emitChange();
    expect(pm.isDirty).toBe(true);
    f.allow();
    f.finish();
    await pm.fileSave();
    expect(pm.isDirty).toBe(false);
  });

  test("two writes to one file land in the order they were asked for", async () => {
    const { doc, pm } = manager();
    const f = slowHandle("mine.rcam");
    pm.loadDocument(file("mine"), "mine", f.handle);
    const older = pm.writeToHandle(f.handle, false);
    doc.add(new CircleEntity({ x: 20, y: 20 }, 5, "newer"));
    const newer = pm.writeToHandle(f.handle, false);
    f.allow();
    f.finish();
    await Promise.all([older, newer]);
    expect(f.written.map((w) => ids(w).includes("newer"))).toEqual([false, true]);
  });
});
