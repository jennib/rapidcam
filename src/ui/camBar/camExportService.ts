/**
 * G-code generation, pre-flight linting, file export, and machine sender integration.
 * Extracted from camBar.ts to decouple CAM file/communication orchestration from UI view rendering.
 */

import { analyticsRunning, track } from "../../analytics";
import { formatExportName, timeStamp } from "../../cam/exportName";
import { buildSideB, opFace, partitionOps } from "../../cam/flip";
import { flipLintContext } from "../../cam/flipLint";
import { type GCodeOptions, generateGCode } from "../../cam/gcode";
import { formatThumbnailBlocks, insertThumbnailBlock } from "../../cam/gcodeThumbnail";
import { type MaleBoardMinimum, minimumMaleBoardForOp } from "../../cam/inlay";
import { jobFacts, laserFacts } from "../../cam/jobFacts";
import { fitLineLength } from "../../cam/lineLength";
import {
  generateFlipProgramsInWorker,
  generateGCodeInWorker,
  generateInlayProgramsInWorker,
  generateRotaryProgramInWorker,
} from "../../cam/gcodeWorkerClient";
import { laserToolpathPreview } from "../../cam/laser/laserGeometry";
import { lintLaserJob } from "../../cam/laser/laserLinter";
import { getLaserPost, laserPostOptions } from "../../cam/laserposts";
import { isBinaryLaserPost, type LaserPost } from "../../cam/laserposts/base";
import { buildLintContext, type LintFinding, type LintFix, lintGCode, type PostReference } from "../../cam/lint";
import {
  controllerShortName,
  grblPostFor,
  isLinuxcncPost,
  findPluginController,
  isPluginPost,
  millControllers,
} from "../../cam/postprocessors/controllers";
import { sanitizeTuftMachine } from "../../cam/tufting/tuftMachine";
import { checkProgram, type DrawingCheckSummary, summarize } from "../../cam/drawingCheck";
import { type WhatIfResult, whatIfStock, whatIfThicknesses } from "../../cam/drawingCheckWhatIf";
import { estimateGCodeTime, formatDuration } from "../../cam/timeEstimate";
import type { CAMOperation } from "../../cam/types";
import { drillBottom } from "../../cam/drillTip";
import { resolveOpTool, selectedOpsInOrder } from "../../cam/types";
import { isFontResolvable } from "../../core/fontManager";
import {
  getBed,
  getClampCeiling,
  getCustomGcode,
  getTuftMachine,
  getEmbedGcodeThumbnails,
  getGsenderUrl,
  getNcsenderUrl,
  getPostFor,
  isToolChangerAssumed,
  setPostFor,
  getRuidaHomingCorner,
  getRuidaMagicByte,
  getDrawingCheck,
} from "../../core/prefs";
import { rememberPart } from "../../core/partQuestion";
import { formatLength } from "../../core/units";
import { t, tPlural } from "../../i18n";
import { serializeDoc } from "../../io/fileio";
import { renderGcodeThumbnails } from "../../io/gcodeThumbnailRender";
import { openInGeditor } from "../../io/geditor";
import { sendToGsender } from "../../io/gsender";
import { sendToNcsender } from "../../io/ncsender";
import { zipStore } from "../../io/zip";
import {
  offEverySheet,
  onSeveralSheets,
  sheetDocument,
  sheetRects,
  sheetScope,
} from "../../cam/nest/nestSheets";
import type { CADDocument } from "../../model/document";
import { stockFootprint } from "../../model/document";
import { TextEntity } from "../../model/entities";
import { sheetName } from "../boardNames";
import { busyOff, busyOn, nextPaint } from "../busy";
import {
  type DrawingCheckView,
  drawingCheckMessageLines,
  type ExportJob,
  type ExportPreviewOptions,
  openExportPreview,
  openExportPreviews,
} from "../exportPreviewDialog";
import { applyLintFix, lintFixActions } from "../lintFixApply";
import { lintFixLabel, lintMessage } from "../lintMessages";
import { choiceDialog, confirmDialog } from "../modal";
import { type SendTarget, showSenderDialog } from "../senderDialog";
import { showSerialControlDialog } from "../serialControlDialog";
import { controllerHead, requireExportGates } from "../machineSetupDialog";
import { maybeShowSharePrompt } from "../sharePrompt";
import { type ProgramPart, setupRows } from "../setupRows";
import { toast } from "../toast";
import { pluginManager } from "../../plugins";
import { estimateOptsFromPrefs, gcodeOptionsFromPrefs } from "./gcodeOptions";

export interface CamExportContext {
  doc: CADDocument;
  getProjectName?: () => string;
  /**
   * Called after a single toolpath is generated (per-op export) with its measured
   * run time, so the op list can show a time only once the toolpath exists — not
   * as a background re-estimate on every document change.
   */
  onOpGenerated?: (opId: string, seconds: number) => void;
  /** Records an undo step; called before a pre-flight fix changes the document. */
  pushHistory?: () => void;
  /**
   * Set when `doc` is a cut-down copy of the drawing on screen (one part of it).
   * Findings are marked on that drawing, no fix is offered, since it would change
   * the copy, and the file is named for what it holds.
   */
  copyOf?: { drawing: CADDocument; scope: string };
}

interface SendResult {
  ok: boolean;
  error?: string;
  hint?: string;
  port?: string;
}

/** One program on its way to a file, as the export window shows it. */
interface OutgoingProgram {
  /** As posted, before a thumbnail is added to it. */
  posted: string;
  /** The file it is saved as. */
  name: string;
  ops: CAMOperation[];
  /** The document it was posted from, when that is a copy (one sheet of a nest). */
  doc?: CADDocument;
  /** The GRBL program a post plugin wrote it from. */
  ref?: PostReference;
  /** What its tab is called, when the job is several programs. */
  tab?: string;
  part?: ProgramPart;
  /** What the drawing check compares it with; absent when it is not checked. */
  drawing?: { doc: CADDocument; ops: CAMOperation[] };
}

// The machine's options live in ./gcodeOptions (see there for why); re-exported so existing
// importers of this module keep working.
export { gcodeOptionsFromPrefs } from "./gcodeOptions";

export class CamExportService {
  constructor(private ctx: CamExportContext) {}

  private get doc(): CADDocument {
    return this.ctx.doc;
  }

  /** The drawing on screen, where findings are marked. */
  private get shown(): CADDocument {
    return this.ctx.copyOf?.drawing ?? this.ctx.doc;
  }

  /**
   * The machine's contribution to a generated program. Everything here is
   * machine configuration read from the local profile, never from the document.
   */
  public gcodeOpts(): GCodeOptions {
    return gcodeOptionsFromPrefs(this.doc);
  }

  /** Programs a post plugin wrote here, by their text, with the GRBL program each came from. */
  private readonly postRefs = new Map<string, PostReference>();

  /** The mill's controller is a post plugin (`plugin:<plugin>/<post>`). */
  private pluginPostActive(): boolean {
    return !this.doc.isLaser && !this.doc.isTufting && isPluginPost(getPostFor("mill"));
  }

  /**
   * A program as it leaves the app. Unchanged for a built-in controller. For a post
   * plugin, rewritten by it and remembered with the GRBL program it came from, so the
   * pre-flight holds it to that move by move (cam/postCheck.ts). Null, with the reason
   * shown, when it cannot be written: the plugin is not installed, it failed, or the
   * job is rotary — never the GRBL program instead, which is not what the machine reads.
   */
  private async posted(grbl: string): Promise<string | null> {
    if (!this.pluginPostActive()) return grbl;
    if (this.doc.isRotary) {
      toast(t("export.pluginPostNoRotary"), 6000);
      return null;
    }
    await pluginManager.start();
    const id = getPostFor("mill");
    if (!findPluginController(id)) {
      toast(t("export.pluginPostMissing"), 8000);
      return null;
    }
    const custom = getCustomGcode();
    const r = await pluginManager.postProgram(id, grbl, { customStart: custom.start, customEnd: custom.end });
    if (!r.ok) {
      toast(t("export.pluginPostFailed", { message: r.message }), 8000);
      return null;
    }
    this.postRefs.set(r.gcode, { grbl, post: r.name });
    if (this.postRefs.size > 16) this.postRefs.delete(this.postRefs.keys().next().value as string);
    return r.gcode;
  }

