import { IDBFactory } from "fake-indexeddb";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { StorageKeys } from "../src/core/storageKeys";
import { LegacyStorageKeys, migrateLegacyStorage } from "../src/core/storageMigration";

/**
 * Drives the rcam rename's storage migration.
 *
 * The rename moved every localStorage key off four inconsistent `rapidcam*`
 * prefixes onto one `rcam:` prefix, and renamed the IndexedDB database. Both
 * are addresses of REAL users' saved data: get one wrong and the app does not
 * error, it just behaves as though that user had never configured anything —
 * no tool library, no laser recipes, no machine profile, no autosave draft.
 * There is no exception to catch and nothing on screen to explain it, so the
 * only place a mistake here can surface is this file.
 */

function fakeLocalStorage(seed: Record<string, string> = {}): Storage {
  const store = new Map<string, string>(Object.entries(seed));
  return {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => {
      store.set(k, v);
    },
    removeItem: (k: string) => {
      store.delete(k);
    },
    clear: () => store.clear(),
    key: (i: number) => [...store.keys()][i] ?? null,
    get length() {
      return store.size;
    },
  } as unknown as Storage;
}

/**
 * Keys created AFTER the one-time rcam rename.
 *
 * The two assertions below were written when `StorageKeys` and
 * `LegacyStorageKeys` were necessarily 1:1 — the rename swept every key that
 * existed, so each one had a pre-rename name. A key introduced since has no
 * such name, and inventing one (`rapidcam:ui-scale`, say) would put a false
 * record in the only written history of what these keys used to be called, and
 * make the migration copy from an address that never held anything.
 *
 * So they are listed here instead, by name, one line each. That keeps the guard
 * doing its real job — a key that DID exist at the rename must keep its route,
 * and no route may point at a key the registry has dropped — while saying out
 * loud which keys post-date it. Adding a line here is a deliberate act a
 * reviewer can see; it is not a way to silence the check.
 */
const POST_RENAME_KEYS = new Set<keyof typeof StorageKeys>([
  // "Did it come out right?": the last export and when to ask about it. New, no predecessor.
  "partQuestion",
  // Tool library: which built-ins were deleted, and whether the one-time
  // T-number backfill has run (cam/toolLibrary.ts). New, no predecessor.
  "toolLibraryRemovedBuiltins",
  // The migration's own note of what it has carried across. New, no predecessor.
  "migratedKeys",
  "toolLibraryNumbersBackfilled",
  // And whether the inch built-ins' feeds were rounded in inches. New, no predecessor.
  "toolLibraryInchFeedsRounded",
  // And whether the built-in end mills were given their flute count. New, no predecessor.
  "toolLibraryFlutesBackfilled",
  // Finger Joint tool: last-used settings (ui/fingerJointPanel.ts). New
  // surface, new key, no predecessor.
  "fingerJointSettings",
  // Interface size (core/uiScale.ts). New surface, new key, no predecessor.
  "uiScale",
  // Where the side panels sit (ui/panelDock.ts). New surface, new key, no predecessor.
  "panelLayout",
  // Folded groups of the Properties panel (ui/propertiesBar/groupFolds.ts). New, no predecessor.
  "propertiesFolds",
  // The cuts under the drawing (ui/cutsView.ts). New surface, new key, no predecessor.
  "cutsView",
  // Where the Insert (generator) dialogs were last dragged (ui/generatorDialog.ts).
  // New with the drag, no predecessor.
  "generatorDialogPosition",
  // Laser: the kerf last typed into an Insert dialog. New surface, new key.
  "laserKerf",
  // Re-nest parts on sheets: last sheet size and options. New surface, new
  // key, no predecessor.
  "nestSettings",
  // Machine Settings: which listed machine filled in the bed (cam/machinePresets.ts).
  // New surface, new key, no predecessor.
  "machinePreset",
  // Machine Settings > Experimental: check cuts against the drawing. New
  // surface, new key, no predecessor; an absent key means off.
  "drawingCheck",
  // Machine Settings: pause at manual tool changes (emit M0). New surface, new
  // key, no predecessor; an absent key means on.
  "pauseManualToolChange",
  // Which toolpath-dialog sections show their advanced rows. New surface (the
  // per-section disclosure), new key, no predecessor.
  "toolpathOpenSections",
  // Direct Web Serial machine connection & touch plate Z-probing settings.
  "serialBaudRate",
  "serialProbeThickness",
  "serialProbeFeed",
  "serialProbeMaxDistance",
  // rcamhub OAuth tokens (io/hubAuth.ts). New with token sign-in; the cookie it
  // replaces was never in localStorage.
  "hubAuth",
  // Safety notice and disclaimer acceptance (core/disclaimer.ts). New with the
  // notice; nothing recorded an acceptance before it.
  "disclaimerAccepted",
  // Desktop update notice (io/updateCheck.ts): last check + dismissed version.
  // New with the notice; nothing checked for updates before it.
  "updateCheck",
  // Language / locale preference (i18n): "auto" | "en" | "es" | "fr" | "de" | "zh-CN".
  "locale",
  // Machine speeds for the run-time estimate (core/prefs.ts getMotion). New
  // with the estimate learning how the machine moves; nothing stored them before.
  "machineMotion",
  // Highest safe retract for the clamp-clearance lift (core/prefs.ts getClampCeiling).
  // New with that feature; nothing stored it before.
  "machineClampCeiling",
  // Where zero starts on a new drawing (core/prefs.ts getDefaultOrigin). New; before it,
  // New Project kept one inside defaultProjectSettings, which is still read.
  "machineDefaultOrigin",
  // The tufting gun's settings (core/prefs.ts getTuftMachine). New with the
  // tufting machine type; nothing stored them before.
  "machineTufting",
  // Plugin update check (plugins/updates.ts): last check + what it found. New
  // with plugin updates; nothing checked plugins before it.
  "pluginUpdateCheck",
  // Plugin selection commands (ui/pluginCommandDialog.ts): who agreed to which
  // command, and its last values. New with plugin API 4.
  "pluginCommandConsent",
  "pluginCommandParams",
]);

