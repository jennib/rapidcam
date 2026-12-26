// @vitest-environment happy-dom
/**
 * M1 slice 4: the project's material, and the feeds and speeds published for it.
 *
 * Choosing a material WRITES Sienci Labs' published numbers into the job's
 * tools and toolpaths (`cam/applyMaterial.ts`); tools that join the job later
 * take them on the way in (`adoptTool`/`embedTool`/`libraryInJob`). So every
 * check here reads the surface a person cuts from: the job's tool copy, the
 * toolpath, the posted program, pre-flight, the saved file, and the controls.
 */

import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { applyMaterial } from "../src/cam/applyMaterial";
import { generateGCode } from "../src/cam/gcode";
import { buildLintContext, lintGCode } from "../src/cam/lint";
import {
  MATERIAL_IDS,
  NEAREST_SIZE,
  PUBLISHED_CUTS,
  publishedCutFor,
  toolForMaterial,
} from "../src/cam/materials";
import { loadLibrary, saveLibrary } from "../src/cam/toolLibrary";
import { adoptTool, embedTool, libraryInJob } from "../src/cam/toolPick";
import type { CAMOperation, ToolDef } from "../src/cam/types";
import { StorageKeys } from "../src/core/storageKeys";
import { GENERATORS, runGenerator } from "../src/generators/index";
import { createToolDefFromImport } from "../src/io/fusionToolsImport";
import { applyFile, parseRcam, type RcamFile, serializeDoc } from "../src/io/fileio";
import { CADDocument, isLaser, isTufting } from "../src/model/document";
import { RectEntity } from "../src/model/entities";
import { startingTool } from "../src/ui/camBar/dialog/opDialogState";
import { lintMessage } from "../src/ui/lintMessages";
import { closeAllModals } from "../src/ui/modal";
import { openNewProjectDialog } from "../src/ui/newProjectDialog";
import { SettingsBar } from "../src/ui/settingsBar";
import { mountCamBar } from "./support/camBar";

const EM_18 = "builtin-em-3175"; // 1/8" end mill, T1
const EM_14 = "builtin-em-635"; // 1/4" end mill, T2
const VBIT_60 = "builtin-vbit-60"; // T3
const EM_3 = "builtin-em-3"; // 3mm end mill, T8
const EM_6 = "builtin-em-6"; // 6mm end mill, T9

let library: ToolDef[];
beforeEach(() => {
  localStorage.clear();
  library = loadLibrary();
});
afterEach(() => {
  closeAllModals();
  document.body.innerHTML = "";
});

const lib = (id: string): ToolDef => {
  const t = library.find((x) => x.id === id);
  if (!t) throw new Error(`no ${id} in the library`);
  return t;
};

const endMill = (diameter: number, flutes?: number): ToolDef => ({
  id: `em-${diameter}-${flutes}`,
  name: `${diameter}mm`,
  toolType: "end-mill",
  diameter,
  ...(flutes !== undefined ? { flutes } : {}),
  feedrate: 999,
  plungeRate: 99,
  spindleSpeed: 9999,
  safeZ: 5,
});

/** A finger box with its toolpaths, made from the library a new user has. */
function fingerBox(unit: "mm" | "in" = "mm"): CADDocument {
  const doc = new CADDocument({ width: 600, height: 600 }, unit);
  runGenerator(doc, GENERATORS["finger-box"], {}, { createOps: true, library });
  return doc;
}

const jobTool = (doc: CADDocument, id: string): ToolDef => {
  const t = doc.tools.find((x) => x.id === id);
  if (!t) throw new Error(`no ${id} in the job`);
  return t;
};

function findings(doc: CADDocument) {
  return lintGCode(generateGCode(doc.operations, doc), buildLintContext(doc));
}