  /** The extension a mill program is saved with: the post plugin's, or `nc`. */
  private programExt(): string {
    if (!this.pluginPostActive()) return "nc";
    return findPluginController(getPostFor("mill"))?.dialect.extension ?? "nc";
  }

  /**
   * Generate a program off the main thread, showing a busy label while the worker
   * runs. Falls back to synchronous generation if the worker cannot be used.
   */
  private async generateProgram(ops: CAMOperation[]): Promise<string | null> {
    busyOn(t("export.generating"));
    await nextPaint();
    let grbl: string;
    try {
      grbl = await generateGCodeInWorker(this.doc, ops, this.gcodeOpts());
    } catch {
      grbl = generateGCode(ops, this.doc, this.gcodeOpts());
    } finally {
      busyOff();
    }
    return this.posted(grbl);
  }

  /**
   * Apollo pre-flight: lint the generated G-code before it reaches the machine.
   * Clean output exports silently; any findings gate behind a review dialog the
   * user can override ("Export anyway"). Errors colour the confirm red. Returns
   * true to proceed with export. `side` says which side of a two-sided job it is.
   */
  public async preflight(
    gcode: string,
    side?: "a" | "b",
    drawing?: { doc: CADDocument; ops: CAMOperation[] },
  ): Promise<boolean> {
    const lintOpts = {
      bed: getBed(),
      clampCeiling: getClampCeiling(),
      toolChangerAssumed: isToolChangerAssumed(),
      motion: estimateOptsFromPrefs(this.doc).motion,
      tufting: getTuftMachine(),
      postReference: this.postRefs.get(gcode),
    };
    const findings = lintGCode(
      gcode,
      side ? flipLintContext(this.doc, side, lintOpts) : buildLintContext(this.doc, lintOpts),
    );
    // The experimental drawing check, when it is on and the caller says which
    // operations this program holds. It runs on the same program as the lint.
    const drawingSummary = drawing ? this.drawingCheckSummary(gcode, drawing) : null;
    if (findings.length === 0 && (drawingSummary?.findings.length ?? 0) === 0) return true;
    const errors = findings.filter((f) => f.severity === "error").length;
    const warnings = findings.length - errors;
    if (findings.length > 0) track("gcode_lint", { errors, warnings });
    // Surface the job's estimated run time alongside the findings — the same
    // estimator the export preview and G-code header use — so a flagged job also
    // tells the operator what it will cost to run.
    const est = estimateGCodeTime(gcode, estimateOptsFromPrefs(this.doc));
    const lines: string[] = [
      t("preflight.estRunTime", {
        total: formatDuration(est.seconds),
        cut: formatDuration(est.cutSeconds),
        rapid: formatDuration(est.rapidSeconds),
      }),
      "",
    ];
    if (findings.length > 0) {
      lines.push(tPlural("preflight.issuesFound", findings.length), "");
      for (const f of findings) {
        lines.push(`${f.severity === "error" ? t("preflight.error") : t("preflight.warning")} · ${lintMessage(f)}`, "");
      }
    }
    if (drawingSummary) lines.push(t("exportPreview.drawingCheckCap"), ...drawingCheckMessageLines(drawingSummary), "");
    lines.push(t("preflight.exportAnywayQuestion"));
    const message = lines.join("\n");
    // Findings that name geometry (machinability) highlight it on the canvas
    // while the dialog is up.
    const highlightIds = findings.flatMap((f) => f.entityIds ?? []);
    if (highlightIds.length) {
      this.doc.toolpathHighlightIds = new Set(highlightIds);
      this.doc.emitViewChange();
    }
    // One-click fixes, as buttons under the text. Taking one stops this export; the toast says what changed, and the next
    // export checks the result.
    // A holder, not a `let`: it is set inside a callback, which narrowing cannot see.
    const chosen = { fix: null as LintFix | null };
    const fixes = findings.flatMap((f) => (f.fix && lintFixLabel(f) !== null ? [f.fix] : []));
    const actions = lintFixActions(fixes, this.doc, (fix) => {
      chosen.fix = fix;
    });
    let ok: boolean;
    try {
      ok = await confirmDialog({
        title: t("preflight.title"),
        message,
        confirmLabel: t("preflight.exportAnyway"),
        cancelLabel: t("preflight.reviewFirst"),
        danger: errors > 0,
        peek: highlightIds.length > 0,
        ...(actions.length > 0 ? { actions } : {}),
      });
    } finally {
      if (highlightIds.length) {
        this.doc.toolpathHighlightIds = null;
        this.doc.emitViewChange();
      }
    }
    if (chosen.fix) {
      applyLintFix(this.doc, chosen.fix, "preflight", this.ctx.pushHistory);
      return false;
    }
    return ok;
  }

  /** Side A of a flip job posts the top operations, as drawn. Null when the check is off. */
  private flipSideAScope(
    ops: CAMOperation[] = this.doc.operations,
  ): { doc: CADDocument; ops: CAMOperation[] } | undefined {
    if (!getDrawingCheck()) return undefined;
    return { doc: this.doc, ops: partitionOps(ops).top };
  }

  /**
   * Side B posts the bottom operations on a mirrored copy of the document, so it is
   * checked against that copy. Null when the check is off or there is no bottom side.
   */
  private flipSideBScope(
    ops: CAMOperation[] = this.doc.operations,
  ): { doc: CADDocument; ops: CAMOperation[] } | undefined {
    if (!getDrawingCheck()) return undefined;
    const side = buildSideB(this.doc);
    // The mirrored copy keeps each operation's id, so a subset narrows it by id.
    const ids = new Set(ops.map((op) => op.id));
    return side ? { doc: side.doc, ops: side.ops.filter((op) => ids.has(op.id)) } : undefined;
  }

  /**
   * The experimental drawing check (Machine Settings) on one program, for the
   * pre-flight dialog. Null when it is off, or the job is not one it checks.
   */
  private drawingCheckSummary(
    gcode: string,
    scope: { doc: CADDocument; ops: CAMOperation[] },
  ): DrawingCheckSummary | null {
    if (!getDrawingCheck() || this.doc.isLaser || this.doc.isRotary || this.doc.isTufting)
      return null;
    if (gcode.length > 4_000_000) return null;
    const summary = summarize(checkProgram(scope.doc, gcode, scope.ops));
    track("drawing_check", {
      judged: summary.judged,
      total: summary.total,
      findings: summary.findings.length,
      skipped: summary.skipped.length,
      source: "subset",
    });
    return summary;
  }

  private getLaserPost(): LaserPost {
    return getLaserPost(getPostFor("laser"));
  }

  /**
   * Export laser operations using a binary controller post-processor (e.g. Ruida .rd).
   * Includes safety pre-flight risk agreement dialog, geometric backplot preview, and binary download.
   */
  public async exportBinaryLaser(
    ops: CAMOperation[],
    baseName: string,
    opts: { what?: string; isAll?: boolean } = {},
  ): Promise<void> {
    if (ops.length === 0) return;
    if (!(await this.confirmMissingFonts())) return;
    const post = this.getLaserPost();
    if (!isBinaryLaserPost(post)) return;

    if (post.isExperimental) {
      const agreed = await confirmDialog({
        title: t("preflight.experimentalTitle", { name: post.name }),
        message: t("preflight.experimentalMessage", { name: post.name }),
        confirmLabel: t("preflight.experimentalAgree"),
        cancelLabel: t("common.cancel"),
        danger: true,
      });
      if (!agreed) return;
    }

    const findings = lintLaserJob(this.doc, ops, { bed: getBed() });
    const preview = laserToolpathPreview(this.doc, ops);
    const foot = stockFootprint(this.doc);
    const fw = formatLength(foot.width, "mm");
    const fh = formatLength(foot.height, "mm");
    const stockLabel = `${fw} × ${fh}mm`;
    const name = this.exportName(baseName, post.extension);

    const proceed = await openExportPreview({
      filename: name,
      opCount: ops.length,
      stockLabel,
      findings,
      segments: preview.segments,
      bounds: preview.bounds,
      estimatedSeconds: preview.totalSeconds,
      estimatedCutSeconds: preview.cutSeconds,
      estimatedRapidSeconds: preview.rapidSeconds,
      isExperimental: post.isExperimental,
      highlight: (ids) => {
        this.shown.toolpathHighlightIds = ids ? new Set(ids) : null;
        this.shown.emitViewChange();
      },
    });
    if (!proceed) return;

    busyOn(t("export.encodingRuida"));
    await nextPaint();
    let bytes: Uint8Array;
    try {
      bytes = post.encode(this.doc, ops, {
        bed: getBed(),
        homingCorner: getRuidaHomingCorner(),
        magicByte: getRuidaMagicByte(),
      });
    } finally {
      busyOff();
    }

    track("binary_laser_generated", {
      post: post.id,
      operation_count: ops.length,
      bytes: bytes.length,
    });
    const file = this.download(bytes, name, post.mimeType);
    this.programLeft(ops);
    const what = opts.what ?? tPlural("export.nToolpaths", ops.length);
    toast(t("export.exportedBytes", { what, bytes: bytes.length, file }));
    maybeShowSharePrompt();
  }

