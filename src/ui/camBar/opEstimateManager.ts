/**
 * Per-op run-time cache for the toolpaths list.
 *
 * Estimates are DEBOUNCED and GENERATED IN A WORKER: the list renders a clock-and-ellipsis
 * placeholder, then a single debounced round-trip (the G-code worker posts each
 * op's program and measures it) fills the times in. This restores live per-op
 * times without the old main-thread chunker, which generated one op per turn —
 * buying nothing when a single op is the expensive one. Measured worst block on
 * the densest legal kumiko panel: 127ms (scripts/kumiko-bench.ts). A dropped
 * frame, not a frozen tab; the worker is still the right home for it, but don't
 * carry the stronger claim around.
 *
 * Not entirely free of the main thread either, and the comment here used to
 * imply it was: every batch calls `serializeDoc` in gcodeWorkerClient, which is
 * the full save path — snapshot, embedded fonts, and base64 of every raster
 * image. On a relief document that measured 159ms (2000×2000) to 324ms
 * (3000×3000) per batch, MORE than the generation it offloads. Two things fixed
 * that: the images are left out unless a pending op's estimate actually reads
 * pixels (`estimateNeedsImagePixels`) — a relief's own estimate is analytic, see
 * cam/reliefEstimate.ts — and what does get embedded is now encoded once and
 * cached on the registry entry (core/imageManager, core/fontManager), which
 * matters far more for autosave than for this path. What remains is
 * `doc.snapshot()`, measured at 0.7ms for 1238 entities: not worth chasing.
 *
 * A time recorded by an actual single-op export still wins first via
 * {@link setCachedById}. Everything else is cached under {@link opTimeKey},
 * which is where the correctness lives — read its note before touching it.
 */

import type { GCodeOptions } from "../../cam/gcode";
import { estimateOpsInWorker, type OpEstimateResult } from "../../cam/gcodeWorkerClient";
import { expandOpPatternTargets } from "../../cam/patternExpand";
import { formatDuration } from "../../cam/timeEstimate";
import { type CAMOperation, resolveOpTool } from "../../cam/types";
import { type CADDocument, entityToSnapshot } from "../../model/document";
import { ICONS } from "../../tools/icons";

/**
 * Paint a run-time estimate into an op card's time slot: the drawn clock, then
 * the text.
 *
 * One function because three call sites set this string and they had drifted
 * into three copies of the same `⏱ ~…` template. The glyph itself went for the
 * reason test/noEmojiIcons.test.ts gives: `⏱` is U+23F1, inside the block
 * Segoe UI Emoji claims, so Windows was free to render it coloured and at the
 * emoji font's advance width — and at the 11px this row is set at there is no
 * room for the hands that distinguish a stopwatch from any other small circle.
 */
export function setEstimateLabel(el: HTMLElement, text: string): void {
  el.innerHTML = ICONS.clock;
  // Size the icon HERE, in `em`, not in a CSS rule per call site. An inline
  // <svg> with no width/height renders at the 300×150 default — the trap
  // `.tree-icon svg` in style.css already documents — and these three slots are
  // set at three different font sizes (11px card row, 11px relief child, 14px
  // export dialog). One `em` makes the clock match whatever text it sits in,
  // and makes a fourth call site correct without anyone remembering to style it.
  const svg = el.querySelector("svg");
  if (svg) {
    svg.setAttribute("width", "1em");
    svg.setAttribute("height", "1em");
  }
  el.appendChild(document.createTextNode(text));
}

/** The worker-shaped estimator; injectable so the manager is unit-testable. */
type EstimateFn = (
  doc: CADDocument,
  ops: CAMOperation[],
  opts: GCodeOptions,
) => Promise<OpEstimateResult[]>;

export class OpEstimateManager {
  private opTimeCache = new Map<string, number>();
  private opEstEls = new Map<string, HTMLElement>();
  private opEstTimer: number | null = null;
  private opEstRunning = false;
  private opEstAgain = false;

  constructor(
    private doc: CADDocument,
    private getGcodeOpts: () => GCodeOptions,
    private estimateFn: EstimateFn = estimateOpsInWorker,
  ) {}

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
   * Cache identity: everything a posted program's LENGTH is a function of.
   *
   * A miss costs one re-estimate; a false hit puts a wrong number on a card the
   * operator reads before cutting, and nothing ever corrects it — the op looks
   * unchanged forever after. So the key must name every input, and the two that
   * bit hardest are the ones the op's own JSON does NOT carry:
   *
   * - **The resolved tool.** With `toolId` set, feeds and diameter come from
   *   `doc.tools`, not from the op ({@link resolveOpTool}). Halving a bound
   *   tool's feedrate in the library took a measured op from 85.8s to 333.5s
   *   while the card still read "~1 min" — the op JSON never moved.
   * - **The geometry.** The op holds `entityIds`, not points. Scaling the
   *   rectangle a profile follows changes the cut length and nothing else, so
   *   the entities' own snapshots go in the key too.
   *
   * Origin stays out: it shifts coordinates, not lengths. Cost is dominated by
   * the geometry fingerprint — 1.67ms at the densest legal kumiko panel (1236
   * targets), microseconds on an ordinary document. Memoize per render if that
   * ever shows up in a profile; it does not today.
   */
  public opTimeKey(op: CAMOperation): string {
    const resolved = resolveOpTool(op, this.doc.tools);
    return [
      this.doc.machineKind,
      this.doc.stockThickness,
      JSON.stringify(resolved),
      this.geometryKey(op),
    ].join("|");
  }

