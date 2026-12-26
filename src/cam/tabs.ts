import type { Vec2 } from "../core/vec2";
import { offsetPolygon, signedArea } from "./offset";

export interface TabRegion {
  sStart: number;
  sEnd: number;
}

export interface PathSegment {
  p0: Vec2;
  p1: Vec2;
  isTab: boolean;
}

/** Cumulative arc-lengths for a closed polygon. Returns n+1 values (last = total). */
export function pathLengths(verts: Vec2[]): number[] {
  const n = verts.length;
  const lengths: number[] = new Array(n + 1).fill(0);
  for (let i = 0; i < n; i++) {
    const next = (i + 1) % n;
    const dx = verts[next].x - verts[i].x;
    const dy = verts[next].y - verts[i].y;
    lengths[i + 1] = lengths[i] + Math.sqrt(dx * dx + dy * dy);
  }
  return lengths;
}

/**
 * Resolve how many tabs to place on a path of `totalLength`: a fixed `count`, or
 * one roughly every `spacing` mm when `spacing` is given (≥1 tab). Lets a longer
 * contour get proportionally more tabs.
 */
export function resolveTabCount(totalLength: number, count: number, spacing?: number): number {
  if (spacing && spacing > 0) return Math.max(1, Math.round(totalLength / spacing));
  return Math.max(0, Math.round(count));
}

/** Distribute `count` tabs evenly around a closed path of `totalLength`. */
export function computeTabRegions(
  totalLength: number,
  count: number,
  tabWidth: number,
): TabRegion[] {
  if (count <= 0 || tabWidth <= 0 || totalLength <= 0) return [];
  return regionsAt(evenCentres(totalLength, count), totalLength, tabWidth);
}

const evenCentres = (total: number, count: number): number[] =>
  Array.from({ length: count }, (_, i) => (total / count) * (i + 0.5));

/** The spans of tabs centred on `centres`; one across the path's start is two. */
function regionsAt(centres: readonly number[], totalLength: number, tabWidth: number): TabRegion[] {
  const half = tabWidth / 2;
  const regions: TabRegion[] = [];
  for (const center of centres) {
    const start = center - half;
    const end = center + half;
    if (start < 0) {
      regions.push({ sStart: totalLength + start, sEnd: totalLength });
      regions.push({ sStart: 0, sEnd: end });
    } else if (end > totalLength) {
      regions.push({ sStart: start, sEnd: totalLength });
      regions.push({ sStart: 0, sEnd: end - totalLength });
    } else {
      regions.push({ sStart: start, sEnd: end });
    }
  }
  return regions;
}

/**
 * A stretch of a part's drawn outline that carries a finger joint: the drawn
 * edge `a`→`b`, and how far the joint's comb reaches either side of it (the
 * finger or slot depth). Tabs are kept off it — see {@link placeTabRegions}.
 */
export interface TabKeepOut {
  a: Vec2;
  b: Vec2;
  reach: number;
  /**
   * A slot running in from the edge (a cross-lap), not a comb along one: `a` is
   * its mouth, `b` its floor, `reach` half its width. No face of it can carry a
   * tab, where a comb's finger ends can.
   */
  slot?: true;
}

/** Sample spacing (mm) when finding where along a straight run a tab is clear of a joint. */
const CLEAR_STEP = 0.25;

export function distToSeg(p: Vec2, a: Vec2, b: Vec2): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const l2 = dx * dx + dy * dy;
  const t = l2 > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2)) : 0;
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

/** A span of arc length along the path where a tab's CENTRE may go. */
interface CentreSpan {
  lo: number;
  hi: number;
}

