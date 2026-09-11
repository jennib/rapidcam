export interface ViewMenuCallbacks {
  onFit: () => void;
  /** Zoom to the selection; `hasSelection` decides whether the row is live. */
  onZoomSelection: () => void;
  hasSelection: () => boolean;
  onToggle3D: () => void;
  is3DVisible: () => boolean;
  /** Menu label for the preview toggle — varies by machine (3D mill vs laser). */
  previewLabel: () => string;
  onToggleDimensions: () => void;
  areDimensionsVisible: () => boolean;
  /** Rotary wrap hint — only offered for a `mill-rotary` document (see rotaryOverlay.ts). */
  onToggleRotaryWrap: () => void;
  isRotaryWrapVisible: () => boolean;
  isRotaryDoc: () => boolean;
}

export class ViewMenu {
  private btn: HTMLButtonElement;
  private dropdown: HTMLElement;
  private isOpen = false;

  constructor(
    host: HTMLElement,
    private cb: ViewMenuCallbacks,
  ) {
    this.btn = document.createElement("button");
    this.btn.className = "btn";
    this.btn.textContent = "View";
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
    // No key hint: "f" is the Fillet tool (see tools/shortcuts.ts), which wins,
    // so advertising F here promised a shortcut that never fired. helpContent.ts
    // has always said so correctly; this menu was the one telling the lie.
    this.item("Fit View", "", () => {
      this.close();
      this.cb.onFit();
    });
    // Greyed, not hidden, when nothing is selected — the same rule the Edit
    // menu applies, so a command that exists does not vanish and reappear.
    this.item(
      "Zoom to Selection",
      "Z",
      () => {
        this.close();
        this.cb.onZoomSelection();
      },
      !this.cb.hasSelection(),
    );
    this.separator();
    const dimsOn = this.cb.areDimensionsVisible();
    this.item(`${dimsOn ? "✓ " : "   "}Dimensions`, "", () => {
      this.close();
      this.cb.onToggleDimensions();
    });
    if (this.cb.isRotaryDoc()) {
      const wrapOn = this.cb.isRotaryWrapVisible();
      this.item(`${wrapOn ? "✓ " : "   "}Rotary Wrap Hint`, "", () => {
        this.close();
        this.cb.onToggleRotaryWrap();
      });
    }
    const checked = this.cb.is3DVisible();
    this.item((checked ? "✓ " : "   ") + this.cb.previewLabel(), "", () => {
      this.close();
      this.cb.onToggle3D();
    });
    this.separator();
    this.item("Toggle Fullscreen", "F11", () => {
      this.close();
      if (!document.fullscreenElement) {
        document.documentElement.requestFullscreen().catch(() => {});
      } else {
        if (document.exitFullscreen) {
          document.exitFullscreen().catch(() => {});
        }
      }
    });
  }

  private separator(): void {
    const div = document.createElement("div");
    div.className = "fmenu-sep";
    this.dropdown.appendChild(div);
  }

  private item(text: string, shortcut: string, onClick: () => void, disabled = false): void {
    const div = document.createElement("div");
    // Same class the Edit menu uses for a greyed row, so one disabled style
    // covers both menus rather than two that drift apart.
    div.className = disabled ? "fmenu-item disabled" : "fmenu-item";
    const label = document.createElement("span");
    label.textContent = text;
    div.appendChild(label);
    if (shortcut) {
      const kbd = document.createElement("span");
      kbd.className = "fmenu-kbd";
      kbd.textContent = shortcut;
      div.appendChild(kbd);
    }
    if (!disabled) div.addEventListener("click", onClick);
    this.dropdown.appendChild(div);
  }
}
