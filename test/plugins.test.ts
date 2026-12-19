/**
 * The plugin API's core, driven through the Node sandbox (cli/pluginVm.ts),
 * which shares every check and the recording proxy with the browser sandbox.
 * The browser's isolation itself is driven in e2e/plugins.e2e.ts.
 */

import { readFileSync } from "node:fs";
import { afterEach, describe, expect, test } from "vitest";
import { vmPluginSandbox } from "../cli/pluginVm";
import {
  findGenerator,
  type Generator,
  GeneratorPending,
  isFeatureStale,
  onGeneratorReady,
  pluginGenerators,
  prepareGenerator,
  regenerateFeature,
  runGenerator,
  stockDatum,
} from "../src/generators/index";
import { NO_STOCK, Sketch, type SketchInputs } from "../src/generators/sketch";
import { applyFile, serializeDoc } from "../src/io/fileio";
import { CADDocument, entityToSnapshot } from "../src/model/document";
import { makeVariable } from "../src/model/variables";
import { normalizeCall, PluginCallError, replayRun } from "../src/plugins/calls";
import { checkDefinition, checkManifest, PluginDefinitionError } from "../src/plugins/definition";
import { PluginInstallError, PluginManager } from "../src/plugins/manager";
import { makeRecorder, runRecorded } from "../src/plugins/record";
import { memoryPluginStore } from "../src/plugins/store";

const FLANGE = readFileSync("public/plugins/example-flange.js", "utf8");
const FLANGE_ID = "plugin:example.flange/bolt-circle-flange";

/** A one-generator plugin file around `body` (the build function's body). */
function pluginFile(body: string, extra = ""): string {
  return `definePlugin({
  id: "test.p", name: "Test", version: "1.0.0", ${extra}
  generators: [{ id: "g", name: "G", description: "test", build(s) { ${body} } }],
});`;
}

const managers: PluginManager[] = [];
function manager(timeoutMs?: number): PluginManager {
  const sb = vmPluginSandbox(timeoutMs);
  const m = new PluginManager(memoryPluginStore(), () => sb);
  managers.push(m);
  return m;
}

afterEach(async () => {
  for (const m of managers.splice(0)) {
    for (const p of m.list()) await m.uninstall(p.manifest.id);
  }
  onGeneratorReady(null);
});

const docInputs = (doc: CADDocument, params: Record<string, number>): SketchInputs => ({
  params,
  stock: stockDatum(doc),
  displayUnit: doc.displayUnit,
});

describe("installing", () => {
  test("the example plugin installs and its generator is found by its saved id", async () => {
    const m = manager();
    const manifest = await m.install(FLANGE);
    expect(manifest.id).toBe("example.flange");
    expect(findGenerator(FLANGE_ID)?.name).toBe("Bolt-circle flange");
    expect(pluginGenerators().map((g) => g.id)).toEqual([FLANGE_ID]);
  });

  test("a plugin whose default part fails is refused with the plugin's own message", async () => {
    const m = manager();
    await expect(m.install(pluginFile(`throw new Error("no default for you");`))).rejects.toThrow(
      /"G" failed with its default settings: no default for you/,
    );
    expect(m.list()).toEqual([]);
  });

  test("a plugin that loops forever is stopped and refused", async () => {
    const m = manager(200);
    await expect(m.install(pluginFile("for (;;) {}"))).rejects.toThrow(/timed out/i);
  });

  test("a file with a syntax error is refused", async () => {
    await expect(manager().install("definePlugin({ id: ")).rejects.toBeInstanceOf(
      PluginInstallError,
    );
  });

  test("installing the same id again replaces it", async () => {
    const m = manager();
    await m.install(pluginFile("return [s.circle({x:0,y:0}, 5)];"));
    await m.install(pluginFile("return [s.circle({x:0,y:0}, 5)];").replace('"1.0.0"', '"2.0.0"'));
    expect(m.list().map((p) => p.manifest.version)).toEqual(["2.0.0"]);
  });

  test("uninstalling removes its generators", async () => {
    const m = manager();
    await m.install(FLANGE);
    await m.uninstall("example.flange");
    expect(findGenerator(FLANGE_ID)).toBeUndefined();
  });

  test("start() registers what the store already holds, without running anything", async () => {
    const store = memoryPluginStore();
    const first = new PluginManager(store, () => vmPluginSandbox());
    managers.push(first);
    await first.install(FLANGE);
    first.list(); // installed
    let loads = 0;
    const counting = vmPluginSandbox();
    const second = new PluginManager(store, () => ({
      ...counting,
      load: (slot: string, src: string) => {
        loads++;
        return counting.load(slot, src);
      },
    }));
    managers.push(second);
    await second.start();
    expect(second.list().map((p) => p.manifest.id)).toEqual(["example.flange"]);
    expect(loads).toBe(0);
  });
});

