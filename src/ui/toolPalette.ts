/**
 * Left-hand tool palette. One button per tool, except that the tools in a
 * FLYOUT_GROUPS group share one button: it shows the member used last, and a
 * small corner mark or a long press opens the rest.
 */

import type { Tool, ToolManager } from "../tools/tool";
import { FLYOUT_GROUPS, shortcutForTool, TOOL_GROUP_ENDS } from "../tools/shortcuts";
import { ICONS } from "../tools/icons";
import { onLocaleChange, t } from "../i18n";

/** How long a press must be held before the flyout opens instead of activating. */
const LONG_PRESS_MS = 450;

/** The small corner mark that says a button opens a flyout. */
const FLYOUT_MARK = `<span class="flyout-mark" aria-hidden="true"></span>`;

/** One palette slot: a single tool, or a flyout group. */
interface Slot {
  /** Members in flyout order. A standalone tool has exactly one. */
  members: string[];
  /** The member the slot shows and activates. */
  current: string;
  button: HTMLButtonElement;
}

export class ToolPalette {
  private slots: Slot[] = [];
  private treeBtn: HTMLButtonElement | null = null;
  private tools: Tool[];
  private byId = new Map<string, Tool>();
  private openFlyout: { slot: Slot; close: () => void } | null = null;

  constructor(
    host: HTMLElement,
    private manager: ToolManager,
    onToggleTree?: () => void,
  ) {
    // The design-tree toggle pairs with Select at the top of the palette.
    if (onToggleTree) {
      const treeBtn = document.createElement("button");
      treeBtn.id = "design-tree-toggle";
      treeBtn.className = "tool-btn tree-toggle-btn";
      treeBtn.innerHTML = ICONS.tree;
      treeBtn.addEventListener("click", () => onToggleTree());
      host.appendChild(treeBtn);
      this.treeBtn = treeBtn;
    }

    this.tools = manager.list();
    this.byId = new Map(this.tools.map((tool) => [tool.id, tool]));

    // A flyout is built where its first registered member sits, so the palette
    // keeps the order the tools were registered in. Members the manager does not
    // register are left out; a tool no group names is a slot of its own.
    const flyoutOf = new Map<string, readonly string[]>();
    for (const group of FLYOUT_GROUPS) for (const id of group) flyoutOf.set(id, group);
    const placed = new Set<string>();
    for (const tool of this.tools) {
      if (placed.has(tool.id)) continue;
      const members = (flyoutOf.get(tool.id) ?? [tool.id]).filter((id) => this.byId.has(id));
      for (const id of members) placed.add(id);
      const slot = this.buildSlot(members);
      this.slots.push(slot);
      host.appendChild(slot.button);
      // Group boundaries come from each tool's `group` in the registry, not
      // from a list of ids here — a list here would name a boundary by its
      // last member and quietly mean something else after a reorder. A slot is
      // a boundary when any of its members ends a group.
      if (members.some((id) => TOOL_GROUP_ENDS.has(id))) {
        const sep = document.createElement("div");
        sep.className = "tool-sep";
        host.appendChild(sep);
      }
    }

    this.relabel();
    onLocaleChange(() => this.relabel());

    manager.onActiveChange(() => this.refresh());
    this.refresh();

    // The palette is a wrapping flex COLUMN and relies on growing one column
    // wider when the window is too short for one (style.css, #toolpalette).
    // Chromium sizes such a container by its columns; FIREFOX DOES NOT — it
    // stays one column wide and lays the extra column out past its right edge,
    // under the canvas, where those tools can't be seen or clicked (measured:
    // 53px wide with 2 columns, fillet…scale outside it at a 1000px window).
    // So the palette sizes itself to its children. Wrapping depends only on its
    // HEIGHT, so setting the width can't change what is measured: no loop.
    const fitWidth = (): void => fitPaletteWidth(host);
    if (typeof ResizeObserver !== "undefined") new ResizeObserver(fitWidth).observe(host);
    fitWidth();
  }

  relabel(): void {
    if (this.treeBtn) {
      this.treeBtn.dataset.tip = `${t("tools.designTree")} (^B)`;
      this.treeBtn.setAttribute("aria-label", t("tools.designTreeAria"));
    }
    for (const slot of this.slots) this.showSlot(slot);
  }

  private refresh(): void {
    const activeId = this.manager.active.id;
    for (const slot of this.slots) {
      // A slot that holds the active tool shows it, so a shortcut to a flyout's
      // other member is visible on the palette too.
      if (slot.members.includes(activeId) && slot.current !== activeId) {
        slot.current = activeId;
        this.showSlot(slot);
      }
      slot.button.classList.toggle("active", slot.members.includes(activeId));
    }
  }

