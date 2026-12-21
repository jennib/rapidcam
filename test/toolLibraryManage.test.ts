// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { StorageKeys } from "../src/core/storageKeys";
import { loadLibrary, moveTools, removeTools, saveLibrary } from "../src/cam/toolLibrary";
import type { ToolDef } from "../src/cam/types";
import { closeAllModals } from "../src/ui/modal";
import { openToolLibraryDialog } from "../src/ui/toolLibraryDialog";

/**
 * Deleting, reordering and multi-selecting tools in the Tool Library, and what a
 * length field does with a fraction.
 *
 * Deleting a built-in tool used to be a no-op the user could see: `loadLibrary`
 * puts back any built-in that is missing (so a NEW built-in reaches an existing
 * library), and it could not tell "never seen" from "deleted on purpose". The
 * deleted tool reappeared on the very reload that followed the delete.
 */

const ids = () => loadLibrary().map((t) => t.id);

beforeEach(() => {
  document.body.innerHTML = "";
  localStorage.clear();
});

afterEach(() => {
  closeAllModals();
  document.body.innerHTML = "";
});

describe("deleting tools", () => {
  test("a deleted built-in stays deleted", () => {
    expect(ids()).toContain("builtin-em-3175");
    removeTools(["builtin-em-3175"]);
    expect(ids()).not.toContain("builtin-em-3175");
    // ...and on every later load, which is where it used to come back.
    expect(ids()).not.toContain("builtin-em-3175");
  });

  test("a user tool is deleted", () => {
    const lib = loadLibrary();
    saveLibrary([...lib, { ...lib[0], id: "mine", name: "Mine" }]);
    removeTools(["mine"]);
    expect(ids()).not.toContain("mine");
  });

  test("several at once", () => {
    removeTools(["builtin-em-3175", "builtin-em-635", "builtin-vbit-60"]);
    expect(ids()).toEqual([
      "builtin-vbit-90",
      "builtin-bn-3",
      "builtin-tbn-1",
      "builtin-drill-3",
      "builtin-em-3",
      "builtin-em-6",
    ]);
  });

  test("a built-in the library has never seen is still added", () => {
    // The merge exists for this case; deleting one must not switch it off for all.
    removeTools(["builtin-em-3175"]);
    const lib = loadLibrary().filter((t) => t.id !== "builtin-drill-3");
    localStorage.setItem(StorageKeys.toolLibrary, JSON.stringify(lib));
    expect(ids()).toContain("builtin-drill-3");
    expect(ids()).not.toContain("builtin-em-3175");
  });
});

describe("moveTools", () => {
  const lib = (...names: string[]) => names.map((n) => ({ id: n }) as ToolDef);
  const order = (tools: ToolDef[]) => tools.map((t) => t.id).join("");

  test("moves one tool before another", () => {
    expect(order(moveTools(lib("a", "b", "c", "d"), ["d"], "b"))).toBe("adbc");
    expect(order(moveTools(lib("a", "b", "c", "d"), ["a"], "d"))).toBe("bcad");
  });

  test("null target moves to the end", () => {
    expect(order(moveTools(lib("a", "b", "c", "d"), ["a"], null))).toBe("bcda");
  });

  test("a selection moves together and keeps its own order", () => {
    // The order the ids are GIVEN in must not matter: list order wins.
    expect(order(moveTools(lib("a", "b", "c", "d", "e"), ["d", "a"], "c"))).toBe("badce");
  });

  test("dropping onto a member of the selection changes nothing", () => {
    expect(order(moveTools(lib("a", "b", "c"), ["a", "b"], "b"))).toBe("abc");
  });
});

