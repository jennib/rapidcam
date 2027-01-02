import { track } from "../analytics";
import { coverageSmoothingTolMM, traceImageOutline } from "../cam/imageTrace";
import { insertIndexForNewOp, type LintFix } from "../cam/lint";
import type { PostResult } from "../cam/postPrograms";
import { disclaimerAccepted } from "../core/disclaimer";
import { requireSafetyAgreement } from "../ui/disclaimerDialog";
import { machineSetupNeeded, requireMachineSetup } from "../ui/machineSetupDialog";
import { hasSilhouette } from "../cam/stlHeightfield";
import { isFontResolvable } from "../core/fontManager";
import type { Vec2 } from "../core/vec2";
import type { ParamSpec } from "../generators/sketch";
import {
  adjustGrey,
  decodeImageFile,
  isImageResolvable,
  registerGrey,
  registerHeightfield,
} from "../core/imageManager";
import { getBed } from "../core/prefs";
import { selectionBounds } from "../core/transform";
import { formatLength, formatLengthWithUnit, MM_PER_INCH } from "../core/units";
import type { CAMOperation } from "../cam/types";
import { loadLibrary } from "../cam/toolLibrary";
import { assignToolNumbers, buildOp } from "../generators/suggestOps";
import { t, tPlural } from "../i18n";
import { withMod } from "../shell/platformKeys";
import { unreadableConstraintTypes } from "../model/constraints";
import { unreadableDimensionTypes } from "../model/dimensions";
import {
  type CADDocument,
  type DocSnapshot,
  deriveSheet,
  entitiesWithNaNGeometry,
  entitiesWithNullFields,
  entityFromSnapshot,
  type EntitySnapshot,
  isLaser,
  isTufting,
  isRotary,
  ORIGIN_ENTITY_ID,
  stockBox,
  stockFootprint,
  unreadableEntityTypes,
} from "../model/document";
import { type Bounds, type Entity, PolylineEntity, RasterImageEntity, TextEntity } from "../model/entities";
import { History } from "../model/history";
import { uniqueId } from "../model/ids";
import { gcodeOptionsFromPrefs } from "../ui/camBar/gcodeOptions";
import { copyToClipboard } from "../ui/clipboard";
import { showError } from "../ui/errorNotice";
import { localizedOpenFileText } from "../ui/fileText";
import { partNameText } from "../ui/generatorLabels";
import { openImageAdjustDialog } from "../ui/imageAdjustDialog";
import { openImageTraceDialog } from "../ui/imageTraceDialog";
import { choosePictureUse } from "../ui/pictureUseDialog";
import {
  chooseDxfUnits,
  chooseImportScale,
  recommendDxfUnit,
  recommendSvgScale,
} from "../ui/importScaleDialog";
import { confirmDialog, promptDialog } from "../ui/modal";
import { openNewProjectDialog } from "../ui/newProjectDialog";
import { openSTLImportDialog, type STLJob } from "../ui/stlImportDialog";
import { isBlankDrawing } from "../ui/startHint";
import { imageToolpaths } from "../ui/camBar/dialog/opFromState";
import { overlapsStock } from "../tools/stockPlacement";
import { toast } from "../ui/toast";
import { classifyDrop, type DropKind } from "../ui/fileDrop";
import { closeWelcomeScreen } from "../ui/welcomeScreen";
import { clearDraft as dropDraft, getDraftMeta, loadDraft, saveDraft } from "./draftStore";
import { exportDxf } from "./dxfExport";
import { importDxf } from "./dxfImport";
import {
  type DxfDiagnostic,
  diagnoseImportedEntities,
  joinImportedCorners,
  repairImportedEntities,
  summarizeDiagnostics,
  summarizeRepairs,
} from "./dxfRepair";
import type { ExampleEntry } from "./examples";
import type { RcamFile, RecentEntry } from "./fileio";
import {
  applyFile,
  damagedList,
  damagedNumbers,
  openFile,
  parseRcam,
  pushRecent,
  downloadCopy,
  saveFile,
  serializeDoc,
} from "./fileio";
import { forgetHubOrigin, ownedHubDesign, rememberHubOrigin, rememberOwnedDesign } from "./hubLink";
import { openMyDesign, type MyDesignSummary } from "./rcamhub";
import { setStockSize, stockForModel, stockIsUnchosen } from "./modelStock";
import { pickAnyFile } from "./pickAnyFile";
import { centerOn, fitPicture, placementTarget } from "./placement";
import { loadRecentPayload } from "./recentsStore";
import { buildDesignLink } from "./shareLink";
import { exportSTL, type StlExportOptions } from "./stlExport";
import { parseSTL } from "./stlImport";
import { exportSvg } from "./svgExport";
import { importSvg } from "./svgImport";

export interface ProjectManagerCallbacks {
  onDocumentChange: () => void;
  /**
   * The unsaved-changes flag changed. Saving does not touch the document, so
   * the chrome's `doc.onChange` refresh never hears about it — see
   * {@link ProjectManager.notifyDirtyChanged}.
   */
  onDirtyChanged: () => void;
  onSolve: () => void;
  onFitView: () => void;
  /** Toolpaths arrived with an import: bring their list to the front. */
  onToolpathsAdded?: () => void;
  /** The stock was changed from outside the Stock boxes: what follows its size has to. */
  onStockChanged?: () => void;
  /** The document is about to change under any open editor. `swap`: for another one altogether. */
  onCloseEditors: (swap: boolean) => void;
  /** A file was opened: not a new project, an undo, or a draft put back. */
  /** The blank drawing of a new project is ready, and nothing of it has been shown. */
  onNewProject?: () => void;
  onOpened?: () => void;
  /** Highlight located DXF-import problems on the canvas (null clears them). */
  onDiagnostics: (diags: DxfDiagnostic[] | null) => void;
}

/** One built-in generator's schema — {@link ProjectManager.listGenerators}. */
export interface LiveGeneratorSummary {
  id: string;
  name: string;
  description: string;
  placement: "centre" | "stock" | "part";
  params: ParamSpec[];
}

/** One generator-built feature already on the document — {@link ProjectManager.listFeatures}. */
export interface LiveFeatureSummary {
  id: string;
  generatorId: string;
  generatorName: string | null;
  params: Record<string, number>;
  entityCount: number;
}

/** {@link ProjectManager.runGenerator}'s result. */
export type LiveGeneratorRunResult =
  | {
      ok: true;
      featureId: string;
      generatorId: string;
      entityCount: number;
      operationCount: number;
      params: Record<string, number>;
      unknownParams?: string[];
    }
  | { ok: false; error: string };

/** {@link ProjectManager.regenerateFeature}'s result. */
export type LiveFeatureRegenResult =
  | {
      ok: true;
      featureId: string;
      params: Record<string, number>;
      entityCount: number;
      /** Toolpaths added for cuts the part did not have before. */
      addedToolpaths?: string[];
      unknownParams?: string[];
    }
  | { ok: false; error: string };

/**
 * One entity to create — {@link ProjectManager.createEntity}, the desktop MCP
 * live server's `create_entity` tool. Narrowed to the five drawable
 * primitives, no point/ellipse/polybezier/text/image and none of a
 * polyline's corner-radius/pattern extras. `closed` is required (not
 * optional) so this type-checks directly against `EntitySnapshot`'s polyline
 * member, which requires it — the MCP-side zod schema defaults it to
 * `false` for a caller who omits it.
 */
export type LiveEntitySpec =
  | { type: "line"; a: Vec2; b: Vec2 }
  | { type: "circle"; center: Vec2; radius: number }
  | { type: "rectangle"; p0: Vec2; p1: Vec2 }
  | { type: "arc"; center: Vec2; radius: number; startAngle: number; endAngle: number }
  | { type: "polyline"; points: Vec2[]; closed: boolean };

/** {@link ProjectManager.createEntity}'s result. */
export type LiveCreateEntityResult =
  | { ok: true; entityId: string; type: LiveEntitySpec["type"]; bounds: Bounds }
  | { ok: false; error: string };

/** {@link ProjectManager.liveUndoRedo}'s result. */
export interface LiveUndoRedoResult {
  ok: boolean;
  entityCount: number;
}

/**
 * Ask the browser for one file of the given `accept` types. Resolves null when the
 * picker is dismissed.
 */
function pickFile(accept: string): Promise<File | null> {
  const input = document.createElement("input");
  input.type = "file";
  input.accept = accept;
  return new Promise<File | null>((resolve) => {
    let settled = false;
    const settle = (v: File | null) => {
      if (!settled) {
        settled = true;
        resolve(v);
      }
    };
    // `cancel` = picker dismissed with no file; avoids the focus+timeout race
    // that could drop a real selection (see openFile in fileio.ts).
    input.addEventListener("cancel", () => settle(null));
    input.addEventListener("change", () => settle(input.files?.[0] ?? null));
    input.click();
  });
}

export class ProjectManager {
  history = new History<DocSnapshot>();
  currentFileName = t("topbar.untitled");
  currentFileHandle: FileSystemFileHandle | null = null;
  private isDocumentLoading = false;
  isDirty = false;

  private autosaveTimeout: number | null = null;
  /** Latches once autosave loses its file grant, so the warning is said once. */
  private autosaveToFileFailed = false;
  /** See {@link allowLeaving}. */
  private leavingAllowed = false;
  /** Counts edits and documents opened: "is this still what I started saving?" */
  private revision = 0;
  /** Counts documents opened: "is this still the same project?" */
  private documentNo = 0;
  /** The last file write, settled or not. Writes go one after the other: see {@link writeToHandle}. */
  private lastWrite: Promise<unknown> = Promise.resolve();

