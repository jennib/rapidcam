// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, test } from "vitest";
import {
  duplicateToolNumbers,
  loadLibrary,
  nextFreeToolNumber,
  saveLibrary,
} from "../src/cam/toolLibrary";
import { resolveOpTool, type ToolDef } from "../src/cam/types";
import { StorageKeys } from "../src/core/storageKeys";
import { generateGCode } from "../src/cam/gcode";
import { CADDocument } from "../src/model/document";
import { RectEntity } from "../src/model/entities";
import { closeAllModals } from "../src/ui/modal";
import { openToolLibraryDialog } from "../src/ui/toolLibraryDialog";
import { mountCamBar } from "./support/camBar";

/**
 * Tool numbers in the LIBRARY: allocation, the duplicate check, and the two
 * places the dialog surfaces them.
 *
 * The job-level half of this rule — two operations on one T-number — is tested
 * in `lint.test.ts` under `tool-number-collision`. The two are deliberately
 * different severities: here nothing is cut yet, so a duplicate is a rename.
 */

const feeds = { feedrate: 1000, plungeRate: 300, spindleSpeed: 18000, safeZ: 5 };
const mill = (id: string, number?: number): ToolDef => ({
  id,
  name: id,
  ...(number === undefined ? {} : { number }),
  toolType: "end-mill",
  diameter: 6,
  unit: "mm",
  ...feeds,
});

beforeEach(() => {
  document.body.innerHTML = "";
  localStorage.clear();
});
afterEach(() => {
  closeAllModals();
  document.body.innerHTML = "";
});

// --- allocation --------------------------------------------------------------

test("nextFreeToolNumber fills the lowest gap, not the end of the list", () => {
  // Delete the tool in pocket 2 and pocket 2 is what falls free.
  expect(nextFreeToolNumber([mill("a", 1), mill("c", 3)])).toBe(2);
  expect(nextFreeToolNumber([mill("a", 1), mill("b", 2)])).toBe(3);
  expect(nextFreeToolNumber([])).toBe(1);
});

test("nextFreeToolNumber ignores unnumbered tools rather than counting them", () => {
  // An unnumbered tool holds no slot, so it must not push the next one along.
  expect(nextFreeToolNumber([mill("a"), mill("b"), mill("c", 1)])).toBe(2);
});

// --- the duplicate check -----------------------------------------------------

test("duplicateToolNumbers names every shared number, ascending", () => {
  const dupes = duplicateToolNumbers([
    mill("a", 3),
    mill("b", 1),
    mill("c", 3),
    mill("d", 1),
    mill("e", 2),
  ]);
  expect(dupes).toEqual([1, 3]);
});

test("POSITIVE CONTROL: distinct numbers, and unnumbered tools, are not duplicates", () => {
  // Without this the assertion above passes just as well for a check that
  // reports every number in the library.
  expect(duplicateToolNumbers([mill("a", 1), mill("b", 2), mill("c", 3)])).toEqual([]);
  // `undefined` is "no slot assigned", not a value two tools can collide on.
  expect(duplicateToolNumbers([mill("a"), mill("b"), mill("c")])).toEqual([]);
});

// --- the seeded library ------------------------------------------------------

test("every builtin ships with its own number", () => {
  // The builtins are the library most users never edit, so a duplicate seeded
  // here would be a duplicate nobody chose — and the failure mode is a program
  // that runs one cutter's pass with another fitted.
  const builtins = loadLibrary();
  expect(builtins.length).toBeGreaterThan(1);
  for (const t of builtins) expect(typeof t.number).toBe("number");
  expect(duplicateToolNumbers(builtins)).toEqual([]);
});

test("a library saved before the field existed backfills builtins only", () => {
  // Matches the `unit` backfill: a builtin id gets the number it was seeded
  // with, and a tool the USER made stays unnumbered, because the app does not
  // know which pocket their bits live in and guessing is how two collide.
  const seeded = loadLibrary().map((t) => t.id);
  const stripped = loadLibrary().map(({ number: _n, ...rest }) => rest as ToolDef);
  stripped.push(mill("user-tool"));
  saveLibrary(stripped);
  // "Saved before the field existed" also means before the backfill ever ran.
  localStorage.removeItem(StorageKeys.toolLibraryNumbersBackfilled);

  const reloaded = loadLibrary();
  for (const t of reloaded) {
    if (seeded.includes(t.id)) expect(typeof t.number).toBe("number");
    else expect(t.number).toBeUndefined();
  }
  expect(duplicateToolNumbers(reloaded)).toEqual([]);
});

