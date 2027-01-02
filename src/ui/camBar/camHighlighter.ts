/**
 * Toolpath Canvas Highlighter.
 * Resolves closed loops and region fills to highlight the toolpaths picked in the list, in the
 * 2D canvas view.
 */
import { collectClosedLoops, type RegionLoop } from "../../cam/loops";
import { expandOpPatternTargets } from "../../cam/patternExpand";
import { opTargetEntityIds } from "../../cam/types";
import { resolveRegion } from "../../cam/regions";
import type { Vec2 } from "../../core/vec2";
import type { CADDocument } from "../../model/document";
import { opColor } from "./opColors";

export class CamHighlighter {
  /** The picked toolpaths, in the order they were picked. */
  private ids: readonly string[] = [];

  constructor(private doc: CADDocument) {}

  get currentIds(): readonly string[] {
    return this.ids;
  }

  highlightOp(id: string | null): void {
    this.highlightOps(id ? [id] : []);
  }

  highlightOps(ids: readonly string[]): void {
    this.ids = [...ids];
    const ops = this.ids.flatMap((id) => {
      const authored = this.doc.operations.find((o) => o.id === id);
      return authored ? [expandOpPatternTargets(authored, this.doc)] : [];
    });
    const highlight = new Set<string>();
    const fills: Vec2[][][] = [];
    let loops: RegionLoop[] | null = null;
    for (const op of ops) {
      if (!op.regions?.length) {
        for (const id of opTargetEntityIds(op)) highlight.add(id);
        continue;
      }
      loops ??= collectClosedLoops(this.doc.entities);
      for (const ref of op.regions) {
        const region = resolveRegion(ref, loops);
        if (!region) continue;
        for (const lid of region.loopIds) highlight.add(lid);
        fills.push([region.outer, ...region.holes]);
      }
    }
    this.doc.toolpathHighlightIds = ops.length > 0 ? highlight : null;
    this.doc.regionPickFills = ops.some((op) => op.regions?.length) ? fills : null;
    // One colour for all the shapes: a toolpath's own when one is picked, and nobody's for several.
    this.doc.toolpathHighlightColor = ops.length === 1 ? opColor(this.doc, ops[0].id) : null;

    // Which cutter path is drawn at full strength. Every op's path is on the
    // canvas already (see CamBackplotManager) — selecting one emphasises it
    // rather than summoning it, so this is a scalar and not a post: the picture
    // changes on the click, with nothing to wait for and nothing to go stale.
    this.doc.toolpathBackplotFocusId = ops.at(-1)?.id ?? null;
    this.doc.toolpathBackplotFocusMore =
      ops.length > 1 ? new Set(ops.slice(0, -1).map((o) => o.id)) : null;
    this.doc.emitViewChange();
  }
}
