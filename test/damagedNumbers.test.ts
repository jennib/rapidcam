/**
 * A file whose settings are not numbers. Found by breaking the bundled
 * examples one field at a time: a depth of "NaN", a tool diameter of "abc", a
 * lead-in of `{}` all opened without a word and came out in the program as
 * `G1 ZNaN`, `T2 dia NaNmm`, `G0 XNaN YNaN` — which a controller stops on,
 * part-way through the cut.
 *
 * Two layers, tested apart because each covers what the other cannot:
 *  - on open, a top-level operation or tool setting that is not a number is
 *    set to its default and named (`damagedNumbers`);
 *  - pre-flight refuses any program word whose value is not a number
 *    (`invalid-number`), wherever the value came from.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { generateGCode } from "../src/cam/gcode";
import { buildLintContext, lintGCode } from "../src/cam/lint";
import { DEFAULTS } from "../src/cam/types";
import {
  applyFile,
  damagedList,
  damagedNumbers,
  parseRcam,
  type RcamFile,
} from "../src/io/fileio";
import { CADDocument } from "../src/model/document";
import { solve } from "../src/solver/solver";

const example = (name: string) => JSON.parse(readFileSync(`examples/${name}`, "utf8"));

function post(file: RcamFile): { doc: CADDocument; program: string } {
  const doc = new CADDocument({ width: 100, height: 100 });
  applyFile(doc, parseRcam(JSON.stringify(file)));
  solve(doc);
  return { doc, program: generateGCode(doc.operations, doc) };
}

const NOT_A_NUMBER = /[A-Z](NaN|-?Infinity|undefined|null)\b/;
const codeOnly = (program: string) =>
  program
    .split("\n")
    .map((l) => l.replace(/;.*$/, "").replace(/\(.*?\)/g, ""))
    .join("\n");

describe("on open, a setting that is not a number gets its default", () => {
  // Each case is one the probe found reaching the program.
  const cases: [string, (f: any) => void, string][] = [
    ["block-hole-pattern.rcam", (f) => (f.operations[1].peckDepth = "NaN"), "peckDepth"],
    ["block-hole-pattern.rcam", (f) => (f.tools[1].diameter = "NaN"), "diameter"],
    ["box-joint-tab-slot.rcam", (f) => (f.operations[0].diameter = "NaN"), "diameter"],
    ["enclosure-lid.rcam", (f) => (f.operations[1].toolNumber = "NaN"), "toolNumber"],
    ["flip-spacer-block.rcam", (f) => (f.operations[2].depth = "NaN"), "depth"],
    ["flip-spacer-block.rcam", (f) => (f.tools[0].spindleSpeed = null), "spindleSpeed"],
    ["mounting-plate-cam.rcam", (f) => (f.tools[0].tipAngle = {}), "tipAngle"],
    ["block-hole-pattern.rcam", (f) => (f.tools[0].feedrate = []), "feedrate"],
  ];
  for (const [file, breakIt, field] of cases) {
    it(`${file}: ${field}`, () => {
      const f = example(file);
      expect(codeOnly(post(f).program)).not.toMatch(NOT_A_NUMBER); // control: the example is clean
      breakIt(f);
      expect(damagedNumbers(f).map((d) => d.field)).toEqual([field]);
      const { program } = post(f);
      expect(program).not.toMatch(/NaN|Infinity|undefined/);
    });
  }

  it("names the toolpath or tool the setting belongs to", () => {
    const f = example("flip-spacer-block.rcam");
    f.operations[2].depth = "abc";
    f.tools[0].spindleSpeed = null;
    const names = damagedNumbers(f).map((d) => `${d.where}/${d.field}`);
    expect(names).toEqual([`${f.operations[2].name}/depth`, `tool ${f.tools[0].name}/spindleSpeed`]);
  });

  it("a setting the file leaves out is not damaged: older files predate it", () => {
    const f = example("flip-spacer-block.rcam");
    delete f.operations[0].stepdown;
    delete f.tools[0].vAngle;
    expect(damagedNumbers(f)).toEqual([]);
  });

  // Recents and the draft are kept in IndexedDB, whose copy KEEPS a key whose value
  // is undefined, where a file on disk (JSON) drops it. An operation the toolpath
  // dialog wrote has two dozen of those, and reopening a recent named every one of
  // them as damaged and "set to its default".
  describe("a setting stored as undefined, as a reopened recent has them, was never set", () => {
    const NUMBERS = Object.entries(DEFAULTS).flatMap(([k, v]) => (typeof v === "number" ? [k] : []));
    /** `f` as IndexedDB hands it back: every number it leaves out is there, undefined. */
    const fromRecents = (f: any) => {
      const copy = structuredClone(f);
      for (const op of copy.operations) for (const k of NUMBERS) if (!(k in op)) op[k] = undefined;
      for (const tool of copy.tools)
        for (const k of ["vAngle", "tipDiameter", "tipAngle", "number", "flutes"])
          if (!(k in tool)) tool[k] = undefined;
      return structuredClone(copy) as RcamFile;
    };
    const load = (file: RcamFile) => {
      const doc = new CADDocument({ width: 100, height: 100 });
      applyFile(doc, file);
      return doc;
    };

    it("is not reported, and the operations load as the file has them", () => {
      const f = example("flip-spacer-block.rcam");
      delete f.operations[0].stepdown;
      delete f.operations[0].side;
      const recent = fromRecents(f) as any;
      recent.operations[0].side = undefined;
      expect("stepdown" in recent.operations[0]).toBe(true); // control: the key is there
      expect(Object.keys(recent.operations[0]).length).toBeGreaterThan(
        Object.keys(f.operations[0]).length + 10,
      );
      expect(damagedNumbers(recent)).toEqual([]);

      const [a, b] = [load(f), load(recent)];
      // toEqual reads an undefined key as an absent one, which is the point.
      expect(b.operations).toEqual(a.operations);
      expect(b.tools).toEqual(a.tools);
      expect(b.operations[0].stepdown).toBe(DEFAULTS.stepdown);
      expect(b.operations[0].side).toBe("outside");
    });

    it("a setting that really is damaged is still reported and replaced", () => {
      const recent = fromRecents(example("flip-spacer-block.rcam")) as any;
      recent.operations[0].depth = Number.NaN;
      recent.operations[1].feedrate = null;
      expect(damagedNumbers(recent).map((d) => d.field)).toEqual(["depth", "feedrate"]);
      expect(load(recent).operations[0].depth).toBe(DEFAULTS.depth);
    });
  });

  it("the message lists settings under their toolpath, and stops after a few", () => {
    const d = (where: string, ...fields: string[]) => fields.map((field) => ({ where, field }));
    expect(damagedList(d("Profile", "depth", "feedrate"))).toBe('"Profile" depth, feedrate');
    expect(damagedList([...d("Profile", "depth"), ...d("tool Bit", "diameter")])).toBe(
      '"Profile" depth; "tool Bit" diameter',
    );
    expect(damagedList(d("P", "a", "b", "c", "d", "e", "f"))).toBe('"P" a, b, c, d, e, f'); // six fit
    expect(damagedList([...d("P", "a", "b", "c", "d"), ...d("Q", "e", "f", "g")])).toBe(
      '"P" a, b, c, d; "Q" e, f, …',
    );
  });

  it("a damaged stock thickness becomes the default; an absent one keeps restore's rule", () => {
    const f = example("block-hole-pattern.rcam");
    f.stockThickness = "thick";
    expect(damagedNumbers(f)).toEqual([{ where: "stock", field: "thickness" }]);
    expect(post(f).doc.stockThickness).toBe(10);

    const g = example("block-hole-pattern.rcam");
    delete g.stockThickness;
    const doc = new CADDocument({ width: 100, height: 100 });
    doc.stockThickness = 18;
    applyFile(doc, parseRcam(JSON.stringify(g)));
    expect(doc.stockThickness).toBe(18);
  });
});