test("the backfill runs once: a built-in's cleared Tool # stays cleared", () => {
  // It used to run on every load, so blanking a built-in's number was undone by
  // the next read of the library.
  const lib = loadLibrary();
  const { number: _n, ...cleared } = lib[0];
  saveLibrary([cleared as ToolDef, ...lib.slice(1)]);
  expect(loadLibrary()[0].number).toBeUndefined();
  expect(loadLibrary()[0].number).toBeUndefined();
});

// --- the dialog --------------------------------------------------------------

const numberInput = () => document.querySelector<HTMLInputElement>('[data-testid="tlib-number"]');
const warning = () => document.querySelector<HTMLElement>('[data-testid="tlib-number-warning"]');

const selectToolNamed = (name: string) => {
  const item = [...document.querySelectorAll<HTMLElement>(".tlib-list-item")].find((el) =>
    el.textContent?.includes(name),
  );
  item?.click();
};

// `loadLibrary` merges any missing builtins back in, so a saved fixture is never
// the whole list and never the initial selection — every case below picks the
// tool it means by name.
test("the editor shows the selected tool's number, and blank when it has none", () => {
  saveLibrary([...loadLibrary(), mill("roughing-mill", 41), mill("unslotted-mill")]);
  openToolLibraryDialog("mm");

  selectToolNamed("roughing-mill");
  expect(numberInput()?.value).toBe("41");

  selectToolNamed("unslotted-mill");
  expect(numberInput()?.value).toBe("");
});

test("typing a number another tool already uses warns, and names that tool", () => {
  saveLibrary([...loadLibrary(), mill("roughing-mill", 41), mill("finishing-mill", 42)]);
  openToolLibraryDialog("mm");
  selectToolNamed("roughing-mill");
  expect(warning()).toBeNull();

  const inp = numberInput()!;
  inp.value = "42";
  inp.dispatchEvent(new Event("change"));

  const w = warning();
  expect(w).not.toBeNull();
  // Naming the other tool is the point — "something is wrong" is not actionable.
  expect(w?.textContent).toContain("finishing-mill");
  expect(w?.textContent).toContain("42");
});

test("POSITIVE CONTROL: renumbering to a free slot clears the warning", () => {
  // Guards the assertion above from a warning that is simply always present.
  saveLibrary([...loadLibrary(), mill("roughing-mill", 41), mill("finishing-mill", 42)]);
  openToolLibraryDialog("mm");
  selectToolNamed("roughing-mill");
  const inp = numberInput()!;
  inp.value = "42";
  inp.dispatchEvent(new Event("change"));
  expect(warning()).not.toBeNull();

  numberInput()!.value = "43";
  numberInput()!.dispatchEvent(new Event("change"));
  expect(warning()).toBeNull();
});

test("clearing the box unassigns the number rather than keeping the old one", () => {
  saveLibrary([...loadLibrary(), mill("roughing-mill", 41)]);
  openToolLibraryDialog("mm");
  selectToolNamed("roughing-mill");
  const inp = numberInput()!;
  inp.value = "";
  inp.dispatchEvent(new Event("change"));

  expect(loadLibrary().find((t) => t.id === "roughing-mill")?.number).toBeUndefined();
  expect(numberInput()?.value).toBe("");
});

test("a new tool takes a free number rather than colliding with an existing one", () => {
  // Asserted against whatever the library holds rather than a literal, so
  // adding a builtin cannot quietly turn this into a tautology.
  const before = loadLibrary();
  const taken = new Set(before.map((t) => t.number));
  openToolLibraryDialog("mm");
  const addBtn = [...document.querySelectorAll<HTMLElement>("button")].find(
    (b) => b.textContent === "+ New Tool",
  );
  addBtn?.click();

  const assigned = Number(numberInput()?.value);
  expect(Number.isFinite(assigned)).toBe(true);
  expect(taken.has(assigned)).toBe(false);
  expect(duplicateToolNumbers(loadLibrary())).toEqual([]);
  expect(warning()).toBeNull();
});

// --- seeding an operation ----------------------------------------------------

/**
 * The other half of the feature: a library tool's number seeds the operation's
 * Tool # when it is loaded, and the operation owns it from there. Driven through
 * the real Add-Toolpath dialog rather than the section in isolation, because the
 * bug this guards against is a wiring one.
 */
