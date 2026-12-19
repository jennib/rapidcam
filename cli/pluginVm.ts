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
import { PluginCallError, type RunResult } from "../src/plugins/calls";
import { checkDefinition, type PluginDefinition } from "../src/plugins/definition";
import type { PluginSandbox } from "../src/plugins/manager";
import { errorMessage, runRecorded } from "../src/plugins/record";
import { postTimeoutMs, RUN_TIMEOUT_MS, TOOL_READ_TIMEOUT_MS } from "../src/plugins/sandboxHost";
import type { PostRunResult, ToolsRunResult } from "../src/plugins/protocol";
import { formatProgram } from "../src/cam/postprocessors/dialect";
import { type CommandRunResult, runCommandRecorded } from "../src/plugins/selectionData";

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
        // What a browser worker has and an empty vm context does not: a tool
        // importer decodes text with them.
        TextDecoder,
        TextEncoder,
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
    async post(slot, postId, events, postLabel): Promise<PostRunResult> {
      const s = slots.get(slot);
      if (!s) return { ok: false, message: "the plugin is not loaded" };
      const meta = s.def.manifest.posts?.find((p) => p.id === postId);
      if (!meta) return { ok: false, message: `no post "${postId}"` };
      try {
        // Called through the context so the timeout covers the plugin's hooks.
        s.ctx.__rcamPost = () =>
          formatProgram(structuredClone(events), meta.dialect, { postLabel, hooks: s.def.hooks.get(postId) });
        const lines = vm.runInContext("__rcamPost()", s.ctx, {
          timeout: Math.max(timeoutMs, postTimeoutMs(events.length)),
        }) as string[];
        return structuredClone({ ok: true as const, lines: lines.map((l) => `${l}`) });
      } catch (e) {
        return { ok: false, message: errorMessage(e) };
      }
    },
    async readTools(slot, importerId, bytes, file): Promise<ToolsRunResult> {
      const s = slots.get(slot);
      if (!s) return { ok: false, message: "the plugin is not loaded" };
      const read = s.def.readers.get(importerId);
      if (!read) return { ok: false, message: `no tool importer "${importerId}"` };
      try {
        // Called through the context so the timeout covers the plugin's code.
        s.ctx.__rcamRead = () => read(structuredClone(bytes), { name: file.name, size: file.size });
        // The app's limit, unless the caller set its own (the tests do, to keep a loop short).
        const timeout = timeoutMs === RUN_TIMEOUT_MS ? TOOL_READ_TIMEOUT_MS : timeoutMs;
        const tools = vm.runInContext("__rcamRead()", s.ctx, { timeout });
        return structuredClone({ ok: true as const, tools });
      } catch (e) {
        return { ok: false, message: errorMessage(e) };
      }
    },
    async command(slot, commandId, selection, params): Promise<CommandRunResult> {
      const s = slots.get(slot);
      if (!s) return { ok: false, message: "the plugin is not loaded" };
      const run = s.def.commands.get(commandId);
      if (!run) return { ok: false, message: `no command "${commandId}"` };
      const result = runCommandRecorded(
        (sel, out, p) => {
          // Called through the context so the timeout covers the plugin's code.
          s.ctx.__rcamCmd = run;
          s.ctx.__rcamArgs = [sel, out, p];
          try {
            return vm.runInContext("__rcamCmd(__rcamArgs[0], __rcamArgs[1], __rcamArgs[2])", s.ctx, {
              timeout: timeoutMs,
            });
          } catch (e) {
            // A run stopped for time is RapidCAM's refusal, as in the browser,
            // not the command declining the selection.
            if ((e as { code?: string }).code === "ERR_SCRIPT_EXECUTION_TIMEOUT") {
              throw new PluginCallError(`the plugin took longer than ${timeoutMs / 1000} s`);
            }
            throw e;
          }
        },
        structuredClone(selection),
        structuredClone(params),
        errorMessage,
      );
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