/**
 * Where to put `count` tabs of `width` on a closed toolpath `path`, keeping off
 * the finger joints in `keepOut`. Both the program (cam/gcode.ts) and the 3-D
 * preview (cam/stockRasterizer.ts) call this, so they leave the same bridges.
 *
 * With no joints it is {@link evenTabs}: tabs spaced evenly round the whole
 * outline, moved only where the cutter would cut them off again.
 *
 * On a jointed part, evenly spaced tabs land on the joints: on a face that
 * mates with the next panel and has to be sanded flat, or across an inside
 * corner of the comb, where the cutter splits the tab into two scraps that
 * hold nothing. Vectric and Fusion space tabs evenly and leave moving them off
 * a joint to the user, by hand; this does what the user would do, in order:
 *
 *  1. Spread the tabs evenly along the straight runs with no joint near them —
 *     a drawer wall's open top edge. Clear means the whole tab is farther than
 *     the comb's reach plus a tool diameter from every jointed edge, so it
 *     also stays off the corners where a joint begins.
 *  2. A part jointed all round has no such run (a drawer bottom). Then the
 *     tabs go on the OUTERMOST straight runs of the combs — finger ends and
 *     borders, the faces that end up flush with the outside of the box — and
 *     never down in a slot, whose floor a finger has to seat against.
 *  3. Anywhere outside a slot that another board slides into (a cross-lap).
 *  4. Any straight run at all; failing that, even spacing as before.
 *
 * Tabs that a tier has no room for are left out rather than run together: ten
 * tabs on one short clear edge would leave that whole edge uncut.
 *
 * Every tab placed by tiers 1–4 lies wholly on ONE straight edge of the path,
 * so none straddles a corner.
 */
export function placeTabRegions(
  path: Vec2[],
  cumLens: number[],
  count: number,
  tabWidth: number,
  keepOut: readonly TabKeepOut[] = [],
  toolDiameter = 0,
): TabRegion[] {
  const total = cumLens[path.length];
  if (keepOut.length === 0) return evenTabs(path, cumLens, count, tabWidth, toolDiameter).regions;
  if (count <= 0 || tabWidth <= 0 || total <= 0) return [];
  const n = path.length;
  const half = tabWidth / 2;
  // The toolpath runs a tool radius off the drawn line and the comb reaches
  // `reach` either side of it; a further radius keeps the tab's standing part
  // clear of the joint's first corner.
  const isClear = (p: Vec2, of: readonly TabKeepOut[]): boolean =>
    of.every((k) => distToSeg(p, k.a, k.b) > k.reach + toolDiameter);

  // Whole straight edges long enough for a tab.
  const runs: { span: CentreSpan; i: number }[] = [];
  for (let i = 0; i < n; i++) {
    if (cumLens[i + 1] - cumLens[i] < tabWidth) continue;
    runs.push({ span: { lo: cumLens[i] + half, hi: cumLens[i + 1] - half }, i });
  }
  /** The stretches of each straight edge where a whole tab is clear of all of `of`. */
  const clearOf = (of: readonly TabKeepOut[]): CentreSpan[] => {
    const free: CentreSpan[] = [];
    for (const { i } of runs) {
      const s0 = cumLens[i];
      const len = cumLens[i + 1] - s0;
      const p0 = path[i];
      const p1 = path[(i + 1) % n];
      const steps = Math.max(1, Math.ceil(len / CLEAR_STEP));
      let runStart = -1;
      for (let k = 0; k <= steps; k++) {
        const t = k / steps;
        const ok = isClear({ x: p0.x + t * (p1.x - p0.x), y: p0.y + t * (p1.y - p0.y) }, of);
        if (ok && runStart < 0) runStart = k;
        if ((!ok || k === steps) && runStart >= 0) {
          const last = ok ? k : k - 1;
          const lo = s0 + (runStart / steps) * len + half;
          const hi = s0 + (last / steps) * len - half;
          if (hi >= lo) free.push({ lo, hi });
          runStart = -1;
        }
      }
    }
    return free;
  };

  const slots = keepOut.filter((k) => k.slot);
  const combs = keepOut.filter((k) => !k.slot);
  let spans = clearOf(keepOut);
  if (spans.length === 0) spans = outermostRuns(path, runs, combs, toolDiameter);
  if (spans.length === 0 && slots.length > 0) spans = clearOf(slots);
  if (spans.length === 0) spans = runs.map((r) => r.span);
  if (spans.length === 0) return computeTabRegions(total, count, tabWidth);

  // Spread the tab centres evenly along the candidate spans laid end to end.
  const C = spans.reduce((a, sp) => a + (sp.hi - sp.lo), 0);
  // Room for one tab per span, and another for each tab-and-a-half beyond it.
  const room = spans.reduce((a, sp) => a + 1 + Math.floor((sp.hi - sp.lo) / (ROOM * tabWidth)), 0);
  count = Math.min(count, room);
  const regions: TabRegion[] = [];
  for (let k = 0; k < count; k++) {
    let centre = spans[Math.floor((k * spans.length) / count)].lo; // all spans are points
    if (C > 0) {
      let u = (C * (k + 0.5)) / count;
      centre = spans[spans.length - 1].hi;
      for (const sp of spans) {
        const l = sp.hi - sp.lo;
        if (u <= l) {
          centre = sp.lo + u;
          break;
        }
        u -= l;
      }
    }
    regions.push({ sStart: centre - half, sEnd: centre + half });
  }
  return regions;
}