function openOpDialog(doc: CADDocument): HTMLElement {
  const host = document.createElement("div");
  document.body.appendChild(host);
  mountCamBar(host, doc);
  const addBtn = [...host.querySelectorAll("button.cam-add-btn")].find((b) =>
    b.textContent?.includes("Add Toolpath"),
  ) as HTMLButtonElement | undefined;
  if (!addBtn) throw new Error("no '+ Add Toolpath' button");
  addBtn.click();
  const dialog = document.querySelector(".tp-dialog") as HTMLElement | null;
  if (!dialog) throw new Error("dialog did not open");
  return dialog;
}

const opRowInput = (dialog: HTMLElement, label: string): HTMLInputElement => {
  const found = [...dialog.querySelectorAll(".tp-field")].find((f) =>
    f.querySelector("label")?.textContent?.startsWith(label),
  );
  if (!found) throw new Error(`no field row labelled "${label}"`);
  return found.querySelector("input") as HTMLInputElement;
};

/** Open the in-dialog library picker and click the tool named `name`. */
function loadFromLibrary(dialog: HTMLElement, name: string): void {
  const loadBtn = [...dialog.querySelectorAll("button")].find((b) =>
    b.textContent?.includes("Load from Library"),
  ) as HTMLButtonElement | undefined;
  if (!loadBtn) throw new Error("no 'Load from Library' button");
  loadBtn.click();
  // By class, not by shape. This used to look for "a div with exactly three
  // children containing the name", which matched the Tool SECTION the moment it
  // grew a third child, and clicking that toggles the section rather than
  // loading anything — three tests failed on a change that had nothing to do
  // with tool numbers.
  const row = [...dialog.querySelectorAll<HTMLElement>(".tp-lib-row")].find((d) =>
    d.textContent?.includes(name),
  );
  if (!row) throw new Error(`no library row for "${name}"`);
  row.click();
}

const millDoc = (): CADDocument => {
  const doc = new CADDocument({ width: 300, height: 200 }, "mm");
  doc.stockThickness = 19.05;
  // Selected, because Apply refuses an op with nothing valid to cut.
  doc.add(new RectEntity({ x: 0, y: 0 }, { x: 100, y: 100 })).selected = true;
  return doc;
};

/** Click "Save to Library" and answer the name prompt. */
async function saveToLibraryAs(dialog: HTMLElement, name: string): Promise<void> {
  const btn = [...dialog.querySelectorAll("button")].find(
    (b) => b.textContent === "Save to Library",
  ) as HTMLButtonElement;
  btn.click();
  await Promise.resolve();
  const input = document.querySelector<HTMLInputElement>(".tp-prompt .tp-input");
  if (!input) throw new Error("no name prompt");
  input.value = name;
  const ok = [...document.querySelectorAll<HTMLButtonElement>(".tp-prompt button")].find(
    (b) => b.textContent === "Save",
  );
  ok?.click();
  await Promise.resolve();
  await Promise.resolve();
}

const apply = (dialog: HTMLElement) =>
  (dialog.querySelector(".tp-apply-btn") as HTMLButtonElement).click();

test("loading a library tool seeds the operation's Tool #", () => {
  saveLibrary([...loadLibrary(), mill("roughing-mill", 41)]);
  const dialog = openOpDialog(millDoc());
  expect(opRowInput(dialog, "Tool #").value).not.toBe("41");

  loadFromLibrary(dialog, "roughing-mill");

  expect(opRowInput(dialog, "Tool #").value).toBe("41");
});

test("a tool with no number leaves the operation's Tool # alone", () => {
  // Absent means "no slot assigned", so it must not stamp a 1 over whatever the
  // operation already had — that is the collision the linter exists to catch.
  saveLibrary([...loadLibrary(), mill("unslotted-mill")]);
  const dialog = openOpDialog(millDoc());
  const before = opRowInput(dialog, "Tool #").value;

  loadFromLibrary(dialog, "unslotted-mill");

  expect(opRowInput(dialog, "Tool #").value).toBe(before);
});

test("overriding the seeded Tool # keeps the operation linked to its library tool", () => {
  // The whole point of the override: this job loads that cutter in a different
  // slot. Forking here would trade the number for the feeds-and-geometry link,
  // which is the one thing toolId is for.
  saveLibrary([...loadLibrary(), mill("roughing-mill", 41)]);
  const doc = millDoc();
  const dialog = openOpDialog(doc);
  loadFromLibrary(dialog, "roughing-mill");

  const numInp = opRowInput(dialog, "Tool #");
  numInp.value = "9";
  numInp.dispatchEvent(new Event("change"));
  apply(dialog);

  expect(doc.operations).toHaveLength(1);
  expect(doc.operations[0].toolId).toBe("roughing-mill");
  expect(doc.operations[0].toolNumber).toBe(9);
});

