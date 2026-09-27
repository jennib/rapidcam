import type { CADDocument } from "../model/document";
import type { CommandContext } from "../shell/commands";
import { ICONS } from "../tools/icons";
import { FileMenu, type FileMenuCallbacks } from "./fileMenu";
import { EditMenu } from "./editMenu";
import { InsertMenu, type InsertMenuCallbacks } from "./insertMenu";
import { ViewMenu, type ViewMenuCallbacks } from "./viewMenu";
import { HelpMenu } from "./helpMenu";
import { LanguageMenu } from "./languageMenu";
import { hubOrigin } from "../io/rcamhub";
import { onLocaleChange, t } from "../i18n";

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
  private fileMenu!: FileMenu;
  private editMenu!: EditMenu;
  private insertMenu!: InsertMenu;
  private viewMenu!: ViewMenu;
  private settingsBtn!: HTMLButtonElement;
  private helpMenu!: HelpMenu;
  private undoBtn!: HTMLButtonElement;
  private redoBtn!: HTMLButtonElement;
  private nameEl!: HTMLElement;
  private hubLink!: HTMLAnchorElement;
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
    this.viewMenu = new ViewMenu(this.host, this.cb.view);

    // Machine configuration (post-processor, tool changer, coolant capability,
    // custom program G-code) — the single home, kept out of the per-project
    // settings panel. Sits before Help, which stays last by convention.
    this.settingsBtn = button(t("common.settings"), () => this.cb.onSettings());
    this.settingsBtn.title = t("menu.settingsTitle");
    this.host.appendChild(this.settingsBtn);

    this.helpMenu = new HelpMenu(this.host);

    const sep = el("div", "topbar-sep");
    this.host.appendChild(sep);

    // Undo/redo sit to the right of the Help menu.
    this.undoBtn = button("", () => this.cb.onUndo());
    this.undoBtn.innerHTML = ICONS.undo;
    this.undoBtn.title = `${t("common.undo")} (Ctrl+Z)`;
    this.undoBtn.setAttribute("aria-label", t("common.undo"));

    this.redoBtn = button("", () => this.cb.onRedo());
    this.redoBtn.innerHTML = ICONS.redo;
    this.redoBtn.title = `${t("common.redo")} (Ctrl+Y / Ctrl+Shift+Z)`;
    this.redoBtn.setAttribute("aria-label", t("common.redo"));

    this.host.appendChild(this.undoBtn);
    this.host.appendChild(this.redoBtn);

    // Project name + dirty marker directly beside undo/redo.
    this.nameEl = el("div", "topbar-filename");
    this.host.appendChild(this.nameEl);

    const spacer = el("div", "topbar-spacer");
    this.host.appendChild(spacer);

    this.hubLink = document.createElement("a");
    this.hubLink.className = "hub-link";
    this.hubLink.href = hubOrigin();
    this.hubLink.target = "_blank";
    this.hubLink.rel = "noopener";
    this.hubLink.innerHTML = `${HUB_MARK}<span class="hub-link-word">rcam<span class="hub-link-hub">hub</span></span><span class="hub-link-arrow" aria-hidden="true">↗</span>`;
    this.hubLink.title = t("topbar.rcamhubTooltip");
    this.hubLink.setAttribute("aria-label", t("topbar.rcamhubAria"));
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

    onLocaleChange(() => this.relabel());
  }

  private relabel(): void {
    this.fileMenu.relabel();
    this.editMenu.relabel();
    this.insertMenu.relabel();
    this.viewMenu.relabel();
    this.settingsBtn.textContent = t("common.settings");
    this.settingsBtn.title = t("menu.settingsTitle");
    this.helpMenu.relabel();
    this.undoBtn.title = `${t("common.undo")} (Ctrl+Z)`;
    this.undoBtn.setAttribute("aria-label", t("common.undo"));
    this.redoBtn.title = `${t("common.redo")} (Ctrl+Y / Ctrl+Shift+Z)`;
    this.redoBtn.setAttribute("aria-label", t("common.redo"));
    this.hubLink.title = t("topbar.rcamhubTooltip");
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
  }

  /** Reflect the project name and its dirty marker in the chrome readout. */
  private renderName(): void {
    const name = this.cb.getProjectName() || t("topbar.untitled");
    this.nameEl.textContent = this.cb.isDirty() ? `● ${name}` : name;
    this.nameEl.title = name;
  }
}

// --- small DOM helpers -------------------------------------------------------
/**
 * rcamhub's logo, copied from that project's `app/icon.svg` — the same drawing
 * its own header renders.
 *
 * `currentColor` on the outer ring and the ticks, exactly as the site's `Mark`
 * does, so the pill colours them; the inner ring keeps a blue of its own. The
 * hub's file hard-codes `#0284C7` there, which is the right blue against its
 * near-black page and too dark against this toolbar's metal, so the stylesheet
 * paints it `--accent` — the app's own blue, which is what that ring means on
 * the site. Through a CLASS, not `stroke="var(--accent)"`: a `var()` inside a
 * presentation attribute is not something every engine resolves.
 *
 * The two stroke weights are heavier than the source file's 3.5 and 2.5.
 * The hub draws this at 28px and can afford them; at the 20px this pill
 * gives it, 2.5 units is 0.78 of a pixel and the inner ring antialiases to
 * a smudge — measured, not guessed. They move together, so the drawing
 * keeps its proportions.
 */
const HUB_MARK = `<svg class="hub-link-mark" viewBox="0 0 64 64" fill="none" aria-hidden="true">
  <circle cx="32" cy="32" r="23" stroke="currentColor" stroke-width="4.5" />
  <circle class="hub-mark-inner" cx="32" cy="32" r="14" stroke-width="3.5" />
  <line x1="5" y1="32" x2="16" y2="32" stroke="currentColor" stroke-width="4.5" stroke-linecap="round" />
  <line x1="48" y1="32" x2="59" y2="32" stroke="currentColor" stroke-width="4.5" stroke-linecap="round" />
  <line x1="32" y1="5" x2="32" y2="16" stroke="currentColor" stroke-width="4.5" stroke-linecap="round" />
  <line x1="32" y1="48" x2="32" y2="59" stroke="currentColor" stroke-width="4.5" stroke-linecap="round" />
  <line class="hub-mark-inner" x1="28" y1="32" x2="36" y2="32" stroke-width="3.5" stroke-linecap="round" />
  <line class="hub-mark-inner" x1="32" y1="28" x2="32" y2="36" stroke-width="3.5" stroke-linecap="round" />
</svg>`;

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
