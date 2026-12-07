// @vitest-environment happy-dom
import { afterEach, describe, expect, test } from "vitest";
import { CADDocument } from "../src/model/document";
import { closeAllModals } from "../src/ui/modal";
import { KEEP_VISIBLE } from "../src/ui/dialogDrag";
import { openStitchDialog } from "../src/ui/stitchDialog";

/**
 * The Stitch dialog previews the tile grid ON THE CANVAS. It used to open as a
 * centred modal over a dark scrim, which hid the grid it was drawing and could
 * not be moved off it. These hold the two halves of the fix: the canvas stays
 * visible (peek backdrop), and the header drags the dialog.
 */

const GCODE = [
  "G21",
  "G90",
  "G0 Z5",
  "G0 X0 Y0",
  "G1 Z-1 F100",
  "G1 X600 Y0",
  "G1 X600 Y400",
  "G0 Z5",
].join("\n");

function open(): { backdrop: HTMLElement; dialog: HTMLElement; header: HTMLElement } {
  openStitchDialog({
    gcode: GCODE,
    doc: new CADDocument({ width: 600, height: 400 }),
    baseName: "t",
    onPreview: () => {},
  });
  const backdrop = document.querySelector<HTMLElement>(".tp-backdrop");
  if (!backdrop) throw new Error("Stitch dialog did not open");
  const dialog = backdrop.querySelector<HTMLElement>(".tp-dialog");
  const header = backdrop.querySelector<HTMLElement>(".tp-dialog-header");
  if (!dialog || !header) throw new Error("dialog parts missing");
  return { backdrop, dialog, header };
}

function drag(el: HTMLElement, dx: number, dy: number): void {
  const r = el.getBoundingClientRect();
  const x = r.left + 5;
  const y = r.top + 5;
  el.dispatchEvent(
    new PointerEvent("pointerdown", { bubbles: true, button: 0, clientX: x, clientY: y }),
  );
  document.dispatchEvent(
    new PointerEvent("pointermove", { bubbles: true, clientX: x + dx, clientY: y + dy }),
  );
  document.dispatchEvent(
    new PointerEvent("pointerup", { bubbles: true, clientX: x + dx, clientY: y + dy }),
  );
}

afterEach(() => {
  closeAllModals();
  document.body.innerHTML = "";
});

describe("Stitch dialog placement", () => {
  test("opens over a peek backdrop, so the tile preview on the canvas stays visible", () => {
    const { backdrop } = open();
    expect(backdrop.classList.contains("tp-backdrop--peek")).toBe(true);
  });

  test("the header drags the dialog", () => {
    const { dialog, header } = open();
    const before = dialog.getBoundingClientRect();
    drag(header, 150, 90);
    expect(dialog.style.position).toBe("fixed");
    expect(parseFloat(dialog.style.left)).toBe(before.left + 150);
    expect(parseFloat(dialog.style.top)).toBe(before.top + 90);
  });

  test("a drag cannot lose the dialog off screen", () => {
    const { dialog, header } = open();
    drag(header, 100000, 100000);
    expect(parseFloat(dialog.style.left)).toBe(window.innerWidth - KEEP_VISIBLE);
    expect(parseFloat(dialog.style.top)).toBe(window.innerHeight - KEEP_VISIBLE);
    drag(header, -200000, -200000);
    expect(parseFloat(dialog.style.top)).toBe(0);
  });

  test("pressing a field does not start a drag", () => {
    const { dialog } = open();
    const input = dialog.querySelector<HTMLElement>("input");
    if (!input) throw new Error("no input");
    drag(input, 150, 90);
    expect(dialog.style.left).toBe("");
  });
});