  /** Export all toolpaths. */
  public async generate(): Promise<void> {
    if (this.doc.operations.length === 0) {
      toast(t("export.addToolpathFirst"));
      return;
    }
    if (!(await requireExportGates(this.doc))) return;
    // A job on several sheets is several programs, each zeroed on its own corner
    // and as deep as its own board. As one it would cut them all into sheet 1.
    if (onSeveralSheets(this.doc)) {
      await this.generateSheets();
      return;
    }
    if (this.doc.isLaser && isBinaryLaserPost(this.getLaserPost())) {
      await this.exportBinaryLaser(this.doc.operations, this.ctx.copyOf?.scope ?? "all", { isAll: true });
      return;
    }
    if (!(await this.confirmMissingFonts())) return;
    const isRotary = this.doc.isRotary;
    // Double-sided jobs export two programs (top + mirrored bottom). Not for a
    // rotary job (flip and the wrap are mutually exclusive).
    if (!isRotary && this.doc.flip && this.doc.operations.some((op) => opFace(op) === "bottom")) {
      await this.generateFlip();
      return;
    }
    if (!isRotary && this.doc.operations.some((op) => op.type === "inlay")) {
      await this.generateInlay();
      return;
    }
    // Rotary jobs wrap the flat program around a cylinder (single program).
    let gcode: string;
    if (isRotary) {
      const wrapped = await this.rotaryProgram(t("export.exportAnyway"));
      if (wrapped === null) return;
      gcode = wrapped;
    } else {
      const posted = await this.generateProgram(this.doc.operations);
      if (posted === null) return;
      gcode = posted;
    }
    const name = this.exportName(this.ctx.copyOf?.scope ?? (isRotary ? "all-rotary" : "all"));
    const checked = await this.review(gcode, this.doc.operations, name);
    if (checked === null) return;
    if ("again" in checked) {
      await this.generate();
      return;
    }
    gcode = checked.gcode;
    track("gcode_generated", {
      operation_count: this.doc.operations.length,
      ...(isRotary ? { rotary: true } : {}),
      ...(this.ctx.copyOf ? { one_part: true } : {}),
    });
    this.download(gcode, name);
    this.programLeft(this.doc.operations);
    maybeShowSharePrompt();
  }

  /** {@link reviewAll} for a job that is one program. */
  private async review(
    posted: string,
    ops: CAMOperation[],
    name: string,
  ): Promise<{ gcode: string } | { again: CAMOperation[] } | null> {
    const checked = await this.reviewAll(
      [{ posted, name, ops, ref: this.postRefs.get(posted), drawing: { doc: this.doc, ops } }],
      ops,
    );
    return checked && "gcodes" in checked ? { gcode: checked.gcodes[0] } : checked;
  }

  /**
   * The confirm-before-you-cut window: what the check found in each program, what
   * to set up at the machine for it, and the button that saves them all. Every
   * program that is saved to a file passes through it.
   *
   * Resolves with the programs as they go out, null when the person stopped, or
   * `again` when they changed the controller or took a fix: the job then has to be
   * written again, and looked at again. It lists the toolpaths to write, because a
   * fix can put a new toolpath in the place of the one that was asked for.
   */
  private async reviewAll(
    programs: readonly OutgoingProgram[],
    asked: readonly CAMOperation[],
    job: ExportJob = {},
  ): Promise<{ gcodes: string[] } | { again: CAMOperation[] } | null> {
    const before = new Set(this.doc.operations.map((op) => op.id));
    // The controller line. Picking another one closes the preview; the job is then
    // written again from the top, for the new controller, and previewed again.
    const head = controllerHead(this.doc);
    const switched = { to: null as string | null };
    // A finding's one-click fix, when taken. Like a controller change, it closes
    // the preview, and the job is written again and previewed again, so the next
    // screen shows the fixed toolpath and whatever is still wrong.
    const fixing = { fix: null as LintFix | null };
    const gcodes: string[] = [];
    const previews: ExportPreviewOptions[] = [];
    for (const program of programs) {
      const gcode = await this.thumbnailed(program.posted);
      gcodes.push(gcode);
      previews.push({
        ...this.previewOf(program, gcode, programs.length > 1),
        // Same canvas highlight the per-op path gives its findings (see preflight).
        highlight: (ids) => {
          this.shown.toolpathHighlightIds = ids ? new Set(ids) : null;
          this.shown.emitViewChange();
        },
        // A sheet is a copy: a fix would change the copy, not the drawing.
        ...(this.ctx.copyOf || program.doc
          ? {}
          : {
              onFix: (f: LintFinding) => {
                fixing.fix = f.fix ?? null;
              },
            }),
        ...(head
          ? {
              controller: {
                options:
                  head === "mill"
                    ? millControllers((name) => t("machineSetup.pluginPost", { name })).map(
                        (c): [string, string] => [c.id, c.label],
                      )
                    : laserPostOptions(),
                value: getPostFor(head),
                onChange: (id: string) => {
                  setPostFor(head, id);
                  switched.to = id;
                },
              },
            }
          : {}),
      });
    }
    const proceed = await openExportPreviews(previews, job);
    if (switched.to !== null) {
      track("controller_changed", { where: "export_preview", head: head ?? "", to: switched.to });
      return { again: [...asked] };
    }
    if (fixing.fix) {
      if (!applyLintFix(this.doc, fixing.fix, "preview", this.ctx.pushHistory)) return null;
      const ids = new Set(asked.map((op) => op.id));
      return { again: this.doc.operations.filter((op) => ids.has(op.id) || !before.has(op.id)) };
    }
    return proceed ? { gcodes } : null;
  }

