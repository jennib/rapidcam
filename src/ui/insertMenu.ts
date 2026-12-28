import { t } from "../i18n";
import { generatorDescription, generatorName } from "./generatorLabels";
import { placeUnder } from "./overlayPlacement";
/**
 * Insert menu: one entry per registered parametric generator (see
 * generators/index.ts), each opening that generator's parameter dialog to add
 * a fresh feature. Structurally a clone of EditMenu — same dropdown idiom,
 * just a different item list.
 */

/**
 * What the built-in parts are listed under, in the order the menu shows them. One
 * that is under no heading would still be listed, after the rest; test/insertMenu.test.ts
 * says every one has its place.
 */
export const INSERT_HEADINGS = [
  { heading: "insertBoxes", ids: ["finger-box", "drawer", "closed-box", "sliding-box", "valet-tray"] },
  { heading: "insertJoints", ids: ["box-joint", "cross-lap", "bolted-joint", "cabinet-shelf", "hardware-holes", "threaded-hole"] },
  { heading: "insertShapes", ids: ["panel", "spur-gear", "kumiko-asanoha", "living-hinge"] },
  { heading: "insertWorkshop", ids: ["fit-test", "finger-fit-test", "thread-test", "clamp", "spoilboard-grid"] },
] as const;

export interface InsertMenuCallbacks {
  /** Available parametric generators, listed in the menu. */
  generators: { id: string; name: string; description: string }[];
  /**
   * Generators from installed plugins, read each time the menu opens (a plugin
   * can be installed or removed while the app runs). Listed after the built-ins,
   * under their own separator, so a plugin's part is never mistaken for one of
   * ours.
   */
  pluginGenerators?: () => { id: string; name: string; description: string }[];
  /** Insert a new feature from the generator with this id. */
  onInsertGenerator: (id: string) => void;
  /** Open the Plugins dialog. Absent: the menu has no Plugins item. */
  onManagePlugins?: () => void;
}

export class InsertMenu {
  private btn: HTMLButtonElement;
  private dropdown: HTMLElement;
  private isOpen = false;

  constructor(
    host: HTMLElement,
    private cb: InsertMenuCallbacks,
  ) {
    this.btn = document.createElement("button");
    this.btn.className = "btn";
    this.btn.textContent = t("menu.insert");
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
    this.btn.textContent = t("menu.insert");
  }

  private buildItems(): void {
    this.dropdown.innerHTML = "";
    const rest = new Map(this.cb.generators.map((g) => [g.id, g]));
    const builtIn = (id: string): void => {
      const g = rest.get(id);
      if (!g) return;
      rest.delete(id);
      this.item(
        `${generatorName(g)}…`,
        "",
        () => {
          this.close();
          this.cb.onInsertGenerator(id);
        },
        generatorDescription(g),
      );
    };
    for (const { heading, ids } of INSERT_HEADINGS) {
      if (!ids.some((id) => rest.has(id))) continue;
      this.heading(t(`menu.${heading}`));
      ids.forEach(builtIn);
    }
    if (rest.size) this.separator();
    [...rest.keys()].forEach(builtIn);
    const plugins = this.cb.pluginGenerators?.() ?? [];
    if (plugins.length) this.separator();
    for (const g of plugins) {
      // A plugin's own words: not looked up in our dictionaries.
      this.item(
        `${g.name}…`,
        "",
        () => {
          this.close();
          this.cb.onInsertGenerator(g.id);
        },
        g.description,
      );
    }
    if (this.cb.onManagePlugins) {
      this.separator();
      const open = this.cb.onManagePlugins;
      this.item(t("plugins.menuItem"), "", () => {
        this.close();
        open();
      });
    }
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

  /**
   * `description` is what makes this menu usable: it listed bare names for
   * months, and you could not tell what any of them produced without opening
   * each dialog in turn (#209). The name stays the thing you click; the line
   * under it says what you get.
   */
  private item(text: string, shortcut: string, onClick: () => void, description?: string): void {
    const div = document.createElement("div");
    div.className = description ? "fmenu-item fmenu-item--described" : "fmenu-item";
    const label = document.createElement("span");
    label.textContent = text;
    div.appendChild(label);
    if (shortcut) {
      const kbd = document.createElement("span");
      kbd.className = "fmenu-kbd";
      kbd.textContent = shortcut;
      div.appendChild(kbd);
    }
    if (description) {
      const d = document.createElement("span");
      d.className = "fmenu-item-desc";
      d.textContent = description;
      div.appendChild(d);
    }
    div.addEventListener("click", onClick);
    this.dropdown.appendChild(div);
  }
}
