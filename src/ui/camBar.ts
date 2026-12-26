/**
 * CAM / Toolpaths Side Panel.
 *
 * Coordinates the operations list, toolpath CRUD dialog, export workflows,
 * and machine integrations.
 */
import { type CADDocument, ORIGIN_ENTITY_ID } from "../model/document";
import type { StitchPreview, FlipPreview } from "../view/overlay";
import type { CAMOperation } from "../cam/types";
import { openToolLibraryDialog } from "./toolLibraryDialog";
import { openLaserPresetsDialog } from "./laserPresetsDialog";
import { CamExportService } from "./camBar/camExportService";
import { requireExportGates } from "./machineSetupDialog";
import { OpEstimateManager } from "./camBar/opEstimateManager";
import { CamHighlighter } from "./camBar/camHighlighter";
import { CamBackplotManager } from "./camBar/camBackplotManager";
import { syncOpColors } from "./camBar/opColors";
import { CamSelectionManager } from "./camBar/camSelectionManager";
import {
  type CamWorkflowContext,
  toolpathsFromLayersWorkflow,
  runMaterialTestWorkflow,
  openFlipWorkflow,
  openStitchWorkflow,
  suggestToolpathsWorkflow,
  imageToTuftingWorkflow,
} from "./camBar/camWorkflows";
import { openOpDialog } from "./camBar/dialog/opDialog";
import { LibraryNotice } from "./camBar/libraryNotice";
import { onLibraryChange } from "../cam/toolLibrary";
import { buildOpItem, buildReliefGroupItem } from "./camBar/opItemBuilder";
import { findReliefPair } from "../cam/reliefOps";
import { opFace } from "../cam/flip";
import { formatDuration } from "../cam/timeEstimate";
import { formatLength } from "../core/units";
import { onLocaleChange, t, tPlural } from "../i18n";

export class CamBar {
  private content!: HTMLElement;
  private opsList!: HTMLElement;
  /** Under the list and always in view: what the job comes to, and what sends it off. */
  private footer!: HTMLElement;
  private summary!: HTMLElement;
  private isCollapsed = false;
  private dragState = { srcIndex: null as number | null, srcCount: 1 };

  private libBtn: HTMLButtonElement | null = null;
  private testBtn: HTMLButtonElement | null = null;
  private presetBtn: HTMLButtonElement | null = null;
  private fromLayersBtn: HTMLButtonElement | null = null;
  private suggestBtn: HTMLButtonElement | null = null;
  private imageTuftBtn: HTMLButtonElement | null = null;
  private stitchBtn: HTMLButtonElement | null = null;
  private nestBtn: HTMLButtonElement | null = null;
  private flipBtn: HTMLButtonElement | null = null;
  private flipRow: HTMLElement | null = null;
  private flipValueEl: HTMLElement | null = null;
  /** The three whose enabled state depends on there being a toolpath to act on. */
  private addBtn: HTMLButtonElement | null = null;
  private selectionNote!: HTMLElement;
  private libraryNotice: LibraryNotice;
  private stopLibraryWatch: () => void;
  private genBtn: HTMLButtonElement | null = null;
  private sendBtn: HTMLButtonElement | null = null;
  private titleEl: HTMLElement | null = null;
  private toggleBtn: HTMLButtonElement | null = null;
  private flipLabel: HTMLElement | null = null;

  private exportService: CamExportService;
  private estimateManager: OpEstimateManager;
  private backplotManager: CamBackplotManager;
  private highlighter: CamHighlighter;
  private selectionManager: CamSelectionManager;
  /** Each toolpath's row in the list. A relief's two passes share one. */
  private rows = new Map<string, HTMLElement>();
  private pressed = false;
  private redrawDue = false;
  private releaseTimer = 0;