describe("the published table", () => {
  test("every material has both sizes, single and two flute: sixteen rows, no duplicates", () => {
    const keys = PUBLISHED_CUTS.map((c) => `${c.material}/${c.diameter}/${c.flutes}`);
    expect(new Set(keys).size).toBe(16);
    for (const m of MATERIAL_IDS) expect(PUBLISHED_CUTS.filter((c) => c.material === m)).toHaveLength(4);
  });

  test("the numbers are Sienci's Regular Speed rows as published", () => {
    // Pinned against the source page, so an edit here is a decision and not a slip.
    const at = (material: string, diameter: number, flutes: number) =>
      PUBLISHED_CUTS.find((c) => c.material === material && c.diameter === diameter && c.flutes === flutes);
    expect(at("softwood", 6.35, 2)).toMatchObject({ feedrate: 2190, plungeRate: 1100, stepdown: 4.1, spindleSpeed: 12000 });
    expect(at("hardwood", 6.35, 2)).toMatchObject({ feedrate: 2190, plungeRate: 1100, stepdown: 1.9, spindleSpeed: 12000 });
    expect(at("hardwood", 3.175, 1)).toMatchObject({ feedrate: 1400, plungeRate: 700, stepdown: 3, spindleSpeed: 22000 });
    expect(at("plastic", 6.35, 2)).toMatchObject({ feedrate: 2640, plungeRate: 1320, stepdown: 0.7, spindleSpeed: 10000 });
    expect(at("aluminium", 3.175, 2)).toMatchObject({ feedrate: 1080, plungeRate: 540, stepdown: 0.3, spindleSpeed: 17000 });
  });
});

describe("which tools have published numbers", () => {
  test("a 1/4\" and a 1/8\" end mill with a known flute count", () => {
    expect(publishedCutFor(endMill(6.35, 2), "hardwood")?.size).toBe('1/4"');
    expect(publishedCutFor(endMill(3.175, 2), "hardwood")?.size).toBe('1/8"');
    expect(publishedCutFor(endMill(3.175, 1), "hardwood")).toMatchObject({ flutes: 1, spindleSpeed: 22000 });
  });

  test("the metric twins take the nearest published size; the next sizes people own do not", () => {
    expect(publishedCutFor(endMill(6, 2), "softwood")?.size).toBe('1/4"');
    expect(publishedCutFor(endMill(3, 2), "softwood")?.size).toBe('1/8"');
    for (const d of [4, 5, 2.5, 8, 12.7]) expect(publishedCutFor(endMill(d, 2), "softwood"), `${d}mm`).toBeUndefined();
    // The band is what the help says it is.
    expect(Math.round(NEAREST_SIZE * 100)).toBe(6);
  });

  test("nothing for an unknown or other flute count, another tool type, or no material", () => {
    expect(publishedCutFor(endMill(6.35), "hardwood")).toBeUndefined();
    expect(publishedCutFor(endMill(6.35, 3), "hardwood")).toBeUndefined();
    expect(publishedCutFor({ ...endMill(6.35, 2), toolType: "ball-nose" }, "hardwood")).toBeUndefined();
    expect(publishedCutFor(endMill(6.35, 2), undefined)).toBeUndefined();
  });

  test("every built-in end mill has two flutes, so each takes a row", () => {
    const ems = library.filter((t) => t.toolType === "end-mill");
    expect(ems.map((t) => t.id).sort()).toEqual([EM_18, EM_14, EM_3, EM_6].sort());
    for (const t of ems) {
      expect(t.flutes, t.id).toBe(2);
      expect(publishedCutFor(t, "plastic"), t.id).toBeDefined();
    }
  });

  test("toolForMaterial changes the numbers, never the cutter", () => {
    const t = toolForMaterial(lib(EM_14), "aluminium");
    expect(t).toMatchObject({ feedrate: 1520, plungeRate: 760, spindleSpeed: 12000, stepdown: 0.3 });
    expect(t).toMatchObject({ id: EM_14, number: 2, diameter: 6.35, safeZ: lib(EM_14).safeZ });
    // A copy: the library's own tool is untouched.
    expect(lib(EM_14).feedrate).toBe(1524);
    // A tool with nothing published is returned as it is.
    expect(toolForMaterial(lib(VBIT_60), "aluminium")).toBe(lib(VBIT_60));
  });
});

