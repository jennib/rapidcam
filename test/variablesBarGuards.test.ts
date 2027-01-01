// @vitest-environment happy-dom
/**
 * The variables bar refuses a bad name out loud, and flags a formula that no
 * longer resolves. Both were already true — this pins them.
 *
 * The variables surface was audited by driving it and came back CLEAN: names
 * are validated, duplicates rejected, new variables get a unique name, an
 * unresolvable formula gets a red border and a tooltip, and cycles are handled
 * (variables.ts documents self-reference as holding its last value).
 *
 * But nothing tested any of it. `isValidName` and `isDuplicateName` are
 * exported from the model and referenced by no test at all, and no test
 * mentions VariablesBar. A refactor could have turned either check into a
 * silent no-op with the whole suite still green — the same gap the constraint
 * bar had (see test/constraintBarRefusals.test.ts).
 *
 * What that would cost is measured in the last test here: two variables sharing
 * a name do not collide loudly, they make the FIRST one evaluate to 0.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { CADDocument, builtinContext } from "../src/model/document";
import { evaluateAll, isDuplicateName, isValidName, makeVariable } from "../src/model/variables";
import { VariablesBar } from "../src/ui/variablesBar";

describe("what makes a valid variable name", () => {
  it("accepts an identifier", () => {
    for (const n of ["w", "_w", "tab_width", "W2", "x1y2"]) expect(isValidName(n)).toBe(true);
  });

  it("rejects what an expression could never reference", () => {
    // Each of these can be typed into the field, and each produces a variable
    // no formula can name — measured: `my var + 1` evaluates to 0.
    for (const n of ["", " ", "my var", "2wide", "w-1", "a.b"]) expect(isValidName(n)).toBe(false);
  });

  it("spots a duplicate, and does not count the variable against itself", () => {
    const vars = [makeVariable("w", "10", "mm"), makeVariable("h", "20", "mm")];
    expect(isDuplicateName("w", vars)).toBe(true);
    expect(isDuplicateName("d", vars)).toBe(false);
    // Renaming `w` to `w` is not a clash with itself, or no rename could commit.
    expect(isDuplicateName("w", vars, vars[0].id)).toBe(false);
  });
});

describe("the variables bar", () => {
  let doc: CADDocument;
  let host: HTMLElement;

  function mount() {
    host = document.createElement("div");
    document.body.appendChild(host);
    new VariablesBar(
      host,
      doc,
      () => {},
      () => {},
    );
  }
  const rowFor = (name: string) =>
    [...host.querySelectorAll<HTMLInputElement>("input")].find((i) => i.value === name);
  const errText = () =>
    [...host.querySelectorAll<HTMLElement>("span")]
      .filter((s) => s.style.display !== "none")
      .map((s) => s.textContent)
      .join(" ");

  beforeEach(() => {
    document.body.innerHTML = "";
    doc = new CADDocument({ width: 200, height: 160 });
    doc.addVariable(makeVariable("w", "50", "mm"));
    doc.addVariable(makeVariable("h", "30", "mm"));
    mount();
  });

  // The bar commits a rename inside a setTimeout(0) — deliberately, so the
  // blur finishes before the document changes under the field — so the tests
  // that expect a commit have to yield first.
  const tick = () => new Promise((r) => setTimeout(r, 0));

  it("shows current field contents and sizes the value to its expression", () => {
    const name = rowFor("w")!;
    const value = rowFor("50")!;
    expect(name.title).toBe("w");
    expect(value.title).toBe("50");
    expect(name.style.flexGrow).toBe("1");
    expect(value.style.flexGrow).toBe("0");
    const initialWidth = parseFloat(value.style.width);
    value.value = "h * 2 + 100";
    value.dispatchEvent(new Event("input"));
    expect(value.title).toBe(value.value);
    expect(parseFloat(value.style.width)).toBeGreaterThan(initialWidth);
    name.value = "";
    name.dispatchEvent(new Event("input"));
    expect(name.title).toBe("Variable name");
    name.dispatchEvent(new Event("blur"));
    expect(name.title).toBe("w");
  });

  it("renames a variable when the new name is fine", async () => {
    // The positive control: if the guards below rejected everything, the two
    // refusal tests would pass with the feature completely broken.
    const inp = rowFor("w");
    expect(inp).toBeTruthy();
    inp!.value = "width";
    inp!.dispatchEvent(new Event("blur"));
    await tick();

    expect(doc.variables.map((v) => v.name).sort()).toEqual(["h", "width"]);
  });

  it("lets an existing inch variable switch to a unitless number", () => {
    doc.displayUnit = "in";
    const v = doc.variables[0];
    v.expr = "2";
    evaluateAll(doc.variables, doc.dimensions, "in");
    expect(v.value).toBe(50.8);
    const select = host.querySelector<HTMLSelectElement>(`select[data-vid="${v.id}"]`)!;
    expect(select.value).toBe("length");
    select.value = "scalar";
    select.dispatchEvent(new Event("change"));
    evaluateAll(doc.variables, doc.dimensions, "in");
    expect(v.kind).toBe("scalar");
    expect(v.value).toBe(2);
    expect(host.querySelector<HTMLSelectElement>(`select[data-vid="${v.id}"]`)!.value).toBe(
      "scalar",
    );
  });

  it("keeps a zero right after the decimal point in a value", async () => {
    const inp = rowFor("50"); // the value box of `w`
    inp!.value = "3.05";
    inp!.dispatchEvent(new Event("blur"));
    await tick();
    expect(doc.variables.find((v) => v.name === "w")?.expr).toBe("3.05");
  });

  it("refuses a duplicate name, says so, and puts the old name back", () => {
    const inp = rowFor("w");
    inp!.value = "h";
    inp!.dispatchEvent(new Event("blur"));

    expect(errText()).toMatch(/duplicate/i);
    expect(inp!.value).toBe("w"); // the field is restored, not left lying
    expect(doc.variables.map((v) => v.name).sort()).toEqual(["h", "w"]);
  });

  it("refuses a name no formula could reference", () => {
    const inp = rowFor("w");
    inp!.value = "my var";
    inp!.dispatchEvent(new Event("blur"));

    expect(errText()).toMatch(/invalid name/i);
    expect(doc.variables.map((v) => v.name).sort()).toEqual(["h", "w"]);
  });

  it("gives a new variable a name that is not taken", () => {
    const before = doc.variables.length;
    host.querySelector<HTMLButtonElement>("button")?.click();
    const addBtn = [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
      /add variable/i.test(b.textContent ?? ""),
    );
    addBtn?.click();
    const names = doc.variables.map((v) => v.name);
    expect(doc.variables.length).toBeGreaterThan(before);
    expect(new Set(names).size).toBe(names.length);
  });

  it("flags a formula that references nothing, and leaves a good one alone", () => {
    // An unresolvable formula evaluates to 0 rather than erroring, so the red
    // border is the only thing standing between a typo and geometry that
    // silently collapses.
    doc.addVariable(makeVariable("bad", "nosuchvar + 5", "mm"));
    doc.emitChange();

    // Asserted through `title`, not the red border: the border is set to a
    // CSS var() and happy-dom does not keep those in style.borderColor.
    const flagged = [...host.querySelectorAll<HTMLInputElement>("input")].filter((i) =>
      /formula error/i.test(i.title),
    );
    expect(flagged.map((i) => i.value)).toEqual(["nosuchvar + 5"]);
  });
});

describe("why the duplicate guard is load-bearing", () => {
  it("two variables sharing a name make the FIRST one evaluate to 0", () => {
    // Not a loud collision — a silent zero, and every formula naming it picks
    // up the other definition. Reachable only through a hand-authored file,
    // since the bar rejects it, which is exactly why the bar's rejection needs
    // a test of its own.
    const doc = new CADDocument({ width: 200, height: 160 });
    doc.variables = [
      { id: "v0", name: "w", expr: "10", value: 0 },
      { id: "v1", name: "w", expr: "20", value: 0 },
      { id: "v2", name: "x", expr: "w*2", value: 0 },
    ];
    evaluateAll(doc.variables, doc.dimensions, doc.displayUnit, builtinContext(doc));

    expect(doc.variables.map((v) => v.value)).toEqual([0, 20, 40]);
  });
});
