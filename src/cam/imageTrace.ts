/**
 * Vector contour and silhouette extraction from images and depth maps.
 *
 * Takes a 2D greyscale buffer (from an imported STL heightfield or raster image)
 * and extracts clean, closed 2D vector loops (polylines) suitable for Profile,
 * Pocket, and Laser CAM operations.
 *
 * ## Principles
 * - **Pixel-Exact Boundary Extraction**: Samples the 2D pixel grid and identifies
 *   all boundary segments between solid and background pixels with exact topology.
 * - **RDP (Ramer-Douglas-Peucker) Simplification**: Reduces thousands of raw contour
 *   points to a minimal, CNC-ready vertex chain within a specified chord tolerance (in mm).
 * - **Topological Nesting**: Computes loop containment to separate outer silhouettes
 *   from interior holes, filtering out noise specks smaller than `minAreaMM2`.
 * - **World Space Mapping**: Projects pixel coordinates into CAD world coordinates
 *   accounting for entity position, width, height, rotation, and axis flips.
 */

import type { Vec2 } from "../core/vec2";

export interface TraceOptions {
  /** Threshold value (0..255). STL heightfields default to 1 (modeled area vs base plane). */
  threshold?: number;
  /** If true, treats values <= threshold as inside (dark subject); else >= threshold (bright subject). */
  invert?: boolean;
  /**
   * Extraction mode:
   * - "outer": Only outer silhouettes (ideal for perimeter profile cutouts).
   * - "all": Both outer boundaries and interior holes/features.
   */
  mode?: "outer" | "all";
  /** RDP simplification tolerance in mm (default 0.1 mm). */
  smoothTolMM?: number;
  /** Minimum enclosed area in mm² to keep (filters out isolated dust specks; default 0.5 mm²). */
  minAreaMM2?: number;
}

export interface TracedLoop {
  /** Vertices in CAD world mm coordinates (outer loops are CCW). */
  points: Vec2[];
  /** Absolute enclosed area in mm². */
  areaMM2: number;
  /** Whether this loop is an outer boundary (true) or an inner hole (false). */
  isOuter: boolean;
}

/**
 * Suggest an optimal threshold for an image.
 * - STL Heightfields: 1 (isolates any modeled depth from unmodelled 0 base plane).
 * - General Bitmaps: Otsu's bimodal threshold method.
 */
export function suggestThreshold(gray: Uint8Array, isHeightfield = false): number {
  if (isHeightfield) return 1;

  // Otsu's automated thresholding
  const hist = new Int32Array(256);
  for (let i = 0; i < gray.length; i++) hist[gray[i]]++;

  const total = gray.length;
  let sum = 0;
  for (let t = 0; t < 256; t++) sum += t * hist[t];

  let sumB = 0;
  let wB = 0;
  let maxVariance = 0;
  let bestThreshold = 128;

  for (let t = 0; t < 256; t++) {
    wB += hist[t];
    if (wB === 0) continue;
    const wF = total - wB;
    if (wF === 0) break;

    sumB += t * hist[t];
    const mB = sumB / wB;
    const mF = (sum - sumB) / wF;
    const variance = wB * wF * (mB - mF) * (mB - mF);

    if (variance > maxVariance) {
      maxVariance = variance;
      bestThreshold = t;
    }
  }

  return bestThreshold;
}

/**
 * Trace contours from a greyscale buffer and return world-coordinate polyline loops.
 */