/**
 * The straight runs lying farthest out on each jointed edge: finger ends and
 * the borders beside them, not slot floors. A run belongs to a jointed edge
 * when it is parallel to it and inside the comb's band.
 */
function outermostRuns(
  path: Vec2[],
  runs: { span: CentreSpan; i: number }[],
  keepOut: readonly TabKeepOut[],
  toolDiameter: number,
): CentreSpan[] {
  const n = path.length;
  // Outward is to the right of travel on a CCW ring, to the left on a CW one.
  let area2 = 0;
  for (let i = 0; i < n; i++) {
    const a = path[i];
    const b = path[(i + 1) % n];
    area2 += a.x * b.y - b.x * a.y;
  }
  const outSign = area2 >= 0 ? 1 : -1;
  const tagged = runs.map((r) => {
    const a = path[r.i];
    const b = path[(r.i + 1) % n];
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    const ux = (b.x - a.x) / len;
    const uy = (b.y - a.y) / len;
    const nOut = { x: outSign * uy, y: -outSign * ux };
    const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    for (let ki = 0; ki < keepOut.length; ki++) {
      const k = keepOut[ki];
      const kl = Math.hypot(k.b.x - k.a.x, k.b.y - k.a.y);
      if (kl === 0) continue;
      const kx = (k.b.x - k.a.x) / kl;
      const ky = (k.b.y - k.a.y) / kl;
      if (Math.abs(ux * ky - uy * kx) > 1e-6) continue; // not parallel
      if (distToSeg(mid, k.a, k.b) > k.reach + toolDiameter) continue;
      return { span: r.span, owner: ki, d: (mid.x - k.a.x) * nOut.x + (mid.y - k.a.y) * nOut.y };
    }
    return { span: r.span, owner: -1, d: 0 };
  });
  const best = new Map<number, number>();
  for (const t of tagged)
    if (t.owner >= 0) best.set(t.owner, Math.max(best.get(t.owner) ?? -Infinity, t.d));
  return tagged
    .filter((t) => t.owner >= 0 && t.d >= (best.get(t.owner) ?? 0) - 0.01)
    .map((t) => t.span);
}

/** A tab with less of it left standing than this (a part of the whole) is moved. */
const WHOLE_ENOUGH = 0.7;

/** Room for one tab and the cut on to the next, in tab widths. */
const ROOM = 1.5;

/**
 * Tabs evenly along `path`, each moved along it, by as little as will do, if the cutter
 * comes back past it: between two teeth of a gear, or in any notch little wider than the
 * bit, the way out cuts off what was left standing on the way in.
 *
 * On a lap too short for them all they would meet, and the cutter would ride over the
 * whole of it and never reach full depth, so there are fewer. In a hole where the cutter
 * leaves nothing in the middle there is nothing to hold, and there are none.
 *
 * `moved` says whether these are other than the plain even spacing.
 */
