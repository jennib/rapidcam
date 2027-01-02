/**
 * Application shell: owns the document, view, tools, and UI, and translates raw
 * DOM input into tool/viewport actions. Everything it hands down — tools, the
 * solver, the renderer — works in clean model/view terms and never sees a DOM
 * event.
 *
 * It owns the CANVAS pointer/wheel events and the GLOBAL `keydown` that drives
 * tool switching and editing commands. It is not, however, the only listener on
 * the window: menus and dialogs each attach their own document-level `keydown`
 * (Escape) and `click` (dismiss-on-outside) — ~16 files at last count. So a new
 * global shortcut added in `onKeyDown` can be swallowed by whatever transient
 * popup is open, and there is no central arbiter that would prevent it. Check
 * for a conflict rather than assuming this file gets first refusal.
 *
 * `tools/shortcuts.ts` is the key→tool table shared with the palette tooltips.
 * It is a lookup table, not a dispatcher — it arbitrates nothing.
 */

import { track } from "./analytics";
import { expandOpPatternTargets } from "./cam/patternExpand";
import { detachInstance } from "./cam/patternPlan";
import { addMasterShapes, boundaryPolygonFor, linkedPatternNeedsSync, suppressInstance } from "./model/patternEngine";
import { openCircularPatternDialog, openLinearPatternDialog } from "./ui/patternDialogs";
import { getAssociatedOperations } from "./cam/types";
import { initBundledFonts } from "./core/fontManager";
import { measure } from "./core/longTasks";
import { getBed, getDefaultOrigin } from "./core/prefs";
import { singleBlockOf, translateBlock, zoomToSelectionBounds } from "./core/transform";
import { formatLengthWithUnit } from "./core/units";
import { dist, type Vec2 } from "./core/vec2";
import {
  findFeatureForEntities,
  findGenerator,
  GENERATORS,
  noteFeatureTranslation,
  onGeneratorReady,
  pluginGenerators,
} from "./generators/index";
import { picks } from "./generators/addedShapes";
import { pluginManager, pluginUpdates } from "./plugins/index";
import { pluginIdOf } from "./plugins/definition";
import { commandTargets, findPluginCommand, pluginCommands } from "./plugins/selectionCommands";
import type { PluginsDialogOpen } from "./ui/pluginsMenu";
import type { LoadSetupOptions } from "./ui/setupFileDialog";
import { openToolLibraryDialog } from "./ui/toolLibraryDialog";
import { onLocaleChange, t, tPlural } from "./i18n";
import { SnapEngine, type SnapResult } from "./input/snapping";
import { openFile } from "./io/fileio";
import {
  consumeHubLink,
  hubOriginRef,
  ownedHubDesign,
  rememberHubOrigin,
  rememberOwnedDesign,
} from "./io/hubLink";
import { ProjectManager } from "./io/projectManager";
import { consumeSharedDesign } from "./io/shareLink";
import { editBlockStatus, exitBlockEdit } from "./model/blockLibrary";
import type { Geo } from "./model/constraints";
import {
  type Dimension,
  dimensionHitDistance,
  dimensionEditValue,
  dimensionLayout,
  findConflictingConstraint,
} from "./model/dimensions";
import {
  type Board,
  annotationVisible,
  builtinContext,
  CADDocument,
  docGeo,
  ORIGIN_ENTITY_ID,
} from "./model/document";
import type { Bounds, Entity, EntityId } from "./model/entities";
import { makeVariable, scalarNames, varMap } from "./model/variables";
import { type AppCommandContext, type ChordHit, chordForEvent } from "./shell/appCommands";
import { Clipboard } from "./shell/clipboard";
import {
  CONTEXT_MENU_LAYOUT,
  type CommandContext,
  captionShort,
  command,
  labelFor,
  primaryBinding,
  resolveLayout,
  runCommand,
  SEP,
} from "./shell/commands";
import { buildCompare, type CompareSession, refreshCompare } from "./shell/compareSession";
import { SolveCoordinator, type SolveSinks } from "./shell/solveCoordinator";
import { carriedAlong } from "./solver/placeFirst";
import type { EntityStatusMap, PinMap } from "./solver/solver";
import type { CenterAxis } from "./tools/centerCommand";
import { changedSize, sizesAround } from "./tools/placedSizes";
import {
  computeTransformBox,
  meanDeviation,
  pickConstraintAt,
  pinsForSelected,
  selectionSnapPositions,
  cantMoveReason,
} from "./tools/selectTool";
import { createTools, getToolHint, TOOL_SHORTCUTS } from "./tools/shortcuts";
import {
  ToolManager,
  type ToolPointerEvent,
  type TypeToDrawField,
  type TypeToDrawHandlers,
} from "./tools/tool";
import { AlignBar } from "./ui/alignBar";
import { CamBar } from "./ui/camBar";
import { openRenestDialog } from "./ui/nestDialog";
import { openInDesktopApp } from "./ui/openInDesktopDialog";
import type { PartInfo, PartRow } from "./cam/parts";
import { onSeveralSheets, sheetRects } from "./cam/nest/nestSheets";
import { openCutPartDialog } from "./ui/cutPartDialog";
import { movePartsToBoard } from "./ui/putOnBoard";
import {
  showPartProblemNotice,
  showRenestNotice,
  showStrandedNotice,
  showTooBigNotice,
} from "./ui/renestNotice";
import { crowdedParts } from "./cam/nest/outgrown";
import { CompareBar, type DiffToggleKey } from "./ui/compareBar";
import { CompareList } from "./ui/compareList";
import { ConstraintBar } from "./ui/constraintBar";
import { ContextMenu, type ContextMenuEntry } from "./ui/contextMenu";
import { jointReasonText } from "./ui/lintMessages";
import { DesignTreePanel, describeEntity } from "./ui/designTree";
import type { NewDimVariable } from "./ui/dimAssignment";
import { DimEditor } from "./ui/dimEditor";
import { referenceOnlyReason } from "./tools/dimensionTool";
import { showError } from "./ui/errorNotice";
import { localizedOpenFileText } from "./ui/fileText";
import { openGeneratorDialog } from "./ui/generatorDialog";
import { showHelpDialog } from "./ui/helpDialog";
import type { PanelDock } from "./ui/panelDock";
import { closeAllModals, confirmDialog, isModalOpen } from "./ui/modal";
import { constraintLabel } from "./ui/modelLabels";
import { showMachineSettingsDialog } from "./ui/postSettingsDialog";
import { PropertiesBar } from "./ui/propertiesBar";
import { DesignStock } from "./ui/designStock";
import { SELECT_OTHER_DELAY_MS, showSelectOther } from "./ui/selectOther";
import { SettingsBar } from "./ui/settingsBar";
import { showShortcutOverlay } from "./ui/shortcutOverlay";
import { CutsView } from "./ui/cutsView";
import { StartHint } from "./ui/startHint";
import { StatusBar, solveStatusLabel } from "./ui/statusBar";
import { openStlExportDialog } from "./ui/stlExportDialog";
import { featureGeneratorName, partNameText } from "./ui/generatorLabels";
import { toast } from "./ui/toast";
import { ToolPalette } from "./ui/toolPalette";
import { TopBar } from "./ui/topBar";
import { VariablesBar } from "./ui/variablesBar";
import { showWelcomeScreen } from "./ui/welcomeScreen";
import type {
  DiagnosticMarker,
  FlipPreview,
  Overlay,
  PreviewShape,
  StitchPreview,
} from "./view/overlay";
import { cutMarks, cutMarksKey, marksStillTrue } from "./view/cutMarks";
import { jointMarks } from "./view/jointMarks";
import { partNotes } from "./view/partNotes";
import { Renderer } from "./view/renderer";
import { Viewport } from "./view/viewport";
import { WheelGesture } from "./view/wheelGesture";

const HOVER_TOLERANCE_PX = 8;
/** A right-button press that moves further than this turns the view. Less is a click. */
const TURN_AFTER_PX = 4;

/** Directional resize cursors for the transform-box scale handles. */
const RESIZE_CURSORS: Record<string, string> = {
  nw: "nwse-resize",
  se: "nwse-resize",
  ne: "nesw-resize",
  sw: "nesw-resize",
  n: "ns-resize",
  s: "ns-resize",
  e: "ew-resize",
  w: "ew-resize",
};

/** Circular-arrow cursor for the rotate handle (CSS has no native one). White
 *  under-stroke keeps it legible on the dark canvas; crosshair is the fallback. */
const ROTATE_CURSOR =
  `url("data:image/svg+xml,` +
  `%3Csvg xmlns='http://www.w3.org/2000/svg' width='18' height='18' viewBox='0 0 18 18'%3E` +
  `%3Cpath d='M4.7 6.5A5 5 0 1 1 4.7 11.5' fill='none' stroke='%23fff' stroke-width='4'/%3E` +
  `%3Cpolygon points='6.2,10.5 1.4,10.2 4.9,15.2' fill='%23fff'/%3E` +
  `%3Cpath d='M4.7 6.5A5 5 0 1 1 4.7 11.5' fill='none' stroke='%23000' stroke-width='2'/%3E` +
  `%3Cpolygon points='5.6,11 2.6,10.8 4.8,13.9' fill='%23000'/%3E` +
  `%3C/svg%3E") 9 9, crosshair`;

export class App {
  private doc: CADDocument;
  private view = new Viewport();
  /** The view before and after it was fitted for the toolpath form: see {@link toolpathForm}. */
  private fittedForForm: Record<"was" | "now", { scale: number; tx: number; ty: number }> | null =
    null;
  private renderer: Renderer;
  private patternBar = document.createElement("div");
  private snapEngine = new SnapEngine();
  private tools: ToolManager;
  private statusBar: StatusBar;
  private designTree: DesignTreePanel;
  private dock: PanelDock | null = null;
  private compareBar?: CompareBar;
  private compareList?: CompareList;
  /** Active Compare With session, or null when not comparing. */
  private compare: CompareSession | null = null;
  /** Subbar elements Compare hides while it owns the strip. */
  private compareHides: HTMLElement[] = [];
  /** Pending recompute of an on-screen compare after a document edit. */
  private compareRefreshTimer: number | null = null;
  private partNotesTimer: number | null = null;
  /** What the marks on the drawing were worked out from (view/cutMarks.ts). */
  private cutMarksKey: string | null = null;
  /**
   * Optional because it is built after the ProjectManager that can ask it to
   * repaint — anything that clears the unsaved marker before the chrome exists
   * is already reflected by the top bar's own first render.
   */
  private topBar?: TopBar;
  private contextMenu = new ContextMenu();

  private currentSnap: SnapResult["snap"] = null;
  private currentHover: EntityId | null = null;
  /** Open Select Other list, and the timer waiting to open one. */
  private selectOtherClose: (() => void) | null = null;
  private selectOtherTimer: number | null = null;
  /** Where the pending list was armed, so a moved cursor cancels it. */
  private selectOtherAt: { x: number; y: number } | null = null;
  private currentHoverConstraint: EntityId | null = null;
  private currentHoverDimension: string | null = null;
  /** Babel diagnose-mode markers over located DXF-import problems, if any. */
  private dxfDiagnostics: DiagnosticMarker[] | null = null;
  /** Stitch tiled-milling preview (tile grid + registration features), if any. */
  private stitchPreview: StitchPreview | null = null;
  /** Ghost of the generator dialog's pending output (flipPreview idiom). */
  private generatorPreview: PreviewShape[] | null = null;
  private readonly generatorPreviewSink = (
    s: PreviewShape[] | null,
    hiddenIds?: ReadonlySet<string>,
  ): void => {
    this.generatorPreview = s;
    // Set every call, so clearing the ghost always restores what it stood in for.
    this.renderer.previewHiddenIds = new Set(hiddenIds ?? []);
    this.startHint?.update();
    this.requestRender();
  };
  private startHint: StartHint | null = null;
  /** The material under the drawing, and turning the two together. */
  private readonly cuts: CutsView;
  /** Flip (double-sided) preview (flip axis + registration pins), if any. */
  private flipPreview: FlipPreview | null = null;
  private renderScheduled = false;

  /** In-app clipboard: detached entity clones plus the group structure among
   *  them. Constraints/dimensions don't travel — copies come in unconstrained,
   *  like pattern instances. State and cascade live in {@link Clipboard}. */
  private clipboard: Clipboard;

  /** Where the banana for scale was last dragged to, mm, or null when it is not held. */
  private bananaHeld: Vec2 | null = null;
  /** Last pointer position on the canvas (CSS px), for cursor feedback. */
  private lastScreen: Vec2 | null = null;
  /** True between pointerdown and pointerup on the canvas. */
  private pointerActive = false;
  /** The affordance cursor computed at press time, held for the whole drag so
   *  a scale/rotate drag keeps its cursor even as the pointer leaves the handle. */
  private pressCursor: string | null = null;

  /** Public for the `window.__app` dev hook (CDP verification, CLI render). */
  readonly project: ProjectManager;

