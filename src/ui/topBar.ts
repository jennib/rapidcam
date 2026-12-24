import { controllerShortName } from "../cam/postprocessors/controllers";
import { getPostFor, POST_CHANGE_EVENT } from "../core/prefs";
import type { CADDocument } from "../model/document";
import type { CommandContext } from "../shell/commands";
import { ICONS } from "../tools/icons";
import { FileMenu, type FileMenuCallbacks } from "./fileMenu";
import { EditMenu } from "./editMenu";
import { InsertMenu, type InsertMenuCallbacks } from "./insertMenu";
import { PluginsMenu, type PluginsMenuCallbacks } from "./pluginsMenu";
import { ViewMenu, type ViewMenuCallbacks } from "./viewMenu";
import { HelpMenu } from "./helpMenu";
import { LanguageMenu } from "./languageMenu";
import {
  createDesktopAppButton,
  keepDesktopAppButtonFitting,
  relabelDesktopAppButton,
} from "./desktopAppButton";
import { createHubPill, relabelHubPill } from "./hubPill";
import { onLocaleChange, t } from "../i18n";
import { withMod } from "../shell/platformKeys";

export interface TopBarCallbacks {
  onUndo: () => void;
  onRedo: () => void;
  canUndo: () => boolean;
  canRedo: () => boolean;
  getProjectName: () => string;
  isDirty: () => boolean;
  onSettings: () => void;
  onAiAssistant: () => void;
  file: FileMenuCallbacks;
  /** The Edit menu renders the shared command table against this. */
  edit: CommandContext;
  insert: InsertMenuCallbacks;
  plugins: PluginsMenuCallbacks;
  view: ViewMenuCallbacks;
}

export class TopBar {
  private fileMenu!: FileMenu;
  private editMenu!: EditMenu;
  private insertMenu!: InsertMenu;
  private pluginsMenu!: PluginsMenu;
  private viewMenu!: ViewMenu;
  private settingsBtn!: HTMLButtonElement;
  private aiBtn!: HTMLButtonElement;
  private helpMenu!: HelpMenu;
  private undoBtn!: HTMLButtonElement;
  private redoBtn!: HTMLButtonElement;
  private nameEl!: HTMLElement;
  private hubLink!: HTMLAnchorElement;
  /** Absent inside the desktop app. */
  private desktopApp: HTMLAnchorElement | null = null;
  private fullscreenBtn!: HTMLButtonElement;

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
    brand.innerHTML = '<img src="/rapidcam-logo.svg" height="32" alt="RapidCAM">';
    this.host.appendChild(brand);

    this.fileMenu = new FileMenu(this.host, this.cb.file);
    this.editMenu = new EditMenu(this.host, this.cb.edit);
    this.insertMenu = new InsertMenu(this.host, this.cb.insert);
    this.pluginsMenu = new PluginsMenu(this.host, this.cb.plugins);
    this.viewMenu = new ViewMenu(this.host, this.cb.view);

    // Machine configuration (post-processor, tool changer, coolant capability,
    // custom program G-code) — the single home, kept out of the per-project
    // settings panel. Sits before Help, which stays last by convention.
    // It names the controller ("Machine · GRBL"), the way a slicer keeps the chosen
    // printer on screen: a setting nobody can see is a setting nobody checks.
    this.settingsBtn = button(t("topbar.machine"), () => this.cb.onSettings());
    this.settingsBtn.title = t("menu.settingsTitle");
    this.host.appendChild(this.settingsBtn);
    window.addEventListener(POST_CHANGE_EVENT, () => this.renderMachine());

    // A top-level button rather than a File item: it opens a copy/paste loop with
    // an outside chat, not a file action, and it is the one thing a user reaches
    // for after making a design.
    this.aiBtn = button(t("topbar.aiAssistant"), () => this.cb.onAiAssistant());
    this.host.appendChild(this.aiBtn);

    this.helpMenu = new HelpMenu(this.host);

    const sep = el("div", "topbar-sep");
    this.host.appendChild(sep);

    // Undo/redo sit to the right of the Help menu.
    this.undoBtn = button("", () => this.cb.onUndo());
    this.undoBtn.innerHTML = ICONS.undo;
    this.undoBtn.title = `${t("common.undo")} (${withMod("Mod+Z")})`;
    this.undoBtn.setAttribute("aria-label", t("common.undo"));