describe("pre-flight: a program word that is not a number", () => {
  const ctx = () => buildLintContext(new CADDocument({ width: 100, height: 100 }));
  const finding = (program: string) => lintGCode(program, ctx()).find((x) => x.code === "invalid-number");

  it("is an error naming the first word and its line", () => {
    const f = finding("G21\nG0 Z5\nG1 X10 Y10 F600\nG1 ZNaN F120\nG1 X5 FNaN\n");
    expect(f?.severity).toBe("error");
    expect(f?.params).toEqual({ count: 2, word: "ZNaN", line: 4 });
  });

  it("ignores the same text inside a comment", () => {
    expect(finding("; Tools: T1 dia NaNmm EndMill\n(T2 dia NaNmm)\nG0 Z5\n")).toBeUndefined();
  });

  it("catches what the open-time repair cannot reach: a damaged NESTED setting", () => {
    // A lead-in written as `{}`: its length is not a top-level number, so open
    // does not repair it, and the program walks to `G0 XNaN YNaN`.
    const f = example("mounting-plate-cam.rcam");
    f.operations[1].leadIn.length = {};
    const { doc, program } = post(f);
    expect(program).toMatch(/XNaN/);
    const found = lintGCode(program, buildLintContext(doc)).find((x) => x.code === "invalid-number");
    expect(found?.severity).toBe("error");
  });
});