export function evenTabs(
  path: readonly Vec2[],
  cumLens: readonly number[],
  count: number,
  tabWidth: number,
  toolDiameter: number,
): { regions: TabRegion[]; moved: boolean } {
  const total = cumLens[path.length];
  if (count <= 0 || tabWidth <= 0 || total <= 0) return { regions: [], moved: false };
  const ccw = signedArea(path as Vec2[]) >= 0 ? (path as Vec2[]) : [...path].reverse();
  if (toolDiameter > 0 && offsetPolygon(ccw, -toolDiameter / 2).length === 0)
    return { regions: [], moved: true };
  const meet = tabWidth * count >= total;
  if (meet) count = Math.max(1, Math.min(count, Math.floor(total / (ROOM * tabWidth))));
  const even = evenCentres(total, count);
  // Never so far that it meets the next one, which may be on its way here.
  const most = (total / count - tabWidth) / 2;
  if (toolDiameter <= 0 || standingTabWidth(tabWidth, toolDiameter) <= 0 || most <= 0)
    return { regions: regionsAt(even, total, tabWidth), moved: meet };
  let moved = meet;
  const centres = even.map((centre) => {
    const left = (at: number) => leftStanding(path, cumLens, at, tabWidth, toolDiameter);
    let best = { at: centre, left: left(centre) };
    for (let by = 1; by <= most && best.left < WHOLE_ENOUGH; by++)
      for (const to of [centre + by, centre - by]) {
        const at = (to + total) % total;
        const l = left(at);
        if (best.left < WHOLE_ENOUGH && l > best.left + 0.05) best = { at, left: l };
      }
    if (best.at !== centre) moved = true;
    return best.at;
  });
  return { regions: regionsAt(centres, total, tabWidth), moved };
}

/** How much of a tab centred at `at` the rest of the lap leaves, as a part of the whole. */
function leftStanding(
  path: readonly Vec2[],
  cumLens: readonly number[],
  at: number,
  tabWidth: number,
  toolDiameter: number,
): number {
  const total = cumLens[path.length];
  const n = path.length;
  const r = toolDiameter / 2;
  const standing = standingTabWidth(tabWidth, toolDiameter);
  // Points over the tab: along the cut, and to both sides of its middle.
  const pts: Vec2[] = [];
  for (const u of [-0.45, -0.225, 0, 0.225, 0.45]) {
    const s = (at + u * standing + total) % total;
    const i = edgeAt(cumLens, s);
    const len = cumLens[i + 1] - cumLens[i] || 1;
    const ux = (path[(i + 1) % n].x - path[i].x) / len;
    const uy = (path[(i + 1) % n].y - path[i].y) / len;
    const on = s - cumLens[i];
    for (const v of [-0.7 * r, 0, 0.7 * r])
      pts.push({ x: path[i].x + ux * on - uy * v, y: path[i].y + uy * on + ux * v });
  }
  const mid = pts[7];
  const reach = tabWidth / 2 + 2 * r;
  const cut = new Set<number>();
  for (let i = 0; i < n; i++) {
    const a = path[i];
    const b = path[(i + 1) % n];
    if (Math.min(a.x, b.x) > mid.x + reach || Math.max(a.x, b.x) < mid.x - reach) continue;
    if (Math.min(a.y, b.y) > mid.y + reach || Math.max(a.y, b.y) < mid.y - reach) continue;
    const s0 = cumLens[i];
    const len = cumLens[i + 1] - s0;
    if (len < 1e-9) continue;
    const on = (s: number): Vec2 => ({
      x: a.x + ((s - s0) / len) * (b.x - a.x),
      y: a.y + ((s - s0) / len) * (b.y - a.y),
    });
    for (const [lo, hi] of outsideTab(s0, s0 + len, at, tabWidth / 2, total)) {
      const [p, q] = [on(lo), on(hi)];
      for (let k = 0; k < pts.length; k++) if (distToSeg(pts[k], p, q) < r - 0.02) cut.add(k);
    }
  }
  return 1 - cut.size / pts.length;
}

/** The edge that arc length `s` falls on. */
function edgeAt(cumLens: readonly number[], s: number): number {
  let lo = 0;
  let hi = cumLens.length - 2;
  while (lo < hi) {
    const m = (lo + hi + 1) >> 1;
    if (cumLens[m] <= s) lo = m;
    else hi = m - 1;
  }
  return lo;
}

