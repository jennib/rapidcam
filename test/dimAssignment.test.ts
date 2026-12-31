// @vitest-environment happy-dom
import { beforeEach, describe, expect, test } from "vitest";
import type { VarMap } from "../src/core/expr";
import { makeDimension } from "../src/model/dimensions";
import { parseDimAssignment } from "../src/ui/dimAssignment";
import { DimEditor } from "../src/ui/dimEditor";

/**
 * Typing `length=100` into a dimension creates the variable and binds the
 * dimension to it, as Fusion does. What can go wrong is silent: a wrong unit, or
 * a re-definition that moves every other dimension using that name.
 */
const vars: VarMap = new Map([
  ["width", 40],
  ["stock", 12],
]);

describe("parseDimAssignment", () => {
  test("input with no = is not an assignment, and stays on the old path", () => {
    expect(parseDimAssignment("100", "mm", vars)).toBeNull();
    expect(parseDimAssignment("width * 2", "mm", vars)).toBeNull();
  });

  test("a bare number is in the display unit, not millimetres", () => {
    expect(parseDimAssignment("length=100", "mm", vars)).toEqual({
      ok: true,
      name: "length",
      expr: "100",
      value: 100,
    });
    const inches = parseDimAssignment("length=2", "in", vars);
    expect(inches).toEqual({ ok: true, name: "length", expr: "2", value: 50.8 });
  });

  test("a unit suffix overrides the display unit", () => {
    expect(parseDimAssignment("length=25.4mm", "in", vars)).toMatchObject({
      ok: true,
      expr: "25.4mm",
      value: 25.4,
    });
  });

  test("the right side may be a formula over existing variables", () => {
    expect(parseDimAssignment("length=width*2", "mm", vars)).toMatchObject({
      ok: true,
      expr: "width*2",
      value: 80,
    });
  });

  test("spaces, a decimal comma and leading zeroes are tolerated", () => {
    expect(parseDimAssignment("  length = 012,5 ", "mm", vars)).toMatchObject({
      ok: true,
      name: "length",
      expr: "12.5",
      value: 12.5,
    });
  });

  test("an existing name is refused rather than redefined", () => {
    const r = parseDimAssignment("width=100", "mm", vars);
    expect(r).toMatchObject({ ok: false });
    expect(r && !r.ok && r.error).toContain("width");
  });

  test("a built-in name is refused: a user variable would silently override it", () => {
    expect(parseDimAssignment("stock=100", "mm", vars)).toMatchObject({ ok: false });
  });

  test.each([
    ["2x=5"],
    ["my length=5"],
    ["=5"],
  ])("refuses the invalid name in %s", (raw) => {
    expect(parseDimAssignment(raw, "mm", vars)).toMatchObject({ ok: false });
  });

  test("allows a zero distance but refuses invalid sizes and expressions", () => {
    expect(parseDimAssignment("length=", "mm", vars)).toMatchObject({ ok: false });
    expect(parseDimAssignment("gap=0", "mm", vars)).toMatchObject({ ok: true, value: 0 });
    expect(parseDimAssignment("length=0", "mm", vars, "radius")).toMatchObject({ ok: false });
    expect(parseDimAssignment("length=-5", "mm", vars)).toMatchObject({ ok: false });
    expect(parseDimAssignment("length=nope", "mm", vars)).toMatchObject({
      ok: false,
      error: "Unknown variable: nope",
    });
    // Not defined until this commit succeeds, so it cannot define itself.
    expect(parseDimAssignment("length=length+1", "mm", vars)).toMatchObject({
      ok: false,
      error: "Unknown variable: length",
    });
  });
});

describe("a zero right after the decimal point", () => {
  test("name=value keeps it", () => {
    expect(parseDimAssignment("length=3.05", "mm", vars)).toMatchObject({
      expr: "3.05",
      value: 3.05,
    });
  });

  for (const how of ["Enter", "clicking away"]) {
    test(`the canvas editor keeps it, on ${how}`, () => {
      const host = document.createElement("div");
      document.body.appendChild(host);
      const values: number[] = [];
      new DimEditor().open({
        dim: makeDimension("distance", { value: 25.05, offset: 10 }),
        container: host,
        screenPos: { x: 0, y: 0 },
        displayUnit: "mm",
        vars,
        onCommit: (v) => {
          values.push(v);
          return true;
        },
      });
      // Nothing typed: the editor opens on 25.05 and must hand back 25.05.
      const input = host.querySelector("input.dim-edit") as HTMLInputElement;
      input.dispatchEvent(
        how === "Enter" ? new KeyboardEvent("keydown", { key: "Enter" }) : new Event("blur"),
      );
      expect(values).toEqual([25.05]);
    });
  }
});

describe("DimEditor with name=value", () => {
  let container: HTMLElement;
  let errors: string[];

  beforeEach(() => {
    document.body.innerHTML = "";
    container = document.createElement("div");
    document.body.appendChild(container);
    errors = [];
  });

  function commit(
    type: "distance" | "angle",
    text: string,
    onCommit: (...args: unknown[]) => boolean,
    displayUnit: "mm" | "in" = "mm",
  ): DimEditor {
    const editor = new DimEditor();
    editor.open({
      dim: makeDimension(type, { value: 25, offset: 10 }),
      container,
      screenPos: { x: 0, y: 0 },
      displayUnit,
      vars,
      onCommit,
      onError: (m) => errors.push(m),
    });
    const input = container.querySelector("input.dim-edit") as HTMLInputElement;
    input.value = text;
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    return editor;
  }

  test("hands the caller the value, the name as the formula, and the new variable", () => {
    const calls: unknown[][] = [];
    const editor = commit(
      "distance",
      "length=2",
      (...args) => {
        calls.push(args);
        return true;
      },
      "in",
    );
    expect(calls).toEqual([[50.8, "length", { name: "length", expr: "2" }]]);
    expect(editor.isOpen).toBe(false);
    expect(errors).toEqual([]);
  });

  test("a refused name never reaches the caller and says why", () => {
    let called = false;
    const editor = commit("distance", "width=100", () => {
      called = true;
      return true;
    });
    expect(called).toBe(false);
    expect(editor.isOpen).toBe(true);
    expect(errors[0]).toContain("width");
  });

  test("an angle dimension says it cannot hold a variable", () => {
    let called = false;
    const editor = commit("angle", "a=45", () => {
      called = true;
      return true;
    });
    expect(called).toBe(false);
    expect(editor.isOpen).toBe(true);
    expect(errors[0]).toMatch(/angle/i);
    expect(errors[0]).toMatch(/variable/i);
  });

  test("a solver refusal keeps the editor open with the text", () => {
    const editor = commit("distance", "length=100", () => false);
    expect(editor.isOpen).toBe(true);
    expect((container.querySelector("input.dim-edit") as HTMLInputElement).value).toBe(
      "length=100",
    );
  });
});