describe("the migration table covers the registry", () => {
  /**
   * The drift guard. `LegacyStorageKeys` restates every new key name, because
   * the old names are data that cannot be derived from anything. That
   * duplication is the failure mode this repo sees most, so it is pinned rather
   * than trusted: add a key to the registry without a migration route, or
   * mistype one here, and this reddens.
   */
  test("every StorageKeys value is the target of exactly one legacy pair", () => {
    const targets = LegacyStorageKeys.map(([, current]) => current);
    for (const [name, value] of Object.entries(StorageKeys)) {
      if (POST_RENAME_KEYS.has(name as keyof typeof StorageKeys)) {
        // No predecessor to migrate from — but it must still not have one,
        // or the list above is hiding a route that does exist.
        expect(
          targets.filter((t) => t === value),
          `StorageKeys.${name} is listed as post-rename but has a migration route`,
        ).toHaveLength(0);
        continue;
      }
      const hits = targets.filter((t) => t === value);
      expect(hits, `StorageKeys.${name} (${value}) has no migration route`).toHaveLength(1);
    }
  });

  test("no legacy pair points at a key the registry no longer has", () => {
    const known = new Set<string>(Object.values(StorageKeys));
    for (const [legacy, current] of LegacyStorageKeys) {
      expect(known.has(current), `${legacy} migrates to ${current}, not a StorageKey`).toBe(true);
    }
  });

  test("no two legacy keys collide on one destination, and none is its own source", () => {
    const seen = new Set<string>();
    for (const [legacy, current] of LegacyStorageKeys) {
      expect(seen.has(legacy), `${legacy} appears twice as a source`).toBe(false);
      seen.add(legacy);
      // A pair that moves a key onto itself is a typo that would silently do
      // nothing; every real pair renames.
      expect(legacy).not.toBe(current);
    }
  });

  test("every current key uses the single rcam: prefix the rename standardised on", () => {
    for (const [name, value] of Object.entries(StorageKeys)) {
      expect(value, `StorageKeys.${name}`).toMatch(/^rcam:/);
    }
  });

  /**
   * Positive control for the three assertions above. They are all shaped
   * "nothing is wrong", which is exactly the shape that passes when the thing
   * being checked is empty or misspelled — so prove the table is non-empty and
   * really does hold the historical names, not a set of new-name pairs.
   */
  test("the table is populated and really does carry the pre-rename names", () => {
    // Every key that existed at the rename, and only those.
    expect(LegacyStorageKeys.length).toBe(Object.keys(StorageKeys).length - POST_RENAME_KEYS.size);
    // And the exemption list is not quietly growing to cover a real key: every
    // name in it must actually be in the registry.
    for (const name of POST_RENAME_KEYS) {
      expect(
        StorageKeys[name],
        `POST_RENAME_KEYS names "${name}", which is not a StorageKey`,
      ).toBeTruthy();
    }
    const sources = LegacyStorageKeys.map(([legacy]) => legacy);
    expect(sources).toContain("rapidcam_analytics_consent");
    expect(sources).toContain("rapidcam-tool-library");
    expect(sources).toContain("rapidcam.senderApp");
    expect(sources).toContain("rcam-recents");
  });
});

