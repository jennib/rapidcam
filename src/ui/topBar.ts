import type { CADDocument } from "../model/document";
import type { CommandContext } from "../shell/commands";
import { ICONS } from "../tools/icons";
import { FileMenu, type FileMenuCallbacks } from "./fileMenu";
import { EditMenu } from "./editMenu";
import { InsertMenu, type InsertMenuCallbacks } from "./insertMenu";
import { ViewMenu, type ViewMenuCallbacks } from "./viewMenu";
import { HelpMenu } from "./helpMenu";
import { hubOrigin } from "../io/rcamhub";

export interface TopBarCallbacks {
  onUndo: () => void;
  onRedo: () => void;
  canUndo: () => boolean;
  canRedo: () => boolean;
  getProjectName: () => string;
  isDirty: () => boolean;
  onSettings: () => void;
  file: FileMenuCallbacks;
  /** The Edit menu renders the shared command table against this. */
  edit: CommandContext;
  insert: InsertMenuCallbacks;
  view: ViewMenuCallbacks;
}

export class TopBar {
  private undoBtn!: HTMLButtonElement;
  private redoBtn!: HTMLButtonElement;
  private nameEl!: HTMLElement;

  constructor(
    private host: HTMLElement,
    private doc: CADDocument,
    private cb: TopBarCallbacks,
  ) {
    this.build();
    this.doc.onChange(() => this.refresh());
    this.refresh();
  }

  private build(): void {
    const brand = el("div", "brand");
    brand.innerHTML = '<img src="/rcam-logo.svg" height="32" alt="rcam">';
    this.host.appendChild(brand);

    new FileMenu(this.host, this.cb.file);
    new EditMenu(this.host, this.cb.edit);
    new InsertMenu(this.host, this.cb.insert);
    new ViewMenu(this.host, this.cb.view);

    // Machine configuration (post-processor, tool changer, coolant capability,
    // custom program G-code) — the single home, kept out of the per-project
    // settings panel. Sits before Help, which stays last by convention.
    const settingsBtn = button("Settings", () => this.cb.onSettings());
    settingsBtn.title = "Machine settings: controller, coolant, custom program G-code";
    this.host.appendChild(settingsBtn);

    new HelpMenu(this.host);

    const sep = el("div", "topbar-sep");
    this.host.appendChild(sep);

    // Undo/redo sit to the right of the Help menu.
    this.undoBtn = button("", () => this.cb.onUndo());
    this.undoBtn.innerHTML = ICONS.undo;
    this.undoBtn.title = "Undo (Ctrl+Z)";
    this.undoBtn.setAttribute("aria-label", "Undo");
    this.redoBtn = button("", () => this.cb.onRedo());
    this.redoBtn.innerHTML = ICONS.redo;
    this.redoBtn.title = "Redo (Ctrl+Y / Ctrl+Shift+Z)";
    this.redoBtn.setAttribute("aria-label", "Redo");
    this.host.appendChild(this.undoBtn);
    this.host.appendChild(this.redoBtn);

    // Project name + dirty marker directly beside undo/redo.
    this.nameEl = el("div", "topbar-filename");
    this.host.appendChild(this.nameEl);

    const spacer = el("div", "topbar-spacer");
    this.host.appendChild(spacer);

    // A way to the hub, mirroring the "Open the app →" link rcamhub carries in
    // the other direction. An anchor rather than a button so middle-click and
    // ctrl-click do what people expect of a link, and a new tab so nobody loses
    // an unsaved drawing by following it.
    const hubLink = document.createElement("a");
    hubLink.className = "btn";
    hubLink.href = hubOrigin();
    hubLink.target = "_blank";
    hubLink.rel = "noopener";
    hubLink.textContent = "rcamhub ↗";
    hubLink.title = "Browse and publish designs on rcamhub.com";
    this.host.appendChild(hubLink);

    const fullscreenBtn = button("", () => {
      if (!document.fullscreenElement) {
        document.documentElement.requestFullscreen().catch(() => {});
      } else {
        if (document.exitFullscreen) {
          document.exitFullscreen().catch(() => {});
        }
      }
    });
    fullscreenBtn.innerHTML = ICONS.fullscreen;
    fullscreenBtn.title = "Toggle Fullscreen";
    fullscreenBtn.setAttribute("aria-label", "Toggle Fullscreen");

    const updateFullscreenState = () => {
      const isFull = !!document.fullscreenElement;
      fullscreenBtn.innerHTML = isFull ? ICONS.exitFullscreen : ICONS.fullscreen;
      fullscreenBtn.title = isFull ? "Exit Fullscreen" : "Toggle Fullscreen";
      fullscreenBtn.setAttribute("aria-label", isFull ? "Exit Fullscreen" : "Toggle Fullscreen");
    };

    document.addEventListener("fullscreenchange", updateFullscreenState);
    this.host.appendChild(fullscreenBtn);
  }

  /**
   * Repaint the readouts. Called on every document change, and by the app when
   * the unsaved marker changes without the document doing so — which is what a
   * save is.
   */
  refresh(): void {
    this.undoBtn.disabled = !this.cb.canUndo();
    this.redoBtn.disabled = !this.cb.canRedo();
    this.renderName();
  }

  /** Reflect the project name and its dirty marker in the chrome readout. */
  private renderName(): void {
    const name = this.cb.getProjectName() || "Untitled";
    this.nameEl.textContent = this.cb.isDirty() ? `● ${name}` : name;
    this.nameEl.title = name;
  }
}

// --- small DOM helpers -------------------------------------------------------
function el(tag: string, cls: string): HTMLElement {
  const e = document.createElement(tag);
  e.className = cls;
  return e;
}
function button(text: string, onClick: () => void): HTMLButtonElement {
  const b = document.createElement("button");
  b.className = "btn";
  b.textContent = text;
  b.addEventListener("click", onClick);
  return b;
}
