/** Left-hand tool palette. Builds a button per tool and reflects the active one. */

import type { ToolManager } from "../tools/tool";
import { shortcutForTool, TOOL_GROUP_ENDS } from "../tools/shortcuts";
import { ICONS } from "../tools/icons";

export class ToolPalette {
  private buttons = new Map<string, HTMLButtonElement>();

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
      treeBtn.dataset.tip = "Design Tree (^B)";
      treeBtn.setAttribute("aria-label", "Toggle the design tree");
      treeBtn.innerHTML = ICONS.tree;
      treeBtn.addEventListener("click", () => onToggleTree());
      host.appendChild(treeBtn);
    }

    const tools = manager.list();
    tools.forEach((tool) => {
      const btn = document.createElement("button");
      btn.className = "tool-btn";
      // Stable hook for per-tool styling. Matching on the tooltip text instead
      // would break the moment a label or its shortcut changed.
      btn.dataset.tool = tool.id;
      const key = shortcutForTool(tool.id);
      const tip = key ? `${tool.label} (${key})` : tool.label;
      btn.dataset.tip = tip;
      btn.setAttribute("aria-label", tip);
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

    manager.onActiveChange(() => this.refresh());
    this.refresh();
  }

  private refresh(): void {
    for (const [id, btn] of this.buttons) {
      btn.classList.toggle("active", this.manager.active.id === id);
    }
  }
}