  constructor(
    private host: HTMLElement,
    private doc: CADDocument,
    private pushHistory?: () => void,
    private onStitchPreview?: (p: StitchPreview | null) => void,
    private onFlipPreview?: (p: FlipPreview | null) => void,
    private getProjectName?: () => string,
    /** Open Re-nest parts on sheets; it needs the solver and undo, which live with the app. */
    private onRenest?: () => void,
    /** The Add/Edit form has taken the list's place, wants shapes picked, or is gone. */
    private onForm?: (now: "open" | "picking" | "closed") => void,
  ) {
    this.exportService = new CamExportService({
      doc: this.doc,
      getProjectName: this.getProjectName,
      onOpGenerated: (opId, seconds) => this.estimateManager.setCachedById(opId, seconds),
      pushHistory: this.pushHistory,
    });
    this.estimateManager = new OpEstimateManager(this.doc, () => this.exportService.gcodeOpts());
    this.estimateManager.onTimes = () => this.updateSummary();
    // Every op's cutter path on the canvas, backplotted by POSTING it — the
    // same worker and the same options the export uses, so the path drawn is
    // the path in the file. Expanding pattern instances is the generator's job,
    // so a bolt circle backplots all of its holes without anything here knowing
    // that patterns exist. The highlighter only says which one is emphasised.
    this.backplotManager = new CamBackplotManager(this.doc, () => this.exportService.gcodeOpts());
    this.highlighter = new CamHighlighter(this.doc);
    this.selectionManager = new CamSelectionManager();
    this.libraryNotice = new LibraryNotice(this.doc, this.pushHistory, this.getProjectName);
    // An edit in the Tool Library shows here at once, while its dialog is open.
    this.stopLibraryWatch = onLibraryChange(() => this.libraryNotice.refresh());

    this.build();
    // Re-render the ops list whenever the document is replaced (file open, undo/redo).
    doc.onChange(() => this.renderOps());
    onLocaleChange(() => {
      this.relabel();
      // The export-selection button is text the selection manager writes, so a
      // live language switch has to ask it to write again.
      this.selectionManager.updateButton();
      this.renderOps();
    });
  }

  private get workflowContext(): CamWorkflowContext {
    return {
      doc: this.doc,
      pushHistory: this.pushHistory,
      renderOps: () => this.renderOps(),
    };
  }

