/**
 * The toolpath Type control: a listbox that draws each type's cross-section
 * beside its name.
 *
 * ## Why this is not a `<select>`
 *
 * It very nearly was. An `<option>` renders only its descendant TEXT in every
 * shipping browser, so the drawing cannot go in one directly. Two routes out
 * were built and measured here rather than guessed at:
 *
 * | approach | Chrome 152 | Firefox 155 |
 * |---|---|---|
 * | `appearance: base-select` + `<button><selectedcontent>` + inline SVG | glyphs | no glyphs |
 * | data-URI SVG as `option { background-image }` | glyphs, but only WITH base-select | no glyphs |
 * | data-URI background-image, no appearance change | no glyphs | no glyphs |
 *
 * Firefox implements neither customizable select nor option backgrounds, so
 * there is no markup that puts a picture in a native menu in both. The first
 * version of this shipped as a Chrome-only progressive enhancement and was
 * reverted, because the person who maintains RapidCAM browses in Firefox and would
 * never have seen it.
 *
 * ## What replaces it, and what does NOT change
 *
 * A real `<select>` stays in the DOM and remains the source of truth. This
 * widget writes to `select.value` and dispatches `change` — so every existing
 * consumer is untouched: `opDialog`'s own change handler, the five unit tests
 * that drive `sel.value = …; dispatchEvent(new Event("change"))`, and the
 * `[data-testid="op-type-select"]` handle six e2e specs use. The select is
 * clipped rather than `display: none` for exactly that reason; a display-hidden
 * select is unreachable to Playwright's `selectOption()`.
 *
 * The select carries `aria-hidden` and `tabindex="-1"` so assistive tech meets
 * ONE control, not two — the combobox below, which owns the roles, the
 * keyboard, and `aria-activedescendant`.
 *
 * ## What this buys over the caption strip
 *
 * The caption under the field already draws the SAME cross-section. But a
 * caption can only describe the type you have already chosen; the menu lets you
 * compare ten of them while you are still deciding. That is the whole argument,
 * and it is why this is worth a custom control when a dropdown was not.
 */

import type { OpCombo } from "../../camBarHelpers";
import { registerModal } from "../../modal";
import { opTypeDiagram } from "../opTypeDiagram";

/** Width of the cross-section in a picker row, px. */
const GLYPH_W = 42;

export interface OpTypeItem {
  value: OpCombo;
  label: string;
  /** Long-form explanation, shown as the row's tooltip. */
  title: string;
}

export interface OpTypePickerOptions {
  items: OpTypeItem[];
  value: OpCombo;
  /** Test handle placed on the underlying `<select>`. */
  testId: string;
}

export interface OpTypePicker {
  /** Wrapper to place in the dialog; contains the select, trigger and popup. */
  root: HTMLElement;
  /** The source of truth. Read `.value`, listen for `change`, drive it in tests. */
  select: HTMLSelectElement;
}

let seq = 0;

