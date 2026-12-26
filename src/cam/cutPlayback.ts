/**
 * Playing a job back: what has been cut by a given moment, and where the tool is then.
 *
 * It replays the cuts the rasterizer recorded, so the finished picture is the one shown
 * when nothing is playing. Only numbers here: cutsLayer.ts draws them and
 * ui/cutsPlayer.ts has the buttons.
 */

import type { RasterTimeline } from "./rasterWorkerClient";
import {
  materializeEvents,
  type RasterEvent,
  type RasterEventSpec,
  type RasterToolSpec,
} from "./stockRasterizer";

/** Seconds of cutting shown in one second. */
const SPEED = 10;
/** Memory for the pictures kept along the way, so that going back does not start from nothing. */
const KEEP_BYTES = 128_000_000;
const KEEP_MOST = 8;
/** More cuts than this at once, and starting from a picture that was kept is quicker. */
const FAR = 5000;

/** Cells of a height map: columns `c0` up to but not `c1`, rows `r0` up to but not `r1`. */
export interface CellBox {
  c0: number;
  r0: number;
  c1: number;
  r1: number;
}

/** Where the tool is: x and y on the drawing, and its point's height over the table, mm. */
export interface ToolAt {
  x: number;
  y: number;
  tip: number;
  tool: RasterToolSpec;
}

/**
 * When each cut is done, in seconds from the start, each at its own feed rate. A move is
 * as long as it goes across plus down, so a deep drill hole takes longer than a shallow one.
 */
export function playTimes(cuts: readonly RasterEventSpec[]): Float64Array {
  const done = new Float64Array(cuts.length);
  let t = 0;
  let tip = cuts[0]?.tip ?? 0;
  cuts.forEach((cut, i) => {
    const mm = Math.hypot(cut.x1 - cut.x0, cut.y1 - cut.y0) + Math.abs(cut.tip - tip);
    t += Math.max(mm, 1e-3) / Math.max(cut.feedrate / 60, 1e-3);
    done[i] = t;
    tip = cut.tip;
  });
  return done;
}

export class CutPlayback {
  /** How long it all takes, seconds of cutting. */
  readonly total: number;
  /** The toolpaths that cut something, in order, and when each starts. */
  readonly toolpaths: { opId: string; at: number }[];
  /** The height of each cell now, mm. */
  readonly heights: Float32Array;
  private readonly cuts: RasterEvent[];
  private readonly done: Float64Array;
  /** How many of the cuts are in `heights`. */
  private made = 0;
  private now = 0;
  private changed: CellBox | null;
  private readonly kept: { made: number; heights: Float32Array }[];
  private readonly keepEvery: number;

  constructor(private readonly rec: RasterTimeline) {
    const { hm, specs } = rec;
    this.done = playTimes(specs);
    this.total = this.done.at(-1) ?? 0;
    this.toolpaths = (hm.starts ?? [])
      .filter((s, k, all) => s.at < (all[k + 1]?.at ?? specs.length))
      .map((s) => ({ opId: s.opId, at: this.done[s.at - 1] ?? 0 }));
    this.cuts = materializeEvents(specs, {
      w: hm.gridW,
      h: hm.gridH,
      stockT: hm.stockT,
      isLaser: hm.laser ?? false,
      offX: hm.offX ?? 0,
      offY: hm.offY ?? 0,
      cellMM: hm.cellMM ?? 1,
    });
    this.heights = new Float32Array(hm.gridW * hm.gridH).fill(hm.stockT);
    this.kept = [{ made: this.cuts.length, heights: hm.data }];
    this.changed = this.all;
    const keep = Math.min(KEEP_MOST, Math.floor(KEEP_BYTES / this.heights.byteLength));
    this.keepEvery = keep > 0 ? Math.ceil(this.cuts.length / (keep + 1)) : Infinity;
  }

  private get all(): CellBox {
    return { c0: 0, r0: 0, c1: this.rec.hm.gridW, r1: this.rec.hm.gridH };
  }

  /** Seconds of cutting from the start. */
  get time(): number {
    return this.now;
  }
  get ended(): boolean {
    return this.now >= this.total;
  }

  /** Let this many real milliseconds go by. */
  advance(ms: number): void {
    this.seek(this.now + (SPEED * ms) / 1000);
  }

  /** Be at this moment, forward or back. */
  seek(time: number): void {
    this.now = Math.min(this.total, Math.max(0, time));
    // The cut being made is shown whole: they are a millimetre long.
    const want = this.now === 0 ? 0 : this.cutAt(this.now) + 1;
    const from = this.kept
      .filter((k) => k.made <= want)
      .reduce<{ made: number; heights?: Float32Array }>((a, b) => (b.made > a.made ? b : a), {
        made: 0,
      });
    if (want < this.made || from.made > this.made + FAR) {
      if (from.heights) this.heights.set(from.heights);
      else this.heights.fill(this.rec.hm.stockT);
      this.made = from.made;
      this.changed = this.all;
    }
    for (; this.made < want; this.made++) {
      if (this.made > 0 && this.made % this.keepEvery === 0) this.keep();
      const cut = this.cuts[this.made];
      cut.apply(this.heights);
      this.touch(cut);
    }
  }

  /** The first cut not finished before `time`. */
  private cutAt(time: number): number {
    let lo = 0;
    let hi = this.done.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.done[mid] < time) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  private keep(): void {
    if (this.kept.some((k) => k.made === this.made)) return;
    this.kept.push({ made: this.made, heights: this.heights.slice() });
  }

  private touch(cut: RasterEvent): void {
    const { hm } = this.rec;
    const { offX = 0, offY = 0 } = hm;
    const cells = 1 / (hm.cellMM ?? 1);
    const reach = cut.reach * cells + 2;
    const c0 = Math.max(0, Math.floor(Math.min(cut.x0, cut.x1) * cells - offX - reach));
    const r0 = Math.max(0, Math.floor(Math.min(cut.y0, cut.y1) * cells - offY - reach));
    const c1 = Math.min(hm.gridW, Math.ceil(Math.max(cut.x0, cut.x1) * cells - offX + reach));
    const r1 = Math.min(hm.gridH, Math.ceil(Math.max(cut.y0, cut.y1) * cells - offY + reach));
    if (c0 >= c1 || r0 >= r1) return;
    const b = this.changed;
    this.changed = b
      ? {
          c0: Math.min(b.c0, c0),
          r0: Math.min(b.r0, r0),
          c1: Math.max(b.c1, c1),
          r1: Math.max(b.r1, r1),
        }
      : { c0, r0, c1, r1 };
  }

  /** The cells that changed since this was last asked, or null. */
  takeChanged(): CellBox | null {
    const box = this.changed;
    this.changed = null;
    return box;
  }

  /** Where the tool is now. */
  get tool(): ToolAt | null {
    if (this.cuts.length === 0) return null;
    const i = this.cutAt(this.now);
    const cut = this.rec.specs[i];
    const from = i > 0 ? this.done[i - 1] : 0;
    const f = Math.min(1, Math.max(0, (this.now - from) / (this.done[i] - from)));
    return {
      x: cut.x0 + (cut.x1 - cut.x0) * f,
      y: cut.y0 + (cut.y1 - cut.y0) * f,
      tip: cut.tip,
      tool: cut.tool,
    };
  }

  /** The toolpath being cut now. */
  get opId(): string | null {
    let id: string | null = null;
    for (const p of this.toolpaths) if (id === null || p.at <= this.now + 1e-9) id = p.opId;
    return id;
  }
}
