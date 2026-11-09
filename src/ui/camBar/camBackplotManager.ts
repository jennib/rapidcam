/**
 * Per-op cutter paths for the 2-D canvas.
 *
 * Every operation's path is drawn, all the time — not just the selected one.
 * The first version drew only the highlighted op's path and the feature was
 * unfindable: "I don't know where to look for toolpath visualization if you did
 * that." It is also not how CAM software behaves. Vectric and Fusion both show
 * the job's toolpaths together and emphasise the one you are working on, which
 * is the more useful picture anyway — the question you ask of a 2-D view is
 * usually "do these two operations overlap", and one path at a time cannot
 * answer it.
 *
 * Shaped after {@link OpEstimateManager}, because it is the same problem: an
 * expensive per-op post, wanted live while the user edits. Same debounce, same
 * one-batch-at-a-time rule, same cache identity ({@link opPathKey}), same
 * capture-the-key-before-the-round-trip guard. What differs is the frame — see
 * `publish` — and that the result is drawn rather than written into a label.
 *
 * Cost, measured over examples/ on 2026-09-14 (generate + parse, per op):
 * every example but two posts its whole job in under 55ms and under 6k path
 * points. The two that don't are clamped-toolplate (one pocket, 180k points,
 * 1.18s) and relief-medallion (92k points, 0.90s). Generating is the worker's
 * problem and lands about a second after the document opens.
 *
 * DRAWING a path that long is not free and is not hidden here. Measured in the
 * running app on clamped-toolplate at its opening zoom: 40.5ms median frame
 * with the path on the canvas against 16.6ms without — 180k line segments, of
 * which the renderer's sub-pixel filter drops none at that zoom, because 0.4mm
 * arc chords are 1.16px apart there. Every other example is thousands of
 * points, not hundreds of thousands, and costs nothing measurable. The same
 * cost was already being paid by whichever op you SELECTED; what changed is
 * that it is now always paid. If it ever needs to go, the levers are a coarser
 * filter (`BACKPLOT_MIN_STEP_SQ`, at the price of moving the drawn path by up
 * to its own line width) or per-toolpath visibility, which is what Vectric
 * gives you and RapidCAM does not have yet.
 */

import type { GCodeOptions } from "../../cam/gcode";
import type { ToolpathSegment } from "../../cam/gcodePath";
import { backplotOpsInWorker, type OpBackplotResult } from "../../cam/gcodeWorkerClient";
import { flipUsesPins, opFace } from "../../cam/flip";
import { reliefImageIds } from "../../cam/reliefOps";
import { resolveOpTool, type CAMOperation } from "../../cam/types";
import { tuftRowSpacing } from "../../cam/tuftgcode";
import { tuftFrame } from "../../cam/tufting/tuftGeometry";
import { sanitizeTuftMachine } from "../../cam/tufting/tuftMachine";
import { type BackplotLayer, type CADDocument, resolveOrigin } from "../../model/document";
import { COLORS } from "../../view/colors";
import { opColor } from "./opColors";
import { opPathKey } from "./opProgramKey";

/** The worker-shaped backplotter; injectable so the manager is unit-testable. */
type BackplotFn = (
  doc: CADDocument,
  ops: CAMOperation[],
  opts: GCodeOptions,
) => Promise<OpBackplotResult[]>;

/** One program to post: the op plus which variant (an inlay posts two). */
type PendingEntry = { op: CAMOperation; key: string; variant: string };

/** Sentinel op id for the flip registration-pin layer (not a real operation). */
const FLIP_PINS_LAYER_ID = "__flip-pins";

export class CamBackplotManager {
  private cache = new Map<string, ToolpathSegment[]>();
  /** Memoized pin layer, so `publish` returns the same reference while flip is unchanged. */
  private pinLayer: BackplotLayer | null = null;
  private pinLayerKey = "";
  private timer: number | null = null;
  private running = false;
  private again = false;
  private disposed = false;

  constructor(
    private doc: CADDocument,
    private getGcodeOpts: () => GCodeOptions,
    private backplotFn: BackplotFn = backplotOpsInWorker,
  ) {}

  /**
   * Stop the pending post and answer nothing further.
   *
   * A debounced timer outlives whatever scheduled it, and a post that lands
   * after its panel is gone is not just wasted: it reaches for a document and a
   * `window` that may no longer be there. CI found this the hard way — a unit
   * test mounted the panel, ended, and the timer fired into a torn-down
   * environment, whose `console.warn` went down an RPC channel that was already
   * closing. Every test passed and the run still failed.
   */
  public dispose(): void {
    this.disposed = true;
    if (this.timer !== null) window.clearTimeout(this.timer);
    this.timer = null;
    this.cache.clear();
    this.pinLayer = null;
    this.pinLayerKey = "";
  }

