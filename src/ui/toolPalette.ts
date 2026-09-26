/** Left-hand tool palette. Builds a button per tool and reflects the active one. */

import type { Tool, ToolManager } from "../tools/tool";
import { shortcutForTool, TOOL_GROUP_ENDS } from "../tools/shortcuts";
import { ICONS } from "../tools/icons";
import { onLocaleChange, t } from "../i18n";

export class ToolPalette {
  private buttons = new Map<string, HTMLButtonElement>();
  private treeBtn: HTMLButtonElement | null = null;
  private tools: Tool[];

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
    this.tools.forEach((tool) => {
      const btn = document.createElement("button");
      btn.className = "tool-btn";
      // Stable hook for per-tool styling. Matching on the tooltip text instead
      // would break the moment a label or its shortcut changed.
      btn.dataset.tool = tool.id;
      btn.innerHTML = tool.icon;
      btn.addEventListener("click", () => manager.activate(tool.id));
      host.appendChild(btn);
      this.buttons.set(tool.id, btn);
      // Group boundaries come from each tool's `group` in the registry, not
      // from a list of ids here — a list here would name a boundary by its
      // last member and quietly mean something else after a reorder.
      if (TOOL_GROUP_ENDS.has(tool.id)) {
        const sep = document.createElement("div");
        sep.className = "tool-sep";
        host.appendChild(sep);
      }
    });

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
    for (const [id, btn] of this.buttons) {
      const tool = this.tools.find((t) => t.id === id);
      const defaultLabel = tool ? tool.label : id;
      const keyPath = `tools.${id}`;
      const translated = t(keyPath as any);
      const toolLabel = translated && translated !== keyPath ? translated : defaultLabel;
      const key = shortcutForTool(id);
      const tip = key ? `${toolLabel} (${key})` : toolLabel;
      btn.dataset.tip = tip;
      btn.setAttribute("aria-label", tip);
    }
  }

  private refresh(): void {
    for (const [id, btn] of this.buttons) {
      btn.classList.toggle("active", this.manager.active.id === id);
    }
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
