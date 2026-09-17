import type { Vec2 } from "../core/vec2";

/** Squared Euclidean distance between two 2D points. */
function distSq(a: Vec2, b: Vec2): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  return dx * dx + dy * dy;
}

/** Euclidean distance between two 2D points. */
function dist(a: Vec2, b: Vec2): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/**
 * Total rapid travel distance of an open tour:
 * start -> P[tour[0]] -> P[tour[1]] -> ... -> P[tour[n-1]]
 */
export function calculateTraverseDistance(
  points: Vec2[],
  tour: number[],
  start?: Vec2,
): number {
  if (tour.length === 0) return 0;
  let total = 0;
  let cur = start ?? points[tour[0]];
  const startIndex = start ? 0 : 1;

  for (let i = startIndex; i < tour.length; i++) {
    const next = points[tour[i]];
    total += dist(cur, next);
    cur = next;
  }
  return total;
}

/**
 * Deterministic Traveling Salesperson Problem (TSP) open-tour solver.
 *
 * Given a set of target points and an optional start location (e.g. WCS origin or tool park),
 * returns an array of indices representing the sequence of points that minimizes the total
 * non-cutting rapid travel distance.
 *
 * Uses exact brute-force for N <= 3, and Greedy Nearest-Neighbor + 2-Opt local search for N >= 4.
 */
export function solveTspTour(points: Vec2[], start?: Vec2): number[] {
  const n = points.length;
  if (n === 0) return [];
  if (n === 1) return [0];

  if (n === 2) {
    if (!start) return [0, 1];
    const d0 = distSq(start, points[0]);
    const d1 = distSq(start, points[1]);
    return d0 <= d1 ? [0, 1] : [1, 0];
  }

  if (n === 3) {
    // 6 permutations: evaluate exact open path distance
    const perms = [
      [0, 1, 2],
      [0, 2, 1],
      [1, 0, 2],
      [1, 2, 0],
      [2, 0, 1],
      [2, 1, 0],
    ];
    let bestDist = Infinity;
    let bestPerm = perms[0];
    for (const p of perms) {
      const d = calculateTraverseDistance(points, p, start);
      if (d < bestDist - 1e-9) {
        bestDist = d;
        bestPerm = p;
      }
    }
    return bestPerm;
  }

  // N >= 4: Greedy Nearest-Neighbor construction
  const visited = new Uint8Array(n);
  const tour: number[] = new Array(n);
  let curPos = start;

  for (let step = 0; step < n; step++) {
    let bestIdx = -1;
    let bestD2 = Infinity;

    for (let i = 0; i < n; i++) {
      if (visited[i]) continue;
      const d2 = curPos ? distSq(curPos, points[i]) : 0;
      // Deterministic tie-breaking by index if distances are virtually identical
      if (d2 < bestD2 - 1e-9) {
        bestD2 = d2;
        bestIdx = i;
      }
    }

    tour[step] = bestIdx;
    visited[bestIdx] = 1;
    curPos = points[bestIdx];
  }

  // 2-Opt Local Search refinement to untangle crossing paths
  let improved = true;
  let iteration = 0;
  const maxIterations = n <= 100 ? 50 : 20;

  while (improved && iteration < maxIterations) {
    improved = false;
    iteration++;

    for (let i = 0; i < n - 1; i++) {
      for (let j = i + 1; j < n; j++) {
        // Evaluate the cost change of reversing segment tour[i...j]
        const pPrev = i === 0 ? start : points[tour[i - 1]];
        const pI = points[tour[i]];
        const pJ = points[tour[j]];
        const pNext = j + 1 < n ? points[tour[j + 1]] : undefined;

        let currentCost = 0;
        let newCost = 0;

        if (pPrev) {
          currentCost += dist(pPrev, pI);
          newCost += dist(pPrev, pJ);
        }
        if (pNext) {
          currentCost += dist(pJ, pNext);
          newCost += dist(pI, pNext);
        }

        // If the reversal strictly reduces open travel distance:
        if (newCost < currentCost - 1e-6) {
          // Reverse sub-array tour[i...j] in place
          let l = i;
          let r = j;
          while (l < r) {
            const tmp = tour[l];
            tour[l] = tour[r];
            tour[r] = tmp;
            l++;
            r--;
          }
          improved = true;
        }
      }
    }
  }

  return tour;
}

/**
 * Reorders a list of items to minimize total rapid transit distance
 * between their representative coordinates (e.g. start points, centroids, or centers).
 */
export function orderEntitiesByProximity<T>(
  items: T[],
  getCoord: (item: T) => Vec2,
  start?: Vec2,
): T[] {
  if (items.length <= 1) return items;
  const pts = items.map(getCoord);
  const tour = solveTspTour(pts, start);
  return tour.map((idx) => items[idx]);
}

/**
 * Reorders a list of drill points/circles to minimize total rapid transit distance.
 */
export function orderDrillPoints<T>(
  items: T[],
  getCoord: (item: T) => Vec2,
  start?: Vec2,
): T[] {
  return orderEntitiesByProximity(items, getCoord, start);
}

export interface OpenChainItem<T> {
  pts: Vec2[];
  data: T;
}

export interface OrderedChainResult<T> {
  pts: Vec2[];
  data: T;
  reversed: boolean;
}

/**
 * Reorders open curves/strokes nearest-endpoint first, optionally flipping stroke
 * direction if allowReverse is true (e.g. laser score or engraving).
 */
export function orderOpenChains<T>(
  chains: OpenChainItem<T>[],
  start?: Vec2,
  allowReverse = true,
): OrderedChainResult<T>[] {
  const validChains = chains.filter((ch) => ch.pts && ch.pts.length > 0);
  if (validChains.length === 0) return [];
  if (validChains.length === 1) {
    const ch = validChains[0];
    if (allowReverse && start && ch.pts.length >= 2) {
      const dStart = distSq(start, ch.pts[0]);
      const dEnd = distSq(start, ch.pts[ch.pts.length - 1]);
      if (dEnd < dStart - 1e-9) {
        return [{ pts: [...ch.pts].reverse(), data: ch.data, reversed: true }];
      }
    }
    return [{ pts: ch.pts, data: ch.data, reversed: false }];
  }

  const remaining = validChains.map((ch, idx) => ({ ...ch, idx }));
  const out: OrderedChainResult<T>[] = [];
  let cur = start;

  while (remaining.length > 0) {
    let bestIdx = 0;
    let bestDistSq = Infinity;
    let bestReversed = false;

    for (let i = 0; i < remaining.length; i++) {
      const ch = remaining[i];
      const pFirst = ch.pts[0];
      const pLast = ch.pts[ch.pts.length - 1];

      const dFirst = cur ? distSq(cur, pFirst) : 0;
      const dLast = cur && allowReverse ? distSq(cur, pLast) : Infinity;

      if (dFirst < bestDistSq - 1e-9) {
        bestDistSq = dFirst;
        bestIdx = i;
        bestReversed = false;
      }
      if (dLast < bestDistSq - 1e-9) {
        bestDistSq = dLast;
        bestIdx = i;
        bestReversed = true;
      }
    }

    const [chosen] = remaining.splice(bestIdx, 1);
    const finalPts = bestReversed ? [...chosen.pts].reverse() : chosen.pts;
    out.push({ pts: finalPts, data: chosen.data, reversed: bestReversed });
    cur = finalPts[finalPts.length - 1];
  }

  return out;
}