  private build(): void {
    const header = document.createElement("div");
    header.className = "cam-header";
    const title = document.createElement("div");
    title.className = "cam-title";
    title.textContent = t("cam.title");
    header.appendChild(title);
    this.titleEl = title;
    const toggle = document.createElement("button");
    toggle.className = "cam-toggle";
    toggle.textContent = "›";
    toggle.title = t("common.collapseExpand");
    toggle.addEventListener("click", () => this.toggleCollapse());
    header.appendChild(toggle);
    this.toggleBtn = toggle;
    this.host.appendChild(header);

    // Above the list and outside its scrolling part, so a long job keeps it in view.
    const add = document.createElement("div");
    add.className = "cam-add-strip";
    this.host.appendChild(add);
    // What "+ Add Toolpath" will cut, when shapes are picked. The dialog starts
    // from that selection, so say so before the click rather than after it.
    this.selectionNote = document.createElement("div");
    this.selectionNote.className = "cam-selection-note";
    this.selectionNote.hidden = true;
    add.appendChild(this.selectionNote);
    this.doc.onChange(() => this.updateSelectionNote());
    this.updateSelectionNote();

    const addBtn = document.createElement("button");
    addBtn.className = "cam-add-btn";
    addBtn.textContent = t("cam.addToolpath");
    addBtn.addEventListener("click", () => this.openDialog(null));
    add.appendChild(addBtn);
    this.addBtn = addBtn;

    this.content = document.createElement("div");
    this.content.className = "cam-content";
    this.host.appendChild(this.content);
    this.footer = document.createElement("div");
    this.footer.className = "cam-footer";
    this.host.appendChild(this.footer);
    this.summary = document.createElement("div");
    this.summary.className = "cam-job-summary";
    this.footer.appendChild(this.summary);

    this.opsList = document.createElement("div");
    this.opsList.className = "cam-ops-list";
    this.content.appendChild(this.opsList);
    this.holdWhilePressed();
    this.content.appendChild(this.libraryNotice.root);

    const btnRow = document.createElement("div");
    btnRow.style.cssText = "display:flex;gap:6px;";

    const libBtn = document.createElement("button");
    libBtn.className = "cam-add-btn";
    libBtn.style.flex = "1";
    libBtn.textContent = t("cam.manageTools");
    libBtn.addEventListener("click", () => openToolLibraryDialog(this.doc.displayUnit));
    btnRow.appendChild(libBtn);
    this.libBtn = libBtn;

    const testBtn = document.createElement("button");
    testBtn.className = "cam-add-btn";
    testBtn.style.flex = "1";
    testBtn.textContent = t("cam.materialTest");
    testBtn.title = t("cam.materialTestTip");
    testBtn.addEventListener("click", () => runMaterialTestWorkflow(this.workflowContext));
    btnRow.appendChild(testBtn);
    this.testBtn = testBtn;

    // Housekeeping for the recipes saved out of the toolpath dialog. Sits beside
    // Material Test because that is where the numbers come from: run the grid,
    // save the cell that worked, manage them here.
    const presetBtn = document.createElement("button");
    presetBtn.className = "cam-add-btn cam-presets-btn";
    presetBtn.style.flex = "1";
    presetBtn.textContent = t("cam.presets");
    presetBtn.title = t("cam.presetsTip");
    presetBtn.addEventListener("click", () => openLaserPresetsDialog(this.doc.displayUnit));
    btnRow.appendChild(presetBtn);
    this.presetBtn = presetBtn;

    this.content.appendChild(btnRow);

    // Build the whole job from the layer list — the colour-driven workflow's
    // payoff. Its own full-width row rather than a fifth button in btnRow,
    // which is already tight at four.
    const fromLayersBtn = document.createElement("button");
    fromLayersBtn.className = "cam-add-btn cam-from-layers-btn";
    fromLayersBtn.style.cssText = "width:100%;margin-top:6px;";
    fromLayersBtn.textContent = t("cam.toolpathsFromLayers");
    fromLayersBtn.title = t("cam.toolpathsFromLayersTip");
    fromLayersBtn.addEventListener(
      "click",
      () => void toolpathsFromLayersWorkflow(this.workflowContext),
    );
    this.content.appendChild(fromLayersBtn);
    this.fromLayersBtn = fromLayersBtn;

    // Mill only: a laser builds its job from its layers, the button above.
    const suggestBtn = document.createElement("button");
    suggestBtn.className = "cam-add-btn cam-suggest-btn";
    suggestBtn.style.cssText = "width:100%;margin-top:6px;";
    suggestBtn.textContent = t("cam.suggestToolpaths");
    suggestBtn.title = t("cam.suggestToolpathsTip");
    suggestBtn.addEventListener("click", () => suggestToolpathsWorkflow(this.workflowContext));
    this.content.appendChild(suggestBtn);
    this.suggestBtn = suggestBtn;

    // Tufting only: a picture in, a yarn per colour out.
    const imageTuftBtn = document.createElement("button");
    imageTuftBtn.className = "cam-add-btn cam-image-tuft-btn";
    imageTuftBtn.style.cssText = "width:100%;margin-top:6px;";
    imageTuftBtn.textContent = t("cam.imageToTufting");
    imageTuftBtn.title = t("cam.imageToTuftingTip");
    imageTuftBtn.addEventListener("click", () => imageToTuftingWorkflow(this.workflowContext));
    this.content.appendChild(imageTuftBtn);
    this.imageTuftBtn = imageTuftBtn;

    // Double-sided machining: a job setting, above the export separator.
    if (this.onFlipPreview) this.buildFlipRow();

    // What is ticked goes first: ticking a toolpath has to show where the ticks lead.
    this.selectionManager.createButton(this.footer, (selectedIds) => {
      void this.exportService.exportSelected(selectedIds);
    });
    this.selectionManager.createSendButton(this.footer, (selectedIds) => {
      void this.exportService.sendSelected(selectedIds);
    });

    const genBtn = document.createElement("button");
    genBtn.className = "cam-gen-btn";
    genBtn.textContent = t("cam.generateGcode");
    genBtn.addEventListener("click", () => void this.exportService.generate());
    this.footer.appendChild(genBtn);
    this.genBtn = genBtn;

    const sendBtn = document.createElement("button");
    sendBtn.className = "cam-add-btn";
    sendBtn.textContent = t("cam.sendGcode");
    sendBtn.title = t("cam.sendGcodeTip");
    sendBtn.addEventListener("click", () => void this.exportService.sendToMachine());
    this.footer.appendChild(sendBtn);
    this.sendBtn = sendBtn;

    const sep = document.createElement("div");
    sep.className = "cam-sep";
    this.content.appendChild(sep);

    // Below the separator: a job split over several sheets or several tiles. Two-sided
    // is a job SETTING — it is stored on the document, tags operations with a face, and
    // decides what Generate G-code produces — so it sits above it with the rest of the
    // setup (see `buildFlipRow`), and never looks like one of these buttons.
    if (this.onRenest) {
      const nestBtn = document.createElement("button");
      nestBtn.className = "cam-add-btn";
      nestBtn.style.cssText = "width:100%;margin-top:6px;";
      nestBtn.textContent = t("nest.button");
      nestBtn.title = t("nest.buttonTip");
      nestBtn.addEventListener("click", () => this.onRenest?.());
      this.content.appendChild(nestBtn);
      this.nestBtn = nestBtn;
    }

    if (this.onStitchPreview) {
      const stitchBtn = document.createElement("button");
      stitchBtn.className = "cam-add-btn";
      stitchBtn.style.cssText = "width:100%;margin-top:6px;";
      stitchBtn.textContent = t("cam.exportTiles");
      stitchBtn.title = t("cam.exportTilesTip");
      stitchBtn.addEventListener("click", async () => {
        // Tiles are programs leaving the app, like any export.
        if (!(await requireExportGates(this.doc))) return;
        openStitchWorkflow(
          this.doc,
          this.exportService.gcodeOpts(),
          this.exportService.projectName(),
          this.onStitchPreview,
        );
      });
      this.content.appendChild(stitchBtn);
      this.stitchBtn = stitchBtn;
    }

    // Last, not first: renderOps() also decides which machine-kind-specific
    // buttons are shown, so running it before they exist left every one of them
    // at its default visibility until the first document change happened to
    // correct it — "Manage Tools" visible on a laser, "Material Test" on a mill.
    this.renderOps();
  }

