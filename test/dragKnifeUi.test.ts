// @vitest-environment happy-dom
/**
 * The Drag Knife toolpath in the dialog: what a user sees when they pick it,
 * and what Apply writes.
 *
 * The defect this guards is "the app says something untrue": a Spindle speed
 * row on a knife that is never spun, a Stepdown on a toolpath that makes one
 * pass, a Depth of 3mm carried over from a cutter onto vinyl. Each "hidden"
 * check is paired with a control showing the same row on a profile, so an
 * absence means something.
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DRAG_KNIFE_SEED_DEPTH } from "../src/cam/dragKnife";
import { DEFAULTS } from "../src/cam/types";
import { CADDocument } from "../src/model/document";
import { RectEntity } from "../src/model/entities";
import { closeAllModals } from "../src/ui/modal";
import { mountCamBar } from "./support/camBar";

/** Rows a cutter needs and a knife does not. */
const CUTTER_ROWS = ["Spindle", "Stepdown", "Start depth", "Diameter"];
/** The knife's own rows. */
const KNIFE_ROWS = ["Tool #", "Blade offset", "Depth", "Swivel depth", "Swivel at corners", "Feed", "Plunge", "Safe Z"];

function millDoc(): CADDocument {
  const doc = new CADDocument({ width: 400, height: 300 }, "mm");
  const r = doc.add(new RectEntity({ x: 50, y: 50 }, { x: 150, y: 120 }, "R1"));
  r.selected = true;
  return doc;
}

function openDialog(doc: CADDocument, edit = false): HTMLElement {
  const host = document.createElement("div");
  document.body.appendChild(host);
  mountCamBar(host, doc);
  if (edit) {
    const btn = host.querySelector<HTMLButtonElement>('.tp-icon-btn[title="Edit"]');
    if (!btn) throw new Error("no edit button");
    btn.click();
  } else {
    const add = [...host.querySelectorAll("button.cam-add-btn")].find((b) =>
      b.textContent?.includes("Add Toolpath"),
    ) as HTMLButtonElement | undefined;
    if (!add) throw new Error("no '+ Add Toolpath' button");
    add.click();
  }
  const dialog = document.querySelector(".tp-dialog") as HTMLElement | null;
  if (!dialog) throw new Error("dialog did not open");
  return dialog;
}

const shown = (el: Element | undefined | null): boolean => {
  for (let e = el as HTMLElement | null; e; e = e.parentElement) if (e.style.display === "none") return false;
  return !!el;
};

/** Every field row whose label starts with `label`. Two sections may share a label. */
const rows = (root: HTMLElement, label: string): HTMLElement[] =>
  [...root.querySelectorAll<HTMLElement>(".tp-field")].filter((f) =>
    f.querySelector("label")?.textContent?.startsWith(label),
  );
const visible = (root: HTMLElement, label: string): HTMLElement | undefined => rows(root, label).find(shown);

const titles = (dialog: HTMLElement): string[] =>
  [...dialog.querySelectorAll<HTMLElement>(".tp-dialog-section-title")]
    .filter((h) => shown(h))
    .map((h) => (h.textContent ?? "").replace(/[▲▼]|\bmm\b|\bin\b/g, "").trim().toLowerCase());

function pick(dialog: HTMLElement, combo: string): void {
  const sel = dialog.querySelector<HTMLSelectElement>('[data-testid="op-type-select"]');
  if (!sel) throw new Error("no type select");
  sel.value = combo;
  sel.dispatchEvent(new Event("change"));
}

beforeEach(() => {
  localStorage.clear();
});
afterEach(() => {
  closeAllModals();
  document.body.innerHTML = "";
});

