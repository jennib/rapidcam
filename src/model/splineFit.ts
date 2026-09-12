/**
 * Fit a smooth curve THROUGH a row of points — the maths behind the Spline
 * tool (#262).
 *
 * The Pen tool shapes a curve with handles you drag. This is the other kind:
 * you give it the points the curve must pass through, and the bend between them
 * is computed. That is what someone with measured coordinates needs — points
 * off a real part, a table of offsets from a plan — where "nudge the handles
 * until it looks right" is not an answer.
 *
 * ## Which curve
 *
 * A **natural cubic spline**, with chord-length spacing. Two properties define
 * it, and both are what the tests below assert rather than any hand-computed
 * number:
 *
 *  1. it passes through every given point, exactly;
 *  2. its curvature is continuous across each point (C2) — no visible kink, and
 *     no sudden change in how hard it is bending.
 *
 * Natural means the two ends relax straight: zero curvature there, because
 * nothing outside the data is telling them to bend.
 *
 * Chosen to match AutoCAD's and Fusion's fit-point splines, and because it is
 * what the physical tool did — a bent wooden batten settles into the shape that
 * minimises its bending energy, and this is the standard approximation of it.
 * That is not a coincidence of naming; it is the same problem.
 *
 * **It is global, on purpose.** Move one point and the whole curve shifts a
 * little, because C2 couples every segment to its neighbours all the way along.
 * That is inherent to a real spline and it is what a CAD user expects.
 * Catmull-Rom would be local and cheaper, at the cost of looking less fair and
 * of not being what anyone else calls a spline.
 *
 * ## How it reaches the rest of the app
 *
 * The output is one TANGENT per point. The caller turns those into the handles
 * a Bezier chain already stores:
 *
 *   outH[i] = P[i] + (h[i]   / 3) * D[i]
 *   inH[i]  = P[i] - (h[i-1] / 3) * D[i]
 *
 * where `h` is the chord length of each span. Note the two handles share a
 * direction but NOT a length when the spans differ — which is exactly the
 * "smooth" node the model already has (collinear through the knot, independent
 * lengths). Nothing new had to be invented to hold the result.
 */

import type { Vec2 } from "../core/vec2";

/** Below this a span has no length and its direction is meaningless. */
const MIN_SPAN = 1e-9;

/**
 * Solve a tridiagonal system in place — the Thomas algorithm.
 *
 * `a` is the sub-diagonal, `b` the diagonal, `c` the super-diagonal, `d` the
 * right-hand side. Returns the solution. O(n), no pivoting: the systems here
 * are diagonally dominant (the diagonal is 2*(h[i-1]+h[i]) against off-diagonals
 * summing to h[i-1]+h[i]), which is exactly the condition that makes pivoting
 * unnecessary and the solve stable.
 */
function solveTridiagonal(a: number[], b: number[], c: number[], d: number[]): number[] {
  const n = b.length;
  const cp = new Array<number>(n);
  const dp = new Array<number>(n);
  cp[0] = c[0] / b[0];
  dp[0] = d[0] / b[0];
  for (let i = 1; i < n; i++) {
    const m = b[i] - a[i] * cp[i - 1];
    cp[i] = c[i] / m;
    dp[i] = (d[i] - a[i] * dp[i - 1]) / m;
  }
  const x = new Array<number>(n);
  x[n - 1] = dp[n - 1];
  for (let i = n - 2; i >= 0; i--) x[i] = dp[i] - cp[i] * x[i + 1];
  return x;
}

/**
 * Solve a CYCLIC tridiagonal system — the same thing when the curve closes and
 * the first row is coupled to the last.
 *
 * Sherman-Morrison: the cyclic system is a tridiagonal one plus a rank-one
 * correction, so it is two ordinary tridiagonal solves and a little arithmetic.
 * `alpha` is the bottom-left corner, `beta` the top-right.
 */
function solveCyclic(
  a: number[],
  b: number[],
  c: number[],
  d: number[],
  alpha: number,
  beta: number,
): number[] {
  const n = b.length;
  // A degenerate ring is not worth the correction; fall back rather than
  // divide by something that may be zero.
  if (n < 3) return solveTridiagonal(a, b, c, d);

  const gamma = -b[0];
  const bb = b.slice();
  bb[0] = b[0] - gamma;
  bb[n - 1] = b[n - 1] - (alpha * beta) / gamma;

  const u = new Array<number>(n).fill(0);
  u[0] = gamma;
  u[n - 1] = alpha;

  const y = solveTridiagonal(a, bb, c, d);
  const q = solveTridiagonal(a, bb, c, u);

  // fact = (v·y) / (1 + v·q), with v = [1, 0, …, 0, beta/gamma]
  const vy = y[0] + (beta / gamma) * y[n - 1];
  const vq = q[0] + (beta / gamma) * q[n - 1];
  const fact = vy / (1 + vq);
  return y.map((yi, i) => yi - fact * q[i]);
}

