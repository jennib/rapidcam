// @vitest-environment happy-dom
import { beforeEach, describe, expect, test } from "vitest";
import { StorageKeys } from "../src/core/storageKeys";
import {
  buildDialogShell,
  clearDialogLeft,
  type DialogBox,
  overlapArea,
  TOOLPATH_DIALOG_WIDTH,
} from "../src/ui/camBar/dialog/dialogDom";

/**
 * The toolpath dialog asks you to pick shapes from the drawing, so it must not
 * open on top of them. These pin the side choice on its own, then through the
 * real shell, which is where the drawing's position is actually applied.
 */

const box = (left: number, top: number, right: number, bottom: number): DialogBox => ({
  left,
  top,
  right,
  bottom,
});

/** Dialog at its default size, running the full window height. */
const DIALOG = { width: TOOLPATH_DIALOG_WIDTH, top: 12, bottom: 756 };
/** The right-hand default (just left of the right panel) and the window's left margin. */
const SIDES = [628, 12];

describe("overlapArea", () => {
  test("boxes that only touch, or do not meet, share no area", () => {
    expect(overlapArea(box(0, 0, 10, 10), box(10, 0, 20, 10))).toBe(0);
    expect(overlapArea(box(0, 0, 10, 10), box(50, 50, 60, 60))).toBe(0);
  });

  test("overlapping boxes share exactly their intersection", () => {
    expect(overlapArea(box(0, 0, 10, 10), box(5, 5, 20, 20))).toBe(25);
  });
});

describe("clearDialogLeft", () => {
  test("with no drawing, keeps the edge it was given", () => {
    expect(clearDialogLeft(628, DIALOG, null, SIDES)).toBe(628);
  });

  test("keeps the current edge when that already clears the drawing", () => {
    expect(clearDialogLeft(628, DIALOG, box(20, 100, 200, 400), SIDES)).toBe(628);
  });

  test("moves to the side that is clear when the default covers the drawing", () => {
    expect(clearDialogLeft(628, DIALOG, box(600, 100, 900, 400), SIDES)).toBe(12);
  });

  test("when neither side is clear, takes the one covering least", () => {
    // Right edge covers 628..1000 of the drawing (372 wide); left covers 300..452 (152 wide).
    expect(clearDialogLeft(628, DIALOG, box(300, 100, 1000, 400), SIDES)).toBe(12);
  });

  test("a tie keeps the current edge rather than moving for nothing", () => {
    // A drawing across the whole window is covered by the dialog's width on either side.
    expect(clearDialogLeft(628, DIALOG, box(0, 100, 1024, 400), SIDES)).toBe(628);
  });
});

describe("buildDialogShell and the drawing", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
    localStorage.clear();
  });

  test("without a drawing it opens where it always has", () => {
    const { dialog } = buildDialogShell(true, () => {});
    expect(parseFloat(dialog.style.left)).toBe(window.innerWidth - TOOLPATH_DIALOG_WIDTH - 16);
  });

  test("opens off the drawing it is asked to pick from", () => {
    const { dialog } = buildDialogShell(
      true,
      () => {},
      () => box(600, 100, 900, 400),
    );
    expect(parseFloat(dialog.style.left)).toBe(12);
  });

  test("a stored position that covers the drawing is moved on open", () => {
    localStorage.setItem(
      StorageKeys.toolpathDialogPosition,
      JSON.stringify({ v: 1, left: "600px", top: "100px" }),
    );
    const { dialog } = buildDialogShell(
      true,
      () => {},
      () => box(600, 100, 900, 400),
    );
    expect(parseFloat(dialog.style.left)).toBe(12);
  });

  test("a stored position that is clear of the drawing is honoured", () => {
    localStorage.setItem(
      StorageKeys.toolpathDialogPosition,
      JSON.stringify({ v: 1, left: "300px", top: "200px" }),
    );
    // The dialog spans x 300..(300 + its width) here, so a drawing at 800..1000 is clear of it.
    const { dialog } = buildDialogShell(
      true,
      () => {},
      () => box(800, 100, 1000, 400),
    );
    expect(parseFloat(dialog.style.left)).toBe(300);
  });

  describe("with the tool palette at the window's left edge", () => {
    /** A palette 60 px wide down the left edge, as the editor lays it out. */
    function addPalette(): void {
      const p = document.createElement("div");
      p.id = "toolpalette";
      p.getBoundingClientRect = () =>
        ({ left: 0, top: 0, right: 60, bottom: 500, width: 60, height: 500, x: 0, y: 0 }) as DOMRect;
      document.body.appendChild(p);
    }

    test("a dialog that leaves the default starts past the palette, not over it", () => {
      addPalette();
      const { dialog } = buildDialogShell(true, () => {}, () => box(600, 100, 900, 400));
      expect(parseFloat(dialog.style.left)).toBe(72);
    });

    test("a stored position over the palette is moved past it", () => {
      addPalette();
      localStorage.setItem(
        StorageKeys.toolpathDialogPosition,
        JSON.stringify({ v: 1, left: "20px", top: "200px" }),
      );
      const { dialog } = buildDialogShell(true, () => {});
      expect(parseFloat(dialog.style.left)).toBe(72);
    });
  });
});
