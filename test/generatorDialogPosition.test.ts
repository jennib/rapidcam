// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import { StorageKeys } from "../src/core/storageKeys";
import { GENERATORS } from "../src/generators/index";
import { CADDocument } from "../src/model/document";
import { KEEP_VISIBLE, restoreDialogPosition } from "../src/ui/dialogDrag";
import { openGeneratorDialog } from "../src/ui/generatorDialog";
import { closeAllModals } from "../src/ui/modal";

/**
 * The Insert dialogs (one per generator) preview on the canvas, so where they sit
 * decides what of the drawing you can see. They can be dragged by the title, and
 * reopen where they were last put: across generators, across Insert and Edit, and
 * across reloads (localStorage). A stored spot that is now off screen is pulled back.
 */

const KEY = StorageKeys.generatorDialogPosition;
const GEN = Object.keys(GENERATORS)[0];
const OTHER = Object.keys(GENERATORS)[1];

function open(genId = GEN): HTMLElement {
  openGeneratorDialog({
    doc: new CADDocument({ width: 200, height: 200 }),
    pushHistory: () => {},
    solve: () => {},
    gen: GENERATORS[genId],
  });
  const dialogs = [...document.querySelectorAll<HTMLElement>(".tp-dialog")];
  return dialogs[dialogs.length - 1];
}

/** Drag the dialog's title by (dx, dy), as a pointer would. */
function drag(dialog: HTMLElement, dx: number, dy: number): void {
  const hdr = dialog.querySelector<HTMLElement>(".tp-dialog-header")!;
  const at = (type: string, x: number, y: number, target: EventTarget) =>
    target.dispatchEvent(
      new PointerEvent(type, { button: 0, clientX: x, clientY: y, bubbles: true }),
    );
  at("pointerdown", 10, 10, hdr);
  at("pointermove", 10 + dx, 10 + dy, document);
  at("pointerup", 10 + dx, 10 + dy, document);
}

afterEach(() => {
  closeAllModals();
  document.body.innerHTML = "";
  localStorage.clear();
});

describe("the Insert (generator) dialogs move and remember where", () => {
  it("opens in its default place when it has never been moved (the control)", () => {
    const d = open();
    expect(d.style.left).toBe("");
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it("dragging the title moves it and stores the spot", () => {
    const d = open();
    drag(d, 220, 90);
    expect(d.style.position).toBe("fixed");
    const left = parseFloat(d.style.left);
    const top = parseFloat(d.style.top);
    expect(left).toBeGreaterThan(0);
    expect(top).toBeGreaterThan(0);
    expect(JSON.parse(localStorage.getItem(KEY)!)).toEqual({ left, top });
  });

  it("the next dialog, for any generator, opens where the last one was left", () => {
    const first = open(GEN);
    drag(first, 220, 90);
    const spot = { left: first.style.left, top: first.style.top };
    closeAllModals();

    const again = open(OTHER);
    expect({ left: again.style.left, top: again.style.top }).toEqual(spot);
    expect(again.style.maxHeight).not.toBe("");
  });

  it("a spot that is now off screen is pulled back into the window", () => {
    localStorage.setItem(KEY, JSON.stringify({ left: 99999, top: 99999 }));
    const d = open();
    expect(parseFloat(d.style.left)).toBeLessThanOrEqual(window.innerWidth - KEEP_VISIBLE);
    expect(parseFloat(d.style.top)).toBeLessThanOrEqual(window.innerHeight - KEEP_VISIBLE);
  });

  it("unreadable storage leaves the default place", () => {
    for (const junk of ["{not json", JSON.stringify({ left: "a", top: 3 }), "null"]) {
      localStorage.setItem(KEY, junk);
      const el = document.createElement("div");
      document.body.appendChild(el);
      expect(restoreDialogPosition(el, KEY)).toBe(false);
      expect(el.style.left).toBe("");
    }
  });
});
