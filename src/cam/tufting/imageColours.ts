/**
 * A picture → yarn colours → shapes a Tuft Fill can flood, one set per yarn.
 *
 * Pure: RGBA bytes in, label maps and rings out. The dialog
 * (ui/imageTuftDialog.ts) decodes the file and the job builder
 * (cam/tufting/imageTuftJob.ts) puts the result on a document; everything that
 * decides what gets tufted lives here, where it can be tested without a canvas.
 *
 * ## The pipeline
 *
 * 1. **Colour groups**: k-means in CIELAB, so "close" means close to the eye
 *    and not in raw RGB, where two greens a person can't tell apart can sit
 *    further apart than a green and a grey. Seeded, so the same picture always
 *    gives the same groups.
 * 2. **Label every pixel** at the decode resolution, THEN shrink the label map
 *    to the tufting grid by majority vote. Shrinking the colours first would
 *    average two neighbouring yarns into a third colour along every border:
 *    a rim of a yarn nobody asked for.
 * 3. **Clean up**: a majority filter takes off one-pixel whiskers, then any
 *    patch smaller than the smallest a gun can tuft joins the colour it shares
 *    the longest border with.
 * 4. **Trace** every colour's outlines from that one label map, with each border
 *    between two colours simplified ONCE and handed to both sides. Two colours
 *    traced and simplified apart would each cut their own corners and leave a
 *    sliver of bare cloth, or a double row, between them.
 *
 * A pixel of the tufting grid is half a row: a gun can't tuft anything
 * narrower than a couple of rows, so a finer grid only traces noise.
 */

import type { Vec2 } from "../../core/vec2";
import { signedArea } from "../offset";

/** A decoded picture: row-major RGBA bytes, row 0 = top. */
export interface RgbaImage {
  width: number;
  height: number;
  data: ArrayLike<number>;
}

/** One colour group found in a picture. */
export interface ColourGroup {
  /** The group's mean colour, `#rrggbb`. */
  hex: string;
  /** Share of the picture's pixels in this group, 0..1. */
  share: number;
  /** The see-through pixels of a PNG: never a yarn unless asked. */
  transparent: boolean;
}

/** A label map: one group index per pixel, row-major, row 0 = top. */
export interface LabelMap {
  width: number;
  height: number;
  labels: Int32Array;
}

// --- colour ---------------------------------------------------------------

/** sRGB byte → linear light. */
function lin(c: number): number {
  const v = c / 255;
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
}

/** sRGB bytes → CIELAB (D65). */
export function rgbToLab(r: number, g: number, b: number): [number, number, number] {
  const R = lin(r);
  const G = lin(g);
  const B = lin(b);
  const x = (0.4124 * R + 0.3576 * G + 0.1805 * B) / 0.95047;
  const y = 0.2126 * R + 0.7152 * G + 0.0722 * B;
  const z = (0.0193 * R + 0.1192 * G + 0.9505 * B) / 1.08883;
  const f = (t: number): number => (t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 * t + 16) / 116);
  const fx = f(x);
  const fy = f(y);
  const fz = f(z);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

const hex2 = (v: number): string => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0");
export const toHex = (r: number, g: number, b: number): string => `#${hex2(r)}${hex2(g)}${hex2(b)}`;

