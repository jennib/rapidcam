import { beforeEach, describe, expect, test, vi } from "vitest";
import { getMotion, setMotion } from "../src/core/prefs";
import { StorageKeys } from "../src/core/storageKeys";

/**
 * The optional machine speeds, and what "not told" means.
 *
 * Unset is the DEFAULT and must stay fully usable: nothing here may invent a
 * number the owner did not give, because the run-time estimate trusts whatever
 * is stored. Mirrors `machineBed.test.ts`, the precedent this follows.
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

describe("machine motion preference", () => {
  test("unset by default — no speed is invented for the user", () => {
    expect(getMotion()).toBeNull();
  });

  test("round-trips a full set", () => {
    setMotion({ rapidXY: 6000, rapidZ: 1500, accel: 200 });
    expect(getMotion()).toEqual({ rapidXY: 6000, rapidZ: 1500, accel: 200 });
  });

  test("a partial set stays partial — a field not given is not filled in", () => {
    setMotion({ accel: 200 });
    expect(getMotion()).toEqual({ accel: 200 });
    expect(getMotion()).not.toHaveProperty("rapidXY");
  });

  test("clearing returns it to unset", () => {
    setMotion({ accel: 200 });
    setMotion(null);
    expect(getMotion()).toBeNull();
    expect(localStorage.getItem(StorageKeys.machineMotion)).toBeNull();
  });

  test("a set with nothing usable in it clears rather than storing an empty profile", () => {
    setMotion({ accel: 200 });
    setMotion({});
    expect(getMotion()).toBeNull();
  });

  test.each([
    ["zero", { rapidXY: 0 }],
    ["negative", { accel: -5 }],
    ["NaN", { rapidZ: Number.NaN }],
    ["Infinity", { rapidXY: Number.POSITIVE_INFINITY }],
    ["absurd (a stray digit or the wrong unit)", { accel: 1e9 }],
  ])("%s is refused, not stored as a real setting", (_label, bad) => {
    setMotion(bad);
    expect(getMotion()).toBeNull();
  });

  test("one bad field does not take the good ones down with it", () => {
    setMotion({ rapidXY: 6000, rapidZ: -1, accel: Number.NaN });
    expect(getMotion()).toEqual({ rapidXY: 6000 });
  });

  test.each([
    ["not JSON", "not-json"],
    ["a number", "42"],
    ["null", "null"],
    ["an array", "[6000,1500,200]"],
    ["strings, not numbers", '{"rapidXY":"6000","accel":"200"}'],
    ["unknown fields only", '{"speed":6000}'],
  ])("a corrupt stored value (%s) reads as unset, not as junk speeds", (_label, raw) => {
    localStorage.setItem(StorageKeys.machineMotion, raw);
    expect(getMotion()).toBeNull();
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
    expect(() => setMotion({ accel: 200 })).not.toThrow();
    expect(getMotion()).toBeNull();
  });
});