  // pan state
  private panning = false;
  private panLast: Vec2 = { x: 0, y: 0 };
  /**
   * A press that turns the view once it moves, and where it was last. `menu` is the
   * right-click menu's event, held back until it is clear that it was only a click.
   */
  private turning: { x: number; y: number; moved: boolean; menu: MouseEvent | null } | null = null;
  /** When a turn last ended, by the event clock. */
  private turnedAt = -Infinity;
  /**
   * Last middle-button press, for the double-click that fits the view.
   *
   * Timed by hand rather than read from `PointerEvent.detail`, which is the
   * obvious way and does not work: `detail` is the click count on a MOUSE
   * event, and on `pointerdown` Chrome leaves it **0** — measured, both
   * presses. Using it would have compiled, run, and silently never fired.
   */
  private lastMiddleDown: { t: number; x: number; y: number } = { t: 0, x: 0, y: 0 };
  private spaceDown = false;

  private dimEditor = new DimEditor();
  private typeToDrawEl: HTMLElement | null = null;
  /**
   * A requested-but-not-yet-built Type to Draw field. The open is deferred a
   * tick (so the pointer event that triggered it finishes first), which leaves a
   * window where the tool can finish or cancel before the field exists —
   * `closeTypeToDraw` has to be able to call that off, or the field appears over
   * a gesture that is already over.
   */
  private typeToDrawPending: ReturnType<typeof setTimeout> | null = null;
  /**
   * Bumped on every open request. Lets a commit tell "the tool replaced the
   * field" (polyline re-arming for its next segment) from "the tool is done",
   * so committing does not tear down the replacement.
   */
  private typeToDrawGen = 0;

  constructor(
    private canvas: HTMLCanvasElement,
    dom: {
      palette: HTMLElement;
      topbar: HTMLElement;
      settingsbar: HTMLElement;
      propertiesbar: HTMLElement;
      cambar: HTMLElement;
      constraintbar: HTMLElement;
      alignbar: HTMLElement;
      comparebar: HTMLElement;
      comparelist: HTMLElement;
      statusbar: HTMLElement;
      layersbar: HTMLElement;
      variablesbar: HTMLElement;
      canvasHost: HTMLElement;
    },
  ) {
    this.doc = new CADDocument({ width: 200, height: 150 }, "mm");
    // Drawing on, or importing into, this blank is a way to start a drawing too.
    this.doc.origin = getDefaultOrigin();
    this.renderer = new Renderer(canvas);
    this.patternBar.className = "pattern-link-bar";
    this.patternBar.hidden = true;
    dom.canvasHost.appendChild(this.patternBar);
    this.doc.onChange(() => this.updatePatternSelection());
    this.renderer.jointMarks = (doc) => jointMarks(doc, (j) => jointReasonText(doc, j));
    this.cuts = new CutsView({
      doc: this.doc,
      view: this.view,
      canvas: this.canvas,
      host: dom.canvasHost,
      requestRender: this.requestRender,
      comparing: () => this.compare !== null,
      settingChanged: () => this.project.cutsViewChanged(),
    });

    this.project = new ProjectManager(this.doc, {
      onDocumentChange: () => this.requestRender(),
      // A save clears the unsaved marker without touching the document, so the
      // top bar's own `doc.onChange` refresh never fires for it. Constructed
      // after this callback is defined, never called before — the field is set
      // in the same constructor, below.
      onDirtyChanged: () => this.topBar?.refresh(),
      onSolve: () => this.runSolve(),
      onFitView: () => this.fitView(),
      onToolpathsAdded: () => this.dock?.show("cambar"),
      onStockChanged: () => this.solver.onStockChanged(),
      onCloseEditors: (swap) => {
        this.dimEditor.close();
        this.closeTypeToDraw();
        // A document swap (New Project / open / draft restore) must not leave a
        // dialog open over the new document — it would act on geometry that's gone.
        closeAllModals();
        if (swap) this.cuts.forget();
      },
      onNewProject: () => this.cuts.startProject(),
      onOpened: () => showTooBigNotice(this.doc, getBed(), (sheet) => this.openRenest(sheet)),
      onDiagnostics: (diags) => {
        this.dxfDiagnostics = diags?.length
          ? diags.map((d) => ({ pos: d.pos, kind: d.kind }))
          : null;
        this.requestRender();
      },
    });
    // Warn on close while dirty, and flush the debounced autosave when the tab
    // is hidden. The app lives for the page's lifetime, so the disposer is
    // deliberately dropped.
    this.project.installLifecycleGuards();

    this.clipboard = new Clipboard(this.doc, {
      pushHistory: this.project.pushHistory,
      solve: () => this.runSolve(),
    });

    this.tools = new ToolManager(
      {
        doc: this.doc,
        view: this.view,
        requestRender: this.requestRender,
        snap: this.snapEngine,
        solve: (pins) => this.runSolve(pins),
        pushHistory: this.project.pushHistory,
        // Deferred through the arrow so `this.tools` is assigned by call time —
        // this object literal is an argument to its own constructor.
        activateTool: (id) => {
          this.dismissSelectOther();
          this.tools.activate(id);
        },
        dimensionsVisible: () => this.dimensionsVisible(),
        openDimEditor: (dim) => setTimeout(() => this.openDimEditor(dim), 0),
        openTypeToDraw: (worldPos, fields, handlers) => {
          this.typeToDrawGen++;
          if (this.typeToDrawPending) clearTimeout(this.typeToDrawPending);
          this.typeToDrawPending = setTimeout(() => {
            this.typeToDrawPending = null;
            this.openTypeToDraw(worldPos, fields, handlers);
          }, 0);
        },
        closeTypeToDraw: () => this.closeTypeToDraw(),
        currentDof: () => this.currentDof(),
        notify: (msg) => this.statusBar.flash(msg),
        setHint: (text) => this.statusBar.setHint(text ?? getToolHint(this.tools.active.id)),
      },
      // Every tool, in palette order, from the one table that also holds
      // their shortcuts, hints, groups and help entries. This used to be a
      // literal array of `new XTool()` calls that nothing kept in step with
      // that table — appending here was all it took to ship a tool with no
      // shortcut and no help. There is no array to append to now.
      createTools(),
      "select",
    );

    this.tools.onActiveChange(() => {
      this.updateCursor();
      this.statusBar.setHint(getToolHint(this.tools.active.id));
      track("tool_activated", { tool: this.tools.active.id });
    });
    this.updateCursor();

    this.designTree = new DesignTreePanel({
      container: dom.layersbar,
      doc: this.doc,
      inColumn: () => (this.dock?.placeOf("layersbar") ?? "right") === "right",
      onHoverEntity: (id) => this.setTreeHover({ entity: id }),
      onHoverDimension: (id) => this.setTreeHover({ dimension: id }),
      onHoverConstraint: (id) => this.setTreeHover({ constraint: id }),
      pushHistory: this.project.pushHistory,
      onDeleteSelection: () => void this.deleteSelected(),
      onGroup: () => runCommand(command("make-block"), this.commandContext()),
      onCutPart: (row) => this.openCutPart(row),
      onPutOnBoard: (row, board) => this.putPartsOnBoard(row, board),
    });
    new ToolPalette(dom.palette, this.tools, () => this.toggleDesignTree());
    const openMachineSettings = (): void =>
      showMachineSettingsDialog({
        doc: this.doc,
        pushHistory: this.project.pushHistory,
      });
    const openPlugins = (how?: PluginsDialogOpen): void => {
      void import("./ui/pluginsDialog").then(({ openPluginsDialog }) =>
        openPluginsDialog(pluginManager, pluginUpdates, undefined, how),
      );
    };
    const insertGenerator = (id: string): void => {
      // A plugin can be removed while its menu item is on screen.
      const gen = findGenerator(id);
      if (!gen) return;
      openGeneratorDialog({
        solve: () => this.runSolve(),
        doc: this.doc,
        pushHistory: this.project.pushHistory,
        gen,
        onInserted: (offStock) => {
          this.fitView();
          const off = crowdedParts(this.doc, offStock);
          if (off.length > 0) showRenestNotice(this.doc, off, () => this.openRenest(), "inserted");
        },
        onPreview: this.generatorPreviewSink,
      });
    };
    this.topBar = new TopBar(dom.topbar, this.doc, {
      onUndo: () => this.project.undoRedo("undo"),
      onRedo: () => this.project.undoRedo("redo"),
      canUndo: () => this.project.history.canUndo,
      canRedo: () => this.project.history.canRedo,
      getProjectName: () => this.project.currentFileName,
      isDirty: () => this.project.isDirty,
      onSettings: openMachineSettings,
      onAiAssistant: async () => {
        // Lazy-loaded so the AI assistant (and its deps) code-split out of the
        // initial bundle — it's a click-to-open, rarely-first feature.
        const { showAiAssistantDialog } = await import("./ui/aiAssistantDialog");
        showAiAssistantDialog(this.doc, this.project.currentFileName, {
          onImport: (file, name) => this.project.importChecked(file, name),
        });
      },
      file: {
        onNew: () => this.project.fileNew(),
        onStartScreen: () => this.openStartScreen(true),
        onOpen: () => this.project.fileOpen(),
        onCompare: () => void this.fileCompare(),
        onSave: () => void this.project.fileSave(),
        onSaveAs: () => void this.project.fileSaveAs(),
        onCopyFile: () => this.project.copyFileToClipboard(),
        onShareLink: () => {
          void this.project.copyShareLink();
        },
        onSaveToHub: () => {
          // Lazy-loaded for the same reason the AI assistant is: a dialog nobody
          // opens should not sit in the initial bundle.
          void (async () => {
            const { showHubSaveDialog } = await import("./ui/hubSaveDialog");
            const { serializeDoc } = await import("./io/fileio");
            track("hub_save_opened");
            // Same pair copyShareLink() uses: the document plus the name the
            // project is tracking, which is what serializeDoc writes as the
            // design's name.
            const file = serializeDoc(this.doc, this.project.currentFileName);
            const untitledName = t("topbar.untitled");
            const isUntitled =
              !this.project.currentFileName || this.project.currentFileName === untitledName;
            showHubSaveDialog({
              file,
              suggestedTitle: isUntitled ? "" : file.name || this.project.currentFileName || "",
              // Set only while the open document came from the hub, so a save
              // offers to record what it was built from.
              remixOf: hubOriginRef(),
              // Set only while the open document IS one of your hub designs, so a
              // save offers to write a new version of it rather than a duplicate.
              owned: ownedHubDesign(),
              onSaved: ({ title, username, slug, published }) => {
                if (title && isUntitled) {
                  this.project.currentFileName = title;
                  this.topBar?.refresh();
                }
                // What was just created is now the design this document is, so the
                // next Save updates it instead of making a "-2".
                rememberOwnedDesign({
                  username,
                  slug,
                  title,
                  status: published ? "published" : "draft",
                  version: 1,
                });
                this.project.hubLinkChanged();
              },
              onUpdated: (design) => {
                track("hub_design_updated", { version: design.version });
                rememberOwnedDesign(design);
                this.project.hubLinkChanged();
              },
            });
          })();
        },
        onOpenRecent: (e) => this.project.fileOpenRecent(e),
        onOpenExample: (e) => this.project.loadExample(e),
        onImportSvg: () => this.project.svgImport(),
        onImportDxf: () => this.project.dxfImport(),
        onExportDxf: () => this.project.dxfExport(),
        onImportImage: () => this.project.imageImport(),
        onImportStl: () => this.project.stlImport(),
        onExportStl: () => {
          const { ops, doc } = this.cuts.inView();
          openStlExportDialog({
            doc,
            ops,
            onExport: (options) => this.project.stlExport(options),
          });
        },
        onExportSvg: () => this.project.svgExport(),
        onOpenInDesktop: () => openInDesktopApp(() => this.project.downloadForDesktop()),
        onSaveSetup: () => void import("./ui/setupFileDialog").then((m) => m.saveSetup()),
        onLoadSetup: () => void import("./ui/setupFileDialog").then((m) => m.pickSetup(this.setupFileOptions())),
      },
      edit: this.commandContext(),
      insert: {
        generators: Object.values(GENERATORS).map((g) => ({
          id: g.id,
          name: g.name,
          description: g.description,
        })),
        pluginGenerators: () =>
          pluginGenerators().map((g) => ({ id: g.id, name: g.name, description: g.description })),
        onInsertGenerator: insertGenerator,
        onManagePlugins: () => openPlugins(),
      },
      plugins: {
        plugins: () => {
          const parts = pluginGenerators();
          return pluginManager.list().map((p) => ({
            id: p.manifest.id,
            name: p.manifest.name,
            parts: parts
              .filter((g) => pluginIdOf(g.id) === p.manifest.id)
              .map((g) => ({ id: g.id, name: g.name, description: g.description })),
            posts: (p.manifest.posts ?? []).map((c) => ({ name: c.name })),
            importers: (p.manifest.toolImporters ?? []).map((r) => ({ name: r.name, extensions: r.extensions })),
            commands: pluginCommands()
              .filter((c) => c.pluginId === p.manifest.id)
              .map((c) => ({
                id: c.id,
                name: c.name,
                description: c.description,
                hasParams: c.params.length > 0,
                enabled: commandTargets(this.doc, c) > 0,
              })),
          }));
        },
        onRunCommand: (id) => this.runPluginCommand(id),
        onInsertGenerator: insertGenerator,
        onOpenMachineSettings: openMachineSettings,
        onImportTools: () => openToolLibraryDialog(this.doc.displayUnit, { pickFile: true }),
        onOpenDialog: openPlugins,
      },
      view: {
        onFit: () => this.fitView(),
        onZoomSelection: () => this.fitSelection(),
        hasSelection: () => this.doc.selected.length > 0,
        onToggleDimensions: () => {
          this.renderer.showDimensions = !this.renderer.showDimensions;
          if (!this.renderer.showDimensions) {
            this.currentHoverDimension = null;
            if (this.doc.selectedDimensionId) this.doc.selectDimension(null);
          }
          this.requestRender();
        },
        areDimensionsVisible: () => this.renderer.showDimensions,
        onTogglePartNotes: () => {
          this.renderer.showPartNotes = !this.renderer.showPartNotes;
          this.refreshPartNotes();
          this.requestRender();
        },
        arePartNotesVisible: () => this.renderer.showPartNotes,
        onToggleToolpaths: () => {
          this.renderer.showToolpathBackplot = !this.renderer.showToolpathBackplot;
          this.requestRender();
        },
        areToolpathsVisible: () => this.renderer.showToolpathBackplot,
        onToggleSwath: () => {
          this.renderer.showToolpathSwath = !this.renderer.showToolpathSwath;
          this.requestRender();
        },
        isSwathVisible: () => this.renderer.showToolpathSwath,
        onToggleRotaryWrap: () => {
          this.renderer.showRotaryWrap = !this.renderer.showRotaryWrap;
          this.requestRender();
        },
        isRotaryWrapVisible: () => this.renderer.showRotaryWrap,
        isRotaryDoc: () => this.doc.isRotary,
        cuts: () => this.cuts,
      },
    });
    new SettingsBar(dom.settingsbar, this.doc, this.project.pushHistory, () =>
      this.solver.onStockChanged(),
    );
    new DesignStock(dom.propertiesbar, this.doc);
    new PropertiesBar(
      dom.propertiesbar,
      this.doc,
      this.project.pushHistory,
      () => {
        this.runSolve();
        return this.solver.result;
      },
      () => runCommand(command("toggle-construction"), this.commandContext()),
      (dim, v, expr, newVariable) => this.commitDimValue(dim, v, expr, newVariable),
      this.generatorPreviewSink,
    );
    this.statusBar = new StatusBar(
      dom.statusbar,
      this.doc,
      this.snapEngine,
      this.requestRender,
      () => this.selectUnderDefined(),
    );
    this.statusBar.setHint(getToolHint(this.tools.active.id));
    onLocaleChange(() => {
      this.statusBar.setHint(getToolHint(this.tools.active.id));
    });
    // After the status bar, design tree and renderer exist: the sinks read them
    // through `this`, and nothing above solves synchronously — every runSolve()
    // reference passed to a bar or dialog above is a closure invoked later.
    this.solver = new SolveCoordinator(this.doc, this.buildSolveSinks());
    // A plugin generator's run lands after the synchronous pass that needed it
    // (a stale check after a variable edit, a stock-placed rebuild) has moved
    // on without it. Repeat that pass now. It is idempotent, and like the pass
    // it stands in for, it takes no undo step of its own.
    onGeneratorReady(() => this.solver.onStockChanged());
    // Installed plugins' generators join the Insert menu. The sandbox itself
    // starts only when one of them is first used. Then, at most once a day, ask
    // whether any has a newer version; installing one is the user's click, in
    // Plugins ▸ Manage plugins.
    void pluginManager
      .start()
      .then(() => pluginUpdates.checkIfDue())
      .then((found) => {
        if (found.length === 0) return;
        const names = found
          .map((u) => pluginManager.list().find((p) => p.manifest.id === u.id)?.manifest.name ?? u.id)
          .join(", ");
        toast(
          t("plugins.updatesToast", {
            names,
            menu: `${t("menu.plugins")} ▸ ${t("plugins.menuManage").replace(/…$/, "")}`,
          }),
          8000,
        );
      })
      .catch(() => {});
    new ConstraintBar(
      dom.constraintbar,
      this.doc,
      () => {
        this.runSolve();
        return this.solver.result;
      },
      this.project.pushHistory,
      () => this.project.undoRedo("undo"),
      () => {
        // Unless it was moved out, the panel lives on the Design tab. A click on the
        // tab, so there is one place that switches tabs (main.ts).
        if (dom.variablesbar.closest(".rtab-content")) {
          document.querySelector<HTMLButtonElement>('.rtab[data-tab="draw"]')?.click();
        }
        variablesBar.reveal();
      },
    );
    new AlignBar(dom.alignbar, this.doc, (axis) => this.centerSelection(axis));
    this.compareBar = new CompareBar(dom.comparebar, {
      onToggle: (key, on) => this.setCompareClassVisible(key, on),
      onStep: (d) => this.stepCompare(d),
      onExit: () => this.exitCompare(),
    });
    this.compareList = new CompareList(dom.comparelist, {
      onPick: (i) => this.goToChange(i),
    });
    // Compare owns the subbar and the right panel for as long as it is on, and the
    // panels that were moved out of it.
    this.compareHides = [
      dom.constraintbar,
      dom.alignbar,
      ...(dom.comparelist.parentElement?.querySelectorAll<HTMLElement>(
        "#right-tabs, .rtab-content",
      ) ?? []),
      ...document.querySelectorAll<HTMLElement>("#left-dock, #float-dock"),
    ];
    new CamBar(
      dom.cambar,
      this.doc,
      this.project.pushHistory,
      (p) => {
        this.stitchPreview = p;
        this.requestRender();
      },
      (p) => {
        this.flipPreview = p;
        this.requestRender();
      },
      () => this.project.currentFileName,
      () => this.openRenest(),
      (now) => {
        if (now !== "picking") this.toolpathForm(now === "open");
        else if (this.tools.active.id !== "select") {
          this.dismissSelectOther();
          this.tools.activate("select");
        }
      },
    );
    const variablesBar = new VariablesBar(
      dom.variablesbar,
      this.doc,
      () => this.onVariablesChanged(),
      this.project.pushHistory,
    );

    this.startHint = new StartHint(
      dom.canvasHost,
      this.doc,
      // An Insert dialog's preview is drawn on the canvas, and the prompt covered it.
      () => this.tools.active.id === "select" && !this.generatorPreview,
    );
    this.tools.onActiveChange(() => this.startHint?.update());

    this.tools.onActiveChange(() => this.cuts.toolPicked(this.tools.active.id));

    this.doc.onChange(this.requestRender);
    // Drag releases, arrow nudges and property edits can emit a change
    // without a final unpinned solve. Wait until the whole edit has landed.
    let queued = false;
    this.doc.onChange((viewOnly) => {
      if (viewOnly || queued || !this.doc.patterns.length) return;
      queued = true;
      queueMicrotask(() => {
        try {
          if (this.doc.patterns.some(p => boundaryPolygonFor(this.doc, p) !== "missing" &&
            linkedPatternNeedsSync(this.doc, p))) this.runSolve();
        } finally {
          queued = false;
        }
      });
    });
    this.doc.onChange(() => this.schedulePartNotes());
    this.doc.onChange(() => this.scheduleCompareRefresh());

    this.bindEvents();
    this.handleResize();
    this.initialFit();

    // Load bundled fonts in the background; re-SOLVE when they arrive. A text
    // entity's centre/box points derive from real ink extents, so any centring or
    // dimension constraint solved against the pre-load 0.6-em estimate must be
    // re-solved once the font lands (runSolve ends with a render). Bundled fonts
    // aren't embedded in .rcam files, so this is the common open-a-file path.
    void initBundledFonts(() => this.runSolve());

    // A shared-design link (#d=…) takes over startup; otherwise show the welcome
    // screen for a fresh empty project.
    void this.openInitialContent();
  }

