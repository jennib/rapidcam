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

import type { SketchInputs } from "../../generators/sketch";
import { checkDefinition, type PluginDefinition } from "../definition";
import { errorMessage, runRecorded } from "../record";
import type { WorkerReply, WorkerRequest } from "../protocol";

interface SandboxGlobal {
  __rcamDefs?: unknown[];
  postMessage(msg: WorkerReply): void;
  onmessage: ((ev: MessageEvent<WorkerRequest>) => void) | null;
}

const g = globalThis as unknown as SandboxGlobal;
const post = g.postMessage.bind(g);

let def: PluginDefinition | null = null;
try {
  def = checkDefinition(g.__rcamDefs ?? []);
  post({ type: "defined", manifest: def.manifest });
} catch (e) {
  post({ type: "defineError", message: errorMessage(e) });
}

g.onmessage = (ev) => {
  const msg = ev.data;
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
