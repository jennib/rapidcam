import type { Vec2 } from "../../core/vec2";
import { flattenBezier } from "../../core/geom";
import { type CAMOperation, startDepthOf } from "../types";

export function n(v: number): string {
  return parseFloat(v.toFixed(3)).toString();
}

/**
 * Transliterate the non-ASCII glyphs our comments use (⌀ ° × — → · … ≈) to
 * ASCII. Comments are the only place they occur — motion words are ASCII by
 * construction — but many senders and editors are ASCII/ANSI-only and render
 * them as mojibake. User-supplied text (op names) is left as typed. Every
 * generator applies this to its finished program.
 */
export function toAsciiGcode(g: string): string {
  return g
    .replace(/⌀/g, "dia ")
    .replace(/°/g, "deg")
    .replace(/×/g, "x")
    .replace(/[—–]/g, "-")
    .replace(/→/g, "->")
    .replace(/·/g, "*")
    .replace(/…/g, "...")
    .replace(/≈/g, "~")
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'");
}

/** Everything an editor, a sender or a controller may take for the end of a line. */
const LINE_BREAK = /[\n\r\v\f\u0085\u2028\u2029]/;
const LINE_BREAKS = /\s*[\n\r\v\f\u0085\u2028\u2029]\s*/g;

/** Text somebody typed, on one line: each line break becomes a space. */
export function oneLine(text: string): string {
  return LINE_BREAK.test(text) ? text.replace(LINE_BREAKS, " ").trim() : text;
}

/** A toolpath's name as its program spells it, for finding its section again. */
export function nameInProgram(name: string): string {
  return toAsciiGcode(oneLine(name));
}

/**
 * Keep every comment in `lines` on its own line. A comment ends where the line
 * ends, so a line break in text it quotes (a name, the job's notes, the words of
 * a text entity) would put the rest on a line the machine runs. Every generator
 * calls this on its finished lines, so a new comment is covered without its
 * author having to think of it. A comment BEHIND a command is not: that line may
 * hold several on purpose, so text quoted there goes through {@link oneLine}.
 */
export function keepCommentsOnOneLine(lines: string[]): void {
  for (let i = 0; i < lines.length; i++) if (lines[i].startsWith(";")) lines[i] = oneLine(lines[i]);
}

/**
 * Add `more` to the end of `list`. Not `list.push(...more)`: that hands every item over as an
 * argument, and past roughly 120,000 of them the call overflows the stack. An adaptive pocket,
 * a relief or a photo is longer than that.
 */
export function addAll<T>(list: T[], more: readonly T[]): void {
  for (const m of more) list.push(m);
}

export function X(v: number, ox: number): string {
  return n(v - ox);
}
export function Y(v: number, oy: number): string {
  return n(v - oy);
}
export function Z(v: number, zOff: number): string {
  return n(v + zOff);
}

/**
 * The Z of each stepdown pass, deepest last, as absolute depths below the stock
 * top (negative).
 *
 * This is the ONE ladder. Fourteen call sites across `cam/gcode.ts`, the preview
 * in `cam/stockRasterizer.ts` and the LinuxCNC post walk it, which is what keeps
 * the picture and the program agreeing about where the tool goes — so
 * `startDepth` is applied here rather than at each emitter.
 *
 * `startDepth` raises the FIRST plane, not the last: the ladder spans the slab
 * between `startDepth` and `depth`, both measured from the stock top, and the
 * stepdown divides that slab rather than the full depth. An op starting at −3
 * and ending at −6 with a 1.5mm stepdown cuts at −4.5 and −6 — two passes, not
 * four, and none of them at −1.5 where the material is already gone.
 */
export function depthPasses(op: CAMOperation): number[] {
  const start = Math.abs(startDepthOf(op));
  const total = Math.abs(op.depth);
  // The slab this op actually removes. `startDepthOf` already refuses a start at
  // or past `depth`, so this is > 0 whenever `depth` is.
  const span = Math.max(0, total - start);
  // A zero/negative stepdown would make `span / step` non-finite and the pass
  // count Infinity — an unbounded loop that hangs the browser. Fall back to a
  // single full-depth pass, matching every other stepdown consumer.
  const step = op.stepdown > 0 ? op.stepdown : span;
  const count = step > 0 ? Math.max(1, Math.ceil(span / step)) : 1;
  const passes: number[] = [];
  for (let i = 1; i <= count; i++) {
    passes.push(-Math.min(start + i * step, total));
  }
  return passes;
}

export abstract class PostProcessor {
  abstract readonly name: string;

  /**
   * Whether `T<n> M6` asks this controller for a real tool change. False makes
   * every tool change a manual one (park + pause) whatever Machine Settings says,
   * for a firmware that would acknowledge `M6` and carry on with the old cutter.
   */
  readonly honoursToolChanger: boolean = true;

  /** Comment lines naming what this dialect changes, written into the header. */
  headerNotes(): string[] {
    return [];
  }

  /** The line that stops the program for a manual tool change. */
  manualPause(): string {
    return "M0 ; pause for manual tool change";
  }

  /** The pause written commented out, when Machine Settings turns pausing off. */
  manualPauseCommented(): string {
    return "; M0 ; uncomment to pause for manual tool change";
  }

  /** Change spindle speed while it is already running. */
  spindleSpeedChange(rpm: number): string {
    return `S${rpm} ; spindle speed change`;
  }

  /** The last line of every program. */
  programEnd(): string {
    return "M30 ; end program";
  }

  /** Emit G-code for engraving a single cubic Bezier segment. Default: flatten to G1 segments. */
  engraveBezier(
    p0: Vec2,
    p1: Vec2,
    p2: Vec2,
    p3: Vec2,
    op: CAMOperation,
    ox: number,
    oy: number,
    zOff: number,
  ): string[] {
    const pts = flattenBezier(p0, p1, p2, p3, 0.05);
    const lines: string[] = [];
    const s = pts[0];
    for (const z of depthPasses(op)) {
      lines.push(`G0 Z${Z(op.safeZ, zOff)}`);
      lines.push(`G0 X${X(s.x, ox)} Y${Y(s.y, oy)}`);
      lines.push(`G1 Z${Z(z, zOff)} F${n(op.plungeRate)}`);
      for (let i = 1; i < pts.length; i++) {
        const f = i === 1 ? ` F${n(op.feedrate)}` : "";
        lines.push(`G1 X${X(pts[i].x, ox)} Y${Y(pts[i].y, oy)}${f}`);
      }
    }
    lines.push(`G0 Z${Z(op.safeZ, zOff)}`);
    return lines;
  }
}
