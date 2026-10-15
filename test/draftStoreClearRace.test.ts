import { IDBFactory } from "fake-indexeddb";
import { beforeEach, expect, test, vi } from "vitest";
import type { RcamFile } from "../src/io/fileio";

/**
 * clearDraft() deletes the IndexedDB record in the background, after its own
 * open resolves. Nothing makes a later save wait for that delete. In the browser,
 * under load, the delete can land AFTER the save's write: the record is gone, the
 * localStorage pointer (written by that save) still says a draft exists, and the
 * welcome screen offers "Restore Unsaved Draft" for a draft that is not there. The
 * restore then does nothing and the user's document is replaced by a blank one.
 *
 * This reproduces that order deterministically: the delete is held back so it runs
 * after a save that followed the clear, the way a slow browser runs it.
 */

vi.mock("../src/io/idb", async (importActual) => {
  const real = await importActual<typeof import("../src/io/idb")>();
  return {
    ...real,
    idbDelete: async (db: IDBDatabase, store: string, key: string) => {
      // A late delete: the browser ran it after a write that was issued later.
      await new Promise((resolve) => setTimeout(resolve, 60));
      return real.idbDelete(db, store, key);
    },
  };
});

function fakeLocalStorage(): Storage {
  const store = new Map<string, string>();
  return {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => {
      store.set(k, v);
    },
    removeItem: (k: string) => {
      store.delete(k);
    },
    clear: () => store.clear(),
    key: () => null,
    length: 0,
  } as unknown as Storage;
}

function doc(name: string): RcamFile {
  return {
    version: 2,
    name,
    displayUnit: "mm",
    canvas: { width: 100, height: 80 },
    entities: [{ id: 1, type: "circle" }],
  } as unknown as RcamFile;
}

beforeEach(() => {
  vi.resetModules();
  vi.stubGlobal("localStorage", fakeLocalStorage());
  vi.stubGlobal("indexedDB", new IDBFactory());
});

test("a save made after a clear survives the clear's late delete", async () => {
  const { saveDraft, clearDraft, loadDraftData } = await import("../src/io/draftStore");
  await saveDraft("old", doc("old"), null);

  // Opening a document drops the draft; the flush that follows saves the new one.
  clearDraft();
  await saveDraft("Keychain Tag", doc("Keychain Tag"), null);

  // Long enough for the held-back delete to run.
  await new Promise((resolve) => setTimeout(resolve, 150));
  expect((await loadDraftData())?.name).toBe("Keychain Tag");
});

test("control: a clear with nothing saved after it leaves no draft behind", async () => {
  const { saveDraft, clearDraft, loadDraftData, getDraftMeta } = await import("../src/io/draftStore");
  await saveDraft("old", doc("old"), null);

  clearDraft();
  await new Promise((resolve) => setTimeout(resolve, 150));
  expect(getDraftMeta()).toBeNull();
  expect(await loadDraftData()).toBeNull();
});
