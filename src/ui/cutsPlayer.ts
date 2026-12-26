/**
 * Watching a job being cut, in the drawing: the Simulate button beside the slider, and a
 * row over it with the toolpath, the time line and the cutter in use.
 *
 * It plays one program: one sheet, or one side of a job cut from both. That is what the
 * machine runs in one go. The toolpath list goes to any of them.
 */

import { type CellBox, CutPlayback, type ToolAt } from "../cam/cutPlayback";
import { recordCutsInWorker, type RasterTimeline } from "../cam/rasterWorkerClient";
import { type HeightMap, type RasterEventSpec, rasterizeStock } from "../cam/stockRasterizer";
import type { CAMOperation } from "../cam/types";
import { formatSizes } from "../core/units";
import { t } from "../i18n";
import type { CADDocument } from "../model/document";
import { ICONS } from "../tools/icons";
import { busyOff, busyOn } from "./busy";
import { getToolTypeLabel } from "./modelLabels";
import { toast } from "./toast";

/** A gap longer than this was not watched: another tab was in front. */
const LONGEST_FRAME_MS = 100;

/** One program: a sheet or a side, and what cuts it. */
export interface Program {
  /** Which of the material layer's sheets it is. */
  sheet: number;
  name: string;
  ops: CAMOperation[];
  doc: CADDocument;
}

export interface CutsPlayerHost {
  doc: CADDocument;
  programs: () => Program[];
  /** The one in front of the user. */
  current: () => number;
  /** Put a sheet in, as it is before the first cut. False when there is no way to show it. */
  begin: (p: Program, hm: HeightMap) => boolean;
  /** These cells of it changed. */
  cut: (sheet: number, heights: Float32Array, box: CellBox) => void;
  tool: (sheet: number, at: ToolAt | null) => void;
  /** Started, resumed or stopped. */
  changed: () => void;
  /** Show the material as it is now. The drawing over it has not changed. */
  redraw: () => void;
  requestRender: () => void;
}

export class CutsPlayer {
  /** The Simulate button. The rest comes when it plays. */
  readonly button = document.createElement("button");
  readonly row = document.createElement("div");
  private readonly pick = document.createElement("select");
  private readonly line = document.createElement("input");
  private readonly cutter = document.createElement("span");
  private readonly close = document.createElement("button");

  private program: Program | null = null;
  private play: CutPlayback | null = null;
  private laser = false;
  private frame: number | null = null;
  private last = 0;
  /** Bumped by every start and stop, so that a recording nobody waits for is dropped. */
  private run = 0;
  private building = false;

  constructor(private readonly on: CutsPlayerHost) {
    this.button.type = "button";
    this.button.className = "cuts-play";
    this.button.addEventListener("click", () => {
      this.toggle();
      this.button.blur(); // the editor's keys are off while a control has the focus
    });
    this.row.className = "cuts-player";
    this.pick.className = "cuts-pick";
    this.pick.addEventListener("change", () => {
      const [sheet, opId] = this.pick.value.split(/:(.*)/s);
      this.goTo(Number(sheet), opId);
      this.pick.blur();
    });
    this.line.type = "range";
    this.line.className = "cuts-line";
    this.line.min = "0";
    this.line.max = "1000";
    this.line.addEventListener("input", () => {
      this.pause();
      if (this.play) this.play.seek((Number(this.line.value) / 1000) * this.play.total);
      this.show();
    });
    this.line.addEventListener("pointerup", () => this.line.blur());
    this.cutter.className = "cuts-cutter";
    this.close.type = "button";
    this.close.className = "cuts-close";
    this.close.textContent = "✕";
    this.close.addEventListener("click", () => this.stop());
    this.row.append(this.pick, this.line, this.cutter, this.close);
    this.relabel();
  }

  /** The sheet that is being played, or null. */
  get sheet(): number | null {
    return this.play ? (this.program?.sheet ?? null) : null;
  }
  /** Playing, held still, or about to start. */
  get active(): boolean {
    return this.building || this.play !== null;
  }

  toggle(): void {
    if (this.building) return;
    if (!this.play) {
      void this.start(this.on.current());
    } else if (this.frame !== null) {
      this.pause();
    } else {
      if (this.play.ended) this.play.seek(0);
      this.run_();
      this.on.changed();
    }
  }

  /** Leave it, with the finished part showing. */
  stop(): void {
    const { play, sheet } = this;
    if (play && sheet !== null) {
      play.seek(play.total);
      const box = play.takeChanged();
      if (box) this.on.cut(sheet, play.heights, box);
    }
    this.drop();
  }

  /** Leave it as it is: what it was showing is gone or no longer true. */
  drop(): void {
    this.run++;
    this.pause();
    if (!this.active) return;
    const sheet = this.program?.sheet ?? 0;
    this.building = false;
    this.play = null;
    this.program = null;
    this.on.tool(sheet, null);
    this.relabel();
    this.on.changed();
    this.on.requestRender();
  }