describe("a plugin generator in a document", () => {
  test("inserts like a built-in: geometry, suggested toolpaths, a re-editable feature", async () => {
    const m = manager();
    await m.install(FLANGE);
    const gen = findGenerator(FLANGE_ID)!;
    const doc = new CADDocument({ width: 400, height: 400 });
    const params = { holes: 4 };
    await prepareGenerator(gen, docInputs(doc, params));
    const res = runGenerator(doc, gen, params, { createOps: true });
    // outline + bore + 4 holes
    expect(res.sketch.entities.map((e) => e.type)).toEqual(Array(6).fill("circle"));
    expect(res.feature.generatorId).toBe(FLANGE_ID);
    expect(res.feature.params).toMatchObject({ diameter: 120, holes: 4, bore: 40 });
    expect(Object.keys(res.feature.keyIds ?? {})).toContain("hole-3");
    expect(res.operations.map((o) => o.name)).toEqual(["Flange holes", "Flange outline"]);
    expect(res.handles).toHaveLength(6);
  });

  test("regenerating with new params keeps the ids of the parts it keeps", async () => {
    const m = manager();
    await m.install(FLANGE);
    const gen = findGenerator(FLANGE_ID)!;
    const doc = new CADDocument({ width: 400, height: 400 });
    await prepareGenerator(gen, docInputs(doc, { holes: 4 }));
    const res = runGenerator(doc, gen, { holes: 4 });
    const before = { ...res.feature.keyIds };
    const merged = { ...res.feature.params, holes: 6 };
    await prepareGenerator(gen, docInputs(doc, merged));
    regenerateFeature(doc, res.feature.id, { holes: 6 });
    expect(res.feature.keyIds?.outline).toBe(before.outline);
    expect(res.feature.keyIds?.["hole-3"]).toBe(before["hole-3"]);
    expect(res.feature.keyIds?.["hole-5"]).toBeDefined();
  });

  test("build before its run is ready throws GeneratorPending, never draws", async () => {
    const m = manager();
    await m.install(FLANGE);
    const gen = findGenerator(FLANGE_ID)!;
    expect(() => gen.build(new Sketch({ params: { holes: 9 } }))).toThrow(GeneratorPending);
  });

  test("a stale check that has to wait asks for the run and reports when it lands", async () => {
    const m = manager();
    await m.install(FLANGE);
    const gen = findGenerator(FLANGE_ID)!;
    const doc = new CADDocument({ width: 400, height: 400 });
    doc.addVariable(makeVariable("n", "4", "mm"));
    await prepareGenerator(gen, docInputs(doc, { holes: 4 }));
    const res = runGenerator(doc, gen, { holes: 4 }, { paramExprs: { holes: "n" } });
    doc.variables[0] = makeVariable("n", "5", "mm");
    const ready = new Promise<void>((resolve) => onGeneratorReady(resolve));
    expect(isFeatureStale(doc, res.feature)).toBe(false); // cannot tell yet
    await ready;
    expect(isFeatureStale(doc, res.feature)).toBe(true); // now it can
  });

  test("a plugin's failure on some values comes back as its own message", async () => {
    const m = manager();
    await m.install(
      pluginFile(
        `const n = s.param("n", 1); if (n > 5) throw new Error("n too big"); return [s.circle({x:0,y:0}, n)];`,
      ),
    );
    const gen = findGenerator("plugin:test.p/g")!;
    const inputs: SketchInputs = { params: { n: 9 }, stock: NO_STOCK, displayUnit: "mm" };
    await prepareGenerator(gen, inputs);
    expect(() => gen.build(new Sketch(inputs))).toThrow("n too big");
  });

  test("a design made with a plugin that is not installed keeps its geometry", async () => {
    const m = manager();
    await m.install(FLANGE);
    const gen = findGenerator(FLANGE_ID)!;
    const doc = new CADDocument({ width: 400, height: 400 });
    await prepareGenerator(gen, docInputs(doc, {}));
    runGenerator(doc, gen, {});
    const file = serializeDoc(doc, "flange");
    await m.uninstall("example.flange");

    const reloaded = new CADDocument({ width: 400, height: 400 });
    applyFile(reloaded, JSON.parse(JSON.stringify(file)));
    expect(reloaded.entities.filter((e) => e.type === "circle")).toHaveLength(8);
    expect(reloaded.features[0].generatorId).toBe(FLANGE_ID);
    expect(findGenerator(FLANGE_ID)).toBeUndefined();
  });
});

