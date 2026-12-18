/**
 * Bundles the plugin sandbox's worker runtime (src/plugins/runtime/worker.ts)
 * into ONE self-contained classic script and serves it to the app as a string:
 *
 * ```ts
 * import runtime from "virtual:rcam-plugin-runtime";
 * ```
 *
 * Why a string, and not a worker URL: the sandbox page has an opaque origin
 * (see public/plugin-sandbox.html), and an opaque origin may only start a
 * worker from a blob: URL it made itself. So the app posts the runtime's TEXT
 * to the page, which appends it to the plugin's file and starts the worker from
 * that. Vite's own `?worker&url` is not usable for this: in the dev server it
 * points at a module that imports other modules by path, which a blob: worker
 * in an opaque origin cannot resolve.
 *
 * Built with Vite itself (lib mode, IIFE) so no second bundler is a dependency.
 * The dev server rebuilds it when any file it bundled changes.
 */

import { fileURLToPath } from "node:url";
import { build, type Plugin } from "vite";

const VIRTUAL_ID = "virtual:rcam-plugin-runtime";
const RESOLVED_ID = `\0${VIRTUAL_ID}`;
const ENTRY = fileURLToPath(new URL("../src/plugins/runtime/worker.ts", import.meta.url));

/** Bundle the runtime; returns the script text and every file that went into it. */
export async function bundlePluginRuntime(): Promise<{ code: string; files: string[] }> {
  const out = await build({
    configFile: false,
    logLevel: "silent",
    publicDir: false,
    build: {
      write: false,
      emptyOutDir: false,
      minify: true,
      target: "es2022",
      lib: { entry: ENTRY, formats: ["iife"], name: "__rcamPluginRuntime", fileName: "runtime" },
    },
  });
  const outputs = Array.isArray(out) ? out : [out];
  for (const o of outputs) {
    if (!("output" in o)) continue;
    for (const chunk of o.output) {
      if (chunk.type === "chunk" && chunk.isEntry) {
        return { code: chunk.code, files: Object.keys(chunk.modules) };
      }
    }
  }
  throw new Error("plugin runtime: the bundle produced no entry chunk");
}

export function pluginRuntimePlugin(): Plugin {
  let cached: Promise<{ code: string; files: string[] }> | null = null;
  let watched = new Set<string>();
  return {
    name: "rcam-plugin-runtime",
    resolveId(id) {
      return id === VIRTUAL_ID ? RESOLVED_ID : undefined;
    },
    async load(id) {
      if (id !== RESOLVED_ID) return undefined;
      cached ??= bundlePluginRuntime();
      const { code, files } = await cached;
      watched = new Set(files.filter((f) => !f.startsWith("\0")));
      for (const f of watched) this.addWatchFile(f);
      return `export default ${JSON.stringify(code)};`;
    },
    watchChange(id) {
      if (watched.has(id)) cached = null;
    },
    handleHotUpdate(ctx) {
      if (!watched.has(ctx.file)) return;
      cached = null;
      const mod = ctx.server.moduleGraph.getModuleById(RESOLVED_ID);
      if (mod) ctx.server.moduleGraph.invalidateModule(mod);
    },
  };
}
