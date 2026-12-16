/**
 * Put a generator's flat-cut parts back together in 3D and ask whether they
 * fit: where two parts claim the same material, and where a joint that should
 * be filled is empty.
 *
 * Why it exists: a multi-part generator can give every part exactly the size it
 * means to and still make a box that will not close. The finger box shipped that
 * way — its bottom overhung the grooves at four corners — and every dimension
 * test passed, because a corner notch changes no bounding box. "Is each part the
 * intended size" and "do the sizes fit each other" are different questions, and
 * only the second is what the user finds out on the bench.
 *
 * The model is the one a 3-axis machine makes from a sheet: a part is its
 * outline cut through the material, less through-holes, less pockets cut a
 * given depth down from the top face. That is exactly what a flat part IS, so
 * nothing here is approximated except by the sampling grid.
 *
 * Placement is a rigid move. A cut part can be turned any way, including face
 * down, but not mirrored — and a mirrored placement is the easy mistake when
 * writing an assembly by hand (it would quietly turn a left side into a right
 * one). {@link placed} refuses any frame that is not a rotation of the flat part.
 */
import type { Pt } from "../../src/generators/sketch";
import type { Sketch } from "../../src/generators/sketch";
import { CircleEntity, PolylineEntity, RectEntity } from "../../src/model/entities";

export interface V3 {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

/**
 * Where a flat part sits. A point of the part at flat (x, y), `d` mm down into
 * the material from its top (cut) face, lands at `origin + x·u + y·v + d·w`.
 */
export interface Frame {
  readonly origin: V3;
  readonly u: V3;
  readonly v: V3;
  /** Into the material, from the face the pockets were cut in. */
  readonly w: V3;
}

/** A pocket: a closed region cut `depth` mm down from the top face. */
export interface Pocket {
  readonly poly: readonly Pt[];
  readonly depth: number;
}

/** A part as it was cut from the sheet, in its own flat coordinates. */
export interface FlatPart {
  readonly name: string;
  readonly outline: readonly Pt[];
  readonly holes: readonly (readonly Pt[])[];
  readonly pockets: readonly Pocket[];
  readonly thickness: number;
}

export interface PlacedPart extends FlatPart {
  readonly frame: Frame;
}

const dot = (a: V3, b: V3) => a.x * b.x + a.y * b.y + a.z * b.z;
const cross = (a: V3, b: V3): V3 => ({
  x: a.y * b.z - a.z * b.y,
  y: a.z * b.x - a.x * b.z,
  z: a.x * b.y - a.y * b.x,
});
const sub = (a: V3, b: V3): V3 => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });

/**
 * Place a flat part. Refuses a frame whose axes are not orthonormal, or that
 * mirrors the part: (u, v, w) must be a rotation of the flat part's own (x, y,
 * into-the-material), which is left-handed (into the material is −Z when the
 * sheet lies on the bed), so its determinant must be −1.
 */
export function placed(part: FlatPart, frame: Frame): PlacedPart {
  const { u, v, w } = frame;
  const eps = 1e-9;
  for (const [name, a] of [
    ["u", u],
    ["v", v],
    ["w", w],
  ] as const) {
    if (Math.abs(dot(a, a) - 1) > eps) throw new Error(`${part.name}: ${name} is not a unit vector`);
  }
  if (Math.abs(dot(u, v)) > eps || Math.abs(dot(v, w)) > eps || Math.abs(dot(u, w)) > eps) {
    throw new Error(`${part.name}: frame axes are not perpendicular`);
  }
  const det = dot(u, cross(v, w));
  if (det > 0) {
    throw new Error(`${part.name}: this frame MIRRORS the part — no cut part can be placed so`);
  }
  return { ...part, frame };
}

/** Ray-cast point-in-polygon (even-odd). */
export function inPoly(poly: readonly Pt[], p: Pt): boolean {
  let hit = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const b = poly[j];
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) hit = !hit;
  }
  return hit;
}

