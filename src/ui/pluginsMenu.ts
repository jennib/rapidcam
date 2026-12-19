import { t } from "../i18n";
import { placeUnder } from "./overlayPlacement";

/**
 * The top-level Plugins menu: what each installed plugin adds, and the doors to
 * the Plugins dialog (manage, browse the list, install from a file).
 *
 * The convention in desktop CAD is a menu of its own — Inkscape's Extensions,
 * Vectric's Gadgets — with what is installed on top and "manage" at the foot.
 * Plugins lived only at the bottom of the Insert menu, which stopped being true
 * once a plugin could add a machine controller (API 2): a controller is not
 * something you insert. Insert still lists plugin parts, since a part is what
 * Insert is for; this menu is the one place that lists everything.
 */

export interface PluginsMenuEntry {
  id: string;
  name: string;
  /** Plugin parts: the ids the Insert menu would pass to `onInsertGenerator`. */
  parts: { id: string; name: string; description: string }[];
  /** Controllers the plugin adds, chosen in Machine Settings. */
  posts: { name: string }[];
  /** Tool library importers (API 3): each opens the Tool Library's file picker. */
  importers?: { name: string; extensions: string[] }[];
  /**
   * Selection commands (API 4), with whether the selection has something each
   * works on. Greyed out, with the reason, when it has not.
   */
  commands?: { id: string; name: string; description: string; hasParams: boolean; enabled: boolean }[];
}

export type PluginsDialogOpen = { tab: "installed" | "browse"; pickFile?: boolean };

export interface PluginsMenuCallbacks {
  /** Installed plugins, read each time the menu opens. */
  plugins: () => PluginsMenuEntry[];
  onInsertGenerator: (id: string) => void;
  onOpenMachineSettings: () => void;
  /** Open the Tool Library and its import file picker. */
  onImportTools?: () => void;
  /** Run a plugin command on the selection. */
  onRunCommand?: (id: string) => void;
  onOpenDialog: (how: PluginsDialogOpen) => void;
}

export class PluginsMenu {
  private btn: HTMLButtonElement;
  private dropdown: HTMLElement;
  private isOpen = false;

  constructor(
    host: HTMLElement,
    private cb: PluginsMenuCallbacks,
  ) {
    this.btn = document.createElement("button");
    this.btn.className = "btn";
    this.btn.textContent = t("menu.plugins");
    this.btn.addEventListener("click", () => this.toggle());
    host.appendChild(this.btn);

    this.dropdown = document.createElement("div");
    this.dropdown.className = "fmenu-dropdown tp-plugins-menu";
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
    this.btn.textContent = t("menu.plugins");
  }

  private buildItems(): void {
    this.dropdown.innerHTML = "";
    const plugins = this.cb.plugins();
    if (plugins.length === 0) {
      this.heading(t("plugins.empty"));
    }
    for (const p of plugins) {
      // A plugin's own words: its name, parts and controllers are not looked up
      // in our dictionaries.
      this.heading(p.name);
      for (const g of p.parts) {
        this.item(`${g.name}…`, () => this.cb.onInsertGenerator(g.id), g.description);
      }
      for (const c of p.commands ?? []) {
        this.item(
          c.hasParams ? `${c.name}…` : c.name,
          () => this.cb.onRunCommand?.(c.id),
          c.enabled ? c.description : t("plugins.menuNeedsSelection"),
          c.enabled,
        );
      }
      for (const c of p.posts) {
        this.item(
          t("plugins.menuController", { name: c.name }),
          () => this.cb.onOpenMachineSettings(),
          t("plugins.menuControllerHint"),
        );
      }
      for (const r of p.importers ?? []) {
        this.item(
          t("plugins.menuImporter", { name: r.name }),
          () => this.cb.onImportTools?.(),
          t("plugins.menuImporterHint", { ext: r.extensions.map((e) => `.${e}`).join(", ") }),
        );
      }
    }
    this.separator();
    this.item(t("plugins.menuManage"), () => this.cb.onOpenDialog({ tab: "installed" }));
    this.item(t("plugins.menuBrowse"), () => this.cb.onOpenDialog({ tab: "browse" }));
    this.item(t("plugins.install"), () => this.cb.onOpenDialog({ tab: "installed", pickFile: true }));
  }

  private heading(text: string): void {
    const div = document.createElement("div");
    div.className = "fmenu-section-label";
    div.textContent = text;
    this.dropdown.appendChild(div);
  }

  private separator(): void {
    const div = document.createElement("div");
    div.className = "fmenu-sep";
    this.dropdown.appendChild(div);
  }

  private item(text: string, onClick: () => void, description?: string, enabled = true): void {
    const div = document.createElement("div");
    div.className = description ? "fmenu-item fmenu-item--described" : "fmenu-item";
    if (!enabled) {
      div.classList.add("disabled");
      div.setAttribute("aria-disabled", "true");
    }
    const label = document.createElement("span");
    label.textContent = text;
    div.appendChild(label);
    if (description) {
      const d = document.createElement("span");
      d.className = "fmenu-item-desc";
      d.textContent = description;
      div.appendChild(d);
    }
    div.addEventListener("click", () => {
      if (!enabled) return;
      this.close();
      onClick();
    });
    this.dropdown.appendChild(div);
  }
}