  /**
   * The two-sided row: what the setting currently IS, and a way to change it.
   *
   * It was a button reading "Two-sided (flip)…" that looked exactly the same
   * whether the job was two-sided or not. Opening the Flip Spacer Block example
   * — a document whose whole point is the flip, with two operations badged for
   * the bottom face and a Side A / Side B toggle in the 3-D preview — the one
   * control named after the feature said nothing about it being on.
   *
   * A setting shows its value. The value here is worth stating in full, because
   * the two facts that decide whether the flipped part lines up are the mirror
   * axis and the registration method, and both are easy to set and forget.
   */
  private buildFlipRow(): void {
    const row = document.createElement("div");
    row.className = "cam-setting-row";

    const label = document.createElement("span");
    label.className = "cam-setting-label";
    label.textContent = t("cam.twoSided");
    this.flipLabel = label;

    const value = document.createElement("span");
    value.className = "cam-setting-value";

    const btn = document.createElement("button");
    btn.className = "cam-setting-btn";
    btn.addEventListener("click", () => {
      openFlipWorkflow(this.workflowContext, this.onFlipPreview);
    });

    row.append(label, value, btn);
    this.content.appendChild(row);
    this.flipRow = row;
    this.flipValueEl = value;
    this.flipBtn = btn;
  }

  /** Reflect `doc.flip` into the two-sided row. */
  private refreshFlipRow(): void {
    if (!this.flipValueEl || !this.flipBtn || !this.flipRow) return;
    const flip = this.doc.flip;
    this.flipRow.classList.toggle("cam-setting-on", !!flip);
    if (!flip) {
      this.flipValueEl.textContent = t("cam.twoSidedOff");
      this.flipBtn.textContent = t("cam.twoSidedSetup");
      this.flipRow.title = t("cam.twoSidedTipOff");
      return;
    }
    const bottom = this.doc.operations.filter((op) => opFace(op) === "bottom").length;
    const axis = flip.axis === "h" ? t("cam.flipAxisH") : t("cam.flipAxisV");
    const reg =
      flip.registration === "pins"
        ? t("cam.flipPins", { d: formatLength(flip.pinDiameter, this.doc.displayUnit) })
        : t("cam.flipNoPins");
    this.flipValueEl.textContent = t("cam.flipOn", { reg });
    this.flipBtn.textContent = t("cam.twoSidedEdit");
    // The count is the thing that catches a half-finished setup: two-sided is
    // on, and nothing is assigned to the second side.
    this.flipRow.title =
      t("cam.flipTipOn", { axis, reg }) +
      (bottom === 0
        ? t("cam.flipNoBottom")
        : // The verb agrees too: "1 toolpath cuts", "2 toolpaths cut".
          tPlural("cam.flipBottomCount", bottom));
  }

