/**
 * Installed plugins: installing, removing, loading them at start-up, and
 * running their generators.
 *
 * Installing never trusts the file. It is loaded in the sandbox, its manifest
 * is checked here ({@link checkManifest}), and every generator is run once with
 * its defaults, so a plugin that cannot draw its own default part is refused at
 * install with the plugin's message, not discovered later in the Insert menu.
 *
 * Start-up does NOT start the sandbox: the stored manifest is enough to list a
 * plugin's generators in the Insert menu. A plugin's worker starts the first
 * time one of its generators is used.
 *
 * Plugins come from a file the user picks, the curated list, or a newer release
 * of a plugin already installed (src/plugins/updates.ts) — each only on the
 * user's click — and from nowhere else: never from a `.rcam` file, a share link
 * or rcamhub. A design that used a plugin keeps all its geometry where the
 * plugin is missing (see generators `findGenerator`).
 */

import { registerPluginGenerator, unregisterPluginGenerator } from "../generators/index";
import { NO_STOCK, type SketchInputs } from "../generators/sketch";
import type { RunResult } from "./calls";
import { checkManifest, type PluginManifest } from "./definition";
import { PluginGenerator } from "./pluginGenerator";
import type { PluginStore, StoredPlugin } from "./store";

/** What the manager needs from a sandbox. {@link SandboxHost} in the app; a Node vm in tests. */
export interface PluginSandbox {
  /** Start `source` in `slot`; resolves with what it passed to definePlugin, unchecked. */
  load(slot: string, source: string): Promise<unknown>;
  /** Run one generator. Resolves `{ ok: false }` on any failure, never rejects. */
  run(slot: string, generatorId: string, input: SketchInputs): Promise<RunResult>;
  has(slot: string): boolean;
  kill(slot: string): void;
}

/** A plugin file was refused. The message says why, in terms the author can act on. */
export class PluginInstallError extends Error {}

/** Largest plugin file accepted. A generator is code, not data; 1 MB is generous. */
export const MAX_PLUGIN_BYTES = 1_000_000;

const INSPECT_SLOT = "inspect";
const slotFor = (pluginId: string): string => `plugin:${pluginId}`;

export class PluginManager {
  private readonly installed = new Map<string, StoredPlugin>();
  private readonly generators = new Map<string, PluginGenerator[]>();
  private readonly listeners = new Set<() => void>();
  private started: Promise<void> | null = null;

  constructor(
    private readonly store: PluginStore,
    private readonly sandbox: () => PluginSandbox,
  ) {}

  /** Register every stored plugin's generators. Safe to call more than once. */
  start(): Promise<void> {
    this.started ??= (async () => {
      let stored: StoredPlugin[] = [];
      try {
        stored = await this.store.all();
      } catch {
        // An unreadable store leaves the app without plugins, not without a page.
      }
      for (const p of stored) {
        try {
          this.register({ ...p, manifest: checkManifest(p.manifest) });
        } catch {
          // A stored record that no longer checks (edited by hand, written by a
          // future version) is skipped; the Plugins dialog lists what loaded.
        }
      }
      this.changed();
    })();
    return this.started;
  }

  /** Installed plugins, oldest first. */
  list(): StoredPlugin[] {
    return [...this.installed.values()];
  }

  /** False when installed plugins will not survive a reload (no IndexedDB). */
  persistent(): Promise<boolean> {
    return this.store.persistent();
  }

