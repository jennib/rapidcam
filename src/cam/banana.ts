/**
 * A banana, for scale: as long as a real one, lying on its side on the material.
 * It is only ever something to look at. No toolpath knows about it.
 */

/** Tip to stem in a straight line, mm: about seven inches. */
export const BANANA_LENGTH = 180;
/** Across its thickest part, mm. */
export const BANANA_THICKNESS = 36;

/** Floats to a vertex: x, y, z in mm, its normal, and red, green, blue. */
export const BANANA_STRIDE = 9;

const ALONG = 56;
const AROUND = 30;
/** How far it bends from end to end. */
const BEND = (85 * Math.PI) / 180;

type V3 = [number, number, number];

/** [how far along, radius as a share of the thickest] from the tip to the end of the stem. */
const OUTLINE: [number, number][] = [
  [0, 0],
  [0.004, 0.14],
  [0.02, 0.2],
  [0.06, 0.42],
  [0.13, 0.68],
  [0.24, 0.88],
  [0.42, 1],
  [0.58, 0.98],
  [0.72, 0.84],
  [0.81, 0.58],
  [0.87, 0.34],
  [0.91, 0.26],
  [0.97, 0.25],
  [0.998, 0.29],
  [1, 0],
];

const YELLOW: V3 = [0.9, 0.63, 0.05];
const GREEN: V3 = [0.5, 0.55, 0.08];
const BROWN: V3 = [0.09, 0.045, 0.015];
/** [how far along, colour]. Linear light, as the wood's colours are. */
const SKIN: [number, V3][] = [
  [0, BROWN],
  [0.022, BROWN],
  [0.05, YELLOW],
  [0.8, YELLOW],
  [0.9, GREEN],
  [0.975, GREEN],
  [0.99, BROWN],
  [1, BROWN],
];

/** Where `t` falls in a table: the row under it, and how far it is to the next. */
function find(table: readonly (readonly [number, unknown])[], t: number): [number, number] {
  let i = 0;
  while (i < table.length - 2 && t >= table[i + 1][0]) i++;
  const [a, b] = [table[i][0], table[i + 1][0]];
  return [i, Math.min(1, Math.max(0, (t - a) / (b - a)))];
}

function radiusAt(t: number): number {
  const [i, k] = find(OUTLINE, t);
  return (OUTLINE[i][1] + (OUTLINE[i + 1][1] - OUTLINE[i][1]) * k) * (BANANA_THICKNESS / 2);
}

function skinAt(t: number, ridge: number): V3 {
  const [i, k] = find(SKIN, t);
  const [a, b] = [SKIN[i][1], SKIN[i + 1][1]];
  // The ridges that run along it are a little darker than the flats between them.
  const shade = 1 - 0.16 * ridge;
  return [0, 1, 2].map((c) => (a[c] + (b[c] - a[c]) * k) * shade) as V3;
}

/** How much of a ridge there is at `a` round the skin, 0 to 1. A banana has five. */
const ridgeAt = (a: number): number => ((1 + Math.cos(5 * a)) / 2) ** 3;

/** How thick it is between the ridges, as a share of what it is on them. */
const FLATS = 0.94;

/** A point of the skin, `t` along it and `a` round it. */
function pointAt(t: number, a: number): V3 {
  return pointIn(t, a, radiusAt(t) * (FLATS + (1 - FLATS) * ridgeAt(a)));
}

/** A point `r` from the line through its middle. */
function pointIn(t: number, a: number, r: number): V3 {
  const bow = BANANA_LENGTH / (2 * Math.sin(BEND / 2)); // the radius it is bent to
  const at = (t - 0.5) * BEND;
  const out = bow + r * Math.cos(a);
  return [
    out * Math.sin(at),
    // Hollow side away from the viewer, and centred on where it was put.
    bow * (1 + Math.cos(BEND / 2)) * 0.5 - out * Math.cos(at),
    BANANA_THICKNESS / 2 + r * Math.sin(a),
  ];
}

/** The way the skin faces at a point, from the points round it. */
function normalAt(t: number, a: number): V3 {
  const e = 0.004;
  const t0 = Math.max(0, t - e);
  const t1 = Math.min(1, t + e);
  const [p, q] = [pointAt(t0, a), pointAt(t1, a)];
  const [r, s] = [pointAt(t, a - 0.05), pointAt(t, a + 0.05)];
  const u = [q[0] - p[0], q[1] - p[1], q[2] - p[2]];
  const v = [s[0] - r[0], s[1] - r[1], s[2] - r[2]];
  const n: V3 = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
  const l = Math.hypot(...n);
  // At the very ends it comes to a point, and faces along itself.
  if (l < 1e-9) return [t < 0.5 ? -1 : 1, 0, 0];
  return [n[0] / l, n[1] / l, n[2] / l];
}

/** How far along it there is a ring of points: more at the ends, where the outline changes fastest. */
const RINGS = Array.from(
  { length: ALONG + 1 },
  (_, i) => (1 - Math.cos((Math.PI * i) / ALONG)) / 2,
);

/**
 * It as a row of balls, mm, about the point on the material it lies on. A ball looks the
 * same from everywhere, so together they are its outline from any angle.
 */
export function bananaBalls(): { x: number; y: number; z: number; r: number }[] {
  return RINGS.map((t) => {
    const [x, y, z] = pointIn(t, 0, 0);
    return { x, y, z, r: radiusAt(t) * FLATS };
  });
}

/** Its triangles, BANANA_STRIDE floats to a vertex, about the point on the material it lies on. */
export function bananaMesh(): Float32Array {
  const ring = RINGS.map((t) =>
    Array.from({ length: AROUND + 1 }, (_, j) => {
      const a = (2 * Math.PI * j) / AROUND;
      return [...pointAt(t, a), ...normalAt(t, a), ...skinAt(t, ridgeAt(a))];
    }),
  );
  const out: number[] = [];
  for (let i = 0; i < ALONG; i++)
    for (let j = 0; j < AROUND; j++) {
      const [a, b, c, d] = [ring[i][j], ring[i + 1][j], ring[i][j + 1], ring[i + 1][j + 1]];
      out.push(...a, ...b, ...c, ...c, ...b, ...d);
    }
  return new Float32Array(out);
}