/** Chord length of each span; `closed` adds the span from the last point back. */
function spans(points: Vec2[], closed: boolean): number[] {
  const n = points.length;
  const count = closed ? n : n - 1;
  const h: number[] = [];
  for (let i = 0; i < count; i++) {
    const a = points[i];
    const b = points[(i + 1) % n];
    // Clamped, not zeroed: two points on top of each other would otherwise put
    // a zero on the diagonal and take the whole solve to NaN. A span this small
    // is invisible anyway.
    h.push(Math.max(MIN_SPAN, Math.hypot(b.x - a.x, b.y - a.y)));
  }
  return h;
}

/**
 * Tangent at each point of the natural cubic spline through `points`.
 *
 * Returns one vector per point, in the same order. An empty or single-point
 * input yields zero tangents — there is no direction to have.
 */
export function splineTangents(points: Vec2[], closed = false): Vec2[] {
  const n = points.length;
  if (n < 2) return points.map(() => ({ x: 0, y: 0 }));

  // Two points: a straight line, and the tangent is simply the chord. The
  // general system below has no interior row to solve here.
  if (n === 2 && !closed) {
    const d = { x: points[1].x - points[0].x, y: points[1].y - points[0].y };
    const len = Math.hypot(d.x, d.y) || 1;
    const u = { x: d.x / len, y: d.y / len };
    return [u, { ...u }];
  }

  const h = spans(points, closed);
  const a = new Array<number>(n).fill(0);
  const b = new Array<number>(n).fill(0);
  const c = new Array<number>(n).fill(0);
  const dx = new Array<number>(n).fill(0);
  const dy = new Array<number>(n).fill(0);

  /** The row shared by every point that has a span on both sides. */
  const interior = (i: number, prev: number, next: number, hPrev: number, hNext: number) => {
    a[i] = hNext;
    b[i] = 2 * (hPrev + hNext);
    c[i] = hPrev;
    const rx =
      3 *
      ((hNext / hPrev) * (points[i].x - points[prev].x) +
        (hPrev / hNext) * (points[next].x - points[i].x));
    const ry =
      3 *
      ((hNext / hPrev) * (points[i].y - points[prev].y) +
        (hPrev / hNext) * (points[next].y - points[i].y));
    dx[i] = rx;
    dy[i] = ry;
  };

  let tx: number[];
  let ty: number[];

  if (closed) {
    for (let i = 0; i < n; i++) {
      const prev = (i - 1 + n) % n;
      const next = (i + 1) % n;
      interior(i, prev, next, h[prev], h[i]);
    }
    // The ring's wrap-around: row 0 reaches back to column n-1, row n-1 forward
    // to column 0. Those are the two corners Sherman-Morrison handles.
    const alpha = c[n - 1];
    const beta = a[0];
    tx = solveCyclic(a, b, c, dx, alpha, beta);
    ty = solveCyclic(a, b, c, dy, alpha, beta);
  } else {
    for (let i = 1; i < n - 1; i++) interior(i, i - 1, i + 1, h[i - 1], h[i]);
    // Natural ends: zero curvature, so the end tangent is set only by its own
    // single span. These are the two rows that make it a "natural" spline
    // rather than a clamped one.
    b[0] = 2;
    c[0] = 1;
    dx[0] = (3 * (points[1].x - points[0].x)) / h[0];
    dy[0] = (3 * (points[1].y - points[0].y)) / h[0];
    a[n - 1] = 1;
    b[n - 1] = 2;
    dx[n - 1] = (3 * (points[n - 1].x - points[n - 2].x)) / h[n - 2];
    dy[n - 1] = (3 * (points[n - 1].y - points[n - 2].y)) / h[n - 2];
    tx = solveTridiagonal(a, b, c, dx);
    ty = solveTridiagonal(a, b, c, dy);
  }

  return tx.map((x, i) => ({ x, y: ty[i] }));
}

/** One point's two handles, as absolute positions. */
export interface FittedHandles {
  inH: Vec2;
  outH: Vec2;
}

/**
 * Handle positions for a curve passing through `points`.
 *
 * A third of the way along each span, in the tangent direction — the standard
 * conversion from a cubic's derivative to its Bezier control points, and the
 * reason the two handles at a knot differ in length when its spans do.
 *
 * An end of an OPEN curve has one span; its unused handle is placed on the
 * far side using the span it does have, so it is never left on top of the knot
 * (which would read as a corner if the curve were later frozen or extended).
 */
export function fitHandles(points: Vec2[], closed = false): FittedHandles[] {
  const n = points.length;
  if (n === 0) return [];
  if (n === 1) return [{ inH: { ...points[0] }, outH: { ...points[0] } }];

  const tangents = splineTangents(points, closed);
  const h = spans(points, closed);

  return points.map((p, i) => {
    const t = tangents[i];
    const hOut = closed ? h[i] : (h[i] ?? h[n - 2]);
    const hIn = closed ? h[(i - 1 + n) % n] : (h[i - 1] ?? h[0]);
    return {
      inH: { x: p.x - (hIn / 3) * t.x, y: p.y - (hIn / 3) * t.y },
      outH: { x: p.x + (hOut / 3) * t.x, y: p.y + (hOut / 3) * t.y },
    };
  });
}