  private async openInitialContent(): Promise<void> {
    // No safety notice here: it is asked for the first time a program would leave the
    // app (requireSafetyAgreement), not on arrival, where it turned people away before
    // they had seen anything.
    const shared = await consumeSharedDesign();
    if (shared) {
      track("design_link_opened");
      if (!this.project.loadDocument(shared.file, shared.name)) this.openStartScreen();
      return;
    }

    // A design published on rcamhub, opened by reference rather than by having
    // the whole document in the URL. Checked after the share link because a
    // share link is self-contained and cannot fail on the network.
    const fromHub = await consumeHubLink();
    if (fromHub) {
      track("hub_design_opened", { own: Boolean(fromHub.owned) });
      if (!this.project.loadDocument(fromHub.file, fromHub.name)) {
        this.openStartScreen(); // nothing was opened, so there is nothing behind it
        return;
      }
      // After the load, which clears it: this is the one document that IS the
      // hub's, and saving it back may offer to record that — or, when it is
      // yours, to write a new version of it.
      rememberHubOrigin(fromHub.ref);
      if (fromHub.owned) rememberOwnedDesign(fromHub.owned);
      return;
    }

    // The desktop app may already have opened a double-clicked file.
    if (this.project.openedFromOs) return;
    this.openStartScreen();
  }

  /** Show the start screen (welcome splash). At launch it is a STRICT modal —
   *  nothing exists behind it, the user must pick an option. Reopened from
   *  File → Start Screen it is dismissable (Escape / click outside the card):
   *  every card replaces the current document, so peeking at the examples must
   *  not strand the user away from their work. */
  private openStartScreen(dismissable = false): void {
    showWelcomeScreen(
      // fileNew (not openSetupDialog) so a mid-session "New Project" from the
      // reopened splash still confirms before discarding real work; at launch the
      // doc is empty so the confirm is skipped — same as before.
      () => this.project.fileNew(),
      () => void this.project.openOrImport(),
      (entry) => this.project.fileOpenRecent(entry),
      () => this.project.restoreDraft(),
      (entry) => this.project.loadExample(entry),
      {
        dismissable,
        onOpenHubDesign: (design) => this.project.openHubDesign(design),
      },
    );
  }

  /**
   * With a selection: toggles THOSE entities' own `isConstruction` — a
   * property of the selected geometry, nothing else. With nothing selected:
   * toggles `doc.isConstructionMode`, the mode that decides what NEW shapes
   * get drawn as. These used to be coupled (selecting a shape and marking it
   * construction also silently armed construction mode for whatever you drew
   * next) — surprising, and not what either action asked for.
   */

  // --- render loop ---------------------------------------------------------
  private requestRender = (): void => {
    if (this.renderScheduled) return;
    this.renderScheduled = true;
    requestAnimationFrame(() => {
      this.renderScheduled = false;
      this.render();
    });
  };

  // --- constraint solving --------------------------------------------------
  /**
   * Solve orchestration lives in {@link SolveCoordinator}, wired to the renderer,
   * status bar and design tree through the sinks built in `buildSolveSinks`.
   * The methods below are thin forwarders kept so the ~20 call sites across this
   * class read the same as before.
   */
  private solver!: SolveCoordinator;

  /**
   * The last per-entity DOF status, kept so the status bar's readout can act on
   * it. Read from the same publish that colours the canvas, so "the blue
   * geometry" and "what clicking selects" cannot come apart.
   */
  private entityStatus: EntityStatusMap = new Map();

  /**
   * Select every entity the solver still considers loose — what the canvas is
   * already drawing blue.
   *
   * The status bar has always been able to say HOW MANY degrees of freedom are
   * left, and the canvas has always been able to show WHICH geometry carries
   * them, but nothing joined the two: the number was not clickable and the
   * colour was not explained. Selecting them is the useful join, because a
   * selection is what the constraint bar acts on — see the loose geometry, then
   * constrain it, without hunting for it first.
   */
  private selectUnderDefined(): void {
    this.doc.clearSelection();
    let n = 0;
    for (const e of this.doc.entities) {
      // Every document carries the WCS origin as a hidden PointEntity, and
      // `isPickable` does not exclude it. It can never be reported loose today
      // — the solver fixes its DOFs, so it contributes no variables and never
      // reaches the status map — but a loop over doc.entities that does not say
      // so is how the origin ends up selected the day that changes.
      if (e.id === ORIGIN_ENTITY_ID) continue;
      if (this.entityStatus.get(e.id) !== "under-defined") continue;
      if (!this.doc.isPickable(e)) continue; // hidden or locked: not selectable
      e.selected = true;
      n++;
    }
    this.doc.emitChange();
    this.requestRender();
    // A count, because the answer can be "none you can reach": the loose
    // geometry may all be on a hidden or locked layer, and a silent no-op there
    // reads as a broken control.
    this.statusBar.flash(
      n === 0 ? t("appMsgs.noLooseGeometry") : tPlural("appMsgs.selectedLoose", n),
      n === 0 ? "warn" : "info",
    );
  }

  /**
   * What the SESSION commands are allowed to reach — undo/redo, the file
   * operations, the design tree, the help surfaces.
   *
   * Deliberately disjoint from {@link commandContext}. Merging the two would put
   * `fileNew` within reach of `paste`, and would collapse `CommandContext.undo`
   * ("roll back the pushHistory I just did") into the user-facing Undo, which is
   * already wired to the same call — see the note atop shell/appCommands.ts.
   */
  private appCommandContext(): AppCommandContext {
    return {
      undoRedo: (dir) => this.project.undoRedo(dir),
      fileNew: () => this.project.fileNew(),
      fileOpen: () => void this.project.fileOpen(),
      fileSave: () => void this.project.fileSave(),
      fileSaveAs: () => void this.project.fileSaveAs(),
      toggleDesignTree: () => this.toggleDesignTree(),
      toggleCuts: () => this.cuts.toggle(),
      showHelp: () => showHelpDialog(),
      showShortcuts: () => showShortcutOverlay(),
    };
  }

