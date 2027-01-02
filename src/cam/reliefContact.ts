/**
 * How deep the finishing bit may go at each point of a relief.
 *
 * {@link toolContactField} answers that for any sampled field, and it takes each
 * sample for a flat-topped block one sample wide: the bit keeps clear of the block's
 * near edge. Beside a wall that is right, because the wall may stand anywhere in the
 * block. On a slope it is not. The ground falls away toward the near edge, the block
 * does not, and the bit rides half a sample's worth of climb too high. With a sample
 * per row, 0.6 mm apart, that was 0.3 mm of wood left on a 45° slope, where the ridge
 * between two rows of a ⌀3 ball is 0.09.
 *
 * So the finish works it out from a surface of its own:
 *
 * - **sampled finer than the rows** where the rows are far apart. The program gets no
 *   rows and no points from it, only better heights at the ones it has.
 * - **with the walls marked.** A wall is where the picture itself jumps, pixel to
 *   pixel, further than a slope would. There the bit keeps clear of a sample's near
 *   edge. Everywhere else a sample is a point on a slope.
 * - **with the moves checked.** Between two dots the bit goes in a straight line, and
 *   beside a wall a straight line down cuts the corner.
 * - **on the high side.** What the picture's own rounding may have taken off a slope is
 *   allowed for, so what is uncertain is left standing and not cut away.
 *
 * Roughing stays on {@link toolContactField}. It leaves an allowance and its cells are
 * millimetres wide, so it has reason to stay clear and nothing to gain.
 *
 * `reliefImage` (the program), `rasRelief` (the 3-D preview) and the tool load check
 * all ask here, so they cannot disagree about where the bit goes.
 */
import { isHalftone, reliefSpacing } from "./halftone";
import {
  levelCurve,
  rasterField,
  type RasterField,
  type RasterFieldParams,
  type RasterGrid,
} from "./rasterEngrave";
import type { ReliefEncoding } from "./reliefEncoding";
import { boxMinimum, toolProfile, toolTipField, type ToolProfile, type ToolShape } from "./toolProfile";

/** Rows closer together than this need no finer samples of their own, mm. */
const FINE_SAMPLE_MM = 0.2;
/** ...unless the bit is so small that even that is coarse, as a part of its radius. */
const FINE_SAMPLE_OF_RADIUS = 1 / 4;
/** The most samples to hold for one relief. Past it they are taken less fine. */
const MAX_SAMPLES = 16_000_000;
/** Steeper than this (52°) is too steep to go by the middle of a sample, mm per mm. */
const STEEP_SLOPE = 1.3;
/** A climb this much more than the pixels on both sides of it make is a step, mm. */
const STEP_MM = 0.03;

// What a sample of the surface is, and so which part of it the bit keeps clear of.
const SLOPE = 0; // the point in its middle
const STEEP = 1; // its near edge

/**
 * The level field the tip of a FINISHING bit follows, one level per row and dot of the
 * program. `enc.op` is the operation; `maxDepth` its depth in mm.
 */
export function reliefFinishContact(
  grid: RasterGrid,
  enc: ReliefEncoding,
  maxDepth: number,
): RasterField {
  const op = enc.op;
  const { lineInterval, dotPitch, tone } = reliefSpacing(op);
  const params = enc.field(lineInterval, dotPitch, tone);
  const field = rasterField(grid, params);
  // A halftone has no surface to keep clear of: the width of the groove is the tone.
  if (field.rows.length === 0 || !(maxDepth > 0) || isHalftone(op)) return field;

  const tip = op.toolType === "tapered-ball-nose" ? (op.tipDiameter ?? 0) : op.diameter;
  const fineEnough =
    tip > 0 ? Math.min(FINE_SAMPLE_MM, (tip / 2) * FINE_SAMPLE_OF_RADIUS) : FINE_SAMPLE_MM;
  let splitX = oddSplit(field.colPitch, fineEnough);
  let splitY = oddSplit(field.rowPitch, fineEnough);
  const dots = field.cols * field.rows.length;
  while (dots * splitX * splitY > MAX_SAMPLES && splitX * splitY > 1) {
    if (splitX >= splitY) splitX -= 2;
    else splitY -= 2;
  }
  const surface = sampleSurface(
    grid,
    params,
    field.cols * splitX,
    field.rows.length * splitY,
    maxDepth,
  );
  return lowestTip(field, surface, splitX, splitY, op, maxDepth);
}

