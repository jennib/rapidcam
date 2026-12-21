import { describe, expect, test } from "vitest";
import { applyFile, damagedNumbers, serializeDoc, type RcamFile } from "../src/io/fileio";
import { mergeRcam } from "../src/io/rcamMerge";
import { builtinContext, CADDocument, DEFAULT_FIT_ALLOWANCE } from "../src/model/document";
import { varMap } from "../src/model/variables";
import { evalExpr } from "../src/core/expr";

/**
 * The project's joint fit allowance: one figure, stored with the project, that
 * every generated joint's clearance follows through the `fit` keyword.
 */

const fresh = () => new CADDocument({ width: 200, height: 100 });

describe("the fit keyword", () => {
  test("reads the project's fit allowance, under each of its names", () => {
    const doc = fresh();
    doc.fitAllowance = 0.25;
    const vm = varMap(doc.variables, builtinContext(doc));
    expect(evalExpr("fit", vm)).toBe(0.25);
    expect(evalExpr("fit_allowance", vm)).toBe(0.25);
    expect(evalExpr("fitAllowance", vm)).toBe(0.25);
    expect(evalExpr("stock + fit", vm)).toBeCloseTo(doc.stockThickness + 0.25, 9);
  });

  test("a user variable called fit still wins, as for every built-in", () => {
    const doc = fresh();
    doc.fitAllowance = 0.25;
    doc.variables.push({ id: "v1", name: "fit", expr: "2", value: 2 });
    expect(evalExpr("fit", varMap(doc.variables, builtinContext(doc)))).toBe(2);
  });
});

describe("in the .rcam file", () => {
  test("a new document starts at the default and does not write it", () => {
    const doc = fresh();
    expect(doc.fitAllowance).toBe(DEFAULT_FIT_ALLOWANCE);
    expect("fitAllowance" in serializeDoc(doc, "t")).toBe(false);
  });

  test("a changed allowance is written and read back", () => {
    const doc = fresh();
    doc.fitAllowance = 0.3;
    const file = serializeDoc(doc, "t");
    expect(file.fitAllowance).toBe(0.3);
    const back = fresh();
    applyFile(back, JSON.parse(JSON.stringify(file)) as RcamFile);
    expect(back.fitAllowance).toBe(0.3);
  });

  test("a file from before the field opens at the default, not at the last document's", () => {
    const doc = fresh();
    doc.fitAllowance = 0.4;
    const old = serializeDoc(fresh(), "old");
    delete (old as Partial<RcamFile>).fitAllowance;
    applyFile(doc, old);
    expect(doc.fitAllowance).toBe(DEFAULT_FIT_ALLOWANCE);
  });

  test("a damaged allowance is reported and becomes the default", () => {
    const file = { ...serializeDoc(fresh(), "t"), fitAllowance: "loose" } as unknown as RcamFile;
    expect(damagedNumbers(file)).toContainEqual({ where: "stock", field: "fit allowance" });
    const doc = fresh();
    doc.fitAllowance = 0.4;
    applyFile(doc, file);
    expect(doc.fitAllowance).toBe(DEFAULT_FIT_ALLOWANCE);
  });

  test("undo carries it", () => {
    const doc = fresh();
    const before = doc.snapshot();
    doc.fitAllowance = 0.2;
    doc.restore(before);
    expect(doc.fitAllowance).toBe(DEFAULT_FIT_ALLOWANCE);
  });

  test("a merge takes the side that changed it", () => {
    const base = serializeDoc(fresh(), "t");
    const changed = fresh();
    changed.fitAllowance = 0.2;
    const ours = serializeDoc(changed, "t");
    const result = mergeRcam(base, ours, base);
    expect(result.conflicts).toEqual([]);
    expect(result.merged.fitAllowance).toBe(0.2);
  });
});