describe("Tool Library dialog", () => {
  const dialog = () => document.querySelector<HTMLElement>(".tlib-dialog")!;
  const items = () => [...dialog().querySelectorAll<HTMLElement>(".tlib-list-item")];
  const field = (label: string) =>
    [...dialog().querySelectorAll<HTMLElement>(".tp-field")].find((f) =>
      f.querySelector("label")?.textContent?.startsWith(label),
    )!;
  const diameterInput = () => field("Diameter").querySelector("input")!;
  const commit = (inp: HTMLInputElement, v: string) => {
    inp.value = v;
    inp.dispatchEvent(new Event("input"));
    inp.dispatchEvent(new Event("change"));
  };
  const click = (el: HTMLElement, mods: MouseEventInit = {}) =>
    el.dispatchEvent(new MouseEvent("click", { bubbles: true, ...mods }));

  test('1/8" in a diameter is an eighth of an inch, not 1', () => {
    openToolLibraryDialog("mm");
    // The first tool is the 3mm-ish 1/8" end mill, an INCH tool; pick a mm one.
    click(items().find((i) => i.textContent?.includes("3mm Ball Nose"))!);
    commit(diameterInput(), '1/8"');
    closeAllModals(); // edits are written through on close / switching tool
    expect(loadLibrary().find((t) => t.id === "builtin-bn-3")!.diameter).toBe(3.175);
  });

  test("1/8 in an inch tool is an eighth of an inch", () => {
    openToolLibraryDialog("in");
    click(items().find((i) => i.textContent?.includes('1/4" End Mill'))!);
    commit(diameterInput(), "1/8");
    closeAllModals();
    expect(loadLibrary().find((t) => t.id === "builtin-em-635")!.diameter).toBeCloseTo(3.175, 9);
  });

  test("an unreadable length says so and changes nothing", () => {
    openToolLibraryDialog("mm");
    const inp = diameterInput();
    commit(inp, "1/8x");
    expect(inp.getAttribute("aria-invalid")).toBe("true");
    expect(field("Diameter").querySelector(".tlib-field-error")?.textContent).toMatch(/1\/8x/);
    expect(loadLibrary()[0].diameter).toBe(3.175);
    // Fixing it clears the warning.
    commit(inp, "0.25");
    expect(inp.getAttribute("aria-invalid")).toBeNull();
    expect(field("Diameter").querySelector(".tlib-field-error")).toBeNull();
  });

  test("the Delete button deletes a built-in for good", async () => {
    openToolLibraryDialog("mm");
    click(dialog().querySelector<HTMLElement>("[data-testid=tlib-delete]")!);
    await confirmYes();
    expect(ids()).not.toContain("builtin-em-3175");
    expect(items().some((i) => i.textContent?.includes('1/8" End Mill'))).toBe(false);
  });

  test("Ctrl-click and Shift-click select several; one Delete removes them all", async () => {
    openToolLibraryDialog("mm");
    click(items()[1], { ctrlKey: true }); // tools 0 + 1, anchor 1
    click(items()[3], { shiftKey: true, ctrlKey: true }); // adds range 1..3
    expect(items().filter((i) => i.classList.contains("selected"))).toHaveLength(4);
    const del = dialog().querySelector<HTMLElement>("[data-testid=tlib-delete]")!;
    expect(del.textContent).toMatch(/4/);
    click(del);
    await confirmYes();
    expect(ids()).toEqual(["builtin-bn-3", "builtin-tbn-1", "builtin-drill-3", "builtin-em-3", "builtin-em-6"]);
  });

  test("Move up / Move down reorder the library", () => {
    openToolLibraryDialog("mm");
    click(items()[2]);
    click(dialog().querySelector<HTMLElement>("[data-testid=tlib-move-up]")!);
    expect(ids().slice(0, 3)).toEqual(["builtin-em-3175", "builtin-vbit-60", "builtin-em-635"]);
    click(dialog().querySelector<HTMLElement>("[data-testid=tlib-move-down]")!);
    click(dialog().querySelector<HTMLElement>("[data-testid=tlib-move-down]")!);
    expect(ids().slice(0, 4)).toEqual([
      "builtin-em-3175",
      "builtin-em-635",
      "builtin-vbit-90",
      "builtin-vbit-60",
    ]);
  });

  test("dragging a row drops it before the target row", () => {
    openToolLibraryDialog("mm");
    const dt = new DataTransfer();
    items()[4].dispatchEvent(new DragEvent("dragstart", { bubbles: true, dataTransfer: dt }));
    items()[0].dispatchEvent(new DragEvent("drop", { bubbles: true, dataTransfer: dt }));
    expect(ids()[0]).toBe("builtin-bn-3");
  });
});