/** Into how many samples to split a step of the program. Odd, so one lands on the dot. */
function oddSplit(pitch: number, fineEnough: number): number {
  const n = Math.ceil(pitch / fineEnough - 1e-9);
  return n <= 1 ? 1 : n % 2 === 1 ? n : n + 1;
}

/** The surface to carve, in the program's own order: bottom row first. */
interface Surface {
  cols: number;
  rows: number;
  /** 0 = the top of the stock, 1 = full depth. Not rounded to any step. */
  level: Float32Array;
  /** {@link SLOPE} or {@link STEEP} per sample. */
  kind: Uint8Array;
}

/** Sample the picture on `cols` × `rows` cells over its whole size. */
function sampleSurface(
  grid: RasterGrid,
  params: RasterFieldParams,
  cols: number,
  rows: number,
  maxDepth: number,
): Surface {
  const { width: w, height: h, data } = grid;
  const levelFor = levelCurve(params);
  const level = new Float32Array(cols * rows);
  const kind = findWalls(grid, params, cols, rows, maxDepth, levelFor);

  // Averaged over exactly the cell, part pixels included, or over one pixel's width
  // where the cells are finer than that, which is a straight line from pixel to pixel.
  // `resampleGrid` gives every pixel to one cell whole. That shifts a cell by up to
  // half a pixel, and on a slope half a pixel is height.
  const across = boxSpans(w, cols);
  const down = boxSpans(h, rows);
  const squeezed = new Map<number, Float64Array>();
  const squeeze = (y: number): Float64Array => {
    const known = squeezed.get(y);
    if (known) return known;
    const out = new Float64Array(cols);
    const base = y * w;
    for (let i = 0; i < cols; i++) {
      let sum = 0;
      let p = base + across.first[i];
      for (let k = across.start[i]; k < across.start[i + 1]; k++) sum += across.part[k] * data[p++];
      out[i] = sum;
    }
    squeezed.set(y, out);
    return out;
  };

  const upsampled = cols > w || rows > h;
  const line = new Float64Array(cols);
  for (let j = 0; j < rows; j++) {
    let y = down.first[j];
    for (const old of squeezed.keys()) if (old < y) squeezed.delete(old);
    line.fill(0);
    for (let k = down.start[j]; k < down.start[j + 1]; k++) {
      const row = squeeze(y++);
      const part = down.part[k];
      for (let i = 0; i < cols; i++) line[i] += part * row[i];
    }
    // Row 0 of the picture is its top; the program counts from the bottom.
    const base = (params.flipY ? j : rows - 1 - j) * cols;
    const pixelRow = Math.min(h - 1, Math.floor(((j + 0.5) * h) / rows)) * w;
    for (let i = 0; i < cols; i++) {
      const at = base + (params.flipX ? cols - 1 - i : i);
      // A wall is not a line from pixel to pixel. Keep the pixel it is in.
      const v =
        upsampled && kind[at]
          ? data[pixelRow + Math.min(w - 1, Math.floor(((i + 0.5) * w) / cols))]
          : line[i];
      level[at] = levelFor(v);
    }
  }
  return { cols, rows, level, kind };
}

/** Which source pixels make up each output cell, and how much of it each one is. */
interface Spans {
  first: Int32Array;
  /** Where each cell's run of parts begins; cell `i` has `start[i]..start[i + 1]`. */
  start: Int32Array;
  part: number[];
}

function boxSpans(from: number, to: number): Spans {
  const scale = from / to;
  const half = Math.max(1, scale) / 2;
  const first = new Int32Array(to);
  const start = new Int32Array(to + 1);
  const part: number[] = [];
  for (let i = 0; i < to; i++) {
    const mid = (i + 0.5) * scale;
    const lo = Math.max(0, mid - half);
    const hi = Math.min(from, mid + half);
    let p = Math.floor(lo);
    // A sliver of a pixel that is only rounding would cost reading a whole extra row.
    if (p + 1 - lo < 1e-6) p++;
    first[i] = p;
    for (; p < from && hi - p > 1e-6; p++)
      part.push((Math.min(hi, p + 1) - Math.max(lo, p)) / (hi - lo));
    start[i + 1] = part.length;
  }
  return { first, start, part };
}

