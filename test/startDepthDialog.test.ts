// @vitest-environment happy-dom
/**
 * The Start depth row, driven through the real dialog.
 *
 * Unit tests cannot see whether a control is reachable, whether the hint that
 * explains it ever appears, or whether the button writes the number it promises
 * — and the affordance IS the feature here. Without the hint, a user has no way
 * to learn that a previous toolpath left a floor under this one at all.
 */

import { beforeEach, describe, expect, test } from "vitest";
import type { CAMOperation } from "../src/cam/types";
import { CADDocument } from "../src/model/document";
import { LineEntity, RectEntity } from "../src/model/entities";
import { mountCamBar } from "./support/camBar";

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

function row(dialog: HTMLElement, label: string): HTMLElement {
  const found = [...dialog.querySelectorAll(".tp-field")].find((f) =>
    f.querySelector("label")?.textContent?.startsWith(label),
  );
  if (!found) throw new Error(`no field row labelled "${label}"`);
  return found as HTMLElement;
}

const shown = (el: HTMLElement) => el.style.display !== "none";

function selectType(dialog: HTMLElement, combo: string): void {
  const sel = dialog.querySelector('[data-testid="op-type-select"]') as HTMLSelectElement;
  sel.value = combo;
  sel.dispatchEvent(new Event("change"));
}

/** Commit the dialog the way a user does. */
function apply(dialog: HTMLElement): void {
  const btn = [...dialog.querySelectorAll("button")].find(
    (b) => b.textContent?.trim() === "Apply",
  ) as HTMLButtonElement | undefined;
  if (!btn) throw new Error("no Apply button");
  btn.click();
}

const floorBtn = (dialog: HTMLElement): HTMLButtonElement | undefined =>
  [...dialog.querySelectorAll("button.cbtn")].find((b) =>
    b.textContent?.includes("pocket floor"),
  ) as HTMLButtonElement | undefined;

const pastStartBtn = (dialog: HTMLElement): HTMLButtonElement | undefined =>
  [...dialog.querySelectorAll("button.cbtn")].find((b) =>
    b.textContent?.includes("past start"),
  ) as HTMLButtonElement | undefined;

/** The accent hint line the section appends right after the Start depth row. */
const hintText = (dialog: HTMLElement): string => {
  const el = row(dialog, "Start depth").nextElementSibling as HTMLElement | null;
  return el && shown(el) ? (el.textContent ?? "") : "";
};

const op = (over: Partial<CAMOperation> & { id: string }): CAMOperation => ({
  name: over.id,
  type: "pocket",
  entityIds: [],
  side: "outside",
  toolType: "end-mill",
  toolNumber: 1,
  diameter: 3,
  feedrate: 1000,
  plungeRate: 300,
  spindleSpeed: 18000,
  safeZ: 5,
  depth: -3,
  stepdown: 1.5,
  stepover: 0.4,
  ...over,
});

/**
 * A blank with a pocket already cut to −3, and an inner rect SELECTED so the
 * dialog opens bound to geometry sitting on that floor — which is the whole
 * situation under test. Without a selection the new op has no footprint and
 * there is nothing to measure a floor under.
 */
function pocketedDoc(): CADDocument {
  const doc = new CADDocument({ width: 100, height: 100 });
  const floor = doc.add(new RectEntity({ x: 10, y: 10 }, { x: 90, y: 90 }));
  const inner = doc.add(new RectEntity({ x: 30, y: 30 }, { x: 70, y: 70 }));
  for (const e of doc.entities) e.selected = e.id === inner.id;
  doc.operations.push(op({ id: "p", name: "Pocket 1", entityIds: [floor.id], depth: -3 }));
  return doc;
}

beforeEach(() => {
  document.body.innerHTML = "";
});

describe("Start depth row", () => {
  test("is reachable on the toolpath types that use it", () => {
    const doc = new CADDocument({ width: 100, height: 100 });
    doc.add(new RectEntity({ x: 10, y: 10 }, { x: 90, y: 90 }));
    const dialog = openDialog(doc);
    expect(shown(row(dialog, "Start depth"))).toBe(true); // profile, the default
    selectType(dialog, "vcarve");
    expect(shown(row(dialog, "Start depth"))).toBe(true);
    selectType(dialog, "drill");
    expect(shown(row(dialog, "Start depth"))).toBe(true);
  });

  test("is hidden for a 3-D relief, whose depth is a height range", () => {
    // The one case the op TYPE cannot answer: a relief writes an `engrave`, and
    // engrave does honour a start depth — but a relief engrave is posted by
    // `reliefImage`, which never walks the pass ladder, so the field is inert.
    const doc = new CADDocument({ width: 100, height: 100 });
    doc.add(new RectEntity({ x: 10, y: 10 }, { x: 90, y: 90 }));
    const dialog = openDialog(doc);
    selectType(dialog, "engrave");
    expect(shown(row(dialog, "Start depth"))).toBe(true); // a plain engrave does
    selectType(dialog, "relief");
    expect(shown(row(dialog, "Start depth"))).toBe(false);
  });

  test("is hidden on the types that ignore it, so it cannot promise nothing", () => {
    const doc = new CADDocument({ width: 100, height: 100 });
    doc.add(new RectEntity({ x: 10, y: 10 }, { x: 90, y: 90 }));
    const dialog = openDialog(doc);
    selectType(dialog, "inlay"); // owns VCarveParams.startDepth for the glue gap
    expect(shown(row(dialog, "Start depth"))).toBe(false);
  });

  test("offers no floor button when nothing has been cut yet", () => {
    const doc = new CADDocument({ width: 100, height: 100 });
    doc.add(new RectEntity({ x: 10, y: 10 }, { x: 90, y: 90 }));
    const dialog = openDialog(doc);
    const btn = floorBtn(dialog);
    // The button exists in the DOM but must not be offered — there is no floor.
    expect(btn && shown(btn)).toBeFalsy();
    expect(hintText(dialog)).toBe("");
  });
});