  /**
   * Bring the canvas up to date: publish whatever is already cached, then post
   * anything missing on a debounce. Called from `CamBar.renderOps`, so it runs
   * on every document change — which is exactly when an op's path can have
   * moved.
   */
  public refresh(): void {
    if (this.disposed) return;
    this.publish();
    if (this.pending().length === 0) return;
    if (this.timer !== null) window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => void this.run(), 250);
  }

  private pending(): PendingEntry[] {
    const optsJson = JSON.stringify(this.getGcodeOpts());
    const out: PendingEntry[] = [];
    for (const op of this.doc.operations) {
      if (this.doc.hiddenBackplotOpIds.has(op.id)) continue;
      // An inlay posts two programs from one op: the pocket ("female") and the
      // complemented, mirrored plug ("male"). Everything else posts one.
      const variants = op.type === "inlay" ? ["female", "male"] : [""];
      for (const variant of variants) {
        const key = opPathKey(this.doc, op, optsJson, variant);
        if (!this.cache.has(key)) out.push({ op, key, variant });
      }
    }
    return out;
  }

  /**
   * Every machine kind is drawn, rotary included. The backplot posts each op
   * through `generateGCode` — the FLAT (unrolled) program, not the wrapped
   * `generateRotaryProgram` — so a rotary job's XY walk is already in surface
   * millimetres on the unrolled canvas: exactly where the tool goes. The wrap to
   * A/B degrees happens only in `generateRotaryProgram`, which the backplot
   * never calls.
   */

  /**
   * Rebuild `doc.toolpathBackplots` from the cache, in op order.
   *
   * Only announces a change when the list actually differs. `CamBar` re-renders
   * the ops list on every document change, including the transient one this
   * emits, so an unconditional emit here is an infinite loop — a repaint that
   * schedules the repaint that schedules it.
   */
  private publish(): void {
    const optsJson = JSON.stringify(this.getGcodeOpts());
    const next: BackplotLayer[] = [];
    const liveKeys = new Set<string>();
    for (const op of this.doc.operations) {
      const hidden = this.doc.hiddenBackplotOpIds.has(op.id);
      const drill = op.type === "drill";
      const bottomFace = !!this.doc.flip && opFace(op) === "bottom";
      const relief =
        op.type === "relief-rough" ||
        (op.type === "engrave" && !this.doc.isLaser && reliefImageIds(op, this.doc).length > 0);
      const variants = op.type === "inlay" ? ["female", "male"] : [""];
      for (const variant of variants) {
        const key = opPathKey(this.doc, op, optsJson, variant);
        liveKeys.add(key);
        // A hidden op keeps its cache entry (so un-hiding is instant) but draws
        // no layer.
        if (hidden) continue;
        const segments = this.cache.get(key);
        if (!segments || segments.length === 0) continue;
        next.push({
          opId: op.id,
          color: opColor(this.doc, op.id),
          segments,
          // A tufting op has no cutter: the width it leaves is a row of yarn.
          // A knife leaves a slit with no width, and the path drawn is its
          // holder's, not the blade's — so no swath at all.
          diameter: this.doc.isTufting
            ? tuftRowSpacing(op)
            : op.type === "drag-knife"
              ? 0
              : resolveOpTool(op, this.doc.tools).diameter,
          ...(drill ? { drill: true } : {}),
          ...(variant === "male" ? { variant: "male" as const } : {}),
          ...(bottomFace ? { face: "bottom" as const } : {}),
          ...(relief ? { relief: true as const } : {}),
        });
      }
    }

    // Registration pins: a flip job with pins bores dowel holes at the end of
    // side A, but those holes are synthetic (built only at export) so no op
    // carries them. Draw them from `doc.flip.pins` — the same source pinBore
    // reads — so the canvas shows where the stock is registered. Memoized: the
    // layer must be the SAME reference across publishes, or the `same`
    // short-circuit below never fires and a flip job re-emits forever.
    if (this.doc.flip && flipUsesPins(this.doc)) {
      const flip = this.doc.flip;
      const key = `${flip.pinDiameter}|${JSON.stringify(flip.pins)}`;
      if (this.pinLayer === null || this.pinLayerKey !== key) {
        this.pinLayerKey = key;
        this.pinLayer = {
          opId: FLIP_PINS_LAYER_ID,
          color: COLORS.fixture,
          drill: true,
          diameter: flip.pinDiameter,
          segments: flip.pins.map((p) => ({
            rapid: false,
            plunge: true,
            pts: [
              { x: p.x, y: p.y },
              { x: p.x, y: p.y },
            ],
          })),
        };
      }
      next.push(this.pinLayer);
    }

    // Keep the cache the size of the document, not the size of the session. A
    // key changes whenever the op or its geometry does, so editing for an hour
    // would otherwise accumulate every intermediate path — and these are not
    // small: one measured pocket is 180k points. Undo re-posts; a leak of that
    // shape does not announce itself.
    for (const key of [...this.cache.keys()]) {
      if (!liveKeys.has(key)) this.cache.delete(key);
    }

    const prev = this.doc.toolpathBackplots;
    const same =
      prev.length === next.length &&
      prev.every(
        (p, i) =>
          p.opId === next[i].opId &&
          p.color === next[i].color &&
          p.segments === next[i].segments &&
          p.drill === next[i].drill &&
          p.diameter === next[i].diameter &&
          p.variant === next[i].variant &&
          p.face === next[i].face &&
          p.relief === next[i].relief,
      );
    if (same) return;
    this.doc.toolpathBackplots = next;
    this.doc.emitViewChange();
  }

  /**
   * Post the pending ops and file their paths.
   *
   * Best-effort: any failure leaves the canvas showing whatever it already had,
   * which is what it showed before this existed. A backplot is an extra and
   * must never be the reason the app looks broken.
   */
  private async run(): Promise<void> {
    this.timer = null;
    if (this.disposed) return;
    // One batch at a time — the worker runs its queue serially, so a second
    // concurrent request also sits in front of the user's next export.
    if (this.running) {
      this.again = true;
      return;
    }
    this.running = true;
    try {
      const pending = this.pending();
      if (pending.length === 0) return;
      // Captured BEFORE the round trip, like the estimate manager's keys and
      // for the same reason: a path measured for the op as it was is not a path
      // for whatever the op became while the worker was busy. Filed under the
      // captured key, a mid-flight edit simply leaves that op pending.
      //
      // The origin goes with them. A posted program is written about the work
      // origin, so its coordinates are the drawing's minus (ox, oy) — on a
      // centre-zeroed 200mm blank, every point is 100mm from the geometry it
      // cuts. Shifting it back here, once, is why `BackplotLayer.segments` can
      // promise canvas coordinates and the renderer can stay ignorant of CAM.
      const { ox, oy } = resolveOrigin(this.doc);
      const opts = this.getGcodeOpts();
      // A tufting program is also MIRRORED (it is stitched from the back of the
      // cloth), so its coordinates map back through the same frame that made
      // them — otherwise every path would draw on the wrong side of the frame.
      const toCanvas = this.doc.isTufting
        ? tuftFrame(this.doc, sanitizeTuftMachine(opts.tufting)).toDesign
        : (p: { x: number; y: number }) => ({ x: p.x + ox, y: p.y + oy });

      const file = async (entries: PendingEntry[], extra: GCodeOptions): Promise<void> => {
        if (entries.length === 0) return;
        const results = await this.backplotFn(
          this.doc,
          entries.map((p) => p.op),
          { ...opts, ...extra },
        );
        const keyById = new Map(entries.map((p) => [p.op.id, p.key]));
        for (const { id, segments } of results) {
          if (segments === null) continue; // that op's generator threw
          const key = keyById.get(id);
          if (key === undefined) continue;
          this.cache.set(
            key,
            segments.map((s) => ({
              rapid: s.rapid,
              ...(s.plunge ? { plunge: true } : {}),
              pts: s.pts.map(toCanvas),
            })),
          );
        }
      };

      // Two batches: the ordinary program(s), then the inlay plugs — which need
      // the emit-time inlaySide the ordinary opts do not carry.
      await file(
        pending.filter((p) => p.variant !== "male"),
        {},
      );
      await file(
        pending.filter((p) => p.variant === "male"),
        { inlaySide: "male" },
      );
      this.publish();
    } catch (err) {
      // Logged, not swallowed: the silent version made a real worker failure
      // indistinguishable from "no Worker here", and both look like a canvas
      // that simply never draws a path.
      console.warn("toolpath backplot failed", err);
    } finally {
      this.running = false;
      if (this.again && !this.disposed) {
        this.again = false;
        this.refresh();
      }
    }
  }
}
