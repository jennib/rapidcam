/**
 * Drag a floating dialog by its header.
 *
 * For dialogs that preview on the canvas (the `tp-backdrop--peek` kind): the
 * point of leaving the canvas visible is lost if the dialog sits on the part of
 * the drawing you need to see, so the user must be able to move it — as every
 * floating panel in Fusion, AutoCAD or LightBurn can be.
 *
 * The dialog is switched to absolute positioning on the first drag. It is kept
 * on screen: at least {@link KEEP_VISIBLE} px of it stays inside the window, so
 * it can never be dragged somewhere its header can't be grabbed again.
 */

import { uiScaleFactor } from "./overlayPlacement";

/** Pixels of the dialog that must remain inside the window after a drag. */
export const KEEP_VISIBLE = 60;

/**
 * `onMoved` runs after every position change, for a dialog whose height follows
 * its top edge (the Finger Joint panel re-fits to the window bottom with it).
 */
export function makeDialogDraggable(dialog: HTMLElement, handle: HTMLElement, onMoved?: () => void): void {
  handle.style.cursor = "move";
  handle.style.userSelect = "none";

  handle.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    // A button in the header (close) keeps its own click.
    if ((e.target as HTMLElement).closest("button, input, select, textarea")) return;
    e.preventDefault();

    // Pointer deltas are visual pixels; `left`/`top` live in the dialog's own
    // pre-zoom space (the interface-size zoom), as in buildDialogShell.
    const z = uiScaleFactor();
    const rect = dialog.getBoundingClientRect();
    const startLeft = rect.left / z;
    const startTop = rect.top / z;
    const startX = e.clientX;
    const startY = e.clientY;

    dialog.style.position = "fixed";
    dialog.style.margin = "0";
    dialog.style.left = `${startLeft}px`;
    dialog.style.top = `${startTop}px`;

    const onMove = (ev: PointerEvent) => {
      const winW = window.innerWidth / z;
      const winH = window.innerHeight / z;
      const w = rect.width / z;
      const left = startLeft + (ev.clientX - startX) / z;
      const top = startTop + (ev.clientY - startY) / z;
      dialog.style.left = `${Math.min(Math.max(left, KEEP_VISIBLE - w), winW - KEEP_VISIBLE)}px`;
      // The header is the top of the dialog: it may not leave the top edge.
      dialog.style.top = `${Math.min(Math.max(top, 0), winH - KEEP_VISIBLE)}px`;
      onMoved?.();
    };
    const onUp = () => {
      document.removeEventListener("pointermove", onMove);
      document.removeEventListener("pointerup", onUp);
      document.removeEventListener("pointercancel", onUp);
    };
    document.addEventListener("pointermove", onMove);
    document.addEventListener("pointerup", onUp);
    document.addEventListener("pointercancel", onUp);
  });
}