describe("the Drag Knife toolpath in the dialog", () => {
  it("is offered on a mill, last, and not on a laser", () => {
    const options = (doc: CADDocument) => {
      const sel = openDialog(doc).querySelector<HTMLSelectElement>('[data-testid="op-type-select"]');
      const out = [...(sel?.options ?? [])].map((o) => o.value);
      closeAllModals();
      document.body.innerHTML = "";
      return out;
    };
    const mill = options(millDoc());
    expect(mill[mill.length - 1]).toBe("drag-knife");
    const laser = millDoc();
    laser.machineKind = "laser";
    expect(options(laser)).not.toContain("drag-knife");
  });

  it("shows its own section and none of a cutter's rows", () => {
    const dialog = openDialog(millDoc());
    pick(dialog, "drag-knife");
    expect(titles(dialog)).toEqual(["geometry", "drag knife"]);
    for (const label of KNIFE_ROWS) expect(visible(dialog, label), label).toBeDefined();
    for (const label of CUTTER_ROWS) expect(visible(dialog, label), `${label} on a knife`).toBeUndefined();
    expect(shown(dialog.querySelector(".tp-tool-summary")), "the tool section").toBe(false);
    expect(dialog.querySelector('[data-testid="drag-knife-note"]')?.textContent).toMatch(/spindle stays off/i);
  });

  it("control: back on a profile, the cutter's rows return and the knife's go", () => {
    const dialog = openDialog(millDoc());
    pick(dialog, "drag-knife");
    pick(dialog, "profile-outside");
    // Each label the knife hides is a real row (the spindle and diameter rows sit
    // in the Tool section, which opens collapsed) — so "not visible" above was
    // not a label that matches nothing.
    for (const label of CUTTER_ROWS) expect(rows(dialog, label).length, label).toBeGreaterThan(0);
    expect(visible(dialog, "Stepdown")).toBeDefined();
    expect(shown(dialog.querySelector(".tp-tool-summary"))).toBe(true);
    expect(visible(dialog, "Blade offset")).toBeUndefined();
    expect(titles(dialog)).not.toContain("drag knife");
  });

  it("Apply writes a knife with a knife's depth, its own fields, and no cutter baggage", () => {
    const doc = millDoc();
    const dialog = openDialog(doc);
    pick(dialog, "drag-knife");
    dialog.querySelector<HTMLButtonElement>(".tp-apply-btn")?.click();
    expect(doc.operations).toHaveLength(1);
    const op = doc.operations[0];
    expect(op).toMatchObject({
      type: "drag-knife",
      name: "Drag Knife 1",
      entityIds: ["R1"],
      depth: DRAG_KNIFE_SEED_DEPTH,
      dragKnifeOffset: DEFAULTS.dragKnifeOffset,
      dragKnifeAngle: DEFAULTS.dragKnifeAngle,
      dragKnifeSwivelDepth: DEFAULTS.dragKnifeSwivelDepth,
    });
    expect(op.toolId).toBeUndefined();
    expect(op.coolant).toBeUndefined();
    expect(op.startDepth).toBeUndefined();
  });

  it("typed values reach the toolpath", () => {
    const doc = millDoc();
    const dialog = openDialog(doc);
    pick(dialog, "drag-knife");
    const type = (label: string, v: string) => {
      const inp = visible(dialog, label)?.querySelector("input");
      if (!inp) throw new Error(`no ${label} input`);
      inp.value = v;
      inp.dispatchEvent(new Event("input"));
      inp.dispatchEvent(new Event("change"));
      inp.dispatchEvent(new Event("blur"));
    };
    type("Blade offset", "0.5");
    type("Swivel at corners", "20");
    type("Swivel depth", "-0.05");
    type("Depth", "-0.3");
    dialog.querySelector<HTMLButtonElement>(".tp-apply-btn")?.click();
    expect(doc.operations[0]).toMatchObject({
      dragKnifeOffset: 0.5,
      dragKnifeAngle: 20,
      dragKnifeSwivelDepth: -0.05,
      depth: -0.3,
    });
  });

  it("editing a knife opens on its own depth, and switching it to a profile does not carry that depth over", () => {
    const doc = millDoc();
    doc.operations.push({
      ...DEFAULTS,
      id: "k1",
      name: "Knife",
      type: "drag-knife",
      side: "outside",
      entityIds: ["R1"],
      toolType: "end-mill",
      toolNumber: 3,
      diameter: 6,
      depth: -0.35,
      stepdown: 1.5,
      dragKnifeOffset: 0.75,
    } as never);
    const dialog = openDialog(doc, true);
    expect(visible(dialog, "Blade offset")?.querySelector("input")?.value).toBe("0.75");
    expect(visible(dialog, "Depth")?.querySelector("input")?.value).toBe("-0.35");
    pick(dialog, "profile-outside");
    expect(visible(dialog, "Depth")?.querySelector("input")?.value).not.toBe("-0.35");
  });
});
