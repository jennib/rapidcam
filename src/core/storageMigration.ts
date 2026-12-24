/**
 * One-time move of every localStorage key from its `rapidcam*` address to its
 * `rcam:` one, for the rename.
 *
 * ## Why this exists rather than "just rename the constants"
 *
 * A key's value is the address of a real user's data. Renaming
 * `rapidcam-tool-library` to `rcam:tool-library` without moving what lives
 * there does not error — `getItem` returns null and the app cheerfully behaves
 * as though the user had never configured anything. Their tool library, laser
 * recipes, machine profile and post-processor are all still on disk, addressed
 * by a name nothing asks for any more. That is the failure this file prevents.
 *
 * ## What it does NOT do, and why it is still here
 *
 * It does not rescue anyone from the domain move. Browser storage is
 * partitioned by ORIGIN, and the app moved from `rapidcam.app` to
 * `app.rcamhub.com` at the same time as the rename — so on the production
 * origin no visitor has ever had a `rapidcam*` key, and this will never copy
 * anything there. Reaching that data would need a page served from the old
 * origin; that was considered and declined, because almost nobody had
 * configured a machine on it.
 *
 * Saying so plainly matters more than it looks: a reader who believes this
 * rescued existing users would also believe the next origin change is free.
 * It is not.
 *
 * (The app went back to `rapidcam.app` on 2026-09-24, so there it does run on real
 * pre-rename keys: those of whoever used the app before the rename.)
 *
 * It stays because it is cheap and three things still depend on it: a local or
 * self-hosted build carries its keys across in place; `LegacyStorageKeys` is
 * the only written record of the four prefixes the values used to use, and the
 * exact mapping any future handoff would need; and the drift test that pairs
 * it with {@link StorageKeys} is what now enforces "a changed key value needs a
 * migration route in the same commit".
 *
 * ## The rules it follows
 *
 * - **Copy, never move.** The legacy entry is left exactly where it is. If this
 *   deploy is rolled back, the previous build finds its data untouched. The
 *   cost is some dead bytes in a store with a ~5 MB quota; the alternative is a
 *   rollback that lands users on an empty app.
 * - **Never overwrite.** A key already present at its new address wins. Running
 *   twice is a no-op, so this is safe to call unconditionally on every boot,
 *   and a user who has since changed a setting keeps the change rather than
 *   having the stale legacy value stamped back over it.
 * - **Once per key.** Clearing a setting removes its key, and an empty address
 *   looked like one nothing had been copied to yet: start G-code the owner had
 *   deleted came back at the next launch, out of the legacy entry kept above. So
 *   each legacy name is ticked off in `StorageKeys.migratedKeys` when it is dealt with.
 * - **Never throw.** Storage can be disabled or full. A failed migration must
 *   degrade to "this user looks new", which is survivable; an exception during
 *   boot is not.
 *
 * ## The IndexedDB half
 *
 * The autosave draft is split across both stores: a `{ name, savedAt }` pointer
 * in localStorage (read synchronously at first paint, so the welcome screen can
 * offer "Restore draft" without awaiting a DB open) and the actual payload in
 * IndexedDB. Migrating one without the other produces a draft the welcome
 * screen offers and then cannot load. The IndexedDB side is handled in
 * `io/idb.ts` — inside `openDb()` itself, so the copy has completed before any
 * caller receives the handle. See the note there.
 */

import { StorageKeys } from "./storageKeys";

/**
 * Legacy address → current address, for every key that has moved.
 *
 * Written as literals rather than derived from {@link StorageKeys}, because the
 * historical names are *data*: they are what is on real users' disks and cannot
 * be recomputed from anything. The four inconsistent prefixes (`rapidcam_`,
 * `rapidcam-`, `rapidcam:`, `rapidcam.`) and `recents`' odd early `rcam-` are
 * all preserved here exactly as they were shipped.
 *
 * Duplicating the new names here is the drift risk. `storageMigration.test.ts`
 * closes it: every value in `StorageKeys` must appear exactly once as a target.
 */
