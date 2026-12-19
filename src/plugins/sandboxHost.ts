/**
 * The app's side of the plugin sandbox.
 *
 * One hidden `<iframe sandbox="allow-scripts">` loads public/plugin-sandbox.html.
 * The sandbox attribute gives the page an opaque origin — it cannot read the
 * app's storage, cookies or DOM — and the page's own enforced CSP denies it the
 * network and eval. Each plugin runs in its own Worker inside that page, started
 * from a blob: script made of the plugin's file followed by the runtime
 * (runtime/worker.ts). A Worker, so a plugin that loops forever is stopped by
 * {@link SandboxHost.run}'s timeout instead of freezing the app.
 *
 * Measured in Chromium and Firefox (e2e/plugins.e2e.ts drives it): inside the
 * worker `fetch`, `import()`, `importScripts`, IndexedDB and `eval` all fail.
 *
 * Nothing this class hands back is trusted — every manifest and call log is
 * checked again by the caller (manager.ts, pluginGenerator.ts).
 */

import type { SketchInputs } from "../generators/sketch";
import type { RunResult } from "./calls";
import type { PostEvent } from "../cam/postprocessors/dialect";
import type { HostToPage, PageToHost, PostRunResult, ToolsRunResult, WorkerReply, WorkerRequest } from "./protocol";
import type { CommandRunResult, Selection } from "./selectionData";

type AnyResult = RunResult | PostRunResult | ToolsRunResult | CommandRunResult;

/** How long one generator run may take before the plugin is stopped. */
export const RUN_TIMEOUT_MS = 4000;
/**
 * How long one post run may take: the generator's limit, plus a second for every
 * 20,000 events (a relief program is hundreds of thousands), at most a minute.
 */
export function postTimeoutMs(events: number): number {
  return Math.min(60_000, RUN_TIMEOUT_MS + Math.ceil(events / 20_000) * 1000);
}

/** How long a tool importer may take to read one file. */
export const TOOL_READ_TIMEOUT_MS = 10_000;

/** How long a plugin's file may take to load and define itself. */
export const LOAD_TIMEOUT_MS = 8000;

/** A plugin could not be loaded or run. The message is shown to the user. */
export class PluginSandboxError extends Error {}

/**
 * The prelude put in front of a plugin's file, on its FIRST LINE so the
 * plugin's own line numbers are unchanged in error messages.
 *
 * It collects `definePlugin` calls and removes the worker's ways out. The page's
 * CSP already blocks the network and eval; deleting the globals is a second
 * lock, and it also turns a plugin's attempt into a clear `TypeError` at the
 * call rather than a CSP report.
 */
const PRELUDE =
  '"use strict";self.__rcamDefs=[];self.definePlugin=function(d){self.__rcamDefs.push(d);return d};' +
  '["fetch","XMLHttpRequest","WebSocket","EventSource","WebTransport","importScripts","indexedDB",' +
  '"caches","BroadcastChannel","Worker","SharedWorker","Request","Response"].forEach(function(k){' +
  "for(var o=self;o;o=Object.getPrototypeOf(o)){try{if(Object.prototype.hasOwnProperty.call(o,k))delete o[k]}catch(e){}}" +
  "});";

/** The worker script for one plugin. */
export function workerSource(pluginSource: string, runtime: string): string {
  // The plugin is not wrapped: a function wrapper would change what its
  // top-level `this` and declarations mean. The runtime is an IIFE, so it
  // cannot collide with the plugin's top-level names.
  return `${PRELUDE}${pluginSource}\n;\n${runtime}`;
}

interface Slot {
  /** Resolves with the plugin's manifest (unchecked) once its file has run. */
  loaded: Promise<unknown>;
  runs: Map<number, { resolve: (r: AnyResult) => void; timer: ReturnType<typeof setTimeout> }>;
  onDefine?: { resolve: (m: unknown) => void; reject: (e: Error) => void };
}