  /** The button for one slot, wired to open its flyout when it has one. */
  private buildSlot(members: string[]): Slot {
    const button = document.createElement("button");
    button.className = "tool-btn";
    const slot: Slot = { members, current: members[0], button };
    const flyout = members.length > 1;

    // A long press opens the flyout instead of activating. The timer runs from
    // pointerdown; if it fired, the click that follows is swallowed.
    let pressTimer: number | undefined;
    let pressedLong = false;
    if (flyout) {
      button.addEventListener("pointerdown", (e) => {
        if (e.button !== 0) return;
        pressedLong = false;
        pressTimer = window.setTimeout(() => {
          pressedLong = true;
          this.showFlyout(slot);
        }, LONG_PRESS_MS);
      });
      const cancelPress = () => window.clearTimeout(pressTimer);
      button.addEventListener("pointerup", cancelPress);
      button.addEventListener("pointerleave", cancelPress);
    }

    button.addEventListener("click", (e) => {
      if (pressedLong) {
        pressedLong = false;
        return;
      }
      if (flyout && (e.target as HTMLElement).closest(".flyout-mark")) {
        this.showFlyout(slot);
        return;
      }
      this.manager.activate(slot.current);
    });

    this.showSlot(slot);
    return slot;
  }

  /** Draw a slot's current member: its icon, its tooltip, and its hook. */
  private showSlot(slot: Slot): void {
    const tool = this.byId.get(slot.current);
    if (!tool) return;
    const btn = slot.button;
    // Stable hook for per-tool styling. Matching on the tooltip text instead
    // would break the moment a label or its shortcut changed.
    btn.dataset.tool = tool.id;
    btn.innerHTML = tool.icon + (slot.members.length > 1 ? FLYOUT_MARK : "");
    const key = shortcutForTool(tool.id);
    const label = this.labelOf(tool.id);
    const tip = key ? `${label} (${key})` : label;
    btn.dataset.tip = tip;
    btn.setAttribute("aria-label", tip);
  }

  /** A tool's name in the current language. */
  private labelOf(id: string): string {
    const keyPath = `tools.${id}`;
    const translated = t(keyPath as any);
    if (translated && translated !== keyPath) return translated;
    return this.byId.get(id)?.label ?? id;
  }

  /** Open a slot's members beside it. One flyout at a time. */
  private showFlyout(slot: Slot): void {
    this.closeFlyout();
    // The slot's own tooltip would sit over the first item, and the flyout names
    // every member already, so the tip is held back until the flyout closes.
    delete slot.button.dataset.tip;
    const pop = document.createElement("div");
    pop.className = "tool-flyout";
    pop.setAttribute("role", "menu");
    for (const id of slot.members) {
      const tool = this.byId.get(id);
      if (!tool) continue;
      const item = document.createElement("button");
      item.type = "button";
      item.className = "flyout-item";
      item.setAttribute("role", "menuitem");
      item.dataset.flyoutTool = id;
      item.innerHTML = tool.icon;
      const name = document.createElement("span");
      name.textContent = this.labelOf(id);
      item.appendChild(name);
      const key = shortcutForTool(id);
      if (key) {
        const kbd = document.createElement("kbd");
        kbd.className = "flyout-key";
        kbd.textContent = key.toUpperCase();
        item.appendChild(kbd);
      }
      item.addEventListener("click", () => {
        this.closeFlyout();
        slot.current = id;
        this.showSlot(slot);
        this.manager.activate(id);
      });
      pop.appendChild(item);
    }

    const r = slot.button.getBoundingClientRect();
    pop.style.left = `${Math.round(r.right + 6)}px`;
    pop.style.top = `${Math.round(r.top)}px`;
    document.body.appendChild(pop);

    // Close on a press anywhere else, or on Escape. Escape is taken here, in the
    // capture phase, so it closes the flyout and does not also cancel the tool.
    const onPress = (e: Event) => {
      if (!pop.contains(e.target as Node)) this.closeFlyout();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      this.closeFlyout();
    };
    document.addEventListener("pointerdown", onPress, true);
    window.addEventListener("keydown", onKey, true);
    this.openFlyout = {
      slot,
      close: () => {
        pop.remove();
        document.removeEventListener("pointerdown", onPress, true);
        window.removeEventListener("keydown", onKey, true);
      },
    };
  }

  private closeFlyout(): void {
    const open = this.openFlyout;
    this.openFlyout = null;
    if (!open) return;
    open.close();
    // Redraw the slot: this puts its tooltip back, and shows whichever member is
    // current now, even if a shortcut changed it while the flyout was open.
    this.showSlot(open.slot);
  }
}

/**
 * Set `host`'s width to reach just past its rightmost child. Offsets, not
 * getBoundingClientRect: the palette carries `zoom: var(--ui-scale)`, and offset
 * values are in the same (unzoomed) units as `style.width`. Needs the host to be
 * the children's offsetParent — `#toolpalette` is `position: relative` for this.
 */
function fitPaletteWidth(host: HTMLElement): void {
  let right = 0;
  for (const child of host.children) {
    const el = child as HTMLElement;
    right = Math.max(right, el.offsetLeft + el.offsetWidth);
  }
  if (right === 0) return; // not laid out: hidden, or no layout engine (tests)
  const cs = getComputedStyle(host);
  // border-box: offsetLeft is measured from the padding edge, so add the left
  // border, then the right padding and border.
  const width =
    parseFloat(cs.borderLeftWidth) +
    right +
    parseFloat(cs.paddingRight) +
    parseFloat(cs.borderRightWidth);
  const next = `${Math.ceil(width)}px`;
  if (host.style.width !== next) host.style.width = next;
}