describe("migrateLegacyStorage", () => {
  test("moves a real machine profile across, value intact", () => {
    const s = fakeLocalStorage({
      "rapidcam:machine:postMill": "grbl",
      "rapidcam:machine:bed": "1200x1200",
      "rapidcam-tool-library": '[{"id":"t1","diameter":6}]',
    });
    expect(migrateLegacyStorage(s)).toBe(3);
    expect(s.getItem(StorageKeys.postMill)).toBe("grbl");
    expect(s.getItem(StorageKeys.machineBed)).toBe("1200x1200");
    expect(s.getItem(StorageKeys.toolLibrary)).toBe('[{"id":"t1","diameter":6}]');
  });

  test("copies rather than moves, so a rollback still finds the old data", () => {
    const s = fakeLocalStorage({ "rapidcam:laser-presets": '{"ply":{"power":80}}' });
    migrateLegacyStorage(s);
    expect(s.getItem("rapidcam:laser-presets")).toBe('{"ply":{"power":80}}');
  });

  test("never overwrites a value already at the new address", () => {
    const s = fakeLocalStorage({
      "rapidcam:machine:bed": "300x300",
      [StorageKeys.machineBed]: "1200x1200",
    });
    expect(migrateLegacyStorage(s)).toBe(0);
    expect(s.getItem(StorageKeys.machineBed)).toBe("1200x1200");
  });

  test("is idempotent — a second run moves nothing and changes nothing", () => {
    const s = fakeLocalStorage({ "rapidcam:machine:bed": "600x400" });
    expect(migrateLegacyStorage(s)).toBe(1);
    expect(migrateLegacyStorage(s)).toBe(0);
    expect(s.getItem(StorageKeys.machineBed)).toBe("600x400");
  });

  test("a user who changed a setting after migrating keeps the change", () => {
    const s = fakeLocalStorage({ "rapidcam:machine:bed": "300x300" });
    migrateLegacyStorage(s);
    s.setItem(StorageKeys.machineBed, "1200x1200");
    // A later boot must not stamp the stale legacy value back over it.
    migrateLegacyStorage(s);
    expect(s.getItem(StorageKeys.machineBed)).toBe("1200x1200");
  });

  test("a setting cleared after migrating stays cleared", () => {
    const s = fakeLocalStorage({ "rapidcam:gcode:customStart": "M8", "rapidcam:machine:bed": "300x300" });
    migrateLegacyStorage(s);
    expect(s.getItem(StorageKeys.gcodeCustomStart), "control: it was carried across").toBe("M8");
    // Clearing a setting REMOVES its key (core/prefs.ts), which must not read as "never migrated".
    s.removeItem(StorageKeys.gcodeCustomStart);
    migrateLegacyStorage(s);
    expect(s.getItem(StorageKeys.gcodeCustomStart)).toBeNull();
    expect(s.getItem(StorageKeys.machineBed)).toBe("300x300");
  });

  test("a value already changed at the new address, then cleared, stays cleared too", () => {
    const s = fakeLocalStorage({ "rapidcam:machine:bed": "300x300", [StorageKeys.machineBed]: "600x400" });
    migrateLegacyStorage(s);
    s.removeItem(StorageKeys.machineBed);
    migrateLegacyStorage(s);
    expect(s.getItem(StorageKeys.machineBed)).toBeNull();
  });

  test("an old key that joins the table later is still carried across", () => {
    const s = fakeLocalStorage({ "rapidcam:machine:bed": "300x300" });
    migrateLegacyStorage(s);
    s.setItem("rcam_ruida_homing_corner", "top-left");
    expect(migrateLegacyStorage(s)).toBe(1);
    expect(s.getItem(StorageKeys.ruidaHomingCorner)).toBe("top-left");
  });

  test("a brand-new user migrates nothing and gets no spurious keys", () => {
    const s = fakeLocalStorage();
    expect(migrateLegacyStorage(s)).toBe(0);
    expect(s.length).toBe(0);
  });

  /**
   * A denied analytics consent that fails to migrate does not read as "denied"
   * — it reads as "never asked", which re-opens a question the user already
   * answered no to. That is the one migrated key where a miss is a privacy
   * regression rather than an inconvenience, so it gets its own test.
   */
  test("a DENIED analytics consent survives, rather than reverting to never-asked", () => {
    const s = fakeLocalStorage({ rapidcam_analytics_consent: "denied" });
    migrateLegacyStorage(s);
    expect(s.getItem(StorageKeys.analyticsConsent)).toBe("denied");
  });

  test("does not throw when storage rejects a write, and still migrates the rest", () => {
    const s = fakeLocalStorage({
      "rapidcam:machine:bed": "600x400",
      "rapidcam:machine:postMill": "grbl",
    });
    const real = s.setItem.bind(s);
    let thrown = false;
    s.setItem = (k: string, v: string) => {
      if (!thrown) {
        thrown = true;
        throw new DOMException("QuotaExceededError");
      }
      real(k, v);
    };
    expect(() => migrateLegacyStorage(s)).not.toThrow();
    expect(thrown).toBe(true);
    // Which of the two throws depends on table order, so assert the property
    // that matters rather than a specific key: one write failed, and the loop
    // carried on to complete the other instead of abandoning the rest.
    const landed = [StorageKeys.postMill, StorageKeys.machineBed].filter(
      (k) => s.getItem(k) !== null,
    );
    expect(landed).toHaveLength(1);
  });
});