  onChange(cb: () => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  /**
   * Load `source` in the sandbox and check it, without installing anything.
   * Resolves with its manifest; rejects with {@link PluginInstallError}.
   */
  async inspect(source: string): Promise<PluginManifest> {
    if (new Blob([source]).size > MAX_PLUGIN_BYTES) {
      throw new PluginInstallError(`the file is larger than ${MAX_PLUGIN_BYTES / 1_000_000} MB`);
    }
    const sb = this.sandbox();
    try {
      let manifest: PluginManifest;
      try {
        manifest = checkManifest(await sb.load(INSPECT_SLOT, source));
      } catch (e) {
        throw new PluginInstallError((e as Error).message);
      }
      for (const g of manifest.generators) {
        const r = await sb.run(INSPECT_SLOT, g.id, {
          params: {},
          stock: NO_STOCK,
          displayUnit: "mm",
        });
        if (!r.ok)
          throw new PluginInstallError(
            `"${g.name}" failed with its default settings: ${r.message}`,
          );
      }
      return manifest;
    } finally {
      sb.kill(INSPECT_SLOT);
    }
  }

  /**
   * Check and install `source`, replacing an installed plugin with the same id.
   * `expect` refuses a file that is not the plugin it was fetched as: an update
   * or a listed plugin must carry the id and version it was offered under.
   */
  async install(
    source: string,
    extras: { readme?: string; expect?: { id: string; version: string } } = {},
  ): Promise<PluginManifest> {
    const manifest = await this.inspect(source);
    const want = extras.expect;
    if (want && (manifest.id !== want.id || manifest.version !== want.version)) {
      throw new PluginInstallError(
        `the file is ${manifest.id} ${manifest.version}, not ${want.id} ${want.version} as offered`,
      );
    }
    const record: StoredPlugin = { manifest, source, installedAt: Date.now() };
    if (extras.readme) record.readme = extras.readme;
    const prev = this.installed.get(manifest.id);
    if (prev) record.installedAt = prev.installedAt;
    await this.store.put(record);
    this.unregister(manifest.id);
    this.register(record);
    this.changed();
    return manifest;
  }

  async uninstall(pluginId: string): Promise<void> {
    await this.store.remove(pluginId);
    this.unregister(pluginId);
    this.changed();
  }

  private register(p: StoredPlugin): void {
    const id = p.manifest.id;
    this.installed.set(id, p);
    const gens = p.manifest.generators.map(
      (meta) =>
        new PluginGenerator(id, meta.id, meta, (genId, inputs) => this.run(id, genId, inputs)),
    );
    this.generators.set(id, gens);
    for (const g of gens) registerPluginGenerator(g);
  }

  private unregister(pluginId: string): void {
    for (const g of this.generators.get(pluginId) ?? []) {
      g.forget();
      unregisterPluginGenerator(g.id);
    }
    this.generators.delete(pluginId);
    this.installed.delete(pluginId);
    const sb = this.sandboxIfStarted;
    sb?.kill(slotFor(pluginId));
  }

  private sandboxIfStarted: PluginSandbox | null = null;
  /** One load per plugin at a time: two first runs must not each start a worker. */
  private readonly loading = new Map<string, Promise<string | null>>();

  /** Ensure the plugin's worker is up; resolves null when ready, else the reason. */
  private ensureLoaded(sb: PluginSandbox, p: StoredPlugin): Promise<string | null> {
    const id = p.manifest.id;
    const slot = slotFor(id);
    if (sb.has(slot) && !this.loading.has(id)) return Promise.resolve(null);
    let pending = this.loading.get(id);
    if (!pending) {
      pending = sb
        .load(slot, p.source)
        .then(
          (raw) => (checkManifest(raw).id === id ? null : "the plugin's file changed its id"),
          (e: unknown) => (e as Error).message,
        )
        .finally(() => this.loading.delete(id));
      this.loading.set(id, pending);
    }
    return pending;
  }

  private async run(
    pluginId: string,
    generatorId: string,
    inputs: SketchInputs,
  ): Promise<RunResult> {
    const p = this.installed.get(pluginId);
    if (!p) return { ok: false, message: "the plugin is no longer installed" };
    const sb = this.sandbox();
    this.sandboxIfStarted = sb;
    const problem = await this.ensureLoaded(sb, p);
    if (problem) return { ok: false, message: problem };
    return sb.run(slotFor(pluginId), generatorId, inputs);
  }

  private changed(): void {
    for (const cb of this.listeners) cb();
  }
}