/** Which samples are on steep ground, at a wall or at a step. */
function findWalls(
  grid: RasterGrid,
  params: RasterFieldParams,
  cols: number,
  rows: number,
  maxDepth: number,
  levelFor: (gray: number) => number,
): Uint8Array {
  const { width: w, height: h, data } = grid;
  const ofByte = Float64Array.from({ length: 256 }, (_, b) => levelFor(b / 255));
  // The climb from one pixel to the next, in levels, on a slope of 1.
  const evenX = params.widthMM / w / maxDepth;
  const evenY = params.heightMM / h / maxDepth;
  // A picture has 255 steps of height, and on a deep carve one of them is taller than a
  // slope climbs in a pixel. So one step between two pixels may be all rounding, and is
  // left out of the reckoning. Not the step off the blank background: that one is real.
  const kindOf = (a: number, b: number, even: number): number => {
    const la = ofByte[a];
    const lb = ofByte[b];
    let climb = Math.abs(la - lb);
    if (climb <= STEEP_SLOPE * even) return SLOPE;
    if (la !== 0 && lb !== 0) climb -= climb / Math.abs(a - b);
    return climb > STEEP_SLOPE * even ? STEEP : SLOPE;
  };
  // Worked out once for every pair of bytes: a picture has millions of pairs of pixels.
  const pairs = (even: number): Uint8Array =>
    Uint8Array.from({ length: 65536 }, (_, ab) => kindOf(ab >> 8, ab & 255, even));
  const pairX = pairs(evenX);
  const pairY = evenY === evenX ? pairX : pairs(evenY);
  const byte = new Uint8Array(w * h);
  for (let at = 0; at < byte.length; at++)
    byte[at] = Math.round(255 * Math.min(1, Math.max(0, data[at])));

  // A low step climbs no faster than a slope does. What gives it away is that the ground
  // before it and after it does not climb along.
  const levels = Float32Array.from(byte, (b) => ofByte[b]);
  const stepOff = (at: number, by: number, first: boolean, last: boolean): boolean => {
    const climb = levels[at + by] - levels[at];
    if (Math.abs(climb) * maxDepth <= STEP_MM || Math.abs(byte[at + by] - byte[at]) < 3) return false;
    const before = first ? 0 : levels[at] - levels[at - by];
    const after = last ? 0 : levels[at + 2 * by] - levels[at + by];
    const along = climb > 0 ? Math.max(0, before, after) : Math.max(0, -before, -after);
    return Math.abs(climb) > 2 * along && (Math.abs(climb) - along) * maxDepth > STEP_MM;
  };

  const found = new Uint8Array(cols * rows);
  // Every sample from the middle of one pixel to the middle of the next, and one more
  // all round: the wall is somewhere in there, and the sample beside it faces it.
  const mark = (x0: number, x1: number, y0: number, y1: number): void => {
    const c0 = Math.max(0, Math.floor((x0 * cols) / w) - 1);
    const c1 = Math.min(cols - 1, Math.ceil((x1 * cols) / w));
    const r0 = Math.max(0, Math.floor((y0 * rows) / h) - 1);
    const r1 = Math.min(rows - 1, Math.ceil((y1 * rows) / h));
    for (let j = r0; j <= r1; j++) {
      const base = (params.flipY ? j : rows - 1 - j) * cols;
      const from = base + (params.flipX ? cols - 1 - c1 : c0);
      for (let at = from; at <= from + c1 - c0; at++) found[at] = STEEP;
    }
  };
  for (let y = 0; y < h; y++) {
    const at = y * w;
    for (let x = 0; x < w; x++) {
      const here = byte[at + x] << 8;
      let right = x + 1 < w ? pairX[here | byte[at + x + 1]] : SLOPE;
      if (x + 1 < w && right === SLOPE && stepOff(at + x, 1, x === 0, x + 2 >= w)) right = STEEP;
      if (right !== SLOPE) mark(x + 0.5, x + 1.5, y, y + 1);
      let below = y + 1 < h ? pairY[here | byte[at + w + x]] : SLOPE;
      if (y + 1 < h && below === SLOPE && stepOff(at + x, w, y === 0, y + 2 >= h)) below = STEEP;
      if (below !== SLOPE) mark(x, x + 1, y + 0.5, y + 1.5);
    }
  }
  return found;
}

/**
 * Lower the bit at every dot until it touches, and say how deep its tip is.
 *
 * The same answer `sweep` in {@link ./toolProfile} gives, and the same first saving:
 * the shape of the bit is worked out once per offset and not per dot. But there are up
 * to ten times the samples under the bit here, so they are looked at a patch at a time,
 * nearest patch first. The highest ground in a patch says whether anything in it could
 * hold the bit up, and mostly nothing can: each dot starts from where the bit touched at
 * the dot before, which is close to where it touches here.
 */