export const LegacyStorageKeys: ReadonlyArray<readonly [legacy: string, current: string]> = [
  ["rapidcam_analytics_consent", "rcam:analytics-consent"],
  ["rapidcam_analytics_replay_consent", "rcam:analytics-replay-consent"],
  ["rapidcam-tool-library", "rcam:tool-library"],
  ["rapidcam:block-library", "rcam:block-library"],
  ["rapidcam:laser-presets", "rcam:laser-presets"],
  ["rapidcam:machine:postMill", "rcam:machine:post-mill"],
  ["rapidcam:machine:postLaser", "rcam:machine:post-laser"],
  ["rapidcam:machine:hasToolChanger", "rcam:machine:has-tool-changer"],
  ["rapidcam:machine:rotaryAxisWord", "rcam:machine:rotary-axis-word"],
  ["rapidcam:machine:rotaryArcTolerance", "rcam:machine:rotary-arc-tolerance"],
  ["rapidcam:machine:bed", "rcam:machine:bed"],
  ["rapidcam:gcode:customStart", "rcam:gcode:custom-start"],
  ["rapidcam:gcode:customEnd", "rcam:gcode:custom-end"],
  ["rapidcam:gcode:embedThumbnails", "rcam:gcode:embed-thumbnails"],
  ["rapidcam:machine:hasCoolant", "rcam:machine:has-coolant"],
  // Never carried a `rapidcam` prefix — the format was called rcam from the
  // start, and this key was written to match it.
  ["rcam-recents", "rcam:recents"],
  ["rapidcam:autosave-draft", "rcam:autosave-draft"],
  ["rapidcam:toolpath-dialog-position", "rcam:toolpath-dialog-position"],
  ["rapidcam:tool-library-dialog-position", "rcam:tool-library-dialog-position"],
  ["rapidcam:defaultProjectSettings", "rcam:default-project-settings"],
  ["rapidcam:lastMachineKind", "rcam:last-machine-kind"],
  ["rapidcam:sharePromptCounter", "rcam:share-prompt-counter"],
  ["rapidcam:gsender:url", "rcam:gsender:url"],
  // These two used a dotted prefix nothing else used.
  ["rapidcam.ncsenderUrl", "rcam:ncsender:url"],
  ["rapidcam.senderApp", "rcam:sender-app"],
  // Escaped the registry entirely until the rename — it was a bare literal in
  // `stitchDialog.ts`, which is why it kept the `rapidcam:` prefix long after
  // the others were catalogued.
  ["rapidcam:stitch:settings", "rcam:stitch:settings"],
  // Named constants in core/prefs.ts until the setup file needed them, where the
  // guard against literal keys did not see them.
  ["rcam_ruida_homing_corner", "rcam:machine:ruida-homing-corner"],
  ["rcam_ruida_magic_byte", "rcam:machine:ruida-magic-byte"],
];

/**
 * Copy every legacy entry to its current address. Idempotent, non-destructive,
 * and safe to call before anything else reads storage.
 *
 * Returns the number of keys actually copied — 0 for a new user, for a user
 * who has already been migrated, and when storage is unavailable. The count is
 * for tests and the boot log; nothing branches on it.
 */
export function migrateLegacyStorage(storage: Storage = localStorage): number {
  let moved = 0;
  const done = migratedKeys(storage);
  const before = done.size;
  for (const [legacy, current] of LegacyStorageKeys) {
    try {
      if (done.has(legacy)) continue;
      const value = storage.getItem(legacy);
      if (value === null) continue;
      // An existing value at the new address is newer than anything under the
      // legacy name and must not be clobbered.
      if (storage.getItem(current) === null) {
        storage.setItem(current, value);
        moved++;
      }
      done.add(legacy);
    } catch {
      // Quota, private mode, or storage disabled outright. Skip this key and
      // keep going — a partial migration still beats abandoning the rest.
    }
  }
  try {
    if (done.size > before) storage.setItem(StorageKeys.migratedKeys, JSON.stringify([...done]));
  } catch {
    // The next boot looks again, which copies nothing over a value that is there.
  }
  return moved;
}

/** The legacy names already dealt with here. */
function migratedKeys(storage: Storage): Set<string> {
  try {
    const list: unknown = JSON.parse(storage.getItem(StorageKeys.migratedKeys) ?? "[]");
    return new Set(Array.isArray(list) ? list.filter((k): k is string => typeof k === "string") : []);
  } catch {
    return new Set();
  }
}
