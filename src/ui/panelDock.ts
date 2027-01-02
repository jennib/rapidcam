/**
 * Where the side panels sit, and how wide the side columns are.
 *
 * Each panel is in one of three places: its own tab in the right-hand column (where
 * it starts), a column on the left beside the design tree, or floating over the
 * drawing. The button in its title offers all three, and its title drags: out of a
 * column it floats, onto a column it docks. A panel out of the right-hand column
 * shows whichever tab is open. A tab with no panels left is hidden, and so is the
 * whole column once both are.
 *
 * The panels themselves know nothing of this. Their host element is MOVED, never
 * rebuilt, so listeners, scroll and open sections come along.
 *
 * Remembered per browser in `StorageKeys.panelLayout`. Positions are clamped when
 * applied, not when stored: a panel put away on a big screen comes back there after
 * a spell on a small one.
 */

import { StorageKeys } from "../core/storageKeys";
import { onLocaleChange, t } from "../i18n";
import { ContextMenu } from "./contextMenu";
import { KEEP_VISIBLE } from "./dialogDrag";
import { uiScaleFactor } from "./overlayPlacement";

export type PanelPlace = "right" | "left" | "float";

/** Top to bottom, the order they keep in a column. */
export const DOCK_PANELS = ["propertiesbar", "variablesbar", "layersbar", "settingsbar", "cambar"] as const;
export type DockPanel = (typeof DOCK_PANELS)[number];

export type DockTab = "draw" | "cam";
/** The tab each panel belongs to while it is in the right-hand column. */
const HOME: Record<DockPanel, DockTab> = {
  propertiesbar: "draw",
  variablesbar: "draw",
  layersbar: "draw",
  settingsbar: "cam",
  cambar: "cam",
};

/** A column never gets narrower than the width its rows are laid out for. */
export const MIN_COLUMN = 250;
export const MAX_COLUMN = 700;
const MIN_FLOAT_HEIGHT = 90;
/** A floating panel ends at the window's edge, and scrolls inside, down to this height. */
const KEEP_HEIGHT = 260;
/** How far a title must move before it is a drag and not a click. */
const DRAG_START = 6;
/** Dropping within this many pixels of the drawing's edge docks there. */
const EDGE = 24;

interface PanelState {
  place: PanelPlace;
  /** Floating only, in the panel's own (unzoomed) pixels. */
  left?: number;
  top?: number;
  width?: number;
  height?: number;
}

export interface PanelLayout {
  rightWidth: number;
  leftWidth: number;
  panels: Record<DockPanel, PanelState>;
}

const num = (v: unknown): number | undefined =>
  typeof v === "number" && Number.isFinite(v) ? v : undefined;

const columnWidth = (v: unknown): number =>
  Math.min(MAX_COLUMN, Math.max(MIN_COLUMN, Math.round(num(v) ?? MIN_COLUMN)));

/** Read a stored layout. Anything unusable reads as its default. */
export function parsePanelLayout(raw: string | null): PanelLayout {
  let v: { rightWidth?: unknown; leftWidth?: unknown; panels?: Record<string, unknown> } | null = null;
  try {
    v = JSON.parse(raw ?? "null");
  } catch {
    // A damaged entry is no entry.
  }
  const panel = (id: DockPanel): PanelState => {
    const p = v?.panels?.[id] as Record<string, unknown> | null | undefined;
    const place = p?.place === "left" || p?.place === "float" ? p.place : "right";
    return {
      place,
      left: num(p?.left),
      top: num(p?.top),
      width: num(p?.width),
      height: num(p?.height),
    };
  };
  return {
    rightWidth: columnWidth(v?.rightWidth),
    leftWidth: columnWidth(v?.leftWidth),
    panels: Object.fromEntries(DOCK_PANELS.map((id) => [id, panel(id)])) as Record<DockPanel, PanelState>,
  };
}

function readLayout(): PanelLayout {
  try {
    return parsePanelLayout(localStorage.getItem(StorageKeys.panelLayout));
  } catch {
    return parsePanelLayout(null);
  }
}

export interface PanelDockDom {
  rightPanel: HTMLElement;
  /** The tabs of {@link rightPanel}: the button, and what it shows. */
  tabs: Record<DockTab, { button: HTMLElement; content: HTMLElement }>;
  leftDock: HTMLElement;
  leftColumn: HTMLElement;
  floatLayer: HTMLElement;
  /** The drawing and 3D view, whose left edge a panel can be dropped on. */
  mainArea: HTMLElement;
  panels: Record<DockPanel, HTMLElement>;
}