  constructor(
    private doc: CADDocument,
    private cb: ProjectManagerCallbacks,
  ) {
    // A transient emission is the toolpath highlight or the region-pick
    // shading — view state that lives on the document but is not written to the
    // file. It must not dirty the project or wake autosave; see
    // `CADDocument.emitViewChange`.
    this.doc.onChange((transient) => {
      if (transient) return;
      this.revision++;
      this.markDirty();
      this.scheduleAutosave();
    });
    this.updateTitle();
  }

  // --- title / dirty flag ---
  /**
   * The browser tab is where the open file's name lives — there is no copy of it
   * in the app chrome.
   *
   * The unsaved marker leads rather than trails. A browser truncates a tab title
   * from the RIGHT and shows very few characters when several tabs are open, so
   * a trailing `*` is the first thing to disappear — precisely when the user is
   * scanning tabs to find the one with unsaved work. `●` reads at small sizes
   * where `*` (which sits high and thin) does not.
   */
  updateTitle(): void {
    const name = this.currentFileName;
    document.title = this.isDirty ? `● ${name} — RapidCAM` : `${name} — RapidCAM`;
  }

  /**
   * Every sink of "is there unsaved work", in one place.
   *
   * There are two — the browser tab and the top bar's name readout — and only
   * the tab was ever told. The top bar renders its `●` on `doc.onChange`, and a
   * save changes no document, so after a successful save-in-place the marker
   * sat there saying "unsaved" until the next edit happened to repaint it. With
   * no picker to see either (that is what saving in place MEANS), the whole
   * visible result of Ctrl+S was: nothing. It read as a save that failed.
   *
   * So the setters below do not call `updateTitle` directly. They announce the
   * fact, and this is the list of who needs to hear it — which is the shape
   * that stops the next sink from being the one nobody wires up.
   */
  private notifyDirtyChanged(): void {
    this.updateTitle();
    this.cb.onDirtyChanged();
  }

  markDirty(): void {
    if (this.isDocumentLoading) return;
    if (this.isDirty) return;
    this.isDirty = true;
    this.notifyDirtyChanged();
  }

  /**
   * Another project has taken the place of the one that was open. A save of the old one
   * may still be running, and an autosave of it may be waiting: neither may touch this one.
   */
  private documentReplaced(): void {
    this.documentNo++;
    this.revision++;
    if (this.autosaveTimeout !== null) {
      clearTimeout(this.autosaveTimeout);
      this.autosaveTimeout = null;
    }
  }

  markClean(): void {
    this.isDirty = false;
    this.notifyDirtyChanged();
  }

  // --- history ---
  pushHistory = (snap?: DocSnapshot): void => {
    this.history.push(snap ?? this.doc.snapshot());
  };

  /**
   * A live-tool edit failed part-way. If it still changed the document, that change must be
   * undoable; if it changed nothing, leave history alone — a push clears the redo stack, so
   * recording an edit that did not happen would throw away what the user could redo.
   */
  private keepUndoIfChanged(before: DocSnapshot): void {
    if (JSON.stringify(this.doc.snapshot()) !== JSON.stringify(before)) this.pushHistory(before);
  }

  undoRedo(dir: "undo" | "redo"): void {
    const snap =
      dir === "undo"
        ? this.history.undo(this.doc.snapshot())
        : this.history.redo(this.doc.snapshot());
    if (!snap) return;
    this.cb.onCloseEditors(false);
    this.doc.restore(snap);
    this.cb.onSolve();
  }

  /**
   * {@link undoRedo}, reporting back whether there was anything to undo/redo
   * — the desktop MCP live server's `undo`/`redo` tools. Every mutating live
   * tool (`create_entity`, `run_generator`, ...) pushes onto this same
   * `history` stack via {@link pushHistory}, so this reverts/reapplies
   * whatever the single most recent change was, agent- or human-made —
   * exactly Ctrl+Z's own behavior, not scoped to "only what the agent did."
   */
  liveUndoRedo(dir: "undo" | "redo"): LiveUndoRedoResult {
    const available = dir === "undo" ? this.history.canUndo : this.history.canRedo;
    if (!available) return { ok: false, entityCount: this.doc.entities.length };
    this.undoRedo(dir);
    return { ok: true, entityCount: this.doc.entities.length };
  }

  // --- file operations ---
  fileNew(): void {
    // The discard confirmation now lives inside the dialog as an inline warning
    // (shown only when there's real work), so Cancel truly loses nothing and the
    // drawing is discarded only on Create Project.
    this.openSetupDialog();
  }

  openSetupDialog(): void {
    openNewProjectDialog(
      {
        // A new project is not the old one renamed: the drawing below is about
        // to be cleared, so carrying its name over names a blank document after
        // work it no longer contains — and, because the posted program's file
        // name is built from it, ships `OldPart_all_<date>.nc` to the machine
        // for a different part. Fresh, like Fusion's "Untitled" and AutoCAD's
        // "Drawing1"; the field is editable, so keeping the old name is one
        // keystroke rather than the default.
        name: t("topbar.untitled"),
      },
      (cfg) => {
        this.isDocumentLoading = true;
        this.history = new History<DocSnapshot>();
        this.cb.onCloseEditors(true);
        this.doc.clear();
        this.doc.stockThickness = cfg.stockThickness;
        this.doc.displayUnit = cfg.displayUnit;
        this.doc.origin = { ...cfg.origin };
        this.doc.machineKind = cfg.machineKind;
        // No toolpaths yet, so nothing to rewrite: the tools the job takes on
        // from here get the material's numbers on the way in (`adoptTool`).
        this.doc.material = cfg.material;
        this.doc.rotary = cfg.rotary ?? null;
        // What the dialog asks for under "Stock" IS the stock. It used to land on
        // doc.canvas (the sheet) — self-consistent under the old model, where a
        // null stockRect meant "stock fills the sheet", but wrong now that the
        // sheet is derived: you would get a sheet exactly the size of the blank,
        // with no room to draw the clamps that overhang it.
        //
        // A rotary job keeps the old assignment: cfg.width/height are the cylinder
        // length and its circumference, and the canvas IS that unrolled surface,
        // so there is no separate blank to position and nothing to derive.
        if (isRotary(cfg.machineKind)) {
          this.doc.canvas = { width: cfg.width, height: cfg.height };
          this.doc.stockRect = null;
        } else {
          this.doc.stockRect = { x: 0, y: 0, width: cfg.width, height: cfg.height };
          const sheet = deriveSheet(this.doc, getBed());
          if (sheet) this.doc.canvas = { ...sheet };
          // Centre the blank on the generated sheet so the margin is even and
          // there is equal room for hold-downs on every side. That evenness is
          // the whole point: a clamp can overhang any edge, so putting the blank
          // in a corner would leave two sides with nowhere to draw one.
          //
          // Do NOT "simplify" this to (0, 0) to make drawing coordinates match
          // blank coordinates. That was tried and reverted: it buys an alignment
          // that nothing needed — `resolveOrigin` already folds stockRect.x/y
          // into ox/oy, so G-code zero has always been on the blank wherever the
          // blank sits — and it costs the fixture room this margin exists for.
          this.doc.stockRect = {
            x: (this.doc.canvas.width - cfg.width) / 2,
            y: (this.doc.canvas.height - cfg.height) / 2,
            width: cfg.width,
            height: cfg.height,
          };
        }
        this.currentFileName = cfg.name;
        this.currentFileHandle = null;
        this.documentReplaced();
        this.cb.onNewProject?.();
        dropDraft();
        this.doc.emitChange();
        this.cb.onFitView();
        this.isDocumentLoading = false;
        this.markClean();
        track("project_new", { width: cfg.width, height: cfg.height, unit: cfg.displayUnit });
      },
      { hasWork: this.hasUnsavedWork },
    );
  }

  async fileOpen(): Promise<void> {
    if (!(await this.confirmDiscard(t("dialog.discardActionOpenFile")))) return;
    const result = await openFile(localizedOpenFileText());
    if (!result) return;
    track("project_opened");
    this.loadDocument(result.file, result.name, result.handle ?? null);
    void this.reviewOpenedFile(result.file, result.name);
  }

  /**
   * Open a file the operating system handed us — the desktop app's double-click
   * or "Open with". Same path as File → Open from here on (discard prompt,
   * recents, post-open review); `handle` is what makes a later Save overwrite
   * that file instead of asking where to put it.
   */
  async openFileText(
    text: string,
    fileName: string,
    handle: FileSystemFileHandle,
  ): Promise<boolean> {
    return this.openRcamText(text, fileName, handle, "os");
  }

  /**
   * Open a `.rcam` that was dropped on the window. Same path as File → Open and
   * the OS hand-off (discard prompt, recents, post-open review), with no file
   * handle: a browser gives a drop no way to write back, so the first Save asks
   * where to put it, exactly as for an example.
   */
  async openDropped(file: File): Promise<boolean> {
    return this.openRcamText(await file.text(), file.name, null, "drop");
  }

  private async openRcamText(
    text: string,
    fileName: string,
    handle: FileSystemFileHandle | null,
    source: "os" | "drop" | "start",
  ): Promise<boolean> {
    const name = fileName.replace(/\.rcam$/i, "");
    let file: RcamFile;
    try {
      file = parseRcam(text);
    } catch {
      showError(t("project.notRcam", { name }));
      return false;
    }
    if (!(await this.confirmDiscard(t("dialog.discardActionOpenNamed", { name })))) return false;
    pushRecent({ name, savedAt: Date.now(), data: file });
    track("project_opened", { source });
    this.loadDocument(file, name, handle);
    // Only the OS hand-off can arrive before startup shows the splash; a drop
    // needs the page to be up already.
    if (source === "os") this.openedFromOs = true;
    void this.reviewOpenedFile(file, name);
    return true;
  }

  /**
   * Set once a file the OS handed us has loaded. The start screen checks it: the
   * file can arrive BEFORE startup gets round to showing the splash, and the
   * splash must not then cover it.
   */
  openedFromOs = false;