  private updateModeButtons(): void {
    this.refreshFlipRow();
    // Both handlers below require a flat MILL, but this only hid them for a
    // rotary — so on a laser document "Tile" and "Two-sided" were visible,
    // enabled, and refused with a toast every time they were clicked. Match the
    // gate the handlers actually apply: a button that cannot work should not be
    // offered.
    const millOnly = this.doc.machineKind === "mill";
    if (this.stitchBtn) this.stitchBtn.style.display = millOnly ? "" : "none";
    if (this.nestBtn) this.nestBtn.style.display = this.doc.isRotary || this.doc.isTufting ? "none" : "";
    if (this.flipRow) this.flipRow.style.display = millOnly ? "" : "none";
  }

  // --- list rendering --------------------------------------------------------
  /**
   * One primary action, and nothing offered that cannot run.
   *
   * The panel used to paint every button in the same accent fill — six of them
   * on an empty document, all enabled, with "Generate G-code" the largest and
   * boldest thing on it directly above an empty state reading "No toolpaths
   * yet". Clicking it did answer, correctly, with "Add at least one toolpath
   * first." — as a toast at the bottom-centre of the canvas, roughly 800px from
   * the button pressed. The panel was asking to be told what it already knew.
   *
   * So: the downstream actions are disabled until there is something to act on
   * and say why on themselves, and the single accent fill moves to whichever
   * action is actually next — "+ Add Toolpath" while the list is empty,
   * "Generate G-code" once it is not. `title` carries the reason because these
   * are desktop controls; the empty state below says the same thing in prose
   * for anyone who never hovers.
   */
  relabel(): void {
    if (this.titleEl) this.titleEl.textContent = t("cam.title");
    if (this.toggleBtn) this.toggleBtn.title = t("common.collapseExpand");
    if (this.addBtn) this.addBtn.textContent = t("cam.addToolpath");
    if (this.libBtn) this.libBtn.textContent = t("cam.manageTools");
    if (this.testBtn) {
      this.testBtn.textContent = t("cam.materialTest");
      this.testBtn.title = t("cam.materialTestTip");
    }
    if (this.presetBtn) {
      this.presetBtn.textContent = t("cam.presets");
      this.presetBtn.title = t("cam.presetsTip");
    }
    if (this.fromLayersBtn) {
      this.fromLayersBtn.textContent = t("cam.toolpathsFromLayers");
      this.fromLayersBtn.title = t("cam.toolpathsFromLayersTip");
    }
    if (this.imageTuftBtn) {
      this.imageTuftBtn.textContent = t("cam.imageToTufting");
      this.imageTuftBtn.title = t("cam.imageToTuftingTip");
    }
    if (this.suggestBtn) {
      this.suggestBtn.textContent = t("cam.suggestToolpaths");
      this.suggestBtn.title = t("cam.suggestToolpathsTip");
    }
    if (this.genBtn) {
      this.genBtn.textContent = t("cam.generateGcode");
      this.genBtn.dataset.tipOwn = "";
    }
    if (this.sendBtn) {
      this.sendBtn.textContent = t("cam.sendGcode");
      this.sendBtn.dataset.tipOwn = t("cam.sendGcodeTip");
    }
    if (this.nestBtn) {
      this.nestBtn.textContent = t("nest.button");
      this.nestBtn.title = t("nest.buttonTip");
    }
    if (this.stitchBtn) {
      this.stitchBtn.textContent = t("cam.exportTiles");
      this.stitchBtn.dataset.tipOwn = t("cam.exportTilesTip");
    }
    if (this.flipLabel) this.flipLabel.textContent = t("cam.twoSided");
    this.updateActionState();
    this.refreshFlipRow();
  }