export class PanelDock {
  private layout = readLayout();
  private menu = new ContextMenu();
  private buttons = new Map<DockPanel, { move: HTMLButtonElement; back: HTMLButtonElement }>();

  /** A panel is somewhere else now. */
  onPlaced: ((id: DockPanel) => void) | null = null;

  constructor(private readonly dom: PanelDockDom) {
    this.addWidthHandle(dom.rightPanel, "rightWidth", -1);
    this.addWidthHandle(dom.leftDock, "leftWidth", 1);
    for (const id of DOCK_PANELS) this.addHeaderControls(id);
    this.relabel();
    onLocaleChange(() => this.relabel());
    this.applyWidths();
    for (const id of DOCK_PANELS) this.place(id);
    this.updateTabs();
    window.addEventListener("resize", () => {
      for (const id of DOCK_PANELS) this.keepOnScreen(id);
    });
  }

  placeOf(id: DockPanel): PanelPlace {
    return this.layout.panels[id].place;
  }

  /** Bring a panel's tab forward. One that is not in the column on the right is in view already. */
  show(id: DockPanel): void {
    this.updateTabs(id);
  }

  /** Put a panel somewhere and remember it. `show`: bring its tab forward. */
  move(id: DockPanel, to: PanelPlace, show = true): void {
    const state = this.layout.panels[id];
    if (to === "float" && state.left === undefined) {
      // First time: over the drawing, by the edge of the column it came from.
      const z = uiScaleFactor();
      const area = this.dom.mainArea.getBoundingClientRect();
      const step = DOCK_PANELS.indexOf(id) * 30;
      state.left = Math.max(area.left / z + 12, area.right / z - MIN_COLUMN - 24 - step);
      state.top = area.top / z + 48 + step;
    }
    state.place = to;
    this.place(id);
    this.updateTabs(show ? id : undefined);
    this.save();
  }

  // ---- columns -----------------------------------------------------------------

  private applyWidths(): void {
    // The stylesheet caps both at a share of the window, so neither can cover the drawing.
    this.dom.rightPanel.style.width = `${this.layout.rightWidth}px`;
    this.dom.leftDock.style.width = `${this.layout.leftWidth}px`;
  }

