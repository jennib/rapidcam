import type { Vec2 } from "../core/vec2";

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
  const half = tabWidth / 2;
  const spacing = totalLength / count;
  const regions: TabRegion[] = [];
  for (let i = 0; i < count; i++) {
    const center = spacing * (i + 0.5);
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
 * With no joints it is {@link computeTabRegions}: tabs spaced evenly round the
 * whole outline, exactly as every unjointed file has always cut.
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
  if (keepOut.length === 0) return computeTabRegions(total, count, tabWidth);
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
  const room = spans.reduce((a, sp) => a + 1 + Math.floor((sp.hi - sp.lo) / (1.5 * tabWidth)), 0);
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
