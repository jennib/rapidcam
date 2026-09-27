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
  };
}