  private addWidthHandle(column: HTMLElement, key: "rightWidth" | "leftWidth", sign: 1 | -1): void {
    const handle = document.createElement("div");
    handle.className = "dock-width-handle";
    handle.tabIndex = 0;
    handle.setAttribute("role", "separator");
    handle.setAttribute("aria-orientation", "vertical");
    column.appendChild(handle);

    const set = (w: number) => {
      this.layout[key] = columnWidth(w);
      this.applyWidths();
    };
    handle.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      const z = uiScaleFactor();
      const startX = e.clientX;
      // The width on screen, which the window may be holding below the stored one.
      const start = column.getBoundingClientRect().width / z;
      column.classList.add("resizing");
      document.body.classList.add("dock-resizing");
      this.track(
        (ev) => set(start + (sign * (ev.clientX - startX)) / z),
        () => {
          column.classList.remove("resizing");
          document.body.classList.remove("dock-resizing");
          this.save();
        },
      );
    });
    handle.addEventListener("dblclick", () => {
      set(MIN_COLUMN);
      this.save();
    });
    handle.addEventListener("keydown", (e) => {
      const dir = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
      if (!dir) return;
      // The arrows also nudge the selected shape.
      e.preventDefault();
      e.stopPropagation();
      set(this.layout[key] + dir * sign * 20);
      this.save();
    });
  }

  // ---- panels ------------------------------------------------------------------

  private header(id: DockPanel): HTMLElement {
    return this.dom.panels[id].firstElementChild as HTMLElement;
  }

  private addHeaderControls(id: DockPanel): void {
    const header = this.header(id);
    const make = (cls: string, icon: string) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = `dock-btn ${cls}`;
      b.innerHTML = `<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true">${icon}</svg>`;
      header.insertBefore(b, header.lastElementChild);
      return b;
    };
    const back = make("dock-back", '<path d="M13.5 2.5v11M2.5 8h8M7.5 5l3 3-3 3"/>');
    const move = make("dock-move", '<path d="M2.5 5.5h8v8h-8zM5.5 5.5v-3h8v8h-3"/>');
    this.buttons.set(id, { move, back });

    back.addEventListener("click", () => this.move(id, "right"));
    move.addEventListener("click", () => {
      const r = move.getBoundingClientRect();
      const now = this.placeOf(id);
      const item = (to: PanelPlace, label: string) => ({
        label,
        enabled: to !== now,
        onClick: () => this.move(id, to),
      });
      this.menu.show(r.left, r.bottom + 4, [
        item("right", t("panels.dockRight")),
        item("left", t("panels.dockLeft")),
        item("float", t("panels.dockFloat")),
      ]);
    });
    header.classList.add("dock-header");
    header.addEventListener("pointerdown", (e) => this.startDrag(id, e));
    const grip = document.createElement("div");
    grip.className = "dock-grip";
    grip.addEventListener("pointerdown", (e) => this.startResize(id, e));
    this.dom.panels[id].appendChild(grip);
  }

  private relabel(): void {
    for (const { move, back } of this.buttons.values()) {
      move.title = t("panels.dockMove");
      move.setAttribute("aria-label", t("panels.dockMove"));
      back.title = t("panels.dockBack");
      back.setAttribute("aria-label", t("panels.dockBack"));
    }
    for (const el of [this.dom.rightPanel, this.dom.leftDock]) {
      const handle = el.querySelector<HTMLElement>(":scope > .dock-width-handle");
      if (!handle) continue;
      handle.title = t("panels.dockWidth");
      handle.setAttribute("aria-label", t("panels.dockWidth"));
    }
  }

  /** Put the element where the layout says it is. */
  private place(id: DockPanel): void {
    const el = this.dom.panels[id];
    const state = this.layout.panels[id];
    const parent = {
      right: this.dom.tabs[HOME[id]].content,
      left: this.dom.leftColumn,
      float: this.dom.floatLayer,
    }[state.place];
    if (el.parentElement !== parent) {
      const later = DOCK_PANELS.slice(DOCK_PANELS.indexOf(id) + 1)
        .map((p) => this.dom.panels[p])
        .find((p) => p.parentElement === parent);
      parent.insertBefore(el, later ?? null);
    }
    const floating = state.place === "float";
    el.classList.toggle("floating-panel", floating);
    el.style.width = floating ? `${Math.max(MIN_COLUMN, state.width ?? MIN_COLUMN)}px` : "";
    el.style.height = floating && state.height ? `${state.height}px` : "";
    if (floating) this.keepOnScreen(id);
    else {
      el.style.left = "";
      el.style.top = "";
    }
    const back = this.buttons.get(id)?.back;
    if (back) back.hidden = state.place === "right";
    this.dom.leftDock.classList.toggle("in-use", this.dom.leftColumn.childElementCount > 0);
    this.onPlaced?.(id);
  }

  /**
   * Hide a tab with no panels left, and the column when both are. All that would remain
   * is the stock size on Design, which Project Settings has too. A panel just `moved` to
   * the column brings its tab forward, or it would vanish behind the other one. Tabs are
   * switched by clicking them, so one place does it (main.ts).
   */
  private updateTabs(moved?: DockPanel): void {
    const { tabs, rightPanel } = this.dom;
    const empty = (tab: DockTab) =>
      DOCK_PANELS.every((id) => HOME[id] !== tab || this.placeOf(id) !== "right");
    for (const tab of ["draw", "cam"] as const) tabs[tab].button.hidden = empty(tab);
    rightPanel.classList.toggle("unused", empty("draw") && empty("cam"));
    if (moved && this.placeOf(moved) === "right") {
      tabs[HOME[moved]].button.click();
      return;
    }
    const open: DockTab = tabs.cam.button.classList.contains("active") ? "cam" : "draw";
    const other: DockTab = open === "cam" ? "draw" : "cam";
    if (empty(open) && !empty(other)) tabs[other].button.click();
  }

  /** Apply a floating panel's position, with enough of its title inside the window to grab. */
  private keepOnScreen(id: DockPanel): void {
    const state = this.layout.panels[id];
    if (state.place !== "float") return;
    const el = this.dom.panels[id];
    const z = uiScaleFactor();
    const w = el.getBoundingClientRect().width / z;
    const maxLeft = window.innerWidth / z - KEEP_VISIBLE;
    const maxTop = window.innerHeight / z - KEEP_VISIBLE;
    const top = Math.min(Math.max(state.top ?? 0, 0), maxTop);
    el.style.left = `${Math.min(Math.max(state.left ?? 0, KEEP_VISIBLE - w), maxLeft)}px`;
    el.style.top = `${top}px`;
    // Its buttons are at the bottom: Generate, or Apply. The stylesheet has the other limit.
    el.style.setProperty("--room", `${Math.max(KEEP_HEIGHT, window.innerHeight / z - top - 8)}px`);
  }

  /** The corner of a floating panel. Not CSS `resize`: Firefox jumps with it under `zoom`. */
  private startResize(id: DockPanel, e: PointerEvent): void {
    if (e.button !== 0) return;
    e.preventDefault();
    const el = this.dom.panels[id];
    const state = this.layout.panels[id];
    const z = uiScaleFactor();
    const rect = el.getBoundingClientRect();
    this.track(
      (ev) => {
        // The stylesheet holds both between a usable size and a share of the window.
        state.width = Math.max(MIN_COLUMN, (rect.width + ev.clientX - e.clientX) / z);
        state.height = Math.max(MIN_FLOAT_HEIGHT, (rect.height + ev.clientY - e.clientY) / z);
        el.style.width = `${state.width}px`;
        el.style.height = `${state.height}px`;
      },
      () => this.save(),
    );
  }

  // ---- dragging by the title -----------------------------------------------------

  private startDrag(id: DockPanel, e: PointerEvent): void {
    if (e.button !== 0) return;
    if ((e.target as HTMLElement).closest("button, input, select, textarea")) return;
    // Not preventDefault: a press here must still commit a number being typed.
    const el = this.dom.panels[id];
    const state = this.layout.panels[id];
    const z = uiScaleFactor();
    const rect = el.getBoundingClientRect();
    const grabX = Math.min(e.clientX - rect.left, (MIN_COLUMN - 80) * z);
    const grabY = e.clientY - rect.top;
    const home = state.place === "float" ? null : (el.parentElement as HTMLElement).getBoundingClientRect();
    let dragging = false;
    let drop: PanelPlace = state.place;

    this.track(
      (ev) => {
        if (!dragging) {
          if (Math.hypot(ev.clientX - e.clientX, ev.clientY - e.clientY) < DRAG_START) return;
          // Inside its own column there is nowhere to go: it lifts off at the edge.
          if (home && ev.clientX >= home.left && ev.clientX <= home.right) return;
          dragging = true;
          document.body.classList.add("dock-dragging");
        }
        state.left = (ev.clientX - grabX) / z;
        state.top = Math.max(0, (ev.clientY - grabY) / z);
        if (state.place !== "float") {
          state.place = "float";
          this.place(id);
        }
        this.keepOnScreen(id);
        drop = this.dropPlace(ev.clientX);
        this.showDrop(drop);
      },
      () => {
        document.body.classList.remove("dock-dragging");
        this.showDrop("float");
        if (!dragging) return;
        state.place = drop;
        this.place(id);
        this.updateTabs(id);
        this.save();
      },
    );
  }

  private dropPlace(x: number): PanelPlace {
    const right = this.dom.rightPanel.getBoundingClientRect().left;
    // With the column gone, the edge it opens at.
    if (x >= Math.min(right, window.innerWidth - EDGE)) return "right";
    if (x <= this.dom.mainArea.getBoundingClientRect().left + EDGE) return "left";
    return "float";
  }

  private showDrop(to: PanelPlace): void {
    const there = !this.dom.rightPanel.classList.contains("unused");
    this.dom.rightPanel.classList.toggle("dock-target", to === "right" && there);
    this.dom.mainArea.classList.toggle("dock-target-right", to === "right" && !there);
    const open = this.dom.leftDock.classList.contains("in-use");
    this.dom.leftDock.classList.toggle("dock-target", to === "left" && open);
    this.dom.mainArea.classList.toggle("dock-target", to === "left" && !open);
  }

  /** Follow the pointer until it is let go, wherever that is. */
  private track(onMove: (e: PointerEvent) => void, onEnd: () => void): void {
    const end = () => {
      document.removeEventListener("pointermove", onMove);
      document.removeEventListener("pointerup", end);
      document.removeEventListener("pointercancel", end);
      onEnd();
    };
    document.addEventListener("pointermove", onMove);
    document.addEventListener("pointerup", end);
    document.addEventListener("pointercancel", end);
  }

  private save(): void {
    try {
      localStorage.setItem(StorageKeys.panelLayout, JSON.stringify(this.layout));
    } catch {
      // Not remembered, but it still applies until the page is closed.
    }
  }
}