/** Is the world point inside this placed part's material? */
export function solidAt(part: PlacedPart, p: V3): boolean {
  const r = sub(p, part.frame.origin);
  const d = dot(r, part.frame.w);
  if (d <= 0 || d >= part.thickness) return false;
  const q = { x: dot(r, part.frame.u), y: dot(r, part.frame.v) };
  if (!inPoly(part.outline, q)) return false;
  for (const h of part.holes) if (inPoly(h, q)) return false;
  for (const k of part.pockets) if (d < k.depth && inPoly(k.poly, q)) return false;
  return true;
}

export interface Box3 {
  readonly min: V3;
  readonly max: V3;
}

/** The world-space box a placed part can occupy (its outline's box, moved). */
export function worldBounds(part: PlacedPart): Box3 {
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  for (const p of part.outline) {
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x);
    maxY = Math.max(maxY, p.y);
  }
  const corners: V3[] = [];
  for (const x of [minX, maxX])
    for (const y of [minY, maxY])
      for (const d of [0, part.thickness]) {
        const { origin: o, u, v, w } = part.frame;
        corners.push({
          x: o.x + x * u.x + y * v.x + d * w.x,
          y: o.y + x * u.y + y * v.y + d * w.y,
          z: o.z + x * u.z + y * v.z + d * w.z,
        });
      }
  return {
    min: {
      x: Math.min(...corners.map((c) => c.x)),
      y: Math.min(...corners.map((c) => c.y)),
      z: Math.min(...corners.map((c) => c.z)),
    },
    max: {
      x: Math.max(...corners.map((c) => c.x)),
      y: Math.max(...corners.map((c) => c.y)),
      z: Math.max(...corners.map((c) => c.z)),
    },
  };
}

const inBox = (b: Box3, p: V3) =>
  p.x >= b.min.x && p.x <= b.max.x && p.y >= b.min.y && p.y <= b.max.y && p.z >= b.min.z && p.z <= b.max.z;

/** Which parts hold this point. */
export function claimedBy(parts: readonly PlacedPart[], p: V3): string[] {
  return parts.filter((q) => solidAt(q, p)).map((q) => q.name);
}

/**
 * Sample centres of a grid of `h`-mm cells over `region`. The grid is nudged
 * off round numbers so a sample never sits exactly on a part's face, where two
 * parts that merely touch would both claim it.
 */
function* samples(region: Box3, h: number): Generator<V3> {
  const nudge = h * 0.5 + h * 0.01 * Math.SQRT2;
  for (let x = region.min.x + nudge; x < region.max.x; x += h)
    for (let y = region.min.y + nudge; y < region.max.y; y += h)
      for (let z = region.min.z + nudge; z < region.max.z; z += h) yield { x, y, z };
}

export interface Clash {
  /** The two parts, in name order. */
  readonly a: string;
  readonly b: string;
  /** Approximate shared volume, mm³ (samples × h³). */
  readonly volume: number;
  /** The box the shared samples span — where to look. */
  readonly at: Box3;
}

/**
 * Every pair of parts that claim the same material, with how much and where.
 * Empty when the assembly fits. Only boxes that overlap are sampled, so a large
 * assembly costs what its joints cost, not what its volume does.
 */
export function clashes(parts: readonly PlacedPart[], h: number): Clash[] {
  const bounds = parts.map(worldBounds);
  const out: Clash[] = [];
  for (let i = 0; i < parts.length; i++)
    for (let j = i + 1; j < parts.length; j++) {
      const a = bounds[i];
      const b = bounds[j];
      const region: Box3 = {
        min: { x: Math.max(a.min.x, b.min.x), y: Math.max(a.min.y, b.min.y), z: Math.max(a.min.z, b.min.z) },
        max: { x: Math.min(a.max.x, b.max.x), y: Math.min(a.max.y, b.max.y), z: Math.min(a.max.z, b.max.z) },
      };
      if (region.min.x >= region.max.x || region.min.y >= region.max.y || region.min.z >= region.max.z) continue;
      let n = 0;
      const lo = { x: Infinity, y: Infinity, z: Infinity };
      const hi = { x: -Infinity, y: -Infinity, z: -Infinity };
      for (const p of samples(region, h)) {
        if (!solidAt(parts[i], p) || !solidAt(parts[j], p)) continue;
        n++;
        lo.x = Math.min(lo.x, p.x);
        lo.y = Math.min(lo.y, p.y);
        lo.z = Math.min(lo.z, p.z);
        hi.x = Math.max(hi.x, p.x);
        hi.y = Math.max(hi.y, p.y);
        hi.z = Math.max(hi.z, p.z);
      }
      if (n > 0) {
        const [na, nb] = [parts[i].name, parts[j].name].sort();
        out.push({ a: na, b: nb, volume: n * h ** 3, at: { min: lo, max: hi } });
      }
    }
  return out;
}