/** `#rrggbb` → bytes; anything else reads as mid grey. */
export function fromHex(hex: string): [number, number, number] {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return [128, 128, 128];
  const n = Number.parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** Alpha below this is a see-through pixel. */
const ALPHA_CUT = 128;

/** A small seeded generator, so the same picture always groups the same way. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Most pixels k-means looks at. Labelling still visits every pixel. */
const SAMPLE_CAP = 40000;

/**
 * Group a picture's colours into at most `k` and label every pixel with its
 * group. See-through pixels get a group of their own, marked `transparent`
 * and listed last; it doesn't count toward `k`.
 *
 * Groups come back largest first, and a group no pixel ended up in is dropped:
 * a two-colour logo asked for six colours gives two.
 */
export function groupColours(img: RgbaImage, k: number): { groups: ColourGroup[]; map: LabelMap } {
  const { width: w, height: h, data } = img;
  const n = w * h;
  const K = Math.max(1, Math.min(16, Math.floor(k)));
  const lab = new Float32Array(n * 3);
  const opaque = new Uint8Array(n);
  let opaqueCount = 0;
  for (let i = 0; i < n; i++) {
    const a = data[i * 4 + 3];
    if (a < ALPHA_CUT) continue;
    opaque[i] = 1;
    opaqueCount++;
    const [L, A, B] = rgbToLab(data[i * 4], data[i * 4 + 1], data[i * 4 + 2]);
    lab[i * 3] = L;
    lab[i * 3 + 1] = A;
    lab[i * 3 + 2] = B;
  }

  // The pixels k-means learns from: every opaque one, or an even stride
  // through them on a big picture.
  const stride = Math.max(1, Math.ceil(opaqueCount / SAMPLE_CAP));
  const sample: number[] = [];
  for (let i = 0, seen = 0; i < n; i++) {
    if (!opaque[i]) continue;
    if (seen++ % stride === 0) sample.push(i);
  }

  const centres: number[][] = [];
  if (sample.length > 0) {
    // k-means++: each new centre drawn in proportion to its distance from the
    // nearest one already chosen, so a small but distinct colour (a red eye on
    // a white rug) still gets a centre of its own.
    const rnd = mulberry32(0x7f4a7c15);
    const at = (i: number): number[] => [lab[i * 3], lab[i * 3 + 1], lab[i * 3 + 2]];
    centres.push(at(sample[Math.floor(rnd() * sample.length)]));
    const d2 = new Float64Array(sample.length).fill(Number.POSITIVE_INFINITY);
    while (centres.length < K) {
      const c = centres[centres.length - 1];
      let total = 0;
      for (let s = 0; s < sample.length; s++) {
        const i = sample[s] * 3;
        const d = (lab[i] - c[0]) ** 2 + (lab[i + 1] - c[1]) ** 2 + (lab[i + 2] - c[2]) ** 2;
        if (d < d2[s]) d2[s] = d;
        total += d2[s];
      }
      // Every pixel already sits on a centre: the picture has no more colours.
      if (total < 1e-9) break;
      let pick = rnd() * total;
      let s = 0;
      for (; s < sample.length - 1; s++) {
        pick -= d2[s];
        if (pick <= 0) break;
      }
      centres.push(at(sample[s]));
    }

    const assign = new Int32Array(sample.length);
    for (let iter = 0; iter < 30; iter++) {
      let moved = 0;
      const sum = centres.map(() => [0, 0, 0, 0]);
      for (let s = 0; s < sample.length; s++) {
        const i = sample[s] * 3;
        let best = 0;
        let bestD = Number.POSITIVE_INFINITY;
        for (let c = 0; c < centres.length; c++) {
          const ce = centres[c];
          const d = (lab[i] - ce[0]) ** 2 + (lab[i + 1] - ce[1]) ** 2 + (lab[i + 2] - ce[2]) ** 2;
          if (d < bestD) {
            bestD = d;
            best = c;
          }
        }
        if (assign[s] !== best || iter === 0) moved++;
        assign[s] = best;
        const acc = sum[best];
        acc[0] += lab[i];
        acc[1] += lab[i + 1];
        acc[2] += lab[i + 2];
        acc[3]++;
      }
      for (let c = 0; c < centres.length; c++) {
        const acc = sum[c];
        if (acc[3] > 0) centres[c] = [acc[0] / acc[3], acc[1] / acc[3], acc[2] / acc[3]];
      }
      if (moved === 0) break;
    }
  }

  // Label every pixel with its nearest centre, and take each group's colour as
  // the mean of the pixels it got, in sRGB — the colour the picture shows.
  const raw = new Int32Array(n);
  const C = centres.length;
  const rgbSum = Array.from({ length: C }, () => [0, 0, 0, 0]);
  let seeThrough = 0;
  for (let i = 0; i < n; i++) {
    if (!opaque[i]) {
      raw[i] = C;
      seeThrough++;
      continue;
    }
    const j = i * 3;
    let best = 0;
    let bestD = Number.POSITIVE_INFINITY;
    for (let c = 0; c < C; c++) {
      const ce = centres[c];
      const d = (lab[j] - ce[0]) ** 2 + (lab[j + 1] - ce[1]) ** 2 + (lab[j + 2] - ce[2]) ** 2;
      if (d < bestD) {
        bestD = d;
        best = c;
      }
    }
    raw[i] = best;
    const acc = rgbSum[best];
    acc[0] += data[i * 4];
    acc[1] += data[i * 4 + 1];
    acc[2] += data[i * 4 + 2];
    acc[3]++;
  }

  // Largest first, empties dropped, see-through last.
  const order = rgbSum
    .map((acc, c) => ({ c, count: acc[3] }))
    .filter((o) => o.count > 0)
    .sort((p, q) => q.count - p.count || p.c - q.c);
  const remap = new Int32Array(C + 1).fill(-1);
  const groups: ColourGroup[] = order.map((o, idx) => {
    remap[o.c] = idx;
    const acc = rgbSum[o.c];
    return { hex: toHex(acc[0] / acc[3], acc[1] / acc[3], acc[2] / acc[3]), share: o.count / n, transparent: false };
  });
  if (seeThrough > 0) {
    remap[C] = groups.length;
    groups.push({ hex: "#ffffff", share: seeThrough / n, transparent: true });
  }
  const labels = new Int32Array(n);
  for (let i = 0; i < n; i++) labels[i] = remap[raw[i]];
  return { groups, map: { width: w, height: h, labels } };
}

// --- grid -------------------------------------------------------------------

/**
 * Shrink a label map by majority vote: each output pixel takes the label most
 * of its source pixels carry (ties to the lower label, so it is repeatable).
 * Never enlarges: asked for more pixels than the source has, it returns the
 * source as it is.
 */
export function resampleLabels(map: LabelMap, outW: number, outH: number): LabelMap {
  const { width: sw, height: sh, labels } = map;
  if (outW >= sw && outH >= sh) return map;
  let maxLabel = 0;
  for (let i = 0; i < labels.length; i++) if (labels[i] > maxLabel) maxLabel = labels[i];
  const L = maxLabel + 1;
  const votes = new Uint32Array(outW * outH * L);
  for (let y = 0; y < sh; y++) {
    const oy = Math.min(outH - 1, Math.floor((y * outH) / sh));
    for (let x = 0; x < sw; x++) {
      const ox = Math.min(outW - 1, Math.floor((x * outW) / sw));
      votes[(oy * outW + ox) * L + labels[y * sw + x]]++;
    }
  }
  const out = new Int32Array(outW * outH);
  for (let i = 0; i < out.length; i++) {
    let best = 0;
    for (let l = 1; l < L; l++) if (votes[i * L + l] > votes[i * L + best]) best = l;
    out[i] = best;
  }
  return { width: outW, height: outH, labels: out };
}

/**
 * One pass of a 3×3 majority filter: a pixel joins the label more than half its
 * neighbourhood carries, when one does. Takes off the
 * one-pixel whiskers and rims an anti-aliased edge leaves, which have area
 * enough to survive the patch clean-up and are still too thin to tuft.
 */
export function majorityFilter(map: LabelMap): LabelMap {
  const { width: w, height: h, labels } = map;
  const out = new Int32Array(labels);
  const count = new Map<number, number>();
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      count.clear();
      let seen = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          if (xx < 0 || xx >= w) continue;
          const l = labels[yy * w + xx];
          count.set(l, (count.get(l) ?? 0) + 1);
          seen++;
        }
      }
      // More than half of what the window can see: 5 of 9 inside the picture,
      // 4 of 6 along its edge, where a whisker would otherwise always survive.
      for (const [l, c] of count) {
        if (2 * c > seen) {
          out[y * w + x] = l;
          break;
        }
      }
    }
  }
  return { width: w, height: h, labels: out };
}