  /**
   * Post-open review: run the AI Assistant's check pipeline (schema, refs,
   * solve, bounds, G-code dry-run) over a file just opened from disk and,
   * when it finds problems, offer the same copyable fix-it report the
   * paste-import shows, and the one-click fixes pre-flight offers. Runs after the document is already on screen —
   * opening is never blocked — and stays silent for clean files, which every
   * file RapidCAM itself saves should be. Disk files are the ones that arrive
   * from outside (hand-edited, AI-generated), so only fileOpen reviews;
   * recents/resume would re-nag every session for a known file.
   */
  private async reviewOpenedFile(file: RcamFile, name: string): Promise<void> {
    try {
      const [{ checkRcamText, buildErrorReport }, { loadSchemaValidator }, { applyLintFix, lintFixActions }] =
        await Promise.all([import("./aiCheck"), import("../ui/aiAssistantDialog"), import("../ui/lintFixApply")]);
      const validator = await loadSchemaValidator();
      const checked = checkRcamText(JSON.stringify(file), validator ?? undefined);
      // How deep a pass goes is a choice about the cut, not a fault in the file.
      // Pre-flight asks about it at export; opening a design does not.
      const result = { ...checked, issues: checked.issues.filter((i) => !i.code?.startsWith("deeper-than-")) };
      if (result.issues.length === 0) return;
      track("open_check_issues", { issues: result.issues.length });
      const shown = result.issues.slice(0, 8);
      const lines = shown.map((i) => `[${i.check}] ${i.message}`);
      if (result.issues.length > shown.length)
        lines.push(t("project.andMore", { n: result.issues.length - shown.length }));
      const n = result.issues.length;
      // The same one-click fixes pre-flight offers, for what the check found. The
      // issues name the file's own ids, which the document just opened keeps; one
      // button per toolpath, however many programs reported it.
      const fixes = result.issues.flatMap((i) => (i.fix ? [i.fix] : []));
      const unique = fixes.filter((f, k) => fixes.findIndex((g) => g.opId === f.opId && g.kind === f.kind) === k);
      // A holder, not a `let`: it is set inside a callback, which narrowing cannot see.
      const chosen = { fix: null as LintFix | null };
      const actions = lintFixActions(unique, this.doc, (fix) => {
        chosen.fix = fix;
      });
      const copy = await confirmDialog({
        title: tPlural("project.openedWithIssues", n, { name }),
        message: lines.join("\n"),
        confirmLabel: t("project.copyFixReport"),
        cancelLabel: t("common.close"),
        ...(actions.length > 0 ? { actions } : {}),
      });
      if (chosen.fix) {
        applyLintFix(this.doc, chosen.fix, "open", this.pushHistory);
        return;
      }
      if (copy) {
        copyToClipboard(buildErrorReport(result, name));
        toast(t("project.reportCopied"));
      }
    } catch {
      // Best-effort review; never let it interfere with opening.
    }
  }

  /**
   * Whether there is a drawing here that is saved nowhere: changed since it was opened
   * or saved, or recovered from a draft, which stays a draft until it is saved.
   */
  private get hasUnsavedWork(): boolean {
    const hasWork = this.doc.entities.some((e) => e.id !== ORIGIN_ENTITY_ID);
    return hasWork && (this.isDirty || getDraftMeta() !== null);
  }

  /**
   * If the current drawing would be lost, ask before discarding it. Returns true to
   * proceed (nothing to lose, or user confirmed), false to abort.
   */
  private async confirmDiscard(actionLabel: string): Promise<boolean> {
    if (!this.hasUnsavedWork) return true;
    return confirmDialog({
      title: t("dialog.discardTitle"),
      message: t("dialog.discardMessage", { action: actionLabel }),
      confirmLabel: t("dialog.discardConfirm"),
      danger: true,
    });
  }

  /**
   * Write the project, re-using the open file if there is one.
   *
   * Once a file has been chosen, this asks nothing and shows nothing: it
   * overwrites that file, exactly as Save does in AutoCAD, Fusion, LightBurn
   * and Vectric. The only thing that says it worked is the `●` clearing beside
   * the project name — which is why {@link notifyDirtyChanged} exists, and why
   * the menu row is "Save" and not "Save…". An ellipsis promises a dialog, and
   * this deliberately does not open one after the first save.
   *
   * {@link fileSaveAs} is the way to write somewhere else.
   */
  async fileSave(): Promise<void> {
    if (!("showSaveFilePicker" in window)) return this.saveByDownload();

    if (this.currentFileHandle) {
      try {
        await this.saveTo(this.currentFileHandle);
        return;
      } catch (e) {
        console.error("Save to file handle failed, prompting for a new file:", e);
      }
    }
    await this.saveToNewFile();
  }

  /**
   * Always ask where to write, even when a file is already open.
   *
   * The counterpart to the silence above: it is how you write a second copy,
   * rename the project, or recover after the grant on the open file is gone
   * for good. Ctrl+Shift+S, per every application that has both.
   */
  async fileSaveAs(): Promise<void> {
    if (!("showSaveFilePicker" in window)) return this.saveByDownload();
    await this.saveToNewFile();
  }

  /** Pick a file, adopt it as the open one, write it. */
  private async saveToNewFile(): Promise<void> {
    const before = { handle: this.currentFileHandle, name: this.currentFileName };
    let adopted: FileSystemFileHandle | null = null;
    try {
      const handle = await (window as any).showSaveFilePicker({
        suggestedName: this.currentFileName.endsWith(".rcam")
          ? this.currentFileName
          : `${this.currentFileName}.rcam`,
        types: [
          {
            description: t("project.pickerDescription"),
            accept: { "application/json": [".rcam"] },
          },
        ],
      });
      // Name first: `writeToHandle` serializes `currentFileName` INTO the file,
      // so adopting the picked name after the write would bake the old one in.
      this.currentFileHandle = handle;
      this.currentFileName = handle.name.replace(/\.rcam$/i, "");
      adopted = handle;
      await this.saveTo(handle);
    } catch (e) {
      if ((e as Error).name === "AbortError") return;
      // Anything else used to fall through to `saveByDownload`, silently
      // swapping a save-to-file for a browser download — the user was
      // told nothing and their handle was quietly abandoned. Say so and stop;
      // a save that did not happen must never look like one that did.
      console.error("Save failed:", e);
      showError(
        t("project.saveFailed", { name: this.currentFileName, error: (e as Error).message }),
      );
      // The project did not move to the file it could not write: the next Save must
      // not go there, nor under that name. (Unless another project was opened meanwhile.)
      if (adopted !== null && this.currentFileHandle === adopted) {
        this.currentFileHandle = before.handle;
        this.currentFileName = before.name;
      }
    }
  }

  /**
   * Fallback for browsers without `showSaveFilePicker` (Firefox, Safari): they
   * cannot write in place at all, so every save there is a download, and Save
   * and Save As are necessarily the same act.
   */
  private async saveByDownload(): Promise<void> {
    const name = await promptDialog({
      title: t("project.saveAs"),
      label: t("project.fileName"),
      initial: this.currentFileName,
      confirmLabel: t("common.save"),
    });
    if (name === null) return;
    this.currentFileName = name || t("topbar.untitled");
    this.currentFileHandle = null;
    saveFile(this.doc, this.currentFileName);
    dropDraft();
    this.markClean();
    track("project_saved");
  }

  /**
   * Write the project to `handle` and record everything a successful save implies.
   *
   * The write takes time, and the user can go on drawing or open something else while it
   * runs. What was saved is the project as it was at the start, so only if it is still
   * that is the project clean and its draft no longer needed.
   */
  private async saveTo(handle: FileSystemFileHandle): Promise<void> {
    const name = this.currentFileName;
    const saved = this.revision;
    const data = await this.writeToHandle(handle);
    pushRecent({ name, savedAt: Date.now(), data });
    if (this.revision === saved) {
      dropDraft();
      this.markClean();
    }
    track("project_saved");
  }

  /** The current design as a plain .rcam JSON object. */
  serializeCurrentFile(): RcamFile {
    return serializeDoc(this.doc, this.currentFileName);
  }

  /**
   * Generate the machine program(s) for the document as it stands right now —
   * the same routing (rotary/flip/inlay/flat) and Apollo pre-flight lint the
   * Export button uses, with the same machine-config prefs (bed, post
   * processor, custom start/end). Throws when there are no CAM operations.
   */
  async postCurrentFile(): Promise<PostResult> {
    // An agent posting for the person is a program leaving the app like any export, so
    // it needs the safety agreement too. The call cannot wait on a click it has no way
    // to see, so it puts the notice up in the window and refuses; the agent says so and
    // retries once the person has agreed.
    if (!disclaimerAccepted()) {
      void requireSafetyAgreement();
      throw new Error(
        "the safety notice has not been agreed to yet. It is open in the RapidCAM window: agree to it there, then try again.",
      );
    }
    // Same for the machine question: a program written for a controller nobody chose
    // is the mistake it exists to stop, so an agent's post waits for it like an export.
    if (machineSetupNeeded(this.doc)) {
      void requireMachineSetup(this.doc);
      throw new Error(
        "nobody has said which controller runs this machine yet. The question is open in the RapidCAM window: answer it there, then try again.",
      );
    }
    const { postPrograms } = await import("../cam/postPrograms");
    const opts = gcodeOptionsFromPrefs(this.doc);
    const result = postPrograms(this.doc, this.currentFileName, opts);
    const post = opts.postProcessor ?? "";
    if (this.doc.isLaser || this.doc.isTufting || !post.startsWith("plugin:")) return result;
    // A post plugin is the machine's controller: the agent gets the programs the
    // machine would read, each held to its GRBL program like an export's.
    if (this.doc.isRotary) throw new Error("the controller is a post plugin, which writes flat mill programs only");
    const [{ pluginManager }, { checkPostedProgram }] = await Promise.all([
      import("../plugins"),
      import("../cam/postCheck"),
    ]);
    await pluginManager.start();
    for (const p of result.programs) {
      const r = await pluginManager.postProgram(post, p.gcode, { customStart: opts.customStart, customEnd: opts.customEnd });
      if (!r.ok) throw new Error(`the post plugin could not write the program: ${r.message}`);
      p.lint = [...p.lint, ...checkPostedProgram(p.gcode, r.gcode, r.name)];
      p.gcode = r.gcode;
      p.name = p.name.replace(/\.nc$/, `.${r.extension}`);
    }
    return result;
  }