/** One line per clash, for a failure message a person can act on. */
export function describeClashes(cs: readonly Clash[]): string {
  const f = (n: number) => n.toFixed(1);
  return cs
    .map(
      (c) =>
        `${c.a} ∩ ${c.b}: ~${f(c.volume)} mm³ in x ${f(c.at.min.x)}…${f(c.at.max.x)}, ` +
        `y ${f(c.at.min.y)}…${f(c.at.max.y)}, z ${f(c.at.min.z)}…${f(c.at.max.z)}`,
    )
    .join("\n");
}

/**
 * Over `region`, how many sample cells hold no part, exactly one, or more than
 * one. A joint region the assembly should fill solid must come back all
 * `single`: `empty` is a gap, `multi` a clash.
 */
export function fill(
  parts: readonly PlacedPart[],
  region: Box3,
  h: number,
): { empty: number; single: number; multi: number; firstEmpty?: V3 } {
  const near = parts.filter((p) => {
    const b = worldBounds(p);
    return !(
      b.max.x < region.min.x ||
      b.min.x > region.max.x ||
      b.max.y < region.min.y ||
      b.min.y > region.max.y ||
      b.max.z < region.min.z ||
      b.min.z > region.max.z
    );
  });
  let empty = 0,
    single = 0,
    multi = 0;
  let firstEmpty: V3 | undefined;
  for (const p of samples(region, h)) {
    const n = near.filter((q) => inBox(worldBounds(q), p) && solidAt(q, p)).length;
    if (n === 0) {
      empty++;
      firstEmpty ??= p;
    } else if (n === 1) single++;
    else multi++;
  }
  return { empty, single, multi, firstEmpty };
}

/** A circle as a polygon, fine enough for a fit check at the sampling grid. */
function circlePoly(c: Pt, r: number, n = 96): Pt[] {
  return Array.from({ length: n }, (_, i) => ({
    x: c.x + r * Math.cos((2 * Math.PI * i) / n),
    y: c.y + r * Math.sin((2 * Math.PI * i) / n),
  }));
}

/** The closed outline of the entity a generator emitted under `key`. */
export function keyedOutline(s: Sketch, key: string): Pt[] {
  const i = s.entityKeys.indexOf(key);
  if (i < 0) throw new Error(`no entity keyed "${key}"`);
  const e = s.entities[i];
  if (e instanceof PolylineEntity) return e.points.map((p) => ({ x: p.x, y: p.y }));
  if (e instanceof CircleEntity) return circlePoly(e.center, e.radius);
  if (e instanceof RectEntity) {
    const b = e.bounds();
    return [
      { x: b.min.x, y: b.min.y },
      { x: b.max.x, y: b.min.y },
      { x: b.max.x, y: b.max.y },
      { x: b.min.x, y: b.max.y },
    ];
  }
  throw new Error(`"${key}" is a ${e.constructor.name}, not a closed outline`);
}

/** Move a flat polygon so `origin` becomes (0, 0) — from sheet layout to the part's own coordinates. */
export function local(poly: readonly Pt[], origin: Pt): Pt[] {
  return poly.map((p) => ({ x: p.x - origin.x, y: p.y - origin.y }));
}

/** The smallest x and y of a polygon. */
export function minCorner(poly: readonly Pt[]): Pt {
  return { x: Math.min(...poly.map((p) => p.x)), y: Math.min(...poly.map((p) => p.y)) };
}

export const X: V3 = { x: 1, y: 0, z: 0 };
export const Y: V3 = { x: 0, y: 1, z: 0 };
export const Z: V3 = { x: 0, y: 0, z: 1 };
export const neg = (a: V3): V3 => ({ x: -a.x, y: -a.y, z: -a.z });
export const v3 = (x: number, y: number, z: number): V3 => ({ x, y, z });