/**
 * Join every patch smaller than `minPixels` (4-connected) to the colour it
 * shares the longest border with. Repeats until nothing changes, smallest
 * patches first, so a speck inside a speck lands on the colour around both.
 */
export function mergeSmallPatches(map: LabelMap, minPixels: number): LabelMap {
  const { width: w, height: h } = map;
  const labels = new Int32Array(map.labels);
  const n = w * h;
  if (minPixels <= 1) return { width: w, height: h, labels };
  const comp = new Int32Array(n);
  const stack = new Int32Array(n);
  for (let round = 0; round < 20; round++) {
    comp.fill(-1);
    const sizes: number[] = [];
    for (let i = 0; i < n; i++) {
      if (comp[i] >= 0) continue;
      const id = sizes.length;
      const lab = labels[i];
      let top = 0;
      stack[top++] = i;
      comp[i] = id;
      let size = 0;
      while (top > 0) {
        const p = stack[--top];
        size++;
        const x = p % w;
        const y = (p - x) / w;
        const nb = [x > 0 ? p - 1 : -1, x < w - 1 ? p + 1 : -1, y > 0 ? p - w : -1, y < h - 1 ? p + w : -1];
        for (const q of nb) {
          if (q >= 0 && comp[q] < 0 && labels[q] === lab) {
            comp[q] = id;
            stack[top++] = q;
          }
        }
      }
      sizes.push(size);
    }
    const small = sizes
      .map((s, id) => ({ s, id }))
      .filter((c) => c.s < minPixels)
      .sort((p, q) => p.s - q.s || p.id - q.id);
    // One patch can't be its picture's only colour and too small at once.
    if (small.length === 0 || sizes.length === 1) break;
    // Border length to each neighbouring label, and the neighbouring patches,
    // per small patch.
    const border = new Map<number, { len: Map<number, number>; comps: Set<number> }>();
    for (const c of small) border.set(c.id, { len: new Map(), comps: new Set() });
    for (let i = 0; i < n; i++) {
      const b = border.get(comp[i]);
      if (!b) continue;
      const x = i % w;
      const y = (i - x) / w;
      for (const q of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, y > 0 ? i - w : -1, y < h - 1 ? i + w : -1]) {
        if (q < 0 || comp[q] === comp[i]) continue;
        b.len.set(labels[q], (b.len.get(labels[q]) ?? 0) + 1);
        b.comps.add(comp[q]);
      }
    }
    const target = new Map<number, number>();
    for (const c of small) {
      // A patch next to one already moving this round waits for the next, so
      // two specks side by side don't swap colours and stay specks.
      const b = border.get(c.id)!;
      let blocked = false;
      for (const nb of b.comps) if (target.has(nb)) blocked = true;
      if (blocked) continue;
      let best = -1;
      let bestLen = -1;
      for (const [l, len] of b.len) if (len > bestLen || (len === bestLen && l < best)) [best, bestLen] = [l, len];
      if (best >= 0) target.set(c.id, best);
    }
    if (target.size === 0) break;
    for (let i = 0; i < n; i++) {
      const t = target.get(comp[i]);
      if (t !== undefined) labels[i] = t;
    }
  }
  return { width: w, height: h, labels };
}

