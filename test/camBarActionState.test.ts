// @vitest-environment happy-dom
import { beforeEach, expect, test } from "vitest";
import type { CAMOperation } from "../src/cam/types";
import { CADDocument } from "../src/model/document";
import { RectEntity } from "../src/model/entities";
import { mountCamBar } from "./support/camBar";

/**
 * The Toolpaths panel offers one action at a time, and never offers one that
 * cannot run.
 *
 * Measured before this: an empty document showed SIX buttons in the same
 * `--accent-dim` fill, every one enabled, with "Generate G-code" the largest
 * and boldest of them sitting directly above an empty state reading "No
 * toolpaths yet". Pressing it answered correctly — "Add at least one toolpath
 * first." — as a toast at the bottom-centre of the canvas, about 800px from the
 * button. Every button being primary is the same as none of them being.
 *
 * These are DOM-level assertions on class and `disabled`, which is what
 * happy-dom can actually see. The rendered half of the claim — that a disabled
 * label still clears WCAG AA, which an early `opacity: 0.45` did not at 4.39:1
 * — needs real layout and lives in e2e/cam-panel-hierarchy.e2e.ts.
 */

function millDoc(): CADDocument {
  const doc = new CADDocument({ width: 300, height: 200 }, "mm");
  doc.stockThickness = 19.05;
  doc.add(new RectEntity({ x: 0, y: 0 }, { x: 100, y: 100 }));
  return doc;
}

function profileOp(id: string): CAMOperation {
  return {
    id,
    name: `Profile ${id}`,
    type: "profile",
    entityIds: [],
    side: "outside",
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
  };
}

function mount(doc: CADDocument): HTMLElement {
  const host = document.createElement("div");
  document.body.appendChild(host);
  mountCamBar(host, doc);
  return host;
}

/** The panel's action buttons, by their visible label. */
function button(host: HTMLElement, label: string): HTMLButtonElement {
  const all = [
    ...host.querySelectorAll<HTMLButtonElement>("button.cam-add-btn, button.cam-gen-btn"),
  ];
  const found = all.find((b) => b.textContent?.includes(label));
  if (!found) {
    throw new Error(
      `no button matching "${label}"; saw: ${all.map((b) => b.textContent).join(" | ")}`,
    );
  }
  return found;
}

beforeEach(() => {
  document.body.innerHTML = "";
});

test("the panel finds its buttons at all", () => {
  // Control. Every assertion below reads `disabled` and a class off a button
  // found by label — if the lookup silently matched the wrong element, or the
  // panel stopped rendering these, the rest would still have something to
  // assert against and could pass while testing nothing.
  const host = mount(millDoc());
  for (const label of ["+ Add Toolpath", "Generate G-code", "Send to machine"]) {
    expect(button(host, label).tagName).toBe("BUTTON");
  }
  expect(button(host, "+ Add Toolpath")).not.toBe(button(host, "Generate G-code"));
});

test("an empty document disables what cannot run, and says why on the control", () => {
  const host = mount(millDoc());

  for (const label of ["Generate G-code", "Send to machine"]) {
    const btn = button(host, label);
    expect(btn.disabled, `${label} should be disabled with no toolpaths`).toBe(true);
    expect(btn.title, `${label} should carry the reason`).toMatch(/at least one toolpath/i);
  }

  // Adding one is the only thing to do, so it is the only thing highlighted.
  expect(button(host, "+ Add Toolpath").disabled).toBe(false);
  expect(button(host, "+ Add Toolpath").classList.contains("cam-btn-primary")).toBe(true);
  expect(button(host, "Generate G-code").classList.contains("cam-btn-primary")).toBe(false);
});

test("adding a toolpath moves the single primary to Generate and restores the real tooltips", () => {
  const doc = millDoc();
  const host = mount(doc);

  doc.operations.push(profileOp("op1"));
  doc.emitChange();

  const gen = button(host, "Generate G-code");
  const send = button(host, "Send to machine");
  expect(gen.disabled).toBe(false);
  expect(send.disabled).toBe(false);

  expect(gen.classList.contains("cam-btn-primary"), "Generate is now the next action").toBe(true);
  expect(
    button(host, "+ Add Toolpath").classList.contains("cam-btn-primary"),
    "and Add is no longer, or there are two primaries",
  ).toBe(false);

  // The refusal must not outlive the refusal. Send's own tooltip explains what
  // it does; leaving "Add at least one toolpath first" on a button that now
  // works would be a worse lie than having no tooltip.
  expect(send.title).not.toMatch(/at least one toolpath/i);
  expect(send.title).toMatch(/sender/i);
});

test("emptying the list again puts the panel back", () => {
  // The state is recomputed on every change, not set once at build time — a
  // one-way transition would leave Generate enabled over an empty list, which
  // is the bug this whole file is about.
  const doc = millDoc();
  const host = mount(doc);

  doc.operations.push(profileOp("op1"));
  doc.emitChange();
  expect(button(host, "Generate G-code").disabled).toBe(false);

  doc.operations.length = 0;
  doc.emitChange();

  expect(button(host, "Generate G-code").disabled).toBe(true);
  expect(button(host, "Generate G-code").title).toMatch(/at least one toolpath/i);
  expect(button(host, "+ Add Toolpath").classList.contains("cam-btn-primary")).toBe(true);
});

test("exactly one action carries the primary fill in either state", () => {
  const doc = millDoc();
  const host = mount(doc);
  const primaries = () =>
    [...host.querySelectorAll("button.cam-btn-primary")].filter(
      (b) => (b as HTMLButtonElement).style.display !== "none",
    ).length;

  expect(primaries(), "empty document").toBe(1);

  doc.operations.push(profileOp("op1"));
  doc.emitChange();
  expect(primaries(), "with a toolpath").toBe(1);
});