export function buildOpTypePicker(opts: OpTypePickerOptions): OpTypePicker {
  const { items, testId } = opts;
  const uid = `optype-${++seq}`;

  const root = document.createElement("div");
  root.className = "tp-type-picker";

  // --- the real control, kept for consumers and tests -----------------------
  const select = document.createElement("select");
  select.className = "unit tp-type-native";
  select.dataset.testid = testId;
  select.tabIndex = -1;
  select.setAttribute("aria-hidden", "true");
  for (const it of items) {
    const o = document.createElement("option");
    o.value = it.value;
    o.textContent = it.label;
    o.title = it.title;
    select.appendChild(o);
  }
  select.value = opts.value;
  root.appendChild(select);

  // --- the trigger ----------------------------------------------------------
  const trigger = document.createElement("button");
  trigger.type = "button";
  trigger.className = "tp-type-trigger";
  trigger.setAttribute("role", "combobox");
  trigger.setAttribute("aria-haspopup", "listbox");
  trigger.setAttribute("aria-expanded", "false");
  trigger.setAttribute("aria-controls", uid);
  const triggerArt = document.createElement("span");
  triggerArt.className = "tp-type-art-inline";
  const triggerLabel = document.createElement("span");
  triggerLabel.className = "tp-type-trigger-label";
  const caret = document.createElement("span");
  caret.className = "tp-type-caret";
  caret.textContent = "▼";
  caret.setAttribute("aria-hidden", "true");
  trigger.append(triggerArt, triggerLabel, caret);
  root.appendChild(trigger);

  // --- the popup ------------------------------------------------------------
  const list = document.createElement("div");
  list.className = "tp-type-list";
  list.id = uid;
  list.setAttribute("role", "listbox");
  list.hidden = true;
  root.appendChild(list);

  const rows = new Map<OpCombo, HTMLElement>();
  items.forEach((it, i) => {
    const row = document.createElement("div");
    row.className = "tp-type-opt";
    row.id = `${uid}-o${i}`;
    row.setAttribute("role", "option");
    row.dataset.value = it.value;
    row.title = it.title;
    row.append(opTypeDiagram(it.value, { width: GLYPH_W }), document.createTextNode(it.label));
    // `mousedown`, not `click`: the trigger's own blur would otherwise close the
    // popup before the click landed, and the row would swallow the press with
    // nothing to show for it.
    row.addEventListener("mousedown", (e) => {
      e.preventDefault();
      commit(it.value);
    });
    row.addEventListener("mouseenter", () => setActive(it.value, false));
    rows.set(it.value, row);
    list.appendChild(row);
  });

  /** The row the keyboard is on. Equals the selection while the popup is shut. */
  let active: OpCombo = opts.value;
  let open = false;

  const syncTrigger = () => {
    const cur = items.find((i) => i.value === select.value) ?? items[0];
    if (!cur) return;
    triggerArt.replaceChildren(opTypeDiagram(cur.value, { width: GLYPH_W }));
    triggerLabel.textContent = cur.label;
    trigger.title = cur.title;
    for (const [v, row] of rows) {
      row.setAttribute("aria-selected", v === select.value ? "true" : "false");
      row.classList.toggle("selected", v === select.value);
    }
  };

  /**
   * Bring a row into view by moving the LIST's own scrollTop — never
   * `scrollIntoView`.
   *
   * `scrollIntoView({block:"nearest"})` walks to the nearest scrollable
   * ANCESTOR, and when the popup itself is short enough not to scroll, that
   * ancestor is `.tp-dialog-body`. Opening the menu therefore scrolled the
   * dialog behind it, which fired the close-on-scroll handler below and shut the
   * popup in the same frame — a menu that opened and vanished on one click.
   * Scrolling only this element keeps the page still and keeps the one scroll
   * event we do emit inside the popup, where the handler ignores it.
   */
  const revealRow = (row: HTMLElement): void => {
    const top = row.offsetTop;
    const bottom = top + row.offsetHeight;
    if (top < list.scrollTop) list.scrollTop = top;
    else if (bottom > list.scrollTop + list.clientHeight) {
      list.scrollTop = bottom - list.clientHeight;
    }
  };

  const setActive = (v: OpCombo, scroll = true) => {
    active = v;
    for (const [val, row] of rows) row.classList.toggle("active", val === v);
    const row = rows.get(v);
    if (row) {
      trigger.setAttribute("aria-activedescendant", row.id);
      if (scroll) revealRow(row);
    }
  };

  /**
   * While the popup is open it is itself a registered modal, so Escape closes
   * the MENU and leaves the toolpath dialog standing.
   *
   * Handling Escape on the trigger does not work and cannot be made to:
   * `modal.ts` listens on `window` in the CAPTURE phase (deliberately, to beat
   * the app's own key handling), so it runs before any listener on this element
   * and `stopPropagation` never gets a look in. Pushing onto the same stack is
   * how the mechanism is meant to be used — `closeTopModal` closes the topmost
   * entry, which is this popup, and the next Escape closes the dialog.
   */
  let unregisterPopup: (() => void) | null = null;

  const setOpen = (v: boolean) => {
    if (open === v) return;
    open = v;
    list.hidden = !v;
    trigger.setAttribute("aria-expanded", String(v));
    root.classList.toggle("open", v);
    unregisterPopup?.();
    unregisterPopup = null;
    if (v) {
      unregisterPopup = registerModal(list, () => setOpen(false));
      setActive(select.value as OpCombo);
    } else {
      trigger.removeAttribute("aria-activedescendant");
    }
  };

  function commit(v: OpCombo): void {
    setOpen(false);
    trigger.focus();
    if (select.value === v) return;
    select.value = v;
    // The one line every consumer downstream is listening for. Not `input`:
    // `opDialog` and the specs both bind `change`, and a select's change is what
    // a native pick would have fired.
    select.dispatchEvent(new Event("change", { bubbles: true }));
  }

  // Anything that sets the select directly — a unit test, a Playwright
  // `selectOption`, a future caller — must be reflected here, or the widget
  // shows one type while the dialog builds another.
  select.addEventListener("change", syncTrigger);

  trigger.addEventListener("click", () => setOpen(!open));

  trigger.addEventListener("keydown", (e) => {
    const idx = items.findIndex((i) => i.value === active);
    const move = (to: number) => {
      e.preventDefault();
      if (!open) setOpen(true);
      setActive(items[Math.max(0, Math.min(items.length - 1, to))].value);
    };
    switch (e.key) {
      case "ArrowDown":
        return move(open ? idx + 1 : idx);
      case "ArrowUp":
        return move(open ? idx - 1 : idx);
      case "Home":
        return move(0);
      case "End":
        return move(items.length - 1);
      case "Enter":
      case " ":
        e.preventDefault();
        if (open) commit(active);
        else setOpen(true);
        return;
      // Escape is NOT handled here — see setOpen. modal.ts owns it on window in
      // the capture phase, and the open popup is on that stack.
      case "Tab":
        setOpen(false);
        return;
      default: {
        // Type-ahead, the one affordance of a native select people reach for
        // without being told: "d" jumps to Drill.
        if (e.key.length !== 1 || e.altKey || e.ctrlKey || e.metaKey) return;
        const ch = e.key.toLowerCase();
        const from = open ? idx + 1 : 0;
        const order = [...items.slice(from), ...items.slice(0, from)];
        const hit = order.find((i) => i.label.toLowerCase().startsWith(ch));
        if (!hit) return;
        e.preventDefault();
        if (open) setActive(hit.value);
        else commit(hit.value);
      }
    }
  });

  // Close on an outside press, and on a scroll of whatever is under us: the
  // popup is absolutely positioned against this row, so a scrolled dialog body
  // would leave it floating beside the wrong field.
  const onDocDown = (e: Event) => {
    if (!open) return;
    if (!root.contains(e.target as Node)) setOpen(false);
  };
  document.addEventListener("mousedown", onDocDown, true);
  /**
   * Close when the page moves under the popup — it is positioned against this
   * row, so a scrolled dialog body would leave it floating beside another field.
   *
   * Scrolls from INSIDE the popup are excluded, and that is not a nicety: the
   * listener is on `document` in the capture phase, so the `scrollIntoView` that
   * `setActive` performs on open bubbles straight back here and shut the popup
   * again. The symptom was a menu that opened and vanished in the same frame,
   * intermittently — only when the active row was far enough down to need
   * scrolling, which is exactly when a keyboard user needs it most.
   */
  const onScroll = (e: Event) => {
    if (e.target instanceof Node && list.contains(e.target)) return;
    setOpen(false);
  };
  document.addEventListener("scroll", onScroll, true);
  trigger.addEventListener("blur", () => {
    // Deferred: a mousedown on a row blurs the trigger before `commit` runs.
    setTimeout(() => {
      if (!root.contains(document.activeElement)) setOpen(false);
    }, 0);
  });

  syncTrigger();
  return { root, select };
}