describe("the pocket floor affordance", () => {
  test("tells the user a floor is there, and names the op that left it", () => {
    const dialog = openDialog(pocketedDoc());
    expect(hintText(dialog)).toContain("Pocket 1");
    expect(hintText(dialog)).toContain("3");
    expect(shown(floorBtn(dialog)!)).toBe(true);
  });

  test("writes the number into the field, and confirms once it matches", () => {
    const dialog = openDialog(pocketedDoc());
    floorBtn(dialog)!.click();

    const input = row(dialog, "Start depth").querySelector("input") as HTMLInputElement;
    expect(input.value).toBe("-3.00"); // rendered in the document's display unit
    // The hint flips from an offer to a confirmation — no nagging once it is set.
    expect(hintText(dialog)).toContain("starts on the floor");
    expect(hintText(dialog)).not.toContain("already cleared");
  });

  test("the typed number reaches the saved operation", () => {
    const doc = pocketedDoc();
    const dialog = openDialog(doc);
    floorBtn(dialog)!.click();
    const before = doc.operations.length;
    apply(dialog);
    expect(doc.operations.length).toBe(before + 1);
    expect(doc.operations.at(-1)!.startDepth).toBeCloseTo(-3, 6);
  });

  test("a start depth left at the surface is not persisted at all", () => {
    // Or every op ever saved gains a field that changes nothing.
    const doc = pocketedDoc();
    const dialog = openDialog(doc);
    apply(dialog);
    expect(doc.operations.at(-1)!.startDepth).toBeUndefined();
  });

  test("does not falsely confirm a floor when the footprint straddles the pocket edge", () => {
    // A found in the wild: a coaster's engrave artwork mostly sat on a pocket
    // floor but a couple of shapes reached past the pocket's rim onto stock
    // the pocket never touched. The rasterized "untouched stock" reading for
    // that sliver isn't always an exact 0 — it round-trips through a
    // Float32Array, so it can land a hair below zero (a real .rcam of this
    // shape measured −7.6e-7mm) — and a stockThickness that doesn't convert
    // cleanly (0.75in, as here) is what produces that residual.
    const doc = new CADDocument({ width: 100, height: 100 });
    doc.stockThickness = 19.05;
    const floor = doc.add(new RectEntity({ x: 10, y: 10 }, { x: 50, y: 90 }));
    // Straddles the pocket's right edge (x=50): half this line's swept path
    // sits on the −3 floor, half on stock the pocket never reached.
    const inner = doc.add(new LineEntity({ x: 40, y: 50 }, { x: 60, y: 50 }));
    for (const e of doc.entities) e.selected = e.id === inner.id;
    doc.operations.push(op({ id: "p", name: "Pocket 1", entityIds: [floor.id], depth: -3 }));

    const dialog = openDialog(doc);
    selectType(dialog, "engrave");
    const btn = floorBtn(dialog);
    // Half on the −3 floor and half on stock the pocket never reached means
    // there is no single depth this op can safely start at, so the button
    // that would offer one number stays hidden — but going completely silent
    // here just hides the diagnosis instead of the bug: the app has already
    // worked out exactly what's wrong (some of the footprint IS cut, to a
    // real depth) and used to say nothing about it. It reports that instead.
    expect(btn && shown(btn)).toBeFalsy();
    expect(hintText(dialog)).toContain("-3");
  });
});

describe("the 'past start' Depth button", () => {
  // Depth and Start depth share one datum (the stock top) — Depth is NOT
  // relative to Start depth — which is exactly the assumption that produces a
  // toolpath that "removes no material" the first time someone sets Start
  // depth without also pushing Depth further down to match. This button does
  // that arithmetic instead of asking the user to do it by hand.
  test("is hidden until Start depth is set to something other than the surface", () => {
    const dialog = openDialog(pocketedDoc());
    expect(pastStartBtn(dialog) && shown(pastStartBtn(dialog)!)).toBeFalsy();
    floorBtn(dialog)!.click();
    expect(shown(pastStartBtn(dialog)!)).toBe(true);
  });

  test("writes Depth as Start depth minus one Stepdown, as a plain number", () => {
    const dialog = openDialog(pocketedDoc()); // Pocket 1 at -3, Stepdown default 1.5
    floorBtn(dialog)!.click(); // Start depth -> -3
    pastStartBtn(dialog)!.click();

    const input = row(dialog, "Depth").querySelector("input") as HTMLInputElement;
    expect(input.value).toBe("-4.50"); // -3 - 1.5, in the document's display unit
  });

  test("the computed depth reaches the saved operation, not just the field", () => {
    const doc = pocketedDoc();
    const dialog = openDialog(doc);
    floorBtn(dialog)!.click();
    pastStartBtn(dialog)!.click();
    apply(dialog);
    expect(doc.operations.at(-1)!.startDepth).toBeCloseTo(-3, 6);
    expect(doc.operations.at(-1)!.depth).toBeCloseTo(-4.5, 6);
  });
});
