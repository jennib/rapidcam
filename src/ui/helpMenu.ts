import { desktopDownloadUrl, shouldOfferDesktopApp } from "../io/desktopDownload";
import { showAboutDialog } from "./aboutDialog";
import { showFeedbackDialog } from "./feedbackDialog";
import { showHelpDialog } from "./helpDialog";
import { showPrivacyDialog } from "./privacyDialog";
import { showShareDialog } from "./shareDialog";

import { placeUnder } from "./overlayPlacement";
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
    this.btn.textContent = "Help";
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

  private buildItems(): void {
    this.dropdown.innerHTML = "";
    this.kbdItem("User Documentation & Guide…", "F1", () => {
      this.close();
      showHelpDialog();
    });
    this.sep();
    this.item("Share RapidCAM…", () => {
      this.close();
      showShareDialog();
    });
    this.item("Send Feedback…", () => {
      this.close();
      showFeedbackDialog();
    });
    this.item("Privacy & Analytics…", () => {
      this.close();
      showPrivacyDialog();
    });
    this.item("About RapidCAM…", () => {
      this.close();
      showAboutDialog();
    });
    if (shouldOfferDesktopApp()) {
      this.externalItem("Download the Desktop App", desktopDownloadUrl());
    }

    this.sep();
    this.sectionLabel("File Format");
    this.externalItem(".rcam File Format Guide", FORMAT_DOC_URL);
    this.externalItem(".rcam JSON Schema", SCHEMA_URL);
  }

  private item(text: string, onClick: () => void): void {
    const div = document.createElement("div");
    div.className = "fmenu-item";
    const label = document.createElement("span");
    label.textContent = text;
    div.appendChild(label);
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
