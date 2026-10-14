// @vitest-environment happy-dom
import { beforeEach, describe, expect, test } from "vitest";
import { CADDocument } from "../src/model/document";
import { CircleEntity, RectEntity } from "../src/model/entities";
import { mountCamBar } from "./support/camBar";

/**
 * Add Toolpath says, beside the shape list and before Apply, that holes picked for an outside profile
 * will be cut round the wrong side.
 *
 * Import a plate with two holes and everything arrives selected; Add Toolpath prefills with all of
 * it; and the default toolpath is Profile (outside). The export error that follows was right that
 * something was wrong and wrong about what to do. The dialog already has a slot for this kind of
 * sentence (`.tp-reach-warn`, fed by a probe operation built from the live dialog state); this is
 * the same finding export raises, so the two cannot disagree.
 */

function plate(selected: { outline: boolean; holes: boolean }): CADDocument {
  const doc = new CADDocument({ width: 300, height: 200 });
  doc.stockThickness = 12;
  const outline = doc.add(new RectEntity({ x: 20, y: 20 }, { x: 120, y: 100 }));
  const a = doc.add(new CircleEntity({ x: 50, y: 60 }, 5));
  const b = doc.add(new CircleEntity({ x: 90, y: 60 }, 5));
  outline.selected = selected.outline;
  a.selected = selected.holes;
  b.selected = selected.holes;
  return doc;
}

function openDialog(doc: CADDocument): HTMLElement {
  const host = document.createElement("div");
  document.body.appendChild(host);
  mountCamBar(host, doc);
  const add = [...host.querySelectorAll("button.cam-add-btn")].find((b) =>
    b.textContent?.includes("Add Toolpath"),
  ) as HTMLButtonElement | undefined;
  if (!add) throw new Error("no '+ Add Toolpath' button");
  add.click();
  const dialog = document.querySelector(".tp-dialog") as HTMLElement | null;
  if (!dialog) throw new Error("dialog did not open");
  return dialog;
}

function selectType(dialog: HTMLElement, combo: string): void {
  const sel = dialog.querySelector('[data-testid="op-type-select"]') as HTMLSelectElement;
  sel.value = combo;
  sel.dispatchEvent(new Event("change"));
}

const warn = (dialog: HTMLElement) => dialog.querySelector(".tp-reach-warn") as HTMLElement;
const shown = (el: HTMLElement) => el.style.display !== "none";
/** What the user can read: a hidden box keeps its last text, which is not on screen. */
const said = (dialog: HTMLElement) => (shown(warn(dialog)) ? (warn(dialog).textContent ?? "") : "");

beforeEach(() => {
  document.body.innerHTML = "";
});

describe("the Add Toolpath dialog on a plate with its holes selected too", () => {
  test("opens on the default Profile (outside), prefilled with the plate and both holes", () => {
    const dialog = openDialog(plate({ outline: true, holes: true }));
    const list = dialog.textContent ?? "";
    expect(list).toContain("3 shapes");
    expect(list).toContain("Circle");
  });

  test("says so before Apply: two shapes sit inside the plate and need Profile (inside)", () => {
    const dialog = openDialog(plate({ outline: true, holes: true }));
    expect(shown(warn(dialog))).toBe(true);
    const text = warn(dialog).textContent ?? "";
    expect(text).toContain("2 picked shapes sit inside rectangle");
    expect(text).toContain("Profile (inside)");
    // It reads as a sentence beside the list, not as the export error's generic advice.
    expect(text).not.toMatch(/separate setups|smaller tool/);
  });

  test("goes away when the type is changed to Profile (inside), and returns on switching back", () => {
    const dialog = openDialog(plate({ outline: true, holes: true }));
    expect(shown(warn(dialog))).toBe(true);
    selectType(dialog, "profile-inside");
    expect(said(dialog)).not.toContain("sit inside");
    selectType(dialog, "profile-outside");
    expect(said(dialog)).toContain("sit inside");
  });

  test("is silent for the plate alone: the warning is about the holes, not about the plate", () => {
    const dialog = openDialog(plate({ outline: true, holes: false }));
    expect(said(dialog)).not.toContain("sit inside");
  });

  test("is silent for the holes picked for Profile (inside), the right way round", () => {
    const dialog = openDialog(plate({ outline: false, holes: true }));
    selectType(dialog, "profile-inside");
    expect(said(dialog)).not.toContain("sit inside");
  });
});
