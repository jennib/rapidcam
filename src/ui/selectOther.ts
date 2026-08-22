/**
 * Select Other: the small list that appears when a click has more than one
 * thing to land on.
 *
 * Two entities crossing at a point leave the lower one unreachable there — a
 * click always takes the topmost, and repeat clicks do not step past it. Most of
 * the time that costs nothing (click the circle somewhere else on its rim), but
 * where the geometry genuinely coincides there was no way to reach what was
 * underneath and nothing on the canvas admitted it.
 *
 * Modelled on Fusion's picker rather than AutoCAD's Shift+Space: a hidden chord
 * nobody finds is barely better than no cycling at all, and this is exactly the
 * case where the user is already stuck and looking for a way out. It appears on
 * its own after a hover delay, so it costs nothing to discover and nothing to
 * ignore.
 *
 * The delay is the whole design. Without it the list flickers up every time the
 * cursor crosses an intersection, which in a busy sketch is constantly — and a
 * picker that appears when you did not want it is worse than the problem it
 * solves.
 */

import type { EntityId } from "../model/entities";

/** How long the cursor must rest on overlapping geometry before the list opens. */
export const SELECT_OTHER_DELAY_MS = 450;

export interface SelectOtherHandlers {
  /** Preview this candidate on the canvas (null = stop previewing). */
  onHighlight(id: EntityId | null): void;
  /** Commit to this candidate. */
  onPick(id: EntityId): void;
}

/**
 * Show the list at `screen`, over `host`. Returns a dispose function; call it
 * when the cursor leaves, a click lands elsewhere, or the tool changes.
 */
export function showSelectOther(
  host: HTMLElement,
  screen: { x: number; y: number },
  candidates: { id: EntityId; label: string }[],
  handlers: SelectOtherHandlers,
): () => void {
  const el = document.createElement("div");
  el.className = "select-other";
  el.setAttribute("role", "listbox");
  el.setAttribute("aria-label", "Select which object");

  const title = document.createElement("div");
  title.className = "select-other-title";
  title.textContent = `${candidates.length} objects here`;
  el.appendChild(title);

  for (const c of candidates) {
    const row = document.createElement("button");
    row.type = "button";
    row.className = "select-other-row";
    row.setAttribute("role", "option");
    row.textContent = c.label;
    // Highlighting on hover is what makes the list readable: the labels alone
    // ("Line", "Circle ⌀30") do not say WHICH one when a sketch has twenty.
    row.addEventListener("pointerenter", () => handlers.onHighlight(c.id));
    row.addEventListener("focus", () => handlers.onHighlight(c.id));
    row.addEventListener("click", (e) => {
      e.stopPropagation();
      handlers.onPick(c.id);
    });
    el.appendChild(row);
  }

  // Placed below-right of the cursor like the type-to-draw field, then pulled
  // back inside the host if that would run it off the edge.
  el.style.left = `${screen.x + 12}px`;
  el.style.top = `${screen.y + 12}px`;
  host.appendChild(el);
  const hostBox = host.getBoundingClientRect();
  const box = el.getBoundingClientRect();
  if (box.right > hostBox.right) el.style.left = `${screen.x - box.width - 8}px`;
  if (box.bottom > hostBox.bottom) el.style.top = `${screen.y - box.height - 8}px`;

  let disposed = false;
  return () => {
    if (disposed) return;
    disposed = true;
    handlers.onHighlight(null);
    el.remove();
  };
}
