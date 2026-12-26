// @vitest-environment happy-dom
/**
 * The two dialog readouts of "this bit cannot cut this shape": the per-area row
 * in the region picker, and the dialog-level block for entity-bound geometry.
 *
 * Both must also TRACK the bit — the fix for the warning is to shrink the tool,
 * and a warning that keeps describing the previous cutter would make the fix
 * look like it did nothing. That is the half a static snapshot would miss, so
 * every case here drives the diameter field and re-reads.
 *
 * Layout is NOT asserted: happy-dom has no layout engine and calls a hidden
 * control visible. Visibility is covered in e2e/emptyToolpathWarning.e2e.ts.
 */
import { beforeEach, expect, test, vi } from "vitest";
import { CADDocument } from "../src/model/document";
import { CircleEntity, RectEntity } from "../src/model/entities";
import { defaultJointSettings } from "../src/model/fingerJoint";
import { mountCamBar } from "./support/camBar";
import { libraryWithoutEndMills } from "./support/library";

// Each test opens its own dialog; without this `querySelector(".tp-dialog")`
// finds the PREVIOUS test's dialog, bound to a different document.
beforeEach(() => {
  document.body.innerHTML = "";
  // Every diameter below is typed in millimetres, into the ⌀6 mm cutter's row.
  // The library's 1/8" end mill reads in inches, where "6" is six inches.
  libraryWithoutEndMills();
});

/** A 60×24 tag with a ⌀6 keyring hole — the reported design, reduced. */
function tagDoc(): { doc: CADDocument; hole: CircleEntity } {
  const doc = new CADDocument({ width: 90, height: 50 });
  doc.stockThickness = 3;
  const body = new RectEntity({ x: 15, y: 12 }, { x: 75, y: 36 });
  const hole = new CircleEntity({ x: 25, y: 24 }, 3);
  doc.entities.push(body, hole);
  return { doc, hole };
}

