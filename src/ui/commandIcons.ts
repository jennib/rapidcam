/**
 * Icons for Edit-menu and right-click-menu rows, keyed by command id
 * (`shell/commands.ts`). 24×24 on a currentColor stroke, like `tools/icons.ts`.
 *
 * Where a command already has a picture somewhere else in the app, that picture
 * is reused rather than redrawn: Delete is the Layers panel's bin, the three
 * Center commands are the align bar's own buttons. Two drawings of one command
 * would be the drift `duplicated-table` warns about, in pixels.
 *
 * The rows that most need one are the ones whose WORD is the hard part: Union,
 * Subtract and Intersect are three overlapping-shape diagrams in every CAD and
 * vector app (Fusion, AutoCAD, Illustrator, Inkscape) because "subtract (front
 * from back)" is harder to read than the shape is. The clipboard rows have
 * icons so the gutter is not a scatter of blanks — a menu where three rows in
 * twenty carry a picture reads as unfinished.
 *
 * Not every command gets one. A row without an entry keeps an empty gutter of
 * the same width, so labels stay aligned: that is how desktop menus do it, and
 * an icon invented for "Remove from Block" would be a guess, not a convention.
 */

import { ALIGN_ICONS } from "./alignBar";
import { STATE_ICONS } from "./stateIcons";

const wrap = (inner: string): string =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" ` +
  `stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${inner}</svg>`;

/** The two shapes every boolean icon is drawn from: a square behind, a circle in front. */
const SQ = "M3 3h11v11H3z";
const CIRC = "M21 15a6 6 0 1 1-12 0 6 6 0 0 1 12 0z";

export const COMMAND_ICONS: Readonly<Record<string, string>> = {
  copy: wrap('<rect x="8" y="8" width="12" height="12" rx="1.5"/><path d="M16 8V5.5A1.5 1.5 0 0 0 14.5 4h-9A1.5 1.5 0 0 0 4 5.5v9A1.5 1.5 0 0 0 5.5 16H8"/>'),
  cut: wrap(
    '<circle cx="6.5" cy="17.5" r="2.5"/><circle cx="17.5" cy="17.5" r="2.5"/>' +
      '<path d="M8.4 15.8 17 4M15.6 15.8 7 4"/>',
  ),
  paste: wrap(
    '<path d="M9 5H6.5A1.5 1.5 0 0 0 5 6.5v12A1.5 1.5 0 0 0 6.5 20h11a1.5 1.5 0 0 0 1.5-1.5v-12A1.5 1.5 0 0 0 17.5 5H15"/>' +
      '<rect x="9" y="3" width="6" height="4" rx="1"/>',
  ),
  // The same two sheets as Copy, with a plus: a copy that lands in the drawing.
  duplicate: wrap(
    '<rect x="8" y="8" width="12" height="12" rx="1.5"/><path d="M16 8V5.5A1.5 1.5 0 0 0 14.5 4h-9A1.5 1.5 0 0 0 4 5.5v9A1.5 1.5 0 0 0 5.5 16H8"/>' +
      '<path d="M14 11.5v5M11.5 14h5"/>',
  ),
  delete: STATE_ICONS.bin,
  // Two loose ends meeting at a filled node.
  join: wrap('<path d="M3 17l6-6 3 3M21 7l-6 6-3-3"/><circle cx="12" cy="14" r="1.8" fill="currentColor"/>'),
  // A corner pulled apart into separate pieces.
  explode: wrap('<path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5"/><circle cx="12" cy="12" r="1.6" fill="currentColor"/>'),
  // A path with its direction arrows turned round.
  reverse: wrap('<path d="M4 8h13M14 5l3 3-3 3M20 16H7M10 13l-3 3 3 3"/>'),
  // Both shapes, one outline, filled: everything either covers.
  "boolean-union": wrap(
    `<path d="M3 3H14V9.08A6 6 0 1 1 9.08 14H3Z" fill="currentColor" fill-opacity="0.35"/>`,
  ),
  // The square with the circle's bite taken out; the circle itself dashed, gone.
  "boolean-subtract": wrap(
    `<path d="M3 3H14V9.08A6 6 0 0 0 9.08 14H3Z" fill="currentColor" fill-opacity="0.35"/>` +
      `<path d="${CIRC}" stroke-dasharray="2 2" opacity="0.6"/>`,
  ),
  // Only the overlap is kept; both outlines are left as dashed context.
  "boolean-intersect": wrap(
    `<path d="${SQ}" stroke-dasharray="2 2" opacity="0.6"/><path d="${CIRC}" stroke-dasharray="2 2" opacity="0.6"/>` +
      `<path d="M14 9.08V14H9.08A6 6 0 0 1 14 9.08Z" fill="currentColor" fill-opacity="0.6"/>`,
  ),
  "linear-pattern": wrap(
    '<rect x="1.5" y="7.5" width="5.5" height="9" rx="1"/><rect x="9.25" y="7.5" width="5.5" height="9" rx="1"/><rect x="17" y="7.5" width="5.5" height="9" rx="1"/>',
  ),
  "circular-pattern": wrap(
    '<circle cx="12" cy="12" r="1.2" fill="currentColor"/>' +
      '<circle cx="12" cy="4" r="2.6"/><circle cx="20" cy="12" r="2.6"/><circle cx="12" cy="20" r="2.6"/><circle cx="4" cy="12" r="2.6"/>',
  ),
  "hex-pattern": wrap(
    '<circle cx="7.5" cy="4.5" r="2.4"/><circle cx="16.5" cy="4.5" r="2.4"/>' +
      '<circle cx="3" cy="12" r="2.4"/><circle cx="12" cy="12" r="2.4"/><circle cx="21" cy="12" r="2.4"/>' +
      '<circle cx="7.5" cy="19.5" r="2.4"/><circle cx="16.5" cy="19.5" r="2.4"/>',
  ),
  "center-h": ALIGN_ICONS.centerH,
  "center-v": ALIGN_ICONS.centerV,
  "center-both": ALIGN_ICONS.centerBoth,
};

/**
 * The icon cell for a menu row. Always returned, so a row with no icon keeps
 * the same gutter and its label lines up with its neighbours'.
 */
export function menuIconCell(commandId: string | undefined): HTMLSpanElement {
  const cell = document.createElement("span");
  cell.className = "fmenu-icon";
  const svg = commandId ? COMMAND_ICONS[commandId] : undefined;
  if (svg) cell.innerHTML = svg;
  return cell;
}