export function traceImageOutline(
  gray: Uint8Array,
  width: number,
  height: number,
  transform: {
    position: Vec2;
    widthMM: number;
    heightMM: number;
    angle?: number;
    flipX?: boolean;
    flipY?: boolean;
  },
  opts: TraceOptions = {},
): TracedLoop[] {
  if (width < 1 || height < 1 || gray.length < width * height) return [];

  const threshold = opts.threshold ?? 1;
  const invert = opts.invert ?? false;
  const mode = opts.mode ?? "outer";
  const smoothTolMM = Math.max(0.001, opts.smoothTolMM ?? 0.1);
  const minAreaMM2 = Math.max(0, opts.minAreaMM2 ?? 0.5);

  // 1. Extract directed boundary segments between solid and background pixels.
  const segments = extractBoundarySegments(gray, width, height, threshold, invert);
  if (segments.length === 0) return [];

  // 2. Chain segments into closed polyline loops in pixel coordinates [0..W, 0..H].
  const pixelLoops = chainSegments(segments);
  if (pixelLoops.length === 0) return [];

  // 3. Transform pixel loops to local mm and then to world mm coordinates.
  const angle = transform.angle ?? 0;
  const flipX = transform.flipX ?? false;
  const flipY = transform.flipY ?? false;
  const cosA = Math.cos(angle);
  const sinA = Math.sin(angle);

  const toWorld = (px: number, py: number): Vec2 => {
    let u = px / width;
    let v = 1 - py / height; // py=0 is top, maps to v=1 (local y = heightMM)
    if (flipX) u = 1 - u;
    if (flipY) v = 1 - v;

    const lx = u * transform.widthMM;
    const ly = v * transform.heightMM;
    return {
      x: transform.position.x + lx * cosA - ly * sinA,
      y: transform.position.y + lx * sinA + ly * cosA,
    };
  };

  const rawLoops: { points: Vec2[]; area: number }[] = [];

  for (const pLoop of pixelLoops) {
    if (pLoop.length < 3) continue;

    const worldPts = pLoop.map((p) => toWorld(p.x, p.y));

    // 4. Simplify world points using RDP in mm.
    const simplified = simplifyRDP(worldPts, smoothTolMM);
    if (simplified.length < 3) continue;

    const area = signedArea(simplified);
    const absArea = Math.abs(area);
    if (absArea < minAreaMM2) continue;

    rawLoops.push({ points: simplified, area });
  }

  if (rawLoops.length === 0) return [];

  // 5. Determine topological nesting hierarchy (even nesting depth = outer boundary, odd = hole).
  const n = rawLoops.length;
  const nestingDepth = new Int32Array(n);

  for (let i = 0; i < n; i++) {
    const testPoint = findRepresentativePoint(rawLoops[i].points);
    for (let j = 0; j < n; j++) {
      if (i === j) continue;
      if (pointInPolygon(testPoint, rawLoops[j].points)) {
        nestingDepth[i]++;
      }
    }
  }

  const results: TracedLoop[] = [];

  for (let i = 0; i < n; i++) {
    const loop = rawLoops[i];
    const isOuter = nestingDepth[i] % 2 === 0;

    // Outer boundaries must be CCW (positive area in standard CAD coords); holes CW.
    const currentArea = loop.area;
    let pts = loop.points;
    if (isOuter && currentArea < 0) {
      pts = [...pts].reverse();
    } else if (!isOuter && currentArea > 0) {
      pts = [...pts].reverse();
    }

    results.push({
      points: pts,
      areaMM2: Math.abs(currentArea),
      isOuter,
    });
  }

  if (mode === "outer") {
    return results.filter((r) => r.isOuter);
  }

  return results;
}

// ---------------------------------------------------------------------------
// Pixel Boundary Segment Extraction
// ---------------------------------------------------------------------------

interface Segment {
  p1: Vec2;
  p2: Vec2;
}

function extractBoundarySegments(
  gray: Uint8Array,
  w: number,
  h: number,
  threshold: number,
  invert: boolean,
): Segment[] {
  const segments: Segment[] = [];

  const isSolid = (x: number, y: number): boolean => {
    if (x < 0 || x >= w || y < 0 || y >= h) return false;
    const v = gray[y * w + x];
    return invert ? v <= threshold : v >= threshold;
  };

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!isSolid(x, y)) continue;

      // Top edge: solid has empty neighbor above. Directed rightwards: (x, y) -> (x+1, y)
      if (!isSolid(x, y - 1)) {
        segments.push({ p1: { x, y }, p2: { x: x + 1, y } });
      }

      // Right edge: solid has empty neighbor to right. Directed downwards: (x+1, y) -> (x+1, y+1)
      if (!isSolid(x + 1, y)) {
        segments.push({ p1: { x: x + 1, y }, p2: { x: x + 1, y: y + 1 } });
      }

      // Bottom edge: solid has empty neighbor below. Directed leftwards: (x+1, y+1) -> (x, y+1)
      if (!isSolid(x, y + 1)) {
        segments.push({ p1: { x: x + 1, y: y + 1 }, p2: { x, y: y + 1 } });
      }

      // Left edge: solid has empty neighbor to left. Directed upwards: (x, y+1) -> (x, y)
      if (!isSolid(x - 1, y)) {
        segments.push({ p1: { x, y: y + 1 }, p2: { x, y } });
      }
    }
  }

  return segments;
}

// ---------------------------------------------------------------------------
// Segment Chaining into Loops
// ---------------------------------------------------------------------------

