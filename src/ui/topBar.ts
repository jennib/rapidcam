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
    brand.innerHTML = '<img src="/rapidcam-logo.svg" height="32" alt="RapidCAM">';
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
    //
    // `.hub-link`, not `.btn`: the stylesheet's button rules are all written
    // `button.btn`, so this anchor matched NONE of them and shipped with the
    // browser's default link paint — blue and underlined — in a toolbar where
    // nothing else is either.
    //
    // It wears rcamhub's own mark and wordmark rather than a label, because it
    // is the one control here that leaves the app for somewhere with a brand
    // of its own. Same reasoning as the site's "Open the app →": you should be
    // able to see where a door goes before you open it.
    const hubLink = document.createElement("a");
    hubLink.className = "hub-link";
    hubLink.href = hubOrigin();
    hubLink.target = "_blank";
    hubLink.rel = "noopener";
    hubLink.innerHTML = `${HUB_MARK}<span class="hub-link-word">rcam<span class="hub-link-hub">hub</span></span><span class="hub-link-arrow" aria-hidden="true">↗</span>`;
    hubLink.title = "Browse and publish designs on rcamhub.com";
    // The arrow is decoration and the mark is aria-hidden, so the name would be
    // the bare wordmark; say the new tab out loud instead of leaving a screen
    // reader to discover it.
    hubLink.setAttribute("aria-label", "rcamhub — opens in a new tab");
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
