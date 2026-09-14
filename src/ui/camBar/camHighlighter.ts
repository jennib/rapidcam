/**
 * Toolpath Canvas Highlighter.
 * Resolves closed loops and region fills to highlight active operations in the 2D canvas view.
 */
import type { CADDocument } from "../../model/document";
import type { Vec2 } from "../../core/vec2";
import { collectClosedLoops } from "../../cam/loops";
import { parseGcodePath } from "../../cam/gcodePath";
import { resolveRegion } from "../../cam/regions";
import type { CAMOperation } from "../../cam/types";
import { TP_PALETTE } from "./opItemBuilder";

/** Posts one operation, so the backplot can be parsed out of the real program. */
export type BackplotSource = (op: CAMOperation) => Promise<string>;

export class CamHighlighter {
  private highlightedOpId: string | null = null;
  /**
   * Bumped on every highlight change. A post is asynchronous, so an answer can
   * arrive after the user has moved to a different operation — or to none. The
   * generation captured at request time is checked against this before the
   * result is used, so a slow post for the op you just left cannot paint itself
   * over the one you are looking at now.
   */
  private backplotSeq = 0;

  constructor(
    private doc: CADDocument,
    private postOp?: BackplotSource,
  ) {}

  get currentId(): string | null {
    return this.highlightedOpId;
  }

  highlightOp(id: string | null): void {
    this.highlightedOpId = id;
    // Invalidate any post still in flight HERE, not in `loadBackplot` — what
    // makes an answer stale is the highlight changing, and that includes
    // changing to nothing. Bumping it only when a new post starts left
    // deselection uncovered: click a toolpath, click it again to clear it, and
    // the first post's answer still matched the current generation and drew a
    // cutter path with no toolpath selected.
    this.backplotSeq++;
    const opIndex = id ? this.doc.operations.findIndex((o) => o.id === id) : -1;
    const op = opIndex >= 0 ? this.doc.operations[opIndex] : null;
    this.doc.toolpathHighlightColor = op ? TP_PALETTE[opIndex % TP_PALETTE.length] : null;
    if (op?.regions?.length) {
      const loops = collectClosedLoops(this.doc.entities);
      const highlight = new Set<string>();
      const fills: Vec2[][][] = [];
      for (const ref of op.regions) {
        const region = resolveRegion(ref, loops);
        if (!region) continue;
        for (const lid of region.loopIds) highlight.add(lid);
        fills.push([region.outer, ...region.holes]);
      }
      this.doc.toolpathHighlightIds = highlight;
      this.doc.regionPickFills = fills;
    } else {
      this.doc.toolpathHighlightIds = op ? new Set(op.entityIds) : null;
      this.doc.regionPickFills = null;
    }

    // Clear the old path immediately rather than leaving the previous op's
    // cutter path on screen beside the new op's highlighted geometry — for the
    // moment the post takes, that pairing is simply a lie.
    this.doc.toolpathBackplot = null;
    this.doc.emitViewChange();
    if (op) void this.loadBackplot(op);
  }

  /**
   * Post the operation and parse its cutter path onto the canvas.
   *
   * Best-effort throughout: a failed post (no Worker in a headless test
   * environment, a generator that throws on a half-configured op) leaves the
   * geometry highlight alone, which is what the panel did before this existed.
   * A backplot is an extra, and it must never be the reason selecting a
   * toolpath appears broken.
   */
  private async loadBackplot(op: CAMOperation): Promise<void> {
    if (!this.postOp) return;
    const seq = this.backplotSeq;
    try {
      const gcode = await this.postOp(op);
      if (seq !== this.backplotSeq) return; // the highlight moved on
      const { segments } = parseGcodePath(gcode);
      this.doc.toolpathBackplot = segments.length ? segments : null;
      this.doc.emitViewChange();
    } catch {
      if (seq === this.backplotSeq) {
        this.doc.toolpathBackplot = null;
        this.doc.emitViewChange();
      }
    }
  }
}
