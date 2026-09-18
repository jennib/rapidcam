import { appCommand, primaryBinding } from "../shell/appCommands";
import { captionLong } from "../shell/commands";
import type { RecentEntry } from "../io/fileio";
import { getRecents } from "../io/fileio";
import type { ExampleEntry } from "../io/examples";
import { getExamples } from "../io/examples";

import { placeUnder } from "./overlayPlacement";
export interface FileMenuCallbacks {
  onNew: () => void;
  onStartScreen: () => void;
  onOpen: () => void;
  onCompare: () => void;
  onSave: () => void;
  onSaveAs: () => void;
  onCopyFile: () => void;
  onShareLink: () => void;
  onSaveToHub: () => void;
  onOpenRecent: (entry: RecentEntry) => void;
  onOpenExample: (entry: ExampleEntry) => void;
  onAiAssistant: () => void;
  onImportSvg: () => void;
  onImportDxf: () => void;
  onImportImage: () => void;
  onImportStl: () => void;
  onExportSvg: () => void;
  onExportDxf: () => void;
  onExportStl: () => void;
}

export class FileMenu {
  private btn: HTMLButtonElement;
  private dropdown: HTMLElement;
  private isOpen = false;

  constructor(
    host: HTMLElement,
    private cb: FileMenuCallbacks,
  ) {
    this.btn = document.createElement("button");
    this.btn.className = "btn";
    this.btn.textContent = "File";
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
    this.item("New Project", chordCaption("file-new"), () => {
      this.close();
      this.cb.onNew();
    });
    this.item("Start Screen", "", () => {
      this.close();
      this.cb.onStartScreen();
    });
    this.sep();
    this.item("Open…", chordCaption("file-open"), () => {
      this.close();
      this.cb.onOpen();
    });
    // Sits with Open, not under a Review/Tools heading: it takes a second FILE,
    // and the file verbs are what people scan for when they have two of them.
    this.item("Compare With…", "", () => {
      this.close();
      this.cb.onCompare();
    });
    // No ellipsis: after the first save this writes straight through to the open
    // file, and a row ending in `…` promises a dialog it will not show.
    this.item("Save", chordCaption("file-save"), () => {
      this.close();
      this.cb.onSave();
    });
    this.item("Save As…", chordCaption("file-save-as"), () => {
      this.close();
      this.cb.onSaveAs();
    });
    this.item("Copy File to Clipboard", "", () => {
      this.close();
      this.cb.onCopyFile();
    });
    this.item("Copy Share Link", "", () => {
      this.close();
      this.cb.onShareLink();
    });
    this.item("Save to rcamhub…", "", () => {
      this.close();
      this.cb.onSaveToHub();
    });
    this.sep();
    this.item("AI Assistant…", "", () => {
      this.close();
      this.cb.onAiAssistant();
    });
    this.sep();
    this.item("Import SVG", "", () => {
      this.close();
      this.cb.onImportSvg();
    });
    this.item("Import DXF", "", () => {
      this.close();
      this.cb.onImportDxf();
    });
    this.item("Import Image…", "", () => {
      this.close();
      this.cb.onImportImage();
    });
    this.item("Import 3D Model (STL)…", "", () => {
      this.close();
      this.cb.onImportStl();
    });
    this.item("Export SVG", "", () => {
      this.close();
      this.cb.onExportSvg();
    });
    this.item("Export DXF", "", () => {
      this.close();
      this.cb.onExportDxf();
    });
    this.item("Export 3D Mesh (STL)…", "", () => {
      this.close();
      this.cb.onExportStl();
    });

    const examples = getExamples();
    if (examples.length) {
      this.sep();
      this.sectionLabel("Examples");
      for (const entry of examples) {
        this.item(entry.name, "", () => {
          this.close();
          this.cb.onOpenExample(entry);
        });
      }
    }

    const recents = getRecents();
    if (recents.length) {
      this.sep();
      this.sectionLabel("Recent Files");
      for (const entry of recents) {
        this.item(entry.name, "", () => {
          this.close();
          this.cb.onOpenRecent(entry);
        });
      }
    }
  }

  private item(text: string, shortcut: string, onClick: () => void): void {
    const div = document.createElement("div");
    div.className = "fmenu-item";
    const label = document.createElement("span");
    label.textContent = text;
    div.appendChild(label);
    if (shortcut) {
      const kbd = document.createElement("span");
      kbd.className = "fmenu-kbd";
      kbd.textContent = shortcut;
      div.appendChild(kbd);
    }
    div.addEventListener("click", onClick);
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

/**
 * A menu row's shortcut caption, read from the command table rather than typed.
 *
 * Three of this menu's fifteen items have a chord, and those three were
 * hand-written strings with nothing tying them to the keys the app listens for —
 * the same drift the Edit menu had before its captions were derived.
 *
 * This is a READ of one field, not an adoption of the table as this menu's item
 * set. The other twelve rows have no binding and no enablement; a table has
 * nothing to say about them, which is why there is no "file-menu" surface.
 */
function chordCaption(commandId: string): string {
  return captionLong(primaryBinding(appCommand(commandId)));
}
