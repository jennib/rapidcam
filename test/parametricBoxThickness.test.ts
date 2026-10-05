// @vitest-environment happy-dom
/**
 * The flagship parametric example must follow the ONE edit it advertises.
 *
 * "Move from 6 mm ply to 12 and every joint re-solves itself" is on the hub's landing
 * page, and the box is the example that carries it. Found by doing exactly that in the
 * real app while writing a guide: the end panel resized (102 → 96 mm) and the profile
 * kept cutting 9.5 mm into 12 mm ply. Pre-flight caught it (tabs on, cut never frees
 * the part), but a demo whose one edit needs a second manual fix is not a demo of
 * "the part follows". The depth is now `-(stock + 0.5)` through `paramExprs`, the same
 * binding box-joint-tab-slot uses.
 *
 * This runs the path the app runs when the thickness changes (evaluate the
 * expressions, solve) and then POSTS the program, because an expression that updates
 * a number nothing reads would pass a check on the number alone.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { postPrograms } from "../src/cam/postPrograms";
import { applyFile, type RcamFile } from "../src/io/fileio";
import { builtinContext, CADDocument } from "../src/model/document";
import { evaluateAll } from "../src/model/variables";
import { solve } from "../src/solver/solver";

const load = (mutate?: (doc: CADDocument) => void): CADDocument => {
  const doc = new CADDocument({ width: 10, height: 10 });
  applyFile(doc, JSON.parse(readFileSync("examples/parametric-box.rcam", "utf8")) as RcamFile);
  mutate?.(doc);
  return doc;
};

/** What the app does when Project Settings → Stock thickness changes. */
function setThickness(doc: CADDocument, t: number): void {
  doc.stockThickness = t;
  evaluateAll(doc.variables, doc.dimensions, doc.displayUnit, builtinContext(doc), doc.operations);
  solve(doc);
}

/** The deepest Z any move in the program reaches (mm, below the top of the stock). */
function deepestZ(gcode: string): number {
  let min = 0;
  for (const line of gcode.split("\n")) {
    const code = line.split(";")[0];
    if (!/^G[01]\b/.test(code.trim())) continue;
    const m = /\bZ(-?\d+(?:\.\d+)?)/.exec(code);
    if (m) min = Math.min(min, Number(m[1]));
  }
  return min;
}

const endPanelWidth = (doc: CADDocument): number => {
  const d = doc.dimensions.find((x) => x.expr === "boxD - 2 * stock");
  if (!d) throw new Error("the end panel's width dimension is gone");
  return d.value;
};

const post = (doc: CADDocument) =>
  postPrograms(doc, "box", { postProcessor: "grbl", hasToolChanger: false }).programs[0];

describe("parametric-box.rcam follows the material thickness", () => {
  it("starts as the file says: 9 mm ply, cut to −9.5", () => {
    const doc = load();
    expect(doc.stockThickness).toBe(9);
    expect(doc.operations[0].depth).toBe(-9.5);
    expect(endPanelWidth(doc)).toBe(102);
  });

  // Perturb the ONE input and re-check everything that should follow it: this is
  // the suite's usual blind spot (it only asserts freshly built state).
  for (const t of [3, 6, 9, 12, 18]) {
    it(`at ${t} mm: the end panel is ${120 - 2 * t}, the cut is −${t + 0.5}, and the posted program goes all the way through`, () => {
      const doc = load();
      setThickness(doc, t);

      expect(endPanelWidth(doc)).toBeCloseTo(120 - 2 * t, 6);
      expect(doc.operations[0].depth).toBeCloseTo(-(t + 0.5), 6);

      const p = post(doc);
      expect(deepestZ(p.gcode)).toBeCloseTo(-(t + 0.5), 6);
      expect(p.lint.filter((f) => f.severity === "error").map((f) => f.code)).toEqual([]);
    });
  }

  it("changing a variable still resizes the panels and leaves the cut depth alone", () => {
    const doc = load();
    doc.variables.find((v) => v.name === "boxW")!.expr = "220";
    evaluateAll(
      doc.variables,
      doc.dimensions,
      doc.displayUnit,
      builtinContext(doc),
      doc.operations,
    );
    solve(doc);
    expect(doc.dimensions.filter((d) => d.expr === "boxW").every((d) => d.value === 220)).toBe(
      true,
    );
    expect(doc.operations[0].depth).toBe(-9.5);
  });

  it("the control: without the binding the cut stays at −9.5 in 12 mm ply and pre-flight objects", () => {
    // This is the defect as it was shipped. If it stops failing, the checks above
    // have stopped being able to see it.
    const doc = load((d) => {
      delete d.operations[0].paramExprs;
    });
    setThickness(doc, 12);
    expect(doc.operations[0].depth).toBe(-9.5);
    const p = post(doc);
    expect(deepestZ(p.gcode)).toBeCloseTo(-9.5, 6);
    expect(p.lint.some((f) => f.severity === "error")).toBe(true);
  });

  it("ships the binding in the file, so a person opening it gets the behaviour", () => {
    const file = JSON.parse(readFileSync("examples/parametric-box.rcam", "utf8")) as RcamFile;
    const op = (file.operations ?? [])[0] as { paramExprs?: Record<string, string> };
    expect(op.paramExprs).toEqual({ depth: "-(stock + 0.5)" });
  });
});
