import { placeUnder } from "./overlayPlacement";
import { t } from "../i18n";
/**
 * The Edit menu — a rendering of the command table, not a second copy of it.
 *
 * Its rows, their order, their labels and their captions all come from
 * `shell/commands.ts`, so adding a command or changing a binding cannot leave
 * this menu behind. It used to hold fourteen hand-written `item(label, caption,
 * callback)` calls whose captions were typed strings with nothing tying them to
 * the keys `App.onKeyDown` actually listened for.
 */

import {
  type CommandContext,
  captionShort,
  EDIT_MENU_LAYOUT,
  type EditCommand,
  labelFor,
  primaryBinding,
  resolveLayout,
  runCommand,
  SEP,
} from "../shell/commands";
import { menuIconCell } from "./commandIcons";

export class EditMenu {
  private btn: HTMLButtonElement;
  private dropdown: HTMLElement;
  private isOpen = false;

  constructor(
    host: HTMLElement,
    private ctx: CommandContext,
  ) {
    this.btn = document.createElement("button");
    this.btn.className = "btn";
    this.btn.textContent = t("menu.edit");
    this.btn.addEventListener("click", () => this.toggle());
    host.appendChild(this.btn);

    this.dropdown = document.createElement("div");
    this.dropdown.className = "fmenu-dropdown";
    this.dropdown.addEventListener("click", (e) => e.stopPropagation());
    document.body.appendChild(this.dropdown);

    document.addEventListener("click", (e) => {
      if (!this.btn.contains(e.target as Node)) this.close();
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && this.isOpen) this.close();
    });
  }

  private toggle(): void {
    this.isOpen ? this.close() : this.openMenu();
  }

  private openMenu(): void {
    this.buildItems();
    placeUnder(this.dropdown, this.btn);
    this.dropdown.style.display = "block";
    this.isOpen = true;
    this.btn.classList.add("active");
  }

  close(): void {
    if (!this.isOpen) return;
    this.dropdown.style.display = "none";
    this.isOpen = false;
    this.btn.classList.remove("active");
  }

  relabel(): void {
    this.btn.textContent = t("menu.edit");
  }

  private buildItems(): void {
    this.dropdown.innerHTML = "";
    // `respectVisibility: false` — a top-level menu shows its full contents
    // whatever is selected, unlike a context menu popped over one object.
    for (const entry of resolveLayout(EDIT_MENU_LAYOUT, this.ctx, false)) {
      if (entry === SEP) this.sep();
      else this.item(entry);
    }
  }

  private sep(): void {
    const div = document.createElement("div");
    div.className = "fmenu-sep";
    this.dropdown.appendChild(div);
  }

  private item(cmd: EditCommand): void {
    // Greyed rather than clickable-and-silent. Every other CAD menu greys what
    // it cannot do, and this one used to offer Paste with an empty clipboard
    // and Copy with nothing selected as no-ops that said nothing — while the
    // context menu greyed or hid the very same commands.
    const enabled = cmd.enabled?.(this.ctx) ?? true;

    const div = document.createElement("div");
    div.className = enabled ? "fmenu-item" : "fmenu-item disabled";

    const left = document.createElement("div");
    left.className = "fmenu-item-left";
    left.appendChild(menuIconCell(cmd.id));
    const label = document.createElement("span");
    label.textContent = labelFor(cmd, this.ctx, "edit-menu");
    left.appendChild(label);
    div.appendChild(left);

    const caption = captionShort(primaryBinding(cmd));
    if (caption) {
      const kbd = document.createElement("span");
      kbd.className = "fmenu-kbd";
      kbd.textContent = caption;
      div.appendChild(kbd);
    }

    if (enabled) {
      div.addEventListener("click", () => {
        this.close();
        runCommand(cmd, this.ctx);
      });
    }

    this.dropdown.appendChild(div);
  }
}
