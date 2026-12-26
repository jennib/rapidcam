/**
 * Keyboard-shortcut reference overlay, opened with `?`. The tool rows are
 * generated from TOOL_SHORTCUTS (the same source as the palette tooltips and
 * the keyboard handler) so the list can never drift.
 *
 * The editing rows below are still written by hand, because they are not simply
 * the command table rendered: they GROUP related bindings onto one line
 * ("Ctrl+C / Ctrl+X / Ctrl+V") and they cover gestures that are not commands at
 * all — drag to marquee, space to pan. Hand-written is fine; hand-written and
 * unchecked is what let Ctrl+Shift+P sit here unlisted for as long as it did.
 * `test/editCommandSurfaces.test.ts` now fails if any binding in
 * `shell/commands.ts` is missing from this list.
 */

import { t } from "../i18n";
import { withMod } from "../shell/platformKeys";
import { TOOLS } from "../tools/shortcuts";
import { showHelpDialog } from "./helpDialog";
import { registerModal } from "./modal";

export const EDITING_KEYS: [string, string][] = [
  ["Mod+C / Mod+X / Mod+V", "Copy / cut / paste"],
  ["Mod+D", "Duplicate"],
  ["Mod+A", "Select all"],
  ["Arrows (+Shift / +Alt)", "Nudge selection (larger / finer)"],
  ["Delete", "Delete selection"],
  ["Mod+Z", "Undo"],
  ["Mod+Shift+Z / Mod+Y", "Redo (either chord)"],
  ["Mod+G", "Make block"],
  ["Mod+E", "Edit block"],
  ["Mod+Shift+G", "Explode block"],
  ["Mod+J / Mod+Shift+J", "Join / explode"],
  ["Mod+Shift+P", "Regenerate stale patterns"],
  ["X", "Toggle construction geometry"],
  ["Z", "Zoom to selection"],
  ["Mod+B", "Design tree beside the drawing / back in the panel"],
  ["Ctrl while dragging", "Disable snapping for that move"],
  ["Shift + drag", "Marquee select, even starting over objects"],
  ["Space + drag / middle drag", "Pan"],
  ["Escape", "Cancel tool · clear selection"],
  ["Ctrl + click", "Pick individual points on a shape"],
  ["Double-click", "Select the connected chain of lines (or enter a block)"],
  ["Y", "Show / hide the cuts in the drawing"],
  ["Right drag / Shift + middle drag", "Turn the view"],
];

export const CONSTRAINT_KEYS_HELP: [string, string][] = [
  ["H / V", "Horizontal / vertical"],
  ["C", "Coincident"],
  ["P / K", "Parallel / perpendicular"],
  ["E", "Equal"],
];

let open = false;

/** Show the shortcut reference (no-op if it is already up). */
export function showShortcutOverlay(): void {
  if (open) return;
  open = true;

  const backdrop = document.createElement("div");
  backdrop.className = "tp-backdrop";

  const dialog = document.createElement("div");
  dialog.className = "tp-dialog";
  dialog.style.width = "560px";
  dialog.addEventListener("click", (e) => e.stopPropagation());
  backdrop.appendChild(dialog);

  const hdr = document.createElement("div");
  hdr.className = "tp-dialog-header";
  const h = document.createElement("h3");
  h.textContent = t("shortcuts.title");
  hdr.appendChild(h);
  dialog.appendChild(hdr);

  const body = document.createElement("div");
  body.className = "tp-dialog-body";
  body.style.cssText = "display:flex;gap:24px;max-height:70vh;overflow-y:auto;";
  dialog.appendChild(body);

  // The tool's real label, not a capitalized id — that gave "Rect" for the
  // Rectangle tool and "Bezier" where the palette says something else.
  const toolRows: [string, string][] = Object.entries(TOOLS)
    .filter(([, tool]) => tool.key)
    .map(([id, tool]) => [(tool.key as string).toUpperCase(), toolName(id, tool.label)]);

  body.appendChild(column(t("shortcuts.tools"), toolRows));
  const right = document.createElement("div");
  right.style.cssText = "flex:1;display:flex;flex-direction:column;gap:16px;";
  right.appendChild(section(t("shortcuts.editing"), localizeRows("edit", EDITING_KEYS)));
  right.appendChild(section(t("shortcuts.constraints"), localizeRows("con", CONSTRAINT_KEYS_HELP)));
  body.appendChild(right);

  const ftr = document.createElement("div");
  ftr.className = "tp-dialog-footer";
  ftr.style.display = "flex";
  ftr.style.justifyContent = "space-between";
  ftr.style.alignItems = "center";

  const docsBtn = document.createElement("button");
  docsBtn.className = "btn";
  docsBtn.textContent = t("shortcuts.fullGuide");
  docsBtn.addEventListener("click", () => {
    close();
    showHelpDialog("shortcuts-reference");
  });
  ftr.appendChild(docsBtn);

  const okBtn = document.createElement("button");
  okBtn.className = "btn tp-apply-btn";
  okBtn.textContent = t("common.close");
  ftr.appendChild(okBtn);
  dialog.appendChild(ftr);

  const dispose = registerModal(backdrop, close);
  function close(): void {
    dispose();
    backdrop.remove();
    open = false;
  }
  okBtn.addEventListener("click", close);
  backdrop.addEventListener("click", close);

  document.body.appendChild(backdrop);

  function column(title: string, rows: [string, string][]): HTMLElement {
    const el = section(title, rows);
    el.style.flex = "1";
    return el;
  }

  function section(title: string, rows: [string, string][]): HTMLElement {
    const wrap = document.createElement("div");
    const t = document.createElement("div");
    t.textContent = title;
    t.style.cssText = "font-size:11px;letter-spacing:0.08em;opacity:0.6;margin-bottom:6px;";
    wrap.appendChild(t);
    for (const [key, label] of rows) {
      const row = document.createElement("div");
      row.style.cssText =
        "display:flex;justify-content:space-between;gap:12px;font-size:13px;line-height:1.7;";
      const l = document.createElement("span");
      l.textContent = label;
      const k = document.createElement("span");
      k.className = "fmenu-kbd";
      k.textContent = key;
      row.append(l, k);
      wrap.appendChild(row);
    }
    return wrap;
  }
}

/** A tool's name in the reader's language (the palette's own table). */
function toolName(id: string, fallback: string): string {
  const key = `tools.${id}`;
  const s = t(key);
  return s !== key ? s : fallback;
}

/**
 * Both columns in the reader's language, row by row. Only key captions with
 * words in them ("Arrows", "Escape") have a translation; a chord keeps its
 * printed key names.
 */
function localizeRows(
  prefix: string,
  rows: readonly (readonly [string, string])[],
): [string, string][] {
  const tr = (key: string, fallback: string): string => {
    const s = t(key);
    return s !== key ? s : fallback;
  };
  return rows.map(([keys, action], i) => [
    withMod(tr(`shortcuts.${prefix}Key${i}`, keys)),
    tr(`shortcuts.${prefix}${i}`, action),
  ]);
}
