/**
 * Shared IndexedDB plumbing for the local document caches (autosave draft,
 * recents).
 *
 * ONE database, ONE version, opened from ONE place. Two modules opening the same
 * database name at different versions deadlock each other: the higher-version
 * open blocks until every lower-version connection closes, and a lower-version
 * open fails outright once the upgrade has landed. So adding a store means
 * bumping `DB_VERSION` here and creating it in `onupgradeneeded` alongside the
 * existing ones — never calling `indexedDB.open("rcam")` anywhere else.
 *
 * Every helper degrades rather than throws: `openDb()` resolves null when
 * IndexedDB is unavailable (private mode, disabled, blocked) and each caller
 * falls back to its localStorage path. These are caches — a failure here must
 * never break a save or an open.
 */

const DB_NAME = "rcam";
/**
 * The pre-rename database name. Its contents are copied into {@link DB_NAME}
 * the first time the new database is created — see {@link migrateLegacyDb}.
 */
const LEGACY_DB_NAME = "rapidcam";
/**
 * v1 — `drafts` (autosave).
 * v2 — `recents`, added so a recent keeps its embedded fonts and images. The
 *      localStorage copy has to strip them to fit the ~5 MB origin quota, which
 *      is what made an image-bearing design come back from Recents with its
 *      picture gone.
 * v3 — `plugins`, the installed plugins (src/plugins/store.ts). Unlike the other
 *      two this is not a cache: it is the only copy of what the user installed.
 */
const DB_VERSION = 3;

export const STORE_DRAFTS = "drafts";
export const STORE_RECENTS = "recents";
export const STORE_PLUGINS = "plugins";

/** Resolves to the open DB, or null when IndexedDB is unavailable/blocked. */
export function openDb(): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    if (typeof indexedDB === "undefined") {
      resolve(null);
      return;
    }
    let req: IDBOpenDBRequest;
    try {
      req = indexedDB.open(DB_NAME, DB_VERSION);
    } catch {
      resolve(null);
      return;
    }
    /**
     * True when this open CREATED the database rather than opening or upgrading
     * an existing one — the only moment the legacy database is worth reading.
     * After it, `rcam` is the sole source of truth and `rapidcam` is history.
     */
    let created = false;
    req.onupgradeneeded = (e) => {
      created = e.oldVersion === 0;
      const db = req.result;
      // Guarded individually so this handles a fresh install (creates all) and
      // each upgrade (creates only what that version added).
      if (!db.objectStoreNames.contains(STORE_DRAFTS)) db.createObjectStore(STORE_DRAFTS);
      if (!db.objectStoreNames.contains(STORE_RECENTS)) db.createObjectStore(STORE_RECENTS);
      if (!db.objectStoreNames.contains(STORE_PLUGINS)) db.createObjectStore(STORE_PLUGINS);
    };
    req.onsuccess = () => {
      const db = req.result;
      if (!created) {
        resolve(db);
        return;
      }
      // Migrate BEFORE resolving. Every caller reaches the database through this
      // one function, so awaiting the copy here is what makes "the draft pointer
      // in localStorage and the draft payload in IndexedDB moved together" true
      // for every reader, with no ordering rule for callers to remember.
      migrateLegacyDb(db).then(
        () => resolve(db),
        // A failed copy is a lost cache, not a lost file. The user sees an app
        // with no autosave draft and no recents, which is survivable; a rejected
        // promise during boot is not.
        () => resolve(db),
      );
    };
    // Blocked (e.g. private mode) or errored — degrade to the localStorage path.
    req.onerror = () => resolve(null);
    req.onblocked = () => resolve(null);
  });
}

/**
 * Copy the drafts and recents out of the pre-rename database, once.
 *
 * Called only when {@link openDb} has just created `rcam`. Like the
 * localStorage migration this COPIES: the legacy database is left intact so a
 * rollback to a pre-rename build still finds its cache. It is never deleted for
 * having data in it — only when opening proves it never existed.
 *
 * Opening the legacy database without a version number is deliberate: it means
 * "whatever version is there" and so cannot trigger an upgrade. The catch is
 * that this CREATES an empty one when there is nothing to migrate (the API has
 * no way to ask "does this exist?" that is available everywhere), which is why
 * a store-less result is deleted again rather than left as litter.
 */
function migrateLegacyDb(target: IDBDatabase): Promise<void> {
  return new Promise((resolve) => {
    let req: IDBOpenDBRequest;
    try {
      req = indexedDB.open(LEGACY_DB_NAME);
    } catch {
      resolve();
      return;
    }
    req.onerror = () => resolve();
    req.onblocked = () => resolve();
    req.onsuccess = async () => {
      const legacy = req.result;
      try {
        const stores = [STORE_DRAFTS, STORE_RECENTS].filter((s) =>
          legacy.objectStoreNames.contains(s),
        );
        if (stores.length === 0) {
          // Nothing was ever here — this open created it. Undo that, and AWAIT
          // the delete: `deleteDatabase` returns a request, so resolving on the
          // call rather than its completion leaves the empty database visible
          // to whatever looks next.
          legacy.close();
          await new Promise<void>((done) => {
            const del = indexedDB.deleteDatabase(LEGACY_DB_NAME);
            del.onsuccess = () => done();
            del.onerror = () => done();
            del.onblocked = () => done();
          });
          resolve();
          return;
        }
        for (const store of stores) {
          for (const key of await idbKeys(legacy, store)) {
            const value = await idbGet<unknown>(legacy, store, key);
            if (value !== null) await idbPut(target, store, key, value);
          }
        }
      } catch {
        /* partial copy — see the caller's note on why this is non-fatal */
      }
      legacy.close();
      resolve();
    };
  });
}

export function idbPut(db: IDBDatabase, store: string, key: string, value: unknown): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, "readwrite");
    tx.objectStore(store).put(value, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

/*
 * Every transaction helper in this file settles on every path, so none can hang. A
 * closed connection makes `transaction()` throw InvalidStateError, which the Promise
 * executor turns into a rejection. An aborted transaction rejects through `onabort`,
 * so a read whose request never reports an error cannot stay pending.
 *
 * What a closed database means is decided per helper. put, get and keys reject, so
 * a caller can tell "not stored" from "stored and read back". delete is best-effort
 * and resolves: there is nothing to remove through a connection that cannot run it.
 */

export function idbGet<T>(db: IDBDatabase, store: string, key: string): Promise<T | null> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, "readonly");
    const req = tx.objectStore(store).get(key);
    req.onsuccess = () => resolve((req.result as T | undefined) ?? null);
    req.onerror = () => reject(req.error);
    tx.onabort = () => reject(tx.error);
  });
}

/**
 * Best-effort delete: a failed delete is not worth surfacing to the user, so every
 * outcome resolves, including the throw from `transaction()` on a closed connection.
 * The row is left in place, and a later write or prune replaces or removes it.
 */
export function idbDelete(db: IDBDatabase, store: string, key: string): Promise<void> {
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(store, "readwrite");
      tx.objectStore(store).delete(key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
}

/**
 * Every key in a store — used to prune payloads whose owner has aged out. Rejects
 * on failure rather than returning []: an empty list reads as "nothing to prune", and
 * a caller could not tell a failed listing from an empty store. Both callers catch.
 */
export function idbKeys(db: IDBDatabase, store: string): Promise<string[]> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, "readonly");
    const req = tx.objectStore(store).getAllKeys();
    req.onsuccess = () => resolve((req.result as IDBValidKey[]).map(String));
    req.onerror = () => reject(req.error);
    tx.onabort = () => reject(tx.error);
  });
}