  /**
   * Download a copy for the desktop app to open; answers with the file's name.
   * Not a save: this design keeps its own file, and its unsaved marker.
   */
  downloadForDesktop(): string {
    track("opened_in_desktop");
    return downloadCopy(this.doc, this.currentFileName);
  }

  /** Copy the serialized .rcam project JSON to the clipboard. */
  copyFileToClipboard(): void {
    const text = JSON.stringify(this.serializeCurrentFile(), null, 2);
    copyToClipboard(text);
    toast(t("project.fileCopied"));
  }

  /** Copy a self-contained link to the current design to the clipboard. */
  async copyShareLink(): Promise<void> {
    const { url, tooLong } = await buildDesignLink(this.doc, this.currentFileName);
    if (tooLong) {
      showError(t("project.linkTooLong"));
      return;
    }
    copyToClipboard(url);
    track("design_link_created", { length: url.length });
    toast(t("project.linkCopied"));
  }

  async fileOpenRecent(entry: RecentEntry): Promise<void> {
    if (!(await this.confirmDiscard(t("dialog.discardActionOpenNamed", { name: entry.name }))))
      return;
    track("project_opened_recent");
    // `entry.data` is the localStorage copy, stripped of embedded fonts and
    // images to fit the quota — opening THAT is what silently dropped an
    // engrave image. Prefer the faithful IndexedDB payload; fall back to the
    // stripped copy for entries written before that store existed.
    const data = (await loadRecentPayload(entry.name)) ?? entry.data;
    this.loadDocument(data, entry.name);
  }

  /**
   * Load an already-parsed file (AI Assistant paste-import). Unlike a file
   * open, this is usually an AI's *modification of the current design*, so it
   * behaves like an edit, not a load: the pre-import state is pushed onto the
   * undo history (Ctrl+Z reverts a bad import) and the document stays dirty.
   */
  async importChecked(file: RcamFile, name: string): Promise<boolean> {
    const hasWork = this.doc.entities.some((e) => e.id !== ORIGIN_ENTITY_ID);
    if (hasWork) {
      const proceed = await confirmDialog({
        title: t("dialog.replaceTitle"),
        message: withMod(t("dialog.replaceMessage", { name })),
        confirmLabel: t("dialog.replaceConfirm"),
      });
      if (!proceed) return false;
    }
    track("ai_import_loaded");
    const before = this.doc.snapshot();
    this.isDocumentLoading = true;
    this.cb.onCloseEditors(true);
    if (!this.applyOrPutBack(file, name)) return false;
    this.pushHistory(before);
    this.currentFileName = name;
    // No file handle: a later Save prompts rather than overwriting whatever
    // file the pre-import design came from.
    this.currentFileHandle = null;
    this.documentReplaced();
    this.cb.onSolve();
    this.cb.onFitView();
    this.isDocumentLoading = false;
    this.markDirty();
    this.updateTitle();
    this.warnMissingFonts();
    this.warnMissingImages();
    this.warnUnreadableContent(file);
    return true;
  }

  /**
   * Validate-then-import a .rcam JSON string from an external agent (the
   * desktop MCP live server's `apply_edit` tool) — the same check pipeline
   * and confirm-and-replace dialog as the AI Assistant paste-import, so a
   * bad or risky document is reported back instead of applied.
   */
  async importFromAgent(
    text: string,
  ): Promise<{ ok: true; name: string; warnings: number } | { ok: false; report: string }> {
    const [{ checkRcamText, buildErrorReport, extractJson }, { loadSchemaValidator }] =
      await Promise.all([import("./aiCheck"), import("../ui/aiAssistantDialog")]);
    const validator = await loadSchemaValidator();
    const result = checkRcamText(extractJson(text), validator ?? undefined);
    if (!result.ok || !result.file) return { ok: false, report: buildErrorReport(result) };
    const name = result.file.name || "agent edit";
    if (!(await this.importChecked(result.file, name))) {
      return { ok: false, report: "The user declined to replace the current design." };
    }
    // An agent's first action against a freshly-launched window can land
    // before any click has dismissed the start screen — a human's never
    // would have, which is why importChecked itself doesn't do this.
    closeWelcomeScreen();
    return { ok: true, name, warnings: result.issues.filter((i) => i.severity === "warning").length };
  }

  /**
   * Every built-in generator's id/name/description and parameter schema
   * (a throwaway probe run — same technique `generatorDialog.ts` uses to
   * build its form). Read-only; for the desktop MCP live server's
   * `list_generators` tool.
   */
  async listGenerators(): Promise<LiveGeneratorSummary[]> {
    const { allParams, GENERATORS } = await import("../generators/index");
    return Object.values(GENERATORS).map((gen) => ({
      id: gen.id,
      name: gen.name,
      description: gen.description,
      placement: gen.placement ?? "centre",
      params: allParams(this.doc, gen),
    }));
  }

  /**
   * Every generator-built feature currently on the document — what
   * `regenerateFeature` (the desktop MCP live server's `regenerate_feature`
   * tool) can target. Read-only.
   */
  async listFeatures(): Promise<LiveFeatureSummary[]> {
    const { findGenerator } = await import("../generators/index");
    return this.doc.features.map((f) => {
      const group = this.doc.groups.find((g) => g.id === f.groupId);
      return {
        id: f.id,
        generatorId: f.generatorId,
        generatorName: findGenerator(f.generatorId)?.name ?? null,
        params: { ...f.params },
        entityCount: group?.entityIds.length ?? 0,
      };
    });
  }

  /**
   * Insert a new generator-built feature — the desktop MCP live server's
   * `run_generator` tool. Purely additive (a new entity group + feature;
   * nothing pre-existing is touched), so unlike {@link importFromAgent} this
   * commits straight to the undo stack with no confirm dialog — matching the
   * blast radius, not the ceremony, of {@link importChecked}'s whole-document
   * replace. Out-of-range params clamp (`Sketch.param`'s own behavior,
   * unchanged here); a param name the generator never declared is silently
   * unused, surfaced via `unknownParams` rather than failing the call.
   */
  async runGenerator(
    generatorId: string,
    params: Record<string, number>,
    createOps = false,
  ): Promise<LiveGeneratorRunResult> {
    const {
      findGenerator,
      prepareGenerator,
      runGenerator: buildAndCommit,
      stockDatum,
    } = await import("../generators/index");
    const gen = findGenerator(generatorId);
    if (!gen) {
      return { ok: false, error: `unknown generatorId "${generatorId}" — call list_generators for valid ids` };
    }
    // A plugin generator answers from a sandboxed run; have it ready first.
    await prepareGenerator(gen, {
      params,
      stock: stockDatum(this.doc),
      displayUnit: this.doc.displayUnit,
    });
    // The undo entry is captured BEFORE the edit but committed only once the edit has worked:
    // pushing it first made a failed call leave a no-op undo step and, because a push clears the
    // redo stack, throw away whatever the user had to redo.
    const before = this.doc.snapshot();
    let result: Awaited<ReturnType<typeof buildAndCommit>>;
    try {
      result = buildAndCommit(this.doc, gen, params, {
        createOps,
        library: createOps ? loadLibrary() : undefined,
        partName: partNameText,
      });
    } catch (e) {
      this.keepUndoIfChanged(before);
      return { ok: false, error: `generator "${generatorId}" failed to build: ${(e as Error).message}` };
    }
    this.pushHistory(before);
    this.cb.onSolve();
    // Same reasoning as importFromAgent: an agent's first call against a
    // freshly-launched window can land before any click dismissed the start
    // screen.
    closeWelcomeScreen();
    const unknownParams = Object.keys(params).filter(
      (k) => !result.sketch.params.some((p) => p.name === k),
    );
    return {
      ok: true,
      featureId: result.feature.id,
      generatorId: gen.id,
      entityCount: result.group.entityIds.length,
      operationCount: result.operations.length,
      params: result.feature.params,
      ...(unknownParams.length ? { unknownParams } : {}),
    };
  }

  /**
   * Re-run an existing feature with merged param overrides, in place — the
   * desktop MCP live server's `regenerate_feature` tool. Same no-confirm-
   * dialog reasoning as {@link runGenerator}: this is exactly what the
   * interactive Insert/Edit dialog's own "Update" button already does with
   * no confirmation step.
   */
  async regenerateFeature(
    featureId: string,
    params: Record<string, number>,
  ): Promise<LiveFeatureRegenResult> {
    const feature = this.doc.features.find((f) => f.id === featureId);
    if (!feature) {
      return { ok: false, error: `unknown featureId "${featureId}" — call list_features for valid ids` };
    }
    const {
      findGenerator,
      prepareGenerator,
      regenerateFeature: regen,
      stockDatum,
    } = await import("../generators/index");
    const gen = findGenerator(feature.generatorId);
    if (gen) {
      await prepareGenerator(gen, {
        params: { ...feature.params, ...params },
        stock: stockDatum(this.doc),
        displayUnit: this.doc.displayUnit,
      });
    }
    const before = this.doc.snapshot(); // committed only on success: see runGenerator
    let result: ReturnType<typeof regen>;
    try {
      const createOps = !this.doc.isLaser && !this.doc.isTufting; // as the dialog offers it
      result = regen(this.doc, featureId, params, {
        partName: partNameText,
        createOps,
        library: createOps ? loadLibrary() : undefined,
      });
    } catch (e) {
      this.keepUndoIfChanged(before);
      return { ok: false, error: `feature "${featureId}" failed to regenerate: ${(e as Error).message}` };
    }
    if (!result) {
      this.keepUndoIfChanged(before);
      return {
        ok: false,
        error: `feature "${featureId}" could not be regenerated (its generator or group is missing)`,
      };
    }
    this.pushHistory(before);
    this.cb.onSolve();
    closeWelcomeScreen();
    const group = this.doc.groups.find((g) => g.id === result!.feature.groupId);
    const unknownParams = Object.keys(params).filter(
      (k) => !result!.sketch.params.some((p) => p.name === k),
    );
    return {
      ok: true,
      featureId: result.feature.id,
      params: result.feature.params,
      entityCount: group?.entityIds.length ?? 0,
      ...(result.operations.length ? { addedToolpaths: result.operations.map((o) => o.name) } : {}),
      ...(unknownParams.length ? { unknownParams } : {}),
    };
  }

