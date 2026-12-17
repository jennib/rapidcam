/**
 * One icon per PROCESS — what the machine does to the material — for the places
 * a person picks one: the welcome screen's Process filter, and the Machine type
 * field in New Project and Machine Settings. 24×24 on a currentColor stroke,
 * like `tools/icons.ts`.
 *
 * Keyed by process, not by machine kind: "CNC Mill" and "CNC Mill — Rotary"
 * cut the same way, and the word beside the icon already says rotary. Five
 * icons for five kinds would make the reader compare two near-identical router
 * bits to find the difference the label states plainly.
 *
 * Each is drawn from what the HEAD does at the surface, because that is what
 * tells the three apart: a fluted bit plunged into the work; a beam with a spark
 * where it meets it; yarn looped through cloth. They are pictures beside the
 * word, never instead of it (see the plain-language rule in CLAUDE memory).
 */

import { isLaser, isTufting, type MachineKind } from "../model/document";

const wrap = (inner: string): string =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" ` +
  `stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${inner}</svg>`;

export type Process = "cnc" | "laser" | "tufting";

export const PROCESS_ICONS: Readonly<Record<Process, string>> = {
  // Collet, then an end mill with two flutes, its tip just into the work.
  cnc: wrap(
    '<path d="M8.5 2.5h7v4h-7z"/><path d="M10 6.5h4V9h-4z"/>' +
      '<path d="M10.5 9v9.5h3V9"/><path d="M10.5 11.5l3 1.6M10.5 14.6l3 1.6"/>' +
      '<path d="M3 18.5h4.5M16.5 18.5H21"/>',
  ),
  // The head, a dashed beam, and the spark where it meets the surface.
  laser: wrap(
    '<path d="M8.5 2.5h7v5l-2 2h-3l-2-2z"/><path d="M12 9.5v7" stroke-dasharray="1.6 1.6"/>' +
      '<path d="M3 19.5h18"/><circle cx="12" cy="18" r="1.3" fill="currentColor"/>' +
      '<path d="M8.6 16.4l1.4.8M15.4 16.4l-1.4.8"/>',
  ),
  // The needle above the cloth, and loops of pile hanging below it.
  tufting: wrap(
    '<path d="M2.5 8h19"/><path d="M12 1.5v5M10.3 5 12 6.7 13.7 5"/>' +
      '<path d="M4.5 8c-1.6 11 7.6 11 6 0M13.5 8c-1.6 11 7.6 11 6 0"/>',
  ),
};

export function processOf(kind: MachineKind): Process {
  return isTufting(kind) ? "tufting" : isLaser(kind) ? "laser" : "cnc";
}

/**
 * An icon that follows a machine-type `<select>`: it shows the process of
 * whatever is chosen and redraws on `change`. A native `<option>` cannot hold a
 * picture in Firefox (see `camBar/dialog/opTypePicker.ts`), so the icon sits
 * beside the control rather than in its menu. Returns the select wrapped with
 * its icon, to be placed where the bare select would have gone.
 */
export function withProcessIcon(select: HTMLSelectElement): HTMLElement {
  const wrapEl = document.createElement("span");
  wrapEl.className = "process-icon-field";
  const icon = document.createElement("span");
  icon.className = "process-icon";
  const draw = () => {
    const p = processOf(select.value as MachineKind);
    icon.innerHTML = PROCESS_ICONS[p];
    icon.dataset.process = p;
  };
  select.addEventListener("change", draw);
  draw();
  wrapEl.append(icon, select);
  return wrapEl;
}