/** Click the confirm dialog's confirm button once it has opened. */
async function confirmYes(): Promise<void> {
  await new Promise((r) => setTimeout(r, 0));
  const footers = document.querySelectorAll(".tp-dialog-footer");
  const buttons = footers[footers.length - 1]?.querySelectorAll<HTMLButtonElement>("button");
  const ok = buttons?.[buttons.length - 1];
  if (!ok || !/Delete/.test(ok.textContent ?? "")) throw new Error("no confirm button");
  ok.click();
  await new Promise((r) => setTimeout(r, 0));
}

describe("Tool Library dialog: what each field accepts", () => {
  const dialog = () => document.querySelector<HTMLElement>(".tlib-dialog")!;
  const field = (label: string) =>
    [...dialog().querySelectorAll<HTMLElement>(".tp-field")].find((f) =>
      f.querySelector("label")?.textContent?.startsWith(label),
    )!;
  const commit = (label: string, v: string) => {
    const inp = field(label).querySelector("input")!;
    inp.value = v;
    inp.dispatchEvent(new Event("input"));
    inp.dispatchEvent(new Event("change"));
    return inp;
  };
  const error = (label: string) => field(label).querySelector(".tlib-field-error")?.textContent ?? null;
  const first = () => {
    closeAllModals();
    return loadLibrary()[0];
  };

  test.each([
    ["Diameter", "0"],
    ["Diameter", "-3"],
    ["Feed", "0"],
    ["Plunge", "-10"],
    ["Safe Z", "0"],
    ["Spindle", "-1"],
  ])("%s refuses %s and keeps the old value", (label, v) => {
    openToolLibraryDialog("mm");
    const before = loadLibrary()[0];
    const inp = commit(label, v);
    expect(inp.getAttribute("aria-invalid")).toBe("true");
    expect(error(label)).toMatch(/out of range/);
    expect(first()).toEqual(before);
  });

  test("a V angle must be between 0 and 180", () => {
    openToolLibraryDialog("mm");
    const v = [...dialog().querySelectorAll<HTMLElement>(".tlib-list-item")].find((i) =>
      i.textContent?.includes("60° V-Bit"),
    )!;
    v.click();
    commit("V Angle", "180");
    expect(error("V Angle")).toMatch(/between 0 and 180/);
    commit("V Angle", "90");
    expect(error("V Angle")).toBeNull();
  });

  test("Spindle reads a plain number, and 0 is allowed", () => {
    openToolLibraryDialog("mm");
    commit("Spindle", "0");
    expect(error("Spindle")).toBeNull();
    expect(first().spindleSpeed).toBe(0);
  });

  test("Tool # refuses text and fractions instead of unassigning the tool", () => {
    openToolLibraryDialog("mm");
    for (const bad of ["abc", "1/8", "0", "2.5"]) {
      const inp = commit("Tool #", bad);
      expect(inp.getAttribute("aria-invalid"), bad).toBe("true");
      expect(loadLibrary()[0].number, bad).toBe(1);
    }
    commit("Tool #", "");
    expect(loadLibrary()[0].number).toBeUndefined();
    commit("Tool #", "12");
    expect(loadLibrary()[0].number).toBe(12);
  });

  test("a blank name puts the old one back", () => {
    openToolLibraryDialog("mm");
    commit("Name", "   ");
    expect(first().name).toBe('1/8" End Mill');
  });

  test("Stepdown is optional: a value is stored in mm, blank clears it", () => {
    openToolLibraryDialog("mm");
    // The first tool is an INCH tool: 1/16 is in inches.
    commit("Stepdown", "1/16");
    expect(first().stepdown).toBeCloseTo(1.5875, 9);
    openToolLibraryDialog("mm");
    commit("Stepdown", "");
    expect(error("Stepdown")).toBeNull();
    expect(first().stepdown).toBeUndefined();
  });
});

describe("Tool Library dialog: keyboard", () => {
  const list = () => document.querySelector<HTMLElement>(".tlib-dialog .tlib-list")!;
  const key = (k: string, mods: KeyboardEventInit = {}) =>
    list().dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, ...mods }));

  test("Ctrl+A selects every tool; the Delete key deletes the selection", async () => {
    openToolLibraryDialog("mm");
    key("a", { ctrlKey: true });
    expect(document.querySelectorAll(".tlib-list-item.selected")).toHaveLength(9);
    key("Delete");
    await confirmYes();
    expect(ids()).toEqual([]);
    // And they stay gone: every built-in, on a fresh load.
    expect(ids()).toEqual([]);
  });
});