  /**
   * Draw one freehand entity — the desktop MCP live server's `create_entity`
   * tool. Purely additive (`doc.addSelected`, never `applyFile`'s whole-doc
   * replace), so it commits straight to the undo stack with no confirm
   * dialog, same reasoning as {@link runGenerator}. No object-snap
   * auto-constraints are added (those are cursor-snap-derived; there is no
   * live cursor here).
   */
  async createEntity(spec: LiveEntitySpec): Promise<LiveCreateEntityResult> {
    const snap = { id: uniqueId("ent"), selected: false, isConstruction: false, ...spec } as EntitySnapshot;
    const entity: Entity | undefined = entityFromSnapshot(snap);
    if (!entity) return { ok: false, error: `entity type "${spec.type}" could not be built` };
    // Nothing has changed yet, so a failure above leaves history (and its redo stack) alone.
    const before = this.doc.snapshot();
    this.doc.addSelected(entity, false);
    this.pushHistory(before);
    this.cb.onSolve();
    closeWelcomeScreen();
    return { ok: true, entityId: entity.id, type: spec.type, bounds: entity.bounds() };
  }

  async loadExample(entry: ExampleEntry): Promise<void> {
    if (!(await this.confirmDiscard(t("dialog.discardActionOpenExample", { name: entry.name }))))
      return;
    track("example_opened", { name: entry.name });
    // No file handle: a later Save prompts for a new file, leaving the bundled example intact.
    this.loadDocument(entry.file, entry.name);
  }

  /**
   * Open one of the signed-in user's rcamhub designs from the start screen.
   *
   * Fetched BEFORE asking to discard anything: a design that cannot be opened
   * (gone, offline, signed out) should not cost a confirmation, and nothing is
   * replaced until it is in hand. Resolves true once it has opened — the start
   * screen stays up until then, because at launch nothing is behind it.
   *
   * The document is linked to the design (and remembered as where it came from),
   * exactly as opening it from its hub page does, so Save to rcamhub offers the
   * next version rather than a copy.
   */
  async openHubDesign(design: MyDesignSummary): Promise<boolean> {
    const opened = await openMyDesign(design.slug);
    if (!opened.ok) {
      showError(opened.message);
      return false;
    }
    if (!(await this.confirmDiscard(t("dialog.discardActionOpenHubDesign", { name: design.title }))))
      return false;
    track("hub_designs_opened");
    if (!this.loadDocument(opened.file, opened.file.name || opened.design.title)) return false;
    // After the load, which clears both (see forgetHubOrigin).
    rememberHubOrigin({ username: opened.design.username, slug: opened.design.slug });
    rememberOwnedDesign(opened.design);
    return true;
  }

  /**
   * Put `file` into the document, or, when it cannot be read, put the document back as it
   * was, say so and return false. `applyFile` trusts a file's shape (File -> Open does not
   * schema-check), so it can throw with half the file in the document. Left like that, the
   * open project would be a mixture of the two under its own name, and the next save or
   * autosave would write the mixture over its file.
   *
   * Called with `isDocumentLoading` set, and clears it when it fails: latched, it switches
   * off the unsaved marker and autosave for good.
   */
  private applyOrPutBack(file: RcamFile, name: string): boolean {
    const before = this.doc.snapshot();
    // Not in a snapshot: applyFile sets these two by itself.
    const { displayUnit, cutsView } = this.doc;
    try {
      applyFile(this.doc, file);
      return true;
    } catch (e) {
      console.error(`Could not open "${name}":`, e);
      this.doc.displayUnit = displayUnit;
      this.doc.cutsView = cutsView;
      this.doc.restore(before);
      this.cb.onSolve();
      this.isDocumentLoading = false;
      showError(t("project.malformed", { name }));
      return false;
    }
  }

  /**
   * Shared load path for open-file, open-recent, and draft-restore. False when the file
   * could not be read: the project that was open is then still open, with its undo
   * history, its file and its hub link.
   */
  loadDocument(
    file: RcamFile,
    name: string,
    handle: FileSystemFileHandle | null = null,
    clearDraft = true,
  ): boolean {
    this.isDocumentLoading = true;
    this.cb.onCloseEditors(true);
    if (!this.applyOrPutBack(file, name)) return false;
    // Whatever was loaded, it is no longer the hub design that was open.
    // Cleared HERE rather than at each call site so a load path added later
    // cannot quietly inherit a stale attribution; the hub open re-establishes it
    // afterwards, which is the one place that should.
    forgetHubOrigin();
    this.history = new History<DocSnapshot>();
    this.currentFileName = name;
    this.currentFileHandle = handle;
    this.documentReplaced();
    if (clearDraft) dropDraft();
    this.cb.onSolve();
    this.cb.onFitView();
    this.isDocumentLoading = false;
    this.markClean();
    this.warnMissingFonts();
    this.warnMissingImages();
    this.warnUnreadableContent(file);
    this.cb.onOpened?.();
    return true;
  }

  /**
   * After a load, alert if any text references a font that couldn't be resolved
   * (e.g. a hand-authored file naming a font without embedding it). Such text
   * renders as a placeholder box and is omitted from G-code, so the user should
   * know up front rather than discover it in the cut.
   */
  private warnMissingFonts(): void {
    const missing = this.doc.entities.filter(
      (e): e is TextEntity => e instanceof TextEntity && !isFontResolvable(e.fontId),
    );
    if (missing.length === 0) return;
    const list = missing
      .map((m) => t("project.missingFontItem", { text: m.text, font: m.fontId }))
      .join("\n");
    showError(tPlural("project.missingFonts", missing.length, { list }));
  }

  /**
   * A file can name a dimension type this build has never heard of — a
   * hand-authored or AI-authored `.rcam` with a typo (File → Open does not
   * validate against the schema; that check lives on the AI-assistant path), or
   * a file written by a later RapidCAM.
   *
   * Such a dimension cannot be drawn or solved, and until now it took the whole
   * document down with it: the measurement came back `undefined`, that became a
   * NaN residual, the solve stopped converging, and the status bar reported
   * "Over-constrained / conflicting" — blaming geometry that was fine, with
   * nothing pointing at the file. The solver now ignores it, which makes saying
   * so here the only remaining way anyone finds out.
   *
   * A toast rather than `showError()`, on the same rule the image warning
   * follows: this is one sentence about the document, not a list to work
   * through with the report still on screen.
   */
  private warnUnreadableContent(file: RcamFile): void {
    this.warnDamagedNumbers(file);
    // Entities are read from the FILE, not the document: an unreadable one is
    // dropped during restore, so by the time the doc exists there is nothing
    // left to count. Dimensions survive restore, so they are read from the doc.
    const kinds: string[] = [];
    const ents = unreadableEntityTypes((file.entities ?? []) as { type?: string }[]);
    const cons = unreadableConstraintTypes((file.constraints ?? []) as { type?: string }[]);
    const dims = unreadableDimensionTypes(this.doc.dimensions);
    // A readable TYPE whose numbers are null. Counted rather than named,
    // because what is wrong with it is not a word you could show.
    const holes = entitiesWithNullFields((file.entities ?? []) as unknown[]);
    // A readable TYPE whose numbers are not numbers (a string or missing
    // coordinate). These are the entities `restore` drops via hasNaNBounds, and
    // until now nothing named them — a shape vanishing with no word is a part
    // cut without that feature. Counted rather than named, on the same rule as
    // `holes`: what is wrong is not a word you could show.
    const nan = entitiesWithNaNGeometry((file.entities ?? []) as unknown[]);
    if (ents.length) kinds.push(t("project.unreadGeometry", { list: ents.join(", ") }));
    if (holes) kinds.push(tPlural("project.unreadHoles", holes));
    if (nan) kinds.push(tPlural("project.unreadNaN", nan));
    if (cons.length) kinds.push(t("project.unreadConstraints", { list: cons.join(", ") }));
    if (dims.length) kinds.push(t("project.unreadDimensions", { list: dims.join(", ") }));
    if (kinds.length === 0) return;
    // One sentence about the whole document, so a toast rather than the font
    // report's showError — and 10s, because the next save bakes the loss in.
    // "a newer RapidCAM" only fits an unknown TYPE. A null coordinate is a
    // broken file, not a future one, and guessing wrong sends the user looking
    // for a version that will open it.
    const newerLikely = ents.length > 0 || cons.length > 0 || dims.length > 0;
    toast(
      t("project.unreadable", { kinds: kinds.join(t("project.and")) }) +
        (newerLikely ? t("project.maybeNewer") : ""),
      10000,
    );
  }

  /**
   * Settings the file stored as something other than a number, which
   * `applyFile` has set to their defaults. Named, unlike the shapes above:
   * "the Profile's depth" is something a user can go and check, and a default
   * depth is a value they did not choose, on a part they are about to cut.
   */
  private warnDamagedNumbers(file: RcamFile): void {
    const damaged = damagedNumbers(file);
    if (damaged.length === 0) return;
    toast(
      tPlural("project.damagedNumbers", damaged.length, { list: damagedList(damaged) }),
      12000,
    );
  }