describe("the call log", () => {
  /**
   * Build `fn` against the recorder, then replay its log onto a fresh sketch
   * the way the app does, and compare with the sketch the plugin drew on: the
   * geometry it saw while building must be the geometry the app commits.
   */
  function roundTrip(fn: (s: Record<string, (...a: unknown[]) => unknown>) => unknown): void {
    const inputs: SketchInputs = { params: {}, stock: NO_STOCK, displayUnit: "mm" };
    const rec = makeRecorder(inputs);
    const returned = (fn(rec.api as never) as unknown[]).map((h) => rec.indexOf(h));
    const replayed = new Sketch(inputs);
    const handles = replayRun(structuredClone(rec.log), returned, replayed);
    const strip = (s: Sketch) => s.entities.map((e) => ({ ...entityToSnapshot(e), id: undefined }));
    expect(replayed.entities.length).toBeGreaterThan(0);
    expect(strip(replayed)).toEqual(strip(rec.sketch));
    expect(replayed.params).toEqual(rec.sketch.params);
    expect(replayed.entityLayers).toEqual(rec.sketch.entityLayers);
    expect(replayed.entityKeys).toEqual(rec.sketch.entityKeys);
    expect(
      replayed.opSuggestions.map((o) => o.targets.map((h) => replayed.entities.indexOf(h.entity))),
    ).toEqual(
      rec.sketch.opSuggestions.map((o) =>
        o.targets.map((h) => rec.sketch.entities.indexOf(h.entity)),
      ),
    );
    expect(handles.map((h) => replayed.entities.indexOf(h.entity))).toEqual(returned);

    // And the same calls made directly on a Sketch, as a built-in generator
    // makes them: the normaliser must not drop anything a plugin asked for.
    const direct = new Sketch(inputs);
    fn(direct as never);
    expect(strip(replayed)).toEqual(strip(direct));
    expect(replayed.params).toEqual(direct.params);
    expect(replayed.entityLayers).toEqual(direct.entityLayers);
    expect(replayed.notes).toEqual(direct.notes);
    expect(replayed.variables.map((v) => [v.name, v.expr])).toEqual(
      direct.variables.map((v) => [v.name, v.expr]),
    );
    const ops = (sk: Sketch) =>
      sk.opSuggestions.map(({ targets, ...rest }) => ({
        ...rest,
        targets: targets.map((h) => sk.entities.indexOf(h.entity)),
      }));
    expect(ops(replayed)).toEqual(ops(direct));
  }

  test("replaying a log draws exactly what the plugin drew, every entity kind", () => {
    roundTrip((s) => {
      const w = s.param("w", 40, { min: 1, unit: "len", label: "Width", step: 0.5 }) as number;
      s.param("edge", 1, {
        choices: [
          { value: 0, label: "Left" },
          { value: 1, label: "Right" },
        ],
      });
      s.param("n", 3.7, { int: true, max: 3 });
      s.note("hello");
      s.variable("plateW", "40");
      s.layer("Clamps", "#123456", { fixture: true, fixtureHeight: 12 });
      s.rect({ x: -5, y: -5 }, { w: 2, h: 2 });
      s.layer("Pockets", "#f59e0b");
      const r = s.rect({ x: 0, y: 0 }, { w, h: 20 });
      s.layer();
      s.line({ x: 0, y: 0 }, { x: 10, y: 0 });
      s.arc({ x: 0, y: 0 }, 5, 0, 90);
      s.bezier({ x: 0, y: 0 }, { x: 1, y: 2 }, { x: 3, y: 2 }, { x: 4, y: 0 });
      s.polygon({ sides: 6, center: { x: 1, y: 1 }, radius: 3, rotationDeg: 15 });
      s.polyline(
        [
          { x: 0, y: 0 },
          { x: 5, y: 5 },
          { x: 9, y: 0 },
        ],
        { closed: true },
      );
      s.point({ x: 2, y: 2 });
      s.key("c");
      const c = s.circle({ x: 50, y: 50 }, 3);
      s.suggestOp({
        name: "P",
        kind: "pocket",
        targets: [r, c],
        depth: -3,
        stepdown: 1,
        toolDiameter: 3,
      });
      s.suggestOp({
        name: "O",
        kind: "profile-outside",
        targets: [r],
        depth: "through",
        cornerStyle: "dogbone",
        tabs: false,
      });
      return [r, c];
    });
  });

  test("handles the plugin gets back are the app's own geometry", () => {
    const inputs: SketchInputs = { params: {}, stock: NO_STOCK, displayUnit: "mm" };
    const rec = makeRecorder(inputs);
    const api = rec.api as Record<string, (...a: unknown[]) => { end: { x: number; y: number } }>;
    const arc = api.arc({ x: 0, y: 0 }, 10, 0, 90);
    expect(arc.end.x).toBeCloseTo(0);
    expect(arc.end.y).toBeCloseTo(10);
  });

  test.each([
    [["line", { x: 0, y: 0 }, { x: Number.NaN, y: 0 }], /finite/],
    [["circle", { x: 0, y: 0 }, "5"], /finite/],
    [["eval", "x"], /unknown call/],
    [["layer", "L", "url(x)"], /hex colour/],
    [["layer", "L", "red; background:url(x)"], /longer than/],
    [["polygon", { sides: 2, center: { x: 0, y: 0 }, radius: 1 }], /sides/],
    [["param", "__proto__ x", 1], /param name/],
    [["suggestOp", { name: "x", kind: "laser-everything", targets: [], depth: 1 }], /kind/],
    [["note", "x".repeat(501)], /longer than/],
  ])("refuses %j", (raw, msg) => {
    expect(() => normalizeCall(raw, { points: 0 })).toThrow(msg);
  });

  test("refuses a run with more points than the limit", () => {
    const pts = Array.from({ length: 500_001 }, (_, i) => ({ x: i, y: 0 }));
    expect(() => normalizeCall(["polyline", pts, false], { points: 0 })).toThrow(PluginCallError);
  });

  test("a suggestOp naming a shape the run never drew is refused on replay", () => {
    const log = [
      ["circle", { x: 0, y: 0 }, 1],
      ["suggestOp", { name: "x", kind: "pocket", targets: [3], depth: -1 }],
    ];
    expect(() => replayRun(log, [], new Sketch())).toThrow(/never drawn/);
  });

  test("textToPath says it is not available rather than failing obscurely", () => {
    const r = runRecorded((s) => (s as { textToPath: () => void }).textToPath(), {
      params: {},
      stock: NO_STOCK,
      displayUnit: "mm",
    });
    expect(r).toEqual({ ok: false, message: "textToPath is not available to plugins yet" });
  });
});