  /**
   * The downstream buttons (Generate G-code, Send to machine, Export as tiles) need
   * an operation to work on — without one they used to crash with "cannot read
   * properties of undefined (reading 'kind')" or generate empty files with "no
   * operations yet".
   *
   * Clicking it did answer, correctly, with "Add at least one toolpath
   * first." — as a toast at the bottom-centre of the canvas, roughly 800px from
   * the button pressed. The panel was asking to be told what it already knew.
   *
   * So: the downstream actions are disabled until there is something to act on
   * and say why on themselves, and the single accent fill moves to whichever
   * action is actually next — "+ Add Toolpath" while the list is empty,
   * "Generate G-code" once it is not. `title` carries the reason because these
   * are desktop controls; the empty state below says the same thing in prose
   * for anyone who never hovers.
   */
  private updateActionState(): void {
    const hasOps = this.doc.operations.length > 0;
    const why = t("cam.addOpFirst");

    // Two-sided is NOT in this list. `openFlipWorkflow` has no op-count
    // precondition — only a machine-kind one — and the order of work runs the
    // other way: you cannot assign an operation to the bottom face until the
    // job is two-sided, so requiring an operation first was backwards. Tiling
    // does refuse an empty list (`openStitchWorkflow`), so it stays.
    for (const btn of [this.genBtn, this.sendBtn, this.stitchBtn]) {
      if (!btn) continue;
      btn.disabled = !hasOps;
      // Restore the button's own explanation when it is usable again, rather
      // than leaving the refusal on a control that no longer refuses.
      const own = btn.dataset.tipOwn ?? btn.title;
      if (btn.dataset.tipOwn === undefined) btn.dataset.tipOwn = own;
      btn.title = hasOps ? (btn.dataset.tipOwn ?? "") : why;
    }

    // The accent fill is the "do this next" signal, so exactly one carries it.
    this.addBtn?.classList.toggle("cam-btn-primary", !hasOps);
    this.genBtn?.classList.toggle("cam-btn-primary", hasOps);
  }

  /**
   * Re-render the panel, then bring the two background jobs up to date.
   *
   * They live out here rather than at the foot of `renderOpsList` because that
   * method returns early on an empty list, and the empty list is exactly when
   * the canvas most needs telling: deleting the last toolpath left its cutter
   * path on the drawing, for a document that no longer had an operation to
   * explain it. Anything that must run on EVERY render belongs here.
   */
  private renderOps(): void {
    // Before anything reads a colour: hand one to every new operation and take
    // back the ones whose operation is gone. See opColors.ts — a toolpath's
    // colour follows the toolpath, not its position in the list.
    syncOpColors(this.doc);
    this.renderOpsList();
    this.updateSummary();
    this.libraryNotice.refresh();
    this.estimateManager.scheduleOpEstimates();
    this.backplotManager.refresh();
  }

  /** "5 toolpaths · 2 tools · ~13 min". The time waits until every toolpath has one. */
  private updateSummary(): void {
    const ops = this.doc.operations;
    this.summary.hidden = ops.length === 0;
    if (ops.length === 0) return;
    const parts = [tPlural("welcome.toolpathCount", ops.length)];
    // A beam and a tufting gun are never changed.
    if (!this.doc.isLaser && !this.doc.isTufting)
      parts.push(tPlural("cam.jobTools", new Set(ops.map((o) => o.toolNumber)).size));
    const seconds = this.estimateManager.totalSeconds();
    if (seconds) parts.push(`~${formatDuration(seconds)}`);
    this.summary.textContent = parts.join(" · ");
    this.summary.title = seconds ? t("cam.jobTimeTip") : "";
  }

  /**
   * Hold the list still while a mouse button is down in it. Times and paths arrive whenever
   * they are ready, and a row replaced between press and release never gets its click.
   */
  private holdWhilePressed(): void {
    this.opsList.addEventListener("pointerdown", () => {
      window.clearTimeout(this.releaseTimer); // of the first click of a quick double one
      this.pressed = true;
      const ends = ["pointerup", "pointercancel", "dragend"];
      const letGo = () => {
        for (const end of ends) window.removeEventListener(end, letGo);
        // The click comes after this event, and before a timer.
        this.releaseTimer = window.setTimeout(() => {
          this.pressed = false;
          if (this.redrawDue) this.renderOpsList();
        }, 0);
      };
      for (const end of ends) window.addEventListener(end, letGo);
    });
  }

