// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { StorageKeys } from "../src/core/storageKeys";
import { closeAllModals } from "../src/ui/modal";
import { openToolLibraryDialog } from "../src/ui/toolLibraryDialog";

/**
 * Where the Tool Library Manager opens, how tall it is, and how its remembered
 * size/position is restored and clamped.
 *
 * The library used to be a fixed 600×450 box centred by the backdrop, which
 * made its split list/editor feel cramped and gave it no way to move or grow.
 * Like the toolpath dialog, it now opens full-height and docks beside the right
 * panel; unlike it, it also remembers its size and can be resized. happy-dom has
 * no layout engine, but every value asserted here is an inline style the code
 * computes rather than anything the browser resolves — the part that has gone
 * wrong before.
 */

const px = (v: string) => parseFloat(v);

const dialog = () => document.querySelector<HTMLElement>(".tlib-dialog");
const open = () => openToolLibraryDialog("mm");

beforeEach(() => {
  document.body.innerHTML = "";
  localStorage.clear();
});

afterEach(() => {
  closeAllModals();
  document.body.innerHTML = "";
});

describe("default placement", () => {
  test("opens near the top of the window", () => {
    open();
    const d = dialog()!;
    expect(px(d.style.top)).toBeLessThanOrEqual(16);
  });

  test("is tall enough to reach the bottom of the window", () => {
    open();
    const d = dialog()!;
    const top = px(d.style.top);
    const height = px(d.style.height);
    expect(top + height).toBeGreaterThan(window.innerHeight - 24);
    expect(top + height).toBeLessThanOrEqual(window.innerHeight);
  });

  test("defaults to a wide 760px width", () => {
    open();
    expect(px(dialog()!.style.width)).toBe(760);
  });

  test("exposes a draggable header and a resize handle", () => {
    open();
    const d = dialog()!;
    expect(d.querySelector<HTMLElement>(".tp-dialog-header")?.style.cursor).toBe("move");
    expect(d.querySelector(".tlib-resize-handle")).not.toBeNull();
  });
});

describe("a remembered position and size", () => {
  test("is honoured when it carries the current version", () => {
    localStorage.setItem(
      StorageKeys.toolLibraryDialogPosition,
      JSON.stringify({ v: 1, left: "300px", top: "200px", width: "500px", height: "400px" }),
    );
    open();
    const d = dialog()!;
    expect(px(d.style.left)).toBe(300);
    expect(px(d.style.top)).toBe(200);
    expect(px(d.style.width)).toBe(500);
    expect(px(d.style.height)).toBe(400);
  });

  test("an UNVERSIONED entry is discarded, so the new default wins once", () => {
    localStorage.setItem(
      StorageKeys.toolLibraryDialogPosition,
      JSON.stringify({ left: "300px", top: "170px", width: "500px", height: "400px" }),
    );
    open();
    expect(px(dialog()!.style.top)).toBeLessThanOrEqual(16);
  });

  test("malformed storage is ignored rather than thrown on", () => {
    localStorage.setItem(StorageKeys.toolLibraryDialogPosition, "{not json");
    expect(open).not.toThrow();
    localStorage.setItem(StorageKeys.toolLibraryDialogPosition, JSON.stringify({ v: 1 }));
    open();
    expect(px(dialog()!.style.top)).toBeLessThanOrEqual(16);
  });
});

describe("clamping", () => {
  test("a position past the bottom edge is pulled back", () => {
    localStorage.setItem(
      StorageKeys.toolLibraryDialogPosition,
      JSON.stringify({
        v: 1,
        left: "10px",
        top: `${window.innerHeight + 500}px`,
        width: "600px",
        height: "300px",
      }),
    );
    open();
    expect(px(dialog()!.style.top)).toBeLessThan(window.innerHeight);
    expect(px(dialog()!.style.height)).toBe(300);
  });

  test("an oversized size is clamped to the viewport", () => {
    localStorage.setItem(
      StorageKeys.toolLibraryDialogPosition,
      JSON.stringify({ v: 1, left: "10px", top: "10px", width: "9999px", height: "9999px" }),
    );
    open();
    const d = dialog()!;
    expect(px(d.style.width)).toBeLessThanOrEqual(window.innerWidth - 24);
    expect(px(d.style.height)).toBeLessThanOrEqual(window.innerHeight - 24);
  });

  test("an undersized size is raised to the minimum, never to a sliver", () => {
    localStorage.setItem(
      StorageKeys.toolLibraryDialogPosition,
      JSON.stringify({ v: 1, left: "10px", top: "10px", width: "10px", height: "10px" }),
    );
    open();
    const d = dialog()!;
    expect(px(d.style.width)).toBe(420);
    expect(px(d.style.height)).toBe(240);
  });
});
