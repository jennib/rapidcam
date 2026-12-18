/**
 * Check a plugin file the way the app would install it, and report what its
 * generators draw — for `rapidcam plugin-check` and the MCP `check_plugin` tool,
 * so a plugin (often an agent's) can be written and tested without the app.
 *
 * Same checks as the app's installer (src/plugins/manager.ts `inspect`): the
 * definition, the manifest, and every generator run once with its defaults.
 * Then each generator is inserted into a fresh document exactly as the Insert
 * menu would, and the document is returned as `.rcam` text, ready for
 * `validate`, `post` or `render`.
 *
 * The plugin runs in a Node vm (cli/pluginVm.ts), which is NOT a sandbox: run
 * this only on files you would run yourself.
 */

import { findGenerator, prepareGenerator, runGenerator, stockDatum } from "../src/generators/index";
import type { ParamSpec } from "../src/generators/sketch";
import { serializeDoc } from "../src/io/fileio";
import { CADDocument } from "../src/model/document";
import { type PluginManifest, pluginGeneratorId } from "../src/plugins/definition";
import { PluginManager } from "../src/plugins/manager";
import { memoryPluginStore } from "../src/plugins/store";
import { vmPluginSandbox } from "./pluginVm";

export interface GeneratorReport {
  id: string;
  /** The id a saved design names it by: `plugin:<plugin>/<generator>`. */
  savedId: string;
  name: string;
  params: Pick<ParamSpec, "name" | "value" | "def" | "min" | "max" | "unit" | "int">[];
  notes: string[];
  /** Entity count by type, e.g. `{ circle: 8 }`. */
  entities: Record<string, number>;
  suggestedToolpaths: string[];
}

export type PluginCheckResult =
  | { ok: true; manifest: PluginManifest; generators: GeneratorReport[]; rcam: string }
  | { ok: false; error: string };

export interface PluginCheckOptions {
  /** Only this generator (its id within the plugin). Default: all of them. */
  generatorId?: string;
  /** Parameter values to build with instead of the defaults. */
  params?: Record<string, number>;
}

export async function checkPluginSource(
  source: string,
  opts: PluginCheckOptions = {},
): Promise<PluginCheckResult> {
  const sandbox = vmPluginSandbox();
  const manager = new PluginManager(memoryPluginStore(), () => sandbox);
  let manifest: PluginManifest;
  try {
    manifest = await manager.install(source);
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
  try {
    const metas = opts.generatorId
      ? manifest.generators.filter((g) => g.id === opts.generatorId)
      : manifest.generators;
    if (metas.length === 0) {
      return {
        ok: false,
        error: `no generator "${opts.generatorId}"; this plugin has: ${manifest.generators.map((g) => g.id).join(", ")}`,
      };
    }
    const doc = new CADDocument({ width: 600, height: 400 });
    const generators: GeneratorReport[] = [];
    for (const meta of metas) {
      const gen = findGenerator(pluginGeneratorId(manifest.id, meta.id))!;
      const params = opts.params ?? {};
      await prepareGenerator(gen, { params, stock: stockDatum(doc), displayUnit: doc.displayUnit });
      let res: ReturnType<typeof runGenerator>;
      try {
        res = runGenerator(doc, gen, params, { createOps: true });
      } catch (e) {
        return { ok: false, error: `"${meta.name}" failed: ${(e as Error).message}` };
      }
      const entities: Record<string, number> = {};
      for (const e of res.sketch.entities) entities[e.type] = (entities[e.type] ?? 0) + 1;
      generators.push({
        id: meta.id,
        savedId: gen.id,
        name: meta.name,
        params: res.sketch.params.map(({ name, value, def, min, max, unit, int }) => ({
          name,
          value,
          def,
          min,
          max,
          unit,
          int,
        })),
        notes: [...res.sketch.notes],
        entities,
        suggestedToolpaths: res.operations.map((o) => o.name),
      });
    }
    const rcam = `${JSON.stringify(serializeDoc(doc, manifest.name), null, 2)}\n`;
    return { ok: true, manifest, generators, rcam };
  } finally {
    await manager.uninstall(manifest.id);
  }
}

/** The report as text, for a terminal or an agent. */
export function formatPluginCheck(r: PluginCheckResult): string {
  if (!r.ok) return `plugin check FAILED: ${r.error}`;
  const m = r.manifest;
  const lines = [`OK  ${m.name} ${m.version} (${m.id})`];
  for (const g of r.generators) {
    lines.push("", `${g.name}  [${g.savedId}]`);
    const counts = Object.entries(g.entities).map(([k, v]) => `${v} ${k}`);
    lines.push(`  draws: ${counts.join(", ") || "nothing"}`);
    if (g.suggestedToolpaths.length) lines.push(`  toolpaths: ${g.suggestedToolpaths.join(", ")}`);
    for (const p of g.params) {
      const range = [p.min, p.max].some((x) => x !== undefined)
        ? ` [${p.min ?? ""}..${p.max ?? ""}]`
        : "";
      lines.push(`  param ${p.name} = ${p.value}${p.unit === "len" ? " mm" : ""}${range}`);
    }
    for (const n of g.notes) lines.push(`  note: ${n}`);
  }
  return lines.join("\n");
}
