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

import { checkPostedProgram } from "../cam/postCheck";
import {
  findPluginController,
  registerPluginController,
  unregisterPluginController,
} from "../cam/postprocessors/controllers";
import { formatProgram, type PostEvent, PostHookError, readGrblProgram } from "../cam/postprocessors/dialect";
import { registerPluginGenerator, unregisterPluginGenerator } from "../generators/index";
import { NO_STOCK, type SketchInputs } from "../generators/sketch";
import type { RunResult } from "./calls";
import { checkManifest, type PluginManifest, type PostMeta, pluginCommandId, pluginPostId } from "./definition";
import { type CommandRunResult, normalizeEdits, type Selection, testSelectionFor } from "./selectionData";
import { registerPluginCommand, unregisterPluginCommand } from "./selectionCommands";
import type { PostRunResult, ToolsRunResult } from "./protocol";
import { registerPluginToolImporter, unregisterPluginToolImporter } from "./toolImporters";
import { POST_TEST_CUSTOM_END, POST_TEST_CUSTOM_START, POST_TEST_JOBS } from "./postTestJobs";
import { PluginGenerator } from "./pluginGenerator";
import type { PluginStore, StoredPlugin } from "./store";

/** What the manager needs from a sandbox. {@link SandboxHost} in the app; a Node vm in tests. */
export interface PluginSandbox {
  /** Start `source` in `slot`; resolves with what it passed to definePlugin, unchecked. */
  load(slot: string, source: string): Promise<unknown>;
  /** Run one generator. Resolves `{ ok: false }` on any failure, never rejects. */
  run(slot: string, generatorId: string, input: SketchInputs): Promise<RunResult>;
  /** Print a program's events with one of the plugin's posts. Resolves `{ ok: false }` on any failure. */
  post(slot: string, postId: string, events: PostEvent[], postLabel: string): Promise<PostRunResult>;
  /** Read a tool library file with one of the plugin's importers. Resolves `{ ok: false }` on any failure. */
  readTools(slot: string, importerId: string, bytes: Uint8Array, file: { name: string; size: number }): Promise<ToolsRunResult>;
  /** Run one selection command on a copy of the selection. Resolves `{ ok: false }` on any failure. */
  command(slot: string, commandId: string, selection: Selection, params: Record<string, number>): Promise<CommandRunResult>;
  has(slot: string): boolean;
  kill(slot: string): void;
}

/** A plugin file was refused. The message says why, in terms the author can act on. */
export class PluginInstallError extends Error {}

/** Largest plugin file accepted. A generator is code, not data; 1 MB is generous. */
export const MAX_PLUGIN_BYTES = 1_000_000;

const INSPECT_SLOT = "inspect";

/** What a post writes into the program header's `Post-processor:` line. */
export function postLabel(pluginId: string, version: string, post: PostMeta | { name: string }): string {
  return `${post.name} (plugin ${pluginId} ${version})`;
}

/** A program a plugin post wrote, or why it could not. */
export type PluginPostResult = { ok: true; gcode: string; extension: string; name: string } | { ok: false; message: string };
const slotFor = (pluginId: string): string => `plugin:${pluginId}`;
/**
 * A command runs in a worker of its own, killed when the run ends, so nothing it
 * read from the selection can stay behind in the worker that later prints the
 * plugin's G-code or draws its parts.
 */
