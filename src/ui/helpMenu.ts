import { desktopDownloadUrl, shouldOfferDesktopApp } from "../io/desktopDownload";
import { showAboutDialog } from "./aboutDialog";
import { showDisclaimerDialog } from "./disclaimerDialog";
import { showFeedbackDialog } from "./feedbackDialog";
import { showHelpDialog } from "./helpDialog";
import { showPrivacyDialog } from "./privacyDialog";
import { showShareDialog } from "./shareDialog";

import { placeUnder } from "./overlayPlacement";
import { t } from "../i18n";
// Both are served by the app itself (see the docs/schema routes in vite.config.ts),
// not from a source repository — the source is not public.
const FORMAT_DOC_URL = "https://rcamhub.com/docs/rcam-format-v3.md";
const SCHEMA_URL = "https://rcamhub.com/schema/rcam-v3.schema.json";

function openExternal(url: string): void {
  window.open(url, "_blank", "noopener,noreferrer");
}

export class HelpMenu {
  private btn: HTMLButtonElement;
  private dropdown: HTMLElement;
  private isOpen = false;

  constructor(host: HTMLElement) {
    this.btn = document.createElement("button");
    this.btn.className = "btn";
    this.btn.textContent = t("menu.help");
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
    this.btn.textContent = t("menu.help");
  }

  private buildItems(): void {
    this.dropdown.innerHTML = "";
    this.kbdItem(t("menu.documentation"), "F1", () => {
      this.close();
      showHelpDialog();
    });
    this.sep();
    this.item(t("menu.share"), () => {
      this.close();
      showShareDialog();
    });
    this.item(t("menu.feedback"), () => {
      this.close();
      showFeedbackDialog();
    });
    this.item(
      t("menu.privacy"),
      () => {
        this.close();
        showPrivacyDialog();
      },
      t("menu.privacyTip"),
    );
    this.item(
      t("menu.disclaimer"),
      () => {
        this.close();
        showDisclaimerDialog();
      },
      t("menu.disclaimerTip"),
    );
    this.item(t("menu.about"), () => {
      this.close();
      showAboutDialog();
    });
    if (shouldOfferDesktopApp()) {
      this.externalItem(t("menu.downloadDesktop"), desktopDownloadUrl());
    } else {
      // The desktop app only: in a browser, loading the page IS the update.
      this.item(t("menu.checkUpdates"), () => {
        this.close();
        void import("./updates").then((u) => u.checkForUpdatesNow());
      });
    }

    this.sep();
    this.sectionLabel(t("menu.fileFormat"));
    this.externalItem(t("menu.fileFormatGuide"), FORMAT_DOC_URL);
    this.externalItem(t("menu.jsonSchema"), SCHEMA_URL);
  }

  private item(text: string, onClick: () => void, tip?: string): void {
    const div = document.createElement("div");
    div.className = "fmenu-item";
    const label = document.createElement("span");
    label.textContent = text;
    div.appendChild(label);
    if (tip) div.title = tip;
    div.addEventListener("click", onClick);
    this.dropdown.appendChild(div);
  }

  private kbdItem(text: string, kbd: string, onClick: () => void): void {
    const div = document.createElement("div");
    div.className = "fmenu-item";
    const label = document.createElement("span");
    label.textContent = text;
    div.appendChild(label);
    const badge = document.createElement("span");
    badge.className = "fmenu-kbd";
    badge.textContent = kbd;
    div.appendChild(badge);
    div.addEventListener("click", onClick);
    this.dropdown.appendChild(div);
  }

  /** A menu item that opens an external URL in a new tab, marked with a ↗ glyph. */
  private externalItem(text: string, url: string): void {
    const div = document.createElement("div");
    div.className = "fmenu-item";
    const label = document.createElement("span");
    label.textContent = text;
    div.appendChild(label);
    const arrow = document.createElement("span");
    arrow.className = "fmenu-kbd";
    arrow.textContent = "↗";
    div.appendChild(arrow);
    div.addEventListener("click", () => {
      this.close();
      openExternal(url);
    });
    this.dropdown.appendChild(div);
  }

  private sep(): void {
    const div = document.createElement("div");
    div.className = "fmenu-sep";
    this.dropdown.appendChild(div);
  }

  private sectionLabel(text: string): void {
    const div = document.createElement("div");
    div.className = "fmenu-section-label";
    div.textContent = text;
    this.dropdown.appendChild(div);
  }
}