  /**
   * Snapshots of the entities this op actually cuts — through the SAME pattern
   * expansion the generator applies ({@link expandOpPatternTargets}), because a
   * pattern's instances are never in the op's stored `entityIds`. Fingerprinting
   * the literal ids instead would miss a bolt-circle count going 6 → 12: twice
   * the holes, same key, same stale time on the card.
   */
  private geometryKey(op: CAMOperation): string {
    const wanted = new Set(expandOpPatternTargets(op, this.doc).entityIds);
    const parts: string[] = [];
    for (const e of this.doc.entities) {
      if (wanted.has(e.id)) parts.push(JSON.stringify(entityToSnapshot(e)));
    }
    return parts.join("");
  }

  /**
   * Fill in any missing per-op run-time estimates, debounced so a burst of
   * document changes coalesces into one worker round-trip.
   */
  public scheduleOpEstimates(): void {
    const pending = this.doc.operations.some(
      (op) => this.opEstEls.has(op.id) && !this.opTimeCache.has(this.opTimeKey(op)),
    );
    if (!pending) return;
    if (this.opEstTimer !== null) window.clearTimeout(this.opEstTimer);
    this.opEstTimer = window.setTimeout(() => void this.runOpEstimates(), 150);
  }

  /**
   * Generate the pending op programs in the G-code worker and record their run
   * times. Best-effort: any failure leaves the placeholders rather than
   * breaking the toolpaths list (e.g. no Worker in a headless test env).
   *
   * The keys are captured BEFORE the round-trip and the results filed under
   * those. A time measured for the op as it was when the request went out is
   * not a time for whatever the op became while the worker was busy — writing
   * it under the op's *current* key silently backdated the answer, and because
   * the entry then looked present, no re-render ever asked again. Filed under
   * the captured key instead, a mid-flight edit simply leaves the op pending
   * and the next schedule re-estimates it.
   */
  private async runOpEstimates(): Promise<void> {
    this.opEstTimer = null;
    // One batch at a time. Without this a schedule arriving mid-flight opened a
    // second concurrent request, and the worker runs its queue serially — so the
    // duplicates also sit in front of the user's next export.
    if (this.opEstRunning) {
      this.opEstAgain = true;
      return;
    }
    this.opEstRunning = true;
    try {
      const pending: { op: CAMOperation; key: string }[] = [];
      for (const op of this.doc.operations) {
        if (!this.opEstEls.has(op.id)) continue;
        const key = this.opTimeKey(op);
        if (!this.opTimeCache.has(key)) pending.push({ op, key });
      }
      if (pending.length === 0) return;
      const results = await this.estimateFn(
        this.doc,
        pending.map((p) => p.op),
        this.getGcodeOpts(),
      );
      const keyById = new Map(pending.map((p) => [p.op.id, p.key]));
      for (const { id, seconds } of results) {
        // null = that op's generator threw; leave its placeholder alone.
        if (seconds === null) continue;
        const key = keyById.get(id);
        if (key === undefined) continue;
        this.opTimeCache.set(key, seconds);
        // Only paint the card if the op still IS what was measured.
        const op = this.doc.operations.find((o) => o.id === id);
        if (!op || this.opTimeKey(op) !== key) continue;
        const el = this.opEstEls.get(id);
        if (el) setEstimateLabel(el, `~${formatDuration(seconds)}`);
      }
    } catch (err) {
      // Not fatal — the list keeps its placeholders. Logged because the silent
      // version made a real worker failure indistinguishable from "no Worker
      // here", and both look like a card that just never fills in.
      console.warn("op run-time estimate failed", err);
    } finally {
      this.opEstRunning = false;
      if (this.opEstAgain) {
        this.opEstAgain = false;
        this.scheduleOpEstimates();
      }
    }
  }

  /**
   * Record a generated toolpath's measured run time and update its live card.
   * Called from the export path after a single op is generated, so an exact
   * time appears immediately without waiting on the background worker.
   */
  public setCachedById(opId: string, seconds: number): void {
    const op = this.doc.operations.find((o) => o.id === opId);
    if (!op) return;
    this.opTimeCache.set(this.opTimeKey(op), seconds);
    const el = this.opEstEls.get(opId);
    if (el) setEstimateLabel(el, `~${formatDuration(seconds)}`);
  }
}