describe("the IndexedDB half", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.stubGlobal("indexedDB", new IDBFactory());
  });

  /** Seed a pre-rename `rapidcam` database with the two stores and some rows. */
  function seedLegacyDb(rows: Record<string, Record<string, unknown>>): Promise<void> {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open("rapidcam", 2);
      req.onupgradeneeded = () => {
        req.result.createObjectStore("drafts");
        req.result.createObjectStore("recents");
      };
      req.onerror = () => reject(req.error);
      req.onsuccess = () => {
        const db = req.result;
        const tx = db.transaction(["drafts", "recents"], "readwrite");
        for (const [store, entries] of Object.entries(rows)) {
          for (const [k, v] of Object.entries(entries)) tx.objectStore(store).put(v, k);
        }
        tx.oncomplete = () => {
          db.close();
          resolve();
        };
        tx.onerror = () => reject(tx.error);
      };
    });
  }

  test("the first open of rcam carries the legacy drafts and recents across", async () => {
    await seedLegacyDb({
      drafts: { current: { name: "widget", data: { entities: [1, 2, 3] } } },
      recents: { "a.rcam": { name: "a.rcam" }, "b.rcam": { name: "b.rcam" } },
    });
    const { openDb, idbGet, idbKeys, STORE_DRAFTS, STORE_RECENTS } = await import("../src/io/idb");
    const db = await openDb();
    expect(db).not.toBeNull();
    const draft = await idbGet<{ name: string }>(db!, STORE_DRAFTS, "current");
    expect(draft?.name).toBe("widget");
    expect((await idbKeys(db!, STORE_RECENTS)).sort()).toEqual(["a.rcam", "b.rcam"]);
  });

  test("the legacy database is left intact, so a rollback still has its cache", async () => {
    await seedLegacyDb({ drafts: { current: { name: "widget" } }, recents: {} });
    const { openDb } = await import("../src/io/idb");
    await openDb();
    const still = await new Promise<unknown>((resolve) => {
      const req = indexedDB.open("rapidcam");
      req.onsuccess = () => {
        const tx = req.result.transaction("drafts", "readonly");
        const g = tx.objectStore("drafts").get("current");
        g.onsuccess = () => {
          req.result.close();
          resolve(g.result);
        };
      };
    });
    expect((still as { name: string }).name).toBe("widget");
  });

  test("a second open does not re-copy over what the user has since changed", async () => {
    await seedLegacyDb({ drafts: { current: { name: "old" } }, recents: {} });
    const { openDb, idbPut, idbGet, STORE_DRAFTS } = await import("../src/io/idb");
    const first = await openDb();
    await idbPut(first!, STORE_DRAFTS, "current", { name: "new" });
    first!.close();
    const second = await openDb();
    const draft = await idbGet<{ name: string }>(second!, STORE_DRAFTS, "current");
    expect(draft?.name).toBe("new");
  });

  test("a brand-new user opens cleanly and is left no empty legacy database", async () => {
    const { openDb, idbKeys, STORE_DRAFTS } = await import("../src/io/idb");
    const db = await openDb();
    expect(db).not.toBeNull();
    expect(await idbKeys(db!, STORE_DRAFTS)).toEqual([]);
    const names = (await indexedDB.databases()).map((d) => d.name);
    expect(names).not.toContain("rapidcam");
  });
});