/**
 * Break every diagonal-only contact: two pixels of one colour touching at a
 * corner with other colours on the other diagonal. Traced, such a corner is a
 * point two outlines of the same colour share, which a fill reads as either
 * one shape pinched or two — and which one depends on where a ring happens to
 * start. Moving one pixel to a neighbour's colour makes every outline of a
 * colour stand clear of every other.
 */
export function removeDiagonalTouches(map: LabelMap): LabelMap {
  const { width: w, height: h } = map;
  const labels = new Int32Array(map.labels);
  for (let pass = 0; pass < 50; pass++) {
    let changed = 0;
    for (let y = 0; y + 1 < h; y++) {
      for (let x = 0; x + 1 < w; x++) {
        const i = y * w + x;
        const a = labels[i];
        const b = labels[i + 1];
        const c = labels[i + w];
        const d = labels[i + w + 1];
        if (a === d && a !== b && a !== c) {
          labels[i + w + 1] = b;
          changed++;
        } else if (b === c && b !== a && b !== d) {
          labels[i + w] = d;
          changed++;
        }
      }
    }
    if (changed === 0) return { width: w, height: h, labels };
  }
  throw new Error("removeDiagonalTouches did not settle");
}

/** Every step from a decoded picture's labels to the grid that gets traced. */
export function tuftGrid(
  map: LabelMap,
  gridW: number,
  gridH: number,
  minPatchPixels: number,
): LabelMap {
  let g = resampleLabels(map, gridW, gridH);
  g = majorityFilter(g);
  g = mergeSmallPatches(g, minPatchPixels);
  return removeDiagonalTouches(g);
}

