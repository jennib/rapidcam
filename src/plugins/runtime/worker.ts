/**
 * The sandbox worker's runtime — the code that runs AFTER a plugin's own file
 * in the same worker script (see sandboxHost.ts `workerSource`).
 *
 * By the time this runs, the plugin's top-level code has executed and its
 * `definePlugin` calls are waiting in `self.__rcamDefs`. This checks them,
 * reports the manifest, and then answers `run` messages by calling one
 * generator's `build` against the recording proxy (record.ts).
 *
 * Bundled to a self-contained script by the `rcam-plugin-runtime` Vite plugin
 * (vite.config.ts) and never imported by the app itself.
 */

import { formatProgram } from "../../cam/postprocessors/dialect";
import type { SketchInputs } from "../../generators/sketch";
import { checkDefinition, type PluginDefinition } from "../definition";
import { errorMessage, runRecorded } from "../record";
import type { PostRunResult, ToolsRunResult, WorkerReply, WorkerRequest } from "../protocol";
import type { PostEvent } from "../../cam/postprocessors/dialect";
import { runCommandRecorded } from "../selectionData";

interface SandboxGlobal {
  __rcamDefs?: unknown[];
  postMessage(msg: WorkerReply): void;
  onmessage: ((ev: MessageEvent<WorkerRequest>) => void) | null;
}

const g = globalThis as unknown as SandboxGlobal;
const post = g.postMessage.bind(g);

let def: PluginDefinition | null = null;

/**
 * Print a program with one of this plugin's posts. The hooks are the plugin's own
 * functions; anything they throw or print wrongly comes back as a message, and
 * whatever they print is checked again by the app (cam/postCheck.ts).
 */
function runPost(d: PluginDefinition, postId: string, events: PostEvent[], postLabel: string): PostRunResult {
  const meta = d.manifest.posts?.find((p) => p.id === postId);
  if (!meta) return { ok: false, message: `no post "${postId}"` };
  try {
    const lines = formatProgram(events, meta.dialect, { postLabel, hooks: d.hooks.get(postId) });
    // Copied into plain strings: a hook may have returned a String object or a proxy.
    return { ok: true, lines: lines.map((l) => `${l}`) };
  } catch (e) {
    return { ok: false, message: errorMessage(e) };
  }
}
/** Read a tool library file with one of this plugin's importers. The app checks what comes back. */
function readTools(d: PluginDefinition, importerId: string, bytes: Uint8Array, file: { name: string; size: number }): ToolsRunResult {
  const read = d.readers.get(importerId);
  if (!read) return { ok: false, message: `no tool importer "${importerId}"` };
  try {
    return { ok: true, tools: read(bytes, { name: String(file.name), size: Number(file.size) }) };
  } catch (e) {
    return { ok: false, message: errorMessage(e) };
  }
}
try {
  def = checkDefinition(g.__rcamDefs ?? []);
  post({ type: "defined", manifest: def.manifest });
} catch (e) {
  post({ type: "defineError", message: errorMessage(e) });
}

g.onmessage = (ev) => {
  const msg = ev.data;
  if (msg?.type === "command" && def) {
    const run = def.commands.get(msg.commandId);
    const result = run
      ? runCommandRecorded(run, msg.selection, msg.params, errorMessage)
      : { ok: false as const, message: `no command "${msg.commandId}"` };
    try {
      post({ type: "result", id: msg.id, result });
    } catch (e) {
      // A log that cannot be cloned is reported, not dropped.
      post({ type: "result", id: msg.id, result: { ok: false, message: errorMessage(e) } });
    }
    return;
  }
  if (msg?.type === "readTools" && def) {
    const result = readTools(def, msg.importerId, msg.bytes, msg.file);
    try {
      post({ type: "result", id: msg.id, result });
    } catch (e) {
      // Records that cannot be cloned (a function, a symbol) are reported, not dropped.
      post({ type: "result", id: msg.id, result: { ok: false, message: errorMessage(e) } });
    }
    return;
  }
  if (msg?.type === "post" && def) {
    post({ type: "result", id: msg.id, result: runPost(def, msg.postId, msg.events, msg.postLabel) });
    return;
  }
  if (msg?.type !== "run" || !def) return;
  const build = def.builds.get(msg.generatorId);
  if (!build) {
    post({
      type: "result",
      id: msg.id,
      result: { ok: false, message: `no generator "${msg.generatorId}"` },
    });
    return;
  }
  const result = runRecorded(build, msg.input as SketchInputs);
  try {
    post({ type: "result", id: msg.id, result });
  } catch (e) {
    // A log that cannot be cloned (a plugin smuggled a function into a label,
    // say) is reported, not dropped, so the host's timeout is not the answer.
    post({ type: "result", id: msg.id, result: { ok: false, message: errorMessage(e) } });
  }
};
