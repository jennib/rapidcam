/**
 * Where installed plugins are kept: the `plugins` store of the app's IndexedDB
 * database (src/io/idb.ts), keyed by plugin id. The same code serves the
 * website and the desktop app, whose page has its own IndexedDB.
 *
 * Without IndexedDB (a private window, a browser that blocks it) a plugin still
 * installs and works until the page closes; the Plugins dialog says so.
 */

import { idbDelete, idbGet, idbKeys, idbPut, openDb, STORE_PLUGINS } from "../io/idb";
import type { PluginManifest } from "./definition";

/** One installed plugin as stored. The source is the file exactly as installed. */
export interface StoredPlugin {
  manifest: PluginManifest;
  source: string;
  installedAt: number;
  /** The package's README, as plain text (src/plugins/package.ts). */
  readme?: string;
}

export interface PluginStore {
  /** False when nothing survives a reload. */
  persistent(): Promise<boolean>;
  all(): Promise<StoredPlugin[]>;
  put(p: StoredPlugin): Promise<void>;
  remove(id: string): Promise<void>;
}

/** The IndexedDB store, falling back to memory when IndexedDB is unavailable. */
export function indexedDbPluginStore(): PluginStore {
  const memory = new Map<string, StoredPlugin>();
  let db: Promise<IDBDatabase | null> | null = null;
  const open = (): Promise<IDBDatabase | null> => {
    db ??= openDb();
    return db;
  };
  return {
    async persistent() {
      return (await open()) !== null;
    },
    async all() {
      const d = await open();
      if (!d) return [...memory.values()];
      const out: StoredPlugin[] = [];
      for (const key of await idbKeys(d, STORE_PLUGINS)) {
        const p = await idbGet<StoredPlugin>(d, STORE_PLUGINS, key);
        if (p && typeof p.source === "string" && p.manifest) out.push(p);
      }
      return out.sort((a, b) => a.installedAt - b.installedAt);
    },
    async put(p) {
      const d = await open();
      if (!d) {
        memory.set(p.manifest.id, p);
        return;
      }
      await idbPut(d, STORE_PLUGINS, p.manifest.id, p);
    },
    async remove(id) {
      memory.delete(id);
      const d = await open();
      if (d) await idbDelete(d, STORE_PLUGINS, id);
    },
  };
}

/** A store that keeps nothing past the page: tests, and the CLI. */
export function memoryPluginStore(): PluginStore {
  const m = new Map<string, StoredPlugin>();
  return {
    persistent: async () => false,
    all: async () => [...m.values()],
    put: async (p) => {
      m.set(p.manifest.id, p);
    },
    remove: async (id) => {
      m.delete(id);
    },
  };
}
