/**
 * A lone number means different things in a VARIABLE and in an operation's
 * `paramExprs`, and the format guide said otherwise.
 *
 * Measured, in an inch-unit document:
 *
 * |                    | `"0.5"`   | `"0.5 * 2"` |
 * |--------------------|-----------|-------------|
 * | variable           | 12.7 mm   | 1 mm        |
 * | op `paramExprs`    | 0.5 mm    | 1 mm        |
 *
 * `docs/rcam-format-v3.md` carried the variable rule — *"`"0.5"` alone in an
 * inch-unit document is 0.5 in, but `"0.5 * 2"` is 1 mm"* — inside its
 * **operations** section, where it does not hold. Believing it there meant
 * authoring a cut **25.4× too shallow**, and that guide is mirror-published to
 * `jennib/rcamhub-rcam-format` as the public specification, so it reached anyone
 * writing a `.rcam` from the spec rather than from the app.
 *
 * The distinction is which evaluator runs. `evaluateVariables` parses a lone
 * length through `parseLength`, which is unit-aware, and falls back to
 * `evalExpr` the moment the expression contains arithmetic or a reference.
 * `evaluateOperations` only ever calls `evalExpr`, and that is millimetres.
 *
 * Prose asserting a property is a TODO until a test drives it — and this one had
 * to be written twice, because the first version of it asserted variables were
 * millimetres too. That came from a probe that called `makeVariable(name, expr)`
 * with the `displayUnit` argument missing, so it measured a code path no
 * document ever takes. A probe with the wrong signature reports confidently.
 */
import { describe, expect, it } from "vitest";
import { CADDocument } from "../src/model/document";
import {
  evaluateOperations,
  evaluateVariables,
  makeVariable,
  varMap,
} from "../src/model/variables";
import { DEFAULTS, type CAMOperation } from "../src/cam/types";

/** Resolve `expr` as an operation's depth binding, returning the magnitude in mm. */
function opDepthFor(expr: string, unit: "mm" | "in"): number {
  const doc = new CADDocument({ width: 200, height: 200 }, unit);
  const op = {
    ...DEFAULTS,
    id: "op1",
    name: "Profile",
    type: "profile",
    depth: -3,
    paramExprs: { depth: expr },
  } as unknown as CAMOperation;
  evaluateOperations([op], doc.variables, { stock: 19.05 } as never);
  // `depth` is held negative by its own clamp; the magnitude is what carries the
  // unit question.
  return Math.abs(op.depth);
}

/** Resolve `expr` as a variable's value, in mm. */
function variableFor(expr: string, unit: "mm" | "in"): number | undefined {
  const vars = [makeVariable("w", expr, unit)];
  evaluateVariables(vars, unit);
  return varMap(vars, { stock: 19.05 } as never).get("w");
}

describe("an operation's paramExprs are always millimetres", () => {
  for (const unit of ["mm", "in"] as const) {
    it(`a lone number is mm in a ${unit} document`, () => {
      expect(opDepthFor("0.5", unit)).toBeCloseTo(0.5, 6);
    });

    it(`arithmetic is mm in a ${unit} document`, () => {
      expect(opDepthFor("0.5 * 2", unit)).toBeCloseTo(1, 6);
    });
  }
});

describe("a variable's lone length is read in the display unit — the case that differs", () => {
  it("a lone number follows the document's unit", () => {
    expect(variableFor("0.5", "mm")).toBeCloseTo(0.5, 6);
    // 0.5 in. This is the assertion the guide was right about and the operations
    // section borrowed wrongly.
    expect(variableFor("0.5", "in")).toBeCloseTo(12.7, 6);
  });

  it("arithmetic does not, in either unit", () => {
    // The control. Without it, "variables are unit-aware" would pass for an
    // implementation that converted everything, which would break every
    // arithmetic variable in every inch document.
    expect(variableFor("0.5 * 2", "mm")).toBeCloseTo(1, 6);
    expect(variableFor("0.5 * 2", "in")).toBeCloseTo(1, 6);
  });

  it("the two paths genuinely disagree on the same input", () => {
    // The whole finding in one assertion: same document, same text, different
    // meaning. If a future change unified them, this fails and the guide's two
    // sections need revisiting together.
    expect(variableFor("0.5", "in")).not.toBeCloseTo(opDepthFor("0.5", "in"), 6);
  });
});