  private async start(sheet: number, opId?: string): Promise<void> {
    this.stop();
    const program = this.on.programs().find((p) => p.sheet === sheet);
    if (!program || program.ops.length === 0) {
      toast(t("cuts.nothingToPlay"));
      return;
    }
    const run = ++this.run;
    this.building = true;
    this.relabel();
    this.on.changed();
    busyOn(t("cuts.building"));
    try {
      const rec = await recordCutsInWorker(program.doc, program.ops).catch(() => record(program));
      if (run !== this.run) return;
      if (rec.specs.length === 0) {
        toast(t("cuts.nothingToPlay"));
        this.drop();
        return;
      }
      this.play = new CutPlayback(rec);
      this.laser = rec.hm.laser ?? false;
      this.program = program;
      this.building = false;
      if (!this.on.begin(program, { ...rec.hm, data: this.play.heights.slice() })) {
        this.drop();
        return;
      }
      this.fillPick();
      if (opId) this.seekTo(opId);
      this.run_();
    } catch {
      if (run !== this.run) return;
      toast(t("cuts.buildFailed"));
      this.drop();
    } finally {
      busyOff();
    }
  }

  private run_(): void {
    this.last = performance.now();
    const step = (now: number) => {
      if (!this.play) return;
      this.play.advance(Math.min(LONGEST_FRAME_MS, Math.max(0, now - this.last)));
      this.last = now;
      this.frame = this.play.ended ? null : requestAnimationFrame(step);
      this.show();
    };
    this.frame = requestAnimationFrame(step);
    this.show();
  }

  private pause(): void {
    if (this.frame !== null) cancelAnimationFrame(this.frame);
    this.frame = null;
    this.relabel();
  }

  private goTo(sheet: number, opId: string): void {
    if (sheet !== this.sheet) {
      void this.start(sheet, opId);
      return;
    }
    this.seekTo(opId);
    this.show();
  }

  private seekTo(opId: string): void {
    this.play?.seek(this.play.toolpaths.find((p) => p.opId === opId)?.at ?? 0);
  }

  /** Bring the picture and the row to where the playing is. */
  private show(): void {
    const { play, sheet } = this;
    if (!play || sheet === null) return;
    const box = play.takeChanged();
    if (box) this.on.cut(sheet, play.heights, box);
    const at = play.tool;
    this.on.tool(sheet, at);
    this.line.value = String(Math.round((play.time / play.total) * 1000));
    const value = `${sheet}:${play.opId}`;
    // Not while the user has the list: Firefox passes every write to the open menu, and
    // sixty a second leave it no time to take the choice.
    if (!isOpen(this.pick) && this.pick.value !== value) this.pick.value = value;
    const cutter = at ? this.cutterName(at) : "";
    if (this.cutter.textContent !== cutter) this.cutter.textContent = cutter;
    this.labelButton();
    this.on.redraw();
  }

  private cutterName({ tool }: ToolAt): string {
    if (this.laser) return t("cuts.laser");
    const size = `⌀${formatSizes([tool.diameter], this.on.doc.displayUnit)}`;
    const angle =
      tool.toolType === "v-bit"
        ? ` ${tool.vAngle ?? 60}°`
        : tool.toolType === "drill"
          ? ` ${tool.tipAngle ?? 118}°`
          : "";
    return `${size} ${getToolTypeLabel(tool.toolType ?? "end-mill")}${angle}`;
  }

  /** Every toolpath that can be gone to, by program. */
  private fillPick(): void {
    const programs = this.on.programs();
    const cutting = new Set(this.play?.toolpaths.map((p) => p.opId));
    const lists = programs.map((p) => {
      const rows = p.ops
        // Of the others it is not known yet which of theirs cut anything.
        .filter((op) => p.sheet !== this.sheet || cutting.has(op.id))
        .map((op) => new Option(op.name, `${p.sheet}:${op.id}`));
      if (programs.length === 1) return rows;
      const group = document.createElement("optgroup");
      group.label = p.name;
      group.append(...rows);
      return [group];
    });
    this.pick.replaceChildren(...lists.flat());
  }

  /** What the button does now, and whether there is a row. Called for every frame that is played. */
  private labelButton(): void {
    const [icon, word] = this.building
      ? [ICONS.play, t("cuts.play")]
      : this.frame !== null
        ? [ICONS.pause, t("cuts.pause")]
        : [ICONS.play, t(this.play && !this.play.ended ? "cuts.resume" : "cuts.play")];
    if (this.button.dataset.word !== word) {
      this.button.dataset.word = word;
      this.button.innerHTML = icon;
      this.button.append(word);
    }
    this.button.disabled = this.building;
    this.row.hidden = !this.play;
  }

  relabel(): void {
    this.labelButton();
    this.button.title = t("cuts.playTip");
    this.pick.title = t("cuts.pickTip");
    this.pick.setAttribute("aria-label", t("cuts.pickTip"));
    this.line.title = t("cuts.lineTip");
    this.line.setAttribute("aria-label", t("cuts.lineTip"));
    this.close.title = t("cuts.stopTip");
    this.close.setAttribute("aria-label", t("cuts.stopTip"));
  }
}

/** Whether the list is dropped down. A browser that cannot tell: while it has the focus. */
function isOpen(list: HTMLSelectElement): boolean {
  if (document.activeElement !== list) return false;
  return !CSS.supports("selector(:open)") || list.matches(":open");
}

/** Without the worker: the same, here. */
function record({ doc, ops }: Program): RasterTimeline {
  const specs: RasterEventSpec[] = [];
  return { hm: rasterizeStock(ops, doc, specs), specs };
}
