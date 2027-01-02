// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { generateGCode } from "../src/cam/gcode";
import { loadLibrary } from "../src/cam/toolLibrary";
import { linkOpToTool } from "../src/cam/toolPick";
import type { CAMOperation } from "../src/cam/types";
import { setLocaleSetting } from "../src/i18n";
import { CADDocument } from "../src/model/document";
import { CircleEntity, RectEntity } from "../src/model/entities";
import { closeAllModals } from "../src/ui/modal";
import { mountCamBar } from "./support/camBar";

/**
 * Changing toolpaths in the list: which are picked, and what typing does to them. What a
 * change does to one toolpath is test/quickEdit.test.ts, and what needs a layout is in
 * e2e/toolpath-list-edit.e2e.ts.
 */

let doc: CADDocument;
let host: HTMLElement;
/** One undo step each: the toolpaths as they were. */
let history: CAMOperation[][];
/** Tells the panel how wide it is: happy-dom lays nothing out. */
let widen: (width: number) => Promise<void>;

const op = (over: Partial<CAMOperation> = {}): CAMOperation =>
  ({
    id: "a",
    name: "A",
    type: "profile",
    side: "outside",
    entityIds: ["r"],
    toolType: "end-mill",
    toolNumber: 1,
    diameter: 6,
    feedrate: 800,
    plungeRate: 300,
    spindleSpeed: 18000,
    safeZ: 5,
    depth: -5,
    stepdown: 1,
    stepover: 0.4,
    ...over,
  }) as CAMOperation;

function newDoc(...ops: CAMOperation[]): void {
  doc = new CADDocument({ width: 200, height: 100 }, "mm");
  doc.stockThickness = 18;
  const r = doc.add(new RectEntity({ x: 10, y: 10 }, { x: 60, y: 40 }));
  (r as { id: string }).id = "r";
  const c = doc.add(new CircleEntity({ x: 100, y: 50 }, 10));
  (c as { id: string }).id = "c";
  doc.operations = ops;
}

function mount(...ops: CAMOperation[]): void {
  newDoc(...ops);
  history = [];
  document.body.innerHTML = "";
  host = document.createElement("div");
  document.body.appendChild(host);
  mountCamBar(host, doc, () => history.push(structuredClone(doc.operations)));
}

const rows = () => [...host.querySelectorAll<HTMLElement>(".tp-op-item")];
const click = (i: number, over: MouseEventInit = {}) =>
  rows()[i].dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1, ...over }));
const picked = () => rows().flatMap((r, i) => (r.classList.contains("tp-op-active") ? [i] : []));
const box = () => host.querySelector(".tp-quick-box") as HTMLElement;
const title = () => box().querySelector(".tp-quick-title")?.textContent;
const control = (field: string, within: ParentNode = box()) =>
  within.querySelector(`[data-field="${field}"]`)?.lastElementChild as HTMLInputElement;
const picker = (within: ParentNode = box()) =>
  within.querySelector('[data-field="tool"] select') as HTMLSelectElement;
const shows = (field: string) =>
  !box().querySelector(`[data-field="${field}"]`)?.classList.contains("tp-quick-none");
const press = (el: HTMLElement, key: string) =>
  el.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));

/** Type into a field as a person does, and press `key`. */
function type(el: HTMLInputElement, text: string, key: string | null = "Enter"): void {
  el.focus();
  el.value = text;
  el.dispatchEvent(new Event("input", { bubbles: true }));
  if (key) press(el, key);
}

const toasts = () => [...document.querySelectorAll(".toast")].map((e) => e.textContent).join(" ");

beforeEach(() => {
  localStorage.clear();
  // Run times and cutter paths are worked out in one. Nobody here waits for them.
  vi.stubGlobal(
    "Worker",
    class {
      postMessage() {}
      terminate() {}
      addEventListener() {}
    },
  );
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private changed: () => void) {}
      observe(el: HTMLElement) {
        if (el !== host) return;
        widen = async (width) => {
          Object.defineProperty(el, "clientWidth", { value: width, configurable: true });
          this.changed();
          await new Promise((r) => requestAnimationFrame(() => r(null)));
        };
      }
      disconnect() {}
    },
  );
});
afterEach(() => {
  closeAllModals();
  setLocaleSetting("en");
  vi.unstubAllGlobals();
});

