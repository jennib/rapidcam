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
  captionShort,
  type CommandContext,
  type EditCommand,
  EDIT_MENU_LAYOUT,
  labelFor,
  resolveLayout,
  SEP,
} from "../shell/commands";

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
    this.btn.textContent = "Edit";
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
    const rect = this.btn.getBoundingClientRect();
    this.dropdown.style.top = `${rect.bottom + 4}px`;
    this.dropdown.style.left = `${rect.left}px`;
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
    const div = document.createElement("div");
    div.className = "fmenu-item";

    const label = document.createElement("span");
    label.textContent = labelFor(cmd, this.ctx, "edit-menu");
    div.appendChild(label);

    const caption = captionShort(cmd.binding);
    if (caption) {
      const kbd = document.createElement("span");
      kbd.className = "fmenu-kbd";
      kbd.textContent = caption;
      div.appendChild(kbd);
    }

    div.addEventListener("click", () => {
      this.close();
      // NOTE: `cmd.run`, deliberately not `runCommand` — this menu has never
      // greyed a row out or reported a refusal, so Paste with an empty clipboard
      // and Copy with nothing selected are silent no-ops here while the context
      // menu greys or hides the same commands. Preserved for now so that lifting
      // the table out of app.ts is provably behaviour-preserving; the follow-up
      // that makes availability consistent across surfaces replaces this line
      // with `runCommand(cmd, this.ctx)` and drops the `false` above.
      cmd.run(this.ctx);
    });

    this.dropdown.appendChild(div);
  }
}
