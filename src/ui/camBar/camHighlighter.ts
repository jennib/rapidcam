/**
 * Toolpath Canvas Highlighter.
 * Resolves closed loops and region fills to highlight active operations in the 2D canvas view.
 */
import { collectClosedLoops } from "../../cam/loops";
import { expandOpPatternTargets } from "../../cam/patternExpand";
import { opTargetEntityIds } from "../../cam/types";
import { resolveRegion } from "../../cam/regions";
import type { Vec2 } from "../../core/vec2";
import type { CADDocument } from "../../model/document";
import { opColor } from "./opColors";

export class CamHighlighter {
  private highlightedOpId: string | null = null;

  constructor(private doc: CADDocument) {}

  get currentId(): string | null {
    return this.highlightedOpId;
  }

  highlightOp(id: string | null): void {
    this.highlightedOpId = id;
    const authored = id ? (this.doc.operations.find((o) => o.id === id) ?? null) : null;
    const op = authored ? expandOpPatternTargets(authored, this.doc) : null;
    this.doc.toolpathHighlightColor = op ? opColor(this.doc, op.id) : null;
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
      this.doc.toolpathHighlightIds = op ? new Set(opTargetEntityIds(op)) : null;
      this.doc.regionPickFills = null;
    }

    // Which cutter path is drawn at full strength. Every op's path is on the
    // canvas already (see CamBackplotManager) — selecting one emphasises it
    // rather than summoning it, so this is a scalar and not a post: the picture
    // changes on the click, with nothing to wait for and nothing to go stale.
    this.doc.toolpathBackplotFocusId = op ? op.id : null;
    this.doc.emitViewChange();
  }
}
