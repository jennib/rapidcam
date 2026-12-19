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
 * A plugin's posts (plugin API 2) are run on RapidCAM's test jobs by the
 * installer, and here each one's program for the first test job is reported. With
 * `rcam`, each post also writes that design's programs, and every program is held
 * to the GRBL one by the post check (src/cam/postCheck.ts), as an export would be.
 *
 * A plugin's tool importers (plugin API 3) cannot run without a file; with
 * `toolsFile`, the importer that claims its extension reads it, and the checked
 * tools and the skipped ones are reported, exactly as the import preview would
 * get them (src/plugins/toolImporters.ts `readToolFile`).
 *
 * The plugin runs in a Node vm (cli/pluginVm.ts), which is NOT a sandbox: run
 * this only on files you would run yourself.
 */

import { findGenerator, prepareGenerator, runGenerator, stockDatum } from "../src/generators/index";
import type { ParamSpec } from "../src/generators/sketch";
import { serializeDoc } from "../src/io/fileio";
import { CADDocument } from "../src/model/document";
import type { LintFinding } from "../src/cam/lint";
import { checkPostedProgram } from "../src/cam/postCheck";
import { type PluginManifest, pluginGeneratorId, pluginPostId } from "../src/plugins/definition";
import { POST_TEST_CUSTOM_END, POST_TEST_CUSTOM_START, POST_TEST_JOBS } from "../src/plugins/postTestJobs";
import { postRcamText } from "./core";
import { PluginManager } from "../src/plugins/manager";
import { memoryPluginStore } from "../src/plugins/store";
import { vmPluginSandbox } from "./pluginVm";
import type { CheckedImportItem, SkippedRecord } from "../src/cam/toolImportCheck";
import { extensionOf, pluginToolImporters, readToolFile } from "../src/plugins/toolImporters";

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

export interface PostReport {
  id: string;
  /** The id Machine Settings stores it under: `plugin:<plugin>/<post>`. */
  savedId: string;
  name: string;
  extension: string;
  hooks: string[];
  /** The post's program for RapidCAM's first test job. */
  testJob: string;
  /** With `rcam`: the design's programs as this post writes them, and what the post check found. */
  design?: { name: string; gcode: string; findings: LintFinding[] }[];
  /** With `rcam`: why the design could not be posted. */
  designError?: string;
}

export interface ImporterReport {
  id: string;
  name: string;
  extensions: string[];
  /** With `toolsFile`, when this importer read it: what the import preview would offer. */
  read?: { file: string; tools: CheckedImportItem[]; skipped: SkippedRecord[]; moreSkipped: number };
  /** With `toolsFile`: why this importer could not read it. */
  readError?: string;
}

export type PluginCheckResult =
  | {
      ok: true;
      manifest: PluginManifest;
      generators: GeneratorReport[];
      posts: PostReport[];
      importers: ImporterReport[];
      rcam: string;
    }
  | { ok: false; error: string };