  /** Run whichever table the chord came from, with that table's own context. */
  private runChord(hit: ChordHit): void {
    if (hit.kind === "edit") runCommand(hit.command, this.commandContext());
    else hit.command.run(this.appCommandContext());
  }

  /**
   * What the editing commands are allowed to reach.
   *
   * Everything the table in `shell/commands.ts` needs from the running editor,
   * and nothing else — the menus that render those commands no longer get a
   * bundle of fourteen named callbacks each, which is how the Edit menu and the
   * context menu came to disagree about the same command.
   *
   * `pointerWorld` is per-invocation (the context menu passes the click point so
   * Paste lands under the cursor), so callers spread this and add it rather than
   * holding a context that pretends to know where the pointer is.
   */
  /** The Nest Parts on Sheets dialog, as the CAM bar's button opens it. */
  private openRenest(sheet?: { width: number; height: number }): void {
    const ctx = this.commandContext();
    openRenestDialog({
      doc: this.doc,
      pushHistory: () => ctx.pushHistory(),
      undo: () => ctx.undo(),
      solve: () => ctx.solve(),
      sheet,
    });
  }

  private putPartsOnBoard(row: PartRow, board: Board | null | "new"): void {
    const ctx = this.commandContext();
    const count = this.doc.boards.length;
    const deps = {
      doc: this.doc,
      pushHistory: () => ctx.pushHistory(),
      undo: () => ctx.undo(),
      solve: () => ctx.solve(),
    };
    // A board that was not there is outside the view.
    void movePartsToBoard(deps, row, board).then(() => {
      if (this.doc.boards.length !== count) this.fitView();
    });
  }

  private openCutPart(row: PartRow, part?: PartInfo): void {
    openCutPartDialog({
      doc: this.doc,
      row,
      part,
      projectName: () => this.project.currentFileName,
    });
  }

  private commandContext(pointerWorld?: Vec2): CommandContext {
    return {
      doc: this.doc,
      clipboard: this.clipboard,
      pointerWorld,
      pushHistory: () => this.project.pushHistory(),
      undo: () => this.project.undoRedo("undo"),
      solve: () => this.runSolve(),
      lastSolveConverged: () => this.solver.result?.converged ?? null,
      flash: (msg) => this.statusBar.flash(msg),
      staleCount: () => this.solver.staleCount,
      regenerateStalePatterns: () => this.doRegeneratePatterns(),
      deleteSelection: () => void this.deleteSelected(),
      fitView: () => this.fitView(),
      fitSelection: () => this.fitSelection(),
      cutPart: (row, part) => this.openCutPart(row, part),
      previewSink: this.generatorPreviewSink,
    };
  }

  /** The UI fan-out for the coordinator. Grouped by fact, not by widget. */
  private buildSolveSinks(): SolveSinks {
    return {
      publishEntityStatus: (status) => {
        this.entityStatus = status;
        this.renderer.entityStatus = status;
        this.designTree.setEntityStatus(status);
      },
      publishSolveStatus: (res, anyUnderDefined) => {
        this.statusBar.setSolveStatus(res, anyUnderDefined);
        this.designTree.setSolveStatus(solveStatusLabel(res, anyUnderDefined));
      },
      publishPatternStaleness: (staleEntityIds, staleCount, blockedCount) => {
        this.renderer.stalePatternEntityIds = staleEntityIds;
        this.statusBar.setPatternStatus(staleCount, blockedCount);
      },
      publishDetachedDimensions: (count) => this.statusBar.setDetachedDimensions(count),
      partsOutgrown: (parts) => {
        const crowded = crowdedParts(this.doc, parts);
        if (crowded.length > 0) showRenestNotice(this.doc, crowded, () => this.openRenest());
      },
      shapesStranded: (ids) => showStrandedNotice(this.doc, ids, () => this.selectAndShow(ids)),
      partProblems: (ids) => showPartProblemNotice(this.doc, ids, (shapes) => this.selectAndShow(shapes)),
      requestRender: () => this.requestRender(),
      pushHistory: () => this.project.pushHistory(),
    };
  }

  private selectAndShow(ids: readonly string[]): void {
    const its = new Set(ids);
    for (const e of this.doc.entities) e.selected = its.has(e.id);
    this.doc.emitChange();
    this.fitSelection();
  }

  private currentDof(): number {
    return this.solver.dof;
  }

  private onVariablesChanged(): void {
    this.solver.onVariablesChanged();
  }

  private runSolve(pins?: PinMap): void {
    this.solver.run(pins);
  }

  private doRegeneratePatterns(): void {
    this.solver.regenerateStale();
  }

  private editPatternMaster(id: string | null): void {
    this.doc.editingPatternId = id;
    const pat = this.doc.editingPattern;
    if (pat) {
      const sources = new Set(pat.sourceIds);
      this.doc.clearSelection();
      for (const e of this.doc.entities) e.selected = sources.has(e.id);
    }
    this.doc.emitViewChange();
  }

  private updatePatternSelection(): void {
    const { patternMasters, linkedSelection } = this.renderer;
    linkedSelection.clear();
    patternMasters.clear();
    const bar = this.patternBar;
    const editing = this.doc.editingPattern;
    const selected = new Set(this.doc.patterns.length ? this.doc.selected.map(e => e.id) : []);
    const matches = this.doc.patterns.filter(p => {
      if (p.kind === "hex" || !selected.size) return false;
      let hit = false;
      for (const row of p.instanceIds) {
        for (const id of row) if (selected.has(id)) {
          linkedSelection.add(id);
          hit = true;
        }
      }
      return hit;
    });
    const pat = editing ?? matches[0];
    bar.hidden = !pat;
    if (!pat) return;
    for (const p of editing ? [editing] : matches) {
      for (const id of p.sourceIds) patternMasters.add(id);
    }
    const linear = pat.kind === "linear";
    const message = editing ? t(linear ? "patterns.editingLinear" : "patterns.editingCircular")
      : matches.length === 1 ? t(linear ? "patterns.linkedLinear" : "patterns.linkedCircular")
      : t("patterns.linkedSeveral", { n: matches.length });
    const blocked = boundaryPolygonFor(this.doc, pat) === "missing" ||
      (!!this.doc.editingBlock && this.doc.editingBlock !== pat.masterGroupId);
    const key = JSON.stringify([message, pat.id, blocked]);
    if (bar.dataset.key === key) return;
    bar.dataset.key = key;
    bar.replaceChildren(document.createTextNode(message));
    if (!editing && matches.length !== 1) return;
    const button = document.createElement("button");
    button.className = "btn";
    button.textContent = t(editing ? "patterns.editingDone" : "patterns.editMaster");
    button.disabled = !editing && blocked;
    button.onclick = () => this.editPatternMaster(editing ? null : pat.id);
    bar.appendChild(button);
  }

  private render(): void {
    const to = this.tools.overlay();
    const overlay: Overlay = {
      previews: this.generatorPreview ? to.previews.concat(this.generatorPreview) : to.previews,
      selectionRect: to.selectionRect,
      snap: to.snap ?? this.currentSnap,
      hover: this.currentHover,
      hoverConstraint: this.currentHoverConstraint,
      hoverDimension: this.currentHoverDimension,
      transformBox: to.transformBox,
      alignmentGuides: to.alignmentGuides ?? null,
      diagnostics: this.dxfDiagnostics,
      stitchPreview: this.stitchPreview,
      flipPreview: this.flipPreview,
    };
    const { under, notes, drawn } = this.cuts.paint(this.tools.active.id);
    this.statusBar.setZoom(this.view.scale);
    if (!drawn) return;
    this.renderer.under = under;
    this.renderer.notes = notes;
    measure("render", () => this.renderer.render(this.doc, this.view, overlay));
  }

  // --- view fitting --------------------------------------------------------
  private fitView(): void {
    const wa: Bounds = {
      min: { x: 0, y: 0 },
      max: { x: this.doc.canvas.width, y: this.doc.canvas.height },
    };
    const gb = this.doc.bounds();
    let b = gb ? unionBounds(wa, gb) : wa;
    for (const s of onSeveralSheets(this.doc) ? sheetRects(this.doc) : [])
      b = unionBounds(b, { min: { x: s.x, y: s.y }, max: { x: s.x + s.width, y: s.y + s.height } });
    this.cuts.finishTurn();
    const [box, below, above] = this.cuts.extent(b);
    this.view.fit(box, 48, below, above);
    this.requestRender();
  }

  /**
   * Zoom to the selected geometry alone (#247).
   *
   * `fitView` deliberately fits the work area UNION everything, so a 5mm detail
   * on a 1200mm sheet could only be reached by scroll-wheeling to it.
   *
   * The padding that keeps a point or a perfectly horizontal line from pinning
   * the scale to MAX_SCALE lives in `zoomToSelectionBounds`, where a test can
   * reach it without a DOM.
   */
  private fitSelection(): void {
    const b = zoomToSelectionBounds(this.doc.selected);
    if (!b) return;
    if (this.cuts.rolled) {
      this.fitView();
      return;
    }
    this.cuts.finishTurn();
    this.view.fit(b, 48);
    this.requestRender();
  }

  /** Initial view for a new empty document: origin near lower-left with work area visible above. */
  private initialFit(): void {
    const w = this.view.width;
    const h = this.view.height;
    if (w === 0 || h === 0) {
      this.fitView();
      return;
    }
    const workW = this.doc.canvas.width;
    const workH = this.doc.canvas.height;
    // Scale so the work area fills ~65% of the viewport in the tighter dimension.
    const scale = Math.min((w * 0.65) / workW, (h * 0.6) / workH);
    this.view.scale = Math.max(0.02, Math.min(400, scale));
    // Place origin at 28% from left, 68% from top — comfortable lower-left anchor.
    this.view.tx = w * 0.28;
    this.view.ty = h * 0.68;
    this.requestRender();
  }

  // --- sizing --------------------------------------------------------------
  private handleResize = (): void => {
    const { width, height } = this.renderer.resize();
    this.view.setSize(width, height);
    this.requestRender();
  };

  /** The side panels have their places. */
  useDock(dock: PanelDock): void {
    this.dock = dock;
    const placed = () => {
      // The palette button lights while the tree is at full height on the left.
      document.body.classList.toggle("design-tree-open", dock.placeOf("layersbar") === "left");
      this.designTree.refresh();
    };
    dock.onPlaced = (id) => {
      if (id === "layersbar") placed();
    };
    placed();
  }

  /** The Design Tree beside the drawing at full height, or back in the column on the right. */
  private toggleDesignTree(): void {
    const left = this.dock?.placeOf("layersbar") === "left";
    this.designTree.setOpen(true);
    // Not to the front: from the Toolpaths tab, that would swap the panel being worked in.
    this.dock?.move("layersbar", left ? "right" : "left", false);
  }

  /**
   * The toolpath form has opened, or closed. Its column is wider than the list's, and it asks
   * for shapes from the drawing: if that pushed some out of view, fit the drawing for as long
   * as the form is up.
   */
  private toolpathForm(open: boolean): void {
    const { view } = this;
    const same = (v: { scale: number; tx: number; ty: number }) =>
      v.scale === view.scale && v.tx === view.tx && v.ty === view.ty;
    const allSeen = open && !view.turned && this.drawingInView();
    this.handleResize();
    if (allSeen && !this.drawingInView()) {
      const { scale, tx, ty } = view;
      this.fitView();
      this.fittedForForm = {
        was: { scale, tx, ty },
        now: { scale: view.scale, tx: view.tx, ty: view.ty },
      };
    } else if (!open && this.fittedForForm) {
      // Not if the user has moved or zoomed since.
      if (!view.turned && same(this.fittedForForm.now)) Object.assign(view, this.fittedForForm.was);
      this.fittedForForm = null;
    }
  }

  private drawingInView(): boolean {
    const b = this.doc.bounds();
    if (!b) return true;
    const [p, q] = [b.min, b.max].map((c) => this.view.worldOnScreen(c));
    return p.x >= 0 && q.x <= this.view.width && q.y >= 0 && p.y <= this.view.height;
  }