describe("choosing a material for a job that has toolpaths", () => {
  test("the finger box's tools and toolpaths take the published numbers, and the program cuts with them", () => {
    const doc = fingerBox("mm");
    const profile = doc.operations.find((o) => o.type === "profile")!;
    const pocket = doc.operations.find((o) => o.type === "pocket")!;
    expect(profile.toolId).toBe(EM_6);
    expect(pocket.toolId).toBe(EM_3);

    const applied = applyMaterial(doc, "hardwood");
    expect(doc.material).toBe("hardwood");
    expect(applied.ops).toContain(profile);
    expect(applied.ops).toContain(pocket);
    // The job's copies: the 6 mm runs the 1/4" row, the 3 mm the 1/8" one.
    expect(jobTool(doc, EM_6)).toMatchObject({ feedrate: 2190, plungeRate: 1100, spindleSpeed: 12000, stepdown: 1.9 });
    expect(jobTool(doc, EM_3)).toMatchObject({ feedrate: 2160, plungeRate: 1080, spindleSpeed: 17000, stepdown: 1.9 });
    expect(profile.stepdown).toBe(1.9);
    expect(pocket.stepdown).toBe(1.9);

    // The surface: what is posted.
    const gcode = generateGCode(doc.operations, doc);
    expect(gcode).toMatch(/S12000\b/);
    expect(gcode).toMatch(/S17000\b/);
    expect(gcode).toMatch(/F2190\b/);
    expect(gcode).toMatch(/Z-1\.90*\b/);
    // Your Tool Library is not the job: it keeps its own numbers.
    expect(loadLibrary().find((t) => t.id === EM_6)!.feedrate).toBe(1500);
  });

  test("control: with no material the same box posts the library's numbers", () => {
    const gcode = generateGCode(fingerBox("mm").operations, fingerBox("mm"));
    expect(gcode).not.toMatch(/F2190\b/);
    expect(gcode).toMatch(/S18000\b/);
  });

  test("switching material re-sets them, a typed depth included; a formula's depth stays", () => {
    const doc = fingerBox("mm");
    const profile = doc.operations.find((o) => o.type === "profile")!;
    const pocket = doc.operations.find((o) => o.type === "pocket")!;
    applyMaterial(doc, "softwood");
    expect(profile.stepdown).toBe(4.1);
    profile.stepdown = 2.5; // typed by hand
    pocket.paramExprs = { ...pocket.paramExprs, stepdown: "stock / 8" };
    pocket.stepdown = 1.25;
    const applied = applyMaterial(doc, "aluminium");
    expect(profile.stepdown).toBe(0.3);
    expect(pocket.stepdown).toBe(1.25);
    expect(applied.formulaDepth).toEqual([pocket]);
    // Its feeds still follow: only the depth is the formula's.
    expect(pocket.feedrate).toBe(1080);
  });

  test("tools with nothing published, and toolpaths off the library, keep theirs and are named", () => {
    const doc = fingerBox("mm");
    const vbit = adoptTool(doc.tools, lib(VBIT_60), undefined);
    const vcarve = { ...doc.operations[0], id: "v", name: "V", type: "engrave", toolId: vbit.id } as CAMOperation;
    const loose = { ...doc.operations[0], id: "loose", name: "Loose", toolId: undefined, feedrate: 777 } as CAMOperation;
    doc.operations.push(vcarve, loose);
    const before = vbit.feedrate;
    const applied = applyMaterial(doc, "hardwood");
    expect(applied.uncovered).toEqual([vbit]);
    expect(applied.unlinked).toEqual([loose]);
    expect(vbit.feedrate).toBe(before);
    expect(loose.feedrate).toBe(777);
  });

  test("an end mill with no flute count is not guessed at", () => {
    const doc = fingerBox("mm");
    delete jobTool(doc, EM_6).flutes;
    const applied = applyMaterial(doc, "hardwood");
    expect(jobTool(doc, EM_6).feedrate).toBe(1500);
    // Named for what is missing, not filed with the tools nothing is published for.
    expect(applied.noFlutes.map((t) => t.id)).toEqual([EM_6]);
    expect(applied.uncovered).toEqual([]);
  });

  test("control: a size nothing is published for is not told to set its flutes", () => {
    const doc = fingerBox("mm");
    // A 4 mm bit with no count would still take no row: setting one changes nothing.
    const four = adoptTool(doc.tools, endMill(4), undefined);
    doc.operations.push({ ...doc.operations[0], id: "four", name: "Four", toolId: four.id } as CAMOperation);
    const applied = applyMaterial(doc, "hardwood");
    expect(applied.uncovered).toEqual([four]);
    expect(applied.noFlutes).toEqual([]);
  });

  test("Not set changes nothing", () => {
    const doc = fingerBox("mm");
    applyMaterial(doc, "hardwood");
    const applied = applyMaterial(doc, undefined);
    expect(doc.material).toBeUndefined();
    expect(applied.ops).toEqual([]);
    expect(jobTool(doc, EM_6).feedrate).toBe(2190);
  });

  test("undo puts the tools, the toolpaths and the material back", () => {
    const doc = fingerBox("mm");
    const before = doc.snapshot();
    applyMaterial(doc, "plastic");
    doc.restore(before);
    expect(doc.material).toBeUndefined();
    expect(jobTool(doc, EM_6).feedrate).toBe(1500);
    expect(doc.operations.find((o) => o.type === "profile")!.feedrate).toBe(1500);
  });
});

