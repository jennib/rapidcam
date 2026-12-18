/**
 * A plugin sandbox for Node: the CLI's `plugin-check` command, the MCP
 * server's `check_plugin` tool, and the unit tests.
 *
 * It runs the same checks and the same recording proxy as the browser sandbox
 * (src/plugins/definition.ts, src/plugins/record.ts), so a plugin that passes
 * here behaves the same in the app. What it does NOT share is the isolation:
 * `node:vm` is not a security boundary. That is acceptable only because this
 * runs plugin files the user chose to check on their own machine — the app
 * itself never uses it.
 *
 * Results are passed through `structuredClone`, as the browser's postMessage
 * would, so a log the browser could not send fails here too.
 */

import vm from "node:vm";
import type { SketchInputs } from "../src/generators/sketch";
import type { RunResult } from "../src/plugins/calls";
import { checkDefinition, type PluginDefinition } from "../src/plugins/definition";
import type { PluginSandbox } from "../src/plugins/manager";
import { errorMessage, runRecorded } from "../src/plugins/record";
import { RUN_TIMEOUT_MS } from "../src/plugins/sandboxHost";

export function vmPluginSandbox(timeoutMs: number = RUN_TIMEOUT_MS): PluginSandbox {
  const slots = new Map<string, { ctx: vm.Context; def: PluginDefinition }>();
  return {
    async load(slot, source) {
      slots.delete(slot);
      const calls: unknown[] = [];
      const ctx = vm.createContext({
        definePlugin: (d: unknown) => {
          calls.push(d);
          return d;
        },
      });
      try {
        vm.runInContext(source, ctx, { timeout: timeoutMs, filename: "plugin.js" });
      } catch (e) {
        throw new Error(errorMessage(e));
      }
      const def = checkDefinition(calls);
      slots.set(slot, { ctx, def });
      return structuredClone(def.manifest);
    },
    async run(slot, generatorId, input: SketchInputs): Promise<RunResult> {
      const s = slots.get(slot);
      if (!s) return { ok: false, message: "the plugin is not loaded" };
      const build = s.def.builds.get(generatorId);
      if (!build) return { ok: false, message: `no generator "${generatorId}"` };
      const result = runRecorded((api) => {
        // Called through the context so the timeout covers the plugin's code.
        s.ctx.__rcamBuild = build;
        s.ctx.__rcamApi = api;
        return vm.runInContext("__rcamBuild(__rcamApi)", s.ctx, { timeout: timeoutMs });
      }, structuredClone(input));
      try {
        return structuredClone(result);
      } catch (e) {
        return { ok: false, message: errorMessage(e) };
      }
    },
    has: (slot) => slots.has(slot),
    kill: (slot) => {
      slots.delete(slot);
    },
  };
}
