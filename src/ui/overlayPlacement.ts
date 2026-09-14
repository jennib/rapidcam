/**
 * Placing chrome that lives outside the scaled containers.
 *
 * Dropdowns, tooltips and context menus are appended to `<body>`, so the
 * interface-size rule has to reach them individually (see style.css). That
 * creates a coordinate mismatch the moment the scale is not 1:
 *
 *   - `getBoundingClientRect()` on the trigger reports VISUAL pixels — the
 *     position you actually see on screen.
 *   - Writing `style.left` on a zoomed element is interpreted in that
 *     element's OWN pre-zoom space, and the browser multiplies it by the zoom.
 *
 * So the obvious `left = rect.left` lands the overlay at `rect.left * scale`.
 * Measured at 130%: the View menu's button sat at x=405, the code wrote
 * `left: 405.359px`, and the dropdown appeared at x=527 — 122px to the right of
 * the button that opened it.
 *
 * Dividing by the scale converts a visual coordinate into the zoomed element's
 * own space, which is what these setters want.
 *
 * The five menu bars each carried their own copy of the same two lines, so the
 * fix and the de-duplication are the same change: there is now one place that
 * knows how a dropdown is placed, and it cannot drift.
 */

import { getUiScale, scaleFactorOf } from "../core/uiScale";

/** Current interface scale as a number. */
export function uiScaleFactor(): number {
  return scaleFactorOf(getUiScale());
}

/**
 * Convert a viewport (visual) pixel coordinate into the space a zoomed,
 * body-level overlay's `left`/`top` are measured in.
 *
 * At scale 1 this is the identity, which is why every call site reads the same
 * as it did before.
 */
export function toOverlaySpace(visualPx: number): number {
  return visualPx / uiScaleFactor();
}

/** Drop a menu panel directly under the button that opens it. */
export function placeUnder(dropdown: HTMLElement, button: HTMLElement, gap = 4): void {
  const r = button.getBoundingClientRect();
  dropdown.style.top = `${toOverlaySpace(r.bottom + gap)}px`;
  dropdown.style.left = `${toOverlaySpace(r.left)}px`;
}

/**
 * Place a free-floating overlay at a viewport point, clamped so it stays on
 * screen. `width`/`height` are the overlay's own measured size in VISUAL px.
 */
export function placeAt(el: HTMLElement, x: number, y: number, margin = 4): void {
  const r = el.getBoundingClientRect();
  const maxX = window.innerWidth - r.width - margin;
  const maxY = window.innerHeight - r.height - margin;
  el.style.left = `${toOverlaySpace(Math.max(margin, Math.min(x, maxX)))}px`;
  el.style.top = `${toOverlaySpace(Math.max(margin, Math.min(y, maxY)))}px`;
}