  // --- event wiring --------------------------------------------------------
  private bindEvents(): void {
    const c = this.canvas;
    c.addEventListener("pointerdown", this.onPointerDown);
    c.addEventListener("pointermove", this.onPointerMove);
    c.addEventListener("pointerup", this.onPointerUp);
    c.addEventListener("pointercancel", this.onPointerCancel);
    c.addEventListener("dblclick", this.onDoubleClick);
    c.addEventListener("wheel", this.onWheel, { passive: false });
    c.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      // The right button also turns the view, and which of the two a press is shows
      // only once it moves or is let go. A Mac and Linux send this on the press, so
      // there it waits for the release; Windows sends it on the release.
      if (this.turning) this.turning.menu = e;
      else if (e.timeStamp - this.turnedAt > 300) this.onContextMenu(e);
    });

    window.addEventListener("keydown", this.onKeyDown);
    window.addEventListener("keyup", this.onKeyUp);
    window.addEventListener("resize", this.handleResize);
    new ResizeObserver(this.handleResize).observe(c.parentElement!);
  }

  /**
   * Where the pointer is on the drawing, in the plane pixels every tool works in
   * (view/viewport.ts). The one place a turned view is taken into account.
   */
  private screenOf(ev: PointerEvent | WheelEvent | MouseEvent): Vec2 {
    return this.view.screenToPlane(this.canvasPoint(ev));
  }

  /** Where the pointer is on the canvas, as it is seen. */
  private canvasPoint(ev: MouseEvent): Vec2 {
    const rect = this.canvas.getBoundingClientRect();
    return { x: ev.clientX - rect.left, y: ev.clientY - rect.top };
  }

  private toolEvent(ev: PointerEvent | MouseEvent, screen: Vec2): ToolPointerEvent {
    // Ctrl suppresses snapping. SelectTool has honoured this while DRAGGING
    // existing geometry for a while — and the Object-snap tooltip promises it —
    // but nothing honoured it while DRAWING, so holding Ctrl on a rectangle's
    // second corner did nothing and the point still jumped to a snap. This is
    // the one place every tool gets its snapped position, so applying it here
    // makes the modifier mean the same thing everywhere.
    //
    // Ctrl, not Alt: Alt already means "from centre" in rectTool (and rotate in
    // SelectTool), and Shift is ortho. Ctrl+click in SelectTool picks points,
    // which reads worldRaw and so is unaffected.
    const raw = this.view.screenToWorld(screen);
    if (ev.ctrlKey) {
      this.currentSnap = null;
      return {
        world: raw,
        worldRaw: raw,
        screen,
        snap: null,
        button: ev.button,
        shiftKey: ev.shiftKey,
        ctrlKey: true,
        altKey: ev.altKey,
      };
    }
    const snap = this.snapEngine.resolve(screen, this.view, this.doc);
    this.currentSnap = snap.snap;
    return {
      world: snap.world,
      worldRaw: raw,
      screen,
      snap: snap.snap,
      button: ev.button,
      shiftKey: ev.shiftKey,
      ctrlKey: ev.ctrlKey,
      altKey: ev.altKey,
    };
  }

  // --- cursor feedback ------------------------------------------------------

  private dimensionsVisible(): boolean {
    return this.renderer.showDimensions && this.renderer.notes > 0;
  }

  private updateCursor(): void {
    this.canvas.style.cursor = this.computeCursor();
  }

  /** What a click at the current pointer position would act on, as a cursor:
   *  resize/rotate over transform handles, pointer over grabbable points,
   *  move/grabbing over entity bodies, grab(bing) for panning. */
  private computeCursor(): string {
    if (this.panning || this.turning?.moved || this.bananaHeld) return "grabbing";
    if (this.spaceDown || this.cuts.rolled) return "grab";
    if (this.tools.active.id !== "select") return "crosshair";
    if (this.pointerActive && this.pressCursor) {
      return this.pressCursor === "move" ? "grabbing" : this.pressCursor;
    }
    const screen = this.lastScreen;
    if (!screen) return "default";
    const grip = this.gripCursor(screen);
    if (grip) return grip;
    if (this.overBanana(screen)) return "grab";
    return this.currentHover ? "move" : "default";
  }

  /** The cursor for a point, handle or label that is there to be dragged, or null. */
  private gripCursor(screen: Vec2): string | null {
    // DOF points before transform handles, in the SAME order SelectTool hit-tests
    // them (see its onPointerDown). The two sit on top of each other constantly —
    // a selected line's endpoints are its bbox corners — so testing them in
    // opposite orders would show a resize cursor over a press that drags a point.
    // A cursor that names the wrong action is worse than no cursor at all.
    for (const ent of this.doc.movableSelection) {
      if (!this.doc.isPickable(ent) || this.doc.selectionGroupOf(ent.id)) continue;
      // `dragOnlyPoints` included for the same reason the order matters: a
      // polybezier's handles are grabbable but are not DOFs, so leaving them
      // out gives NO affordance at all over a press that drags a handle —
      // measured in the app as `default`, not the resize cursor the comment
      // above describes for the DOF-versus-transform-handle case.
      for (const p of [...ent.dofPoints(), ...ent.dragOnlyPoints()]) {
        if (dist(screen, this.view.worldToScreen(p.pos)) < 10) return "pointer";
      }
    }
    const box = computeTransformBox(this.doc, this.view);
    if (box) {
      for (const h of box.handles) {
        if (dist(screen, this.view.worldToScreen(h.pos)) <= 10) {
          return h.type === "rotate" ? ROTATE_CURSOR : (RESIZE_CURSORS[h.id] ?? "default");
        }
      }
    }

    const geo: Geo = docGeo(this.doc);
    for (const dim of this.dimensionsVisible() ? this.doc.dimensions : []) {
      if (!annotationVisible(this.doc, geo, dim)) continue;
      const layout = dimensionLayout(dim, geo, this.doc.displayUnit, this.view.scale);
      if (layout) {
        const labelScreenDist = dist(screen, this.view.worldToScreen(layout.textPos));
        if (labelScreenDist < 12) return "move";
      }
    }
    return null;
  }

  /**
   * Whether a press here takes hold of the banana. Lines are drawn over it, so they are
   * picked first, as far as they can be seen: at the top of the Show cuts slider only what
   * is selected is. A picture is under it.
   */
  private overBanana(screen: Vec2): boolean {
    if (this.tools.active.id !== "select" || this.doc.regionPickHandler) return false;
    if (!this.cuts.bananaAt(this.view.planeToScreen(screen))) return false;
    const lines = this.renderer.under?.drawing !== 0;
    if (lines && (this.currentHoverDimension || pickConstraintAt(this.doc, this.view, screen)))
      return false;
    return !this.doc
      .hitTestAll(this.view.screenToWorld(screen), this.view.toWorldLen(HOVER_TOLERANCE_PX))
      .some((e) => e.type !== "image" && (lines || e.selected));
  }

  // --- pointer -------------------------------------------------------------
  private onPointerDown = (ev: PointerEvent): void => {
    this.cuts.finishTurn();
    const screen = this.screenOf(ev);
    this.lastScreen = screen;
    // A press on the CANVAS means the user chose to pick the topmost after all
    // (or to do something else entirely). The list's own rows stop propagation,
    // so picking from it never reaches here.
    this.dismissSelectOther();
    // Double-click the middle button to fit the drawing — Zoom Extents, the way
    // AutoCAD and Fusion both spell it, and the reflex a CAD user reaches for
    // when the model has gone off screen. It cost nothing to add: `fit-view` is
    // the one view command with no shortcut at all (`z` already zooms to the
    // selection), and the single letters are gone — every one but `k` is a tool.
    if (ev.button === 1) {
      const now = performance.now();
      const near =
        Math.abs(screen.x - this.lastMiddleDown.x) < 5 &&
        Math.abs(screen.y - this.lastMiddleDown.y) < 5;
      if (near && now - this.lastMiddleDown.t < 500) {
        // Cleared, so a third press starts a fresh pair rather than fitting again.
        this.lastMiddleDown = { t: 0, x: 0, y: 0 };
        this.fitView();
        ev.preventDefault();
        return;
      }
      this.lastMiddleDown = { t: now, x: screen.x, y: screen.y };
    }
    if (
      this.cuts.available &&
      (ev.button === 2 ||
        (ev.button === 1 && ev.shiftKey) ||
        // Nothing can be picked on a bar, so there the left button turns it too.
        (ev.button === 0 && this.cuts.rolled && !this.spaceDown))
    ) {
      this.turning = { x: ev.clientX, y: ev.clientY, moved: false, menu: null };
      this.canvas.setPointerCapture(ev.pointerId);
      ev.preventDefault();
      return;
    }
    const isPan = ev.button === 1 || (ev.button === 0 && this.spaceDown);
    if (isPan) {
      this.panning = true;
      this.panLast = { x: ev.clientX, y: ev.clientY };
      this.canvas.setPointerCapture(ev.pointerId);
      this.updateCursor();
      ev.preventDefault();
      return;
    }
    if (ev.button === 0 && this.doc.regionPickHandler) {
      if (this.doc.regionPickHandler(this.view.screenToWorld(screen))) {
        this.requestRender();
        return;
      }
    }
    // Shift and Ctrl add to the selection, and the banana is never in that.
    if (ev.button === 0 && !ev.shiftKey && !ev.ctrlKey) {
      if (!this.gripCursor(screen) && this.overBanana(screen)) {
        this.bananaHeld = this.view.screenToWorld(screen);
        this.canvas.setPointerCapture(ev.pointerId);
        this.updateCursor();
        return;
      }
    }
    // Freeze the affordance cursor for the duration of the drag.
    if (ev.button === 0) {
      this.pointerActive = true;
      // Hold the design tree's rebuilds for the gesture — a scale/rotate drag
      // emits a document change per pointer move. See DesignTreePanel.setSuspended.
      this.designTree.setSuspended(true);
      const c = this.computeCursor();
      this.pressCursor = c === "default" ? null : c;
    }
    this.canvas.setPointerCapture(ev.pointerId);
    this.tools.pointerDown(this.toolEvent(ev, screen));
    this.updateCursor();
    this.requestRender();
  };

  /**
   * Highlight what the pointer is over in the design tree. Exactly one kind of
   * hover can be live at a time — the same invariant the canvas hover keeps —
   * so passing one clears the other two, and passing null clears everything.
   * Safe to leave set while the pointer is on the panel: the next canvas
   * pointermove recomputes all three from the cursor anyway.
   */
  private setTreeHover(h: {
    entity?: EntityId | null;
    dimension?: string | null;
    constraint?: EntityId | null;
  }): void {
    const next = {
      hover: h.entity ?? null,
      dim: h.dimension ?? null,
      con: h.constraint ?? null,
    };
    if (
      this.currentHover === next.hover &&
      this.currentHoverDimension === next.dim &&
      this.currentHoverConstraint === next.con
    )
      return;
    this.currentHover = next.hover;
    this.currentHoverDimension = next.dim;
    this.currentHoverConstraint = next.con;
    this.requestRender();
  }

  private onPointerMove = (ev: PointerEvent): void => {
    if (this.turning) {
      const [dx, dy] = [ev.clientX - this.turning.x, ev.clientY - this.turning.y];
      if (!this.turning.moved) {
        if (Math.hypot(dx, dy) < TURN_AFTER_PX) return;
        this.turning.moved = true;
        this.cuts.beginTurn();
        this.updateCursor();
      }
      this.turning.x = ev.clientX;
      this.turning.y = ev.clientY;
      this.cuts.turnBy(dx, dy);
      return;
    }
    const screen = this.screenOf(ev);
    this.lastScreen = screen;
    if (this.panning) {
      this.view.panBy(ev.clientX - this.panLast.x, ev.clientY - this.panLast.y);
      this.panLast = { x: ev.clientX, y: ev.clientY };
      this.statusBar.setCursor(this.view.screenToWorld(screen));
      this.requestRender();
      return;
    }
    if (this.bananaHeld) {
      const to = this.view.screenToWorld(screen);
      this.cuts.moveBanana(to.x - this.bananaHeld.x, to.y - this.bananaHeld.y);
      this.bananaHeld = to;
      this.statusBar.setCursor(to);
      return;
    }
    if (this.cuts.rolled) return;
    const e = this.toolEvent(ev, screen);
    if (this.doc.regionHoverHandler) this.doc.regionHoverHandler(e.worldRaw);
    const prevHover = this.currentHover;
    const prevHoverConstraint = this.currentHoverConstraint;
    const prevHoverDim = this.currentHoverDimension;

    this.currentHover =
      this.tools.active.id === "select" || this.tools.active.id === "offset"
        ? (this.doc.hitTest(e.worldRaw, this.view.toWorldLen(HOVER_TOLERANCE_PX))?.id ?? null)
        : null;

    this.currentHoverConstraint =
      this.tools.active.id === "select"
        ? (pickConstraintAt(this.doc, this.view, e.screen)?.id ?? null)
        : null;

    let hitHoverDimId: string | null = null;
    if (this.tools.active.id === "select" && this.view.facing > 0 && this.dimensionsVisible()) {
      const geo: Geo = docGeo(this.doc);
      for (const dim of this.doc.dimensions) {
        if (!annotationVisible(this.doc, geo, dim)) continue;
        const d =
          dimensionHitDistance(dim, geo, e.worldRaw, this.doc.displayUnit, this.view.scale) *
          this.view.scale;
        if (d < 10) {
          hitHoverDimId = dim.id;
          break;
        }
      }
    }
    this.currentHoverDimension = hitHoverDimId;

    this.maybeOfferSelectOther(e.screen, e.worldRaw);

    this.statusBar.setCursor(e.world);
    this.tools.pointerMove(e);
    this.updateCursor();

    // Only repaint when something on the canvas would actually differ. A full
    // scene repaint is by far the most expensive thing a mouse move can trigger
    // — ~75ms on a 2000-entity document, against ~5ms for all the hit-testing
    // and picking put together — so moving the pointer across empty space, or
    // within the same entity, should cost nothing.
    //
    // Deliberately narrow. The skip applies only while IDLE-HOVERING: with a
    // button down a tool is mid-gesture (rubber band, in-progress line, snap
    // marker) and paints a preview this method cannot see, since pointerMove
    // returns void and no tool can report that it drew something. Anything other
    // than a plain hover still repaints exactly as before.
    const idleHover = ev.buttons === 0;
    const hoverChanged =
      this.currentHover !== prevHover ||
      this.currentHoverConstraint !== prevHoverConstraint ||
      this.currentHoverDimension !== prevHoverDim;
    if (!idleHover || hoverChanged) this.requestRender();
  };

  private onPointerUp = (ev: PointerEvent): void => {
    if (this.turning) {
      const { moved, menu } = this.turning;
      this.turning = null;
      this.canvas.releasePointerCapture(ev.pointerId);
      if (moved) {
        this.turnedAt = ev.timeStamp;
        this.cuts.endTurn();
      } else if (menu) this.onContextMenu(menu);
      this.updateCursor();
      return;
    }
    if (this.panning) {
      this.panning = false;
      this.canvas.releasePointerCapture(ev.pointerId);
      this.updateCursor();
      return;
    }
    if (this.bananaHeld) {
      this.bananaHeld = null;
      this.canvas.releasePointerCapture(ev.pointerId);
      this.updateCursor();
      return;
    }
    const screen = this.screenOf(ev);
    this.tools.pointerUp(this.toolEvent(ev, screen));
    this.canvas.releasePointerCapture(ev.pointerId);
    this.pointerActive = false;
    this.designTree.setSuspended(false);
    this.pressCursor = null;
    this.updateCursor();
    this.requestRender();
  };

  /**
   * The browser took the pointer away mid-gesture — a touch interruption, an OS
   * gesture, capture lost. No `pointerup` follows, so anything a drag is holding
   * has to be let go here or it stays stuck.
   *
   * That matters most for the state a drag deliberately freezes: the design tree
   * suspends its rebuilds for the gesture, so without this it would keep showing
   * the pre-drag document (until the next click happened to re-run a down/up
   * pair), and the held drag cursor would never clear.
   *
   * Abandons the gesture the way Escape does — via the tool's own `cancel`,
   * which drops the drag without committing its hints. Geometry keeps whatever
   * the drag last applied rather than snapping back; that is this app's existing
   * convention for an interrupted drag, not a new decision made here.
   */
  private onPointerCancel = (ev: PointerEvent): void => {
    if (this.turning?.moved) this.cuts.endTurn();
    this.turning = null;
    this.panning = false;
    this.bananaHeld = null;
    this.pointerActive = false;
    this.pressCursor = null;
    this.designTree.setSuspended(false);
    this.tools.cancelActive();
    if (this.canvas.hasPointerCapture(ev.pointerId))
      this.canvas.releasePointerCapture(ev.pointerId);
    this.updateCursor();
    this.requestRender();
  };

  private onDoubleClick = (ev: MouseEvent): void => {
    if (this.cuts.rolled) return;
    const screen = this.screenOf(ev);
    const world = this.view.screenToWorld(screen);
    // Editing a dimension's value works in any tool, as long as it is there to be seen.
    const dim =
      this.dimensionsVisible()
        ? this.doc.dimensionAt(world, this.view.toWorldLen(8), this.view.scale)
        : null;
    if (dim) {
      this.openDimEditor(dim);
      return;
    }
    // Double-clicking generated geometry with the select tool active opens the
    // owning feature for editing — this intentionally supersedes the select
    // tool's default double-click behavior (e.g. polyline chain-select) for
    // anything a generator produced, since re-opening its params is almost
    // always the more useful action.
    if (this.tools.active.id === "select") {
      const hitId = this.pickEntityAt(world);
      const feat = hitId ? findFeatureForEntities(this.doc, [hitId]) : null;
      const gen = feat ? findGenerator(feat.generatorId) : undefined;
      if (feat && gen) {
        openGeneratorDialog({
          solve: () => this.runSolve(),
          doc: this.doc,
          pushHistory: this.project.pushHistory,
          gen,
          editFeatureId: feat.id,
          onPreview: this.generatorPreviewSink,
        });
        return;
      }
      if (feat) {
        // A part from a plugin that isn't installed here: nothing can re-run it.
        toast(t("plugins.notInstalled", { name: featureGeneratorName(feat.generatorId) }));
        return;
      }
    }
    this.tools.doubleClick(this.toolEvent(ev, screen));
    this.requestRender();
  };

  // --- inline dimension value editor ---------------------------------------
  private openDimEditor(dim: Dimension): void {
    const geo: Geo = docGeo(this.doc);
    const layout = dimensionLayout(dim, geo, this.doc.displayUnit, this.view.scale);
    if (!layout) return;

    this.dimEditor.open({
      dim: { ...dim, value: dimensionEditValue(dim, geo) },
      container: this.canvas.parentElement!,
      screenPos: this.view.worldOnScreen(layout.textPos),
      displayUnit: this.doc.displayUnit,
      vars: varMap(this.doc.variables, builtinContext(this.doc)),
      scalars: scalarNames(this.doc.variables),
      onCommit: (v, expr, newVariable) => this.commitDimValue(dim, v, expr, newVariable),
      onError: (msg) => this.statusBar.flash(msg),
      commitFailureReason: () => this.dimCommitFailure,
    });
  }

  /** Why the last commitDimValue refused, for the editor to report. */
  private dimCommitFailure: string | null = null;

  private commitDimValue(
    dimArg: Dimension,
    v: number,
    expr?: string,
    newVariable?: NewDimVariable,
  ): boolean {
    this.dimCommitFailure = null;
    // Re-resolve by id to the live instance: a prior rejected commit calls
    // doc.restore(), which rebuilds every Dimension as a new object. The editor
    // stays open holding its original reference, so on the retry `dimArg` may be
    // an orphan no longer in the document — mutating that would silently no-op.
    const dim = this.doc.dimensions.find((d) => d.id === dimArg.id) ?? dimArg;
    // An unchanged Enter should not consume an undo step or clear Redo.
    if (!newVariable && dim.driving && dim.value === v && dim.expr === expr) return true;
    if (!dim.driving) {
      this.dimCommitFailure = referenceOnlyReason(dim, this.doc);
      if (this.dimCommitFailure) {
        this.statusBar.flash(this.dimCommitFailure);
        return false;
      }
    }

    // Arc-length cannot exceed full circumference.
    if (dim.type === "arclength") {
      const byId = new Map(this.doc.entities.map((e) => [e.id, e]));
      const ent = byId.get(dim.entities[0]) as import("./model/entities").ArcEntity | undefined;
      if (ent?.type === "arc" && v >= 2 * Math.PI * ent.radius) return false;
    }

    const docSnap = this.doc.snapshot();

    // Captured for the announcement at the bottom — see the comment there for why
    // "did this actually change anything" has to be asked rather than assumed.
    const hadValue = dim.value;
    const hadExpr = dim.expr;
    const wasDriving = dim.driving;

    // Inside the snapshot, so the variable undoes and rolls back with the
    // dimension. Pushed directly: addVariable would emit a change now and rebuild
    // the panels around a variable no dimension uses yet. The new `expr` makes the
    // emitChange at the bottom fire.
    if (newVariable) {
      this.doc.variables.push({
        ...makeVariable(
          newVariable.name,
          newVariable.expr,
          this.doc.displayUnit,
          newVariable.kind,
        ),
        value: v,
      });
    }

    const sizes = sizesAround(this.doc, dim);
    dim.value = v;
    dim.expr = expr;
    dim.driving = true;
    this.runSolve();

    if (this.solver.result && !this.solver.result.converged) {
      // Say WHICH kind of refusal this is while the failing state is still
      // loaded — "over-constrained" and "this value is unreachable" need
      // different fixes, and after the rollback below the evidence is gone.
      // A non-positive DOF means the sketch had no freedom left to absorb the
      // new dimension; otherwise there was room and the solver still could not
      // reach this particular value (e.g. a length longer than the geometry
      // it is attached to allows).
      const conflict = findConflictingConstraint(dim, this.doc.constraints);
      if (conflict) {
        this.dimCommitFailure = t("appMsgs.dimConflicts", { type: constraintLabel(conflict.type) });
      } else {
        this.dimCommitFailure =
          this.currentDof() <= 0 ? t("appMsgs.dimFullyConstrained") : t("appMsgs.dimUnreachable");
      }
      // Full rollback to the captured snapshot: the solver already moved geometry,
      // so reverting just the three dim fields and re-solving isn't guaranteed to
      // reproduce the prior state (and that re-solve could itself fail to converge,
      // leaving the document corrupted). Restoring the snapshot is exact.
      this.doc.restore(docSnap);
      this.runSolve();
      return false;
    }

    this.project.pushHistory(docSnap);
    // Asked to place a shape, a dimension moves it. Where only another size would
    // do, that is what it takes, and the drawing alone does not show it happened.
    const changed = sizes && changedSize(this.doc, sizes);
    if (changed) toast(t("appMsgs.sizeAlsoChanged", changed));
    // Announce it, but only if it IS a change.
    //
    // The solve already moved the geometry and the canvas already repainted, so
    // this looked finished — but a dimension's value is mutated in place here
    // rather than through one of the document's own mutators, so nothing fired
    // `onChange` and its twelve subscribers slept through the edit. The visible
    // half was the properties panel, which kept rendering the OLD number beside a
    // canvas label showing the new one (e2e/dim-edit-refresh.e2e.ts).
    //
    // The equality check is not defensive tidiness, it is load-bearing. The
    // on-canvas editor commits on BLUR (dimEditor.ts), so merely clicking away
    // from it re-commits the value it already holds — and an unconditional
    // announcement there rebuilds the properties panel underneath the click that
    // caused it. That ate the ƒx variable picker: clicking its badge blurred the
    // editor, the panel was wiped mid-click, and the menu never opened.
    // e2e/dim-fx-variable-picker.e2e.ts is the guard for that half.
    if (dim.value !== hadValue || dim.expr !== hadExpr || !wasDriving) this.doc.emitChange();
    return true;
  }

  /**
   * Open the Type to Draw field(s) — the floating input a tool offers mid-gesture
   * so an exact value can be typed instead of clicking the next point.
   *
   * This was two near-identical implementations: a single-field one with an
   * `onTab` hook but no `onChange` (so it could never live-preview), and a
   * multi-field one with `onChange` but no `onTab`. Which tool got which was an
   * accident of what was needed first, and both wrote ~70 lines of the same DOM.
   * One implementation now, and every tool can have both hooks.
   */
  /**
   * Arm, move or dismiss the Select Other list as the cursor travels.
   *
   * Only for the select tool: every other tool is mid-gesture and a list
   * appearing under the cursor would be in the way. Only when a click genuinely
   * has more than one candidate — one entity is not a choice.
   *
   * The list is armed on a timer rather than shown at once, and the timer is
   * cancelled the moment the cursor moves off the spot it was armed at. Without
   * that it flickers up every time the cursor crosses an intersection, which in
   * a busy sketch is constantly.
   */
  private maybeOfferSelectOther(screen: Vec2, world: Vec2): void {
    if (this.tools.active.id !== "select") {
      this.dismissSelectOther();
      return;
    }
    // Moving away from where the list was armed or opened takes it back.
    const armedAt = this.selectOtherAt;
    if (armedAt && Math.hypot(screen.x - armedAt.x, screen.y - armedAt.y) <= 6) return;
    this.dismissSelectOther();
    this.selectOtherAt = { x: screen.x, y: screen.y };
    this.selectOtherTimer = window.setTimeout(() => {
      this.selectOtherTimer = null;
      // The candidate list is built HERE, not on the move that armed the timer.
      // `hitTestAll` has no early exit — it measures every entity — and a
      // Bézier's distanceTo flattens the curve to do it. Per mousemove that is
      // a cost paid thousands of times for an answer wanted once, when the
      // cursor stops. Stated as a reason, not as a measured win: this was NOT
      // the cause of the slow test run it was suspected of — that turned out to
      // be a stray `npm run validate` left running. It is simply work with no
      // reason to happen before the cursor rests.
      const candidates = this.doc.hitTestAll(world, this.view.toWorldLen(HOVER_TOLERANCE_PX));
      if (candidates.length < 2) return;
      this.openSelectOther(screen, candidates);
    }, SELECT_OTHER_DELAY_MS);
  }

  private openSelectOther(screen: Vec2, candidates: Entity[]): void {
    this.selectOtherClose?.();
    this.selectOtherClose = showSelectOther(
      this.canvas.parentElement ?? document.body,
      this.view.planeToScreen(screen),
      candidates.map((e) => ({
        id: e.id,
        label: e.name || describeEntity(e, this.doc.displayUnit),
      })),
      {
        onHighlight: (id) => {
          this.currentHover = id;
          this.requestRender();
        },
        onPick: (id) => {
          const ent = this.doc.entities.find((x) => x.id === id);
          this.dismissSelectOther();
          if (!ent) return;
          this.doc.clearSelection();
          ent.selected = true;
          this.doc.emitChange();
          this.requestRender();
        },
      },
    );
  }

  /** Close any open list and disarm any pending one. */
  private dismissSelectOther(): void {
    if (this.selectOtherTimer !== null) {
      clearTimeout(this.selectOtherTimer);
      this.selectOtherTimer = null;
    }
    this.selectOtherClose?.();
    this.selectOtherClose = null;
    this.selectOtherAt = null;
  }

  private openTypeToDraw(
    worldPos: Vec2,
    fields: TypeToDrawField[],
    handlers: TypeToDrawHandlers,
  ): void {
    this.closeTypeToDraw();
    const pos = this.view.worldOnScreen(worldPos);

    const container = document.createElement("div");
    container.className = "type-to-draw";
    container.style.left = `${pos.x - 36}px`;
    container.style.top = `${pos.y + 14}px`;

    const inputs: HTMLInputElement[] = [];

    const tryCommit = (): void => {
      const gen = this.typeToDrawGen;
      const ok = handlers.onCommit(inputs.map((i) => i.value));
      if (ok === false) {
        // Flash rather than close: a typo should cost a retype, not a new gesture.
        container.style.borderColor = "#e05555";
        setTimeout(() => {
          container.style.borderColor = "";
        }, 600);
      } else if (this.typeToDrawGen === gen) {
        // Unchanged generation = the handler did not ask for a replacement, so
        // this field's work is done. If it DID (polyline arming its next
        // segment), closing here would kill the field it just requested.
        this.closeTypeToDraw();
      }
    };

    fields.forEach((field, idx) => {
      const input = document.createElement("input");
      input.type = "text";
      input.className = "type-to-draw-input";
      input.placeholder = field.placeholder;
      if (field.initial !== undefined) input.value = field.initial;

      input.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
          tryCommit();
          e.preventDefault();
        } else if (e.key === "Escape") {
          this.closeTypeToDraw();
          handlers.onCancel();
          e.preventDefault();
        } else if (e.key === "Tab" && handlers.onTab && fields.length === 1) {
          // One field means Tab has nowhere to go, so the tool may claim the key
          // (the arc tool flips the arc's direction with it).
          e.preventDefault();
          handlers.onTab();
        } else if (
          e.key === "Backspace" &&
          handlers.onEmptyBackspace &&
          inputs.every((i) => i.value === "")
        ) {
          e.preventDefault();
          handlers.onEmptyBackspace();
        }
        e.stopPropagation();
      });

      input.addEventListener("input", () => handlers.onChange?.(inputs.map((i) => i.value)));

      // Blur closes only once focus has left the whole group — tabbing between
      // fields must not tear the editor down.
      input.addEventListener("blur", () => {
        setTimeout(() => {
          if (this.typeToDrawEl === container && !container.contains(document.activeElement)) {
            this.closeTypeToDraw();
          }
        }, 0);
      });

      input.addEventListener("focus", () => input.select());

      container.appendChild(input);
      inputs.push(input);

      if (idx < fields.length - 1) {
        const sep = document.createElement("div");
        sep.className = "type-to-draw-sep";
        container.appendChild(sep);
      }
    });

    this.canvas.parentElement!.appendChild(container);
    this.typeToDrawEl = container;
    inputs[0]?.focus();
    inputs[0]?.select();
  }

  private closeTypeToDraw(): void {
    // Call off a field that was requested but has not been built yet, or it
    // pops up a tick later over a gesture that has already ended — which is
    // exactly what a fast Enter after the last polyline segment produced.
    if (this.typeToDrawPending) {
      clearTimeout(this.typeToDrawPending);
      this.typeToDrawPending = null;
    }
    if (this.typeToDrawEl) {
      const el = this.typeToDrawEl;
      this.typeToDrawEl = null;
      el.remove();
    }
  }

  /** Touchpad two-finger scroll pans; pinch and the mouse wheel zoom. */
  private readonly wheelGesture = new WheelGesture();

  private onWheel = (ev: WheelEvent): void => {
    ev.preventDefault();
    const action = this.wheelGesture.interpret(ev);
    if (action.kind === "pan") this.view.panBy(action.dx, action.dy);
    else this.view.zoomAt(this.canvasPoint(ev), action.factor);
    this.statusBar.setCursor(this.view.screenToWorld(this.screenOf(ev)));
    this.requestRender();
  };

  /** Centre the selected item(s) inside the largest selected shape by pinning
   *  their centre coordinate (one-axis fixedPoint). Only the movers move; the
   *  reference is untouched. Guards against over-constraining, like a constraint. */
  /**
   * The Align bar's centre buttons, routed through the same command rows the
   * context menu uses. Keeping a second copy of the plan-check-solve sequence
   * here is precisely how the two would come to disagree about when centring is
   * refused, and with what wording.
   */
  private centerSelection(axis: CenterAxis): void {
    runCommand(command(`center-${axis}`), this.commandContext());
  }

  // --- Compare With --------------------------------------------------------

  /** A `.rcamsetup` dropped on the window: the same dialog as File ▸ My Setup ▸ Load My Setup. */
  async loadSetupFile(file: File): Promise<void> {
    const { loadSetupFile } = await import("./ui/setupFileDialog");
    await loadSetupFile(file, this.setupFileOptions());
  }

  private setupFileOptions(): LoadSetupOptions {
    // Redraws the panels, which read machine settings as they draw. The design has not
    // changed, so this must not mark it unsaved.
    return { unit: this.doc.displayUnit, onChanged: () => this.doc.emitViewChange() };
  }

  /**
   * Pick another `.rcam` and show what changed between it and the open design.
   *
   * Re-entrant on purpose: comparing while already comparing swaps the other
   * file rather than stacking, because "compare against this one instead" is the
   * obvious second thing to do and an Exit-first dance would be busywork.
   */
  private async fileCompare(): Promise<void> {
    const picked = await openFile(localizedOpenFileText());
    if (!picked) return; // cancelled — leave any existing compare alone
    try {
      this.compare = buildCompare(this.doc, picked.file, picked.name, this.project.currentFileName);
    } catch (e) {
      showError(t("appMsgs.compareFailed", { name: picked.name, error: (e as Error).message }));
      return;
    }
    this.renderer.diff = this.compare.view;
    this.cuts.refresh();
    for (const el of this.compareHides) el.hidden = true;
    this.paintCompare();
    this.statusBar.setHint(t("appMsgs.compareHint"));
    this.requestRender();
  }

  /** Re-render the compare chrome from the session. */
  private paintCompare(): void {
    const c = this.compare;
    if (!c) return;
    this.compareBar?.show(c.otherName, c.diff, this.navigableRows().length, c.view.show);
    this.compareList?.show(c.rows, c.otherName);
  }

  /**
   * The names and grain arrows on the parts, and the marks where a cut goes into
   * its neighbour. Debounced: finding the parts reads every outline, and
   * `doc.onChange` fires on every frame of a drag.
   */
  private schedulePartNotes(): void {
    if (this.renderer.cutMarks.length > 0) {
      const still = marksStillTrue(this.renderer.cutMarks, this.doc);
      if (still.length < this.renderer.cutMarks.length) this.cutMarksKey = null;
      this.renderer.cutMarks = still;
    }
    if (this.partNotesTimer !== null) window.clearTimeout(this.partNotesTimer);
    this.partNotesTimer = window.setTimeout(() => {
      this.partNotesTimer = null;
      this.refreshPartNotes();
      this.refreshCutMarks();
      this.requestRender();
    }, 150);
  }

  private refreshCutMarks(): void {
    const key = cutMarksKey(this.doc);
    if (key === this.cutMarksKey) return;
    this.cutMarksKey = key;
    const mm = (n: number) => formatLengthWithUnit(n, this.doc.displayUnit);
    this.renderer.cutMarks = cutMarks(this.doc, (cut) =>
      t("appMsgs.tooCloseToCut", { gap: mm(cut.gap), needs: mm(cut.needs) }),
    );
  }

  private refreshPartNotes(): void {
    this.renderer.partNotes = this.renderer.showPartNotes ? partNotes(this.doc, partNameText) : [];
  }

  /**
   * Fold an edit into the comparison on screen.
   *
   * Debounced like the previews above, and for the same reason: `doc.onChange`
   * fires on every frame of a drag, and a recompute serialises the whole
   * document. Waiting for the edit to settle keeps a drag smooth and still
   * leaves the diff correct by the time anyone reads it.
   */
  private scheduleCompareRefresh(): void {
    if (!this.compare) return;
    if (this.compareRefreshTimer !== null) window.clearTimeout(this.compareRefreshTimer);
    this.compareRefreshTimer = window.setTimeout(() => {
      this.compareRefreshTimer = null;
      if (!this.compare) return;
      refreshCompare(this.compare, this.doc, this.project.currentFileName);
      this.renderer.diff = this.compare.view;
      this.paintCompare();
      this.requestRender();
    }, 200);
  }

  private exitCompare(): void {
    if (this.compareRefreshTimer !== null) {
      window.clearTimeout(this.compareRefreshTimer);
      this.compareRefreshTimer = null;
    }
    this.compare = null;
    this.renderer.diff = null;
    this.cuts.refresh();
    this.compareBar?.hide();
    this.compareList?.hide();
    for (const el of this.compareHides) el.hidden = false;
    this.statusBar.setHint(getToolHint(this.tools.active.id));
    this.requestRender();
  }

  private setCompareClassVisible(key: DiffToggleKey, on: boolean): void {
    if (!this.compare) return;
    this.compare.view.show[key] = on;
    this.requestRender();
  }

  /**
   * Go and look at one change: frame it, and cloud it so it is obvious which of
   * the shapes on screen the row was talking about.
   *
   * Framing rather than selecting. A selection in compare mode is one keystroke
   * away from editing the design you are in the middle of reading, and the two
   * versions on screen would stop lining up with the list beside them.
   */
  private goToChange(index: number): void {
    const c = this.compare;
    const row = c?.rows[index];
    if (!c || !row?.bounds) return;
    c.focus = index;
    c.view.focused = new Set(row.ids);
    // A margin generous enough that a collapsed row covering a whole array
    // frames the array, and a single 5 mm hole is not filled to the edges.
    this.view.fit(row.bounds, Math.max(80, Math.min(this.view.width, this.view.height) * 0.25));
    this.compareList?.setFocus(index);
    const nav = this.navigableRows();
    this.compareBar?.setPosition(nav.indexOf(index), nav.length);
    this.requestRender();
  }

  /**
   * Step to the next or previous change that can actually be shown.
   *
   * Rows with no geometry are skipped rather than stepped onto: "next" that
   * lands on a row the canvas cannot move to looks broken.
   */
  private stepCompare(delta: 1 | -1): void {
    const c = this.compare;
    const nav = this.navigableRows();
    if (!c || nav.length === 0) return;
    // With nothing picked yet, "next" starts at the first change and "previous"
    // at the last. Stepping back from -1 arithmetically would land one short and
    // skip the last change entirely.
    const at = nav.indexOf(c.focus);
    const from = at >= 0 ? at : delta === 1 ? -1 : 0;
    this.goToChange(nav[(((from + delta) % nav.length) + nav.length) % nav.length]);
  }

  /** Indices of the change rows the view can actually fly to. */
  private navigableRows(): number[] {
    const rows = this.compare?.rows ?? [];
    const out: number[] = [];
    for (let i = 0; i < rows.length; i++) if (rows[i].bounds) out.push(i);
    return out;
  }

  private async deleteSelected(): Promise<void> {
    this.dimEditor.close();
    this.closeTypeToDraw();

    if (this.doc.selectedConstraintId) {
      this.project.pushHistory();
      this.doc.removeConstraint(this.doc.selectedConstraintId);
      this.runSolve();
    } else if (this.doc.selectedDimensionId) {
      this.project.pushHistory();
      this.doc.removeDimension(this.doc.selectedDimensionId);
      this.runSolve();
    } else if (this.doc.selected.length > 0 || this.doc.selectedPoints.length > 0) {
      const selectedEntities = this.doc.selected;
      if (this.doc.partialPatternSelection()) {
        this.statusBar.flash(t("patterns.deletePartOfCopy"));
        return;
      }
      const pointEntityIds = this.doc.selectedPoints.map((p) => p.entityId);
      const allTargetIds = [...new Set([...selectedEntities.map((e) => e.id), ...pointEntityIds])];
      const count = allTargetIds.length;

      const ops = getAssociatedOperations(
        this.doc.operations.map((op) => expandOpPatternTargets(op, this.doc)),
        allTargetIds,
      );
      if (ops.length > 0) {
        const names = [...new Set(ops.map((o) => o.name))];
        const ok = await confirmDialog({
          title: t("dialog.deleteWithToolpathTitle"),
          message: tPlural("dialog.deleteWithToolpathMessage", count, {
            ops: names.map((n) => `• ${n}`).join("\n"),
          }),
          confirmLabel: t("dialog.deleteWithToolpathConfirm"),
          danger: true,
        });
        if (!ok) return;
      }
      this.project.pushHistory();
      this.doc.removeSelected();
      this.runSolve();
    }
  }

  // --- clipboard -----------------------------------------------------------

  /** Detached clones of the selection plus its fully-contained groups
   *  (as index lists into the clone array), or null when nothing is selected. */

  /** Move the selection by (dx, dy) mm from the arrow keys, through the solver
   *  so constrained geometry follows, exactly like an entity-body drag. */
  private nudgeSelected(dx: number, dy: number, firstPress: boolean): void {
    if (this.doc.selected.length === 0) return;
    const moving = this.doc.movableSelection;
    if (this.currentDof() <= 0 || !moving.length) {
      this.statusBar.flash(cantMoveReason(this.doc));
      return;
    }
    if (firstPress) this.project.pushHistory();
    const before = selectionSnapPositions(this.doc);
    const block = singleBlockOf(moving, this.doc);
    if (block) {
      translateBlock(block, this.doc, { x: dx, y: dy });
      this.runSolve(pinsForSelected(this.doc));
    } else {
      const pins: PinMap = new Map();
      for (const e of moving) e.translate({ x: dx, y: dy });
      // A nudge is a drag by another name here too: record it in the feature's
      // offset so a later regenerate does not undo it.
      noteFeatureTranslation(this.doc, moving, { x: dx, y: dy });
      // Same carry rule as a mouse drag — a nudge is a drag by another name.
      for (const e of carriedAlong(this.doc, moving)) e.translate({ x: dx, y: dy });
      for (const e of this.doc.selected) {
        for (const p of e.dofPoints()) pins.set(`${e.id}:${p.key}`, p.pos);
      }
      this.runSolve(pins);
    }
    // Same resistance check as an entity drag: when constraints anchored to
    // unselected geometry pull the nudge back, say so instead of staying mute.
    const req = Math.hypot(dx, dy);
    if (
      before.length > 0 &&
      meanDeviation(before, { x: dx, y: dy }, selectionSnapPositions(this.doc)) > 0.4 * req
    ) {
      this.statusBar.flash(t("appMsgs.constraintsResisted"));
    }
    this.doc.emitChange();
  }

  // --- context menu --------------------------------------------------------
  private onContextMenu(ev: MouseEvent): void {
    if (this.cuts.rolled) return;
    // For drawing tools, right-click cancels/finishes the current operation
    // (its long-standing behavior) rather than popping a menu.
    if (this.tools.active.id !== "select") {
      const own = this.tools.contextMenu(this.toolEvent(ev, this.screenOf(ev)));
      if (own) {
        this.requestRender();
        if (own.length > 0) this.contextMenu.show(ev.clientX, ev.clientY, own);
        return;
      }
      this.tools.cancelActive();
      this.requestRender();
      return;
    }

    const screen = this.screenOf(ev);
    const world = this.view.screenToWorld(screen);

    // Right-clicking an unselected entity selects it (with its group) so the
    // menu acts on a sensible target. Right-clicking empty space keeps the
    // current selection.
    const hitId = this.pickEntityAt(world);
    if (hitId) {
      const ent = this.doc.entities.find((e) => e.id === hitId)!;
      if (!ent.selected) {
        this.doc.clearSelection();
        const group = this.doc.selectionGroupOf(ent.id);
        if (group) {
          for (const id of picks(this.doc, ent.id)) {
            const ge = this.doc.entities.find((x) => x.id === id);
            if (ge) ge.selected = true;
          }
        } else {
          ent.selected = true;
        }
        this.doc.emitChange();
      }
    }

    // Built AFTER the selection settles above: every row's label, visibility and
    // enablement is a question about what is selected now, not a moment ago.
    // The world point rides along so Paste lands under the cursor.
    const ctx = this.commandContext(world);
    const layout = resolveLayout(CONTEXT_MENU_LAYOUT, ctx);
    const entries: ContextMenuEntry[] = layout.map((entry) =>
      entry === SEP
        ? "sep"
        : {
            label: labelFor(entry, ctx, "context-menu"),
            commandId: entry.id,
            shortcut: captionShort(primaryBinding(entry)),
            enabled: entry.enabled?.(ctx) ?? true,
            onClick: () => runCommand(entry, ctx),
          },
    );

    const selectedIds = this.doc.selected.map(e => e.id);
    const pat = this.doc.patternOf(hitId ?? selectedIds[0]);
    if (pat && pat.kind !== "hex") {
      const index = pat.instanceIds.findIndex(row => row.includes(hitId ?? selectedIds[0]));
      const change = (fn: () => void) => {
        ctx.pushHistory();
        fn();
        ctx.solve();
        this.doc.emitChange();
      };
      const select = (ids: string[]) => {
        this.doc.clearSelection();
        const members = new Set(ids);
        for (const e of this.doc.entities) e.selected = members.has(e.id);
        this.doc.emitChange();
      };
      const canEdit = boundaryPolygonFor(this.doc, pat) !== "missing";
      const actions: ContextMenuEntry[] = [
        { label: t("patterns.editMaster"), enabled: canEdit && (!this.doc.editingBlock ||
          this.doc.editingBlock === pat.masterGroupId), onClick: () => this.editPatternMaster(pat.id) },
        { label: t("patterns.selectPattern"), onClick: () => {
          select([...pat.sourceIds, ...pat.instanceIds.flat()]);
          const open = pat.kind === "linear" ? openLinearPatternDialog : openCircularPatternDialog;
          open(this.doc, () => ctx.pushHistory(), (s, hidden) => ctx.previewSink(s, hidden));
        } },
      ];
      if (index >= 0) {
        actions.push(
          { label: t("patterns.makeIndependent"), enabled: canEdit, onClick: () => change(() => detachInstance(this.doc, pat, index,
            name => t("patterns.independentName", { name }))) },
          { label: t("patterns.suppressInstance"), enabled: canEdit, onClick: () => change(() => suppressInstance(this.doc, pat, index)) },
        );
      }
      const extra = selectedIds.filter(id => !this.doc.patternOf(id) && id !== pat.boundaryId);
      if (extra.length) actions.push({ label: t("patterns.addToMaster"), enabled: canEdit,
        onClick: () => change(() => addMasterShapes(this.doc, pat, extra)) });
      entries.unshift(...actions, "sep");
    }

    if (this.doc.selected.length > 0 && this.doc.layers.length > 1) {
      const selectedEnts = this.doc.selected;
      const moveToLayerItem: ContextMenuEntry = {
        label: t("designTree.moveToLayer"),
        children: this.doc.layers.map((l) => ({
          label: l.name,
          colorDot: l.color,
          enabled: selectedEnts.some((e) => e.layerId !== l.id),
          onClick: () => {
            this.project.pushHistory();
            this.doc.moveEntitiesToLayer(selectedEnts, l.id);
            toast(t("designTree.movedTo", { layer: l.name }));
          },
        })),
      };

      // Place after block commands if present, or before the view navigation commands
      // By command id, not by label: the labels are translated, and matching
      // English text put the row in the wrong place in every other language.
      const insertIdx = layout.findIndex(
        (e) =>
          e !== SEP &&
          (e.id === "explode-block" || e.id === "make-block" || e.id === "remove-from-block"),
      );
      if (insertIdx !== -1) {
        entries.splice(insertIdx + 1, 0, moveToLayerItem);
      } else {
        const lastSepIdx = entries.lastIndexOf("sep");
        if (lastSepIdx !== -1) {
          entries.splice(lastSepIdx, 0, moveToLayerItem);
        } else {
          entries.push(moveToLayerItem);
        }
      }
    }

    // Plugin commands that work on something selected, in a submenu of their
    // own: like Inkscape's Extensions and Vectric's Gadgets, they are not mixed
    // in with the built-in commands. Hidden when none applies.
    const runnable = this.doc.selected.length > 0 ? pluginCommands().filter((c) => commandTargets(this.doc, c) > 0) : [];
    if (runnable.length > 0) {
      const pluginsItem: ContextMenuEntry = {
        label: t("plugins.contextPlugins"),
        children: runnable.map((c) => ({
          label: c.params.length > 0 ? `${c.name}…` : c.name,
          onClick: () => this.runPluginCommand(c.id),
        })),
      };
      const lastSepIdx = entries.lastIndexOf("sep");
      if (lastSepIdx !== -1) entries.splice(lastSepIdx, 0, "sep", pluginsItem);
      else entries.push("sep", pluginsItem);
    }

    this.contextMenu.show(ev.clientX, ev.clientY, entries);
  }

  /**
   * Run an installed plugin's selection command on the selection (plugin API 4):
   * consent the first time, its parameters, then one all-or-nothing run.
   */
  private runPluginCommand(id: string): void {
    // A plugin can be removed while its menu item is on screen.
    const cmd = findPluginCommand(id);
    if (!cmd) return;
    void import("./ui/pluginCommandDialog").then(({ runPluginCommandFromMenu }) =>
      runPluginCommandFromMenu(cmd, {
        doc: this.doc,
        pushHistory: (before) => this.project.pushHistory(before),
        solve: () => this.runSolve(),
      }),
    );
  }

  /** Nearest entity body under a world point (within 10px on screen), or null. */
  private pickEntityAt(world: Vec2): EntityId | null {
    let hitId: EntityId | null = null;
    let best = Infinity;
    for (const ent of this.doc.entities) {
      const px = ent.distanceTo(world) * this.view.scale;
      if (px < 10 && px < best) {
        best = px;
        hitId = ent.id;
      }
    }
    return hitId;
  }

  // --- keyboard ------------------------------------------------------------
  private onKeyDown = (ev: KeyboardEvent): void => {
    if (isTypingTarget(ev.target)) return;
    // While a dialog is open it owns the keyboard: don't let editor shortcuts
    // (Ctrl+N, undo, Delete, single-key tool switches) mutate the document
    // underneath it. Escape-to-close is handled by the modal manager itself.
    if (isModalOpen()) return;

    if (ev.key === " ") {
      this.spaceDown = true;
      this.updateCursor();
      ev.preventDefault();
      return;
    }

    // Every chord, from one lookup. The editing commands come from the table
    // that also renders the Edit and context menus; the session commands
    // (undo/redo, the file operations, the design tree, the two help surfaces)
    // come from its sibling. Both are claimed before the active tool sees the
    // key, which is where all of these checks have always sat; the rows marked
    // `toolFirst` (Delete) are offered further down instead.
    const early = chordForEvent(ev, "before-tool");
    if (early) {
      this.runChord(early);
      ev.preventDefault();
      return;
    }

    // Arrow-key nudge: 1 mm (0.05 in), Shift = ×10, Alt = ÷10 — in the
    // document's display unit. Runs through the solver like a drag, so
    // constrained geometry follows or resists.
    const NUDGE: Record<string, [number, number]> = {
      ArrowLeft: [-1, 0],
      ArrowRight: [1, 0],
      ArrowUp: [0, 1],
      ArrowDown: [0, -1],
    };
    const dir = NUDGE[ev.key];
    if (dir && !ev.ctrlKey && !ev.metaKey && this.doc.selected.length > 0) {
      const base = this.doc.displayUnit === "in" ? 1.27 : 1; // 0.05 in
      const step = ev.shiftKey ? base * 10 : ev.altKey ? base / 10 : base;
      this.nudgeSelected(dir[0] * step, dir[1] * step, !ev.repeat);
      ev.preventDefault();
      return;
    }

    // Let the active tool consume the key first (Enter, Backspace, Escape…).
    this.tools.keyDown(ev);

    if (ev.key === "Escape") {
      this.tools.cancelActive();
      if (this.doc.editingPattern && this.tools.active.id === "select") {
        this.editPatternMaster(null);
        return;
      }
      // Inside Edit Block, Escape POPS ONE LEVEL before it touches the
      // selection — the universal way out of a context (AutoCAD BCLOSE,
      // Illustrator, Figma, Inkscape). It used to clear the selection and leave
      // you in, with nothing on screen saying so.
      if (this.tools.active.id === "select" && this.doc.editingBlock !== null) {
        this.project.pushHistory();
        exitBlockEdit(this.doc);
        this.statusBar.flash(editBlockStatus(this.doc) ?? t("appMsgs.finishedBlock"), "info");
        this.runSolve();
        return;
      }
      // In select mode Escape also clears the selection (universal convention).
      if (
        this.tools.active.id === "select" &&
        (this.doc.selected.length > 0 ||
          this.doc.selectedPoints.length > 0 ||
          this.doc.selectedConstraintId !== null ||
          this.doc.selectedDimensionId !== null)
      ) {
        this.doc.clearSelection();
        this.doc.emitChange();
      }
      return;
    }

    // Backspace is a select-tool-only alias for Delete: while a drawing tool is
    // active it drops the last point of the in-progress shape, which the
    // tools.keyDown above has just had its chance to do.
    const isSelect = this.tools.active.id === "select";
    // A tool that handled the key itself (the Finger Joint tool deletes its
    // selected JOINTS on Delete) has said so with preventDefault.
    const late: ChordHit | null = ev.defaultPrevented
      ? null
      : chordForEvent(ev, "after-tool") ??
      (ev.key === "Backspace" && isSelect ? { kind: "edit", command: command("delete") } : null);
    if (late) {
      this.runChord(late);
      ev.preventDefault();
      return;
    }

    const toolId = TOOL_SHORTCUTS[ev.key.toLowerCase()];
    if (toolId && !ev.ctrlKey && !ev.metaKey && !ev.defaultPrevented) {
      this.dismissSelectOther();
      this.tools.activate(toolId);
    }
  };

  private onKeyUp = (ev: KeyboardEvent): void => {
    if (ev.key === " ") {
      this.spaceDown = false;
      this.updateCursor();
    }
  };
}

function unionBounds(a: Bounds, b: Bounds): Bounds {
  return {
    min: { x: Math.min(a.min.x, b.min.x), y: Math.min(a.min.y, b.min.y) },
    max: { x: Math.max(a.max.x, b.max.x), y: Math.max(a.max.y, b.max.y) },
  };
}

function isTypingTarget(t: EventTarget | null): boolean {
  if (!(t instanceof HTMLElement)) return false;
  const tag = t.tagName;
  return tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA" || t.isContentEditable;
}