test("POSITIVE CONTROL: editing a tool-DEFINING field still forks off the library tool", () => {
  // Guards the assertion above from a fork mechanism that has simply stopped
  // working: changing the diameter means "this is a different cutter", and must
  // still drop the link.
  saveLibrary([...loadLibrary(), mill("roughing-mill", 41)]);
  const doc = millDoc();
  const dialog = openOpDialog(doc);
  loadFromLibrary(dialog, "roughing-mill");

  const diaInp = opRowInput(dialog, "Diameter");
  diaInp.value = "3";
  diaInp.dispatchEvent(new Event("change"));
  apply(dialog);

  expect(doc.operations[0].toolId).toBeUndefined();
});

test("saving a tool onto a number the library already uses says so", async () => {
  // The one route that puts a duplicate INTO the library, and so the one place
  // the library dialog's own warning would never be seen.
  saveLibrary([...loadLibrary(), mill("finishing-mill", 41)]);
  const dialog = openOpDialog(millDoc());
  const numInp = opRowInput(dialog, "Tool #");
  numInp.value = "41";
  numInp.dispatchEvent(new Event("change"));

  await saveToLibraryAs(dialog, "a-second-mill");

  const msg = document.querySelector('[role="status"]')?.textContent ?? "";
  expect(msg).toContain("T41");
  expect(msg).toContain("finishing-mill");
});

test("POSITIVE CONTROL: saving onto a free number says nothing", async () => {
  // Guards the assertion above from a toast that fires on every save.
  saveLibrary([...loadLibrary(), mill("finishing-mill", 41)]);
  const dialog = openOpDialog(millDoc());
  const numInp = opRowInput(dialog, "Tool #");
  numInp.value = "43";
  numInp.dispatchEvent(new Event("change"));

  await saveToLibraryAs(dialog, "a-second-mill");

  expect(document.querySelector('[role="status"]')).toBeNull();
  expect(loadLibrary().find((t) => t.name === "a-second-mill")?.number).toBe(43);
});

// --- a library edit must not reach a saved job -------------------------------

test("editing a library tool's number never renumbers an operation already using it", () => {
  // The direction that matters at the machine. Three separate things stop it —
  // the library dialog writes localStorage and holds no `doc` reference,
  // `doc.tools` is written only by an explicit "Load from Library", and
  // resolveOpTool does not override toolNumber — so this asserts the OUTCOME,
  // which stays true if any one of the three is refactored, and fails if the
  // last of them goes.
  saveLibrary([...loadLibrary(), mill("roughing-mill", 41)]);
  const doc = millDoc();
  const dialog = openOpDialog(doc);
  loadFromLibrary(dialog, "roughing-mill");
  apply(dialog);
  expect(doc.operations[0].toolNumber).toBe(41);
  expect(generateGCode(doc.operations, doc)).toMatch(/\bT41\b/);

  // Renumber the embedded tool the operation points at.
  const embedded = doc.tools.find((t) => t.id === "roughing-mill");
  expect(embedded).toBeDefined();
  embedded!.number = 7;

  expect(resolveOpTool(doc.operations[0], doc.tools).toolNumber).toBe(41);
  const after = generateGCode(doc.operations, doc);
  // Positive half first: a program that emitted no T-word at all would satisfy
  // the negative one on its own.
  expect(after).toMatch(/\bT41\b/);
  expect(after).not.toMatch(/\bT7\b/);
});

test("the Tool Library dialog cannot touch a document's embedded tools", () => {
  // The library and the file are separate stores on purpose: what is embedded in
  // a .rcam is the snapshot the job was built against. Renumbering in the
  // manager is a change to the workshop, not to a saved job.
  saveLibrary([...loadLibrary(), mill("roughing-mill", 41)]);
  const doc = millDoc();
  doc.tools = [mill("roughing-mill", 41)];
  const snapshot = JSON.stringify(doc.tools);

  openToolLibraryDialog("mm");
  selectToolNamed("roughing-mill");
  const inp = numberInput()!;
  inp.value = "7";
  inp.dispatchEvent(new Event("change"));

  expect(loadLibrary().find((t) => t.id === "roughing-mill")?.number).toBe(7);
  expect(JSON.stringify(doc.tools)).toBe(snapshot);
});