describe("tools that join a job with a material", () => {
  test("a generator's toolpaths start on the published numbers", () => {
    const doc = new CADDocument({ width: 600, height: 600 }, "in");
    applyMaterial(doc, "hardwood");
    runGenerator(doc, GENERATORS["finger-box"], {}, { createOps: true, library });
    const profile = doc.operations.find((o) => o.type === "profile")!;
    expect(profile.toolId).toBe(EM_14);
    expect(jobTool(doc, EM_14)).toMatchObject({ feedrate: 2190, spindleSpeed: 12000, stepdown: 1.9 });
    expect(profile.stepdown).toBe(1.9);
    expect(generateGCode(doc.operations, doc)).toMatch(/S12000\b/);
  });

  test("a new toolpath's starting tool shows what the job will cut", () => {
    const doc = new CADDocument({ width: 300, height: 200 });
    doc.material = "softwood";
    const start = startingTool(doc, "end-mill", library);
    expect(start).toMatchObject({ toolId: EM_3, feedrate: 2160, spindleSpeed: 17000, stepdown: 4.1 });
    // And the job's copy it links to says the same, so the dialog and the post agree.
    expect(jobTool(doc, EM_3).feedrate).toBe(2160);
  });

  test("a new toolpath on the bit already in the job starts at that bit's depth per pass", () => {
    const doc = fingerBox("mm");
    applyMaterial(doc, "plastic");
    // The bit in the spindle: the last end-mill toolpath's.
    const last = [...doc.operations].reverse().find((o) => o.toolType === "end-mill")!;
    const start = startingTool(doc, "end-mill", library)!;
    expect(start.toolId).toBe(last.toolId);
    // Plastic: 0.7 for the 1/4" row (the 6 mm), 1.0 for the 1/8" (the 3 mm).
    const published = last.toolId === EM_6 ? 0.7 : 1;
    expect(jobTool(doc, last.toolId!).stepdown).toBe(published);
    expect(start.stepdown).toBe(published);
  });

  test("control: a job tool with no depth per pass of its own leaves the default", () => {
    const doc = fingerBox("mm");
    const start = startingTool(doc, "end-mill", library)!;
    expect(jobTool(doc, start.toolId!).stepdown).toBeUndefined();
    expect(start.stepdown).toBeUndefined();
    // Nor does a zero one: no pass would ever reach depth.
    jobTool(doc, start.toolId!).stepdown = 0;
    expect(startingTool(doc, "end-mill", library)!.stepdown).toBeUndefined();
  });

  test("adopt, embed and the job's view of the library all carry the material", () => {
    const docTools: ToolDef[] = [];
    expect(libraryInJob(library, docTools, "plastic").find((t) => t.id === EM_14)!.feedrate).toBe(2640);
    expect(adoptTool(docTools, lib(EM_14), "plastic").feedrate).toBe(2640);
    // The job's copy stands for an automatic pick...
    expect(adoptTool(docTools, lib(EM_14), "aluminium").feedrate).toBe(2640);
    // ...and Load from Library (embed) replaces it, as it is told to.
    expect(embedTool(docTools, lib(EM_14), "aluminium").feedrate).toBe(1520);
    expect(docTools).toHaveLength(1);
  });
});