  /**
   * The image equivalent of {@link warnMissingFonts}: an image entity whose
   * pixels no resolver holds draws as an empty dashed rect and engraves nothing.
   *
   * This existed as an unused helper (`isImageResolvable`) for a long time while
   * nothing called it, which is how reopening an image design from Recents lost
   * its picture in silence.
   *
   * A long toast rather than the font path's `showError()`. That used to be a
   * blocking-vs-not distinction; now that neither blocks, the reason is what it
   * always should have been: the font report NAMES each affected item, so you
   * need it on screen while you go and fix them, whereas this one is a single
   * sentence about the whole document. It still gets 10s, because the next save
   * bakes the loss into the file.
   */
  private warnMissingImages(): void {
    const missing = this.doc.entities.filter(
      (e): e is RasterImageEntity =>
        e instanceof RasterImageEntity && !isImageResolvable(e.imageId),
    );
    if (missing.length === 0) return;
    toast(tPlural("project.missingImages", missing.length), 10000);
  }

  /**
   * Whether we may still write through `handle`, re-prompting if we may not.
   *
   * A File System Access grant is per-handle and NOT permanent: it lapses when
   * the page reloads, and the user can revoke it from the omnibox at any time.
   * Until this existed, nothing ever re-checked — `createWritable()` simply threw
   * `NotAllowedError`, `fileSave` swallowed it and silently fell through to a
   * different save mechanism, and `performAutosave` swallowed it into
   * `console.error`. Both look, from the outside, exactly like "save stopped
   * working", which is what was reported.
   *
   * `requestPermission` needs transient user activation, so it can only succeed
   * on a user-initiated save. `interactive: false` from the autosave path asks
   * the question but never opens a prompt the user did not ask for.
   */
  private async canWriteTo(handle: FileSystemFileHandle, interactive: boolean): Promise<boolean> {
    // Not in every browser that has showSaveFilePicker; absent means unrestricted.
    const h = handle as FileSystemFileHandle & {
      queryPermission?: (d: { mode: string }) => Promise<PermissionState>;
      requestPermission?: (d: { mode: string }) => Promise<PermissionState>;
    };
    if (!h.queryPermission) return true;
    try {
      if ((await h.queryPermission({ mode: "readwrite" })) === "granted") return true;
      if (!interactive || !h.requestPermission) return false;
      return (await h.requestPermission({ mode: "readwrite" })) === "granted";
    } catch {
      // Older implementations throw on the descriptor — let the write itself decide.
      return true;
    }
  }

  /**
   * Write the document through `handle`. Throws if the grant is gone and either
   * could not be renewed or `interactive` forbade asking — callers must handle
   * that rather than treating a failed write as a no-op.
   *
   * The project is read before anything is waited for. Asking for the grant takes time,
   * and read after it, the document could be another project by then, written over this
   * one's file. Writes also wait for each other, so an autosave that started before a
   * save cannot finish after it and leave the older version in the file.
   */
  async writeToHandle(handle: FileSystemFileHandle, interactive = true): Promise<RcamFile> {
    const data = serializeDoc(this.doc, this.currentFileName);
    const text = JSON.stringify(data, null, 2);
    const write = this.lastWrite.then(async () => {
      if (!(await this.canWriteTo(handle, interactive))) {
        throw new DOMException("Write permission for this file was not granted", "NotAllowedError");
      }
      const writable = await handle.createWritable();
      await writable.write(text);
      await writable.close();
    });
    this.lastWrite = write.catch(() => {}); // one failed write must not stop the next
    await write;
    return data;
  }

  scheduleAutosave(): void {
    if (this.isDocumentLoading) return;
    if (this.autosaveTimeout !== null) {
      clearTimeout(this.autosaveTimeout);
    }
    this.autosaveTimeout = window.setTimeout(() => {
      void this.performAutosave();
    }, 2000);
  }

  /**
   * Run the pending autosave NOW instead of at the end of its 2s debounce.
   *
   * Called when the page is being hidden or closed. There is deliberately no
   * synchronous variant: `performAutosave` writes to IndexedDB (and possibly a
   * file handle), both async, and neither can be awaited from `beforeunload`.
   * See {@link installLifecycleGuards} for what actually protects the work.
   */
  async flushAutosave(): Promise<void> {
    if (this.autosaveTimeout !== null) {
      clearTimeout(this.autosaveTimeout);
      this.autosaveTimeout = null;
    }
    await this.performAutosave();
  }

