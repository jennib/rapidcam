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
 *
 * ## What "solid" means, and why the caller decides
 *
 * This module thresholds a byte buffer; it does not know what the bytes MEAN. For
 * a picture they are luminance and a threshold is the whole question. For an STL
 * heightfield they are HEIGHT, and `gray > 0` reads "above the base plane", which
 * is not the same thing as "part of the model": a mesh that spans its own
 * bounding box — a plaque on a backing slab, any closed solid — is above the base
 * plane everywhere, and thresholding it yields the bounding rectangle. The
 * silhouette that case needs is {@link Heightfield.coverage}, which is a 0/1
 * buffer and so traces through this same entry point at threshold 1.
 */

import type { Vec2 } from "../core/vec2";
import { pointInPolygon } from "./loops";
import { offsetPolygons, signedArea } from "./offset";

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
  /**
   * Room to add all round the solid, in mm (default 0): a pocket traced from a
   * photo of a tool has to be a little bigger than the tool. Holes get smaller by
   * it, and outlines that then overlap become one.
   */
  clearanceMM?: number;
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
 * The smoothing tolerance to use for an image of a given pixel pitch, in mm.
 *
 * A pixel grid can only describe a boundary to within one cell, so a staircase
 * step of pitch `p` sits `p/2` off the chord that spans it. A tolerance below
 * that cannot remove a single step: RDP keeps every one of them and returns the
 * raw staircase. A fixed default is therefore wrong at every resolution but one —
 * at the 0.30 mm/sample a 305 mm model imports at, a "0.1 mm" default is three
 * times too fine to do anything at all, and the control appears inert.
 *
 * One whole cell is twice the staircase deviation: stair steps go, and any
 * feature at least two cells across survives, which is the finest thing the grid
 * genuinely resolved in the first place.
 */
export function defaultSmoothingTolMM(widthMM: number, imgWidth: number): number {
  if (!(widthMM > 0) || !(imgWidth > 0)) return 0.1;
  return widthMM / imgWidth;
}

/**
 * The tolerance for tracing a CONSERVATIVE mask — `Heightfield.coverage`.
 *
 * That mask marks every cell a triangle touches, not just those whose centre it
 * covers, so it errs outward by up to a whole cell by construction. One pitch is
 * enough for the sampling staircase alone and therefore preserves that rim as if
 * it were detail: measured on a 40mm dome, 388 vertices at one pitch against 139
 * at one and a half, describing the same outline to within 0.2mm² of area.
 *
 * Derived from {@link defaultSmoothingTolMM} rather than written out, so the two
 * cannot drift apart. Do not raise it much further — at three pitches the dome's
 * outline broke into two loops.
 */
export function coverageSmoothingTolMM(widthMM: number, imgWidth: number): number {
  return 1.5 * defaultSmoothingTolMM(widthMM, imgWidth);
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

  // Otsu's `t` is the last level of the BACKGROUND class — the split sits between
  // t and t+1. The tracer's test is `value >= threshold`, so returning t puts the
  // background's own level on the solid side and every pixel in the image passes:
  // the "outline" is then the image's bounding rectangle, from a control labelled
  // Auto. Returning the first foreground level is what `>=` is asking for.
  return Math.min(255, bestThreshold + 1);
}

/**
 * Whether a picture shows a dark subject on a light ground: a tool on a board, a
 * drawing on paper. Read off the picture's EDGE, which is nearly always ground.
 * Counting every pixel instead gets a subject that fills the frame backwards.
 */
export function isDarkSubject(gray: Uint8Array, width: number, height: number): boolean {
  const light = suggestThreshold(gray);
  let edge = 0;
  let lightEdge = 0;
  for (let y = 0; y < height; y++) {
    const step = y === 0 || y === height - 1 ? 1 : Math.max(1, width - 1);
    for (let x = 0; x < width; x += step) {
      edge++;
      if (gray[y * width + x] >= light) lightEdge++;
    }
  }
  return lightEdge * 2 > edge;
}

/**
 * {@link suggestThreshold} for the side being kept. It names the first LIGHT level;
 * the tracer keeps `<= threshold` for a dark subject, so that one needs the last
 * dark level or the ground's own first level comes along with it.
 */
