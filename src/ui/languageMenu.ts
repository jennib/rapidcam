/**
 * Language menu button and dropdown for the top bar.
 *
 * Displays the active language's name (the detected one under Auto, with a globe
 * in place of a flag) and allows switching between Auto (System), English,
 * Spanish, French, German, and Chinese.
 */

import {
  getLocaleInfo,
  getLocaleSetting,
  getResolvedLocale,
  type LocaleSetting,
  onLocaleChange,
  setLocaleSetting,
  SUPPORTED_LOCALES,
  t,
} from "../i18n";
import { FLAG_ICONS } from "./flagIcons";
import { placeUnder, toOverlaySpace } from "./overlayPlacement";

export class LanguageMenu {
  private btn: HTMLButtonElement;
  private dropdown: HTMLElement;
  private isOpen = false;
  private unsubLocale: () => void;
  private onDocClick: (e: MouseEvent) => void;
  private onDocKeydown: (e: KeyboardEvent) => void;

  constructor(host: HTMLElement, dropdownParent?: HTMLElement) {
    this.btn = document.createElement("button");
    this.btn.className = "btn language-menu-btn";
    this.btn.addEventListener("click", () => this.toggle());
    host.appendChild(this.btn);

    this.dropdown = document.createElement("div");
    this.dropdown.className = "fmenu-dropdown language-dropdown";
    this.dropdown.addEventListener("click", (e) => e.stopPropagation());
    (dropdownParent ?? document.body).appendChild(this.dropdown);

    this.onDocClick = (e: MouseEvent) => {
      if (!this.btn.contains(e.target as Node)) this.close();
    };
    this.onDocKeydown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && this.isOpen) this.close();
    };

    document.addEventListener("click", this.onDocClick);
    document.addEventListener("keydown", this.onDocKeydown);

    this.unsubLocale = onLocaleChange(() => this.renderBtn());
    this.renderBtn();
  }

  dispose(): void {
    this.close();
    this.unsubLocale();
    document.removeEventListener("click", this.onDocClick);
    document.removeEventListener("keydown", this.onDocKeydown);
    this.dropdown.remove();
    this.btn.remove();
  }

  private renderBtn(): void {
    const setting = getLocaleSetting();
    const resolved = getResolvedLocale();
    const info = getLocaleInfo(resolved);

    // The name is always the language the UI is in, in its own words — for Auto,
    // the one it detected — not the word "Auto", which said nothing about what
    // you'd get. The globe (instead of a flag) is what says it is following the
    // system, and the tooltip spells it out.
    const flagSvg = setting === "auto" ? FLAG_ICONS.globe : FLAG_ICONS[resolved];

    this.btn.innerHTML = `<span class="lang-flag-wrap">${flagSvg}</span><span class="lang-name">${info.nativeName}</span><span class="lang-caret" aria-hidden="true">▾</span>`;
    this.btn.title =
      setting === "auto"
        ? `${t("topbar.languageTooltip")}\n${t("topbar.autoLanguage", { detected: info.nativeName })}`
        : t("topbar.languageTooltip");
    this.btn.setAttribute("aria-label", t("topbar.language"));
  }

  private toggle(): void {
    this.isOpen ? this.close() : this.openMenu();
  }

  private openMenu(): void {
    this.buildItems();
    this.dropdown.style.display = "block";
    placeUnder(this.dropdown, this.btn);

    // Keep dropdown fully visible if it nears the right edge of viewport
    const rect = this.dropdown.getBoundingClientRect();
    if (rect.right > window.innerWidth - 8) {
      const shift = rect.right - (window.innerWidth - 8);
      this.dropdown.style.left = `${toOverlaySpace(rect.left - shift)}px`;
    }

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
    const activeSetting = getLocaleSetting();
    const resolved = getResolvedLocale();
    const detectedInfo = getLocaleInfo(resolved);

    // Option 1: System Default (Auto)
    const autoLabel = t("topbar.autoLanguage", {
      detected: detectedInfo.nativeName,
    });
    this.addMenuItem(
      FLAG_ICONS.globe,
      autoLabel,
      activeSetting === "auto",
      () => this.chooseLocale("auto"),
    );

    // Separator
    const sep = document.createElement("div");
    sep.className = "fmenu-sep";
    this.dropdown.appendChild(sep);

    // Supported Locales
    for (const locale of SUPPORTED_LOCALES) {
      const isSelected = activeSetting === locale.id;
      const label =
        locale.name === locale.nativeName
          ? locale.nativeName
          : `${locale.nativeName} (${locale.name})`;

      this.addMenuItem(
        FLAG_ICONS[locale.id],
        label,
        isSelected,
        () => this.chooseLocale(locale.id),
      );
    }
  }

  private addMenuItem(
    iconSvg: string,
    labelText: string,
    isSelected: boolean,
    onSelect: () => void,
  ): void {
    const item = document.createElement("div");
    item.className = "fmenu-item lang-menu-item";
    if (isSelected) item.classList.add("lang-selected");

    const left = document.createElement("div");
    left.className = "lang-item-left";
    left.innerHTML = `<span class="lang-item-icon">${iconSvg}</span><span class="lang-item-label">${labelText}</span>`;

    const right = document.createElement("div");
    right.className = "lang-item-right";
    if (isSelected) {
      right.textContent = "✓";
      right.className += " lang-check";
    }

    item.appendChild(left);
    item.appendChild(right);

    item.addEventListener("click", () => {
      this.close();
      onSelect();
    });

    this.dropdown.appendChild(item);
  }

  private chooseLocale(setting: LocaleSetting): void {
    const current = getLocaleSetting();
    if (current === setting) return;

    setLocaleSetting(setting);
    this.renderBtn();
  }
}
