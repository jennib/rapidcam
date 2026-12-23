// @vitest-environment happy-dom
/**
 * A number in a formula can say what unit it is in.
 *
 * `3mm` on its own always worked and `200 - 3mm` was refused, in the one place a
 * unit is worth writing: a bare number in a formula is millimetres even in an
 * inch project. In the Insert dialogs the refusal was silent, too: the button
 * did nothing (v3 benchmark, job 2).
 */
import { afterEach, describe, expect, it } from "vitest";
import { evalExpr, validateExpr } from "../src/core/expr";
import { GENERATORS } from "../src/generators/index";
import { CADDocument } from "../src/model/document";
import { evaluateVariables, makeVariable } from "../src/model/variables";
import { openGeneratorDialog } from "../src/ui/generatorDialog";
import { closeAllModals } from "../src/ui/modal";

afterEach(() => {
  closeAllModals();
  document.body.innerHTML = "";
});

const vars = new Map([
  ["w", 400],
  ["stock", 18],
]);

describe("units inside a formula", () => {
  it.each([
    ["200 - 3mm", 197],
    ["200-3mm", 197],
    ["w - 3 mm", 397],
    ["w - 0.5in", 387.3],
    ["w - 1/4in", 393.65],
    ['w - 1/4"', 393.65],
    ["w - 3 1/4in", 400 - 82.55],
    ["2in + 5mm", 55.8],
    ["(1in + 1in) * 2", 101.6],
    ["1,5mm + 1", 2.5],
    ["stock * 2 - 1MM", 35],
    ["-1in + w", 374.6],
    // Nothing about a formula without units changes.
    ["w / 2 - 3", 197],
    ["2 ^ 3", 8],
    ["1e2 + 1", 101],
  ])("%s = %d", (text, mm) => {
    expect(evalExpr(text, vars)).toBeCloseTo(mm, 6);
    expect(validateExpr(text, vars)).toBeNull();
  });

  it.each(["200 - 3m", "200 - 3mmm", "200 - mm", "3mm 4mm", "3minutes", "w - 3inn"])(
    "still refuses %s",
    (text) => {
      expect(evalExpr(text, vars)).toBeNull();
      expect(validateExpr(text, vars)).not.toBeNull();
    },
  );

  it("a variable called `in` is not what `3in` means", () => {
    // Read as a reference, `a` would wait for `in`, which waits for `a`: a loop,
    // and neither gets a value.
    const a = makeVariable("a", "100 - 1in", "mm");
    const inn = makeVariable("in", "a * 2", "mm");
    evaluateVariables([a, inn], "mm");
    expect(a.value).toBeCloseTo(74.6, 6);
    expect(inn.value).toBeCloseTo(149.2, 6);
  });
});

describe("the Insert dialog", () => {
  const open = (doc: CADDocument) => {
    openGeneratorDialog({
      doc,
      pushHistory: () => {},
      solve: () => {},
      gen: GENERATORS["finger-box"],
    });
    const dialog = [...document.querySelectorAll<HTMLElement>(".tp-dialog")].pop()!;
    return {
      width: dialog.querySelector<HTMLInputElement>(".tp-field input[type=text], .tp-field input")!,
      insert: dialog.querySelector<HTMLButtonElement>(".tp-apply-btn")!,
    };
  };

  it("takes a formula with a unit in it", () => {
    const doc = new CADDocument({ width: 900, height: 900 }, "mm");
    const { width, insert } = open(doc);
    width.value = "200 - 3mm";
    insert.click();
    expect(doc.features).toHaveLength(1);
    expect(Object.values(doc.features[0].paramExprs ?? {})).toContain("200 - 3mm");
    expect(Object.values(doc.features[0].params)).toContain(197);
  });

  it("says which value it can't read, and what would do", () => {
    const doc = new CADDocument({ width: 900, height: 900 }, "mm");
    const { width, insert } = open(doc);
    width.value = "200 - oops";
    insert.click();
    expect(doc.features).toHaveLength(0);
    expect(document.body.textContent).toContain('Can\'t read "200 - oops" for ');
  });
});