export function subjectThreshold(gray: Uint8Array, darkSubject: boolean): number {
  const light = suggestThreshold(gray);
  return darkSubject ? Math.max(0, light - 1) : light;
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

  const kept = mode === "outer" ? results.filter((r) => r.isOuter) : results;
  const clearance = opts.clearanceMM ?? 0;
  return clearance > 0 ? growLoops(kept, clearance, mode) : kept;
}

/**
 * Loops grown by `by` as ONE region, so holes shrink while outlines grow. Round
 * corners: every point of the result is `by` from the traced outline, where a
 * mitre would run a sharp corner out to a spike.
 */
function growLoops(loops: TracedLoop[], by: number, mode: "outer" | "all"): TracedLoop[] {
  const grown = offsetPolygons(
    loops.map((l) => l.points),
    by,
    { join: "round", arcTolerance: Math.min(0.05, by / 10) },
  ).map((points) => {
    const area = signedArea(points);
    return { points, areaMM2: Math.abs(area), isOuter: area > 0 };
  });
  return mode === "outer" ? grown.filter((l) => l.isOuter) : grown;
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

/**
 * RDP over a CLOSED ring.
 *
 * `rdpSection` keeps its two endpoints unconditionally, which on an open chain is
 * correct and on a ring is a trap: the chain starts wherever the raster scan
 * happened to find its first boundary segment, so those retained endpoints are
 * arbitrary points that may sit in the middle of a straight edge. A traced 2×2
 * square came back with five vertices, one of them mid-edge, for exactly that
 * reason — and the delivered test asserted `4..6` vertices rather than 4, which
 * is the bug wearing the test as a disguise.
 *
 * Rotating the ring to start at its lexicographic minimum fixes it at the source:
 * an extreme point is a genuine corner of the hull on any polygon, so pinning it
 * costs nothing. Closing the ring back onto that same point makes BOTH mandatory
 * endpoints the same real corner, leaving only the split vertex to check.
 */
function simplifyRDP(points: Vec2[], tol: number): Vec2[] {
  if (points.length <= 3) return points;

  let startIdx = 0;
  for (let i = 1; i < points.length; i++) {
    const p = points[i];
    const b = points[startIdx];
    if (p.x < b.x || (p.x === b.x && p.y < b.y)) startIdx = i;
  }
  const ring = startIdx === 0 ? points : [...points.slice(startIdx), ...points.slice(0, startIdx)];
  const closed = [...ring, ring[0]];

  let maxD = 0;
  let splitIdx = Math.floor(closed.length / 2);
  for (let i = 1; i < closed.length - 1; i++) {
    const d = Math.hypot(closed[i].x - closed[0].x, closed[i].y - closed[0].y);
    if (d > maxD) {
      maxD = d;
      splitIdx = i;
    }
  }

  const half1 = rdpSection(closed.slice(0, splitIdx + 1), tol);
  const half2 = rdpSection(closed.slice(splitIdx), tol);

  // `.slice(0, -1)` drops the repeated closing point: a PolylineEntity marked
  // `closed` supplies that edge itself, and a duplicate vertex there is a
  // zero-length segment for every consumer downstream.
  return dropCollinear(half1.concat(half2.slice(1)).slice(0, -1), tol);
}

/**
 * Drop vertices that sit within `tol` of the chord between their neighbours,
 * wrapping across the seam. The split vertex is the one point `simplifyRDP` still
 * pins unconditionally; on a ring whose neighbours are collinear it is redundant,
 * and nothing downstream can tell it was ever meant to be there.
 */
function dropCollinear(pts: Vec2[], tol: number): Vec2[] {
  let ring = pts;
  while (ring.length > 3) {
    const n = ring.length;
    let victim = -1;
    for (let i = 0; i < n; i++) {
      const prev = ring[(i - 1 + n) % n];
      const next = ring[(i + 1) % n];
      if (perpendicularDist(ring[i], prev, next) <= tol) {
        victim = i;
        break;
      }
    }
    if (victim < 0) break;
    ring = ring.filter((_, i) => i !== victim);
  }
  return ring;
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
