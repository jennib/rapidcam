import { placeAt } from "./overlayPlacement";
import { COMMAND_ICONS, menuIconCell } from "./commandIcons";

export interface ContextMenuItem {
  label: string;
  shortcut?: string;
  colorDot?: string;
  /**
   * The command this row runs, for its icon (`ui/commandIcons.ts`). A menu in
   * which ANY row names one gets an icon gutter on every row, so labels align.
   */
  commandId?: string;
  /** Defaults to true. Disabled items render dimmed and ignore clicks. */
  enabled?: boolean;
  /** Optional nested submenu entries */
  children?: ContextMenuEntry[];
  onClick?: () => void;
}

export type ContextMenuEntry = ContextMenuItem | "sep";

/**
 * A right-click popup menu positioned at the cursor with nested submenu support.
 * Reuses the `.fmenu-*` styling shared with the top-bar dropdowns.
 */
export class ContextMenu {
  private el: HTMLElement;
  private isOpen = false;
  private submenus: HTMLElement[] = [];

  constructor() {
    this.el = document.createElement("div");
    this.el.className = "fmenu-dropdown ctxmenu";
    this.el.addEventListener("contextmenu", (e) => e.preventDefault());
    document.body.appendChild(this.el);

    // Dismiss on any outside interaction. Capture phase so we beat handlers
    // that might stopPropagation, and pointerdown so it closes before a click.
    document.addEventListener(
      "pointerdown",
      (e) => {
        if (!this.isOpen) return;
        const target = e.target as Node;
        if (this.el.contains(target)) return;
        if (this.submenus.some((s) => s.contains(target))) return;
        this.close();
      },
      true,
    );
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && this.isOpen) this.close();
    });
    window.addEventListener("blur", () => this.close());
    window.addEventListener("resize", () => this.close());
  }

  show(clientX: number, clientY: number, entries: ContextMenuEntry[]): void {
    this.closeSubmenus();
    this.renderEntries(this.el, entries, 0);

    // Render off-screen to measure, then clamp within the viewport.
    this.el.style.left = "0px";
    this.el.style.top = "0px";
    this.el.style.display = "block";
    this.isOpen = true;

    // `clientX/Y` and the measured rect are viewport coordinates; this element
    // carries the interface-size zoom, which multiplies whatever is written
    // into left/top. See overlayPlacement.ts — at scale 1 this is unchanged.
    placeAt(this.el, clientX, clientY);
  }

  close(): void {
    if (!this.isOpen) return;
    this.closeSubmenus();
    this.el.style.display = "none";
    this.isOpen = false;
  }

  private closeSubmenus(fromLevel: number = 0): void {
    while (this.submenus.length > fromLevel) {
      const sub = this.submenus.pop();
      if (sub) sub.remove();
    }
  }

  private renderEntries(container: HTMLElement, entries: ContextMenuEntry[], level = 0): void {
    container.innerHTML = "";
    // One gutter for the whole column or none: a submenu of layer names has no
    // command icons and should not be indented for them.
    const withIcons = entries.some((e) => e !== "sep" && !!e.commandId && !!COMMAND_ICONS[e.commandId]);
    let itemCount = 0;
    let lastWasSep = true; // suppress a leading separator
    for (const entry of entries) {
      if (entry === "sep") {
        if (lastWasSep) continue;
        const div = document.createElement("div");
        div.className = "fmenu-sep";
        container.appendChild(div);
        lastWasSep = true;
      } else {
        this.renderItem(container, entry, level, withIcons);
        itemCount++;
        lastWasSep = false;
      }
    }
    if (itemCount === 0) return;
    // Drop a trailing separator if one slipped through.
    const last = container.lastElementChild;
    if (last?.classList.contains("fmenu-sep")) last.remove();
  }

  private renderItem(
    container: HTMLElement,
    it: ContextMenuItem,
    level: number,
    withIcons: boolean,
  ): void {
    const enabled = it.enabled !== false;
    const hasChildren = Boolean(it.children && it.children.length > 0);
    const div = document.createElement("div");
    div.className = enabled ? "fmenu-item" : "fmenu-item disabled";

    const left = document.createElement("div");
    left.className = "fmenu-item-left";

    if (withIcons) left.appendChild(menuIconCell(it.commandId));

    if (it.colorDot) {
      const dot = document.createElement("span");
      dot.className = "fmenu-color-dot";
      dot.style.backgroundColor = it.colorDot;
      left.appendChild(dot);
    }

    const label = document.createElement("span");
    label.textContent = it.label;
    left.appendChild(label);
    div.appendChild(left);

    if (it.shortcut) {
      const kbd = document.createElement("span");
      kbd.className = "fmenu-kbd";
      kbd.textContent = it.shortcut;
      div.appendChild(kbd);
    }

    if (hasChildren) {
      const arrow = document.createElement("span");
      arrow.className = "fmenu-arrow";
      arrow.textContent = "›";
      div.appendChild(arrow);
    }

    if (hasChildren && enabled) {
      let mySubmenu: HTMLElement | null = null;
      const openSubmenu = () => {
        if (mySubmenu?.isConnected) return;
        this.closeSubmenus(level);

        mySubmenu = document.createElement("div");
        mySubmenu.className = "fmenu-dropdown ctxmenu ctxmenu-sub";
        mySubmenu.addEventListener("contextmenu", (e) => e.preventDefault());
        this.renderEntries(mySubmenu, it.children!, level + 1);
        document.body.appendChild(mySubmenu);
        this.submenus.push(mySubmenu);

        mySubmenu.style.left = "0px";
        mySubmenu.style.top = "0px";
        mySubmenu.style.display = "block";

        const r = div.getBoundingClientRect();
        const subRect = mySubmenu.getBoundingClientRect();
        let x = r.right - 2;
        if (x + subRect.width > window.innerWidth - 4) {
          x = Math.max(4, r.left - subRect.width + 2);
        }
        placeAt(mySubmenu, x, r.top - 4);
      };

      div.addEventListener("pointerenter", openSubmenu);
      div.addEventListener("click", (e) => {
        e.stopPropagation();
        openSubmenu();
      });
    } else if (enabled) {
      div.addEventListener("pointerenter", () => {
        this.closeSubmenus(level);
      });
      div.addEventListener("click", () => {
        this.close();
        it.onClick?.();
      });
    }

    container.appendChild(div);
  }
}