/** The parts of `s0`..`s1` farther than `half` from `at`, on a lap `total` long. */
function outsideTab(s0: number, s1: number, at: number, half: number, total: number): [number, number][] {
  let parts: [number, number][] = [[s0, s1]];
  for (const c of [at - total, at, at + total])
    parts = parts.flatMap(([a, b]): [number, number][] => {
      if (c + half <= a || c - half >= b) return [[a, b]];
      const out: [number, number][] = [];
      if (c - half > a) out.push([a, c - half]);
      if (c + half < b) out.push([c + half, b]);
      return out;
    });
  return parts;
}

/**
 * The tabs of `from`, one lap round a part, on `onto`, another lap round it a little
 * farther out, so that both leave the same ones standing.
 */
export function sameTabsOn(
  onto: readonly Vec2[],
  from: readonly Vec2[],
  regions: readonly TabRegion[],
): TabRegion[] {
  const lens = pathLengths(onto as Vec2[]);
  const fromLens = pathLengths(from as Vec2[]);
  const total = lens[onto.length];
  return regions.flatMap((r) => {
    const s = (r.sStart + r.sEnd) / 2;
    const i = edgeAt(fromLens, s);
    const a = from[i];
    const b = from[(i + 1) % from.length];
    const t = (s - fromLens[i]) / (fromLens[i + 1] - fromLens[i] || 1);
    const p = { x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) };
    let nearest = Infinity;
    let at = 0;
    onto.forEach((u, k) => {
      const v = onto[(k + 1) % onto.length];
      const d = distToSeg(p, u, v);
      if (d >= nearest) return;
      nearest = d;
      const len = lens[k + 1] - lens[k] || 1;
      const along = ((p.x - u.x) * (v.x - u.x) + (p.y - u.y) * (v.y - u.y)) / len;
      at = lens[k] + Math.max(0, Math.min(len, along));
    });
    return regionsAt([at], total, r.sEnd - r.sStart);
  });
}

function isInTab(s: number, regions: TabRegion[]): boolean {
  return regions.some((r) => s >= r.sStart && s <= r.sEnd);
}

/**
 * Split a closed polygon's edges at tab region boundaries.
 * `cumLengths` must be the output of `pathLengths(verts)` (n+1 values).
 */
export function splitPathForTabs(
  verts: Vec2[],
  cumLengths: number[],
  regions: TabRegion[],
): PathSegment[] {
  const n = verts.length;
  if (n < 3) return [];
  const segments: PathSegment[] = [];

  for (let i = 0; i < n; i++) {
    const p0 = verts[i];
    const p1 = verts[(i + 1) % n];
    const s0 = cumLengths[i];
    const s1 = cumLengths[i + 1];
    const edgeLen = s1 - s0;
    if (edgeLen < 1e-9) continue;

    // Collect all region boundary crossings within this edge (exclusive endpoints).
    // A wide or closely-spaced set of tabs can OVERLAP (tabWidth * count doesn't
    // fit the perimeter), so a boundary here is just "a knee the path needs" —
    // not a reliable in/out toggle. One region ending while a second already
    // covers the same span must not read as leaving the tab.
    const boundaries: number[] = [];
    for (const r of regions) {
      if (r.sStart > s0 && r.sStart < s1) boundaries.push(r.sStart);
      if (r.sEnd > s0 && r.sEnd < s1) boundaries.push(r.sEnd);
    }
    boundaries.sort((a, b) => a - b);

    let curr = p0;
    let inTab = isInTab(s0 + 1e-9, regions);

    for (const s of boundaries) {
      const t = (s - s0) / edgeLen;
      const splitPt: Vec2 = { x: p0.x + t * (p1.x - p0.x), y: p0.y + t * (p1.y - p0.y) };
      segments.push({ p0: curr, p1: splitPt, isTab: inTab });
      curr = splitPt;
      inTab = isInTab(s + 1e-9, regions);
    }

    segments.push({ p0: curr, p1, isTab: inTab });
  }

  return segments;
}

