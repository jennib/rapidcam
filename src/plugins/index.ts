/**
 * The app's one plugin manager: installed plugins in IndexedDB, run in the
 * iframe sandbox. Everything that touches the sandbox loads lazily — the
 * runtime bundle (~285 kB) is fetched the first time a plugin actually runs.
 */

import { PluginManager } from "./manager";
import { SandboxHost } from "./sandboxHost";
import { indexedDbPluginStore } from "./store";
import { PluginUpdates } from "./updates";

let host: SandboxHost | null = null;

export const pluginManager = new PluginManager(indexedDbPluginStore(), () => {
  host ??= new SandboxHost(() => import("virtual:rcam-plugin-runtime").then((m) => m.default));
  return host;
});

/** Newer versions of installed plugins, and the curated list (src/plugins/updates.ts). */
export const pluginUpdates = new PluginUpdates(() => pluginManager.list());