function lowestTip(
  field: RasterField,
  surface: Surface,
  splitX: number,
  splitY: number,
  tool: ToolShape,
  maxDepth: number,
): RasterField {
  const profile = toolProfile(tool);
  const { cols, rows, level, kind } = surface;
  const px = field.colPitch / splitX;
  const py = field.rowPitch / splitY;
  const reach = profile.reach(maxDepth);
  // A patch is an odd number of dots each way, so that one is centred on the dot.
  const dotsX = patchDots(reach, field.colPitch);
  const dotsY = patchDots(reach, field.rowPitch);
  const wideX = splitX * dotsX; // in samples
  const wideY = splitY * dotsY;
  const halfX = (wideX - 1) / 2;
  const halfY = (wideY - 1) / 2;
  const acrossX = Math.floor((reach / px + 0.5 + halfX) / wideX + 1e-9);
  const acrossY = Math.floor((reach / py + 0.5 + halfY) / wideY + 1e-9);

  // What the bit's flank is worth at each offset, in levels, one table per kind.
  const stride = acrossX * wideX + halfX + 1;
  const size = (acrossY * wideY + halfY + 1) * stride;
  const flank = new Float64Array(2 * size);
  const heightAt = (x: number, y: number): number => {
    const d = Math.hypot(Math.max(0, x), Math.max(0, y));
    return d > reach ? Infinity : profile.height(d);
  };
  for (let at = 0; at < size; at++) {
    const x = (at % stride) * px;
    const y = Math.floor(at / stride) * py;
    const edge = heightAt(x - px / 2, y - py / 2);
    const point = Math.max(edge, slopeHeight(profile, x, y, px, py));
    flank[SLOPE * size + at] = point / maxDepth;
    flank[STEEP * size + at] = edge / maxDepth;
  }

  // The patches under the bit, nearest first. `least` is what the flank is worth at the
  // corner nearest the dot, for the kind the bit keeps clearest of.
  const patches: { c: number; r: number; least: number }[] = [];
  for (let r = -acrossY; r <= acrossY; r++) {
    for (let c = -acrossX; c <= acrossX; c++) {
      const x = Math.max(0, Math.abs(c) * wideX - halfX);
      const y = Math.max(0, Math.abs(r) * wideY - halfY);
      const least = flank[STEEP * size + y * stride + x];
      if (Number.isFinite(least)) patches.push({ c: c * dotsX, r: r * dotsY, least });
    }
  }
  patches.sort((a, b) => a.least - b.least);

  // The highest ground round each dot: in the patch centred on it, and under the bit.
  const nDots = field.cols;
  const nRows = field.rows.length;
  const highest = field.rows.map((_, r) => {
    const out = new Float32Array(nDots).fill(1);
    for (let j = r * splitY; j < (r + 1) * splitY; j++)
      for (let c = 0, at = j * cols; c < nDots; c++)
        for (let i = 0; i < splitX; i++, at++) if (level[at] < out[c]) out[c] = level[at];
    return out;
  });
  const inPatch = boxMinimum(highest, nDots, nRows, (dotsX - 1) / 2, (dotsY - 1) / 2);
  const underBit = boxMinimum(
    highest,
    nDots,
    nRows,
    acrossX * dotsX + (dotsX - 1) / 2,
    acrossY * dotsY + (dotsY - 1) / 2,
  );

  // Where the bit touched last, from the middle of the dot it was at.
  let touchX = 0;
  let touchY = 0;
  /** The level of the tip at dot `c` of row `r`, or `on` samples past it along the row. */
  const tipAt = (r: number, c: number, on: number): number => {
    const fr = r * splitY + (splitY - 1) / 2;
    const fc = c * splitX + (splitX - 1) / 2 + on;
    // Between two dots, whatever is near is near one of the two.
    const next = on > 0 ? 1 : 0;
    const near = r * nDots + c;
    const ceiling = Math.min(underBit[near], underBit[near + next]);
    let best = level[fr * cols + fc];
    const tx = Math.min(cols - 1, Math.max(0, fc + touchX));
    const ty = Math.min(rows - 1, Math.max(0, fr + touchY));
    const seed = ty * cols + tx;
    const held =
      level[seed] + flank[kind[seed] * size + Math.abs(ty - fr) * stride + Math.abs(tx - fc)];
    if (held < best) best = held;
    else touchX = touchY = 0;
    for (const patch of patches) {
      if (best <= ceiling + patch.least) break; // nor can any patch further out
      // Past the edge of the picture, the nearest patch holds all there is of this one.
      const pr = Math.min(nRows - 1, Math.max(0, r + patch.r)) * nDots;
      const pc = Math.min(nDots - 1, Math.max(0, c + patch.c));
      const pn = Math.min(nDots - 1, Math.max(0, c + next + patch.c));
      if (best <= Math.min(inPatch[pr + pc], inPatch[pr + pn]) + patch.least) continue;
      const midY = fr + patch.r * splitY;
      const midX = fc + patch.c * splitX;
      const y1 = Math.min(rows - 1, midY + halfY);
      const x0 = Math.max(0, midX - halfX);
      const x1 = Math.min(cols - 1, midX + halfX);
      for (let y = Math.max(0, midY - halfY); y <= y1; y++) {
        const line = y * cols;
        const shape = Math.abs(y - fr) * stride;
        for (let x = x0; x <= x1; x++) {
          const v = level[line + x] + flank[kind[line + x] * size + shape + Math.abs(x - fc)];
          if (v < best) {
            best = v;
            touchX = x - fc;
            touchY = y - fr;
          }
        }
      }
    }
    return best;
  };

  // From dot to dot the bit moves in a straight line, and where the one is on a wall and
  // the other beside it, that line cuts the corner. So each steep move is checked at the
  // samples it passes, and its deep end raised until it clears them. But no higher than
  // the plain half-row clearance has it: clearing a tall wall altogether would take a
  // whole row of wood on each side, and a raised line would come out twice as wide.
  const plain = toolTipField(field, tool, maxDepth);
  const steepMove = (STEEP_SLOPE * field.colPitch) / maxDepth;
  const out = field.rows.map((row, r) => {
    const tips = new Float64Array(nDots);
    for (let c = 0; c < nDots; c++) tips[c] = tipAt(r, c, 0);
    for (let c = 0; c + 1 < nDots; c++) {
      if (Math.abs(tips[c + 1] - tips[c]) <= steepMove) continue;
      for (let on = 1; on < splitX; on++) {
        const may = tipAt(r, c, on);
        const part = on / splitX;
        if (tips[c] * (1 - part) + tips[c + 1] * part <= may) continue;
        const deep = tips[c] > tips[c + 1] ? c : c + 1;
        const clear =
          deep === c
            ? (may - tips[c + 1] * part) / (1 - part)
            : (may - tips[c] * (1 - part)) / part;
        tips[deep] = Math.min(tips[deep], Math.max(clear, plain.rows[r].levels[deep]));
      }
    }
    const levels = new Float32Array(nDots);
    const fr = (r * splitY + (splitY - 1) / 2) * cols;
    for (let c = 0; c < nDots; c++)
      levels[c] = onStep(tips[c], level[fr + c * splitX + (splitX - 1) / 2], field.levelStep);
    return { y: row.y, levels };
  });
  return { ...field, rows: out };
}

