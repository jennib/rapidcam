import { getUiScale, setUiScale, UI_SCALES } from "../core/uiScale";
import { placeUnder } from "./overlayPlacement";
import { t } from "../i18n";

export interface ViewMenuCallbacks {
  onFit: () => void;
  /** Zoom to the selection; `hasSelection` decides whether the row is live. */
  onZoomSelection: () => void;
  hasSelection: () => boolean;
  onToggleDimensions: () => void;
  areDimensionsVisible: () => boolean;
  /** Each part's name and grain arrow on the canvas (view/partNotes.ts). */
  onTogglePartNotes: () => void;
  arePartNotesVisible: () => boolean;
  /** The job's cutter paths on the 2-D canvas (see camBackplotManager.ts). */
  onToggleToolpaths: () => void;
  areToolpathsVisible: () => boolean;
  /** The focused toolpath's swept-width ribbon (see camBackplotManager.ts). */
  onToggleSwath: () => void;
  isSwathVisible: () => boolean;
  /** Rotary wrap hint — only offered for a `mill-rotary` document (see rotaryOverlay.ts). */
  onToggleRotaryWrap: () => void;
  isRotaryWrapVisible: () => boolean;
  isRotaryDoc: () => boolean;
  /** The cuts under the drawing, and turning the two together (see cutsView.ts). */
  cuts: () => {
    readonly available: boolean;
    readonly shown: boolean;
    /** Seen from an angle. */
    readonly turned: boolean;
    /** Whether there is a job to play, and whether it is being played. */
    readonly playable: boolean;
    readonly playing: boolean;
    /** Turn back to the top view when a drawing tool is picked. */
    readonly autoTop: boolean;
    toggle(): void;
    toggleTurn(): void;
    togglePlay(): void;
    toggleAutoTop(): void;
  };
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
    this.btn.textContent = t("menu.view");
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
    this.btn.textContent = t("menu.view");
    if (this.isOpen) this.buildItems();
  }

  private buildItems(): void {
    this.dropdown.innerHTML = "";
    // No key hint: "f" is the Fillet tool (see tools/shortcuts.ts), which wins,
    // so advertising F here promised a shortcut that never fired. helpContent.ts
    // has always said so correctly; this menu was the one telling the lie.
    this.item(
      t("menu.fitView"),
      "",
      () => {
        this.close();
        this.cb.onFit();
      },
      false,
      t("menu.fitViewTip"),
    );
    // Greyed, not hidden, when nothing is selected — the same rule the Edit
    // menu applies, so a command that exists does not vanish and reappear.
    this.item(
      t("menu.zoomSelection"),
      "Z",
      () => {
        this.close();
        this.cb.onZoomSelection();
      },
      !this.cb.hasSelection(),
      t("menu.zoomSelectionTip"),
    );
    this.separator();
    const cuts = this.cb.cuts();
    const cutsRow = (
      name: string,
      on: boolean,
      key: string,
      run: () => void,
      live = cuts.available,
    ): void =>
      this.item(
        `${on ? "✓ " : "   "}${t(`menu.${name}`)}`,
        key,
        () => {
          this.close();
          run();
        },
        !live,
        t(`menu.${name}Tip`),
      );
    cutsRow("cuts", cuts.available && cuts.shown, "Y", () => cuts.toggle());
    cutsRow("view3d", cuts.turned, "", () => cuts.toggleTurn());
    cutsRow("simulate", cuts.playing, "", () => cuts.togglePlay(), cuts.playable);
    cutsRow("autoTopView", cuts.autoTop, "", () => cuts.toggleAutoTop());
    this.separator();
    const dimsOn = this.cb.areDimensionsVisible();
    this.item(
      `${dimsOn ? "✓ " : "   "}${t("menu.dimensions")}`,
      "",
      () => {
        this.close();
        this.cb.onToggleDimensions();
      },
      false,
      t("menu.dimensionsTip"),
    );
    this.item(
      `${this.cb.arePartNotesVisible() ? "✓ " : "   "}${t("menu.partNotes")}`,
      "",
      () => {
        this.close();
        this.cb.onTogglePartNotes();
      },
      false,
      t("menu.partNotesTip"),
    );
    const toolpathsOn = this.cb.areToolpathsVisible();
    this.item(
      `${toolpathsOn ? "✓ " : "   "}${t("menu.toolpaths")}`,
      "",
      () => {
        this.close();
        this.cb.onToggleToolpaths();
      },
      false,
      t("menu.toolpathsTip"),
    );
    const swathOn = this.cb.isSwathVisible();
    this.item(
      `${swathOn ? "✓ " : "   "}${t("menu.toolSwath")}`,
      "",
      () => {
        this.close();
        this.cb.onToggleSwath();
      },
      false,
      t("menu.toolSwathTip"),
    );
    if (this.cb.isRotaryDoc()) {
      const wrapOn = this.cb.isRotaryWrapVisible();
      this.item(
        `${wrapOn ? "✓ " : "   "}${t("menu.rotaryWrapHint")}`,
        "",
        () => {
          this.close();
          this.cb.onToggleRotaryWrap();
        },
        false,
        t("menu.rotaryWrapHintTip"),
      );
    }
    // How big the CHROME is drawn — distinct from everything above, which is
    // about the drawing. It lives in View rather than in either settings
    // surface because it is a property of the person at the machine, not of
    // the machine (Settings) or the design (Project Settings).
    this.separator();
    this.heading(t("menu.interfaceSize"));
    const current = getUiScale();
    for (const opt of UI_SCALES) {
      const trans = t(`uiScale.${opt.id}`);
      const label = trans && trans !== `uiScale.${opt.id}` ? trans : opt.label;
      this.item(`${opt.id === current ? "✓ " : "   "}${label}`, opt.percent, () => {
        this.close();
        setUiScale(opt.id);
        // Rebuild so the tick lands on the new row. The menu is closed by now,
        // so this costs nothing visible and saves a stale tick next time it
        // opens — the failure mode where the screen and the menu disagree.
        this.buildItems();
      });
    }

    this.separator();
    this.item(t("common.fullscreen"), "F11", () => {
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

  /**
   * A non-interactive label above a group of related rows. Same class the File
   * and Help menus already use for this, rather than a second heading style
   * that would drift away from them.
   *
   * Without it the three sizes read as three unrelated commands — "Normal",
   * "Large", "Larger" says nothing about what is being sized, in a menu that
   * also zooms the drawing.
   */
  private heading(text: string): void {
    const div = document.createElement("div");
    div.className = "fmenu-section-label";
    div.textContent = text;
    this.dropdown.appendChild(div);
  }

  /**
   * `tip` is the plain-language line shown on hover: a menu row has room for a
   * name only, and several names here (Tool Swath, Rotary Wrap Hint) are CAM
   * terms a newcomer cannot be expected to know.
   */
  private item(
    text: string,
    shortcut: string,
    onClick: () => void,
    disabled = false,
    tip?: string,
  ): void {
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
    if (tip) div.title = tip;
    if (!disabled) div.addEventListener("click", onClick);
    this.dropdown.appendChild(div);
  }
}
