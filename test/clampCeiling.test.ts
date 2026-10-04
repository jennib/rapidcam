import { beforeEach, describe, expect, test, vi } from "vitest";
import { getClampCeiling, setClampCeiling } from "../src/core/prefs";
import { StorageKeys } from "../src/core/storageKeys";
import { CADDocument } from "../src/model/document";
import { gcodeOptionsFromPrefs } from "../src/ui/camBar/gcodeOptions";

/**
 * The clamp-clearance ceiling, and what "unset" means for it.
 *
 * Unset is the DEFAULT and means the lift is OFF: raising a retract is motion the
 * program would not otherwise contain, and it depends on a machine's Z travel and a
 * tool's length that only the owner knows. So nothing here may ever turn a missing
 * or malformed value into a real one.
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

beforeEach(() => {
  vi.stubGlobal("localStorage", fakeLocalStorage());
});

describe("clamp ceiling preference", () => {
  test("unset by default — no height is invented for the user", () => {
    expect(getClampCeiling()).toBeNull();
  });

  test("round-trips a value", () => {
    setClampCeiling(30);
    expect(getClampCeiling()).toBe(30);
  });

  test("clearing returns it to unset", () => {
    setClampCeiling(30);
    setClampCeiling(null);
    expect(getClampCeiling()).toBeNull();
    expect(localStorage.getItem(StorageKeys.machineClampCeiling)).toBeNull();
  });

  test.each([
    ["zero", 0],
    ["negative", -5],
    ["NaN", Number.NaN],
    ["Infinity", Number.POSITIVE_INFINITY],
    ["absurd (a stray digit or the wrong unit)", 50_000],
  ])("%s is refused, not stored as a real ceiling", (_label, bad) => {
    setClampCeiling(30);
    setClampCeiling(bad);
    // A refused value clears rather than leaving the previous one in place: the
    // owner asked to change it, so keeping the old one would be a silent surprise.
    expect(getClampCeiling()).toBeNull();
    // ...and it is not STORED either. Reading would hide a stored zero (it reads as
    // unset), but a junk value sitting in storage is still a value someone else's
    // code could trip over.
    expect(localStorage.getItem(StorageKeys.machineClampCeiling)).toBeNull();
  });

  test.each([
    ["not a number", "abc"],
    ["zero", "0"],
    ["negative", "-3"],
    ["absurd", "99999"],
    ["empty", ""],
  ])("a corrupt stored value (%s) reads as unset", (_label, raw) => {
    localStorage.setItem(StorageKeys.machineClampCeiling, raw);
    expect(getClampCeiling()).toBeNull();
  });

  test("blocked storage neither throws nor invents a value", () => {
    vi.stubGlobal("localStorage", {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
      removeItem: () => {
        throw new Error("blocked");
      },
    });
    expect(() => setClampCeiling(30)).not.toThrow();
    expect(getClampCeiling()).toBeNull();
  });
});

describe("what reaches the generator", () => {
  test("a mill gets the saved ceiling", () => {
    setClampCeiling(30);
    expect(gcodeOptionsFromPrefs(new CADDocument({ width: 100, height: 100 })).clampCeiling).toBe(
      30,
    );
  });

  test("unset stays unset in the options", () => {
    expect(
      gcodeOptionsFromPrefs(new CADDocument({ width: 100, height: 100 })).clampCeiling,
    ).toBeNull();
  });

  test.each(["laser", "laser-rotary"] as const)("a %s program never gets one", (kind) => {
    setClampCeiling(30);
    const doc = new CADDocument({ width: 100, height: 100 });
    // Positive control first, so the null below is the laser exclusion and not an
    // empty profile.
    expect(gcodeOptionsFromPrefs(doc).clampCeiling).toBe(30);
    doc.machineKind = kind;
    expect(gcodeOptionsFromPrefs(doc).clampCeiling).toBeNull();
  });
});