  /** What the export window says about one program: the parts that are only about it. */
  private previewOf(program: OutgoingProgram, gcode: string, several: boolean): ExportPreviewOptions {
    const { ops, part } = program;
    const doc = program.doc ?? this.doc;
    const isRotary = doc.isRotary;
    // The drawing check reads the program before the thumbnail is added to it.
    const drawingCheck = this.drawingCheckFor(program, several);
    const foot = stockFootprint(doc);
    // Rounded (not the raw values): a rotary job's wrapped dimension is
    // Math.PI * diameter, an irrational number that otherwise printed its full
    // float precision straight into the confirm-before-you-cut screen.
    const fw = formatLength(foot.width, "mm");
    const fh = formatLength(foot.height, "mm");
    // A sheet for a laser, a frame of cloth for a tufting gun: neither has a
    // thickness the program depends on.
    const stockLabel =
      doc.isLaser || doc.isTufting
        ? `${fw} × ${fh}mm`
        : `${fw} × ${fh} × ${formatLength(doc.stockThickness, "mm")}mm`;
    const estimateOpts = estimateOptsFromPrefs(this.doc);
    const lintOpts = {
      bed: getBed(),
      clampCeiling: getClampCeiling(),
      toolChangerAssumed: isToolChangerAssumed(),
      motion: estimateOptsFromPrefs(this.doc).motion,
      tufting: getTuftMachine(),
      postReference: program.ref,
    };
    const lintCtx =
      part?.kind === "side-a" || part?.kind === "side-b"
        ? flipLintContext(doc, part.kind === "side-a" ? "a" : "b", lintOpts)
        : buildLintContext(doc, lintOpts);
    // A tufting program is drawn as the machine runs it, which for a rug tufted
    // from its back is mirrored — lettering in the preview reads backwards, and
    // without a word about it that looks like a bug.
    const tufting = doc.isTufting;
    const mirrored = tufting && sanitizeTuftMachine(getTuftMachine()).mirror;
    // Nothing says where the clamps stand on a board that has been turned over, or
    // on the plug's board, so none are drawn there.
    const clamps = part?.kind === "side-b" || part?.kind === "plug" ? [] : (lintCtx.fixtures ?? []);
    return {
      gcode,
      filename: program.name,
      ...(program.tab ? { tab: program.tab } : {}),
      opCount: ops.length,
      stockLabel,
      ...(tufting ? { summaryKey: "exportPreview.summaryTufting" } : {}),
      ...(mirrored ? { note: t("exportPreview.tuftMirroredNote") } : {}),
      findings: lintGCode(gcode, lintCtx),
      drawingCheck,
      // A tufting gun is set up from its own settings, not from a board and bits.
      ...(tufting
        ? {}
        : {
            setup: {
              project: this.sheetHeading(),
              // A post plugin's program is read through the GRBL program it was
              // written from; the pre-flight holds the two to each other.
              rows: setupRows(
                doc,
                ops,
                doc.isLaser ? laserFacts(gcode) : jobFacts(program.ref?.grbl ?? gcode, lintCtx),
                part,
              ),
              ...(isRotary
                ? {}
                : {
                    scene: {
                      stock: {
                        min: { x: lintCtx.bounds.xMin, y: lintCtx.bounds.yMin },
                        max: { x: lintCtx.bounds.xMax, y: lintCtx.bounds.yMax },
                      },
                      clamps: clamps.map((f) => f.poly),
                    },
                  }),
            },
          }),
      estimateOpts,
    };
  }

  /**
   * Experimental (Machine Settings): run the drawing check on the program this
   * export is about to write. Laser and rotary jobs are not checked yet, and a
   * program too large to check in the browser is not checked either; both say so
   * in the preview rather than passing silently. So does a program it has nothing to
   * compare with (a sheet of a nest, a board of an inlay).
   */
  private drawingCheckFor(
    { posted: gcode, drawing }: OutgoingProgram,
    several: boolean,
  ): DrawingCheckView | undefined {
    if (!getDrawingCheck()) return undefined;
    if (!drawing || this.doc.isLaser || this.doc.isRotary || this.doc.isTufting)
      return { notRunText: t("exportPreview.drawingCheckNotForJob") };
    const maxChars = 4_000_000;
    if (gcode.length > maxChars) return { notRunText: t("exportPreview.drawingCheckTooLarge") };
    const subset = several || drawing.ops.length < this.doc.operations.length;
    const summary = summarize(checkProgram(drawing.doc, gcode, drawing.ops));
    track("drawing_check", {
      judged: summary.judged,
      total: summary.total,
      findings: summary.findings.length,
      skipped: summary.skipped.length,
      ...(subset ? { source: "subset" } : {}),
    });
    // The what-if posts the whole job on each copy, so it is offered for the whole job.
    if (subset) return { summary };
    const whatIf = (): WhatIfResult[] =>
      whatIfStock(this.doc, whatIfThicknesses(this.doc.stockThickness), (copy) =>
        generateGCode(copy.operations, copy, this.gcodeOpts()),
      );
    return { summary, whatIf };
  }

  /** Export a chosen subset of toolpaths into a single file. */
  public async exportSelected(selectedOpIds: ReadonlySet<string>): Promise<void> {
    const ops = selectedOpsInOrder(this.doc.operations, selectedOpIds);
    await this.exportOps(ops, `selected-${ops.length}`, {
      what: tPlural("export.nSelected", ops.length),
    });
  }

  /**
   * Post several operations into ONE program and download it.
   *
   * Split out of {@link exportSelected} for the relief card's export button: a
   * relief is roughing AND finishing, and a program with only the finish cuts
   * full depth into stock nothing has cleared. The checkbox selects the pair
   * for the same reason. `subset: true` in the analytics either way — this is
   * "some of the toolpaths", not the job.
   */
  public async exportOps(
    ops: CAMOperation[],
    baseName: string,
    opts: { what?: string } = {},
  ): Promise<void> {
    if (ops.length === 0) return;
    if (!(await requireExportGates(this.doc, ops))) return;
    if (onSeveralSheets(this.doc)) {
      await this.generateSheets(ops, baseName);
      return;
    }
    if (this.doc.isLaser && isBinaryLaserPost(this.getLaserPost())) {
      await this.exportBinaryLaser(ops, baseName, opts);
      return;
    }
    // An inlay in the selection is two boards — post the pair, not one program.
    if (ops.some((op) => op.type === "inlay")) {
      await this.exportInlayPrograms(ops, baseName);
      return;
    }
    const gcode = await this.generateProgram(ops);
    if (gcode === null) return;
    const name = this.exportName(baseName);
    const checked = await this.review(gcode, ops, name);
    if (checked === null) return;
    if ("again" in checked) {
      await this.exportOps(checked.again, baseName, opts);
      return;
    }
    track("gcode_generated", { operation_count: ops.length, subset: true });
    const file = this.download(checked.gcode, name);
    this.programLeft(ops);
    const what = opts.what ?? tPlural("export.nToolpaths", ops.length);
    toast(t("export.exported", { what: `${what}${this.depthSummary(ops)}`, file }));
    maybeShowSharePrompt();
  }

  /** Export a single operation. */
  public async exportSingleOp(op: CAMOperation, index: number): Promise<void> {
    if (!(await requireExportGates(this.doc, [op]))) return;
    if (onSeveralSheets(this.doc)) {
      const seconds = await this.generateSheets([op], `op${index + 1}-${op.name}`);
      if (seconds !== null) this.ctx.onOpGenerated?.(op.id, seconds);
      return;
    }
    if (op.type === "inlay") {
      await this.exportInlayPrograms([op], `op${index + 1}-${op.name}`);
      return;
    }
    if (this.doc.isLaser && isBinaryLaserPost(this.getLaserPost())) {
      const preview = laserToolpathPreview(this.doc, [op]);
      this.ctx.onOpGenerated?.(op.id, preview.totalSeconds);
      await this.exportBinaryLaser([op], `op${index + 1}-${op.name}`, { what: `"${op.name}"` });
      return;
    }
    const code = await this.generateProgram([op]);
    if (code === null) return;
    const est = estimateGCodeTime(code, estimateOptsFromPrefs(this.doc));
    this.ctx.onOpGenerated?.(op.id, est.seconds);
    // Prefix with the toolpath's 1-based list position so two same-named ops
    // (e.g. several "Pocket"s) get distinct, order-matching filenames.
    const name = this.exportName(`op${index + 1}-${op.name}`);
    const checked = await this.review(code, [op], name);
    if (checked === null) return;
    if ("again" in checked) {
      const [next, ...more] = checked.again;
      // A fix that moved only some of the holes leaves two toolpaths to save.
      if (more.length > 0) await this.exportOps(checked.again, `op${index + 1}-${op.name}`);
      else if (next) await this.exportSingleOp(next, this.doc.operations.indexOf(next));
      return;
    }
    const file = this.download(checked.gcode, name);
    this.programLeft([op]);
    toast(t("export.exported", { what: `"${op.name}"`, file }));
  }

  /**
   * Build the wrapped rotary program, gating on its pre-flight advisories.
   */
  public async rotaryProgram(
    continueLabel: string,
    ops: CAMOperation[] = this.doc.operations,
  ): Promise<string | null> {
    // A post plugin writes flat mill programs only; the wrapped program is not one.
    if (this.pluginPostActive()) {
      toast(t("export.pluginPostNoRotary"), 6000);
      return null;
    }
    const { program, warnings } = await generateRotaryProgramInWorker(
      this.doc,
      this.gcodeOpts(),
      ops,
    );
    if (warnings.length > 0) {
      const proceed = await confirmDialog({
        title: t("export.rotaryTitle"),
        message: `${this.warningLines(warnings)}\n\n${t("export.question", { label: continueLabel })}`,
        confirmLabel: continueLabel,
        cancelLabel: t("export.reviewFirst"),
      });
      if (!proceed) return null;
    }
    return program;
  }

