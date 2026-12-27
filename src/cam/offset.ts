import type { Vec2 } from "../core/vec2";
import {
  inflatePathsD,
  intersectD,
  JoinType,
  EndType,
  differenceD,
  unionD,
  FillRule,
} from "clipper2-ts";

/**
 * Re-start a closed path at the midpoint of its longest edge, so a profile's
 * lead-in/out and plunge happen mid-side rather than at a corner. Splits the
 * longest edge: the path begins at its midpoint and the closing move completes
 * that edge. Used by both the G-code generator and the stock-sim preview so they
 * agree on where the cut starts.
 */
export function startAtLongestEdgeMid(path: Vec2[]): Vec2[] {
  const n = path.length;
  if (n < 3) return path;
  let k = 0,
    best = -1;
  for (let i = 0; i < n; i++) {
    const a = path[i],
      b = path[(i + 1) % n];
    const d = Math.hypot(b.x - a.x, b.y - a.y);
    if (d > best) {
      best = d;
      k = i;
    }
  }
  const a = path[k],
    b = path[(k + 1) % n];
  const mid: Vec2 = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  const out: Vec2[] = [mid];
  for (let i = 1; i <= n; i++) out.push(path[(k + i) % n]); // b … a, closing back to mid
  return out;
}

/**
 * Returns true if the closed polygon has at least one reflex (concave) vertex.
 * Triangles are always convex. Uses the sign of consecutive cross products.
 */
export function isConcave(pts: Vec2[]): boolean {
  const n = pts.length;
  if (n < 4) return false;
  let sign = 0;
  for (let i = 0; i < n; i++) {
    const a = pts[i],
      b = pts[(i + 1) % n],
      c = pts[(i + 2) % n];
    const z = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
    if (Math.abs(z) < 1e-10) continue;
    const s = z > 0 ? 1 : -1;
    if (sign === 0) sign = s;
    else if (s !== sign) return true;
  }
  return false;
}

/** Signed area of a closed polygon (positive = CCW in Y-up world). */
export function signedArea(pts: Vec2[]): number {
  let a = 0;
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    a += pts[i].x * pts[j].y - pts[j].x * pts[i].y;
  }
  return a / 2;
}

/**
 * Offset a closed polygon by `d` mm using Clipper2.
 * Positive d expands (outward), negative d shrinks (inward).
 * Returns one or more result polygons — a large inward offset on a concave
 * shape can split into multiple pieces, each of which needs to be cut.
 *
 * `decimals` is what Clipper rounds to, going in and coming out: 0.01 mm unless asked
 * for more. That is as wide as the room a bit has in a notch or relief of its own size,
 * so where the way in matters ({@link profileOffset}) it needs to be finer.
 */
export function offsetPolygon(pts: Vec2[], d: number, miterLimit = 4, decimals = 2): Vec2[][] {
  if (pts.length < 3) return [];
  const result = inflatePathsD([pts], d, JoinType.Miter, EndType.Polygon, miterLimit, decimals);
  return result.map((path) => path.map((pt) => ({ x: pt.x, y: pt.y })));
}

/**
 * Subtract clip polygons from a subject polygon using Clipper2.
 * Returns the resulting paths (may include outer boundaries and holes);
 * passing all result paths together to a multi-contour scanline gives the
 * correct cuttable region via the odd-even rule.
 */
export function subtractPolygons(subject: Vec2[], clips: Vec2[][]): Vec2[][] {
  if (clips.length === 0) return [subject];
  const result = differenceD([subject], clips, FillRule.NonZero);
  return result.map((path) => path.map((pt) => ({ x: pt.x, y: pt.y })));
}

/**
 * Offset a SET of paths as one NonZero region (holes wound opposite the outer
 * offset correctly; lobes merged by a dilation erode back as a unit). The
 * single-path {@link offsetPolygon} can't express either.
 *
 * `join` defaults to the pipeline's miter, but morphological open/close (see
 * cam/machinability.ts) must use `"round"`: a disc-swept cut IS round-join
 * morphology — miter closing wrongly seals corner-open steps a real cutter
 * can reach into (verified on the box generator's rim-corner notches).
 */
/**
 * Is an inward offset by `inset` certain to leave nothing? Every point that
 * survives one lies at least `inset` from the outline, so a disc of that radius
 * fits around it, and the disc has to fit inside the shapes' bounding box. A box
 * narrower than twice the inset holds no such disc.
 *
 * Asked first because clipper takes its slowest path to reach the empty answer:
 * a 4 mm-radius hole profiled with a 1/4" cutter was ten times the cost of an
 * offset that kept something, once per hole per check, and pre-flight on a
 * nest is hundreds of them. The margin keeps clear of the cases where clipper's
 * arc approximation might still leave a sliver: those are left to clipper.
 */
export function collapsesInward(paths: Vec2[][], inset: number): boolean {
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  for (const path of paths)
    for (const p of path) {
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }
  const narrow = Math.min(maxX - minX, maxY - minY);
  return 2 * inset > narrow + 0.05 * inset + 0.05;
}

