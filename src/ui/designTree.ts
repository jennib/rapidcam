/**
 * The Design Tree: a hierarchical, live view of everything in the document — parts,
 * layers, feature groups, entities, dimensions and constraints — with per-object
 * visibility, locking and naming. It is also where layers are made and set up
 * (ui/layerRows.ts).
 *
 * It docks like every side panel (ui/panelDock.ts). In the right-hand column, under
 * Properties, its folders start folded: a layer is one line there. On the left or
 * floating they start open.
 *
 * The panel is a *view* of the document, never a second copy of it: every row
 * reads its state from the model on each rebuild, and every control mutates
 * the model and calls `emitChange()`. That keeps it in sync with the canvas
 * for free, including after undo (`CADDocument.restore` emits too).
 *
 * Rebuilds are coalesced onto an animation frame, and skipped entirely while
 * the panel is closed, because `emitChange()` fires on hot paths (a scale drag
 * restores a snapshot per pointer move) and this tree can hold hundreds of
 * rows. A closed panel marks itself dirty and rebuilds when it reopens. What is in
 * a folded folder is not built at all.
 */

import { formatAngle, formatLength, formatLengthWithUnit } from "../core/units";
import { onLocaleChange, t, tPlural } from "../i18n";
import {
  captureBlockTree,
  enterBlockEdit,
  finishBlockEdit,
  renameBlockDefinition,
  saveBlock,
} from "../model/blockLibrary";
import { blockSubtreeEntityIds, childGroupsOf } from "../model/blockTree";
import { nameParts, type PartRow, setPartGrain } from "../cam/parts";
import { copyCutList, partRowName, partRows } from "./cutList";
import { engraveNames, renameEngraved } from "./partLabelsAction";
import { describeDimension } from "./dimensionLabels";
import { constraintLabel } from "./modelLabels";

export interface TreeDragPayload {
  type: "entity" | "group";
  id: string;
}

let activeTreeDrag: TreeDragPayload | null = null;
export function setTreeDragPayload(p: TreeDragPayload | null): void {
  activeTreeDrag = p;
}
export function getTreeDragPayload(): TreeDragPayload | null {
  return activeTreeDrag;
}

import { type Constraint, lineRefEntityId, SEGMENT_SEP } from "../model/constraints";
import type { Dimension } from "../model/dimensions";
import { type Board, type CADDocument, ORIGIN_ENTITY_ID, STOCK_ENTITY_ID } from "../model/document";
import {
  type ArcEntity,
  type CircleEntity,
  type EllipseEntity,
  type Entity,
  type LineEntity,
  type PartGrain,
  type PointEntity,
  type PolyBezierEntity,
  PolylineEntity,
  type RasterImageEntity,
  type RectEntity,
  type TextEntity,
} from "../model/entities";
import { CONSTRAINT_ICONS } from "./constraintIcons";
import { boardName } from "./boardNames";
import { ContextMenu, type ContextMenuEntry } from "./contextMenu";
import { LayerRows } from "./layerRows";
import { promptDialog } from "./modal";
import { STATE_ICONS } from "./stateIcons";
import type { SolveStatusLabel } from "./statusBar";
import { toast } from "./toast";

export interface DesignTreeOptions {
  /** The panel itself: the tree builds its title and its list straight into it. */
  container: HTMLElement;
  doc: CADDocument;
  /** Whether it is in the right-hand column, under other panels. */
  inColumn?: () => boolean;
  /** Highlight an entity on the canvas while the pointer is over its row. */
  onHoverEntity: (id: string | null) => void;
  onHoverDimension: (id: string | null) => void;
  onHoverConstraint: (id: string | null) => void;
  /** Snapshot the document *before* a tree edit, so it lands on the undo stack. */
  pushHistory: () => void;
  /**
   * Delete whatever is currently selected. Row bins select their own subject and
   * then call this, rather than removing anything themselves — the app's delete
   * already warns when geometry belongs to a toolpath, spares locked entities,
   * pushes history and re-solves, and a second delete path would drift from it.
   */
  onDeleteSelection: () => void;
  /**
   * Make a block from the current selection (2+ unblocked entities). Wired to the
   * shared editing command so the tree behaves identically to the menus/keyboard.
   */
  onGroup?: () => void;
  /** Ask which part of a row to cut again on its own, and on what piece. */
  onCutPart?: (row: PartRow) => void;
  /** Put a part on another board; "new" asks how thick. */
  onPutOnBoard?: (row: PartRow, board: Board | null | "new") => void;
}

const TYPE_ICONS: Record<string, string> = {
  line: "╱",
  circle: "◯",
  arc: "⌒",
  rectangle: "▭",
  polyline: "⌇",
  bezier: "∿",
  text: "T",
  image: "▨",
  point: "•",
};

export class DesignTreePanel {
  private readonly doc: CADDocument;
  private readonly onHoverEntity: (id: string | null) => void;
  private readonly onHoverDimension: (id: string | null) => void;
  private readonly onHoverConstraint: (id: string | null) => void;
  private readonly pushHistory: () => void;
  private readonly onDeleteSelection: () => void;
  private readonly onGroup?: () => void;
  private readonly onCutPart?: (row: PartRow) => void;
  private readonly onPutOnBoard?: (row: PartRow, board: Board | null | "new") => void;
  /** Right-click menu shared by group-folder and entity rows. */
  private readonly menu = new ContextMenu();

  private readonly layerRows: LayerRows;
  private readonly inColumn: () => boolean;

  private readonly panelEl: HTMLElement;
  private readonly bodyEl: HTMLElement;
  private titleEl!: HTMLElement;
  private toggleBtn!: HTMLButtonElement;

  private open = true;
  private dirty = true;
  private frame = 0;
  /** A button is held on the list: a row replaced now would lose the click. */
  private pressed = false;
  /** True between pointer-down and pointer-up on the canvas. See setSuspended. */
  private suspended = false;
  /** Folder id → folded, for the ones the user folded or unfolded. See {@link isFolded}. */
  private readonly folded: Record<string, boolean> = {};
  /**
   * Key of the row whose name is being edited (`null` when none). Held across
   * rebuilds so a document change mid-edit — the solver ticking, an autosave —
   * doesn't yank the input out from under the caret.
   */
  private editing: string | null = null;
  /** What has been typed in it so far, for the redrawn row to carry on with. */
  private draft: string | null = null;
  /** The rows are being taken down, so a blur is the redraw's and not the user's. */
  private clearing = false;
  /** The last selection was made in the Parts list: leave the panel scrolled there. */
  private keepScroll = false;
  /** Selection key at the last rebuild, so we only auto-scroll on a real change. */
  private lastSelectionKey = "";
  /** Entity id → short label ("Line 2"), rebuilt each pass. See {@link shortLabels}. */
  private labels = new Map<string, string>();
  /** Entity id → entity, rebuilt each pass, for naming constrained points. */
  private byId = new Map<string, Entity>();
  /** Latest solve status, pushed in by the app. See {@link setSolveStatus}. */
  private solveStatus: SolveStatusLabel | null = null;
  /** Per-entity DOF status map, pushed in by the app. See {@link setEntityStatus}. */
  private entityStatusMap: Map<string, "defined" | "under-defined" | "conflict"> | null = null;
  /**
   * What the last tree click anchored on, for shift-click range selection: the
   * one entity of a row, or a group's own members for a group label. Empty = none.
   */
  private anchorIds: string[] = [];
  /**
   * The entities in the order the tree last DREW their rows. Recorded by {@link rebuild} as
   * it renders, so range selection reads the order the operator is looking at — one source,
   * with no second derivation of the layout to keep in step with it.
   */
  private rowOrder: Entity[] = [];