  /**
   * Why these toolpaths cannot go out a sheet at a time; said, and true. A pair of
   * programs per sheet is not built yet, and neither is a laser file per sheet.
   */
  private sheetsRefused(ops: readonly CAMOperation[]): boolean {
    if (this.doc.isLaser && isBinaryLaserPost(this.getLaserPost())) {
      toast(t("nest.exportNoBinary"), 6000);
      return true;
    }
    const pair =
      (this.doc.flip && ops.some((op) => opFace(op) === "bottom")) ||
      ops.some((op) => op.type === "inlay");
    if (pair) toast(t("nest.exportNoPairs"), 6000);
    return !!pair;
  }

  /**
   * Shapes lying on no sheet are in no sheet's program. Says so, with them marked
   * on the drawing, and asks; true to go on without them.
   */
  private async confirmOffSheets(ops: readonly CAMOperation[]): Promise<boolean> {
    const left = offEverySheet(this.doc, ops);
    if (left.length === 0) return true;
    this.shown.toolpathHighlightIds = new Set(left);
    this.shown.emitViewChange();
    try {
      return await confirmDialog({
        title: t("nest.offSheetsTitle"),
        message: tPlural("nest.offSheets", left.length),
        confirmLabel: t("nest.offSheetsGo"),
        cancelLabel: t("common.cancel"),
        peek: true,
      });
    } finally {
      this.shown.toolpathHighlightIds = null;
      this.shown.emitViewChange();
    }
  }

  /** Each sheet these toolpaths cut something on: a copy holding only that sheet and them. */
  private sheetsToCut(ops: readonly CAMOperation[]): { k: number; sheet: CADDocument }[] {
    const ids = new Set(ops.map((op) => op.id));
    return sheetRects(this.doc).flatMap((_, k) => {
      const sheet = sheetDocument(this.doc, k);
      sheet.operations = sheet.operations.filter((op) => ids.has(op.id));
      return sheet.operations.length > 0 ? [{ k, sheet }] : [];
    });
  }