describe("definitions", () => {
  const gen = { id: "g", name: "G", description: "d", build: () => [] };
  test.each([
    [{ id: "Bad Id", name: "n", version: "1", generators: [gen] }, /id "Bad Id"/],
    [{ id: "a.b", name: "n", version: "1", api: 99, generators: [gen] }, /needs plugin API 99/],
    [{ id: "a.b", name: "n", version: "1", generators: [gen, gen] }, /two generators/],
    [{ id: "a.b", name: "n", version: "1", generators: [] }, /non-empty/],
    [
      { id: "a.b", name: "n", version: "1", generators: [{ ...gen, placement: "corner" }] },
      /placement/,
    ],
    [{ id: "a.b", version: "1", generators: [gen] }, /name is required/],
  ])("refuses %j", (raw, msg) => {
    expect(() => checkManifest(raw)).toThrow(msg);
  });

  test("exactly one definePlugin call", () => {
    expect(() => checkDefinition([])).toThrow(/never calls definePlugin/);
    const ok = { id: "a.b", name: "n", version: "1", generators: [gen] };
    expect(() => checkDefinition([ok, ok])).toThrow(/more than once/);
    expect(() => checkDefinition([{ ...ok, generators: [{ ...gen, build: 1 }] }])).toThrow(
      PluginDefinitionError,
    );
  });
});

test("a built-in generator is unaffected: no prepare, build answers at once", () => {
  const box = findGenerator("finger-box") as Generator;
  expect(box.prepare).toBeUndefined();
  expect(box.build(new Sketch()).length).toBeGreaterThan(0);
});

describe("the CLI / MCP plugin check", () => {
  test("checks the example, and the design it makes passes the same checks as any .rcam", async () => {
    const { checkPluginSource } = await import("../cli/pluginCheck");
    const { validateRcamText } = await import("../cli/core");
    const r = await checkPluginSource(FLANGE, { params: { holes: 3 } });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.generators[0]).toMatchObject({ savedId: FLANGE_ID, entities: { circle: 5 } });
    const v = validateRcamText(r.rcam);
    expect(v.issues.filter((i) => i.severity === "error")).toEqual([]);
    // It leaves nothing registered behind it.
    expect(findGenerator(FLANGE_ID)).toBeUndefined();
  });

  test("reports a broken plugin instead of throwing", async () => {
    const { checkPluginSource } = await import("../cli/pluginCheck");
    const r = await checkPluginSource("definePlugin({})");
    expect(r).toEqual({ ok: false, error: "id is required" });
  });
});
