/**
 * Per-op run-time cache for the toolpaths list.
 *
 * Estimates are LAZY and generated once: the list renders a "⏱ …" placeholder
 * and never generates G-code in the background. A time is recorded only when a
 * toolpath has actually been generated (see {@link setCachedById}, fed by the
 * single-op export path), and it is cached by op + machine/stock context so it
 * survives list re-renders until that op actually changes.
 */

import { formatDuration } from "../../cam/timeEstimate";
import type { CAMOperation } from "../../cam/types";
import type { CADDocument } from "../../model/document";

export class OpEstimateManager {
  private opTimeCache = new Map<string, number>();
  private opEstEls = new Map<string, HTMLElement>();

  constructor(private doc: CADDocument) {}

  public registerElement(opId: string, el: HTMLElement): void {
    this.opEstEls.set(opId, el);
  }

  public clearElements(): void {
    this.opEstEls.clear();
  }

  public getCached(op: CAMOperation): number | undefined {
    return this.opTimeCache.get(this.opTimeKey(op));
  }

  /**
   * Cache identity: the op plus the document context that changes its posted
   * motion (stock thickness drives depth passes; machine kind picks the
   * generator). Origin only shifts coordinates, not lengths, so it's omitted.
   */
  public opTimeKey(op: CAMOperation): string {
    return `${this.doc.machineKind}|${this.doc.stockThickness}|${JSON.stringify(op)}`;
  }

  /**
   * Record a generated toolpath's measured run time and update its live card.
   * Called from the export path after a single op is generated, so a time
   * appears only once the toolpath exists — never as a background re-estimate
   * on every document change.
   */
  public setCachedById(opId: string, seconds: number): void {
    const op = this.doc.operations.find((o) => o.id === opId);
    if (!op) return;
    this.opTimeCache.set(this.opTimeKey(op), seconds);
    const el = this.opEstEls.get(opId);
    if (el) el.textContent = `⏱ ~${formatDuration(seconds)}`;
  }
}