  constructor(opts: DesignTreeOptions) {
    this.doc = opts.doc;
    this.onHoverEntity = opts.onHoverEntity;
    this.onHoverDimension = opts.onHoverDimension;
    this.onHoverConstraint = opts.onHoverConstraint;
    this.pushHistory = opts.pushHistory;
    this.onDeleteSelection = opts.onDeleteSelection;
    this.onGroup = opts.onGroup;
    this.onCutPart = opts.onCutPart;
    this.onPutOnBoard = opts.onPutOnBoard;

    this.inColumn = opts.inColumn ?? (() => false);
    this.layerRows = new LayerRows(
      this.doc,
      this.pushHistory,
      this.menu,
      (layer) => {
        this.editing = `layer:${layer.id}`;
        this.rebuild();
      },
      () => this.refresh(),
    );

    this.panelEl = opts.container;
    this.panelEl.classList.add("design-tree-panel");
    this.bodyEl = document.createElement("div");
    this.bodyEl.className = "design-tree-body";
    this.panelEl.append(this.buildHeader(), this.bodyEl);
    // Pressing on a row commits the field that was being typed in, which redraws.
    this.bodyEl.addEventListener("pointerdown", () => {
      this.pressed = true;
      const release = () => {
        window.removeEventListener("pointerup", release, true);
        window.removeEventListener("pointercancel", release, true);
        window.removeEventListener("dragend", release, true);
        // After the click, which comes right behind.
        setTimeout(() => {
          this.pressed = false;
          if (this.dirty) this.refresh();
        }, 0);
      };
      window.addEventListener("pointerup", release, true);
      window.addEventListener("pointercancel", release, true);
      window.addEventListener("dragend", release, true); // a drag need not end in either
    });

    this.doc.onChange(() => this.refresh());
    onLocaleChange(() => {
      this.relabelHeader();
      if (this.open) this.rebuild();
      else this.dirty = true;
    });
    this.rebuild();
  }

  get isOpen(): boolean {
    return this.open;
  }

  /** Show the list, or only the title. */
  setOpen(open: boolean): void {
    this.open = open;
    this.panelEl.classList.toggle("collapsed", !open);
    if (open && this.dirty) this.rebuild();
  }

  /**
   * Take the sketch's solve status, for the badge on the Constraints folder.
   *
   * The app hands over the result of the very same `solveStatusLabel()` call the
   * status bar renders, from the same solve and the same `hasUnderDefined` — so
   * the badge and the bar cannot end up telling the user different things. Do
   * not compute definedness here.
   *
   * Ignores no-op updates because a solve runs on every frame of a drag, and a
   * tree rebuild per frame is exactly what the rAF coalescing exists to avoid.
   */
  setSolveStatus(label: SolveStatusLabel | null): void {
    if (label?.short === this.solveStatus?.short && label?.color === this.solveStatus?.color)
      return;
    this.solveStatus = label;
    this.refresh();
  }

  /**
   * Per-entity definedness, for the colour of each row's type icon.
   *
   * Goes through `refresh()` like every other update. It used to cancel any
   * pending frame and rebuild SYNCHRONOUSLY, which broke the contract this
   * panel is built on (see the class docs) in a way that bit: `runSolve` calls
   * this, so any solve replaced every row instantly — and a solve landing
   * between a click's target being resolved and the click being delivered sent
   * it to a detached node, where it did nothing. That is what made the "hiding
   * a row" e2e fail about one run in seven with the row simply not hidden.
   *
   * Skips the no-op case because a solve runs on every frame of a drag.
   */
  setEntityStatus(statusMap: Map<string, "defined" | "under-defined" | "conflict"> | null): void {
    if (sameStatusMap(this.entityStatusMap, statusMap)) return;
    // A COPY: callers are free to reuse and mutate one map, and holding their
    // reference would make the comparison above compare a thing with itself and
    // never see a change.
    this.entityStatusMap = statusMap ? new Map(statusMap) : null;
    this.refresh();
  }

  /**
   * Hold rebuilds for the duration of a pointer gesture.
   *
   * A scale or rotate drag restores a snapshot per pointer move, so the document
   * emits on every frame; rebuilding a few thousand rows each time costs far more
   * than everything else the drag does put together (6× the whole gesture at 2000
   * entities, measured — scripts/design-tree-probe.e2e.ts). Nothing STRUCTURAL
   * changes mid-drag anyway: the same objects, in the same groups, under the same
   * names. Only the geometry in each label moves, and no one is reading it while
   * dragging. So mark dirty and catch up on pointer-up, exactly as a closed panel
   * catches up when it opens.
   */
  setSuspended(suspended: boolean): void {
    this.suspended = suspended;
    if (!suspended && this.dirty) this.refresh();
  }