export class SandboxHost {
  private frame: HTMLIFrameElement | null = null;
  private ready: Promise<void> | null = null;
  private slots = new Map<string, Slot>();
  private nextRun = 1;
  private runtime: Promise<string> | null = null;

  constructor(private readonly loadRuntime: () => Promise<string>) {}

  private ensureFrame(): Promise<void> {
    if (this.ready) return this.ready;
    this.ready = new Promise<void>((resolve, reject) => {
      const frame = document.createElement("iframe");
      // allow-scripts ONLY. Adding allow-same-origin would hand the plugin the
      // app's origin — its storage, its signed-in rcamhub session — and undo
      // the whole sandbox.
      frame.setAttribute("sandbox", "allow-scripts");
      frame.setAttribute("aria-hidden", "true");
      frame.tabIndex = -1;
      frame.title = "plugin sandbox";
      frame.style.cssText = "position:absolute;width:0;height:0;border:0;visibility:hidden";
      frame.src = `${import.meta.env.BASE_URL}plugin-sandbox.html`;
      const timer = setTimeout(
        () => reject(new PluginSandboxError("the plugin sandbox did not start")),
        LOAD_TIMEOUT_MS,
      );
      window.addEventListener("message", (ev) => {
        if (ev.source !== frame.contentWindow) return;
        const msg = ev.data as PageToHost;
        if (msg?.rcam === "ready") {
          clearTimeout(timer);
          resolve();
          return;
        }
        this.onPageMessage(msg);
      });
      document.body.appendChild(frame);
      this.frame = frame;
    });
    this.ready.catch(() => {
      this.ready = null;
      this.frame?.remove();
      this.frame = null;
    });
    return this.ready;
  }

  private send(msg: HostToPage): void {
    // The page's origin is opaque ("null"), so it cannot be named as a target.
    // Nothing secret is ever sent: plugin source, the runtime, and run inputs.
    this.frame?.contentWindow?.postMessage(msg, "*");
  }

  private onPageMessage(msg: PageToHost): void {
    if (!msg || typeof msg !== "object" || !("slot" in msg) || typeof msg.slot !== "string") return;
    const slot = this.slots.get(msg.slot);
    if (!slot) return;
    if (msg.rcam === "crash") {
      const where = typeof msg.line === "number" && msg.line > 0 ? ` (line ${msg.line})` : "";
      this.fail(
        msg.slot,
        slot,
        new PluginSandboxError(`${String(msg.message).slice(0, 500)}${where}`),
      );
      return;
    }
    if (msg.rcam !== "msg") return;
    const data = msg.data as WorkerReply;
    if (data?.type === "defined") {
      slot.onDefine?.resolve(data.manifest);
      slot.onDefine = undefined;
    } else if (data?.type === "defineError") {
      this.fail(msg.slot, slot, new PluginSandboxError(String(data.message).slice(0, 500)));
    } else if (data?.type === "result" && typeof data.id === "number") {
      const run = slot.runs.get(data.id);
      if (!run) return;
      clearTimeout(run.timer);
      slot.runs.delete(data.id);
      run.resolve(data.result);
    }
  }

  /**
   * End `slot`: any pending load, every pending run, and — if it is still the
   * one running under `name` — its worker. Takes the slot object, not just the
   * name, so a timer left over from a replaced slot cannot end its successor.
   */
  private fail(name: string, slot: Slot, err: Error): void {
    slot.onDefine?.reject(err);
    slot.onDefine = undefined;
    for (const run of slot.runs.values()) {
      clearTimeout(run.timer);
      run.resolve({ ok: false, message: err.message });
    }
    slot.runs.clear();
    if (this.slots.get(name) === slot) this.kill(name);
  }

