/**
 * Tool library import plugins (plugin API 3): the definition, the record check
 * (src/cam/toolImportCheck.ts), numbering and duplicates, the road from a file
 * to the preview (src/plugins/toolImporters.ts), installing and reading through
 * the Node sandbox, the official Vectric importer on the committed fixture, and
 * plugin-check. The browser sandbox is driven in e2e/tool-import-plugins.e2e.ts.
 *
 * "skips ..." tests are the mutation guards: each hands the check one record
 * that breaks exactly one rule and requires that record skipped with that
 * rule's reason, beside a control record that passes.
 */

import { readFileSync } from "node:fs";
import { afterEach, describe, expect, test } from "vitest";
import { checkPluginSource, formatPluginCheck } from "../cli/pluginCheck";
import { vmPluginSandbox } from "../cli/pluginVm";
import {
  assignImportNumbers,
  checkImportedTools,
  isAlreadyInLibrary,
  TOOL_IMPORT_LIMITS,
  ToolImportError,
} from "../src/cam/toolImportCheck";
import { checkManifest, PLUGIN_API_VERSION } from "../src/plugins/definition";
import { PluginManager } from "../src/plugins/manager";
import { memoryPluginStore } from "../src/plugins/store";
import {
  extensionOf,
  importersFor,
  type PluginToolImporter,
  pluginToolImporters,
  readToolFile,
} from "../src/plugins/toolImporters";

const VECTRIC = readFileSync("public/plugins/vectric-tools.js", "utf8");
const FIXTURE = new Uint8Array(readFileSync("test/fixtures/vectric-sample.vtdb"));