const commandSlotFor = (pluginId: string, n: number): string => `command:${pluginId}:${n}`;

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
      // Each post prints RapidCAM's test jobs, and what it prints must pass the
      // post check: a post that changes a known job's motion never installs.
      for (const p of manifest.posts ?? []) {
        for (const job of POST_TEST_JOBS) {
          const events = readGrblProgram(job.gcode, {
            customStart: POST_TEST_CUSTOM_START,
            customEnd: POST_TEST_CUSTOM_END,
          });
          const r = await sb.post(INSPECT_SLOT, p.id, events, postLabel(manifest.id, manifest.version, p));
          if (!r.ok) throw new PluginInstallError(`post "${p.name}" failed on RapidCAM's test job: ${r.message}`);
          const findings = checkPostedProgram(job.gcode, r.lines.join("\n"), p.name);
          if (findings.length > 0) {
            throw new PluginInstallError(
              `post "${p.name}" fails the post check on RapidCAM's test job (${job.name}): ${findings[0].message}`,
            );
          }
        }
      }
      // Each command runs on RapidCAM's test selection. It may decline it with
      // its own message; what it returns must pass the same checks as a real run.
      for (const c of manifest.commands ?? []) {
        const params: Record<string, number> = {};
        for (const p of c.params) params[p.name] = p.default;
        const selection = testSelectionFor(c.accepts);
        const r = await sb.command(INSPECT_SLOT, c.id, selection, params);
        if (!r.ok) {
          if (r.refused) continue;
          throw new PluginInstallError(`command "${c.name}" failed on RapidCAM's test selection: ${r.message}`);
        }
        try {
          normalizeEdits(r.edits, selection);
        } catch (e) {
          throw new PluginInstallError(`command "${c.name}" broke a rule on RapidCAM's test selection: ${(e as Error).message}`);
        }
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
    for (const post of p.manifest.posts ?? []) {
      registerPluginController({
        id: pluginPostId(id, post.id),
        label: post.name,
        shortName: post.name,
        pluginId: id,
        postId: post.id,
        version: p.manifest.version,
        dialect: post.dialect,
        hasHooks: post.hooks.length > 0,
      });
    }
    for (const c of p.manifest.commands ?? []) {
      registerPluginCommand({
        id: pluginCommandId(id, c.id),
        pluginId: id,
        pluginName: p.manifest.name,
        version: p.manifest.version,
        commandId: c.id,
        name: c.name,
        description: c.description,
        accepts: c.accepts,
        params: c.params,
        run: (selection, params) => this.runCommand(id, c.id, selection, params),
      });
    }
    for (const r of p.manifest.toolImporters ?? []) {
      registerPluginToolImporter({
        id: pluginPostId(id, r.id),
        pluginId: id,
        pluginName: p.manifest.name,
        importerId: r.id,
        name: r.name,
        description: r.description,
        extensions: r.extensions,
        read: (bytes, file) => this.readTools(id, r.id, bytes, file),
      });
    }
  }

  private unregister(pluginId: string): void {
    for (const g of this.generators.get(pluginId) ?? []) {
      g.forget();
      unregisterPluginGenerator(g.id);
    }
    this.generators.delete(pluginId);
    for (const post of this.installed.get(pluginId)?.manifest.posts ?? []) {
      unregisterPluginController(pluginPostId(pluginId, post.id));
    }
    for (const r of this.installed.get(pluginId)?.manifest.toolImporters ?? []) {
      unregisterPluginToolImporter(pluginPostId(pluginId, r.id));
    }
    for (const c of this.installed.get(pluginId)?.manifest.commands ?? []) {
      unregisterPluginCommand(pluginCommandId(pluginId, c.id));
    }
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

  private commandRuns = 0;

  /**
   * Run an installed plugin's selection command in a fresh worker, and stop that
   * worker when the run ends, however it ends. The result is NOT checked here:
   * selectionCommands.ts `runSelectionCommand` checks it before applying it.
   */
  async runCommand(
    pluginId: string,
    commandId: string,
    selection: Selection,
    params: Record<string, number>,
  ): Promise<CommandRunResult> {
    const p = this.installed.get(pluginId);
    if (!p) return { ok: false, message: "the plugin is no longer installed" };
    const sb = this.sandbox();
    this.sandboxIfStarted = sb;
    const slot = commandSlotFor(pluginId, ++this.commandRuns);
    try {
      try {
        if (checkManifest(await sb.load(slot, p.source)).id !== pluginId) {
          return { ok: false, message: "the plugin's file changed its id" };
        }
      } catch (e) {
        return { ok: false, message: (e as Error).message };
      }
      return await sb.command(slot, commandId, selection, params);
    } finally {
      sb.kill(slot);
    }
  }

  /**
   * Read a tool library file with an installed plugin's importer. The result is
   * NOT checked here: plugins/toolImporters.ts `readToolFile` checks it.
   */
  async readTools(
    pluginId: string,
    importerId: string,
    bytes: Uint8Array,
    file: { name: string; size: number },
  ): Promise<ToolsRunResult> {
    const p = this.installed.get(pluginId);
    if (!p) return { ok: false, message: "the plugin is no longer installed" };
    const sb = this.sandbox();
    this.sandboxIfStarted = sb;
    const problem = await this.ensureLoaded(sb, p);
    if (problem) return { ok: false, message: problem };
    return sb.readTools(slotFor(pluginId), importerId, bytes, file);
  }

  /**
   * Rewrite a GRBL program with an installed plugin post (`plugin:<plugin>/<post>`).
   * A post without hooks is printed here, as data; one with hooks is printed by
   * the plugin's worker. Either way the result is NOT checked here: the caller
   * runs it through the pre-flight with the GRBL program as its reference.
   */
  async postProgram(
    controllerId: string,
    grbl: string,
    read: { customStart?: string; customEnd?: string } = {},
  ): Promise<PluginPostResult> {
    const c = findPluginController(controllerId);
    const p = c ? this.installed.get(c.pluginId) : undefined;
    if (!c || !p) return { ok: false, message: "the post plugin is not installed" };
    const events = readGrblProgram(grbl, read);
    const label = postLabel(c.pluginId, c.version, { name: c.shortName });
    let r: PostRunResult;
    if (!c.hasHooks) {
      try {
        r = { ok: true, lines: formatProgram(events, c.dialect, { postLabel: label }) };
      } catch (e) {
        r = { ok: false, message: e instanceof PostHookError ? e.message : String(e) };
      }
    } else {
      const sb = this.sandbox();
      this.sandboxIfStarted = sb;
      const problem = await this.ensureLoaded(sb, p);
      r = problem ? { ok: false, message: problem } : await sb.post(slotFor(c.pluginId), c.postId, events, label);
    }
    if (!r.ok) return { ok: false, message: r.message };
    return { ok: true, gcode: `${r.lines.join("\n")}\n`, extension: c.dialect.extension, name: c.shortName };
  }

  private changed(): void {
    for (const cb of this.listeners) cb();
  }
}