    this.redoBtn = button("", () => this.cb.onRedo());
    this.redoBtn.innerHTML = ICONS.redo;
    this.redoBtn.title = `${t("common.redo")} (${withMod("Mod+Y / Mod+Shift+Z")})`;
    this.redoBtn.setAttribute("aria-label", t("common.redo"));

    this.host.appendChild(this.undoBtn);
    this.host.appendChild(this.redoBtn);

    // Project name + dirty marker directly beside undo/redo.
    this.nameEl = el("div", "topbar-filename");
    this.host.appendChild(this.nameEl);

    const spacer = el("div", "topbar-spacer");
    this.host.appendChild(spacer);

    this.desktopApp = createDesktopAppButton();
    if (this.desktopApp) this.host.appendChild(this.desktopApp);

    this.hubLink = createHubPill();
    this.host.appendChild(this.hubLink);

    new LanguageMenu(this.host);

    this.fullscreenBtn = button("", () => {
      if (!document.fullscreenElement) {
        document.documentElement.requestFullscreen().catch(() => {});
      } else {
        if (document.exitFullscreen) {
          document.exitFullscreen().catch(() => {});
        }
      }
    });
    this.fullscreenBtn.innerHTML = ICONS.fullscreen;
    this.fullscreenBtn.title = t("common.fullscreen");
    this.fullscreenBtn.setAttribute("aria-label", t("common.fullscreen"));

    const updateFullscreenState = () => {
      const isFull = !!document.fullscreenElement;
      this.fullscreenBtn.innerHTML = isFull ? ICONS.exitFullscreen : ICONS.fullscreen;
      this.fullscreenBtn.title = isFull ? t("common.exitFullscreen") : t("common.fullscreen");
      this.fullscreenBtn.setAttribute("aria-label", this.fullscreenBtn.title);
    };

    document.addEventListener("fullscreenchange", updateFullscreenState);
    this.host.appendChild(this.fullscreenBtn);
    if (this.desktopApp) keepDesktopAppButtonFitting(this.host, this.desktopApp);

    onLocaleChange(() => this.relabel());
  }

  private relabel(): void {
    this.fileMenu.relabel();
    this.editMenu.relabel();
    this.insertMenu.relabel();
    this.pluginsMenu.relabel();
    this.viewMenu.relabel();
    this.renderMachine();
    this.settingsBtn.title = t("menu.settingsTitle");
    this.aiBtn.textContent = t("topbar.aiAssistant");
    this.helpMenu.relabel();
    this.undoBtn.title = `${t("common.undo")} (${withMod("Mod+Z")})`;
    this.undoBtn.setAttribute("aria-label", t("common.undo"));
    this.redoBtn.title = `${t("common.redo")} (${withMod("Mod+Y / Mod+Shift+Z")})`;
    this.redoBtn.setAttribute("aria-label", t("common.redo"));
    if (this.desktopApp) relabelDesktopAppButton(this.desktopApp);
    relabelHubPill(this.hubLink);
    const isFull = !!document.fullscreenElement;
    this.fullscreenBtn.title = isFull ? t("common.exitFullscreen") : t("common.fullscreen");
    this.fullscreenBtn.setAttribute("aria-label", this.fullscreenBtn.title);
    this.renderName();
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
    this.renderMachine();
  }

  /**
   * "Machine · GRBL": the controller this document's programs are written for. Mill
   * and laser keep separate controllers, so it follows the document's machine type; a
   * tufting gun has none and reads plain "Machine".
   */
  private renderMachine(): void {
    const head = this.doc.isTufting ? null : this.doc.isLaser ? "laser" : "mill";
    // A narrow window wraps the button: keep the dot on the first line ("Machine ·" /
    // "GRBL"), not leading the second.
    const text = head
      ? t("machineSetup.topbar", { controller: controllerShortName(getPostFor(head)) }).replace(
          " ·",
          " ·",
        )
      : t("topbar.machine");
    // Called on every document change, drags included: only touch the DOM on a change.
    if (this.settingsBtn.textContent !== text) this.settingsBtn.textContent = text;
  }

  /** Reflect the project name and its dirty marker in the chrome readout. */
  private renderName(): void {
    const name = this.cb.getProjectName() || t("topbar.untitled");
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