  /** Queue a rebuild for the next frame (no-op while closed — see class docs). */
  refresh(): void {
    this.dirty = true;
    if (!this.open || this.suspended || this.pressed || this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      if (this.dirty && !this.pressed) this.rebuild();
    });
  }

  private buildHeader(): HTMLElement {
    const header = document.createElement("div");
    header.className = "layers-header design-tree-header";

    this.titleEl = document.createElement("div");
    this.titleEl.className = "layers-title design-tree-title";
    this.toggleBtn = document.createElement("button");
    this.toggleBtn.className = "layers-toggle";
    this.toggleBtn.textContent = "›";
    this.toggleBtn.addEventListener("click", () => this.setOpen(!this.open));
    this.relabelHeader();

    header.append(this.titleEl, this.toggleBtn);
    return header;
  }

  private relabelHeader(): void {
    this.titleEl.textContent = t("designTree.title");
    this.toggleBtn.title = t("common.collapseExpand");
  }

  private isFolded(id: string): boolean {
    return this.folded[id] ?? (this.inColumn() && !id.startsWith("group:"));
  }

  private rebuild(): void {
    this.dirty = false;
    // Chrome blurs a focused box as it comes off the page. A double-click selects
    // the row first, so without this every rename ended here, before a letter.
    this.clearing = true;
    // A number typed into a layer's settings redraws the list; Tab has moved on by then.
    const at = document.activeElement;
    const key = at instanceof HTMLElement && this.bodyEl.contains(at) ? at.dataset.key : undefined;
    this.bodyEl.innerHTML = "";
    this.clearing = false;
    this.rowOrder = [];

    const drawable = this.doc.entities.filter((e) => e.id !== ORIGIN_ENTITY_ID);
    this.labels = shortLabels(this.doc);
    // Built once per rebuild rather than per constraint row: naming the exact
    // point a constraint holds means resolving its entity, and a sketch can
    // carry far more constraints than entities.
    this.byId = new Map(this.doc.entities.map((e) => [e.id, e]));

    // First, where Fusion and SolidWorks list bodies: the parts are what is
    // being made, and the layers below are how they are drawn. A part is a flat
    // piece of a sheet, so a wrapped or a tufted job has none.
    const parts = this.doc.isRotary || this.doc.isTufting ? [] : partRows(this.doc);
    if (parts.length > 0) this.bodyEl.appendChild(this.partsNode(parts));

    this.bodyEl.appendChild(this.layerRows.heading());

    for (const layer of this.doc.layers) {
      const layerEnts = drawable.filter((e) => e.layerId === layer.id);
      const folder = this.folderNode({
        id: `layer:${layer.id}`,
        title: layer.name,
        count: layerEnts.length,
        visible: layer.visible,
        locked: layer.locked,
        labelTitle: t("designTree.makeActiveLayer"),
        onLabelClick: () => {
          this.doc.activeLayerId = layer.id;
          this.doc.emitChange();
        },
        onToggleVisible: () => {
          this.pushHistory();
          layer.visible = !layer.visible;
          this.doc.clearSelection(); // never leave a hidden object selected
          this.doc.emitChange();
        },
        onToggleLock: () => {
          this.pushHistory();
          layer.locked = !layer.locked;
          this.doc.clearSelection();
          this.doc.emitChange();
        },
        editKey: `layer:${layer.id}`,
        onRename: (name) => {
          this.pushHistory();
          layer.name = name || t("layers.defaultName");
          this.doc.emitChange();
        },
      });
      this.layerRows.dress(layer, folder.rowEl);
      folder.rowEl.after(...this.layerRows.under(layer));

      folder.rowEl.addEventListener("dragover", (e) => {
        const payload = getTreeDragPayload();
        if (!payload) return;
        e.preventDefault();
        if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
        folder.rowEl.classList.add("tree-drop-target");
      });
      folder.rowEl.addEventListener("dragleave", () => {
        folder.rowEl.classList.remove("tree-drop-target");
      });
      folder.rowEl.addEventListener("drop", (e) => {
        e.preventDefault();
        folder.rowEl.classList.remove("tree-drop-target");
        const payload = getTreeDragPayload();
        if (!payload) return;
        if (payload.type === "entity") {
          const ent = this.doc.entities.find((x) => x.id === payload.id);
          if (ent && ent.layerId !== layer.id) {
            this.pushHistory();
            const targets =
              ent.selected && this.doc.selected.length > 1 ? this.doc.selected : [ent];
            this.doc.moveEntitiesToLayer(targets, layer.id);
            toast(t("designTree.movedTo", { layer: layer.name }));
          }
        } else if (payload.type === "group") {
          const g = this.doc.groups.find((x) => x.id === payload.id);
          if (g) {
            const memberIds = blockSubtreeEntityIds(this.doc, g);
            this.pushHistory();
            this.doc.moveEntitiesToLayer(memberIds, layer.id);
            toast(t("designTree.movedTo", { layer: layer.name }));
          }
        }
        setTreeDragPayload(null);
      });

      // Feature groups first (they read as assemblies), then loose geometry.
      const grouped = new Map<string, Entity[]>();
      const loose: Entity[] = [];
      for (const ent of layerEnts) {
        const g = this.doc.groupOf(ent.id);
        if (!g) {
          loose.push(ent);
          continue;
        }
        const bucket = grouped.get(g.id);
        if (bucket) bucket.push(ent);
        else grouped.set(g.id, [ent]);
      }

      // Render each group under its PARENT rather than flat: the design tree is
      // the one panel whose job is showing structure, and a nested block listed
      // as a sibling of the block containing it says the opposite of the truth.
      // Only roots are emitted here; `groupNode` recurses into its children.
      for (const [groupId, ents] of grouped) {
        const def = this.doc.groups.find((g) => g.id === groupId);
        if (!def) continue;
        // A child whose parent is also on this layer is rendered by the parent.
        if (def.parentGroupId !== undefined && grouped.has(def.parentGroupId)) continue;
        if (folder.open) folder.childrenEl.appendChild(this.groupNode(def.id, def.name, ents, grouped));
        else this.passGroup(def.id, ents, grouped);
      }
      if (folder.open) for (const ent of loose) folder.childrenEl.appendChild(this.entityNode(ent));
      else this.rowOrder.push(...loose);

      this.bodyEl.appendChild(folder.nodeEl);
    }

    // Hidden dimensions are the parametric engine's internal formula carriers
    // (see model/dimensions.ts) — they draw nothing and mean nothing here.
    const dims = this.doc.dimensions.filter((d) => !d.hidden);
    if (dims.length > 0) {
      const folder = this.folderNode({
        id: "section:dimensions",
        title: t("designTree.dimensions"),
        count: dims.length,
        badge: "⟷",
      });
      if (folder.open)
        for (const dim of dims) folder.childrenEl.appendChild(this.dimensionNode(dim));
      this.bodyEl.appendChild(folder.nodeEl);
    }

    if (this.doc.constraints.length > 0) {
      const folder = this.folderNode({
        id: "section:constraints",
        title: t("designTree.constraints"),
        count: this.doc.constraints.length,
        badge: "⚯",
        // Whether the sketch is over-, under- or fully constrained belongs here
        // because this folder is where it gets fixed — the status bar tells you
        // there is a problem, this list is what you delete from to resolve it.
        status: this.solveStatus,
      });
      if (folder.open)
        for (const con of this.doc.constraints)
          folder.childrenEl.appendChild(this.constraintNode(con));
      this.bodyEl.appendChild(folder.nodeEl);
    }

    if (drawable.length === 0 && dims.length === 0 && !this.inColumn()) {
      const empty = document.createElement("div");
      empty.className = "design-tree-empty";
      empty.textContent = t("designTree.nothingDrawn");
      this.bodyEl.appendChild(empty);
    }

    if (key) this.bodyEl.querySelector<HTMLElement>(`[data-key="${CSS.escape(key)}"]`)?.focus();
    this.revealSelection();
  }

  /** The members of a block in a folded folder, in the order their rows would have. */
  private passGroup(groupId: string, ents: Entity[], siblings?: Map<string, Entity[]>): void {
    this.rowOrder.push(...ents);
    if (!siblings) return;
    for (const child of childGroupsOf(this.doc, groupId)) {
      const childEnts = siblings.get(child.id);
      if (childEnts) this.passGroup(child.id, childEnts, siblings);
    }
  }

  /**
   * Bring the selection into view, but only when it actually changed — a rebuild
   * triggered by something else (a solver tick, a hover) must not fight the
   * user's own scrolling.
   */
  private revealSelection(): void {
    const key = [
      ...this.doc.entities.filter((e) => e.selected).map((e) => e.id),
      this.doc.selectedDimensionId ?? "",
      this.doc.selectedConstraintId ?? "",
    ].join(",");
    if (key === this.lastSelectionKey) return;
    this.lastSelectionKey = key;
    const inParts = this.keepScroll;
    this.keepScroll = false;
    // In the column it would scroll Properties away from the shape just picked.
    if (inParts || this.inColumn()) return;
    this.bodyEl
      .querySelector(".tree-row.selected:not(.tree-part-row)")
      ?.scrollIntoView({ block: "nearest" });
  }

  // --- node builders --------------------------------------------------------

  /** The Parts folder: one row for each different part, and the cut list to copy. */
  private partsNode(rows: PartRow[]): HTMLElement {
    const folder = this.folderNode({
      id: "section:parts",
      title: t("parts.title"),
      count: rows.reduce((n, r) => n + r.parts.length, 0),
      badge: "▭",
      labelTitle: t("parts.titleTip"),
    });
    if (!folder.open) return folder.nodeEl;
    for (const row of rows) folder.childrenEl.appendChild(this.partNode(row));

    const copy = document.createElement("button");
    copy.className = "tree-cut-list-btn";
    copy.textContent = t("parts.copyCutList");
    copy.title = t("parts.copyCutListTip");
    copy.addEventListener("click", () => void copyCutList(this.doc));
    const engrave = document.createElement("button");
    engrave.className = "tree-cut-list-btn";
    engrave.textContent = t("parts.engrave");
    engrave.title = t("parts.engraveTip");
    engrave.addEventListener("click", () => void engraveNames(this.doc, this.pushHistory));
    folder.childrenEl.append(copy, engrave);
    return folder.nodeEl;
  }

  /** `Shelf  ×3   600 × 300`: click to select them all, double-click to rename. */
  private partNode(part: PartRow): HTMLElement {
    const members = part.parts
      .flatMap((p) => p.entityIds)
      .map((id) => this.byId.get(id))
      .filter((e): e is Entity => e !== undefined && this.isDrawn(e));

    const row = document.createElement("div");
    row.className = "tree-row tree-part-row";
    row.classList.toggle("selected", members.length > 0 && members.every((e) => e.selected));

    const label = document.createElement("div");
    label.className = "tree-label-group";

    const text = document.createElement("span");
    text.className = "tree-label";
    text.textContent = partRowName(part);
    if (part.name) text.classList.add("named");
    label.appendChild(text);

    if (part.parts.length > 1) {
      const count = document.createElement("span");
      count.className = "tree-count";
      count.textContent = `×${part.parts.length}`;
      label.appendChild(count);
    }

    const unit = this.doc.displayUnit;
    const plain = (mm: number): string => String(Number(formatLength(mm, unit)));
    const size = document.createElement("span");
    size.className = "tree-part-size";
    // How thick, once the parts are not all as thick.
    const thick = this.doc.boards.length > 0 ? (part.board?.thickness ?? this.doc.stockThickness) : null;
    size.textContent = [part.length, part.width, ...(thick === null ? [] : [thick])]
      .map(plain)
      .join(" × ");
    label.appendChild(size);
    label.title = `${partRowName(part)}: ${size.textContent} ${unit}\n${t("designTree.selectRenameTip")}`;

    this.wireRename(
      text,
      part.name ?? "",
      `part:${part.key}`,
      (name) => {
        this.pushHistory();
        nameParts(this.doc, part.parts, name);
        renameEngraved(this.doc);
        this.doc.emitChange();
      },
      part.name ? undefined : partRowName(part),
    );

    label.addEventListener("click", (ev) => {
      this.keepScroll = true;
      this.selectBlock(members, ev);
    });
    row.addEventListener("mouseenter", () => this.onHoverEntity(part.parts[0].outlineIds[0]));
    row.addEventListener("mouseleave", () => this.onHoverEntity(null));
    row.appendChild(label);
    if (part.directed) row.appendChild(this.grainButton(part));
    row.addEventListener("contextmenu", (ev) => this.partMenu(ev, part));
    return row;
  }

  private setGrain(part: PartRow, grain: PartGrain | null): void {
    this.keepScroll = true;
    this.pushHistory();
    setPartGrain(this.doc, part.parts, grain);
    this.doc.emitChange();
  }

  /** The part's board in small, longer side across, with its grain drawn on it. */
  private grainButton(part: PartRow): HTMLElement {
    const btn = document.createElement("button");
    btn.className = "tree-grain-btn";
    btn.classList.toggle("set", part.grain !== null);
    const lines = { length: "M3 5h10M3 8h10", width: "M5 3v7M8 3v7M11 3v7" };
    btn.innerHTML = `<svg viewBox="0 0 16 13" fill="none" stroke="currentColor" aria-hidden="true"><path d="M1.5 1.5h13v10h-13z"/>${
      part.grain ? `<path d="${lines[part.grain]}"/>` : ""
    }</svg>`;
    const tip = { length: "parts.grainLengthTip", width: "parts.grainWidthTip" };
    btn.title = t(part.grain ? tip[part.grain] : "parts.grainNoneTip");
    btn.setAttribute("aria-label", `${partRowName(part)}: ${btn.title}`);
    const next = { length: "width", width: null } as const;
    btn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      this.setGrain(part, part.grain ? next[part.grain] : "length");
    });
    return btn;
  }

  /** The boards it could be cut from, the one it is on ticked. */
  private boardEntries(part: PartRow): ContextMenuEntry[] {
    const put = this.onPutOnBoard;
    if (!put || this.doc.isRotary || this.doc.isTufting) return [];
    const on = part.parts.some((p) => p.offSheet) ? undefined : part.board;
    const others = this.doc.boards;
    const entry = (board: Board | null) => ({
      label: `${on === board ? "✓ " : "   "}${t("boards.cutFrom", { board: boardName(this.doc, board) })}`,
      onClick: () => put(part, board),
    });
    return [
      "sep",
      ...(others.length > 0 || on === undefined ? [entry(null), ...others.map(entry)] : []),
      { label: t("boards.putOnNew"), onClick: () => put(part, "new") },
    ];
  }

  private partMenu(ev: MouseEvent, part: PartRow): void {
    ev.preventDefault();
    ev.stopPropagation();
    const grain = (value: PartGrain | null, label: string) => ({
      label: `${part.grain === value ? "✓ " : "   "}${label}`,
      onClick: () => this.setGrain(part, value),
    });
    this.menu.show(ev.clientX, ev.clientY, [
      ...(part.directed
        ? ([
            grain("length", t("parts.grainAlongLength")),
            grain("width", t("parts.grainAlongWidth")),
            grain(null, t("parts.grainNone")),
            "sep",
          ] as const)
        : []),
      ...(this.onCutPart
        ? [{ label: t("parts.cutAgain"), onClick: () => this.onCutPart?.(part) }]
        : []),
      { label: t("parts.engrave"), onClick: () => void engraveNames(this.doc, this.pushHistory) },
      ...this.boardEntries(part),
    ]);
  }

  private folderNode(opts: {
    id: string;
    title: string;
    count?: number;
    badge?: string;
    /**
     * SVG badge, for when the concept already has a drawn icon. Separate from
     * `badge` rather than sniffing the string: `badge` carries typographic
     * marks (▣, ⟷, ⚯) set with textContent, and this carries markup set with
     * innerHTML — one field doing both would decide which by guessing.
     */
    badgeIcon?: string;
    visible?: boolean;
    locked?: boolean;
    labelTitle?: string;
    onLabelClick?: (ev: MouseEvent) => void;
    onToggleVisible?: () => void;
    onToggleLock?: () => void;
    onRename?: (name: string) => void;
    /** Identity for the rename editor, so an in-progress edit survives rebuilds. */
    editKey?: string;
    /** Solve-status badge shown at the right of the row. */
    status?: SolveStatusLabel | null;
  }): { nodeEl: HTMLElement; rowEl: HTMLElement; childrenEl: HTMLElement; open: boolean } {
    const nodeEl = document.createElement("div");
    nodeEl.className = "tree-node";

    const rowEl = document.createElement("div");
    rowEl.className = "tree-row tree-folder-row";

    const collapsed = this.isFolded(opts.id);

    const arrow = document.createElement("button");
    arrow.className = "tree-arrow";
    arrow.textContent = collapsed ? "▸" : "▾";
    arrow.title = collapsed ? t("common.expand") : t("common.collapse");
    arrow.setAttribute("aria-label", `${arrow.title}: ${opts.title}`);
    arrow.setAttribute("aria-expanded", String(!collapsed));
    arrow.dataset.key = `fold:${opts.id}`;

    const label = document.createElement("div");
    label.className = "tree-label-group";
    if (opts.labelTitle) label.title = opts.labelTitle;

    if (opts.badgeIcon) {
      const badge = document.createElement("span");
      badge.className = "tree-icon";
      badge.innerHTML = opts.badgeIcon;
      label.appendChild(badge);
    } else if (opts.badge) {
      const badge = document.createElement("span");
      badge.className = "tree-icon";
      badge.textContent = opts.badge;
      label.appendChild(badge);
    }

    const text = document.createElement("span");
    text.className = "tree-label";
    text.textContent = opts.title;
    label.appendChild(text);

    if (opts.count !== undefined) {
      const count = document.createElement("span");
      count.className = "tree-count";
      count.textContent = String(opts.count);
      label.appendChild(count);
    }

    if (opts.onLabelClick) label.addEventListener("click", opts.onLabelClick);
    if (opts.onRename && opts.editKey)
      this.wireRename(text, opts.title, opts.editKey, opts.onRename);

    if (opts.status) {
      const badge = document.createElement("span");
      badge.className = "tree-solve-badge";
      badge.textContent = opts.status.short;
      badge.style.color = opts.status.color;
      badge.title = opts.status.tooltip;
      label.appendChild(badge);
    }

    rowEl.append(arrow, label, this.actionsEl(opts));

    const childrenEl = document.createElement("div");
    childrenEl.className = "tree-children";

    const fold = (): void => {
      this.folded[opts.id] = !collapsed;
      this.rebuild();
    };
    arrow.addEventListener("click", fold);
    // A label with its own job (select the group, activate the layer) keeps it;
    // otherwise clicking anywhere on the row folds, which is what users expect.
    if (!opts.onLabelClick) label.addEventListener("click", fold);

    nodeEl.append(rowEl, childrenEl);
    return { nodeEl, rowEl, childrenEl, open: !collapsed };
  }

  /**
   * A group folder. `siblings` is the layer's group -> entities map, and passing
   * it lets a block render its nested child blocks INSIDE itself; omit it for a
   * flat folder.
   */
  private groupNode(
    groupId: string,
    name: string,
    ents: Entity[],
    siblings?: Map<string, Entity[]>,
  ): HTMLElement {
    const anyVisible = ents.some((e) => e.visible);
    const allLocked = ents.every((e) => e.locked);
    const selected = ents.length > 0 && ents.every((e) => e.selected);
    const rigid = this.doc.groups.find((g) => g.id === groupId)?.rigid === true;

    const folder = this.folderNode({
      id: `group:${groupId}`,
      title: name || (rigid ? t("designTree.block") : t("designTree.group")),
      count: ents.length,
      // A rigid block is locked geometry, so it takes the same padlock the
      // lock toggle uses two rows down rather than a second, emoji rendering
      // of the same idea. A plain group keeps its typographic mark.
      ...(rigid ? { badgeIcon: STATE_ICONS.lock } : { badge: "▣" }),
      visible: anyVisible,
      locked: allLocked,
      labelTitle: rigid ? t("designTree.selectBlockTip") : t("designTree.selectFeatureTip"),
      editKey: `group:${groupId}`,
      onLabelClick: (ev) => this.selectBlock(ents, ev),
      onToggleVisible: () => {
        this.pushHistory();
        for (const e of ents) e.visible = !anyVisible;
        if (anyVisible) this.doc.clearSelection();
        this.doc.emitChange();
      },
      onToggleLock: () => {
        this.pushHistory();
        for (const e of ents) e.locked = !allLocked;
        this.doc.emitChange();
      },
      onRename: (newName) => {
        const def = this.doc.groups.find((g) => g.id === groupId);
        if (!def) return;
        this.pushHistory();
        def.name = newName;
        this.doc.emitChange();
      },
    });
    folder.rowEl.classList.toggle("selected", selected);
    folder.rowEl.draggable = true;
    folder.rowEl.addEventListener("dragstart", (e) => {
      e.stopPropagation();
      e.dataTransfer?.setData("text/plain", groupId);
      setTreeDragPayload({ type: "group", id: groupId });
    });
    folder.rowEl.addEventListener("dragend", () => setTreeDragPayload(null));
    folder.rowEl.addEventListener("contextmenu", (ev) => this.showGroupMenu(ev, groupId));

    if (!folder.open) {
      this.passGroup(groupId, ents, siblings);
      return folder.nodeEl;
    }
    for (const ent of ents) folder.childrenEl.appendChild(this.entityNode(ent));
    // Nested child blocks come after this block's own geometry, so a folder
    // reads as "what I own, then what I contain".
    if (siblings) {
      for (const child of childGroupsOf(this.doc, groupId)) {
        const childEnts = siblings.get(child.id);
        if (!childEnts) continue;
        folder.childrenEl.appendChild(this.groupNode(child.id, child.name, childEnts, siblings));
      }
    }
    return folder.nodeEl;
  }

  private entityNode(ent: Entity): HTMLElement {
    this.rowOrder.push(ent);
    const row = document.createElement("div");
    row.className = "tree-row tree-item";
    row.classList.toggle("selected", ent.selected);
    row.classList.toggle("hidden-item", !ent.visible);
    row.draggable = true;
    row.addEventListener("dragstart", (e) => {
      e.stopPropagation();
      e.dataTransfer?.setData("text/plain", ent.id);
      setTreeDragPayload({ type: "entity", id: ent.id });
    });
    row.addEventListener("dragend", () => setTreeDragPayload(null));

    const label = document.createElement("div");
    label.className = "tree-label-group";
    label.title = t("designTree.selectRenameTip");

    const icon = document.createElement("span");
    icon.className = "tree-icon";
    icon.textContent = TYPE_ICONS[ent.type] ?? "◇";

    const dofStatus = this.entityStatusMap?.get(ent.id);
    if (dofStatus === "under-defined") {
      icon.style.color = "var(--accent, #1665c0)";
      icon.title = t("designTree.underConstrained");
    } else if (dofStatus === "defined") {
      icon.style.color = "#3fb950";
      icon.title = t("designTree.fullyConstrained");
    } else if (dofStatus === "conflict") {
      icon.style.color = "var(--danger, #f85149)";
      icon.title = t("designTree.overConstrained");
    }

    const text = document.createElement("span");
    text.className = "tree-label";
    text.textContent = ent.name || describeEntity(ent, this.doc.displayUnit);
    if (ent.name) text.classList.add("named");

    label.append(icon, text);

    if (ent.isConstruction) {
      const badge = document.createElement("span");
      badge.className = "tree-construction-badge";
      badge.textContent = "✎";
      badge.title = t("designTree.constructionGeometry");
      label.appendChild(badge);
    }

    this.wireRename(
      text,
      ent.name ?? "",
      `entity:${ent.id}`,
      (name) => {
        this.pushHistory();
        // Cleared back to empty = drop the custom name and fall back to the
        // geometric description, which is why this can't just store the input.
        ent.name = name || undefined;
        this.doc.emitChange();
      },
      describeEntity(ent, this.doc.displayUnit),
    );

    label.addEventListener("click", (ev) => {
      this.selectBlock([ent], ev);
    });

    row.append(
      label,
      this.actionsEl({
        visible: ent.visible,
        locked: ent.locked,
        onToggleVisible: () => {
          this.pushHistory();
          ent.visible = !ent.visible;
          if (!ent.visible) ent.selected = false;
          this.doc.emitChange();
        },
        onToggleLock: () => {
          this.pushHistory();
          ent.locked = !ent.locked;
          this.doc.emitChange();
        },
      }),
    );
    row.appendChild(
      this.deleteEl(
        "object",
        () => {
          this.doc.clearSelection();
          ent.selected = true;
          this.onHoverEntity(null);
        },
        ent.locked ? t("designTree.lockedNoDelete") : undefined,
      ),
    );

    row.addEventListener("mouseenter", () => this.onHoverEntity(ent.id));
    row.addEventListener("mouseleave", () => this.onHoverEntity(null));
    row.addEventListener("contextmenu", (ev) => this.showEntityMenu(ev, ent));
    return row;
  }

  /** Right-click menu for a group folder: ungroup that one group. */
  private showGroupMenu(ev: MouseEvent, groupId: string): void {
    ev.preventDefault();
    ev.stopPropagation();
    const def = this.doc.groups.find((g) => g.id === groupId);
    const editing = this.doc.editingBlock === groupId;
    const memberIds = def ? blockSubtreeEntityIds(this.doc, def) : [];
    const moveToLayerEntry =
      this.doc.layers.length > 1 && def
        ? [
            {
              label: t("designTree.moveToLayer"),
              children: this.doc.layers.map((l) => ({
                label: l.name,
                colorDot: l.color,
                onClick: () => {
                  this.pushHistory();
                  this.doc.moveEntitiesToLayer(memberIds, l.id);
                  toast(t("designTree.movedTo", { layer: l.name }));
                },
              })),
            },
          ]
        : [];

    this.menu.show(ev.clientX, ev.clientY, [
      ...(def?.rigid || editing
        ? [
            {
              label: editing ? t("properties.finishBlock") : t("properties.editBlock"),
              onClick: () => this.toggleEditBlock(groupId),
            },
          ]
        : []),
      ...moveToLayerEntry,
      ...(def?.rigid && !editing
        ? [
            {
              label: t("designTree.saveBlockToLibrary"),
              onClick: () => void this.saveBlockToLibrary(groupId),
            },
          ]
        : []),
      ...(def?.definitionId && !editing
        ? [{ label: t("designTree.renameBlock"), onClick: () => void this.renameBlock(groupId) }]
        : []),
      {
        label: def?.rigid ? t("properties.explodeBlock") : t("properties.ungroup"),
        onClick: () => this.explodeGroup(groupId),
      },
    ]);
  }

  /** Save the block's members to the saved-block library (localStorage). */
  private async saveBlockToLibrary(groupId: string): Promise<void> {
    const def = this.doc.groups.find((g) => g.id === groupId);
    if (!def) return;
    const captured = captureBlockTree(this.doc, def);
    const members = captured.entities;
    if (members.length === 0 && captured.children.length === 0) {
      toast(t("designTree.blockEmpty"));
      return;
    }
    const name = await promptDialog({
      title: t("designTree.saveBlockToLibrary"),
      label: t("designTree.blockName"),
      initial: def.name || undefined,
      placeholder: t("designTree.blockNamePlaceholder"),
    });
    if (name === null) return;
    saveBlock(name, members, captured);
    toast(t("designTree.blockSaved", { name: name.trim() || t("designTree.block") }));
  }

  /** Rename a linked block's shared definition and every instance group. */
  private async renameBlock(groupId: string): Promise<void> {
    const def = this.doc.groups.find((g) => g.id === groupId);
    if (!def?.definitionId) return;
    const name = await promptDialog({
      title: t("designTree.renameBlock"),
      label: t("designTree.blockName"),
      initial: def.name || undefined,
      confirmLabel: t("designTree.rename"),
    });
    if (name === null) return;
    this.pushHistory();
    renameBlockDefinition(this.doc, def.definitionId, name);
    toast(t("designTree.blockRenamed", { name: name.trim() || t("designTree.block") }));
  }

  /** Unfreeze a block for editing, or finish (re-freeze / re-project its definition). */
  private toggleEditBlock(groupId: string): void {
    const def = this.doc.groups.find((g) => g.id === groupId);
    if (!def) return;
    this.pushHistory();
    if (this.doc.isEditingBlock(groupId)) finishBlockEdit(this.doc, groupId);
    else enterBlockEdit(this.doc, groupId);
  }

  /** Right-click menu for an entity row: make a block, or remove/explode its block. */
  private showEntityMenu(ev: MouseEvent, ent: Entity): void {
    ev.preventDefault();
    ev.stopPropagation();
    const group = this.doc.groupOf(ent.id);
    // Mirror the shared Make Block command's precondition: two or more selected,
    // and none of them already in a block (or a block being edited).
    const canMakeBlock =
      this.doc.selected.length >= 2 &&
      !this.doc.selected.some((e) => {
        const g = this.doc.groupOf(e.id);
        return g !== null && !this.doc.isEditingBlock(g.id);
      });
    const editing = group !== null && this.doc.editingBlock === group.id;

    const targets = ent.selected && this.doc.selected.length > 1 ? this.doc.selected : [ent];
    const moveToLayerEntry =
      this.doc.layers.length > 1
        ? [
            {
              label: t("designTree.moveToLayer"),
              children: this.doc.layers.map((l) => ({
                label: l.name,
                colorDot: l.color,
                enabled: targets.some((t) => t.layerId !== l.id),
                onClick: () => {
                  this.pushHistory();
                  this.doc.moveEntitiesToLayer(targets, l.id);
                  toast(t("designTree.movedTo", { layer: l.name }));
                },
              })),
            },
          ]
        : [];

    this.menu.show(ev.clientX, ev.clientY, [
      { label: t("properties.makeBlock"), enabled: canMakeBlock, onClick: () => this.onGroup?.() },
      ...moveToLayerEntry,
      ...(group
        ? group.rigid
          ? [
              {
                label: t("designTree.removeFromBlock"),
                onClick: () => this.removeFromBlock(ent.id),
              },
              { label: t("properties.explodeBlock"), onClick: () => this.explodeGroup(group.id) },
            ]
          : editing
            ? [
                {
                  label: t("properties.finishBlock"),
                  onClick: () => this.toggleEditBlock(group.id),
                },
              ]
            : [{ label: t("properties.ungroup"), onClick: () => this.explodeGroup(group.id) }]
        : []),
    ]);
  }

  /** Remove a group (rigid block or loose feature group) and drop its feature. */
  private explodeGroup(groupId: string): void {
    const def = this.doc.groups.find((g) => g.id === groupId);
    if (!def) return;
    this.pushHistory();
    this.doc.groups = this.doc.groups.filter((g) => g.id !== groupId);
    const feat = this.doc.features.find((f) => f.groupId === groupId);
    if (feat) this.doc.features = this.doc.features.filter((f) => f.id !== feat.id);
    this.doc.emitChange();
  }

  /** Extract one member from its rigid block; drop the block if it empties. */
  private removeFromBlock(entityId: string): void {
    const blk = this.doc.groups.find((g) => g.rigid === true && g.entityIds.includes(entityId));
    if (!blk) return;
    this.pushHistory();
    blk.entityIds = blk.entityIds.filter((id) => id !== entityId);
    if (blk.entityIds.length === 0) {
      this.doc.groups = this.doc.groups.filter((g) => g.id !== blk.id);
      const feat = this.doc.features.find((f) => f.groupId === blk.id);
      if (feat) this.doc.features = this.doc.features.filter((f) => f.id !== feat.id);
    }
    this.doc.emitChange();
  }

  private dimensionNode(dim: Dimension): HTMLElement {
    const row = document.createElement("div");
    row.className = "tree-row tree-item";
    row.classList.toggle("selected", this.doc.selectedDimensionId === dim.id);

    const label = document.createElement("div");
    label.className = "tree-label-group";

    const icon = document.createElement("span");
    // `tree-dim-glyph` paints it `--dimension`, the colour a dimension is drawn
    // in on the canvas — the same rule the constraint rows and the Dimension
    // tool button follow. It read `--text-dim` here, so the panel that lists
    // dimensions was the one place they were not their own colour.
    icon.className = "tree-icon tree-dim-glyph";
    icon.textContent = dim.driving ? "⟷" : "⟨⟩";
    icon.title = dim.driving
      ? t("designTree.drivingDimension")
      : t("designTree.referenceDimension");

    const text = document.createElement("span");
    text.className = "tree-label";
    text.textContent = describeDimension(dim, this.doc.displayUnit);

    label.append(icon, text);

    if (dim.expr) {
      const fx = document.createElement("span");
      fx.className = "tree-construction-badge";
      fx.textContent = "ƒx";
      fx.title = t("designTree.drivenByFormula", { expr: dim.expr });
      label.appendChild(fx);
    }

    row.appendChild(label);
    row.appendChild(
      this.deleteEl("dimension", () => {
        this.doc.selectDimension(dim.id);
        this.onHoverDimension(null);
      }),
    );

    row.addEventListener("mouseenter", () => this.onHoverDimension(dim.id));
    row.addEventListener("mouseleave", () => this.onHoverDimension(null));
    row.addEventListener("click", () => {
      this.anchorIds = [];
      this.doc.selectDimension(dim.id);
    });
    return row;
  }

  /**
   * One constraint row: `⟂  Perpendicular   Line 1 · Line 2   🗑`.
   *
   * The subject is the whole point of this section. A bare list of type names
   * is unreadable the moment a sketch has two of anything — "Coincident,
   * Coincident, Coincident" tells you nothing about which one is holding the
   * geometry you are trying to move, which is the only question anyone opens
   * this list to answer. So each row names what it joins, carries the same
   * glyph the canvas badge draws (so eye and list agree), and can be deleted
   * in place: identify, locate by hovering, remove.
   */
  private constraintNode(con: Constraint): HTMLElement {
    const row = document.createElement("div");
    row.className = "tree-row tree-item";
    row.classList.toggle("selected", this.doc.selectedConstraintId === con.id);

    const name = constraintLabel(con.type);
    const subject = constraintSubject(con, this.labels, (id) => this.byId.get(id));
    row.title = subject ? `${name} — ${subject}` : name;

    const label = document.createElement("div");
    label.className = "tree-label-group";

    const icon = document.createElement("span");
    icon.className = "tree-icon tree-constraint-glyph";
    icon.innerHTML = CONSTRAINT_ICONS[con.type] ?? "";

    const text = document.createElement("span");
    text.className = "tree-label";
    // A locked angle's target is the constraint's whole content — without it
    // two "Lock angle" rows on the same pair of lines are indistinguishable.
    text.textContent =
      con.type === "angle" && con.params?.[0] !== undefined
        ? `${name} ${formatAngle(con.params[0])}`
        : name;

    label.append(icon, text);

    if (subject) {
      // The constraint's TYPE is the row's identity and is never user text, so
      // it holds its width and the subject does all the clipping. `.tree-label`
      // alone does not achieve that: flex shrink is weighted by basis, so
      // against the subject's `flex: 0 8 auto` an eight-character name still
      // gave up its last three pixels — measured, in the Mounting Plate
      // example, as "Midpoint" rendered at 42px against a 45px natural width,
      // i.e. "Midpo…". Three pixels is enough to make "Equal" read "Eq…".
      text.classList.add("tree-label-type");
      const subjectEl = document.createElement("span");
      subjectEl.className = "tree-subject";
      subjectEl.textContent = subject;
      subjectEl.title = subject;
      label.appendChild(subjectEl);
    }

    row.appendChild(label);

    row.appendChild(
      this.deleteEl("constraint", () => {
        this.anchorIds = [];
        this.doc.selectConstraint(con.id);
        this.onHoverConstraint(null); // the row is about to vanish under the pointer
      }),
    );

    row.addEventListener("mouseenter", () => this.onHoverConstraint(con.id));
    row.addEventListener("mouseleave", () => this.onHoverConstraint(null));
    row.addEventListener("click", () => {
      this.anchorIds = [];
      this.doc.selectConstraint(con.id);
    });
    return row;
  }

  /**
   * A row's delete bin. `select` puts this row's subject — and only it — into
   * the document's selection; the app's own delete then handles the rest.
   *
   * Only leaf rows get one. Folders (a layer, a feature group) are containers,
   * and a one-click bin on a container is too easy to hit for how much it
   * removes; select the group and press Delete if that is really the intent.
   */
  private deleteEl(
    what: "object" | "dimension" | "constraint",
    select: () => void,
    blockedBy?: string,
  ): HTMLElement {
    const el = document.createElement("div");
    el.className = "tree-actions";
    const btn = document.createElement("button");
    btn.className = "tree-action-btn tree-action-danger";
    btn.innerHTML = STATE_ICONS.bin;
    if (blockedBy) {
      // Shown but refused, rather than hidden: a bin that silently does nothing
      // (which is what deleting a locked entity would do) is worse than one that
      // says why not.
      btn.disabled = true;
      btn.title = blockedBy;
    } else {
      btn.title = t(DELETE_TIP[what]);
      btn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        select();
        this.onDeleteSelection();
      });
    }
    el.appendChild(btn);
    return el;
  }

  private actionsEl(opts: {
    visible?: boolean;
    locked?: boolean;
    onToggleVisible?: () => void;
    onToggleLock?: () => void;
  }): HTMLElement {
    const el = document.createElement("div");
    el.className = "tree-actions";

    if (opts.onToggleVisible) {
      const btn = document.createElement("button");
      btn.className = "tree-action-btn";
      btn.classList.toggle("off", opts.visible === false);
      btn.innerHTML = opts.visible === false ? STATE_ICONS.eyeOff : STATE_ICONS.eye;
      btn.title = opts.visible === false ? t("designTree.show") : t("designTree.hide");
      btn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        opts.onToggleVisible?.();
      });
      el.appendChild(btn);
    }

    if (opts.onToggleLock) {
      const btn = document.createElement("button");
      btn.className = "tree-action-btn";
      btn.classList.toggle("on", opts.locked === true);
      btn.innerHTML = opts.locked ? STATE_ICONS.lock : STATE_ICONS.unlock;
      btn.title = opts.locked ? t("designTree.unlockTip") : t("designTree.lockTip");
      btn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        opts.onToggleLock?.();
      });
      el.appendChild(btn);
    }

    return el;
  }

  /**
   * Turn a label into a double-click-to-rename field. `editKey` identifies the
   * row so an edit interrupted by a rebuild re-opens on the new row;
   * `placeholder` shows the fallback description, so clearing the field reads
   * as "use the default".
   */
  private wireRename(
    text: HTMLElement,
    current: string,
    editKey: string,
    commit: (name: string) => void,
    placeholder?: string,
  ): void {
    const start = (): void => {
      this.editing = editKey;
      const input = document.createElement("input");
      input.type = "text";
      input.className = "tree-rename-input";
      input.value = this.draft ?? current;
      if (placeholder) input.placeholder = placeholder;

      let done = false;
      const finish = (save: boolean): void => {
        if (done) return;
        done = true;
        this.editing = null;
        this.draft = null;
        const value = input.value.trim();
        if (save && value !== current) commit(value);
        else this.refresh();
      };

      input.addEventListener("input", () => {
        this.draft = input.value;
      });
      input.addEventListener("blur", () => {
        if (!this.clearing) finish(true);
      });
      input.addEventListener("keydown", (ev) => {
        ev.stopPropagation(); // the canvas owns single-key shortcuts otherwise
        if (ev.key === "Enter") finish(true);
        else if (ev.key === "Escape") finish(false);
      });
      // Rebuilds replace the row wholesale; keeping the editor's identity here
      // lets the next one restore it (see `resume`).
      text.replaceWith(input);
      input.focus();
      if (this.draft === null) input.select();
    };

    text.addEventListener("dblclick", (ev) => {
      ev.stopPropagation();
      start();
    });
    if (this.editing === editKey) queueMicrotask(start);
  }

  /** Is this entity drawn on the canvas? The rule picking uses: its layer AND the entity are visible. */
  private isDrawn(e: Entity): boolean {
    return this.doc.layerFor(e).visible && e.visible;
  }

  /**
   * The ONE place a tree click becomes a selection. `clicked` is what the click
   * names: the single entity of a row, or a group's own members for its label.
   *
   * - Plain click: select the block alone.
   * - Ctrl/Cmd-click: toggle the whole block, leave everything else.
   * - Shift-click: select the contiguous run, in tree order, from the anchor to
   *   the block — the block lands inside it WHOLE wherever the anchor sits (above,
   *   below, or among the block's own members). Ctrl+Shift adds the run to the
   *   selection instead of replacing it. Hidden entities between the two ends stay
   *   out of the run (see below).
   *
   * The anchor is a block too, so extending from a group label never shrinks the
   * group to its last member. Entity rows and group labels used to carry separate
   * copies of this logic; the group copy was wrong whenever there was no anchor,
   * or the anchor was one of the group's own members.
   *
   * "Tree order" is {@link rowOrder}: the order the rows were actually drawn in, recorded
   * by the renderer, not re-derived here. A second derivation had to be kept in step with the
   * renderer by hand, and nothing would have said when it wasn't.
   */
  private selectBlock(clicked: Entity[], ev: MouseEvent): void {
    // The rows were drawn from the document as it stood at the last rebuild, and the document
    // may have moved on (an undo replaces its entity objects). Select the CURRENT objects,
    // found by id, so a click can never mark an entity that is no longer in the document.
    const live = new Map(this.doc.entities.map((e) => [e.id, e] as const));
    const current = (ents: readonly Entity[]): Entity[] =>
      ents.map((e) => live.get(e.id)).filter((e): e is Entity => e !== undefined);
    const ordered = current(this.rowOrder);
    const block = current(clicked);
    const position = new Map(ordered.map((e, i) => [e.id, i] as const));
    /** First and last tree position of `ents`, or null when none is in the tree. */
    const span = (ents: readonly Entity[]): [number, number] | null => {
      let lo = Number.POSITIVE_INFINITY;
      let hi = Number.NEGATIVE_INFINITY;
      for (const e of ents) {
        const i = position.get(e.id);
        if (i === undefined) continue;
        lo = Math.min(lo, i);
        hi = Math.max(hi, i);
      }
      return lo <= hi ? [lo, hi] : null;
    };

    const target = span(block);
    if (!target) return;

    if (ev.shiftKey) {
      // An anchor only counts while something it names is still selected: the
      // canvas, undo and Ctrl-click all change the selection under the tree.
      const named = new Set(this.anchorIds);
      let anchor = this.doc.entities.filter((e) => named.has(e.id) && e.selected);
      if (anchor.length === 0) {
        const firstSelected = ordered.find((e) => e.selected);
        anchor = firstSelected ? [firstSelected] : block;
      }
      this.anchorIds = anchor.map((e) => e.id);

      const from = span(anchor) ?? target;
      const start = Math.min(from[0], target[0]);
      const end = Math.max(from[1], target[1]);
      if (!ev.ctrlKey && !ev.metaKey) this.doc.clearSelection();
      // A range means "everything between these two that I can see". A hidden entity is not
      // drawn, so selecting it silently would let Delete or a transform act on geometry the
      // operator cannot see — the state the visibility toggles clear the selection to avoid.
      // The two ends are the operator's own choice and stay, hidden or not.
      const ends = new Set([...block, ...anchor].map((e) => e.id));
      for (let i = start; i <= end; i++) {
        const e = ordered[i];
        if (ends.has(e.id) || this.isDrawn(e)) e.selected = true;
      }
    } else if (ev.ctrlKey || ev.metaKey) {
      const allSelected = block.every((e) => e.selected);
      for (const e of block) e.selected = !allSelected;
      this.anchorIds = block.map((e) => e.id);
    } else {
      this.doc.clearSelection();
      for (const e of block) e.selected = true;
      this.anchorIds = block.map((e) => e.id);
    }
    this.doc.emitChange();
  }
}