describe("pre-flight: a pass deeper than published", () => {
  function boxIn(material: "hardwood" | "aluminium"): { doc: CADDocument; profile: CAMOperation } {
    const doc = fingerBox("mm");
    applyMaterial(doc, material);
    return { doc, profile: doc.operations.find((o) => o.type === "profile")! };
  }

  test("warns on a profile, pocket or engraving deeper per pass than published", () => {
    const { doc, profile } = boxIn("aluminium");
    expect(findings(doc).map((f) => f.code)).not.toContain("deeper-than-published");
    profile.stepdown = 2;
    const f = findings(doc).filter((x) => x.code === "deeper-than-published");
    expect(f).toHaveLength(1);
    expect(f[0].severity).toBe("warning");
    expect(f[0].message).toContain("0.3mm");
    expect(f[0].message).toContain('1/4"');
    expect(lintMessage(f[0])).toContain("Aluminium 6061");
    // The profile back under the limit, so each finding below is the new op's own.
    profile.stepdown = 0.3;
    for (const type of ["pocket", "engrave"] as const) {
      const op = { ...profile, id: `x-${type}`, name: `Deep ${type}`, type, stepdown: 2 };
      doc.operations.push(op);
      const hits = findings(doc).filter((x) => x.code === "deeper-than-published");
      expect(hits.map((x) => x.params?.name), type).toEqual([`Deep ${type}`]);
      doc.operations.pop();
    }
  });

  test("the pass is the smaller of the step down and the whole depth", () => {
    const { doc, profile } = boxIn("hardwood");
    profile.stepdown = 5;
    profile.depth = -1.5; // one 1.5mm pass: under the 1.9 published
    expect(findings(doc).map((x) => x.code)).not.toContain("deeper-than-published");
    profile.depth = -3;
    expect(findings(doc).map((x) => x.code)).toContain("deeper-than-published");
  });

  /**
   * With no material chosen nothing was said at all: a finger joint in 6mm birch ply was
   * cut 4.445mm a pass with a 1/8" bit, and came out about 0.4mm a wall too big.
   */
  test("with no material, warns only past the deepest published for the bit in any material", () => {
    const doc = fingerBox("mm");
    const profile = doc.operations.find((o) => o.type === "profile")!;
    const tool = jobTool(doc, profile.toolId!);
    Object.assign(tool, { diameter: 3.175, flutes: 2 });
    const codes = () => findings(doc).map((x) => x.code);
    profile.depth = -6;

    // 4.1mm is published for this bit in softwood, so it may well be right.
    profile.stepdown = 4.1;
    expect(codes()).not.toContain("deeper-than-any-published");
    profile.stepdown = 4.445;
    const f = findings(doc).filter((x) => x.code === "deeper-than-any-published");
    expect(f).toHaveLength(1);
    expect(f[0].severity).toBe("warning");
    expect(f[0].params).toMatchObject({ pass: "4.45", published: 4.1, size: '1/8"' });
    expect(lintMessage(f[0])).toBe(f[0].message);
    // One warning or the other, never both, and it does not claim a material.
    expect(codes()).not.toContain("deeper-than-published");

    // One shallow pass is not a deep one.
    profile.depth = -3;
    expect(codes()).not.toContain("deeper-than-any-published");
    profile.depth = -6;
    // A bit nothing is published for keeps its own numbers, unquestioned.
    delete tool.flutes;
    expect(codes()).not.toContain("deeper-than-any-published");
    tool.flutes = 2;
    // Doing what it says answers it.
    applyMaterial(doc, "hardwood");
    expect(profile.stepdown).toBe(1.9);
    expect(codes().filter((c) => c.startsWith("deeper-than"))).toEqual([]);
  });
});

describe("the saved file", () => {
  test("the material and a tool's flutes round-trip; not set is omitted", () => {
    const doc = fingerBox("mm");
    expect(serializeDoc(doc, "box")).not.toHaveProperty("material");
    applyMaterial(doc, "hardwood");
    const file = serializeDoc(doc, "box") as RcamFile;
    expect(file.material).toBe("hardwood");
    const back = new CADDocument({ width: 1, height: 1 });
    applyFile(back, JSON.parse(JSON.stringify(file)));
    expect(back.material).toBe("hardwood");
    expect(jobTool(back, EM_6)).toMatchObject({ flutes: 2, feedrate: 2190, stepdown: 1.9 });
  });

  test("a material this version does not know is dropped, and the numbers in the file still stand", () => {
    const doc = fingerBox("mm");
    applyMaterial(doc, "hardwood");
    const file = JSON.parse(JSON.stringify(serializeDoc(doc, "box")));
    file.material = "titanium";
    file.tools[0].flutes = "two";
    const back = new CADDocument({ width: 1, height: 1 });
    applyFile(back, file);
    expect(back.material).toBeUndefined();
    expect(back.tools[0].flutes).toBeUndefined();
    expect(jobTool(back, EM_6).feedrate).toBe(2190);
  });

  test("a file saved before flutes existed: copies of the built-in end mills get theirs on open", () => {
    const file = JSON.parse(JSON.stringify(serializeDoc(fingerBox("mm"), "box")));
    for (const t of file.tools) delete t.flutes;
    const proto = file.tools.find((t: ToolDef) => t.id === EM_6);
    file.tools.push(
      // A built-in re-typed into another cutter, and one of the person's own:
      // theirs, and an unknown count is never guessed.
      { ...proto, id: EM_14, diameter: 4 },
      { ...proto, id: "my-quarter", diameter: 6.35 },
      // A count the file states stands.
      { ...proto, id: EM_18, diameter: 3.175, flutes: 1 },
    );
    const back = new CADDocument({ width: 1, height: 1 });
    applyFile(back, file);
    expect(jobTool(back, EM_6).flutes).toBe(2);
    expect(jobTool(back, EM_3).flutes).toBe(2);
    expect(jobTool(back, EM_14).flutes).toBeUndefined();
    expect(jobTool(back, "my-quarter").flutes).toBeUndefined();
    expect(jobTool(back, EM_18).flutes).toBe(1);
    // So choosing a material now reaches the box's toolpaths.
    const applied = applyMaterial(back, "hardwood");
    expect(applied.noFlutes.map((t) => t.id)).toEqual([]);
    expect(jobTool(back, EM_6).feedrate).toBe(2190);
  });

  test("control: a built-in copy whose size is damaged is not given a count", () => {
    const file = JSON.parse(JSON.stringify(serializeDoc(fingerBox("mm"), "box")));
    for (const t of file.tools) delete t.flutes;
    file.tools.find((t: ToolDef) => t.id === EM_3).diameter = "abc";
    const back = new CADDocument({ width: 1, height: 1 });
    applyFile(back, file);
    expect(jobTool(back, EM_3).flutes).toBeUndefined();
    expect(jobTool(back, EM_6).flutes).toBe(2);
  });

  test("New Project clears it", () => {
    const doc = fingerBox("mm");
    applyMaterial(doc, "hardwood");
    doc.clear();
    expect(doc.material).toBeUndefined();
  });
});