  private renderOpsList(): void {
    this.redrawDue = this.pressed;
    if (this.pressed) return;
    // Tools (end mills / V-bits) are a milling concept — hide "Manage Tools" for
    // a laser and show "Material Test" instead. Re-evaluated here so it follows a
    // machine-type change.
    const laser = this.doc.isLaser;
    // A tufting gun has no cutters and no suggestion rules: its toolpaths are
    // two types, picked in the toolpath dialog.
    const tufting = this.doc.isTufting;
    if (this.libBtn) this.libBtn.style.display = laser || tufting ? "none" : "";
    if (this.testBtn) this.testBtn.style.display = laser ? "" : "none";
    if (this.presetBtn) this.presetBtn.style.display = laser ? "" : "none";
    if (this.fromLayersBtn) this.fromLayersBtn.style.display = laser ? "" : "none";
    if (this.suggestBtn) this.suggestBtn.style.display = laser || tufting ? "none" : "";
    if (this.imageTuftBtn) this.imageTuftBtn.style.display = tufting ? "" : "none";
    // Tile/Two-sided are flat-mill-only — hidden for a rotary job.
    this.updateModeButtons();
    // Before the empty-list return below, not after: this is the state the
    // EMPTY panel most needs to be right about.
    this.updateActionState();

    // Drop selections for ops that no longer exist (deleted).
    const live = new Set(this.doc.operations.map((o) => o.id));
    this.selectionManager.syncWithLiveOps(live);

    this.opsList.innerHTML = "";
    this.rows.clear();
    this.estimateManager.clearElements();

    if (this.doc.operations.length === 0) {
      const empty = document.createElement("div");
      empty.className = "empty-state cam-ops-empty";
      // No "+ Add Toolpath" button here — the persistent one just above the list
      // is always present, so an empty state used to show TWO identical buttons.
      empty.innerHTML = `
        <div class="empty-icon">⬚</div>
        <div>${t("cam.emptyState")}</div>
      `;
      this.opsList.appendChild(empty);
      return;
    }

    const opItemCtx = {
      doc: this.doc,
      opsList: this.opsList,
      selectedOpIds: this.selectionManager.selectedOpIds,
      highlightedOpId: this.highlighter.currentId,
      dragState: this.dragState,
      estimateManager: this.estimateManager,
      onHighlightOp: (id: string | null) => {
        this.highlighter.highlightOp(id);
        this.renderOps();
      },
      onToggleSelectOp: (id: string, selected: boolean) => {
        this.selectionManager.toggle(id, selected);
      },
      onToggleOpVisibility: (id: string) => {
        const hidden = this.doc.hiddenBackplotOpIds;
        if (hidden.has(id)) hidden.delete(id);
        else hidden.add(id);
        // onChange → renderOps re-renders the card and refreshes the backplots.
        this.doc.emitViewChange();
      },
      onToggleOpsVisibility: (ids: string[]) => {
        const hidden = this.doc.hiddenBackplotOpIds;
        const allHidden = ids.every((id) => hidden.has(id));
        for (const id of ids) {
          if (allHidden) hidden.delete(id);
          else hidden.add(id);
        }
        this.doc.emitViewChange();
      },
      onEditOp: (op: CAMOperation) => this.openDialog(op),
      onDeleteOp: (op: CAMOperation) => {
        this.pushHistory?.();
        if (this.highlighter.currentId === op.id) this.highlighter.highlightOp(null);
        this.doc.operations = this.doc.operations.filter((o) => o.id !== op.id);
        this.doc.emitChange();
        this.renderOps();
      },
      onDeleteOps: (ops: CAMOperation[]) => {
        if (ops.length === 0) return;
        this.pushHistory?.();
        const ids = new Set(ops.map((o) => o.id));
        for (const op of ops) {
          if (this.highlighter.currentId === op.id) this.highlighter.highlightOp(null);
        }
        this.doc.operations = this.doc.operations.filter((o) => !ids.has(o.id));
        this.doc.emitChange();
        this.renderOps();
      },
      onExportOp: (op: CAMOperation, index: number) => {
        void this.exportService.exportSingleOp(op, index);
      },
      onExportOps: (ops: CAMOperation[], name: string) => {
        void this.exportService.exportOps(ops, name, {
          what: `${ops.length} toolpaths`,
        });
      },
      onReorderOps: (
        srcIndex: number,
        srcCount: number,
        destIndex: number,
        destCount: number,
        insertBefore: boolean,
      ) => {
        const ops = [...this.doc.operations];
        const moved = ops.splice(srcIndex, srcCount);
        // Recompute the target's position after the removal, then land the moved
        // run before or after the *whole* target (destCount covers a relief pair).
        let tgt = destIndex;
        if (srcIndex < destIndex) tgt -= srcCount;
        ops.splice(insertBefore ? tgt : tgt + destCount, 0, ...moved);
        this.pushHistory?.();
        this.doc.operations = ops;
        this.doc.emitChange();
        this.renderOps();
      },
    };

    for (let i = 0; i < this.doc.operations.length; i++) {
      const op = this.doc.operations[i];
      let item: HTMLElement;
      let groupedFinish: CAMOperation | null = null;
      // A relief job is two adjacent ops (rough + finish). Present them as one
      // parent card with child rows; the pair stays together when reordered.
      if (op.type === "relief-rough") {
        const finish = findReliefPair(op, this.doc);
        if (finish && this.doc.operations[i + 1] === finish) {
          item = buildReliefGroupItem(op, finish, i, opItemCtx);
          groupedFinish = finish;
          i++;
        } else {
          item = buildOpItem(op, i, opItemCtx);
        }
      } else {
        item = buildOpItem(op, i, opItemCtx);
      }
      if (
        op.id === this.highlighter.currentId ||
        groupedFinish?.id === this.highlighter.currentId
      ) {
        item.classList.add("tp-op-active");
      }
      this.opsList.appendChild(item);
      this.rows.set(op.id, item);
      if (groupedFinish) this.rows.set(groupedFinish.id, item);
    }
  }

