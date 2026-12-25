import { appCommand, primaryBinding } from "../shell/appCommands";
import { captionLong } from "../shell/commands";
import type { RecentEntry } from "../io/fileio";
import { getRecents } from "../io/fileio";
import type { ExampleEntry } from "../io/examples";
import { getExamples } from "../io/examples";

import { placeAt, placeUnder } from "./overlayPlacement";
import { t } from "../i18n";
import { shouldOfferDesktopApp } from "../io/desktopDownload";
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
  onOpenInDesktop: () => void;
  onOpenRecent: (entry: RecentEntry) => void;
  onOpenExample: (entry: ExampleEntry) => void;
  onImportSvg: () => void;
  onImportDxf: () => void;
  onImportImage: () => void;
  onImportStl: () => void;
  onExportSvg: () => void;
  onExportDxf: () => void;
  onExportStl: () => void;
  onSaveSetup: () => void;
  onLoadSetup: () => void;
}

/** One row of a flyout: its label, and what a click on it does. */
interface FlyoutEntry {
  label: string;
  /** Plain-language hover text, for rows whose name alone does not say what they do. */
  tip?: string;
  onClick: () => void;
}

export class FileMenu {
  private btn: HTMLButtonElement;
  private dropdown: HTMLElement;
  private isOpen = false;
  /** The open submenu's flyout. Body-level, like the dropdown; at most one. */
  private flyout: HTMLElement | null = null;

  constructor(
    host: HTMLElement,
    private cb: FileMenuCallbacks,
  ) {
    this.btn = document.createElement("button");
    this.btn.className = "btn";
    this.btn.textContent = t("menu.file");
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
    this.closeFlyout();
    this.dropdown.style.display = "none";
    this.isOpen = false;
    this.btn.classList.remove("active");
  }

  relabel(): void {
    this.btn.textContent = t("menu.file");
  }

  private buildItems(): void {
    this.closeFlyout();
    this.dropdown.innerHTML = "";
    this.item(t("menu.newProject"), chordCaption("file-new"), () => {
      this.close();
      this.cb.onNew();
    });
    this.item(t("menu.startScreen"), "", () => {
      this.close();
      this.cb.onStartScreen();
    }).title = t("menu.startScreenTip");
    this.sep();
    this.item(t("menu.open"), chordCaption("file-open"), () => {
      this.close();
      this.cb.onOpen();
    });
    // Sits with Open, not under a Review/Tools heading: it takes a second FILE,
    // and the file verbs are what people scan for when they have two of them.
    this.item(t("menu.compareWith"), "", () => {
      this.close();
      this.cb.onCompare();
    }).title = t("menu.compareWithTip");
    // No ellipsis: after the first save this writes straight through to the open
    // file, and a row ending in `…` promises a dialog it will not show.
    this.item(t("menu.save"), chordCaption("file-save"), () => {
      this.close();
      this.cb.onSave();
    });
    this.item(t("menu.saveAs"), chordCaption("file-save-as"), () => {
      this.close();
      this.cb.onSaveAs();
    });
    this.item(t("menu.copyClipboard"), "", () => {
      this.close();
      this.cb.onCopyFile();
    }).title = t("menu.copyClipboardTip");
    this.item(t("menu.copyShareLink"), "", () => {
      this.close();
      this.cb.onShareLink();
    }).title = t("menu.copyShareLinkTip");
    this.item(t("menu.saveToHub"), "", () => {
      this.close();
      this.cb.onSaveToHub();
    }).title = t("menu.saveToHubTip");
    if (shouldOfferDesktopApp()) {
      this.item(t("menu.openInDesktop"), "", () => {
        this.close();
        this.cb.onOpenInDesktop();
      }).title = t("menu.openInDesktopTip");
    }
    this.sep();
    this.submenuRow(t("menu.import"), [
      { label: t("menu.importSvg"), onClick: () => this.cb.onImportSvg() },
      { label: t("menu.importDxf"), onClick: () => this.cb.onImportDxf() },
      {
        label: t("menu.importImage"),
        tip: t("menu.importImageTip"),
        onClick: () => this.cb.onImportImage(),
      },
      // Import 3D Model (STL)…
      { label: t("menu.importStl"), onClick: () => this.cb.onImportStl() },
    ]);
    this.submenuRow(t("menu.export"), [
      { label: t("menu.exportSvg"), onClick: () => this.cb.onExportSvg() },
      { label: t("menu.exportDxf"), onClick: () => this.cb.onExportDxf() },
      {
        label: t("menu.exportStl"),
        tip: t("menu.exportStlTip"),
        onClick: () => this.cb.onExportStl(),
      },
    ]);
    this.submenuRow(t("menu.mySetup"), [
      { label: t("menu.saveSetup"), tip: t("menu.saveSetupTip"), onClick: () => this.cb.onSaveSetup() },
      { label: t("menu.loadSetup"), tip: t("menu.loadSetupTip"), onClick: () => this.cb.onLoadSetup() },
    ]);

    const examples = getExamples();
    if (examples.length) {
      this.sep();
      this.submenuRow(
        t("menu.examples"),
        examples.map((entry) => ({
          label: entry.name,
          onClick: () => this.cb.onOpenExample(entry),
        })),
      );
    }

    const recents = getRecents();
    if (recents.length) {
      this.sep();
      this.sectionLabel(t("menu.recentFiles"));
      for (const entry of recents) {
        this.item(entry.name, "", () => {
          this.close();
          this.cb.onOpenRecent(entry);
        });
      }
    }
  }