describe("the examples take a material", () => {
  const examplesDir = join(dirname(fileURLToPath(import.meta.url)), "..", "examples");
  const files = readdirSync(examplesDir).filter((f) => f.endsWith(".rcam"));
  const open = (f: string) => {
    const doc = new CADDocument({ width: 1, height: 1 });
    applyFile(doc, parseRcam(readFileSync(join(examplesDir, f), "utf-8")));
    return doc;
  };

  test("every end-mill toolpath of every CNC example is on a tool with a flute count", () => {
    expect(files.length).toBeGreaterThan(20);
    const missing: string[] = [];
    let checked = 0;
    for (const f of files) {
      const doc = open(f);
      if (isLaser(doc.machineKind) || isTufting(doc.machineKind)) continue;
      for (const op of doc.operations) {
        if (op.toolType !== "end-mill") continue;
        checked++;
        const tool = op.toolId ? doc.tools.find((t) => t.id === op.toolId) : undefined;
        if (!tool) missing.push(`${f}: "${op.name}" is on no tool`);
        else if (tool.flutes === undefined) missing.push(`${f}: "${tool.name}" has no flute count`);
      }
    }
    expect(missing).toEqual([]);
    expect(checked).toBeGreaterThan(10);
  });

  test("the drawer example: choosing a material sets its toolpath", () => {
    const doc = open("finger-joint-drawer.rcam");
    const applied = applyMaterial(doc, "softwood");
    expect(applied.ops).toHaveLength(1);
    expect(applied.noFlutes).toEqual([]);
    expect(applied.unlinked).toEqual([]);
    expect(jobTool(doc, "tool-em-quarter")).toMatchObject({ feedrate: 2190, spindleSpeed: 12000, stepdown: 4.1 });
    expect(generateGCode(doc.operations, doc)).toMatch(/S12000\b/);
  });

  test("control: an example still opens with the numbers it was written with", () => {
    const doc = open("enclosure-lid.rcam");
    expect(doc.material).toBeUndefined();
    const feed = (op: CAMOperation) => (op.toolId ? jobTool(doc, op.toolId).feedrate : op.feedrate);
    expect(doc.operations.map(feed)).toEqual([900, 900]);
  });
});

describe("flute counts reach the library", () => {
  test("a library saved before flutes existed: the built-in end mills get 2, once", () => {
    const old = loadLibrary().map((t) => {
      const { flutes: _f, ...rest } = t;
      return t.id === EM_18 ? { ...rest, diameter: 4 } : rest;
    });
    saveLibrary(old);
    localStorage.removeItem(StorageKeys.toolLibraryFlutesBackfilled);
    const lib2 = loadLibrary();
    expect(lib2.find((t) => t.id === EM_14)!.flutes).toBe(2);
    expect(lib2.find((t) => t.id === EM_6)!.flutes).toBe(2);
    // A built-in re-typed into another cutter is the person's: not touched.
    expect(lib2.find((t) => t.id === EM_18)!.flutes).toBeUndefined();
    // After the migration, a count someone cleared stays cleared.
    saveLibrary(lib2.map((t) => (t.id === EM_14 ? { ...t, flutes: undefined } : t)));
    expect(loadLibrary().find((t) => t.id === EM_14)!.flutes).toBeUndefined();
  });

  test("an imported tool keeps its flute count", () => {
    const def = createToolDefFromImport({
      id: "x",
      name: "Imported 1/4",
      toolType: "end-mill",
      diameter: 6.35,
      feedrate: 1000,
      plungeRate: 300,
      spindleSpeed: 18000,
      safeZ: 5,
      unit: "in",
      flutes: 1,
      originalType: "flat end mill",
    });
    expect(def.flutes).toBe(1);
    expect(publishedCutFor(def, "plastic")).toMatchObject({ flutes: 1, feedrate: 1830 });
  });
});