/** Short type names for the constraint subjects — "Line 2", not "Line 40.00 mm". */
const SHORT_TYPE: Record<string, string> = {
  line: "shortLine",
  circle: "shortCircle",
  arc: "shortArc",
  rectangle: "shortRect",
  polyline: "shortPolyline",
  bezier: "shortCurve",
  text: "shortText",
  image: "shortImage",
  point: "shortPoint",
};

const DELETE_TIP = {
  object: "designTree.deleteObject",
  dimension: "designTree.deleteDimension",
  constraint: "designTree.deleteConstraint",
} as const;

/**
 * Entity id → a short, *distinguishable* label: the user's custom name when
 * there is one, otherwise the type plus a per-type ordinal in document order —
 * `Line 1`, `Line 2`, `Circle 1`, the SolidWorks convention.
 *
 * The ordinal is what makes the constraints list usable. Without it every row
 * on a rectangle's four sides reads "Line", and the list cannot answer which
 * one it means.
 */
export function shortLabels(doc: CADDocument): Map<string, string> {
  const out = new Map<string, string>();
  const counts: Record<string, number> = {};
  for (const e of doc.entities) {
    if (e.id === ORIGIN_ENTITY_ID) continue;
    const type = SHORT_TYPE[e.type] ? t(`designTree.${SHORT_TYPE[e.type]}`) : e.type;
    counts[type] = (counts[type] ?? 0) + 1;
    out.set(e.id, e.name || `${type} ${counts[type]}`);
  }
  // Both are real constraint targets but neither is in `entities`: the origin is
  // the document's own datum and the stock rectangle is derived geometry.
  out.set(ORIGIN_ENTITY_ID, t("designTree.origin"));
  out.set(STOCK_ENTITY_ID, t("designTree.stock"));
  return out;
}