/** How many dots to a patch: about four patches from the middle of the bit to its rim. */
function patchDots(reach: number, pitch: number): number {
  const n = Math.floor(reach / pitch / 4);
  return n <= 1 ? 1 : n % 2 === 1 ? n : n - 1;
}

/**
 * The height of the bit over a sample that stands for a sloping patch of surface.
 *
 * The bit touches such a patch somewhere in it, not always at its middle, and the
 * middle alone would let the bit in deeper than the slope allows. This takes off the
 * most that can be, which is how far the bit's own curve bends away over half a
 * sample. Next to nothing for a fine sample, and never the wrong way.
 */
function slopeHeight(profile: ToolProfile, x: number, y: number, px: number, py: number): number {
  const d = Math.hypot(x, y);
  if (d === 0) return 0; // the sample right under the tip
  const half = Math.max(px, py) / 2;
  const h = profile.height(d);
  const outward = (profile.height(d + half) + profile.height(Math.abs(d - half))) / 2 - h;
  const around = profile.height(Math.hypot(d, half)) - h;
  const slope = h - outward - around;
  // Past the rim of the bit there is no curve to go by, and the near edge has to do.
  return Number.isFinite(slope) ? slope : 0;
}

/** One step of a picture's heights. It stores the nearest, so it is up to half of one low. */
const BYTE = 1 / 255;

/**
 * Round a level to the program's own depth steps.
 *
 * Where the ground beside the tip holds the bit up, the level is rounded to the high
 * side, and first raised by what the picture's own rounding may have taken off that
 * ground, so that neither cuts into it. A flat is as deep as the picture says, to the
 * nearest step.
 */
function onStep(best: number, own: number, step: number): number {
  const held = own - best;
  if (!(held > 0)) return Math.max(0, Math.round(best / step) * step);
  const n = Math.floor((best - Math.min(held, BYTE / 2)) / step + 1e-6);
  return n > 0 ? n * step : 0;
}