function chainSegments(segments: Segment[]): Vec2[][] {
  const key = (p: Vec2): string => `${p.x},${p.y}`;

  const startMap = new Map<string, number[]>();
  for (let i = 0; i < segments.length; i++) {
    const k = key(segments[i].p1);
    const list = startMap.get(k) ?? [];
    list.push(i);
    startMap.set(k, list);
  }

  const visited = new Uint8Array(segments.length);
  const loops: Vec2[][] = [];

  for (let i = 0; i < segments.length; i++) {
    if (visited[i]) continue;

    const chain: Vec2[] = [segments[i].p1, segments[i].p2];
    visited[i] = 1;

    let current = segments[i].p2;
    let closed = false;

    while (true) {
      const k = key(current);
      const candidates = startMap.get(k);
      let nextIdx = -1;

      if (candidates) {
        for (const idx of candidates) {
          if (!visited[idx]) {
            nextIdx = idx;
            break;
          }
        }
      }

      if (nextIdx === -1) {
        if (current.x === chain[0].x && current.y === chain[0].y) {
          closed = true;
        }
        break;
      }

      visited[nextIdx] = 1;
      current = segments[nextIdx].p2;

      if (current.x === chain[0].x && current.y === chain[0].y) {
        closed = true;
        break;
      }

      chain.push(current);
    }

    if (closed && chain.length >= 3) {
      loops.push(chain);
    }
  }

  return loops;
}

// ---------------------------------------------------------------------------
// Ramer-Douglas-Peucker (RDP) Polygon Simplification
// ---------------------------------------------------------------------------

function simplifyRDP(points: Vec2[], tol: number): Vec2[] {
  if (points.length <= 3) return points;

  let maxD = 0;
  let splitIdx = Math.floor(points.length / 2);
  for (let i = 1; i < points.length; i++) {
    const d = Math.hypot(points[i].x - points[0].x, points[i].y - points[0].y);
    if (d > maxD) {
      maxD = d;
      splitIdx = i;
    }
  }

  const half1 = rdpSection(points.slice(0, splitIdx + 1), tol);
  const half2 = rdpSection(points.slice(splitIdx), tol);

  const combined = half1.concat(half2.slice(1));
  return combined;
}

function rdpSection(pts: Vec2[], tol: number): Vec2[] {
  if (pts.length <= 2) return pts;

  const first = pts[0];
  const last = pts[pts.length - 1];
  let maxDist = 0;
  let index = 0;

  for (let i = 1; i < pts.length - 1; i++) {
    const d = perpendicularDist(pts[i], first, last);
    if (d > maxDist) {
      maxDist = d;
      index = i;
    }
  }

  if (maxDist > tol) {
    const left = rdpSection(pts.slice(0, index + 1), tol);
    const right = rdpSection(pts.slice(index), tol);
    return left.slice(0, -1).concat(right);
  }

  return [first, last];
}

function perpendicularDist(p: Vec2, lineA: Vec2, lineB: Vec2): number {
  const dx = lineB.x - lineA.x;
  const dy = lineB.y - lineA.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-12) return Math.hypot(p.x - lineA.x, p.y - lineA.y);

  const num = Math.abs(dy * p.x - dx * p.y + lineB.x * lineA.y - lineB.y * lineA.x);
  return num / Math.sqrt(lenSq);
}

// ---------------------------------------------------------------------------
// Geometry, Area & Containment Helpers
// ---------------------------------------------------------------------------

/** Signed polygon area using the shoelace formula. Positive = CCW, Negative = CW. */
export function signedArea(pts: Vec2[]): number {
  let area = 0;
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    area += pts[i].x * pts[j].y - pts[j].x * pts[i].y;
  }
  return area / 2;
}

/** Standard ray-casting point-in-polygon test. */
export function pointInPolygon(p: Vec2, poly: Vec2[]): boolean {
  let inside = false;
  const n = poly.length;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = poly[i].x,
      yi = poly[i].y;
    const xj = poly[j].x,
      yj = poly[j].y;
    const intersect = yi > p.y !== yj > p.y && p.x < ((xj - xi) * (p.y - yi)) / (yj - yi) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

/** Find a representative point strictly inside the polygon for containment testing. */
function findRepresentativePoint(pts: Vec2[]): Vec2 {
  let cx = 0,
    cy = 0;
  for (const p of pts) {
    cx += p.x;
    cy += p.y;
  }
  cx /= pts.length;
  cy /= pts.length;

  const m = {
    x: (pts[0].x + pts[1].x) / 2,
    y: (pts[0].y + pts[1].y) / 2,
  };
  return {
    x: m.x * 0.99 + cx * 0.01,
    y: m.y * 0.99 + cy * 0.01,
  };
}