/** Friendly names for the point-DOF keys entities expose (see entities.ts). */
// Values are keys of the `pointNames` dictionary section.
const POINT_NAMES: Record<string, string> = {
  a: "start",
  b: "end",
  mid: "midpoint",
  c: "centre",
  center: "centre",
  start: "start",
  end: "end",
  bl: "bottomLeft",
  br: "bottomRight",
  tr: "topRight",
  tl: "topLeft",
  mid_b: "bottomEdge",
  mid_r: "rightEdge",
  mid_t: "topEdge",
  mid_l: "leftEdge",
  p0: "start",
  p1: "handle1",
  p2: "handle2",
  p3: "end",
};

/**
 * Which point of an entity a constraint means — `start`, `centre`, `vertex 3` —
 * or null when naming it adds nothing (a text/image anchor, a bare point: the
 * entity *is* the point).
 *
 * Polyline vertices are keyed by stable id rather than index (so constraints
 * survive an edit that renumbers them — see polyline vertex ids), which is
 * unreadable in a list; this resolves the id back to its current position.
 */
export function pointName(e: Entity | undefined, key: string): string | null {
  if (e instanceof PolylineEntity && key.startsWith("v")) {
    const i = e.vertexIds.indexOf(key.slice(1));
    return i >= 0 ? t("pointNames.vertex", { n: i + 1 }) : null;
  }
  return POINT_NAMES[key] ? t(`pointNames.${POINT_NAMES[key]}`) : null;
}