  // --- dialog ----------------------------------------------------------------
  /** The note above "+ Add Toolpath": how many shapes the new toolpath will start from. */
  private updateSelectionNote(): void {
    const picked = this.doc.entities.filter(
      (e) => e.selected && !e.isConstruction && e.id !== ORIGIN_ENTITY_ID,
    ).length;
    this.selectionNote.hidden = picked === 0;
    this.selectionNote.textContent = t("panels.selectionNote", { n: picked });
  }

  /** Add or edit a toolpath, in the place of the list. */
  private openDialog(existing: CAMOperation | null): void {
    const scrolled = this.content.scrollTop;
    openOpDialog({
      doc: this.doc,
      existing,
      panel: this.host,
      pushHistory: this.pushHistory,
      renderOps: () => this.renderOps(),
      highlightOp: (op) => {
        this.highlighter.highlightOp(op?.id ?? null);
        this.renderOps();
      },
      // Back to the list where it was, with the toolpath in view.
      onClosed: (id) => {
        this.content.scrollTop = scrolled;
        this.rows.get(id ?? "")?.scrollIntoView({ block: "nearest" });
        this.onForm?.("closed");
      },
      onPicking: () => this.onForm?.("picking"),
    });
    this.onForm?.("open");
  }

  /**
   * Stop the panel's background work.
   *
   * The panel owns two debounced timers — the per-op run-time estimates and the
   * canvas backplots — and both outlive the call that scheduled them. Anything
   * that drops the panel has to stop them, or they fire against a document and
   * a `window` that are no longer there.
   */
  public dispose(): void {
    this.stopLibraryWatch();
    window.clearTimeout(this.releaseTimer);
    this.estimateManager.dispose();
    this.backplotManager.dispose();
  }

  private toggleCollapse(): void {
    this.isCollapsed = !this.isCollapsed;
    this.host.classList.toggle("collapsed", this.isCollapsed);
  }
}