function openDialog(doc: CADDocument): HTMLElement {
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

/** Set the op type, which the sections key all their visibility off. */
function setType(dialog: HTMLElement, value: string): void {
  const sel = dialog.querySelector('[data-testid="op-type-select"]') as HTMLSelectElement;
  sel.value = value;
  sel.dispatchEvent(new Event("change"));
}

/** The `.tp-field` row whose label starts with `label`. */
function row(dialog: HTMLElement, label: string): HTMLElement {
  const found = [...dialog.querySelectorAll(".tp-field")].find((f) =>
    f.querySelector("label")?.textContent?.startsWith(label),
  );
  if (!found) throw new Error(`no field row labelled "${label}"`);
  return found as HTMLElement;
}

/** Type a new diameter and commit it the way the dialog listens for. */
function setDiameter(dialog: HTMLElement, mm: number): void {
  const inp = row(dialog, "Diameter").querySelector("input") as HTMLInputElement;
  inp.value = String(mm);
  inp.dispatchEvent(new Event("change"));
}

/**
 * Switch to flood-fill areas, then press Pick.
 *
 * Both halves matter: a new pocket defaults to "Explicit Entities", and the
 * region pick handler is installed by pick mode rather than by the dialog — miss
 * either and seeding silently does nothing while every row assertion reads zero.
 */
function startAreaPick(dialog: HTMLElement, doc: CADDocument): void {
  const mode = dialog.querySelector(".tp-boundary-mode") as HTMLSelectElement | null;
  if (!mode) throw new Error("no boundary-mode select");
  mode.value = "regions";
  mode.dispatchEvent(new Event("change"));
  const btn = [...dialog.querySelectorAll("button")].find((b) => b.textContent === "Pick") as
    | HTMLButtonElement
    | undefined;
  if (!btn) throw new Error("no Pick button");
  // Pick mode is ALREADY on when the dialog opens — clicking unconditionally
  // turns it off, and the region handler with it, so the seed goes nowhere.
  if (!btn.classList.contains("active")) btn.click();
  // A probe that cannot fail proves nothing: if the handler is missing, every
  // row assertion below reads zero and looks like a broken feature.
  if (!doc.regionPickHandler) throw new Error("region pick handler was not installed");
}

const areaWarnText = (dialog: HTMLElement): string[] =>
  [...dialog.querySelectorAll(".tp-area-warn")].map((e) => e.textContent ?? "");

const reachWarn = (dialog: HTMLElement): HTMLElement | null =>
  dialog.querySelector(".tp-reach-warn");

test("picking the ⌀6 hole with a ⌀6 bit warns on the area row", () => {
  const { doc } = tagDoc();
  const dialog = openDialog(doc);
  setType(dialog, "pocket");
  setDiameter(dialog, 6);
  startAreaPick(dialog, doc);

  // Seed a region inside the keyring hole — the click the user actually made.
  doc.regionPickHandler?.({ x: 25, y: 24 });

  const warns = areaWarnText(dialog);
  expect(warns).toHaveLength(1);
  expect(warns[0]).toContain("too small");
  expect(warns[0]).toContain("cuts nothing");
});

test("the area warning names the bit and follows it down", () => {
  const { doc } = tagDoc();
  const dialog = openDialog(doc);
  setType(dialog, "pocket");
  setDiameter(dialog, 6);
  startAreaPick(dialog, doc);
  doc.regionPickHandler?.({ x: 25, y: 24 });
  expect(areaWarnText(dialog)[0]).toContain("6");

  // The user's own fix. Without the tool-change subscription this row keeps
  // saying "too small for the ⌀6mm bit" forever.
  setDiameter(dialog, 2);
  expect(areaWarnText(dialog)).toEqual([]);
});

test("an area the bit fits carries no warning at all", () => {
  // Positive control: the row renders for a good area too, so the assertion
  // above is about the warning and not about the list failing to build.
  const { doc } = tagDoc();
  const dialog = openDialog(doc);
  setType(dialog, "pocket");
  setDiameter(dialog, 6);
  startAreaPick(dialog, doc);
  doc.regionPickHandler?.({ x: 60, y: 24 }); // inside the tag body, clear of the hole

  expect(dialog.querySelectorAll(".tp-entity-row").length).toBeGreaterThan(0);
  expect(areaWarnText(dialog)).toEqual([]);
});

test("region mode leaves the dialog-level block hidden — the rows already said it", () => {
  const { doc } = tagDoc();
  const dialog = openDialog(doc);
  setType(dialog, "pocket");
  setDiameter(dialog, 6);
  startAreaPick(dialog, doc);
  doc.regionPickHandler?.({ x: 25, y: 24 });

  expect(areaWarnText(dialog)).toHaveLength(1);
  expect(reachWarn(dialog)?.style.display).toBe("none");
});

test("switching to areas while Pick is on rebinds the canvas handler", () => {
  // A pocket opens with Pick already active in ENTITY mode. Choosing
  // "Flood-fill Regions" used to leave the entity handler bound, so clicking a
  // face did nothing and the area list stayed empty with no explanation.
  const { doc } = tagDoc();
  const dialog = openDialog(doc);
  setType(dialog, "pocket");
  const mode = dialog.querySelector(".tp-boundary-mode") as HTMLSelectElement;
  mode.value = "regions";
  mode.dispatchEvent(new Event("change"));

  expect(doc.regionPickHandler).toBeTruthy();
  doc.regionPickHandler?.({ x: 60, y: 24 });
  expect(dialog.querySelectorAll(".tp-entity-row").length).toBe(1);
});

test("an inside profile swallowed by its own bit warns at dialog level", () => {
  // The case no area row can speak for: entity-bound geometry.
  const { doc, hole } = tagDoc();
  hole.selected = true;
  const dialog = openDialog(doc);
  setType(dialog, "profile-inside");
  setDiameter(dialog, 6);

  const warn = reachWarn(dialog);
  expect(warn?.style.display).toBe("");
  expect(warn?.textContent).toContain("the toolpath will be empty");
  // The op name is stripped: it is redundant beside the name field above.
  expect(warn?.textContent?.startsWith("Warning · no part")).toBe(true);

  setDiameter(dialog, 2);
  expect(reachWarn(dialog)?.style.display).toBe("none");
});

test("a joint's tight relief is named, and the warning goes when the joint is changed beside the form", async () => {
  const doc = new CADDocument({ width: 300, height: 250 });
  doc.stockThickness = 10;
  const a = new RectEntity({ x: 90, y: 100 }, { x: 110, y: 170 });
  const b = new RectEntity({ x: 120, y: 100 }, { x: 140, y: 170 });
  doc.entities.push(a, b);
  doc.fingerJoints.push({
    id: "fj",
    ...defaultJointSettings("mm", 10),
    fingerW: 8,
    gapW: 8,
    allowance: 0.3,
    filletR: 1.5,
    a: { entityId: a.id, edgeKey: "mid_r" },
    b: { entityId: b.id, edgeKey: "mid_l" },
  });
  doc.syncJoints();
  a.selected = true;
  b.selected = true;
  const dialog = openDialog(doc);
  setType(dialog, "profile-outside");
  setDiameter(dialog, 3.175);

  const warn = reachWarn(dialog);
  expect(warn?.style.display).toBe("");
  expect(warn?.textContent).toContain("Set Relief radius in the Finger Joint tool to at least 1.59 mm");
  expect(warn?.textContent).not.toContain("widen the features");

  // The Finger Joint panel is open beside the form: nothing in the form changes.
  doc.fingerJoints[0].filletR = 1.59;
  doc.syncJoints();
  doc.emitChange();
  await vi.waitFor(() => expect(reachWarn(dialog)?.style.display).toBe("none"));
});

test("a joint that could not be drawn is said in the form, with why, until the stock is put right", async () => {
  const doc = new CADDocument({ width: 300, height: 250 });
  doc.stockThickness = 0.6;
  const a = new RectEntity({ x: 90, y: 100 }, { x: 110, y: 170 });
  const b = new RectEntity({ x: 120, y: 100 }, { x: 140, y: 170 });
  doc.entities.push(a, b);
  doc.fingerJoints.push({
    id: "fj",
    ...defaultJointSettings("mm", 10),
    a: { entityId: a.id, edgeKey: "mid_r" },
    b: { entityId: b.id, edgeKey: "mid_l" },
  });
  doc.syncJoints();
  a.selected = true;
  const dialog = openDialog(doc);
  setType(dialog, "profile-outside");
  setDiameter(dialog, 3.175);

  const warn = reachWarn(dialog);
  expect(warn?.style.display).toBe("");
  expect(warn?.textContent).toContain("A finger joint is not drawn: the material (0.60 mm) is too thin");

  doc.stockThickness = 10;
  doc.syncJoints();
  doc.emitChange();
  await vi.waitFor(() => expect(reachWarn(dialog)?.style.display).toBe("none"));
});

test("the boundary select carries the dialog select class, so it is styled and sized like the rest", () => {
  const { doc } = tagDoc();
  const dialog = openDialog(doc);
  setType(dialog, "pocket");
  const mode = dialog.querySelector(".tp-boundary-mode") as HTMLSelectElement;
  // Styling and field sizing hang off the `unit` class. The old `d-input` class had no rule,
  // so the select rendered as an unstyled light box.
  expect(mode.classList.contains("unit")).toBe(true);
  expect(mode.classList.contains("d-input")).toBe(false);
});

test("rows whose picker has long option names put the label above the picker", () => {
  // Side by side the picker gets about 190px, and the longest German options ("In einen Bereich
  // klicken (Flächenfüllung)", "Die Opferplatte — die Maschine muss leer sein") were cut off there.
  // The layout is visual, so this only pins the class that the stylesheet hangs it on.
  const { doc } = tagDoc();
  const dialog = openDialog(doc);
  setType(dialog, "pocket");
  expect(row(dialog, "What to cut").classList.contains("tp-stacked")).toBe(true);
  expect(row(dialog, "Clearing").classList.contains("tp-stacked")).toBe(true);
  setType(dialog, "face");
  expect(row(dialog, "Skim").classList.contains("tp-stacked")).toBe(true);
});