  /**
   * Guard unsaved work against the tab being closed. Returns a disposer.
   *
   * Two listeners, doing different jobs:
   *
   *  - **`beforeunload`** asks the browser to show its native "Leave site?"
   *    confirm, but ONLY while the document is dirty — an unconditional prompt
   *    trains people to dismiss it, and then it is not there when it matters.
   *    This is the part that actually saves the work: it hands the user back a
   *    tab they can save from. The message is not ours to write; every current
   *    browser shows its own text and ignores any string we supply.
   *
   *  - **`visibilitychange` → hidden** flushes the pending autosave. The tab is
   *    still alive at that point, so the async IndexedDB write has real time to
   *    land — which closes the up-to-2s window the debounce leaves open. It also
   *    fires on tab-switch, which is free insurance.
   *
   * NOT DONE, on purpose: a synchronous full-document dump to localStorage on
   * unload. A draft here runs to several MB with embedded images, so it would
   * have to be stripped to fit the ~5 MB origin quota — and a cache stripped to
   * fit a quota must never be the thing you restore FROM. That exact bug has bit
   * this project twice (the pre-IndexedDB draft, then recents): the design came
   * back with its image gone and looked like corruption. `draftStore.ts` moved
   * the payload to IndexedDB precisely to stop doing that, and an "emergency
   * backup" in localStorage would walk it straight back in. A prompt the user
   * can act on beats a backup that silently loses their picture.
   */
  installLifecycleGuards(): () => void {
    const onBeforeUnload = (e: BeforeUnloadEvent): void => {
      if (!this.isDirty || this.leavingAllowed) return;
      e.preventDefault();
      // Legacy browsers gate the prompt on returnValue being set, not on
      // preventDefault. Harmless where it is ignored.
      e.returnValue = "";
    };
    const onVisibility = (): void => {
      if (document.visibilityState === "hidden" && this.isDirty) void this.flushAutosave();
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("beforeunload", onBeforeUnload);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }

  /**
   * The user has just answered for the unsaved work in a dialog of ours (refreshing
   * for a new version, ui/updates.ts), so the browser must not ask a second time.
   * The document stays dirty: nothing was saved, and nothing here says it was.
   */
  allowLeaving(): void {
    this.leavingAllowed = true;
  }

  async performAutosave(): Promise<void> {
    if (this.isDocumentLoading) return;

    // If another project is opened while this one is being written, the draft is no
    // longer this one's to write: opening the other has just cleared it.
    const project = this.documentNo;
    const name = this.currentFileName;
    const hubLink = ownedHubDesign();

    if (this.currentFileHandle) {
      try {
        // interactive: false — autosave runs off a timer, and a permission
        // prompt the user did not ask for, appearing 2s after they stopped
        // typing, is worse than falling back to the draft. The renewal happens
        // on the next real Save, which HAS the user gesture it needs.
        const data = await this.writeToHandle(this.currentFileHandle, false);
        if (this.documentNo !== project) return;
        await saveDraft(name, data, hubLink);
        this.autosaveToFileFailed = false;
        return;
      } catch (e) {
        console.error("Autosave to file handle failed:", e);
        if (this.documentNo !== project) return;
        // Say it ONCE. This runs every 2s, so a repeated toast would be its own
        // bug — but staying completely silent is what made "save stopped
        // working" undiagnosable in the first place. The draft below still
        // captures the work, so this is a warning, not a data-loss event.
        if (!this.autosaveToFileFailed) {
          this.autosaveToFileFailed = true;
          toast(t("project.autosaveFailed", { name: this.currentFileName }), 10000);
        }
      }
    }

    const data = serializeDoc(this.doc, this.currentFileName);
    await saveDraft(this.currentFileName, data, ownedHubDesign());
  }

  /**
   * The document's link to its rcamhub design changed while the document did not (a
   * Save to rcamhub just created or updated it). A draft that is already on disk
   * carries the OLD link — none, or the previous version — so it is rewritten now
   * rather than at the next edit, which may never come before a reload.
   *
   * Only when there IS a draft or unsaved work: a clean document with no draft has
   * nothing that needs restoring, and writing one would make "Restore Unsaved Draft"
   * appear for something that is saved.
   */
  hubLinkChanged(): void {
    this.refreshDraft();
  }

  /**
   * The Show cuts slider was moved. It goes into the file with the next save, but it is not
   * an edit: looking at a design must not ask to be saved.
   */
  cutsViewChanged(): void {
    this.refreshDraft();
  }

  private refreshDraft(): void {
    if (this.isDirty || getDraftMeta()) this.scheduleAutosave();
  }

  /**
   * The four importers below take the file as an optional argument: the menu
   * calls them bare and gets the picker, a file dropped on the window calls them
   * with the file in hand. Same code after that line, so a drop can never import
   * differently from the menu.
   */
  async imageImport(dropped?: File): Promise<void> {
    const file =
      dropped ?? (await pickFile("image/png,image/jpeg,image/webp,image/bmp,image/gif"));
    if (!file) return;

    let decoded: Awaited<ReturnType<typeof decodeImageFile>>;
    try {
      decoded = await decodeImageFile(file);
    } catch {
      showError(t("project.badImage"));
      return;
    }

    const laser = isLaser(this.doc.machineKind);
    // A tufting gun has no tones to carve: its pictures go through Image to Tufting.
    const use = isTufting(this.doc.machineKind)
      ? "tone"
      : await choosePictureUse({ fileName: file.name, laser });
    if (use === null) return;
    if (use === "trace") {
      const id = registerGrey(decoded.name, decoded.width, decoded.height, decoded.gray);
      const fit = fitPicture(decoded.width, decoded.height, placementTarget(this.doc));
      openImageTraceDialog({
        entity: new RasterImageEntity(id, { x: fit.x, y: fit.y }, fit.width, fit.height),
        importing: true,
        doc: this.doc,
        pushHistory: () => this.pushHistory(),
      });
      return;
    }

    // Offer an import-time tone adjustment (baked into the stored buffer, so it
    // feeds laser power / mill relief depth identically). "Place" bakes and drops
    // the entity; cancelling aborts the import.
    openImageAdjustDialog(
      decoded,
      (adj) => {
        const gray = adjustGrey(decoded.gray, adj);
        const id = registerGrey(decoded.name, decoded.width, decoded.height, gray);

        // On the MATERIAL, not the sheet around it: see io/placement.ts. The user can then
        // resize/reposition or set an exact size in the properties panel.
        const fit = fitPicture(decoded.width, decoded.height, placementTarget(this.doc));

        this.pushHistory();
        const ent = new RasterImageEntity(id, { x: fit.x, y: fit.y }, fit.width, fit.height);
        this.doc.addSelected(ent, false);
        const ops = imageToolpaths(this.doc, ent, { library: loadLibrary() });
        this.insertToolpaths(ops);
        track("picture_imported", { use, toolpaths: ops.length });
        this.doc.emitChange();
        if (ops.length > 0) {
          this.cb.onToolpathsAdded?.();
          const next = t("project.importToolpaths", { generate: t("cam.generateGcode") });
          toast(`${t("project.picturePlaced", { name: decoded.name })} ${next}`, 7000);
        }
      },
      { laser },
    );
  }

  /**
   * Put the toolpaths an import brought into the job, together and in their order,
   * before the first one that would cut their part free.
   */
  private insertToolpaths(ops: CAMOperation[]): void {
    const at = Math.min(
      this.doc.operations.length,
      ...ops.map((op) => insertIndexForNewOp(this.doc, op)),
    );
    this.doc.operations.splice(at, 0, ...ops);
  }

  /**
   * Import an STL as a carveable relief.
   *
   * The mesh never enters the document: it is rasterised to a height map, which
   * is registered as an image and placed as an ordinary image entity. So flip,
   * rotary, tiling, the 3-D preview, the pre-flight linter and the operation list
   * all work on an imported model with no knowledge that one exists — and the
   * .rcam file stays a design file rather than a mesh container.
   */
  async stlImport(dropped?: File): Promise<void> {
    const file = dropped ?? (await pickFile(".stl,model/stl"));
    if (!file) return;

    let mesh: ReturnType<typeof parseSTL>;
    try {
      mesh = parseSTL(await file.arrayBuffer());
    } catch {
      showError(t("project.badStl"));
      return;
    }
    if (mesh.count === 0) {
      showError(t("project.stlEmpty", { name: file.name }));
      return;
    }
    if (mesh.dropped > 0)
      toast(tPlural("project.stlDropped", mesh.dropped, { name: file.name }), 6000);

    const name = mesh.name || file.name.replace(/\.[^.]+$/, "");
    const { doc } = this;
    const job: STLJob = {
      displayUnit: doc.displayUnit,
      cuts: doc.isTufting ? null : doc.isLaser ? "engrave" : "carve",
      stock: { ...stockFootprint(doc), thickness: doc.stockThickness },
      stockFor: (model, cutOut) => stockForModel(doc, model, cutOut),
      blank: isBlankDrawing(doc),
      stockUnchosen: stockIsUnchosen(doc),
    };
    openSTLImportDialog(mesh, name, job, (hf, modelName, choice) => {
      const zRangeMM = hf.zMaxMM - hf.zMinMM;
      // The depth range is part of the image's identity, not just its pixels —
      // see registerHeightfield. Placed at the model's TRUE SIZE, because a
      // model has one, unlike a photograph.
      const id = registerHeightfield(modelName, hf.width, hf.height, hf.gray, { zRangeMM });
      this.pushHistory();
      // First, so that the model is centred on the board it will be cut from.
      if (choice.stock) setStockSize(doc, choice.stock, getBed());
      // True size (a model has one), centred on the material rather than the sheet.
      const target = placementTarget(this.doc);
      const pos = {
        x: target.x + target.width / 2 - hf.widthMM / 2,
        y: target.y + target.height / 2 - hf.heightMM / 2,
      };
      const image = new RasterImageEntity(id, pos, hf.widthMM, hf.heightMM);
      this.doc.addSelected(image, false);

      // The cutout perimeter is traced from `coverage` — the cells a triangle
      // actually covered — and NOT from the grey bytes. Thresholding the bytes
      // asks "is this above the base plane?", which a model spanning its own
      // bounding box answers yes to everywhere, and the "silhouette" that comes
      // back is the image's bounding rectangle, a stair-step off it. A model that
      // does fill its box is cut out along that box instead, exactly.
      const outlineIds: string[] = [];
      const traced = hasSilhouette(hf);
      if (choice.outline && !traced) {
        outlineIds.push(this.doc.add(new PolylineEntity(image.corners(), true)).id);
      } else if (choice.outline) {
        const loops = traceImageOutline(
          hf.coverage,
          hf.width,
          hf.height,
          { position: pos, widthMM: hf.widthMM, heightMM: hf.heightMM },
          {
            threshold: 1,
            mode: "outer",
            smoothTolMM: coverageSmoothingTolMM(hf.widthMM, hf.width),
          },
        );
        for (const loop of loops) {
          outlineIds.push(this.doc.add(new PolylineEntity(loop.points, true)).id);
        }
      }

      // Finish the job the outline exists for. Nobody traces a cutout perimeter
      // for its own sake — the toast used to name the operation and then leave
      // the user to go and add it by hand. Built AFTER the polylines land (it
      // cuts them by id) and by the same path a generator's suggestion takes, so
      // the tab rule, the laser handling and the small-tool derating cannot drift
      // from a second copy here. Same history step as the geometry.
      const outlineCount = outlineIds.length;
      // A bit from the user's library, numbered against the job already there.
      const library = loadLibrary();
      // The carving first: the cutout is numbered and placed after it. Inside the
      // outline, or the relief would clear the corners of the picture down to the
      // model's base, and the tabs of the cutout with them.
      const carving = choice.toolpaths
        ? imageToolpaths(doc, image, {
            library,
            name: `${modelName} — ${doc.isLaser ? "Engrave" : "Relief"}`,
            within: traced ? outlineIds : [],
          })
        : [];
      this.insertToolpaths(carving);
      const cutout =
        outlineCount > 0
          ? buildOp(
              this.doc,
              { name: `${modelName} — Cutout`, kind: "profile-outside", depth: "through" },
              outlineIds,
              { library },
            )
          : null;
      if (cutout) {
        assignToolNumbers(this.doc, [cutout], library);
        this.insertToolpaths([cutout]);
      }

      if (choice.stock) this.cb.onStockChanged?.();
      this.doc.emitChange();
      if (choice.stock) this.cb.onFitView();
      const added = carving.length + (cutout ? 1 : 0);
      track("model_imported", {
        toolpaths: choice.toolpaths,
        outline: outlineCount > 0,
        stockFitted: choice.stock !== null,
        blank: job.blank,
      });
      if (added > 0) this.cb.onToolpathsAdded?.();
      const size = (mm: number) => formatLengthWithUnit(mm, doc.displayUnit);
      const next =
        carving.length > 0
          ? t("project.importToolpaths", { generate: t("cam.generateGcode") })
          : doc.isTufting
            ? ""
            : t("project.importNoToolpaths", { add: t("cam.addToolpath") });
      toast(
        `${t("project.stlPlaced", {
          name: modelName,
          w: formatLength(hf.widthMM, doc.displayUnit),
          h: size(hf.heightMM),
          z: size(zRangeMM),
        })} ${next}`,
        9000,
      );
    });
  }

  async dxfImport(dropped?: File): Promise<void> {
    const file = dropped ?? (await pickFile(".dxf"));
    if (!file) return;

    const text = await file.text();
    let result: ReturnType<typeof importDxf>;
    try {
      const offset = { x: this.doc.stockRect?.x ?? 0, y: this.doc.stockRect?.y ?? 0 };
      result = importDxf(text, { offset });
    } catch (e) {
      showError(t("project.dxfFailed", { error: (e as Error).message }));
      return;
    }

    // The file didn't say what its units are, and assuming wrong is a silent
    // 25.4× size error. Ask before anything reaches the document — the answer
    // has to be settled up front because the repair pass below welds gaps at
    // absolute mm tolerances, which only mean something at the right scale.
    if (result.units.source === "assumed" && result.entities.length > 0) {
      const bounds = selectionBounds(result.entities);
      if (bounds) {
        const choice = await chooseDxfUnits({
          fileName: file.name,
          bounds,
          recommended: recommendDxfUnit(bounds, result.units.hint),
          displayUnit: this.doc.displayUnit,
        });
        if (!choice) return;
        const offset = { x: this.doc.stockRect?.x ?? 0, y: this.doc.stockRect?.y ?? 0 };
        result = importDxf(text, { mmPerUnit: choice === "in" ? MM_PER_INCH : 1, offset });
      }
    }

    const warnings = result.warnings;
    const raw = result.entities;
    if (raw.length === 0) {
      showError(t("project.dxfEmpty") + (warnings.length ? `\n\n${warnings.join("\n")}` : ""));
      return;
    }

    // Babel: diagnose problems that would stop CAM from chaining the contours.
    const diagnostics = diagnoseImportedEntities(raw);

    this.pushHistory();
    // Place the imported geometry (still untouched) and select it, ready to move.
    for (const e of this.doc.entities) e.selected = false;
    for (const e of raw) {
      e.selected = true;
      e.layerId = this.doc.activeLayerId;
      this.doc.entities.push(e);
    }
    this.doc.emitChange();
    // DXF coordinates land wherever the source CAD put them — bring them into view.
    this.cb.onFitView();

    // Highlight the problems on the canvas and let the user choose to repair
    // before anything is welded or removed.
    let survivors: typeof raw = raw;
    let repairs: string[] = [];
    if (diagnostics.length) {
      this.cb.onDiagnostics(diagnostics);
      const repair = await confirmDialog({
        title: t("dialog.repairDxfTitle"),
        message: t("dialog.repairDxfMessage", {
          issues: summarizeDiagnostics(diagnostics).join(", "),
        }),
        confirmLabel: t("dialog.repairDxfConfirm"),
        cancelLabel: t("dialog.repairDxfCancel"),
      });
      this.cb.onDiagnostics(null);
      if (repair) {
        const { entities: kept, report } = repairImportedEntities(raw);
        survivors = kept;
        for (const e of raw) if (!kept.includes(e)) this.doc.remove(e);
        repairs = summarizeRepairs(report);
        this.doc.emitChange();
      }
    }

    // Hold the outlines together: a dimension on one line must take its
    // neighbours along, not open the corner.
    this.doc.constraints.push(...joinImportedCorners(survivors));
    this.doc.emitChange();

    // Group the surviving imported geometry so it moves as one unit.
    if (survivors.length >= 2) {
      this.doc.groups.push({
        id: uniqueId("grp"),
        name: file.name.replace(/\.dxf$/i, ""),
        entityIds: survivors.map((e) => e.id),
      });
      this.doc.emitChange();
    }
    track("dxf_imported", {
      entities: survivors.length,
      issues: diagnostics.length,
      repaired: repairs.length > 0,
      unitSource: result.units.source,
    });

    // Lead with what Babel fixed, then any parser warnings. A scale the user
    // had to supply is echoed back first — it's the one thing they can't check
    // by eye until the drawing is already on the canvas.
    const chosen =
      result.units.source === "override"
        ? [`imported as ${result.units.mmPerUnit === 1 ? "millimeters" : "inches"}`]
        : [];
    const notes = [...chosen, ...repairs, ...warnings];
    // DXF coordinates are wherever the source CAD drew them, so a drawing can
    // land entirely beside the blank. Fit View shows it, but not that it MISSED
    // the material, nor that there is a one-click fix. One toast, not two:
    // toasts share a position and a second one would sit on top of the first.
    const placed = selectionBounds(survivors);
    const offStock = placed !== null && !overlapsStock(placed, stockBox(this.doc));
    const parts: string[] = [];
    if (offStock) parts.push(t("project.dxfOffStock"));
    if (notes.length) {
      const shown = notes.slice(0, 2).join(" · ");
      parts.push(`DXF: ${shown}${notes.length > 2 ? ` · +${notes.length - 2} more` : ""}`);
    }
    if (parts.length) toast(parts.join(" "), offStock ? 9000 : 6000);
  }

  /**
   * Import one dropped or picked file with the importer for its kind. The drop and
   * the start screen's Import both come here, so each kind has one call site.
   */
  async importFile(kind: Exclude<DropKind, "rcam" | "setup">, file: File): Promise<void> {
    if (kind === "svg") await this.svgImport(file);
    else if (kind === "dxf") await this.dxfImport(file);
    else if (kind === "stl") await this.stlImport(file);
    else await this.imageImport(file);
  }

  /**
   * The start screen's Open or Import: one picker for everything the app takes. It
   * used to be two, and the one a newcomer with a photo or a 3D model needed was a
   * small link beside a card that said Open File and took neither.
   */
  async openOrImport(): Promise<void> {
    const picked = await pickAnyFile(t("project.pickerAnyDescription"));
    if (picked === "unreadable") {
      showError(t("project.openUnreadable"));
      return;
    }
    // Put off until something is picked: a picker that is cancelled leaves you where you were.
    if (!picked) return;
    closeWelcomeScreen();
    const { file, handle } = picked;
    const kind = classifyDrop(file.name, file.type);
    if (kind === "rcam") {
      await this.openRcamText(await file.text(), file.name, handle, "start");
      return;
    }
    if (kind === null || kind === "setup") {
      toast(t("fileDrop.unsupported", { name: file.name }), 7000);
      return;
    }
    await this.importFile(kind, file);
  }

  async svgImport(dropped?: File): Promise<void> {
    const file = dropped ?? (await pickFile(".svg,image/svg+xml"));
    if (!file) return;

    const text = await file.text();
    let result = importSvg(text);
    let entities = result.entities;
    if (entities.length === 0) {
      showError(t("project.svgEmpty"));
      return;
    }

    // The file gave no physical size — a viewBox with no width/height, which is
    // what every modern exporter writes. Ask, exactly as the DXF path does: the
    // two readings differ by 3.78x, and picking wrong is a part cut to the
    // wrong size with nothing on screen to give it away.
    if (result.unitsAssumed) {
      const bounds = selectionBounds(entities);
      if (bounds) {
        const choice = await chooseImportScale({
          displayUnit: this.doc.displayUnit,
          title: t("project.svgSizeTitle"),
          intro: t("project.svgSizeIntro", { name: file.name }),
          bounds,
          options: recommendSvgScale(bounds, this.doc.canvas),
        });
        if (!choice) return;
        result = importSvg(text, { mmPerUnit: choice.mmPerUnit });
        entities = result.entities;
      }
    }

    // Onto the material, not the corner of the sheet beside it (see io/placement.ts).
    // A rotary job has no separate blank: its canvas is the surface.
    centerOn(entities, placementTarget(this.doc));

    this.pushHistory();
    for (const e of entities) {
      e.selected = true;
      this.doc.entities.push(e);
    }
    // As for a DXF: a path with an arc in it arrives in pieces.
    this.doc.constraints.push(...joinImportedCorners(entities));

    if (entities.length >= 2) {
      const group = {
        id: uniqueId("grp"),
        name: "",
        entityIds: entities.map((e) => e.id),
      };
      this.doc.groups.push(group);
    }
    this.doc.emitChange();

    // Say what was approximated or dropped, exactly as the DXF path does. This
    // is read from the LAST import result, so a re-import after the scale
    // prompt reports that run's warnings rather than the discarded first pass.
    const notes = result.warnings;
    if (notes.length) {
      const shown = notes.slice(0, 2).join(" · ");
      toast(`SVG: ${shown}${notes.length > 2 ? ` · +${notes.length - 2} more` : ""}`, 6000);
    }
  }

  svgExport(): void {
    track("svg_exported");
    const { svg, warnings } = exportSvg(this.doc);
    const blob = new Blob([svg], { type: "image/svg+xml" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${this.currentFileName}.svg`;
    a.click();
    URL.revokeObjectURL(url);
    // Reports its losses like dxfExport does. Without this the export was
    // silent about dropping points and images — see SvgExportResult.
    toast(
      t("project.exported", { file: `${this.currentFileName}.svg` }) +
        (warnings.length ? ` · ${warnings[0]}` : ""),
      5000,
    );
  }

  dxfExport(): void {
    track("dxf_exported");
    const { dxf, warnings } = exportDxf(this.doc);
    const blob = new Blob([dxf], { type: "application/dxf" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${this.currentFileName}.dxf`;
    a.click();
    URL.revokeObjectURL(url);
    toast(
      t("project.exported", { file: `${this.currentFileName}.dxf` }) +
        (warnings.length ? ` · ${warnings[0]}` : ""),
      5000,
    );
  }

  stlExport(options?: StlExportOptions): void {
    track("stl_exported");
    const { buffer, triangleCount, warnings } = exportSTL(this.doc, this.doc.operations, options);
    const blob = new Blob([buffer], { type: "application/sla" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${this.currentFileName}.stl`;
    a.click();
    URL.revokeObjectURL(url);
    toast(
      `Exported ${this.currentFileName}.stl (${triangleCount.toLocaleString()} triangles)${
        warnings.length ? ` · ${warnings[0]}` : ""
      }`,
      5000,
    );
  }

  async restoreDraft(): Promise<void> {
    const draft = await loadDraft();
    if (!draft) return;
    const { data } = draft;
    this.isDocumentLoading = true;
    this.cb.onCloseEditors(true);
    if (!this.applyOrPutBack(data, getDraftMeta()?.name ?? this.currentFileName)) return;
    try {
      // This path does not go through loadDocument(), which is where every other
      // load forgets the hub link — so it forgets here. It matters: the draft may
      // have been written by ANOTHER tab, and the link in memory belongs to
      // whatever this tab had open. Kept, it would offer to save that other
      // document over this tab's design. The draft's own link (below) is the only
      // one that can be right for what is being restored.
      forgetHubOrigin();
      this.history = new History<DocSnapshot>();
      this.currentFileName = getDraftMeta()?.name ?? this.currentFileName;
      this.currentFileHandle = null;
      this.documentReplaced();
      this.cb.onSolve();
      this.cb.onFitView();
      this.isDocumentLoading = false;
      this.markClean();
      this.warnMissingFonts();
      this.warnMissingImages();
      this.warnUnreadableContent(data);
      // Re-link it, as opening it from rcamhub does (both, so Save offers the next
      // version of this design). After the load, which cleared them.
      if (draft.hubLink) {
        rememberHubOrigin({ username: draft.hubLink.username, slug: draft.hubLink.slug });
        rememberOwnedDesign(draft.hubLink);
      }
    } catch (e) {
      console.error("Failed to restore draft:", e);
      this.isDocumentLoading = false;
    }
  }
}
