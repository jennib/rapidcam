// @vitest-environment happy-dom
/**
 * The toolpath dialog for facing a drawn area, driven the way a user does:
 * choose Facing, choose "A drawn area", click inside the shape, Apply.
 *
 * The failure this guards is the quiet one. The emitter and the preview could
 * flatten a region for a whole session before this existed, because nothing in
 * the dialog could make one: the Skim dropdown offered the blank and the
 * spoilboard, and the canvas picker was the outline picker. A region option
 * added to the dropdown alone would have saved an op with no regions — which
 * posts a "no shape picked" note and cuts nothing.
 *
 * Layout is not asserted (happy-dom has none); visibility is the inline display
 * the dialog sets.
 */
import { beforeEach, describe, expect, test } from "vitest";
import { CADDocument } from "../src/model/document";
import { RectEntity } from "../src/model/entities";
import { mountCamBar } from "./support/camBar";

beforeEach(() => {
  document.body.innerHTML = "";
});

function areaDoc(): CADDocument {
  const doc = new CADDocument({ width: 200, height: 150 });
  doc.stockThickness = 20;
  doc.add(new RectEntity({ x: 50, y: 40 }, { x: 90, y: 70 }));
  return doc;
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

function setType(dialog: HTMLElement, value: string): void {
  const sel = dialog.querySelector('[data-testid="op-type-select"]') as HTMLSelectElement;
  sel.value = value;
  sel.dispatchEvent(new Event("change"));
}

/** The Skim select: the one offering a "region" option. */
function targetSelect(dialog: HTMLElement): HTMLSelectElement {
  const sel = [...dialog.querySelectorAll("select")].find((s) =>
    [...s.options].some((o) => o.value === "bed"),
  );
  if (!sel) throw new Error("no facing target select");
  return sel;
}

function setTarget(dialog: HTMLElement, v: string): void {
  const sel = targetSelect(dialog);
  sel.value = v;
  sel.dispatchEvent(new Event("change"));
}

const shown = (el: HTMLElement | null) => !!el && el.style.display !== "none";

/** The `.tp-field` row whose label starts with `label`, or null. */
function row(dialog: HTMLElement, label: string): HTMLElement | null {
  return ([...dialog.querySelectorAll(".tp-field")].find((f) =>
    f.querySelector("label")?.textContent?.startsWith(label),
  ) ?? null) as HTMLElement | null;
}

function typeInto(r: HTMLElement | null, value: string): void {
  const inp = r?.querySelector("input") as HTMLInputElement | null;
  if (!inp) throw new Error("row has no input");
  inp.value = value;
  inp.dispatchEvent(new Event("change"));
}

describe("Facing → A drawn area", () => {
  test("the option exists, and choosing it arms the canvas for clicking inside a shape", () => {
    const doc = areaDoc();
    const dialog = openDialog(doc);
    setType(dialog, "face");
    expect([...targetSelect(dialog).options].map((o) => o.value)).toEqual([
      "stock",
      "bed",
      "region",
    ]);
    // Control: facing the blank picks nothing by clicking inside a shape.
    expect(doc.regionPickHandler).toBeFalsy();

    setTarget(dialog, "region");
    expect(doc.regionPickHandler).toBeTruthy();

    // And back again: the blank takes nothing from the canvas.
    setTarget(dialog, "stock");
    expect(doc.regionPickHandler).toBeFalsy();
  });

  test("its own rows show for it and only for it; Depth becomes the finish level", () => {
    const dialog = openDialog(areaDoc());
    setType(dialog, "face");
    expect(shown(row(dialog, "Stands above zero"))).toBe(false);
    expect(shown(row(dialog, "Stay inside the line"))).toBe(false);
    expect(row(dialog, "Finish level")).toBeNull();
    expect(shown(row(dialog, "Start depth"))).toBe(true);

    setTarget(dialog, "region");
    expect(shown(row(dialog, "Stands above zero"))).toBe(true);
    expect(shown(row(dialog, "Stay inside the line"))).toBe(true);
    expect(row(dialog, "Finish level")).not.toBeNull();
    // The emitter reads no start depth here, so the dialog offers none.
    expect(shown(row(dialog, "Start depth"))).toBe(false);
  });

  test("a new area says it has nothing to cut until the height is entered", () => {
    const dialog = openDialog(areaDoc());
    setType(dialog, "face");
    setTarget(dialog, "region");
    const note = dialog.querySelector('[data-testid="face-region-empty"]') as HTMLElement;
    expect(shown(note)).toBe(true);
    typeInto(row(dialog, "Stands above zero"), "2");
    expect(shown(note)).toBe(false);
  });

  test("Apply saves the area, its height and the edge choice — and no start depth", () => {
    const doc = areaDoc();
    const dialog = openDialog(doc);
    setType(dialog, "face");
    typeInto(row(dialog, "Start depth"), "-0.5"); // set while still facing the blank
    setTarget(dialog, "region");
    typeInto(row(dialog, "Stands above zero"), "2");
    (dialog.querySelector('[data-testid="face-stay-inside"]') as HTMLInputElement).click();
    doc.regionPickHandler?.({ x: 70, y: 55 });
    dialog.querySelector<HTMLButtonElement>(".tp-apply-btn")?.click();

    expect(doc.operations).toHaveLength(1);
    const op = doc.operations[0];
    expect(op.type).toBe("face");
    expect(op.faceTarget).toBe("region");
    expect(op.regions).toHaveLength(1);
    expect(op.faceTop).toBe(2);
    expect(op.faceStayInside).toBe(true);
    // Switching to the area started the finish level at 0, level with zero.
    // (The depth clamp writes -0, which saves as 0; compare by value.)
    expect(op.depth === 0).toBe(true);
    expect(op.startDepth).toBeUndefined();
  });

  test("facing the blank saves none of the area's fields", () => {
    const doc = areaDoc();
    const dialog = openDialog(doc);
    setType(dialog, "face");
    setTarget(dialog, "region");
    typeInto(row(dialog, "Stands above zero"), "2");
    setTarget(dialog, "stock");
    dialog.querySelector<HTMLButtonElement>(".tp-apply-btn")?.click();
    const op = doc.operations[0];
    expect(op.faceTarget).toBe("stock");
    expect(op.faceTop).toBeUndefined();
    expect(op.faceStayInside).toBeUndefined();
    expect(op.regions).toBeUndefined();
  });
});