describe("picking", () => {
  const four = () => mount(op(), op({ id: "b" }), op({ id: "c" }), op({ id: "d" }));

  test("a click picks one, and on the only one picked lets go of it", () => {
    four();
    expect(box().hidden).toBe(true);
    click(1);
    expect(picked()).toEqual([1]);
    expect(box().hidden).toBe(false);
    click(2);
    expect(picked()).toEqual([2]);
    click(2);
    expect(picked()).toEqual([]);
    expect(box().hidden).toBe(true);
  });

  test("Ctrl adds one and takes it away, Shift picks all in between, Ctrl and Shift add those", () => {
    four();
    click(0);
    click(3, { ctrlKey: true });
    expect(picked()).toEqual([0, 3]);
    click(0, { metaKey: true });
    expect(picked()).toEqual([3]);
    click(1, { shiftKey: true });
    // From the last one clicked without Shift, whichever way.
    expect(picked()).toEqual([0, 1]);
    click(2);
    click(0, { shiftKey: true });
    expect(picked()).toEqual([0, 1, 2]);
    click(3, { shiftKey: true });
    expect(picked()).toEqual([2, 3]);
    click(0);
    click(2, { ctrlKey: true });
    click(3, { ctrlKey: true, shiftKey: true });
    expect(picked()).toEqual([0, 2, 3]);
    click(1);
    expect(picked()).toEqual([1]);
  });

  test("two quick clicks with Ctrl pick and let go; without it they open the toolpath", () => {
    four();
    click(0);
    click(1, { ctrlKey: true });
    click(1, { ctrlKey: true, detail: 2 });
    expect(picked()).toEqual([0]);
    expect(host.querySelector(".tp-dialog")).toBeNull();
    click(1);
    click(1, { detail: 2 });
    expect(host.querySelector(".tp-dialog")).not.toBeNull();
  });

  test("puts all of them in front on the drawing, in nobody's colour when they are several", () => {
    four();
    doc.operations[3].entityIds = ["c"];
    click(0);
    expect(doc.toolpathHighlightColor).toMatch(/^#/);
    click(3, { ctrlKey: true });
    expect([...(doc.toolpathHighlightIds ?? [])]).toEqual(["r", "c"]);
    expect(["a", "b", "c", "d"].filter((id) => doc.isToolpathInFront(id))).toEqual(["a", "d"]);
    expect(doc.toolpathHighlightColor).toBeNull();
  });

  test("lets go of a toolpath that is deleted or undone", () => {
    four();
    click(0);
    click(1, { ctrlKey: true });
    doc.operations = doc.operations.filter((o) => o.id !== "b");
    doc.emitChange();
    expect(picked()).toEqual([0]);
    expect(title()).toBe("A");
    expect(doc.isToolpathInFront("b")).toBe(false);
    host.querySelectorAll<HTMLElement>(".tp-icon-del")[0].click();
    expect(rows()).toHaveLength(2);
    expect(picked()).toEqual([]);
    expect(box().hidden).toBe(true);
    expect(doc.toolpathHighlightIds).toBeNull();
  });

  test("is apart from the tick boxes, which say what to export", () => {
    four();
    click(1);
    expect(host.querySelectorAll(".tp-select:checked")).toHaveLength(0);
  });

  test("on a laser is one at a time, and there is nothing to type into", () => {
    four();
    expect(rows()[0].title).toMatch(/Ctrl/);
    doc.machineKind = "laser";
    doc.emitChange();
    click(0);
    click(1, { ctrlKey: true });
    expect(picked()).toEqual([1]);
    click(3, { shiftKey: true });
    expect(picked()).toEqual([3]);
    expect(box().hidden).toBe(true);
    expect(rows()[0].title).not.toMatch(/Ctrl/);
  });
});

describe("the box under the list", () => {
  test("shows what the picked toolpath has, in the drawing's unit", () => {
    mount(op({ name: "Outside" }));
    click(0);
    expect(title()).toBe("Outside");
    expect(["depth", "stepdown", "feedrate"].map((f) => control(f).value)).toEqual([
      "-5.00",
      "1.00",
      "800",
    ]);
    expect(picker().selectedOptions[0].text).toBe("T1 ⌀6 End Mill");
    doc.displayUnit = "in";
    doc.emitChange();
    expect(control("depth").value).toBe("-0.197");
    expect(box().textContent).toContain("Depth (in)");
  });

  test("has only the fields that count for the type", () => {
    mount(op({ type: "drill", entityIds: ["c"], toolType: "drill", diameter: 20 }));
    click(0);
    expect(["tool", "depth", "stepdown", "feedrate"].filter(shows)).toEqual(["tool", "depth"]);
  });

  test("a number and Enter goes into the toolpath as one undo step, and out of the field", () => {
    mount(op());
    click(0);
    type(control("depth"), "3");
    expect(doc.operations[0].depth).toBe(-3);
    expect(history).toHaveLength(1);
    expect(history[0][0].depth).toBe(-5);
    expect(control("depth").value).toBe("-3.00");
    // The app's own Ctrl+Z is for the drawing only while no field has the focus.
    expect(document.activeElement).not.toBe(control("depth"));
    expect(picked()).toEqual([0]);
  });

  test("leaving the field puts it in too, once", () => {
    mount(op());
    click(0);
    type(control("depth"), "3", null);
    control("depth").dispatchEvent(new Event("change", { bubbles: true }));
    control("depth").dispatchEvent(new Event("change", { bubbles: true }));
    expect(doc.operations[0].depth).toBe(-3);
    expect(history).toHaveLength(1);
  });

  test("Esc, an empty field, the same number and a field only looked at change nothing", () => {
    mount(op());
    click(0);
    type(control("depth"), "3", "Escape");
    expect(control("depth").value).toBe("-5.00");
    type(control("depth"), "");
    expect(control("depth").value).toBe("-5.00");
    type(control("depth"), "5");
    type(control("depth"), "-5.00");
    press(control("depth"), "Enter");
    expect(doc.operations[0].depth).toBe(-5);
    expect(history).toHaveLength(0);
  });

  test("a word it cannot read is refused, and it says so", () => {
    mount(op());
    click(0);
    type(control("depth"), "deep");
    expect(toasts()).toContain('"deep" is not a number');
    expect(control("depth").value).toBe("-5.00");
    expect(doc.operations[0].paramExprs).toBeUndefined();
    expect(history).toHaveLength(0);
  });

  test("a number that was rounded to show it is not rounded when it is typed again", () => {
    mount(op({ depth: -5.00321 }), op({ id: "b", depth: -5 }));
    click(0);
    click(1, { ctrlKey: true });
    expect(control("depth").value).toBe("");
    click(0);
    type(control("depth"), "-5.00");
    expect(doc.operations[0].depth).toBe(-5.00321);
  });

  test("Through cuts through the stock, and goes on doing so when the stock changes", () => {
    mount(op());
    click(0);
    type(control("depth"), "through");
    expect(doc.operations[0]).toMatchObject({ depth: -18, paramExprs: { depth: "-stock" } });
    expect(control("depth").value).toBe("Through");
    expect(control("depth").title).toContain("-18.00 mm");
    setLocaleSetting("de");
    expect(control("depth").value).toBe("Durch");
    type(control("depth"), "4");
    expect(doc.operations[0].paramExprs).toBeUndefined();
    type(control("depth"), "durch");
    expect(doc.operations[0].paramExprs).toEqual({ depth: "-stock" });
  });

  test("a sum is in the drawing's unit, as in the form", () => {
    mount(op());
    doc.displayUnit = "in";
    doc.emitChange();
    click(0);
    type(control("depth"), "1/8 + 1/16");
    expect(doc.operations[0].depth).toBeCloseTo(-0.1875 * 25.4, 6);
    expect(doc.operations[0].paramExprs?.depth).toBeDefined();
  });

  test("goes on holding what is being typed while times and paths come in", () => {
    mount(op());
    click(0);
    const depth = control("depth");
    type(depth, "12", null);
    doc.emitViewChange();
    doc.emitChange();
    expect(control("depth")).toBe(depth);
    expect(depth.value).toBe("12");
    expect(document.activeElement).toBe(depth);
  });

  test("what is being typed goes to the toolpath it was typed for, not to the next one clicked", () => {
    mount(op(), op({ id: "b" }));
    click(0);
    const depth = control("depth");
    depth.addEventListener("blur", () => depth.dispatchEvent(new Event("change")));
    type(depth, "3", null);
    click(1);
    expect(doc.operations.map((o) => o.depth)).toEqual([-3, -5]);
    expect(control("depth").value).toBe("-5.00");
  });

  test("All settings opens the toolpath, and is there for one only", () => {
    mount(op({ name: "First" }), op({ id: "b", name: "Second" }));
    click(1);
    const all = box().querySelector(".tp-quick-all") as HTMLButtonElement;
    click(0, { ctrlKey: true });
    expect(all.hidden).toBe(true);
    click(1);
    expect(all.hidden).toBe(false);
    all.click();
    expect(host.querySelector<HTMLInputElement>(".tp-dialog .tp-name-input")?.value).toBe("Second");
  });

  test("the second click of a double-click opens the toolpath, also where the box came up", () => {
    mount(op({ name: "First" }), op({ id: "b", name: "Second" }));
    const at = (kind: string, detail: number) =>
      control("depth").dispatchEvent(
        new MouseEvent(kind, { bubbles: true, cancelable: true, detail }),
      );
    click(1);
    expect(at("mousedown", 2), "the field does not take it").toBe(false);
    at("mouseup", 2);
    expect(host.querySelector<HTMLInputElement>(".tp-dialog .tp-name-input")?.value).toBe("Second");
    closeAllModals();
    // Two clicks in a field are its own: they select the number.
    click(1);
    at("mousedown", 1);
    at("mouseup", 1);
    expect(at("mousedown", 2)).toBe(true);
    at("mouseup", 2);
    expect(host.querySelector(".tp-dialog")).toBeNull();
  });
});

describe("several at once", () => {
  test("what is typed goes to all of them, as one undo step", () => {
    mount(op(), op({ id: "b", depth: -9 }), op({ id: "c" }));
    click(0);
    click(1, { ctrlKey: true });
    expect(title()).toBe("2 toolpaths picked");
    expect(box().textContent).toContain("What you type goes to all of them.");
    expect(control("depth").value).toBe("");
    expect(control("depth").placeholder).toBe("different");
    expect(control("stepdown").value).toBe("1.00");
    type(control("depth"), "4");
    expect(doc.operations.map((o) => o.depth)).toEqual([-4, -4, -5]);
    expect(history).toHaveLength(1);
    expect(control("depth").value).toBe("-4.00");
    expect(picked()).toEqual([0, 1]);
  });

  test("a field one of them has not goes to those that have it", () => {
    mount(op(), op({ id: "b", type: "drill", entityIds: ["c"], toolType: "drill", diameter: 20 }));
    click(0);
    click(1, { ctrlKey: true });
    expect(shows("feedrate")).toBe(true);
    expect(control("feedrate").value).toBe("800");
    type(control("feedrate"), "600");
    expect(doc.operations.map((o) => o.feedrate)).toEqual([600, 800]);
  });
});

describe("the tool", () => {
  const choose = (key: string) => {
    const el = picker();
    el.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    el.focus();
    el.value = key;
    expect(el.value, "it is in the list").toBe(key);
    el.dispatchEvent(new Event("change", { bubbles: true }));
  };
  const groups = () =>
    [...picker().querySelectorAll("optgroup")].map(
      (g) => [g.label, g.querySelectorAll("option").length] as const,
    );
  const endMill = () =>
    loadLibrary().filter((t) => t.toolType === "end-mill" && t.diameter !== 6)[0];

  test("list opens with the bits of the job and then the library", () => {
    mount(op(), op({ id: "b", diameter: 4, toolNumber: 2 }));
    click(0);
    expect(groups()).toEqual([]);
    picker().dispatchEvent(new Event("pointerdown", { bubbles: true }));
    const [job, library] = groups();
    expect(job).toEqual(["In this job", 2]);
    expect(library[0]).toBe("Tool library");
    expect(library[1]).toBeGreaterThan(3);
  });

  test("goes to all that are picked, and out of the list for Undo", () => {
    mount(op(), op({ id: "b" }), op({ id: "c" }));
    click(0);
    click(1, { shiftKey: true });
    const { id, name } = endMill();
    choose(`id:${id}`);
    expect(doc.operations.map((o) => o.toolId)).toEqual([id, id, undefined]);
    expect(history).toHaveLength(1);
    expect(document.activeElement).not.toBe(picker());
    expect(picker().selectedOptions[0].text).toContain(name);
  });

  test("different ones say so, and that is not one to choose", () => {
    mount(op(), op({ id: "b", diameter: 4, toolNumber: 2 }));
    click(0);
    click(1, { ctrlKey: true });
    const shown = picker().selectedOptions[0];
    expect(shown.text).toBe("different");
    expect(shown.disabled).toBe(true);
  });

  test("an end mill on a drill makes it a Profile (inside), says so, and it stays picked", () => {
    mount(op({ name: "Drill 1", type: "drill", entityIds: ["c"], toolType: "drill", diameter: 3 }));
    click(0);
    choose(`id:${endMill().id}`);
    expect(doc.operations[0]).toMatchObject({ type: "profile", side: "inside" });
    expect(toasts()).toContain("Profile (inside)");
    expect(picked()).toEqual([0]);
    expect(shows("stepdown")).toBe(true);
    expect(history).toHaveLength(1);
  });
});

describe("a wide list", () => {
  const strip = (i: number) =>
    rows()[i].parentElement?.querySelector(".tp-quick-fields") as HTMLElement;
  const boxFields = () => box().querySelector(".tp-quick-fields") as HTMLElement;

  test("has the fields on every row, and the box says what they go to", async () => {
    mount(op(), op({ id: "b", depth: -9 }));
    expect(strip(0)).toBeNull();
    await widen(640);
    expect(rows().map((_, i) => control("depth", strip(i)).value)).toEqual(["-5.00", "-9.00"]);
    const heads = [...host.querySelectorAll(".tp-quick-columns span")].map((e) => e.textContent);
    expect(heads).toEqual([
      "Toolpath",
      "Tool",
      "Depth (mm)",
      "Stepdown (mm)",
      "Feed (mm/min)",
      "Time",
    ]);
    click(0);
    click(1, { ctrlKey: true });
    expect(box().hidden).toBe(false);
    expect(boxFields().hidden).toBe(true);
    type(control("depth", strip(1)), "4");
    expect(doc.operations.map((o) => o.depth)).toEqual([-4, -4]);
    await widen(300);
    expect(strip(0)).toBeNull();
    expect(boxFields().hidden).toBe(false);
  });

  test("going into a row's field picks that row, and typing changes that one only", async () => {
    mount(op(), op({ id: "b" }), op({ id: "c" }));
    await widen(640);
    click(0);
    click(1, { ctrlKey: true });
    const depth = control("depth", strip(2));
    type(depth, "2", null);
    expect(picked()).toEqual([2]);
    expect(control("depth", strip(2)), "the field that has the focus is not built again").toBe(
      depth,
    );
    expect(document.activeElement).toBe(depth);
    press(depth, "Enter");
    expect(doc.operations.map((o) => o.depth)).toEqual([-5, -5, -2]);
  });

  test("a field being typed in stays, whatever happens to the other rows", async () => {
    mount(op(), op({ id: "b" }), op({ id: "c" }));
    await widen(640);
    const depth = control("depth", strip(1));
    type(depth, "2", null);
    doc.operations = [...doc.operations.slice(1), op({ id: "new" })];
    doc.emitChange();
    expect(rows()).toHaveLength(3);
    expect(control("depth", strip(0))).toBe(depth);
    expect(document.activeElement).toBe(depth);
    expect(depth.value).toBe("2");
  });

  test("Tab goes from box to box and on to the next row, and back with Shift", async () => {
    mount(
      op({ type: "drill", entityIds: ["c"], toolType: "drill", diameter: 20 }),
      op({ id: "b" }),
    );
    await widen(640);
    const tab = (shiftKey = false) => {
      const e = new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true, shiftKey });
      document.activeElement?.dispatchEvent(e);
      return e.defaultPrevented;
    };
    const where = () => {
      const at = document.activeElement;
      const row = rows().findIndex((r) => r.parentElement?.contains(at));
      return [row, at?.closest<HTMLElement>("[data-field]")?.dataset.field];
    };
    control("depth", strip(0)).focus();
    // A drill has no stepdown and no feed.
    expect([tab(), ...where()]).toEqual([true, 1, "tool"]);
    expect([tab(), ...where()]).toEqual([true, 1, "depth"]);
    tab(true);
    expect([tab(true), ...where()]).toEqual([true, 0, "depth"]);
    control("feedrate", strip(1)).focus();
    expect(tab(), "from the last one out of the list").toBe(false);
  });

  test("the list holds still for a whole drag, and is drawn again after it", async () => {
    mount(op({}), op({ id: "b" }));
    const row = rows()[0];
    const at = (type: string) =>
      row.dispatchEvent(Object.assign(new Event(type, { bubbles: true }), { dataTransfer: {} }));
    const due = () => {
      doc.emitChange();
      return new Promise((done) => setTimeout(done, 5));
    };
    // The browser cancels the press when it turns into a drag.
    for (const type of ["pointerdown", "dragstart", "pointercancel"]) at(type);
    await due();
    expect(rows()[0], "in a drag").toBe(row);
    at("dragend");
    await due();
    expect(rows()[0], "after it").not.toBe(row);

    // A press that is cancelled and was never a drag ends there.
    const next = rows()[0];
    next.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    await due();
    expect(rows()[0], "pressed").toBe(next);
    next.dispatchEvent(new Event("pointercancel", { bubbles: true }));
    await due();
    expect(rows()[0], "let go of").not.toBe(next);
  });

  test("pressing in a field does not hold the list still", async () => {
    mount(op());
    await widen(640);
    picker(strip(0)).dispatchEvent(new Event("pointerdown", { bubbles: true }));
    doc.operations[0].name = "Renamed";
    doc.emitChange();
    expect(rows()[0].querySelector(".tp-op-name")?.textContent).toBe("Renamed");
  });

  test("on a laser is the list as it was", async () => {
    mount(op());
    doc.machineKind = "laser";
    await widen(640);
    expect(strip(0)).toBeNull();
    expect(host.classList.contains("cam-wide")).toBe(false);
    expect(host.querySelector<HTMLElement>(".tp-quick-columns")?.hidden).toBe(true);
  });
});