describe("the controls", () => {
  function settings(doc: CADDocument) {
    const host = document.createElement("div");
    document.body.appendChild(host);
    let pushes = 0;
    new SettingsBar(host, doc, () => pushes++, () => {});
    const sel = host.querySelector('[data-testid="project-material"]') as HTMLSelectElement;
    return { host, sel, pushes: () => pushes };
  }
  const pick = (sel: HTMLSelectElement, v: string) => {
    sel.value = v;
    sel.dispatchEvent(new Event("change"));
  };

  test("Project Settings: Type, in the Material group beside the board's thickness", () => {
    const { sel } = settings(new CADDocument({ width: 300, height: 200 }));
    const group = sel.closest(".settings-field-group") as HTMLElement;
    expect(group.querySelector("label")?.textContent).toBe("Type");
    expect([...sel.options].map((o) => o.value)).toEqual(["", ...MATERIAL_IDS]);
    expect(sel.value).toBe("");
    expect(group.title).toContain("Sienci Labs");
  });

  test("choosing one applies it as one undo step and says what it changed", () => {
    const doc = fingerBox("mm");
    const { sel, pushes } = settings(doc);
    pick(sel, "hardwood");
    expect(doc.material).toBe("hardwood");
    expect(pushes()).toBe(1);
    expect(jobTool(doc, EM_6).feedrate).toBe(2190);
    const toast = document.querySelector(".toast")?.textContent ?? "";
    expect(toast).toContain("Hardwood");
    expect(toast).toMatch(/\d+ toolpaths now use/);
    // Choosing the same again is not a change.
    pick(sel, "hardwood");
    expect(pushes()).toBe(1);
  });

  test("a tool with no flute count: the notice says so and how to fix it", () => {
    const doc = fingerBox("mm");
    delete jobTool(doc, EM_6).flutes;
    const { sel } = settings(doc);
    pick(sel, "hardwood");
    const toast = document.querySelector(".toast")?.textContent ?? "";
    expect(toast).toContain("T9 6mm End Mill");
    expect(toast).toContain("no flute count");
    expect(toast).toContain("Load from Library");
    // Not blamed on the table: 6 mm runs the 1/4" row once its count is known.
    expect(toast).not.toContain("Nothing published");
  });

  test("hidden on a laser", () => {
    const doc = new CADDocument({ width: 300, height: 200 });
    doc.machineKind = "laser";
    const { sel } = settings(doc);
    expect((sel.closest(".settings-field-group") as HTMLElement).style.display).toBe("none");
  });

  test("New Project asks for it, and Save as default remembers it", () => {
    const onConfirm = vi.fn();
    openNewProjectDialog({}, onConfirm);
    const sel = document.querySelector('[data-testid="new-project-material"]') as HTMLSelectElement;
    expect([...sel.options].map((o) => o.value)).toEqual(["", ...MATERIAL_IDS]);
    sel.value = "plastic";
    const create = [...document.querySelectorAll("button")].find((b) => b.textContent === "Create Project");
    create?.click();
    expect(onConfirm.mock.calls[0][0].material).toBe("plastic");
  });

  test("the toolpath dialog names the published row it runs", () => {
    const doc = new CADDocument({ width: 300, height: 200 });
    doc.add(new RectEntity({ x: 0, y: 0 }, { x: 100, y: 100 }));
    doc.material = "hardwood";
    const host = document.createElement("div");
    document.body.appendChild(host);
    mountCamBar(host, doc);
    const add = [...host.querySelectorAll("button.cam-add-btn")].find((b) => b.textContent?.includes("Add Toolpath"));
    (add as HTMLButtonElement).click();
    const dialog = document.querySelector(".tp-dialog") as HTMLElement;
    const note = dialog.querySelector('[data-testid="toolpath-material-note"]') as HTMLElement;
    expect(note.style.display).not.toBe("none");
    expect(note.textContent).toContain('1/8" end mill with 2 flutes');
    expect(note.textContent).toContain("Hardwood");
    const field = (label: string) =>
      [...dialog.querySelectorAll(".tp-field")].find((f) => f.querySelector("label")?.textContent?.startsWith(label));
    expect(Number((field("Feed")!.querySelector("input") as HTMLInputElement).value)).toBeCloseTo(2160, 6);
    expect(Number((field("Stepdown")!.querySelector("input") as HTMLInputElement).value)).toBeCloseTo(1.9, 6);
  });

  test("Load from Library shows the job's copy, the one it will post", () => {
    const doc = new CADDocument({ width: 300, height: 200 });
    doc.add(new RectEntity({ x: 0, y: 0 }, { x: 100, y: 100 }));
    doc.material = "plastic";
    const host = document.createElement("div");
    document.body.appendChild(host);
    mountCamBar(host, doc);
    const add = [...host.querySelectorAll("button.cam-add-btn")].find((b) => b.textContent?.includes("Add Toolpath"));
    (add as HTMLButtonElement).click();
    const dialog = document.querySelector(".tp-dialog") as HTMLElement;
    const field = (label: string) =>
      [...dialog.querySelectorAll(".tp-field")].find((f) => f.querySelector("label")?.textContent?.startsWith(label));
    const note = dialog.querySelector('[data-testid="toolpath-material-note"]') as HTMLElement;
    // A feed typed by hand makes the toolpath's numbers its own: no source to name.
    const feed = field("Feed")!.querySelector("input") as HTMLInputElement;
    feed.value = "1234";
    feed.dispatchEvent(new Event("change"));
    expect(note.style.display).toBe("none");
    const load = [...dialog.querySelectorAll("button")].find((b) => b.textContent === "Load from Library");
    (load as HTMLButtonElement).click();
    const quarter = [...dialog.querySelectorAll<HTMLElement>(".tp-lib-row")].find((r) => r.textContent?.includes('1/4" End Mill'));
    quarter!.click();
    const rpm = Number((field("Spindle")!.querySelector("input") as HTMLInputElement).value);
    expect(rpm).toBe(10000);
    expect(jobTool(doc, EM_14).spindleSpeed).toBe(10000);
    expect(note.style.display).not.toBe("none");
    expect(note.textContent).toContain('1/4" end mill');
  });

  test("a job tool with no flute count: the toolpath note says how to fix it", () => {
    const doc = fingerBox("mm");
    doc.material = "hardwood";
    for (const t of doc.tools) delete t.flutes;
    const host = document.createElement("div");
    document.body.appendChild(host);
    mountCamBar(host, doc);
    const add = [...host.querySelectorAll("button.cam-add-btn")].find((b) => b.textContent?.includes("Add Toolpath"));
    (add as HTMLButtonElement).click();
    const note = document.querySelector('.tp-dialog [data-testid="toolpath-material-note"]') as HTMLElement;
    expect(note.style.display).not.toBe("none");
    expect(note.textContent).toContain("no flute count");
    expect(note.textContent).toContain("Load from Library");
  });

  test("a second toolpath on the job's bit shows that bit's depth per pass", () => {
    const doc = fingerBox("mm");
    applyMaterial(doc, "plastic");
    const last = [...doc.operations].reverse().find((o) => o.toolType === "end-mill")!;
    const host = document.createElement("div");
    document.body.appendChild(host);
    mountCamBar(host, doc);
    const add = [...host.querySelectorAll("button.cam-add-btn")].find((b) => b.textContent?.includes("Add Toolpath"));
    (add as HTMLButtonElement).click();
    const dialog = document.querySelector(".tp-dialog") as HTMLElement;
    const field = [...dialog.querySelectorAll(".tp-field")].find((f) =>
      f.querySelector("label")?.textContent?.startsWith("Stepdown"),
    );
    const value = Number((field!.querySelector("input") as HTMLInputElement).value);
    expect(value).toBeCloseTo(last.toolId === EM_6 ? 0.7 : 1, 6);
  });

  test("control: no material, no note", () => {
    const doc = new CADDocument({ width: 300, height: 200 });
    doc.add(new RectEntity({ x: 0, y: 0 }, { x: 100, y: 100 }));
    const host = document.createElement("div");
    document.body.appendChild(host);
    mountCamBar(host, doc);
    const add = [...host.querySelectorAll("button.cam-add-btn")].find((b) => b.textContent?.includes("Add Toolpath"));
    (add as HTMLButtonElement).click();
    const note = document.querySelector('[data-testid="toolpath-material-note"]') as HTMLElement;
    expect(note.style.display).toBe("none");
  });
});
