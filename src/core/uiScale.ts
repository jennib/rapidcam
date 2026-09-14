/**
 * How large the interface chrome is drawn.
 *
 * ## Why this exists
 *
 * The chrome leans on 11px and 12px for most of its labels, and there was no
 * way for anyone to make it bigger: no interface scale, no text size, no zoom
 * that touched anything but the drawing. Browser zoom is not the answer either
 * — it scales the CANVAS with everything else, so the drawing changes size
 * along with the toolbar and you have lost the thing you were looking at.
 *
 * ## What it scales, and what it deliberately does not
 *
 * The chrome containers only — top bar, constraint bar, tool palette, design
 * tree, right panel, status bar. The canvas host is left alone, so the drawing
 * stays exactly where it was and at exactly the zoom the user set. Panels
 * getting wider does make the canvas narrower, which `ResizeObserver` on the
 * canvas parent already handles; there is no resize event to fire by hand.
 *
 * `zoom` rather than a font-size sweep. A `--ui-font-scale` in a `calc()` would
 * have meant touching ~200 hard-coded px declarations and would still leave
 * paddings, control heights and icon boxes at their original size, so text
 * would grow inside furniture that did not. `zoom` scales a container and
 * everything in it together, which is what "interface size" means to a person.
 *
 * ## The steps are discrete, and they stop at 130%
 *
 * LightBurn — the closest comparable, and one that added this because its users
 * asked — ships two sliders and warns in its own documentation that scaling too
 * far clips UI elements. That is a real limit, not a missing feature: at some
 * point a fixed-width panel cannot hold its contents. Three steps that are all
 * known to fit is more honest than a slider that can be dragged into a broken
 * layout. (Fusion ships no such setting at all and defers to OS display
 * scaling, which is why its users file "the text is tiny" threads instead.)
 */

import { StorageKeys } from "./storageKeys";

export interface UiScaleOption {
  readonly id: UiScaleId;
  /** Menu label. Plain words — a person picks "Large", not "1.15". */
  readonly label: string;
  /** Shown beside the label, in the menu's shortcut column. */
  readonly percent: string;
  readonly scale: number;
}

export type UiScaleId = "normal" | "large" | "larger";

/**
 * The offered sizes. 130% is the ceiling because the status bar — the densest
 * row in the app, carrying cursor, zoom, solve state, the per-tool hint and two
 * snap toggles — is the first thing to run out of width, and beyond this it
 * wraps to three rows and starts costing more canvas than the legibility is
 * worth.
 */
export const UI_SCALES: readonly UiScaleOption[] = [
  { id: "normal", label: "Normal", percent: "100%", scale: 1 },
  { id: "large", label: "Large", percent: "115%", scale: 1.15 },
  { id: "larger", label: "Larger", percent: "130%", scale: 1.3 },
] as const;

export const DEFAULT_UI_SCALE: UiScaleId = "normal";

/** The CSS custom property the chrome containers read. */
export const UI_SCALE_PROPERTY = "--ui-scale";

function isUiScaleId(v: string | null): v is UiScaleId {
  return v !== null && UI_SCALES.some((o) => o.id === v);
}

/**
 * The stored choice, or the default.
 *
 * Anything unrecognised reads as the default rather than throwing or being
 * applied raw. A junk value here would otherwise reach `style.setProperty` and
 * either do nothing (leaving the menu's tick disagreeing with the screen) or,
 * worse, apply — `zoom: 40` is an unusable app with no visible way back to the
 * menu that caused it.
 */
export function getUiScale(): UiScaleId {
  try {
    const raw = localStorage.getItem(StorageKeys.uiScale);
    return isUiScaleId(raw) ? raw : DEFAULT_UI_SCALE;
  } catch {
    // Private windows and blocked site data throw on access rather than
    // returning null. The app must still open.
    return DEFAULT_UI_SCALE;
  }
}

export function scaleFactorOf(id: UiScaleId): number {
  return UI_SCALES.find((o) => o.id === id)?.scale ?? 1;
}

/** Paint the chosen size. Safe to call before the app has built its DOM. */
export function applyUiScale(id: UiScaleId, root: HTMLElement = document.documentElement): void {
  root.style.setProperty(UI_SCALE_PROPERTY, String(scaleFactorOf(id)));
}

/** Persist and apply. Storage failure must not stop the size from changing. */
export function setUiScale(id: UiScaleId, root: HTMLElement = document.documentElement): void {
  try {
    localStorage.setItem(StorageKeys.uiScale, id);
  } catch {
    // Non-fatal: the size still applies for this session.
  }
  applyUiScale(id, root);
}