  /**
   * A row that opens a flyout of further rows beside the menu, rather than listing
   * them inline. It opens on hover, as the submenus in the right-click menu do, and
   * on click for touch screens. A flyout's click closes the whole menu first.
   */
  private submenuRow(label: string, entries: FlyoutEntry[]): void {
    const row = this.item(label, "", () => this.openFlyout(row, entries));
    const arrow = document.createElement("span");
    arrow.className = "fmenu-arrow";
    arrow.textContent = "›";
    row.appendChild(arrow);
    row.addEventListener("pointerenter", () => this.openFlyout(row, entries));
  }

  private openFlyout(row: HTMLElement, entries: FlyoutEntry[]): void {
    if (this.flyout) return;
    const flyout = document.createElement("div");
    flyout.className = "fmenu-dropdown fmenu-flyout";
    // A click inside the flyout is not a click outside the menu, as in the dropdown.
    flyout.addEventListener("click", (e) => e.stopPropagation());
    for (const entry of entries) {
      const row = this.menuRow(entry.label, "", () => {
        this.close();
        entry.onClick();
      });
      if (entry.tip) row.title = entry.tip;
      flyout.appendChild(row);
    }
    document.body.appendChild(flyout);
    this.flyout = flyout;
    row.classList.add("fmenu-item--open");

    // Measure from the origin, as the right-click submenus do: an unplaced fixed
    // element is laid out where it would sit in the page, which skews its width.
    flyout.style.left = "0px";
    flyout.style.top = "0px";
    flyout.style.display = "block";
    const r = row.getBoundingClientRect();
    const width = flyout.getBoundingClientRect().width;
    // Beside the menu, flipped to its left when the window has no room on the right.
    let x = r.right - 2;
    if (x + width > window.innerWidth - 4) x = Math.max(4, r.left - width + 2);
    placeAt(flyout, x, r.top - 4);
  }

  private closeFlyout(): void {
    this.flyout?.remove();
    this.flyout = null;
    this.dropdown.querySelector(".fmenu-item--open")?.classList.remove("fmenu-item--open");
  }

  private menuRow(text: string, shortcut: string, onClick: () => void): HTMLElement {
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
    return div;
  }

  private item(text: string, shortcut: string, onClick: () => void): HTMLElement {
    const div = this.menuRow(text, shortcut, onClick);
    // Hovering any row of this menu shuts an open flyout. A submenu row reopens its
    // own straight after (see submenuRow), so it is never left shut under the pointer.
    div.addEventListener("pointerenter", () => this.closeFlyout());
    this.dropdown.appendChild(div);
    return div;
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