export function offsetPolygons(
  paths: Vec2[][],
  d: number,
  opts: { miterLimit?: number; join?: "miter" | "round"; arcTolerance?: number } = {},
): Vec2[][] {
  const closed = paths.filter((p) => p.length >= 3);
  if (closed.length === 0) return [];
  if (d < 0 && collapsesInward(closed, -d)) return [];
  const join = opts.join === "round" ? JoinType.Round : JoinType.Miter;
  // Round joins NEED an explicit arc tolerance — the library default generates
  // pathologically fine arcs (seconds per offset on a gear outline).
  const result = inflatePathsD(
    closed,
    d,
    join,
    EndType.Polygon,
    opts.miterLimit ?? 4,
    undefined,
    opts.arcTolerance,
  );
  return result.map((path) => path.map((pt) => ({ x: pt.x, y: pt.y })));
}

/** Multi-subject variant of {@link subtractPolygons} (NonZero both sides). */
export function subtractPolygonSets(subject: Vec2[][], clips: Vec2[][]): Vec2[][] {
  if (subject.length === 0) return [];
  if (clips.length === 0) return subject;
  const result = differenceD(subject, clips, FillRule.NonZero);
  return result.map((path) => path.map((pt) => ({ x: pt.x, y: pt.y })));
}

/**
 * Self-union a path set, merging overlaps and resolving holes (NonZero).
 *
 * NonZero is what makes this correct for glyphs: a font winds a counter (the
 * hole in an 'e' or 'o') opposite to its outer contour, so the same rule that
 * merges two overlapping same-wound subpaths also keeps the counter open.
 * An EvenOdd union would too, but it would turn any genuine self-overlap into a
 * hole, which is exactly the artefact this exists to remove.
 */
export function unionPolygons(paths: Vec2[][]): Vec2[][] {
  const closed = paths.filter((p) => p.length >= 3);
  if (closed.length === 0) return [];
  const result = unionD(closed, FillRule.NonZero);
  return result.map((path) => path.map((pt) => ({ x: pt.x, y: pt.y })));
}

/** Boolean intersection of two path sets (NonZero). Empty when either is. */
export function intersectPolygonSets(a: Vec2[][], b: Vec2[][]): Vec2[][] {
  if (a.length === 0 || b.length === 0) return [];
  const result = intersectD(a, b, FillRule.NonZero);
  return result.map((path) => path.map((pt) => ({ x: pt.x, y: pt.y })));
}

/**
 * Where a lead-in/out actually goes, for one prepared path.
 *
 * Lives here rather than in the emitter because the 3-D preview draws these
 * grooves too, and a preview that disagrees with the program is worse than no
 * preview. It used to be private to `gcode.ts` and `stockRasterizer.ts` carried
 * its own tangential approximation, which was right for a LINEAR lead and wrong
 * for an ARC one: the arc swings `leadR` out along the NORMAL and cuts material
 * outside the contour, and the preview drew a line along the contour that cut
 * none. One definition, two readers.
 *
 * `arcStart` is where an arc lead-in begins (a quarter turn, centre
 * `path[0] + n*leadR`, tangent to the path at `path[0]`); `arcOut` where an arc
 * lead-out ends (centre `path[0] + en*leadR`). A linear lead is `leadR` back
 * along `t` / forward along `et` — no normal offset, so it stays on the contour.
 *
 * Because an arc lead cuts, WHICH SIDE it swings to is a safety property: it has
 * to land in waste — outside the loop for an outside profile, inside it for an
 * inside one. That is not `side` alone. The left normal points into the loop
 * only while the loop runs CCW, and `orientForCut` reverses the winding for
 * climb/conventional, so the hand has to be read off the path as prepared.
 */
export function leadInGeo(path: Vec2[], leadR: number, side: "outside" | "inside") {
  const t1 = path[1],
    t0 = path[0],
    tn = path[path.length - 1];
  const dx = t1.x - t0.x,
    dy = t1.y - t0.y;
  const len = Math.sqrt(dx * dx + dy * dy);
  if (len < 1e-9) return null;
  const tx = dx / len,
    ty = dy / len;
  // The waste side, in the hand the path is actually travelling. (-ty, tx) is the
  // left normal, which points INTO the loop while the loop is CCW and out of it
  // when it is CW; waste is the loop interior for an inside profile and the
  // exterior for an outside one. Reading `side` alone put the lead through the
  // finished part for every CCW lap — four of the six side/cut-direction
  // combinations, and both sides at the DEFAULT cut direction: an outside
  // profile's default CCW lap gouged the part it was cutting free, and an
  // inside profile's gouged the wall it was finishing.
  const sg = (side === "inside" ? 1 : -1) * (signedArea(path) >= 0 ? 1 : -1);
  const nx = -ty * sg,
    ny = tx * sg;
  // Entry arc start point
  const arcStart: Vec2 = { x: t0.x + nx * leadR - tx * leadR, y: t0.y + ny * leadR - ty * leadR };
  // Exit tangent (direction arriving at path[0] from the last move)
  const ex = t0.x - tn.x,
    ey = t0.y - tn.y;
  const el = Math.sqrt(ex * ex + ey * ey);
  const etx = el > 1e-9 ? ex / el : tx,
    ety = el > 1e-9 ? ey / el : ty;
  const enx = -ety * sg,
    eny = etx * sg;
  const arcOut: Vec2 = { x: t0.x + enx * leadR + etx * leadR, y: t0.y + eny * leadR + ety * leadR };
  // Both quarter-turns run the same hand as the normal they swing about, so the
  // turn direction follows `sg` — the preview reads `ccw`, the post `arcCmd`,
  // and neither can drift from the geometry above.
  const ccw = sg > 0;
  const arcCmd = ccw ? "G3" : "G2";
  return { tx, ty, nx, ny, arcStart, arcCmd, ccw, etx, ety, enx, eny, arcOut };
}