export interface PluginCheckOptions {
  /** Only this generator (its id within the plugin). Default: all of them. */
  generatorId?: string;
  /** Parameter values to build with instead of the defaults. */
  params?: Record<string, number>;
  /** A design (.rcam text) for each post to write, checked like an export. */
  rcam?: string;
  /** A tool library file for the plugin's tool importer to read. */
  toolsFile?: { name: string; bytes: Uint8Array };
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
    if (metas.length === 0 && (opts.generatorId || (!manifest.posts?.length && !manifest.toolImporters?.length))) {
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
    const posts: PostReport[] = [];
    for (const meta of manifest.posts ?? []) {
      const savedId = pluginPostId(manifest.id, meta.id);
      const test = await manager.postProgram(savedId, POST_TEST_JOBS[0].gcode, {
        customStart: POST_TEST_CUSTOM_START,
        customEnd: POST_TEST_CUSTOM_END,
      });
      if (!test.ok) return { ok: false, error: `post "${meta.name}" failed: ${test.message}` };
      const report: PostReport = {
        id: meta.id,
        savedId,
        name: meta.name,
        extension: meta.dialect.extension,
        hooks: meta.hooks,
        testJob: test.gcode,
      };
      if (opts.rcam !== undefined) {
        try {
          const grbl = postRcamText(opts.rcam, "design", {
            hasToolChanger: meta.dialect.toolChanger,
            postProcessor: savedId,
          });
          report.design = [];
          for (const p of grbl.programs) {
            if (p.name.includes("-rotary")) throw new Error("a post plugin writes flat mill programs only");
            const r = await manager.postProgram(savedId, p.gcode);
            if (!r.ok) throw new Error(r.message);
            report.design.push({
              name: p.name.replace(/\.nc$/, `.${meta.dialect.extension}`),
              gcode: r.gcode,
              findings: [...p.lint, ...checkPostedProgram(p.gcode, r.gcode, meta.name)],
            });
          }
        } catch (e) {
          delete report.design;
          report.designError = (e as Error).message;
        }
      }
      posts.push(report);
    }
    const importers: ImporterReport[] = (manifest.toolImporters ?? []).map((r) => ({
      id: r.id,
      name: r.name,
      extensions: r.extensions,
    }));
    if (opts.toolsFile && importers.length > 0) {
      const ext = extensionOf(opts.toolsFile.name);
      const report = importers.find((r) => r.extensions.includes(ext)) ?? importers[0];
      const entry = pluginToolImporters().find((r) => r.pluginId === manifest.id && r.importerId === report.id)!;
      try {
        const c = await readToolFile(entry, opts.toolsFile);
        report.read = { file: opts.toolsFile.name, tools: c.items, skipped: c.skipped, moreSkipped: c.moreSkipped };
      } catch (e) {
        report.readError = (e as Error).message;
      }
    }
    const rcam = `${JSON.stringify(serializeDoc(doc, manifest.name), null, 2)}\n`;
    return { ok: true, manifest, generators, posts, importers, rcam };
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
  for (const p of r.posts) {
    lines.push("", `post ${p.name}  [${p.savedId}]  .${p.extension}${p.hooks.length ? `  hooks: ${p.hooks.join(", ")}` : ""}`);
    lines.push("  passes the post check on RapidCAM's test jobs. Test job, as this post writes it:");
    const test = p.testJob.split("\n");
    lines.push(...test.slice(0, 40).map((l) => `    ${l}`));
    if (test.length > 40) lines.push(`    ... (${test.length - 40} more lines)`);
    if (p.designError) lines.push(`  design: could not post it: ${p.designError}`);
    for (const d of p.design ?? []) {
      const errors = d.findings.filter((f) => f.severity === "error");
      lines.push(`  design ${d.name}: ${d.gcode.split("\n").length} lines, ${errors.length} errors, ${d.findings.length - errors.length} warnings`);
      for (const f of d.findings) lines.push(`    ${f.severity}: ${f.message}`);
    }
  }
  for (const imp of r.importers) {
    lines.push("", `tool importer ${imp.name}  [${imp.id}]  reads ${imp.extensions.map((e) => `.${e}`).join(", ")}`);
    if (imp.readError) lines.push(`  could not read the file: ${imp.readError}`);
    if (!imp.read && !imp.readError) lines.push("  give it a file to read: plugin-check <plugin.js> --tools <file>");
    if (imp.read) {
      const { tools, skipped, moreSkipped } = imp.read;
      lines.push(`  ${imp.read.file}: ${tools.length} tools to import, ${skipped.length + moreSkipped} skipped`);
      for (const t of tools.slice(0, 30)) {
        const extra = [
          t.vAngle !== undefined ? `${t.vAngle}°` : "",
          t.tipDiameter ? `tip ${round3(t.tipDiameter)} mm` : "",
          t.originalNumber !== undefined ? `T${t.originalNumber}` : "",
          t.defaulted.length ? `defaults for ${t.defaulted.join(", ")}` : "",
          t.note ?? "",
        ].filter(Boolean);
        lines.push(
          `    ${t.name}: ${t.toolType} ${round3(t.diameter)} mm, feed ${round3(t.feedrate)} plunge ${round3(t.plungeRate)} mm/min, ${t.spindleSpeed} rpm${extra.length ? `; ${extra.join("; ")}` : ""}`,
        );
      }
      if (tools.length > 30) lines.push(`    ... (${tools.length - 30} more)`);
      for (const s of skipped) lines.push(`  skipped #${s.index + 1}${s.name ? ` (${s.name})` : ""}: ${s.reason}`);
      if (moreSkipped) lines.push(`  ... and ${moreSkipped} more skipped`);
    }
  }
  return lines.join("\n");
}

const round3 = (v: number): number => Math.round(v * 1000) / 1000;