/** The polyline edge a segment reference points at, as `edge 2`, else null. */
function segmentName(e: Entity | undefined, ref: string): string | null {
  const sep = ref.indexOf(SEGMENT_SEP);
  if (sep < 0 || !(e instanceof PolylineEntity)) return null;
  const i = e.vertexIds.indexOf(ref.slice(sep + 1));
  return i >= 0 ? t("pointNames.edge", { n: i + 1 }) : null;
}

/**
 * What a constraint joins, as a display string — `Line 1 start · Circle 2 centre`.
 *
 * Grouped by entity, because a constraint routinely names one entity several
 * times and repeating its name would be noise. Where it contributes a single
 * identifiable point that point is named, which is the difference between two
 * rows reading `Fix point Line 1` twice and reading `Fix point Line 1 start` /
 * `Fix point Line 1 end`. Where it contributes several, they collapse to a
 * count rather than a list, so a row cannot grow without bound.
 *
 * Empty when nothing resolves, so the caller can fall back to the bare type
 * name rather than render a dangling separator.
 */
export function constraintSubject(
  con: Constraint,
  labels: Map<string, string>,
  geo?: (id: string) => Entity | undefined,
): string {
  // Insertion-ordered so the subject reads in the order the constraint stores
  // its operands — "point on line" names the point first, as the user picked it.
  const parts = new Map<string, string[]>();
  const add = (id: string, detail: string | null): void => {
    const label = labels.get(id);
    if (!label) return;
    const list = parts.get(label);
    if (list) {
      if (detail) list.push(detail);
    } else parts.set(label, detail ? [detail] : []);
  };

  for (const ref of con.entities) {
    const id = lineRefEntityId(ref);
    add(id, segmentName(geo?.(id), ref));
  }
  for (const p of con.points) add(p.entityId, pointName(geo?.(p.entityId), p.key));

  return [...parts.entries()]
    .map(([label, details]) => {
      if (details.length === 0) return label;
      if (details.length === 1) return `${label} ${details[0]}`;
      return tPlural("pointNames.points", details.length, { label });
    })
    .join(" · ");
}