  /**
   * Start `pluginSource` in slot `name` (replacing whatever ran there) and
   * resolve with what it passed to `definePlugin` — UNCHECKED; the caller checks.
   */
  async load(name: string, pluginSource: string): Promise<unknown> {
    this.kill(name);
    await this.ensureFrame();
    this.runtime ??= this.loadRuntime();
    const runtime = await this.runtime;
    const slot: Slot = { loaded: Promise.resolve(), runs: new Map() };
    slot.loaded = new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.fail(
          name,
          slot,
          new PluginSandboxError(`the plugin took longer than ${LOAD_TIMEOUT_MS / 1000} s to load`),
        );
      }, LOAD_TIMEOUT_MS);
      slot.onDefine = {
        resolve: (m) => {
          clearTimeout(timer);
          resolve(m);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      };
    });
    // Keep a rejected load from surfacing as an unhandled rejection; callers
    // that care await it themselves.
    slot.loaded.catch(() => {});
    this.slots.set(name, slot);
    this.send({ rcam: "load", slot: name, code: workerSource(pluginSource, runtime) });
    return slot.loaded;
  }

  /** True while slot `name` holds a plugin that loaded (or is loading). */
  has(name: string): boolean {
    return this.slots.has(name);
  }

  /**
   * Run one generator. Never rejects: a plugin error, a crash and a timeout all
   * come back as `{ ok: false, message }`. A timeout stops the plugin's worker;
   * the next run in that slot needs a fresh {@link load}.
   */
  run(name: string, generatorId: string, input: SketchInputs, timeoutMs = RUN_TIMEOUT_MS): Promise<RunResult> {
    return this.request(name, (id) => ({ type: "run", id, generatorId, input }), timeoutMs) as Promise<RunResult>;
  }

  /**
   * Print a program's events with one of the plugin's posts. Never rejects, and
   * stops the plugin on a timeout, exactly like {@link run}.
   */
  post(name: string, postId: string, events: PostEvent[], postLabel: string): Promise<PostRunResult> {
    return this.request(
      name,
      (id) => ({ type: "post", id, postId, events, postLabel }),
      postTimeoutMs(events.length),
    ) as Promise<PostRunResult>;
  }

  /**
   * Read a tool library file with one of the plugin's importers. The bytes are
   * a copy; never rejects, and stops the plugin on a timeout, like {@link run}.
   */
  readTools(name: string, importerId: string, bytes: Uint8Array, file: { name: string; size: number }): Promise<ToolsRunResult> {
    return this.request(
      name,
      (id) => ({ type: "readTools", id, importerId, bytes, file }),
      TOOL_READ_TIMEOUT_MS,
    ) as Promise<ToolsRunResult>;
  }

  /**
   * Run one of the plugin's selection commands on a copy of the selection. Never
   * rejects, and stops the plugin on a timeout, like {@link run}. The caller
   * runs each command in a slot of its own and kills it afterwards.
   */
  command(
    name: string,
    commandId: string,
    selection: Selection,
    params: Record<string, number>,
  ): Promise<CommandRunResult> {
    return this.request(
      name,
      (id) => ({ type: "command", id, commandId, selection, params }),
      RUN_TIMEOUT_MS,
    ) as Promise<CommandRunResult>;
  }

  private async request(
    name: string,
    make: (id: number) => WorkerRequest,
    timeoutMs: number,
  ): Promise<AnyResult> {
    const slot = this.slots.get(name);
    if (!slot) return { ok: false, message: "the plugin is not loaded" };
    try {
      await slot.loaded;
    } catch (e) {
      return { ok: false, message: (e as Error).message };
    }
    const id = this.nextRun++;
    return new Promise<AnyResult>((resolve) => {
      const timer = setTimeout(() => {
        this.fail(
          name,
          slot,
          new PluginSandboxError(
            `the plugin took longer than ${timeoutMs / 1000} s and was stopped`,
          ),
        );
      }, timeoutMs);
      slot.runs.set(id, { resolve, timer });
      this.send({ rcam: "post", slot: name, data: make(id) });
    });
  }

  /** Stop slot `name`'s worker; a load or run still waiting on it fails. */
  kill(name: string): void {
    const slot = this.slots.get(name);
    if (!slot) return;
    this.slots.delete(name);
    this.send({ rcam: "kill", slot: name });
    this.fail(name, slot, new PluginSandboxError("the plugin was stopped"));
  }
}
