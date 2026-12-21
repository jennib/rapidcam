// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, test } from "vitest";
import { loadLibrary, saveLibrary } from "../src/cam/toolLibrary";
import type { ToolDef } from "../src/cam/types";
import { CADDocument } from "../src/model/document";
import { RectEntity } from "../src/model/entities";
import { closeAllModals } from "../src/ui/modal";
import { mountCamBar } from "./support/camBar";

/**
 * A library tool's step down SEEDS the operation it is loaded into, the way its
 * T-number does (`toolNumbers.test.ts`): picking the tool sets the op's
 * Stepdown, and the op owns it from there. Driven through the real Add-Toolpath
 * dialog, because the tool and the Stepdown row live in different sections and
 * the thing that can break is the wiring between them.
 */

const mill = (id: string, stepdown?: number): ToolDef => ({
  id,
  name: id,
  toolType: "end-mill",
  diameter: 6,
  unit: "mm",
  feedrate: 1000,
  plungeRate: 300,
  spindleSpeed: 18000,
  safeZ: 5,
  ...(stepdown === undefined ? {} : { stepdown }),
});

beforeEach(() => {
  document.body.innerHTML = "";
  localStorage.clear();
});

afterEach(() => {
  closeAllModals();
  document.body.innerHTML = "";
});

const millDoc = (): CADDocument => {
  const doc = new CADDocument({ width: 300, height: 200 }, "mm");
  doc.stockThickness = 19.05;
  doc.add(new RectEntity({ x: 0, y: 0 }, { x: 100, y: 100 })).selected = true;
  return doc;
};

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

const stepInput = (dialog: HTMLElement): HTMLInputElement => {
  const found = [...dialog.querySelectorAll(".tp-field")].find((f) =>
    f.querySelector("label")?.textContent?.startsWith("Stepdown"),
  );
  if (!found) throw new Error("no Stepdown row");
  return found.querySelector("input") as HTMLInputElement;
};

function loadFromLibrary(dialog: HTMLElement, name: string): void {
  const loadBtn = [...dialog.querySelectorAll("button")].find((b) =>
    b.textContent?.includes("Load from Library"),
  ) as HTMLButtonElement;
  loadBtn.click();
  const row = [...dialog.querySelectorAll<HTMLElement>(".tp-lib-row")].find((d) =>
    d.textContent?.includes(name),
  );
  if (!row) throw new Error(`no library row for "${name}"`);
  row.click();
}

const apply = (dialog: HTMLElement) =>
  (dialog.querySelector(".tp-apply-btn") as HTMLButtonElement).click();

test("loading a tool with a step down sets the toolpath's Stepdown", () => {
  saveLibrary([...loadLibrary(), mill("deep-mill", 2.75)]);
  const doc = millDoc();
  const dialog = openOpDialog(doc);
  expect(parseFloat(stepInput(dialog).value)).not.toBe(2.75);

  loadFromLibrary(dialog, "deep-mill");
  expect(parseFloat(stepInput(dialog).value)).toBe(2.75);

  apply(dialog);
  expect(doc.operations[0].stepdown).toBe(2.75);
  // Still linked: a seeded field is not a fork off the library tool.
  expect(doc.operations[0].toolId).toBe("deep-mill");
});

test("a tool with no step down leaves the toolpath's alone", () => {
  saveLibrary([...loadLibrary(), mill("plain-mill")]);
  const dialog = openOpDialog(millDoc());
  const before = stepInput(dialog).value;
  loadFromLibrary(dialog, "plain-mill");
  expect(stepInput(dialog).value).toBe(before);
});

test("a step down bound to a formula is not overwritten", () => {
  saveLibrary([...loadLibrary(), mill("deep-mill", 2.75)]);
  const doc = millDoc();
  const dialog = openOpDialog(doc);
  const inp = stepInput(dialog);
  inp.value = "stock / 10";
  inp.dispatchEvent(new Event("change"));

  loadFromLibrary(dialog, "deep-mill");
  apply(dialog);

  expect(doc.operations[0].paramExprs?.stepdown).toBe("stock / 10");
  expect(doc.operations[0].stepdown).toBeCloseTo(1.905, 6);
});

test("POSITIVE CONTROL: the formula test above can see a formula at all", () => {
  // Without this, a row that silently dropped the typed formula would make the
  // test above pass for the wrong reason.
  const doc = millDoc();
  const dialog = openOpDialog(doc);
  const inp = stepInput(dialog);
  inp.value = "stock / 10";
  inp.dispatchEvent(new Event("change"));
  apply(dialog);
  expect(doc.operations[0].paramExprs?.stepdown).toBe("stock / 10");
});

test("Save to Library keeps the toolpath's Stepdown on the new tool", async () => {
  const dialog = openOpDialog(millDoc());
  const inp = stepInput(dialog);
  inp.value = "2.2";
  inp.dispatchEvent(new Event("change"));

  const btn = [...dialog.querySelectorAll("button")].find(
    (b) => b.textContent === "Save to Library",
  ) as HTMLButtonElement;
  btn.click();
  await Promise.resolve();
  const name = document.querySelector<HTMLInputElement>(".tp-prompt .tp-input")!;
  name.value = "saved-mill";
  [...document.querySelectorAll<HTMLButtonElement>(".tp-prompt button")]
    .find((b) => b.textContent === "Save")!
    .click();
  await Promise.resolve();
  await Promise.resolve();

  expect(loadLibrary().find((t) => t.name === "saved-mill")?.stepdown).toBe(2.2);
});