// --- tracing ------------------------------------------------------------------

/**
 * Every colour's outlines, in grid pixels (x right, y DOWN, pixel corners at
 * whole numbers). Outer outlines and holes both come back; a fill tells them
 * apart by which contains which.
 *
 * `tol` is the simplification tolerance in pixels. Each border between two
 * colours is simplified ONCE and handed to both sides, so neighbouring colours
 * meet along exactly the same points: no bare sliver, no double row.
 *
 * Expects a map with no diagonal-only contacts ({@link removeDiagonalTouches}),
 * and throws on one rather than trace an outline that pinches.
 */
export function traceLabelRings(map: LabelMap, tol: number): Map<number, Vec2[][]> {
  const { width: w, height: h, labels } = map;
  const VW = w + 1;
  const at = (x: number, y: number): number =>
    x < 0 || y < 0 || x >= w || y >= h ? -1 : labels[y * w + x];
  const pt = (v: number): Vec2 => ({ x: v % VW, y: Math.floor(v / VW) });
  // A junction: three or more colours meet at the corner (outside the picture
  // counts as one). Every chain between two junctions is a border with exactly
  // one colour on each side.
  const isJunction = (v: number): boolean => {
    const { x, y } = pt(v);
    return new Set([at(x - 1, y - 1), at(x, y - 1), at(x - 1, y), at(x, y)]).size >= 3;
  };

  // Each colour's boundary as directed edges, the colour on the right as the
  // grid is drawn (y down): next.get(label).get(corner) = the following corner.
  const next = new Map<number, Map<number, number>>();
  const edge = (l: number, from: number, to: number): void => {
    let m = next.get(l);
    if (!m) {
      m = new Map();
      next.set(l, m);
    }
    if (m.has(from)) throw new Error("traceLabelRings: two outlines of one colour share a corner");
    m.set(from, to);
  };
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const l = labels[y * w + x];
      const tl = y * VW + x;
      const tr = tl + 1;
      const bl = tl + VW;
      const br = bl + 1;
      if (at(x, y - 1) !== l) edge(l, tl, tr);
      if (at(x + 1, y) !== l) edge(l, tr, br);
      if (at(x, y + 1) !== l) edge(l, br, bl);
      if (at(x - 1, y) !== l) edge(l, bl, tl);
    }
  }

  /** Ramer–Douglas–Peucker over an open run of corners; both ends kept. */
  const rdp = (verts: number[]): number[] => {
    const pts = verts.map(pt);
    const keep = new Uint8Array(verts.length);
    keep[0] = 1;
    keep[verts.length - 1] = 1;
    const stack: [number, number][] = [[0, verts.length - 1]];
    while (stack.length > 0) {
      const [i0, i1] = stack.pop()!;
      const a = pts[i0];
      const b = pts[i1];
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const len = Math.hypot(dx, dy);
      let maxD = -1;
      let idx = -1;
      for (let i = i0 + 1; i < i1; i++) {
        const p = pts[i];
        const d =
          len < 1e-12 ? Math.hypot(p.x - a.x, p.y - a.y) : Math.abs(dy * (p.x - a.x) - dx * (p.y - a.y)) / len;
        if (d > maxD) {
          maxD = d;
          idx = i;
        }
      }
      if (idx >= 0 && maxD > tol) {
        keep[idx] = 1;
        stack.push([i0, idx], [idx, i1]);
      }
    }
    return verts.filter((_, i) => keep[i]);
  };

  /**
   * A closed border with no junction on it (an island inside one colour), as
   * corners starting at its lowest-numbered one: the top-left-most, a real
   * corner. Split at the corner farthest from there, so both halves pin real
   * corners at their ends.
   */
  const rdpRing = (verts: number[]): number[] => {
    const pts = verts.map(pt);
    let far = 1;
    let farD = -1;
    for (let i = 1; i < verts.length; i++) {
      const d = Math.hypot(pts[i].x - pts[0].x, pts[i].y - pts[0].y);
      if (d > farD) {
        farD = d;
        far = i;
      }
    }
    const first = rdp(verts.slice(0, far + 1));
    const second = rdp([...verts.slice(far), verts[0]]);
    return [...first, ...second.slice(1, -1)];
  };

  // Simplified borders, keyed by the border's lowest edge — the same key from
  // either side. `from` is the direction it was first walked in.
  const edgeKey = (a: number, b: number): number => (a < b ? a * 1e7 + b : b * 1e7 + a);
  const cache = new Map<number, { pts: number[]; first: number; second: number }>();

  /** A border's simplified corners, in the order the caller walks it. */
  const border = (verts: number[], closed: boolean): number[] => {
    let key = Number.POSITIVE_INFINITY;
    const m = closed ? verts.length : verts.length - 1;
    for (let i = 0; i < m; i++) key = Math.min(key, edgeKey(verts[i], verts[(i + 1) % verts.length]));
    if (closed) {
      let lo = 0;
      for (let i = 1; i < verts.length; i++) if (verts[i] < verts[lo]) lo = i;
      verts = [...verts.slice(lo), ...verts.slice(0, lo)];
    }
    const hit = cache.get(key);
    if (!hit) {
      const pts = closed ? rdpRing(verts) : rdp(verts);
      cache.set(key, { pts, first: verts[0], second: verts[1] });
      return pts;
    }
    // The second side walks the border the other way. Compared by the first
    // STEP, not the first corner: a border that starts and ends at one junction
    // starts at the same corner from both sides.
    const sameWay = hit.first === verts[0] && hit.second === verts[1];
    if (sameWay) return hit.pts;
    return closed ? [hit.pts[0], ...hit.pts.slice(1).reverse()] : [...hit.pts].reverse();
  };

  const out = new Map<number, Vec2[][]>();
  for (const [l, m] of [...next].sort((p, q) => p[0] - q[0])) {
    const rings: Vec2[][] = [];
    const seen = new Set<number>();
    for (const start of m.keys()) {
      if (seen.has(start)) continue;
      const loop: number[] = [];
      for (let v = start; !seen.has(v); ) {
        seen.add(v);
        loop.push(v);
        const nx = m.get(v);
        if (nx === undefined) throw new Error("traceLabelRings: an outline does not close");
        v = nx;
      }
      const js: number[] = [];
      for (let i = 0; i < loop.length; i++) if (isJunction(loop[i])) js.push(i);
      let corners: number[];
      if (js.length === 0) {
        corners = border(loop, true);
      } else {
        corners = [];
        for (let j = 0; j < js.length; j++) {
          const chain: number[] = [];
          for (let i = js[j]; ; i = (i + 1) % loop.length) {
            chain.push(loop[i]);
            if (chain.length > 1 && i === js[(j + 1) % js.length]) break;
          }
          corners.push(...border(chain, false).slice(0, -1));
        }
      }
      if (corners.length < 3) continue;
      const ring = corners.map(pt);
      if (Math.abs(signedArea(ring)) < 1e-9) continue;
      rings.push(ring);
    }
    if (rings.length > 0) out.set(l, rings);
  }
  return out;
}
