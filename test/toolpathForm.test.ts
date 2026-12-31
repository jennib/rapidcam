// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { CAMOperation } from "../src/cam/types";
import { CADDocument } from "../src/model/document";
import { RectEntity } from "../src/model/entities";
import { closeAllModals, isModalOpen } from "../src/ui/modal";
import { mountCamBar } from "./support/camBar";

/**
 * Add/Edit Toolpath is a form in the Toolpaths panel, in the place of the list. What needs
 * a layout is in e2e/toolpath-form.e2e.ts.
 */

let doc: CADDocument;
let host: HTMLElement;
/** Tells the form it has been laid out again, `height` high: happy-dom lays nothing out. */
let laidOut: (height: number) => void;

const op = (id: string): CAMOperation =>
  ({
    id,
    name: id,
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
  }) as CAMOperation;

const form = () => host.querySelector<HTMLElement>(".tp-toolpath-dialog");
const click = (sel: string, i = 0) => host.querySelectorAll<HTMLElement>(sel)[i].click();
const edit = (i: number) => click('.tp-op-item .tp-icon-btn[title="Edit"]', i);
const pressEscape = () =>
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true }));
const nameField = () => form()?.querySelector(".tp-name-input") as HTMLInputElement;

beforeEach(() => {
  localStorage.clear();
  document.body.innerHTML = "";
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private changed: () => void) {}
      observe(el: HTMLElement) {
        laidOut = (height) => {
          Object.defineProperty(el, "offsetHeight", { value: height, configurable: true });
          this.changed();
        };
      }
      disconnect() {}
    },
  );
  doc = new CADDocument({ width: 200, height: 100 }, "mm");
  const r = doc.add(new RectEntity({ x: 10, y: 10 }, { x: 60, y: 40 }));
  (r as { id: string }).id = "r";
  doc.operations = [op("one"), op("two")];
  host = document.createElement("div");
  document.body.appendChild(host);
  mountCamBar(host, doc);
});
afterEach(() => {
  closeAllModals();
  vi.unstubAllGlobals();
});

describe("the toolpath form", () => {
  test("opens in the panel, and nothing is laid over the page", () => {
    edit(0);
    expect(form()?.parentElement).toBe(host);
    expect(host.classList.contains("form-open")).toBe(true);
    expect(document.querySelector(".tp-backdrop")).toBeNull();
    expect(nameField().value).toBe("one");
  });

  test.each([
    ["Cancel", () => click(".tp-dialog-footer .btn:not(.tp-apply-btn)")],
    ["the cross", () => click(".tp-dialog-close")],
    ["Escape", pressEscape],
    ["another document", closeAllModals],
  ])("%s gives the list back and changes nothing", (_name, close) => {
    const before = JSON.stringify(doc.operations);
    edit(0);
    nameField().value = "Changed";
    nameField().dispatchEvent(new Event("input"));
    close();
    expect(form()).toBeNull();
    expect(host.classList.contains("form-open")).toBe(false);
    expect(JSON.stringify(doc.operations)).toBe(before);
    expect(isModalOpen()).toBe(false);
  });

  test("Apply gives the list back with the change in it", () => {
    edit(1);
    nameField().value = "Changed";
    nameField().dispatchEvent(new Event("input"));
    click(".tp-apply-btn");
    expect(form()).toBeNull();
    expect([...host.querySelectorAll(".tp-op-name")].map((e) => e.textContent)).toEqual([
      "one",
      "Changed",
    ]);
  });

  test("the list comes back with the toolpath it was about in view", () => {
    const seen = vi.fn();
    vi.spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(function (
      this: HTMLElement,
    ) {
      seen(this.querySelector(".tp-op-name")?.textContent);
    });
    edit(1);
    pressEscape();
    expect(seen.mock.calls).toEqual([["two"]]);
  });

  test("there is one at a time", () => {
    edit(0);
    edit(1);
    expect(host.querySelectorAll(".tp-toolpath-dialog")).toHaveLength(1);
    expect(nameField().value).toBe("two");
    expect(host.classList.contains("form-open")).toBe(true);
  });

  test("it owns the keyboard while it can be seen, and only then", () => {
    edit(0);
    laidOut(500);
    expect(isModalOpen()).toBe(true);
    laidOut(0); // behind the Design tab
    expect(isModalOpen()).toBe(false);
    pressEscape();
    expect(form(), "Escape closed a form that was out of sight").not.toBeNull();
    laidOut(500);
    pressEscape();
    expect(form()).toBeNull();
  });

  test("a shape picked while it is out of sight does not go into the toolpath", () => {
    const other = doc.add(new RectEntity({ x: 80, y: 10 }, { x: 90, y: 20 }));
    doc.operations = [];
    doc.emitChange();
    click(".cam-add-btn");
    laidOut(500);
    const picked = () => host.querySelectorAll(".tp-picked-row").length;
    const pickOn = () => host.querySelector(".tp-dialog-body .btn.active") !== null;
    expect(pickOn()).toBe(true); // control: with nothing to cut, it is picking

    laidOut(0);
    expect(pickOn()).toBe(false);
    other.selected = true;
    doc.emitChange();
    laidOut(500);
    expect(picked()).toBe(0);
    // It goes on where it was, so the next click counts.
    expect(pickOn()).toBe(true);
    other.selected = true;
    doc.emitChange();
    expect(picked()).toBe(1);
  });

  test("nor one clicked before the browser has said the form is out of sight", () => {
    const other = doc.add(new RectEntity({ x: 80, y: 10 }, { x: 90, y: 20 }));
    doc.operations = [];
    doc.emitChange();
    click(".cam-add-btn");
    laidOut(500);
    const picked = () => host.querySelectorAll(".tp-picked-row").length;
    const press = () => document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    const unseen = (height: number) =>
      Object.defineProperty(form()!, "offsetHeight", { value: height, configurable: true });

    unseen(0); // hidden, and the observer has yet to report: it does with the next frame
    press();
    other.selected = true;
    doc.emitChange();
    expect(picked()).toBe(0);

    unseen(500); // and the same on the way back
    press();
    other.selected = true;
    doc.emitChange();
    expect(picked()).toBe(1);
  });

  test("a toolpath waiting for a part's shapes still waits for that part after an edit", () => {
    // Deleting a part takes its shapes, and leaves the areas they enclosed.
    const regions = [{ containingLoops: [["gone"]] }];
    const waiting = {
      ...op("waiting"),
      type: "pocket",
      entityIds: [],
      regions,
      emptiedFrom: "feat-a",
    } as unknown as CAMOperation;
    doc.operations = [waiting];
    doc.emitChange();
    edit(0);
    nameField().value = "Side rabbets";
    nameField().dispatchEvent(new Event("input"));
    click(".tp-apply-btn");
    expect(doc.operations.map((o) => [o.name, o.emptiedFrom])).toEqual([["Side rabbets", "feat-a"]]);
  });
});
