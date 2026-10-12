import { IDBFactory } from "fake-indexeddb";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { RcamFile } from "../src/io/fileio";
import type { OwnedHubDesign } from "../src/io/rcamhub";

/**
 * The link between an autosave draft and the rcamhub design it IS.
 *
 * What is pinned is the failure to avoid: a link that outlives, or is paired with,
 * the wrong document — because Save then offers to write that document over a
 * design it has nothing to do with. So the link lives IN the draft's record (one
 * write, never two that could disagree), a write that names no link means "none",
 * and anything read back that is not a whole, well-formed link for THIS hub is no
 * link at all (null: the next Save is a visible duplicate, not a silent overwrite).
 *
 * Both storage paths are covered: IndexedDB, and the localStorage fallback.
 */

function fakeLocalStorage(): Storage {
  const store = new Map<string, string>();
  return {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
    clear: () => store.clear(),
    key: () => null,
    length: 0,
  } as unknown as Storage;
}

const POINTER_KEY = "rcam:autosave-draft";
const HUB = "https://hub.example";

const file = (name = "widget") =>
  ({ version: 3, name, displayUnit: "mm", canvas: { width: 100, height: 80 }, entities: [] }) as unknown as RcamFile;

const link: OwnedHubDesign = {
  username: "jenni",
  slug: "bracket",
  title: "Bracket",
  status: "published",
  version: 3,
};

/** A fresh copy of the modules, talking to the hub at `origin`. */
async function modules(origin = HUB) {
  vi.resetModules();
  vi.doMock("../src/io/rcamhub", async (importOriginal) => ({
    ...(await importOriginal<typeof import("../src/io/rcamhub")>()),
    hubOrigin: () => origin,
  }));
  return import("../src/io/draftStore");
}

for (const [mode, useIndexedDb] of [
  ["IndexedDB", true],
  ["localStorage fallback", false],
] as const) {
  describe(`draft link (${mode})`, () => {
    beforeEach(() => {
      vi.stubGlobal("localStorage", fakeLocalStorage());
      vi.stubGlobal("indexedDB", useIndexedDb ? new IDBFactory() : undefined);
    });

    test("is stored with the document and comes back with it", async () => {
      const { saveDraft, loadDraft } = await modules();
      await saveDraft("widget", file(), link);
      const draft = await loadDraft();
      expect(draft?.data.name).toBe("widget");
      expect(draft?.hubLink).toEqual(link);
    });

    test("a write that names no link REPLACES an earlier one — null means none", async () => {
      const { saveDraft, loadDraft } = await modules();
      await saveDraft("widget", file(), link);
      await saveDraft("widget", file(), null);
      // The guard. If a write could leave the last link standing, a document that
      // is no longer that design would still offer to be saved over it.
      expect((await loadDraft())?.hubLink).toBeNull();
    });

    test("a link written against a DIFFERENT hub is ignored (a local dev hub, then the real one)", async () => {
      const first = await modules("http://127.0.0.1:3000");
      await first.saveDraft("widget", file(), link);
      const second = await modules(HUB);
      const draft = await second.loadDraft();
      expect(draft?.data.name, "the document itself is still restored").toBe("widget");
      expect(draft?.hubLink).toBeNull();
    });

    test("the same hub still reads it (control for the case above)", async () => {
      const a = await modules(HUB);
      await a.saveDraft("widget", file(), link);
      const b = await modules(HUB);
      expect((await b.loadDraft())?.hubLink).toEqual(link);
    });
  });
}

describe("what is read back must be a whole link", () => {
  beforeEach(() => {
    vi.stubGlobal("localStorage", fakeLocalStorage());
    vi.stubGlobal("indexedDB", undefined);
  });

  const withStored = async (hubLink: unknown) => {
    const { loadDraft } = await modules();
    localStorage.setItem(
      POINTER_KEY,
      JSON.stringify({ name: "widget", savedAt: Date.now(), data: file(), hubLink }),
    );
    return (await loadDraft())?.hubLink;
  };
  const good = { ...link, hub: HUB };

  test("a well-formed link for this hub is read (positive control)", async () => {
    expect(await withStored(good)).toEqual(link);
  });

  test("anything short of that is no link — and the document still restores", async () => {
    const bad: [string, unknown][] = [
      ["missing", undefined],
      ["not an object", "jenni/bracket"],
      ["an array", [good]],
      ["no hub stamp", { ...link }],
      ["another hub", { ...good, hub: "https://elsewhere.example" }],
      ["version 0", { ...good, version: 0 }],
      ["a negative version", { ...good, version: -3 }],
      ["a fractional version", { ...good, version: 1.5 }],
      ["a string version", { ...good, version: "3" }],
      ["NaN as a version", { ...good, version: Number.NaN }],
      ["no slug", { ...good, slug: undefined }],
      ["an empty slug", { ...good, slug: "" }],
      ["a slug that climbs out", { ...good, slug: "../admin" }],
      ["a slash in the username", { ...good, username: "jenni/evil" }],
      ["a username the hub would normalise (case)", { ...good, username: "Jenni" }],
      ["a slug the hub would normalise (case)", { ...good, slug: "Bracket" }],
      ["a number as the username", { ...good, username: 7 }],
    ];
    for (const [why, value] of bad) {
      expect(await withStored(value), why).toBeNull();
    }
  });

  test("a draft written before links existed has no field, and reads as none", async () => {
    const { loadDraft } = await modules();
    localStorage.setItem(
      POINTER_KEY,
      JSON.stringify({ name: "old", savedAt: 1, data: file("old") }),
    );
    const draft = await loadDraft();
    expect(draft?.data.name).toBe("old");
    expect(draft?.hubLink).toBeNull();
  });

  test("descriptive fields get safe values instead of failing the whole link", async () => {
    const odd = await withStored({ ...good, title: 42, status: "somethingelse" });
    expect(odd).toEqual({ ...link, title: "bracket", status: "draft" });
  });
});