  /**
   * A job on several sheets, one program per sheet, zipped when there is more than
   * one. Each is posted from its own narrowed document (see cam/nest/nestSheets.ts)
   * and checked against its own blank, and all are shown in one window. `scope` names
   * a subset of the toolpaths; `asked` is set when it is written again, so nothing is
   * asked twice. Returns how long they all run, or null when nothing was written.
   */
  private async generateSheets(
    ops: readonly CAMOperation[] = this.doc.operations,
    scope?: string,
    asked = false,
  ): Promise<number | null> {
    if (this.sheetsRefused(ops)) return null;
    if (!asked && !(await this.confirmMissingFonts([...ops]))) return null;
    if (!asked && !(await this.confirmOffSheets(ops))) return null;
    const of = sheetRects(this.doc).length;
    const programs: OutgoingProgram[] = [];
    const project = this.projectName();
    const stamp = timeStamp();
    const prefix = scope ? `${scope}-` : "";
    let seconds = 0;
    for (const { k, sheet } of this.sheetsToCut(ops)) {
      busyOn(t("nest.generatingSheet", { n: k + 1, of }));
      await nextPaint();
      let gcode: string;
      try {
        gcode = await generateGCodeInWorker(sheet, sheet.operations, this.gcodeOpts());
      } catch {
        gcode = generateGCode(sheet.operations, sheet, this.gcodeOpts());
      } finally {
        busyOff();
      }
      const posted = await this.posted(gcode);
      if (posted === null) return null;
      seconds += estimateGCodeTime(posted, estimateOptsFromPrefs(this.doc)).seconds;
      programs.push({
        posted,
        ref: this.postRefs.get(posted),
        name: formatExportName({
          project,
          scope: `${prefix}${sheetScope(this.doc, k)}`,
          stamp,
          ext: this.programExt(),
        }),
        ops: sheet.operations,
        doc: sheet,
        tab: sheetName(this.doc, k + 1, of, sheet.stockThickness),
      });
    }
    if (programs.length === 0) {
      toast(t("export.addToolpathFirst"));
      return null;
    }
    const zipName = formatExportName({ project, scope: `${prefix}sheets`, stamp, ext: "zip" });
    const checked = await this.reviewAll(programs, ops, { zip: zipName });
    if (checked === null) return null;
    if ("again" in checked) return this.generateSheets(checked.again, scope, true);
    const files = programs.map(({ name }, i) => ({ name, data: checked.gcodes[i] }));
    track("gcode_generated", {
      operation_count: ops.length,
      sheets: files.length,
      ...(this.doc.boards.length > 0 ? { boards: this.doc.boards.length + 1 } : {}),
      ...(scope ? { subset: true } : {}),
    });
    if (files.length === 1) {
      const file = this.download(files[0].data, files[0].name);
      toast(t("export.exportedFile", { file }));
    } else {
      const bytes = zipStore(files.map((f) => ({ ...f, data: fitLineLength(f.data) })));
      const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: "application/zip" }));
      const a = document.createElement("a");
      a.href = url;
      a.download = zipName;
      a.click();
      URL.revokeObjectURL(url);
      toast(tPlural("nest.exportedSheets", files.length, { file: zipName }));
    }
    this.programLeft(ops);
    maybeShowSharePrompt();
    return seconds;
  }

  /**
   * Send one sheet of a job on several: which one is asked, unless only one has
   * anything to cut. It goes out as a job of its own, so all that is asked and
   * checked on the way to the machine is asked and checked about that sheet.
   */
  private async sendSheet(ops: readonly CAMOperation[]): Promise<void> {
    if (this.sheetsRefused(ops)) return;
    if (!(await this.confirmOffSheets(ops))) return;
    const sheets = this.sheetsToCut(ops);
    if (sheets.length === 0) {
      toast(t("export.addToolpathFirst"));
      return;
    }
    let one: (typeof sheets)[number] | undefined = sheets[0];
    if (sheets.length > 1) {
      const of = sheetRects(this.doc).length;
      const pick = await choiceDialog({
        title: t("nest.sendWhichTitle"),
        message: t("nest.sendWhich"),
        choices: sheets.map(({ k, sheet }) => ({
          value: String(k),
          label: sheetName(this.doc, k + 1, of, sheet.stockThickness),
        })),
      });
      one = sheets.find(({ k }) => String(k) === pick);
    }
    if (!one) return;
    const only = new CamExportService({
      ...this.ctx,
      doc: one.sheet,
      copyOf: { drawing: this.doc, scope: sheetScope(this.doc, one.k) },
    });
    await only.sendToMachine();
  }

  /**
   * Export a double-sided job: a side-A program and a mirrored side-B program.
   */
  public async generateFlip(ops: CAMOperation[] = this.doc.operations): Promise<void> {
    const flip = this.doc.flip!;
    const { sideA, sideB, warnings, hasPins } = await generateFlipProgramsInWorker(
      this.doc,
      this.gcodeOpts(),
      ops,
    );
    const postedA = await this.posted(sideA);
    if (postedA === null) return;
    const refA = this.postRefs.get(postedA);
    const postedB = await this.posted(sideB);
    if (postedB === null) return;
    const refB = this.postRefs.get(postedB);
    const project = this.projectName();
    const stamp = timeStamp();
    const nameA = formatExportName({ project, scope: "sideA", stamp, ext: this.programExt() });
    const nameB = formatExportName({ project, scope: "sideB", stamp, ext: this.programExt() });
    const zipName = formatExportName({ project, scope: "two-sided", stamp, ext: "zip" });
    const { top, bottom } = partitionOps(ops);
    const pins = hasPins ? flip.pins.length : 0;
    const checked = await this.reviewAll(
      [
        {
          posted: postedA,
          ref: refA,
          name: nameA,
          ops: top,
          tab: t("setupSheet.tabSideA"),
          part: { kind: "side-a", pins },
          drawing: this.flipSideAScope(ops),
        },
        {
          posted: postedB,
          ref: refB,
          name: nameB,
          ops: bottom,
          tab: t("setupSheet.tabSideB"),
          part: { kind: "side-b", axis: flip.axis, pins },
          drawing: this.flipSideBScope(ops),
        },
      ],
      ops,
      { zip: zipName, cautions: warnings },
    );
    if (checked === null) return;
    if ("again" in checked) {
      await this.generateFlip(checked.again);
      return;
    }
    const [gcodeA, gcodeB] = checked.gcodes;
    track("gcode_generated", { operation_count: ops.length, flip: true });
    this.downloadPair(nameA, gcodeA, nameB, gcodeB, zipName, t("export.exportedFlip", { file: zipName }));
    this.programLeft(ops);
  }

  /** Export a v-carve inlay: two boards (pocket + plug) as two files in a zip. */
  public async generateInlay(ops: CAMOperation[] = this.doc.operations): Promise<void> {
    await this.exportInlayPrograms(ops, "inlay");
  }

  /**
   * Post `ops` (which must include an inlay) as its two boards, show both in one
   * window, and download the pair as a zip. `scope` names the zip and its two files.
   */
  private async exportInlayPrograms(ops: CAMOperation[], scope: string): Promise<void> {
    const boards = await generateInlayProgramsInWorker(this.doc, ops, this.gcodeOpts());
    const female = await this.posted(boards.female);
    if (female === null) return;
    const refA = this.postRefs.get(female);
    const male = await this.posted(boards.male);
    if (male === null) return;
    const refB = this.postRefs.get(male);
    const project = this.projectName();
    const stamp = timeStamp();
    const zipName = formatExportName({ project, scope, stamp, ext: "zip" });
    const nameA = formatExportName({ project, scope: `${scope}-female`, stamp, ext: this.programExt() });
    const nameB = formatExportName({ project, scope: `${scope}-male`, stamp, ext: this.programExt() });
    const checked = await this.reviewAll(
      [
        {
          posted: female,
          ref: refA,
          name: nameA,
          ops,
          tab: t("setupSheet.tabPocket"),
          part: { kind: "pocket" },
        },
        {
          posted: male,
          ref: refB,
          name: nameB,
          ops: ops.filter((op) => op.type === "inlay"),
          tab: t("setupSheet.tabPlug"),
          part: { kind: "plug", needs: this.plugNeeds(ops) },
        },
      ],
      ops,
      { zip: zipName },
    );
    if (checked === null) return;
    if ("again" in checked) {
      await this.exportInlayPrograms(checked.again, scope);
      return;
    }
    const [a, b] = checked.gcodes;
    track("gcode_generated", { operation_count: ops.length, inlay: true });
    this.downloadPair(nameA, a, nameB, b, zipName, t("export.exportedInlay", { file: zipName }));
    this.programLeft(ops);
  }

  /** The least board the plugs need, when that is more than the drawn stock. */
  private plugNeeds(ops: readonly CAMOperation[]): MaleBoardMinimum | undefined {
    const least = ops.flatMap((op) => {
      const min = op.type === "inlay" ? minimumMaleBoardForOp(op, this.doc) : null;
      return min ? [min] : [];
    });
    if (least.length === 0) return undefined;
    // Each plug needs at least its own, so the board needs at least the most of each.
    const needs = {
      widthMM: Math.max(...least.map((m) => m.widthMM)),
      heightMM: Math.max(...least.map((m) => m.heightMM)),
      thicknessMM: Math.max(...least.map((m) => m.thicknessMM)),
    };
    const { width, height } = stockFootprint(this.doc);
    const fits =
      needs.widthMM <= width + 0.01 &&
      needs.heightMM <= height + 0.01 &&
      needs.thicknessMM <= this.doc.stockThickness + 0.01;
    return fits ? undefined : needs;
  }

  /** Zip two programs and download the pair as one file. */
  private downloadPair(
    aName: string,
    aData: string,
    bName: string,
    bData: string,
    zipName: string,
    toastMessage: string,
  ): void {
    const bytes = zipStore([
      { name: aName, data: fitLineLength(aData) },
      { name: bName, data: fitLineLength(bData) },
    ]);
    const blob = new Blob([bytes as BlobPart], { type: "application/zip" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = zipName;
    a.click();
    URL.revokeObjectURL(url);
    toast(toastMessage);
    maybeShowSharePrompt();
  }

  /**
   * Hand a program to a running sender app or the USB controller: the whole job,
   * or just `ops` (Send selected). A subset goes down every path the whole job
   * does (two-sided, inlay, rotary) narrowed to those operations, so choosing
   * some toolpaths never changes HOW they are posted, only which ones.
   */
  public async sendToMachine(ops: CAMOperation[] = this.doc.operations): Promise<void> {
    if (ops.length === 0) {
      toast(t("export.addToolpathFirst"));
      return;
    }
    // One sheet at a time: a nested job streamed whole would cut every sheet's
    // parts into the one blank on the bed.
    if (onSeveralSheets(this.doc)) {
      await this.sendSheet(ops);
      return;
    }
    if (this.doc.isLaser && isBinaryLaserPost(this.getLaserPost())) {
      toast(t("export.ruidaNoSend"));
      return;
    }
    if (!(await requireExportGates(this.doc, ops))) return;
    showSenderDialog((selectedApp) => {
      void this.doSendToMachine(selectedApp, ops);
    });
  }

  /**
   * A LinuxCNC program on its way to gSender, ncSender or the USB streamer. All three
   * drive GRBL-family controllers, and LinuxCNC runs programs from its own screen, so
   * this is almost always a controller setting nobody chose, about to stop a GRBL
   * machine partway through a job (at the first curve: LinuxCNC's `G5` is `error:20`
   * to GRBL). Offer the switch; never make it silently, since the setting is the
   * person's. Resolves false when they back out.
   */
  private async confirmControllerForSender(app: SendTarget): Promise<boolean> {
    if (app === "GEditor") return true;
    const head = controllerHead(this.doc);
    if (head === null) return true;
    const post = getPostFor(head);
    // A post plugin writes for a controller of its own, which these senders may not drive either.
    const plugin = head === "mill" && isPluginPost(post);
    if (!isLinuxcncPost(post) && !plugin) return true;
    const appName = app === "WebSerial" ? t("machineSetup.usbSender") : app;
    const postName = controllerShortName(post);
    const choice = await choiceDialog<"switch" | "keep">({
      title: plugin ? t("machineSetup.sendTitlePlugin", { post: postName }) : t("machineSetup.sendTitle"),
      message: plugin
        ? t("machineSetup.sendMessagePlugin", { app: appName, post: postName })
        : t("machineSetup.sendMessage", { app: appName }),
      choices: [
        {
          value: "keep",
          label: plugin ? t("machineSetup.sendKeepPlugin", { post: postName }) : t("machineSetup.sendKeep"),
        },
        { value: "switch", label: t("machineSetup.sendSwitch"), primary: true },
      ],
    });
    if (choice === null) return false;
    if (choice === "switch") {
      const to = grblPostFor(head);
      setPostFor(head, to);
      track("controller_changed", { where: "send", head, to, app });
      toast(t("machineSetup.topbar", { controller: controllerShortName(to) }));
    }
    return true;
  }

  /** Send the checked toolpaths, in list order, as one job. */
  public async sendSelected(selectedOpIds: ReadonlySet<string>): Promise<void> {
    const ops = selectedOpsInOrder(this.doc.operations, selectedOpIds);
    if (ops.length === 0) return;
    await this.sendToMachine(ops);
  }

  /**
   * Hand one program to a destination. The two senders POST it to a server on the
   * shop network; GEditor is a browser-window handoff. Same result shape either
   * way, so every caller below stays destination-agnostic.
   */
  private async sendProgram(
    app: SendTarget,
    name: string,
    gcode: string,
    ops: readonly CAMOperation[],
  ): Promise<SendResult> {
    const res = await this.deliver(app, name, gcode);
    if (res.ok) this.programLeft(ops, app);
    return res;
  }

  /**
   * A program went to a file or a sender. Whether the part came out right is asked on a
   * later visit (core/partQuestion.ts), unless analytics is off: then there is nowhere
   * for the answer to go.
   */
  private programLeft(ops: readonly CAMOperation[], to = "file"): void {
    if (!analyticsRunning()) return;
    const head = controllerHead(this.doc);
    const post = head && getPostFor(head);
    rememberPart(this.givenName(), {
      operations: [...new Set(ops.map((op) => op.type))].sort(),
      operation_count: ops.length,
      machine: this.doc.machineKind,
      // A plugin's controller is named after the plugin, which can be anyone's own.
      ...(post ? { post: isPluginPost(post) ? "plugin" : post } : {}),
      ...(this.doc.flip && ops.some((op) => opFace(op) === "bottom") ? { two_sided: true as const } : {}),
      to,
      app_version: __APP_VERSION__,
    });
  }

  private deliver(app: SendTarget, name: string, gcode: string): Promise<SendResult> {
    switch (app) {
      case "gSender":
        return sendToGsender(getGsenderUrl(), name, gcode);
      case "ncSender":
        return sendToNcsender(getNcsenderUrl(), name, gcode);
      case "GEditor":
        return openInGeditor(name, gcode);
      case "WebSerial":
        showSerialControlDialog({ doc: this.doc, gcode, filename: name });
        return Promise.resolve({ ok: true });
    }
  }

  /**
   * "open" / "send" — GEditor and WebSerial are interfaces you open, not servers you POST to.
   */
  /** Pre-flight warnings from the program builder, one per paragraph. */
  private warningLines(warnings: string[]): string {
    return warnings.map((w) => t("export.warningLine", { w })).join("\n\n");
  }

  private sendVerb(app: SendTarget): "open" | "send" {
    return app === "GEditor" || app === "WebSerial" ? "open" : "send";
  }

  private async doSendToMachine(app: SendTarget, ops: CAMOperation[]): Promise<void> {
    if (!(await this.confirmControllerForSender(app))) return;
    if (!(await this.confirmMissingFonts(ops))) return;
    const isRotary = this.doc.isRotary;
    // Fewer than all of them: name the file for what it holds, like Export selected.
    const subset = ops.length < this.doc.operations.length;
    // A two-sided job can't run as one program — send side A now, side B after
    // the operator flips the stock. (Not for a rotary job.)
    if (!isRotary && this.doc.flip && ops.some((op) => opFace(op) === "bottom")) {
      await this.sendFlip(app, ops);
      return;
    }
    if (!isRotary && ops.some((op) => op.type === "inlay")) {
      await this.sendInlay(app, ops);
      return;
    }
    let gcode: string;
    if (isRotary) {
      const wrapped = await this.rotaryProgram(t("export.sendAnyway"), ops);
      if (wrapped === null) return;
      gcode = wrapped;
    } else {
      const posted = await this.generateProgram(ops);
      if (posted === null) return;
      gcode = posted;
    }
    gcode = await this.thumbnailed(gcode);
    if (!(await this.preflight(gcode))) return;

    if (app === "WebSerial") {
      toast(t("export.openingController"));
    } else {
      toast(app === "GEditor" ? t("export.openingGeditor") : t("export.sendingTo", { app }));
    }
    // One name for both the send and any fallback download below.
    const scope = this.ctx.copyOf?.scope ?? (subset ? `selected-${ops.length}` : "all");
    const jobName = this.exportName(isRotary ? `${scope}-rotary` : scope);

    const res = await this.sendProgram(app, jobName, gcode, ops);

    track("gcode_sent_machine", {
      app,
      ok: res.ok,
      hint: res.hint,
      ...(isRotary ? { rotary: true } : {}),
      ...(subset ? { subset: true, operation_count: ops.length } : {}),
    });

    if (res.ok) {
      if (app === "WebSerial") {
        return;
      }
      if (app === "GEditor") {
        // No share prompt here: focus has just moved to the editor tab, so a
        // prompt in the tab behind it would only be found by accident.
        toast(t("export.openedGeditor"));
        return;
      }
      toast(
        res.port
          ? t("export.loadedOnPort", { app, port: res.port })
          : t("export.loadedConnect", { app }),
      );
      maybeShowSharePrompt();
      return;
    }

    // Couldn't send — surface why, and offer the file so they're not stuck.
    const download = await confirmDialog({
      title:
        app === "GEditor" ? t("export.couldntOpenGeditor") : t("export.couldntSendTo", { app }),
      message: `${res.error}\n\n${t("export.downloadInstead")}`,
      confirmLabel: t("export.downloadFile"),
      cancelLabel: t("common.close"),
    });
    if (download) {
      const file = this.download(gcode, jobName);
      this.programLeft(ops);
      toast(t("export.exportedFile", { file }));
    }
  }

  private async sendFlip(app: SendTarget, ops: CAMOperation[]): Promise<void> {
    const { sideA, sideB, warnings } = await generateFlipProgramsInWorker(
      this.doc,
      this.gcodeOpts(),
      ops,
    );
    if (warnings.length > 0) {
      const proceed = await confirmDialog({
        title: t("export.flipTitle"),
        message: `${this.warningLines(warnings)}\n\n${t("export.question", { label: t("export.continueAnyway") })}`,
        confirmLabel: t("export.continueAnyway"),
        cancelLabel: t("export.reviewFirst"),
      });
      if (!proceed) return;
    }
    const postedA = await this.posted(sideA);
    if (postedA === null) return;
    const postedB = await this.posted(sideB);
    if (postedB === null) return;
    const a = await this.thumbnailed(postedA);
    const b = await this.thumbnailed(postedB);
    if (!(await this.preflight(a, "a", this.flipSideAScope(ops)))) return;

    const project = this.projectName();
    const stamp = timeStamp();
    const nameA = formatExportName({ project, scope: "sideA", stamp, ext: this.programExt() });
    const nameB = formatExportName({ project, scope: "sideB", stamp, ext: this.programExt() });

    toast(app === "GEditor" ? t("export.openingSideA") : t("export.sendingSideA", { app }));

    const resA = await this.sendProgram(app, nameA, a, ops);

    track("gcode_sent_machine", { app, ok: resA.ok, hint: resA.hint, flip: "A" });
    if (!resA.ok) {
      const dl = await confirmDialog({
        title: t(`export.couldnt_${this.sendVerb(app)}_sideA`),
        message: `${resA.error}\n\n${t("export.downloadFlipInstead")}`,
        confirmLabel: t("export.downloadFiles"),
        cancelLabel: t("common.close"),
      });
      if (dl) await this.generateFlip(ops);
      return;
    }

    // Side A is away — at a machine the operator runs it and flips the stock
    // before side B; in the editor it's simply the other program to look at.
    const goB = await confirmDialog(
      app === "GEditor"
        ? {
            title: t("export.sideAOpenTitle"),
            message: t("export.sideAOpenMessage"),
            confirmLabel: t("export.openSideB"),
            cancelLabel: t("export.notNow"),
          }
        : {
            title: t("export.sideALoadedTitle"),
            message: t("export.sideALoadedMessage", { app }),
            confirmLabel: t("export.sendSideB"),
            cancelLabel: t("export.later"),
          },
    );
    if (!goB) {
      toast(app === "GEditor" ? t("export.sideBNotOpened") : t("export.sideBNotSent", { app }));
      return;
    }
    if (!(await this.preflight(b, "b", this.flipSideBScope(ops)))) return;
    toast(app === "GEditor" ? t("export.openingSideB") : t("export.sendingSideB", { app }));

    const resB = await this.sendProgram(app, nameB, b, ops);

    track("gcode_sent_machine", { app, ok: resB.ok, hint: resB.hint, flip: "B" });
    if (resB.ok) {
      if (app === "GEditor") {
        toast(t("export.sideBOpen"));
        return;
      }
      toast(t("export.sideBLoaded", { app }));
      maybeShowSharePrompt();
      return;
    }
    const dl = await confirmDialog({
      title: t(`export.couldnt_${this.sendVerb(app)}_sideB`),
      message: `${resB.error}\n\n${t("export.downloadSideBInstead")}`,
      confirmLabel: t("export.downloadFile"),
      cancelLabel: t("common.close"),
    });
    if (dl) {
      const f = this.download(b, nameB);
      toast(t("export.exportedFile", { file: f }));
    }
  }

  private async sendInlay(app: SendTarget, ops: CAMOperation[]): Promise<void> {
    // An inlay is two boards cut in two separate setups, often on two different
    // days. Always starting at the pocket meant someone who had already cut
    // board A had to push that program to a live machine again just to reach the
    // plug — so ask which board they are actually about to run.
    const which = await choiceDialog<"both" | "female" | "male">({
      title: t("export.whichBoard"),
      message: t("export.whichBoardMessage"),
      choices: [
        { value: "both", label: t("export.bothInOrder"), primary: true },
        { value: "female", label: t("export.pocketOnly") },
        { value: "male", label: t("export.plugOnly") },
      ],
    });
    if (which === null) return;

    const boards = await generateInlayProgramsInWorker(this.doc, ops, this.gcodeOpts());
    const female = await this.posted(boards.female);
    if (female === null) return;
    const male = await this.posted(boards.male);
    if (male === null) return;
    if (which !== "male" && !(await this.preflight(female))) return;
    if (which !== "female" && !(await this.preflight(male))) return;
    const a = await this.thumbnailed(female);
    const b = await this.thumbnailed(male);

    const project = this.projectName();
    const stamp = timeStamp();
    const nameA = formatExportName({ project, scope: "inlay-female", stamp, ext: this.programExt() });
    const nameB = formatExportName({ project, scope: "inlay-male", stamp, ext: this.programExt() });

    // Straight to the plug: board A is already cut, and the stock on the machine
    // is board B.
    if (which === "male") {
      toast(app === "GEditor" ? t("export.openingPlug") : t("export.sendingPlug", { app }));
      const only = await this.sendProgram(app, nameB, b, ops);
      track("gcode_sent_machine", { app, ok: only.ok, hint: only.hint, inlay: "male" });
      if (!only.ok) {
        await confirmDialog({
          title: t(`export.couldnt_${this.sendVerb(app)}_plug`),
          message: only.error ?? "",
          confirmLabel: t("common.close"),
          cancelLabel: t("common.close"),
        });
        return;
      }
      toast(app === "GEditor" ? t("export.plugOpen") : t("export.plugLoaded", { app }));
      maybeShowSharePrompt();
      return;
    }

    toast(app === "GEditor" ? t("export.openingPocket") : t("export.sendingPocket", { app }));
    const resA = await this.sendProgram(app, nameA, a, ops);
    track("gcode_sent_machine", { app, ok: resA.ok, hint: resA.hint, inlay: "female" });
    if (!resA.ok) {
      const dl = await confirmDialog({
        title: t(`export.couldnt_${this.sendVerb(app)}_pocket`),
        message: `${resA.error}\n\n${t("export.downloadInlayInstead")}`,
        confirmLabel: t("export.downloadFiles"),
        cancelLabel: t("common.close"),
      });
      if (dl) await this.generateInlay(ops);
      return;
    }

    if (which === "female") {
      toast(app === "GEditor" ? t("export.pocketOpenOnly") : t("export.pocketLoadedOnly", { app }));
      return;
    }

    const goB = await confirmDialog(
      app === "GEditor"
        ? {
            title: t("export.pocketOpenTitle"),
            message: t("export.pocketOpenMessage"),
            confirmLabel: t("export.openPlug"),
            cancelLabel: t("export.notNow"),
          }
        : {
            title: t("export.pocketSentTitle"),
            message: t("export.pocketSentMessage", { app }),
            confirmLabel: t("export.sendPlug"),
            cancelLabel: t("export.later"),
          },
    );
    if (!goB) {
      toast(app === "GEditor" ? t("export.plugNotOpened") : t("export.plugNotSent", { app }));
      return;
    }
    if (!(await this.preflight(b))) return;
    toast(app === "GEditor" ? t("export.openingPlug") : t("export.sendingPlug", { app }));
    const resB = await this.sendProgram(app, nameB, b, ops);
    track("gcode_sent_machine", { app, ok: resB.ok, hint: resB.hint, inlay: "male" });
    if (resB.ok) {
      if (app === "GEditor") {
        toast(t("export.plugOpen"));
        return;
      }
      toast(t("export.plugLoaded", { app }));
      maybeShowSharePrompt();
      return;
    }
    const dl = await confirmDialog({
      title: t(`export.couldnt_${this.sendVerb(app)}_plug`),
      message: `${resB.error}\n\n${t("export.downloadPlugInstead")}`,
      confirmLabel: t("export.downloadFile"),
      cancelLabel: t("common.close"),
    });
    if (dl) {
      const f = this.download(b, nameB);
      toast(t("export.exportedFile", { file: f }));
    }
  }

  public missingFontText(ops: CAMOperation[] = this.doc.operations): TextEntity[] {
    const targeted = new Set(ops.flatMap((o) => o.entityIds));
    return this.doc.entities.filter(
      (e): e is TextEntity =>
        e instanceof TextEntity && targeted.has(e.id) && !isFontResolvable(e.fontId),
    );
  }

  public async confirmMissingFonts(ops: CAMOperation[] = this.doc.operations): Promise<boolean> {
    const missing = this.missingFontText(ops);
    if (missing.length === 0) return true;
    const list = missing.map((m) => `  • "${m.text}"`).join("\n");
    return confirmDialog({
      title: t("export.missingFontsTitle"),
      message: tPlural("export.missingFontsMessage", missing.length, { list }),
      confirmLabel: t("export.continueAnyway"),
    });
  }

  /** The name the project was given, or null while it has none. */
  private givenName(): string | null {
    const n = this.ctx.getProjectName?.()?.trim();
    // The default name is localized ("Sans titre"), and older sessions carry the English one.
    return n && n !== "Untitled" && n !== t("topbar.untitled") ? n : null;
  }

  public projectName(): string {
    return this.givenName() ?? "untitled";
  }

  /** What a setup sheet is headed: the project, else the job name in the settings, else nothing. */
  private sheetHeading(): string {
    return this.givenName() ?? this.doc.metadata?.job?.trim() ?? "";
  }

  public exportName(scope: string, ext = this.programExt()): string {
    return formatExportName({ project: this.projectName(), scope, ext });
  }

  /** Download a program. A text program leaves with every line capped (`fitLineLength`). */
  public download(code: string | Uint8Array, filename: string, mimeType?: string): string {
    const isBinary = code instanceof Uint8Array;
    const blob = new Blob([(isBinary ? code : fitLineLength(code)) as BlobPart], {
      type: mimeType ?? (isBinary ? "application/octet-stream" : "text/plain"),
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
    return filename;
  }

  /**
   * Prepend the embedded `; thumbnail begin … end` preview to a finished
   * program, unless the machine profile disables it. Thumbnails are comment
   * lines, so the pre-flight lint, backplot and run-time estimate all ignore
   * them — the reviewed program is byte-for-byte what downloads.
   */
  private async thumbnailed(gcode: string): Promise<string> {
    if (!getEmbedGcodeThumbnails()) return gcode;
    // The thumbnail is a GRBL senders' convention, in `;` comments; a post plugin's
    // program is for another controller, and is checked byte for byte as it was written.
    if (this.pluginPostActive()) return gcode;
    try {
      const payloads = await renderGcodeThumbnails(serializeDoc(this.doc, "thumbnail"));
      if (!payloads || payloads.length === 0) return gcode;
      return insertThumbnailBlock(gcode, formatThumbnailBlocks(payloads));
    } catch {
      // A thumbnail is a nicety, never a reason to fail an export.
      return gcode;
    }
  }

  private depthSummary(ops: CAMOperation[]): string {
    // Neither a beam nor a tufting gun cuts to a depth.
    if (this.doc.isLaser || this.doc.isTufting) return "";
    const depths = ops.map((o) => Math.abs(drillBottom(resolveOpTool(o, this.doc.tools)))).filter((d) => d > 0);
    if (depths.length === 0) return "";
    const du = this.doc.displayUnit;
    const min = Math.min(...depths);
    const max = Math.max(...depths);
    const depth =
      min === max
        ? `${formatLength(max, du)}${du}`
        : `${formatLength(min, du)}–${formatLength(max, du)}${du}`;
    return t("export.depthSummary", {
      depth,
      stock: `${formatLength(this.doc.stockThickness, du)}${du}`,
    });
  }
}