/**
 * The list is a second way in to what the form changes. Each change is made both ways on the
 * same job, and the machine has to be told the same.
 */
describe("the same change through the form and through the list", () => {
  const program = () =>
    generateGCode(doc.operations, doc)
      .split("\n")
      .filter((l) => !l.startsWith(";"))
      .join("\n");
  const throughForm = (label: string, text: string) => {
    host.querySelector<HTMLElement>('.tp-op-item .tp-icon-btn[title="Edit"]')?.click();
    const field = [...host.querySelectorAll<HTMLElement>(".tp-dialog .tp-field")].find(
      (f) => f.querySelector("label")?.textContent === label,
    );
    const input = field?.querySelector("input") as HTMLInputElement;
    input.value = text;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
    host.querySelector<HTMLElement>(".tp-apply-btn")?.click();
  };
  // Metric, because the form asks for a feed in the unit of the tool and the list in the drawing's.
  const lib = () => ({ ...loadLibrary().filter((t) => t.toolType === "end-mill")[0], unit: "mm" as const });
  const jobs: Record<string, () => CAMOperation> = {
    "a toolpath with its own cutter": () => op(),
    "one on a library tool": () => {
      const linked = op({ toolNumber: lib().number });
      linkOpToTool(linked, lib());
      return linked;
    },
    "one with formulas": () =>
      op({ depth: -18, paramExprs: { depth: "-stock", stepdown: "stock/6" }, stepdown: 3 }),
  };
  for (const [job, make] of Object.entries(jobs)) {
    test.each([
      ["depth", "Depth (mm)", "4"],
      ["depth", "Depth (mm)", "stock/2"],
      ["stepdown", "Stepdown (mm)", "0.8"],
      ["feedrate", "Feed (mm/min)", "432"],
    ])(`${job}: %s %s %s`, (field, label, text) => {
      const setUp = () => {
        mount(make());
        if (doc.operations[0].toolId) doc.tools = [lib()];
        doc.emitChange();
      };
      setUp();
      const before = program();
      throughForm(label, text);
      const form = program();
      expect(form, "the form changed something").not.toBe(before);
      setUp();
      click(0);
      type(control(field), text);
      expect(program()).toBe(form);
    });
  }
});