/**
 * The tab that is actually LEFT STANDING by a `width` tab cut with a `diameter`
 * tool — which is not `width`.
 *
 * `TabDef.width` is the arc-length of the span the toolpath rides over at tab
 * height. At each end of that span the tool is still down at the pass depth, and
 * a cutter is not a point: its whole radius has already swept into the span. So
 * half a diameter is machined off each end and only `width - diameter` survives.
 * Vectric's tabs behave the same way and its users are told the same thing —
 * "the end mill will cut into tabs about 1/2 of its diameter" — so the parameter
 * keeps that conventional meaning rather than silently meaning something else
 * here. The correction lives in this one function instead.
 *
 * Zero or less means the tab is cut clean away. That failure is invisible from
 * everything downstream: the program still emits the bridge moves, the preview
 * still stamps them, the toolpath still says "tabs" — and nothing holds the
 * part. {@link tabWidthFor} is the other direction, and cam/lint.ts guards it.
 */
export function standingTabWidth(width: number, diameter: number): number {
  return width - diameter;
}

/**
 * Tab that a default should leave standing (mm), before the tool eats its
 * diameter out of it. 4mm holds a part through a profile pass and still snaps
 * off with a chisel.
 */
export const DEFAULT_STANDING_TAB = 4;

/**
 * The `TabDef.width` to ask for when you want `standing` mm of tab left by a
 * `diameter` tool — the inverse of {@link standingTabWidth}, and the only way a
 * default tab width should ever be chosen.
 *
 * A constant cannot do this job. The width that leaves a real tab depends
 * entirely on the cutter, so any fixed default is wrong for every tool at or
 * above it: this project shipped 4mm, which leaves nothing at all for anything
 * from a 4mm cutter upwards — i.e. for essentially every tool anyone profiles
 * with, including the ⌀6mm end mill that is the app's own default.
 */
export function tabWidthFor(diameter: number, standing: number = DEFAULT_STANDING_TAB): number {
  return diameter + standing;
}

/**
 * Whether tabs are cut at all, how their count is decided, and the Z the
 * toolpath rides at over one.
 *
 * All three were written out twice — once in `cam/gcode.ts`, which posts the
 * program, and once in `cam/stockRasterizer.ts`, which carves the 3-D preview —
 * nine near-identical lines apart from one variable name. The rasterizer's copy
 * carried the comment "Match the G-code … See cam/gcode.ts", which is the whole
 * problem stated out loud: the only thing keeping the preview and the program
 * agreeing about tab height was a note asking the next person to remember.
 *
 * Drift there has a specific shape. The preview would show tabs at one height
 * and the machine would cut them at another, and the preview is exactly where a
 * user checks whether their part is still held.
 *
 * The height is measured from the STOCK BOTTOM, not the cut floor: a through-cut
 * (depth past the stock) would otherwise sink the tab into the spoilboard,
 * holding nothing. `max` keeps a shallow profile's tab at its own floor, since
 * its cut never reaches the stock bottom.
 */
export interface TabPlan {
  /** Tabs are enabled, countable and big enough to leave material. */
  active: boolean;
  /** The count comes from `spacing` along the perimeter rather than from `count`. */
  bySpacing: boolean;
  /** Z the toolpath rides at across a tab. 0 when inactive. */
  floorZ: number;
  /** Spacing to pass to {@link computeTabRegions}, or undefined when counting. */
  spacing: number | undefined;
  /**
   * A last lap cuts the tabs off (`TabDef.removePass`). Only ever true on
   * an `active` plan: tabs that are never left standing have nothing to cut.
   */
  cutOff: boolean;
}

export function planTabs(
  tabs:
    | {
        enabled?: boolean;
        strategy?: string;
        count?: number;
        spacing?: number;
        width?: number;
        height?: number;
        removePass?: boolean;
      }
    | undefined,
  depth: number,
  stockThickness: number,
): TabPlan {
  const bySpacing = tabs?.strategy === "spacing" && (tabs.spacing ?? 0) > 0;
  const active = !!(
    tabs?.enabled &&
    ((tabs.count ?? 0) > 0 || bySpacing) &&
    (tabs.width ?? 0) > 0 &&
    (tabs.height ?? 0) > 0
  );
  return {
    active,
    bySpacing,
    floorZ: active ? Math.max(depth, -stockThickness) + (tabs?.height ?? 0) : 0,
    spacing: bySpacing ? tabs?.spacing : undefined,
    cutOff: active && tabs?.removePass === true,
  };
}