/** A plugin file with one importer whose `read` body is `body`. */
function importerFile(body: string, extra = ""): string {
  return `definePlugin({
  id: "test.importer", name: "Test importer", version: "1.0.0", api: 3,
  toolImporters: [{ id: "t", name: "Test tools", description: "test", extensions: ["tst"],
    read(bytes, file) { ${body} } ${extra} }],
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
  for (const m of managers.splice(0)) for (const p of m.list()) await m.uninstall(p.manifest.id);
});

const importer = (id = "plugin:test.importer/t"): PluginToolImporter => {
  const r = pluginToolImporters().find((x) => x.id === id);
  if (!r) throw new Error(`no importer ${id}`);
  return r;
};

const good = { name: "6 mm upcut", type: "end-mill", unit: "mm", diameter: 6 };

describe("the definition", () => {
  const imp = { id: "t", name: "T", description: "d", extensions: ["tst"] };
  const base = { id: "a.b", name: "n", version: "1", api: 3 };

  test("this build runs plugin API 3 or later (4 added selection commands)", () => {
    expect(PLUGIN_API_VERSION).toBeGreaterThanOrEqual(3);
  });

  test("an importer-only plugin checks, and its extensions are kept lower case without the dot", () => {
    const m = checkManifest({ ...base, toolImporters: [{ ...imp, extensions: [".TST", "tst", "abc"] }] });
    expect(m.toolImporters).toEqual([{ ...imp, extensions: ["tst", "abc"] }]);
    expect(m.generators).toEqual([]);
  });

  test.each([
    [{ ...base, api: 2, toolImporters: [imp] }, /toolImporters needs api: 3/],
    [{ ...base, api: PLUGIN_API_VERSION + 1, toolImporters: [imp] }, new RegExp(`needs plugin API ${PLUGIN_API_VERSION + 1}`)],
    [{ ...base, toolImporters: [] }, /non-empty/],
    [{ ...base, toolImporters: [imp, imp] }, /two tool importers/],
    [{ ...base, toolImporters: [{ ...imp, extensions: [] }] }, /extensions must be/],
    [{ ...base, toolImporters: [{ ...imp, extensions: ["v t"] }] }, /letters and digits/],
    [{ ...base, toolImporters: [{ ...imp, extensions: ["toolong12345"] }] }, /letters and digits/],
    [{ ...base, toolImporters: [{ ...imp, extensions: ["tools"] }] }, /read by RapidCAM itself/],
    [{ ...base, toolImporters: [{ ...imp, extensions: ["json"] }] }, /read by RapidCAM itself/],
    [{ ...base, toolImporters: [{ ...imp, extensions: ["rcam"] }] }, /read by RapidCAM itself/],
    [{ ...base, toolImporters: [{ ...imp, id: "Bad" }] }, /tool importer id "Bad"/],
    [{ ...base, toolImporters: [{ ...imp, name: undefined }] }, /name is required/],
  ])("refuses %j", (raw, msg) => {
    expect(() => checkManifest(raw)).toThrow(msg);
  });

  test("an importer without read(bytes, file) is refused at install", async () => {
    await expect(
      manager().install(`definePlugin({ id: "a.b", name: "n", version: "1", api: 3,
        toolImporters: [{ id: "t", name: "T", description: "d", extensions: ["tst"] }] });`),
    ).rejects.toThrow(/has no read\(bytes, file\) function/);
  });
});

describe("the record check", () => {
  /** Check `[good, record]` and return the second record's skip reason. */
  const reason = (record: unknown): string => {
    const r = checkImportedTools([good, record]);
    expect(r.items).toHaveLength(1); // the control passed
    expect(r.skipped).toHaveLength(1);
    expect(r.skipped[0].index).toBe(1);
    return r.skipped[0].reason;
  };

  test("a good record becomes a tool, in millimetres, with RapidCAM's defaults where the file gave none", () => {
    const { items, skipped } = checkImportedTools([good]);
    expect(skipped).toEqual([]);
    expect(items[0]).toMatchObject({
      name: "6 mm upcut",
      toolType: "end-mill",
      diameter: 6,
      unit: "mm",
      feedrate: 1000,
      plungeRate: 300,
      spindleSpeed: 18000,
      safeZ: 5,
      defaulted: ["feedrate", "plungeRate", "spindleSpeed"],
    });
  });

  test("inch records are converted by RapidCAM: lengths and feeds per minute", () => {
    const [t] = checkImportedTools([
      { ...good, unit: "in", diameter: 0.25, feedrate: 60, plungeRate: 20, spindleSpeed: 18000 },
    ]).items;
    expect(t.diameter).toBeCloseTo(6.35, 9);
    expect(t.feedrate).toBeCloseTo(1524, 9);
    expect(t.plungeRate).toBeCloseTo(508, 9);
    expect(t.spindleSpeed).toBe(18000);
    expect(t.unit).toBe("in");
    expect(t.defaulted).toEqual([]);
  });

  test("V-bit and tapered ball-nose angles and tips come through, converted", () => {
    const [v, tb] = checkImportedTools([
      { ...good, type: "v-bit", unit: "in", diameter: 0.5, vAngle: 60, tipDiameter: 0.01 },
      { ...good, type: "tapered-ball-nose", diameter: 3.175, vAngle: 7.2, tipDiameter: 0.5 },
    ]).items;
    expect(v).toMatchObject({ toolType: "v-bit", vAngle: 60 });
    expect(v.tipDiameter).toBeCloseTo(0.254, 9);
    expect(tb).toMatchObject({ toolType: "tapered-ball-nose", vAngle: 7.2, tipDiameter: 0.5 });
  });

  test("only the checked fields are copied: an id, a prototype key or anything else stays behind", () => {
    const raw = JSON.parse(
      '{"name":"x","type":"end-mill","unit":"mm","diameter":3,"id":"builtin-em-3175","safeZ":-50,"__proto__":{"polluted":1},"toolType":"drill"}',
    );
    const [t] = checkImportedTools([raw]).items;
    expect(t.id).not.toBe("builtin-em-3175");
    expect(t.safeZ).toBe(5);
    expect(t.toolType).toBe("end-mill");
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(Object.keys(t)).not.toContain("polluted");
  });

  test("control characters are removed from text; text is trimmed", () => {
    const [t] = checkImportedTools([{ ...good, name: "  a\u0000b\u202Ec\nd\u2028e  ", vendor: "\tAmana " }]).items;
    expect(t.name).toBe("a b\u202Ec d e");
    expect(t.vendor).toBe("Amana");
  });

  test.each([
    ["not an object", 7, /must be an object/],
    ["an array", [1], /must be an object/],
    ["no name", { ...good, name: undefined }, /no name/],
    ["a blank name", { ...good, name: " \u0001 " }, /no name/],
    ["a name that is not text", { ...good, name: 5 }, /name must be text/],
    ["a name too long", { ...good, name: "x".repeat(121) }, /longer than 120/],
    ["a vendor too long", { ...good, vendor: "x".repeat(121) }, /vendor is longer than 120/],
    ["an unknown type", { ...good, type: "laser" }, /type "laser" is not one of/],
    ["a missing type", { ...good, type: undefined }, /type undefined is not one of/],
    ["an unknown unit", { ...good, unit: "cm" }, /unit must be "mm" or "in"/],
    ["no diameter", { ...good, diameter: undefined }, /no diameter/],
    ["a NaN diameter", { ...good, diameter: Number.NaN }, /diameter must be a number/],
    ["a text diameter", { ...good, diameter: "6" }, /diameter must be a number/],
    ["a diameter of 0", { ...good, diameter: 0 }, /diameter 0 mm is outside 0.05 to 200 mm/],
    ["a diameter too big", { ...good, diameter: 200.01 }, /outside 0.05 to 200 mm/],
    ["an inch diameter too big once converted", { ...good, unit: "in", diameter: 8 }, /diameter 203.2 mm/],
    ["a V-bit without an angle", { ...good, type: "v-bit" }, /needs vAngle/],
    ["a V-bit angle of 180", { ...good, type: "v-bit", vAngle: 180 }, /vAngle 180° is outside 1 to 179°/],
    ["a V-bit angle of 0", { ...good, type: "v-bit", vAngle: 0 }, /outside 1 to 179/],
    ["a tip wider than the bit", { ...good, type: "v-bit", vAngle: 60, tipDiameter: 6.5 }, /tipDiameter must be from 0/],
    ["a negative tip", { ...good, type: "v-bit", vAngle: 60, tipDiameter: -0.1 }, /tipDiameter must be from 0/],
    ["a tapered ball-nose without a tip", { ...good, type: "tapered-ball-nose", vAngle: 6 }, /needs tipDiameter/],
    ["a drill tip angle of 50", { ...good, type: "drill", tipAngle: 50 }, /tipAngle 50° is outside 60 to 180°/],
    ["a feed of 0", { ...good, feedrate: 0 }, /feedrate 0 mm\/min is outside 1 to 50000/],
    ["a feed too fast", { ...good, feedrate: 50_001 }, /feedrate 50001 mm\/min/],
    ["an inch feed too fast once converted", { ...good, unit: "in", feedrate: 2000 }, /feedrate 50800 mm\/min/],
    ["a plunge too fast", { ...good, plungeRate: 60_000 }, /plungeRate 60000 mm\/min/],
    ["an infinite plunge", { ...good, plungeRate: Number.POSITIVE_INFINITY }, /plungeRate must be a number/],
    ["a negative spindle speed", { ...good, spindleSpeed: -1 }, /spindleSpeed -1 rpm is outside 0 to 100000/],
    ["a spindle speed too high", { ...good, spindleSpeed: 100_001 }, /spindleSpeed 100001 rpm/],
    ["a fractional tool number", { ...good, number: 2.5 }, /number must be a whole number/],
    ["a tool number of 0", { ...good, number: 0 }, /number 0 is outside 1 to 9999/],
    ["a tool number too high", { ...good, number: 10_000 }, /number 10000 is outside/],
    ["21 flutes", { ...good, flutes: 21 }, /flutes 21 is outside 1 to 20/],
    ["a note that is not text", { ...good, note: {} }, /note must be text/],
  ])("skips %s, with the reason", (_what, record, msg) => {
    expect(reason(record)).toMatch(msg);
  });

  test("a skipped record is listed with its name, when it has one", () => {
    const r = checkImportedTools([good, { ...good, name: "Too wide", diameter: 999 }]);
    expect(r.skipped).toEqual([{ index: 1, name: "Too wide", reason: expect.stringMatching(/outside/) }]);
  });

  test.each([
    ["not a list", { tools: [good] }, /did not return a list/],
    ["an empty list", [], /no tools the importer could read/],
    ["too many records", Array(TOOL_IMPORT_LIMITS.records + 1).fill(good), /more than 5000 tools/],
    ["no record that passes", [{ ...good, diameter: 0 }, { ...good, unit: "x" }], /none of the 2 tools.*the first: diameter 0/],
  ])("refuses the whole result: %s", (_what, raw, msg) => {
    expect(() => checkImportedTools(raw)).toThrow(ToolImportError);
    expect(() => checkImportedTools(raw)).toThrow(msg);
  });

  test("exactly 5000 records is allowed", () => {
    expect(checkImportedTools(Array(TOOL_IMPORT_LIMITS.records).fill(good)).items).toHaveLength(5000);
  });

  test("skipped records are listed up to a limit, then counted", () => {
    const bad = Array(250).fill({ ...good, diameter: 0 });
    const r = checkImportedTools([good, ...bad]);
    expect(r.skipped).toHaveLength(TOOL_IMPORT_LIMITS.reported);
    expect(r.moreSkipped).toBe(50);
  });
});

describe("duplicates and tool numbers", () => {
  const lib = [
    { name: "6 mm Upcut", toolType: "end-mill" as const, diameter: 6, number: 1 },
    { name: "V", toolType: "v-bit" as const, diameter: 12.7, number: 3 },
  ];

  test("same type, name (case and spacing aside) and diameter within 0.001 mm is already in the library", () => {
    expect(isAlreadyInLibrary({ name: " 6 mm  upcut", toolType: "end-mill", diameter: 6.0009 }, lib)).toBe(true);
    expect(isAlreadyInLibrary({ name: "6 mm upcut", toolType: "end-mill", diameter: 6.002 }, lib)).toBe(false);
    expect(isAlreadyInLibrary({ name: "6 mm upcut", toolType: "ball-nose", diameter: 6 }, lib)).toBe(false);
    expect(isAlreadyInLibrary({ name: "6 mm downcut", toolType: "end-mill", diameter: 6 }, lib)).toBe(false);
  });

  test("auto-assign numbers from the first free one, filling gaps", () => {
    expect(assignImportNumbers([{}, {}, {}], lib, true)).toEqual([2, 4, 5]);
  });

  test("without auto-assign, the file's number is kept only where it is free", () => {
    const items = [{ originalNumber: 7 }, { originalNumber: 1 }, { originalNumber: 7 }, {}];
    // 7 is free; 1 is the library's; the second 7 is the first's: both get the next free.
    expect(assignImportNumbers(items, lib, false)).toEqual([7, 2, 4, undefined]);
  });
});

describe("reading a file through a plugin", () => {
  test("the importer is listed by extension while installed, and gone after uninstall", async () => {
    const m = manager();
    await m.install(importerFile("return [];"));
    expect(importersFor("a/b/My Library.TST").map((r) => r.id)).toEqual(["plugin:test.importer/t"]);
    expect(importersFor("x.vtdb")).toEqual([]);
    expect(importer().pluginName).toBe("Test importer");
    await m.uninstall("test.importer");
    expect(importersFor("x.tst")).toEqual([]);
  });

  test("extensionOf", () => {
    expect(extensionOf("C:\\x\\lib.VTDB")).toBe("vtdb");
    expect(extensionOf("noext")).toBe("");
    expect(extensionOf("dir.d/noext")).toBe("");
  });

  test("the plugin gets the bytes and the file name, and its records are checked", async () => {
    const m = manager();
    await m.install(
      importerFile(
        "return [{ name: file.name + ':' + bytes.length + ':' + bytes[0], type: 'end-mill', unit: 'mm', diameter: 3 }, { name: 'bad', type: 'saw', unit: 'mm', diameter: 3 }];",
      ),
    );
    const r = await readToolFile(importer(), { name: "lib.tst", bytes: new Uint8Array([42, 1, 2]) });
    expect(r.items.map((t) => t.name)).toEqual(["lib.tst:3:42"]);
    expect(r.skipped).toEqual([{ index: 1, name: "bad", reason: expect.stringMatching(/type "saw"/) }]);
  });

  test("a file over the size limit is refused before the plugin runs", async () => {
    const m = manager();
    await m.install(importerFile("self.ran = (self.ran || 0) + 1; return [];"));
    let calls = 0;
    const spy: PluginToolImporter = {
      ...importer(),
      read: async (b, f) => {
        calls++;
        return importer().read(b, f);
      },
    };
    await expect(
      readToolFile(spy, { name: "big.tst", bytes: new Uint8Array(TOOL_IMPORT_LIMITS.bytes + 1) }),
    ).rejects.toThrow(/larger than 20 MB/);
    expect(calls).toBe(0);
  });

  test("the plugin gets a copy: what it does to its bytes does not reach the caller's", async () => {
    const m = manager();
    await m.install(importerFile("bytes[0] = 99; return [{ name: 'x', type: 'end-mill', unit: 'mm', diameter: 3 }];"));
    const mine = new Uint8Array([1, 2, 3]);
    await readToolFile(importer(), { name: "a.tst", bytes: mine });
    expect([...mine]).toEqual([1, 2, 3]);
  });

  test.each([
    ["throws", "throw new Error('not my format');", /^Test importer: not my format/],
    ["returns a function", "return [{ name: 'x', type: 'end-mill', unit: 'mm', diameter: 3, f() {} }];", /^Test importer: .*could not be cloned/],
    ["returns a promise", "return Promise.resolve([]);", /^Test importer: .*could not be cloned/],
    ["returns nothing", "return undefined;", /did not return a list/],
    ["returns an object", "return { tools: [] };", /did not return a list/],
    ["reaches for the network", "fetch('https://example.com'); return [];", /^Test importer: .*fetch is not defined/],
  ])("a hostile or broken importer that %s is refused with a reason", async (_what, body, msg) => {
    const m = manager();
    await m.install(importerFile(body));
    await expect(readToolFile(importer(), { name: "a.tst", bytes: new Uint8Array(4) })).rejects.toThrow(msg);
  });

  test("an importer that loops forever is stopped by the time limit", async () => {
    const m = manager(300);
    await m.install(importerFile("for (;;) {}"));
    await expect(readToolFile(importer(), { name: "a.tst", bytes: new Uint8Array(4) })).rejects.toThrow(
      /^Test importer: .*timed out/,
    );
  });
});

describe("the Vectric importer on the committed fixture", () => {
  const read = async () => {
    const m = manager();
    await m.install(VECTRIC);
    return readToolFile(importer("plugin:rapidcam.vectric-tools/vtdb"), { name: "vectric-sample.vtdb", bytes: FIXTURE });
  };

  test("reads every tool, in Vectric's tree order, and skips the type RapidCAM has no tool for", async () => {
    const r = await read();
    expect(r.items).toHaveLength(65);
    expect(r.items.slice(0, 3).map((t) => t.name)).toEqual(["Sample 6 mm upcut", '1/4" downcut', "Bulk end mill 1"]);
    expect(r.skipped).toEqual([
      { index: 2, name: "5 mm drill", reason: expect.stringMatching(/type "Vectric tool type 6"/) },
    ]);
  });

  test("a row from before tool_number existed, with its notes on overflow pages, reads whole", async () => {
    const t = (await read()).items[0];
    expect(t).toMatchObject({ diameter: 6, flutes: 2, vendor: "Sample Bits Co", feedrate: 1200, spindleSpeed: 16000 });
    expect(t.originalNumber).toBeUndefined();
    expect(t.note).toBe("Flat end mills · feeds for Hardwood (1 of 2 materials)");
  });

  test("inch geometry and in/min feeds, mm/sec feeds, name fields, V-bit and tapered tips", async () => {
    const byName = new Map((await read()).items.map((t) => [t.name, t]));
    const inch = byName.get('1/4" downcut')!;
    expect(inch.unit).toBe("in");
    expect(inch.diameter).toBeCloseTo(6.35, 9);
    expect(inch.feedrate).toBeCloseTo(1524, 9);
    expect(inch.originalNumber).toBe(2);
    const ball = byName.get("ball-nose 3 mm")!; // "{Tool Type} {Diameter} {Units Short}"
    expect(ball).toMatchObject({ toolType: "ball-nose", diameter: 3, feedrate: 1500, plungeRate: 600 });
    expect(byName.get("60° V-bit")).toMatchObject({ toolType: "v-bit", vAngle: 60, tipDiameter: 0, diameter: 12.7 });
    expect(byName.get("Tapered ball 0.5 mm tip")).toMatchObject({ toolType: "tapered-ball-nose", vAngle: 7.2, tipDiameter: 0.5 });
  });

  test.each([
    ["is not SQLite", new TextEncoder().encode("hello, not a database at all, not at all"), /not a SQLite file/],
    ["is cut short", FIXTURE.slice(0, 3000), /does not have|cannot read|not valid|broken/],
    ["is empty", new Uint8Array(0), /not a SQLite file/],
  ])("a file that %s is refused with the plugin's reason", async (_what, bytes, msg) => {
    const m = manager();
    await m.install(VECTRIC);
    await expect(
      readToolFile(importer("plugin:rapidcam.vectric-tools/vtdb"), { name: "x.vtdb", bytes }),
    ).rejects.toThrow(msg);
  });
});

describe("plugin-check", () => {
  test("without a file it lists the importer and says how to give it one", async () => {
    const r = await checkPluginSource(VECTRIC);
    expect(r.ok).toBe(true);
    const text = formatPluginCheck(r);
    expect(text).toContain("tool importer Vectric tool database  [vtdb]  reads .vtdb");
    expect(text).toContain("--tools <file>");
  });

  test("with a file it reports what the import preview would offer, and what it skips", async () => {
    const r = await checkPluginSource(VECTRIC, { toolsFile: { name: "vectric-sample.vtdb", bytes: FIXTURE } });
    if (!r.ok) throw new Error(r.error);
    expect(r.importers[0].read?.tools).toHaveLength(65);
    const text = formatPluginCheck(r);
    expect(text).toContain("vectric-sample.vtdb: 65 tools to import, 1 skipped");
    expect(text).toContain('1/4" downcut: end-mill 6.35 mm, feed 1524 plunge 508 mm/min, 18000 rpm; T2');
    expect(text).toMatch(/skipped #3 \(5 mm drill\): type "Vectric tool type 6"/);
    // plugin-check uninstalls what it checked.
    expect(importersFor("x.vtdb")).toEqual([]);
  });

  test("a file the importer cannot read is a readError, not a crash", async () => {
    const r = await checkPluginSource(VECTRIC, { toolsFile: { name: "x.vtdb", bytes: new Uint8Array(10) } });
    if (!r.ok) throw new Error(r.error);
    expect(r.importers[0].readError).toMatch(/not a SQLite file/);
  });
});

describe("the guide", () => {
  test("its example importer installs and reads what it says it reads", async () => {
    const guide = readFileSync("docs/plugins.md", "utf8");
    const section = guide.slice(guide.indexOf("## Tool library importers"));
    const code = /```js\n([\s\S]*?)```/.exec(section)![1];
    const r = await checkPluginSource(code, {
      toolsFile: { name: "lib.atl", bytes: new TextEncoder().encode("Downcut 6,6,1800\nBall 3,3,1200\n") },
    });
    if (!r.ok) throw new Error(r.error);
    expect(r.importers[0].read?.tools.map((t) => [t.name, t.diameter, t.feedrate])).toEqual([
      ["Downcut 6", 6, 1800],
      ["Ball 3", 3, 1200],
    ]);
  });
});