/** Cheap equality for the per-entity status map, to skip no-op rebuilds. */
function sameStatusMap(a: Map<string, string> | null, b: Map<string, string> | null): boolean {
  if (a === null && b === null) return true;
  if (!a || !b || a.size !== b.size) return false;
  for (const [k, v] of a) if (b.get(k) !== v) return false;
  return true;
}

/** One-line human description of an entity, used when it has no custom name. */
export function describeEntity(e: Entity, unit: "mm" | "in" = "mm"): string {
  const len = (mm: number): string => formatLengthWithUnit(mm, unit);
  switch (e.type) {
    case "line": {
      const l = e as LineEntity;
      return t("describe.line", { len: len(Math.hypot(l.b.x - l.a.x, l.b.y - l.a.y)) });
    }
    case "circle":
      return t("describe.circle", { d: len((e as CircleEntity).radius * 2) });
    case "arc":
      return t("describe.arc", { r: len((e as ArcEntity).radius) });
    case "polybezier": {
      const pb = e as PolyBezierEntity;
      const segs = pb.segmentCount();
      // Segments, not nodes: it is what the shape has, and it stays right for a
      // closed chain, which has one more segment than it has nodes.
      return tPlural(pb.closed ? "describe.curveClosed" : "describe.curveOpen", segs);
    }
    case "ellipse": {
      // Diameters, matching the Circle row above and the properties panel: a
      // machinist reads a hole across, not from the middle.
      const el = e as EllipseEntity;
      return t("describe.ellipse", { w: len(el.rx * 2), h: len(el.ry * 2) });
    }
    case "rectangle": {
      const r = e as RectEntity;
      return t("describe.rectangle", { w: len(r.width), h: len(r.height) });
    }
    case "polyline": {
      const p = e as PolylineEntity;
      return p.polygon
        ? t("describe.polygon", { count: p.polygon.sides })
        : tPlural(p.closed ? "describe.polylineClosed" : "describe.polylineOpen", p.points.length);
    }
    case "bezier":
      return t("describe.bezier");
    case "point": {
      // Every other row names a SIZE; a point has none, so its position is the
      // only fact there is to give. Without this it fell through to the old
      // `return e.type` and read as a bare lowercase "point" in the tree.
      const pt = e as PointEntity;
      return t("describe.point", { x: len(pt.pos.x), y: len(pt.pos.y) });
    }
    case "text": {
      const te = e as TextEntity;
      return t("describe.text", {
        text: te.text.length > 18 ? `${te.text.slice(0, 18)}…` : te.text,
      });
    }
    case "image": {
      const im = e as RasterImageEntity;
      return t("describe.image", { w: len(im.widthMM), h: len(im.heightMM) });
    }
    default:
      // Replaces a `return e.type` fallback that rendered a raw lowercase type
      // id as though it were a label. A new entity type is a compile error here
      // now, rather than a row that looks like a bug in the design tree.
      return assertEveryEntityIsDescribed(e.type);
  }
}

/** See the `default` above: the `never` makes an undescribed type a compile error. */
function assertEveryEntityIsDescribed(t: never): string {
  return String(t);
}