/**
 * Does the part still have its tabs when this toolpath ends? On, and not cut
 * off by a last lap (`TabDef.removePass`).
 *
 * Every check that asks "is this part still held?" reads this rather than
 * `tabs.enabled`: a removal lap turns a tabbed cut-out into one that frees the
 * part, and a check still reading `enabled` would go on calling it held — a
 * machining-after-cut-out mistake rated a warning instead of an error, a part
 * that comes loose before a flip passed as fine, a drawing check counting tabs
 * the program has just cut away.
 */
export function tabsStayOn(
  tabs: { enabled?: boolean; removePass?: boolean } | undefined,
): boolean {
  return tabs?.enabled === true && tabs.removePass !== true;
}

/**
 * The levels a tab-removal lap cuts a tab at: down from the tab's top to
 * `floor`, no slice deeper than `stepdown`, the last one at `floor` exactly.
 *
 * The lap arrives at each tab with the cutter down at full depth beside it, so
 * cutting the tab in one go would bury the whole tab height in a full-width
 * slot — a deeper cut than the operation's own step-down allows, which is the
 * number the user chose for what this cutter can take. A tab no taller than one
 * step-down is one slice, and then the lap simply runs straight through it.
 */
export function tabSliceLevels(tabTop: number, floor: number, stepdown: number): number[] {
  if (!(tabTop > floor)) return [floor];
  const step = stepdown > 0 ? stepdown : tabTop - floor;
  const out: number[] = [];
  for (let z = tabTop - step; z > floor + 1e-9; z -= step) out.push(z);
  out.push(floor);
  return out;
}

/**
 * The tabs a profile's lap along `path` rides over. `wall` is the lap along the wall when
 * `path` is a roughing lap that keeps an allowance off it, and null otherwise: worked out
 * apart, the two laps could put a tab in different places, and each cut the other's off.
 */
export function lapTabRegions(
  path: Vec2[],
  wall: Vec2[] | null,
  tabs: { count: number; width: number; spacing?: number },
  bySpacing: boolean,
  keepOut: readonly TabKeepOut[],
  toolDiameter: number,
): TabRegion[] {
  const cumLens = pathLengths(path);
  const along = (total: number) => resolveTabCount(total, tabs.count, bySpacing ? tabs.spacing : undefined);
  const count = along(cumLens[path.length]);
  if (!wall || keepOut.length > 0) return placeTabRegions(path, cumLens, count, tabs.width, keepOut, toolDiameter);
  const wallLens = pathLengths(wall);
  const onWall = evenTabs(wall, wallLens, along(wallLens[wall.length]), tabs.width, toolDiameter);
  if (onWall.moved) return sameTabsOn(path, wall, onWall.regions);
  return computeTabRegions(cumLens[path.length], count, tabs.width);
}

/**
 * Tabs shared between the loops of ONE outside-profile operation.
 *
 * Parts nested a cutter apart share a cut line: each one's lap runs half a tool
 * outside its own edge, so neighbouring laps lie on top of each other (or
 * within a cutter of it). Each loop places its tabs by its OWN perimeter, so the
 * tabs one part left on that line sat right where its neighbour's full-depth
 * pass went — and were cut away. On a real carcass sheet, three of four panels
 * were held by nothing on the last pass.
 *
 * The fix is that every loop rides over every tab placed within a cutter of
 * its path, its own and its neighbours'. Placing them needs every loop's tabs
 * before the first is cut, so a tabbed outside profile is posted twice, and
 * drawn twice in the 3D view:
 * "record" collects where each loop puts its tabs (the output is discarded),
 * "apply" posts it for real with the neighbours' tabs added. Generation is
 * deterministic, so loop k in one pass is loop k in the other.
 */
export interface TabShare {
  mode: "record" | "apply";
  /** The next loop's index; reset between the two passes. */
  next: number;
  /** Per loop index: the XY spans its own tabs ride over. */
  spans: Map<number, [Vec2, Vec2][]>;
  /** The laps recorded already: each is asked about once for every pass over it. */
  seen: WeakSet<object>;
  /** A tab closer to a path than this is one the path's cutter would eat into. */
  reach: number;
}

