// @vitest-environment happy-dom
import { afterEach, expect, test, vi } from "vitest";
import { ProjectManager } from "../src/io/projectManager";
import { CADDocument } from "../src/model/document";

/**
 * File System Access grants are per-handle and NOT permanent — they lapse on
 * reload and the user can revoke them from the omnibox. Nothing used to
 * re-check, so `createWritable()` threw, `fileSave` swallowed it and silently
 * fell through to a browser download, and `performAutosave` swallowed it into
 * `console.error`. From the outside that is exactly "save stopped working".
 *
 * The load-bearing behaviours: a lapsed grant is RE-REQUESTED on a user save,
 * and never prompted for from the autosave timer.
 */

function manager(onDirtyChanged: () => void = () => {}) {
  const doc = new CADDocument({ width: 200, height: 200 }, "mm");
  return new ProjectManager(doc, {
    onDocumentChange: () => {},
    onDirtyChanged,
    onSolve: () => {},
    onFitView: () => {},
    onCloseEditors: () => {},
    onDiagnostics: () => {},
  });
}

/** A handle whose grant state we control, recording what was asked of it. */
function handle(state: PermissionState, granted: PermissionState = "granted", name = "x.rcam") {
  const writable = { write: vi.fn(), close: vi.fn() };
  return {
    name,
    queryPermission: vi.fn(async () => state),
    requestPermission: vi.fn(async () => granted),
    createWritable: vi.fn(async () => writable),
    writable,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

test("an already-granted handle is written without re-prompting", async () => {
  const pm = manager();
  const h = handle("granted");
  await pm.writeToHandle(h as never);
  expect(h.requestPermission).not.toHaveBeenCalled();
  expect(h.createWritable).toHaveBeenCalledTimes(1);
});

test("a lapsed grant is re-requested on a user save, then written", async () => {
  const pm = manager();
  const h = handle("prompt", "granted");
  await pm.writeToHandle(h as never, true);
  expect(h.requestPermission).toHaveBeenCalledTimes(1);
  expect(h.createWritable).toHaveBeenCalledTimes(1);
});

test("a refused grant throws instead of silently not saving", async () => {
  const pm = manager();
  const h = handle("prompt", "denied");
  await expect(pm.writeToHandle(h as never, true)).rejects.toThrow(/not granted/i);
  // The critical part: nothing was written, and the caller was told.
  expect(h.createWritable).not.toHaveBeenCalled();
});

test("the autosave path never opens a permission prompt", async () => {
  const pm = manager();
  const h = handle("prompt", "granted");
  await expect(pm.writeToHandle(h as never, false)).rejects.toThrow(/not granted/i);
  expect(h.requestPermission).not.toHaveBeenCalled();
  // Positive control: the same lapsed handle DOES prompt when interactive, so
  // the assertion above is about the flag and not about the handle's state.
  const h2 = handle("prompt", "granted");
  await pm.writeToHandle(h2 as never, true);
  expect(h2.requestPermission).toHaveBeenCalledTimes(1);
});

test("a browser without queryPermission is treated as unrestricted", async () => {
  const pm = manager();
  const h = {
    name: "x.rcam",
    createWritable: vi.fn(async () => ({ write: vi.fn(), close: vi.fn() })),
  };
  await pm.writeToHandle(h as never, false);
  expect(h.createWritable).toHaveBeenCalledTimes(1);
});

/**
 * The second half of the same report, and the one that had no test at all.
 *
 * "I cannot save" the second time did not mean the write failed — it meant a
 * save-in-place is *supposed* to be silent, and the one thing on screen that
 * would have said so, the `●` beside the project name, never cleared. These
 * pin both halves: no picker on a re-save, and the fact announced when it does.
 */

/** Stand in for the browser's file picker, returning `h` when it is opened. */
function stubPicker(h: unknown) {
  const picker = vi.fn(async () => h);
  vi.stubGlobal("showSaveFilePicker", picker);
  return picker;
}

test("saving again writes straight back to the open file, without a picker", async () => {
  const pm = manager();
  const open = handle("granted");
  const picker = stubPicker(handle("granted", "granted", "Other.rcam"));
  pm.currentFileHandle = open as never;

  await pm.fileSave();

  // The reported symptom, stated as the intent it actually is.
  expect(picker).not.toHaveBeenCalled();
  expect(open.createWritable).toHaveBeenCalledTimes(1);
  expect(pm.currentFileHandle).toBe(open);
});

test("a save clears the unsaved marker and tells the chrome it changed", async () => {
  const seen: boolean[] = [];
  // Reads the flag at call time — so it records what a listener would render,
  // not merely that it fired.
  const pm: ProjectManager = manager(() => seen.push(pm.isDirty));
  stubPicker(handle("granted"));

  pm.markDirty();
  expect(seen).toEqual([true]);
  pm.currentFileHandle = handle("granted") as never;

  await pm.fileSave();

  expect(pm.isDirty).toBe(false);
  expect(seen, "the top bar was never told the work is saved").toEqual([true, false]);
});

test("Save As asks where to write even when a file is already open", async () => {
  const pm = manager();
  const open = handle("granted");
  pm.currentFileHandle = open as never;
  const chosen = handle("granted", "granted", "Copy.rcam");
  const picker = stubPicker(chosen);

  await pm.fileSaveAs();

  expect(picker).toHaveBeenCalledTimes(1);
  expect(open.createWritable, "Save As overwrote the open file").not.toHaveBeenCalled();
  expect(chosen.createWritable).toHaveBeenCalledTimes(1);
  // The project follows the new file — the point of Save As.
  expect(pm.currentFileName).toBe("Copy");
  expect(pm.currentFileHandle).toBe(chosen as never);
  // And the name went in BEFORE the write: the .rcam carries the file it is,
  // not the one it was saved from.
  const written = chosen.writable.write.mock.calls[0][0] as unknown as string;
  expect(JSON.parse(written).name).toBe("Copy");
});

test("a cancelled Save As leaves the open file alone", async () => {
  const pm = manager();
  const open = handle("granted");
  pm.currentFileHandle = open as never;
  pm.markDirty();
  vi.stubGlobal(
    "showSaveFilePicker",
    vi.fn(async () => {
      throw new DOMException("The user aborted a request.", "AbortError");
    }),
  );

  await pm.fileSaveAs();

  expect(pm.currentFileHandle).toBe(open);
  expect(open.createWritable).not.toHaveBeenCalled();
  // Nothing was written, so the marker must still say so.
  expect(pm.isDirty).toBe(true);
});

/**
 * A Save As that could not write used to leave the project pointing at the file it had
 * failed to write: the next Save went to that file, under a name the title never showed.
 */
test("a Save As that cannot write leaves the project on the file it was on", async () => {
  const pm = manager();
  const open = handle("granted");
  pm.currentFileHandle = open as never;
  pm.currentFileName = "Original";
  pm.markDirty();
  const picker = stubPicker(handle("prompt", "denied", "Refused.rcam"));

  await pm.fileSaveAs();

  expect(picker).toHaveBeenCalledTimes(1);
  expect(pm.currentFileHandle).toBe(open);
  expect(pm.currentFileName).toBe("Original");
  expect(pm.isDirty).toBe(true);
  // The message still names the file that could not be written.
  expect(document.body.textContent).toContain("Refused");
});