/** A new sharing for one operation, cut with a `diameter` tool. */
export function newTabShare(diameter: number): TabShare {
  // A neighbour tab a whole cutter away is only grazed. The margin is wider
  // than the offset engine's rounding, which put 2D-apart parts' laps a
  // hair under D apart and had them borrowing tabs across a real gap.
  return { mode: "record", next: 0, spans: new Map(), seen: new WeakSet(), reach: diameter - 0.05 };
}

/**
 * What loop `own` rides over on `path`: its own tabs, `regions`, and once every loop's are
 * known, the ones its neighbours left within a cutter of it.
 */
export function shareTabs(
  share: TabShare,
  own: number,
  path: Vec2[],
  cumLens: number[],
  regions: TabRegion[],
): TabRegion[] {
  if (share.mode === "apply") return regions.concat(borrowedTabRegions(path, cumLens, share, own));
  if (share.seen.has(path)) return regions;
  share.seen.add(path);
  const mine = share.spans.get(own) ?? [];
  for (const sg of splitPathForTabs(path, cumLens, regions)) if (sg.isTab) mine.push([sg.p0, sg.p1]);
  share.spans.set(own, mine);
  return regions;
}

/**
 * The stretches of `path`, as arc lengths, on which its cutter would eat into a tab a
 * neighbour left: beside the tab's span and nearer to it than `reach`. In any direction,
 * because a lap that turns off a shared line half way along a tab cuts the tab on its way
 * out too; only the edges running along the tab used to be looked at.
 */
function borrowedTabRegions(
  path: Vec2[],
  cumLens: number[],
  share: TabShare,
  own: number,
): TabRegion[] {
  const found: TabRegion[] = [];
  const n = path.length;
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const { x, y } of path) {
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
  }
  const by = share.reach;
  for (const [idx, spans] of share.spans) {
    if (idx === own) continue;
    for (const [a, b] of spans) {
      if (Math.max(a.x, b.x) < x0 - by || Math.min(a.x, b.x) > x1 + by) continue;
      if (Math.max(a.y, b.y) < y0 - by || Math.min(a.y, b.y) > y1 + by) continue;
      const sl = Math.hypot(b.x - a.x, b.y - a.y);
      if (sl < 1e-9) continue;
      const ux = (b.x - a.x) / sl;
      const uy = (b.y - a.y) / sl;
      for (let i = 0; i < n; i++) {
        const p0 = path[i];
        const p1 = path[(i + 1) % n];
        // Where the edge is, as parts of its length, between two lines either side.
        let lo = 0;
        let hi = 1;
        const between = (from: number, to: number, min: number, max: number): void => {
          if (Math.abs(to - from) < 1e-9) {
            if (from <= min || from >= max) hi = -1;
            return;
          }
          const t = [(min - from) / (to - from), (max - from) / (to - from)];
          lo = Math.max(lo, Math.min(...t));
          hi = Math.min(hi, Math.max(...t));
        };
        const across = (p: Vec2) => ux * (p.y - a.y) - uy * (p.x - a.x);
        between(across(p0), across(p1), -share.reach, share.reach);
        if (hi <= lo) continue;
        const along = (p: Vec2) => ux * (p.x - a.x) + uy * (p.y - a.y);
        between(along(p0), along(p1), 0, sl);
        const len = cumLens[i + 1] - cumLens[i];
        if ((hi - lo) * len > 1e-6) found.push({ sStart: cumLens[i] + lo * len, sEnd: cumLens[i] + hi * len });
      }
    }
  }
  // Round a bend the stretches beside a tab's short edges do not quite meet. Going down in a
  // gap narrower than the cutter would cut into the tab on both sides of it.
  found.sort((p, q) => p.sStart - q.sStart);
  const out: TabRegion[] = [];
  for (const r of found) {
    const last = out[out.length - 1];
    if (last && r.sStart - last.sEnd < share.reach) last.sEnd = Math.max(last.sEnd, r.sEnd);
    else out.push({ ...r });
  }
  return out;
}
