/**
 * What the renderer needs to draw a two-file compare.
 *
 * Kept out of renderer.ts because the shell builds it (it owns the second
 * document the "before" geometry comes from) and the renderer only reads it.
 */

import type { Bounds, Entity, EntityId } from "../model/entities";

/** The diff class of an entity present in the CURRENT document. */
export type DrawnDiffClass = "added" | "changed" | "unchanged";

export interface DiffView {
  /**
   * Class of every entity in the open document. An entity missing from this map
   * is `unchanged` — but the map is built complete, so a miss means the compare
   * and the document have drifted apart, not that nothing happened.
   */
  classOf: ReadonlyMap<EntityId, DrawnDiffClass>;
  /** Entities the BEFORE file has and this one does not. Drawn solid red. */
  removed: readonly Entity[];
  /**
   * The before-state of each changed entity, keyed by its id in the open
   * document. Drawn DASHED red — same hue as `removed`, because "this is the old
   * one" is the same idea, and dashed because it is still here rather than gone.
   */
  before: ReadonlyMap<EntityId, Entity>;
  /** Per-class visibility, driven by the compare bar's toggles. */
  show: Record<"added" | "removed" | "changed" | "unchanged", boolean>;
  /**
   * The change the list is currently sitting on. Clouded whatever its size and
   * whatever else is on screen — this one is clouded because you asked where it
   * is, not because it is too small to see, so neither the 4 px threshold nor
   * the count cap applies to it.
   */
  focused: ReadonlySet<EntityId>;
}

/**
 * Revision clouds: when a change needs one, how big, and when to give up.
 *
 * These are the rules the compare view rests on, so they live here as plain
 * functions rather than inside a private draw method — the reasoning is derived
 * from measurements and deserves a test, and a canvas is a poor place to assert
 * one.
 */

/**
 * Screen distance, in px, above which a change needs no cloud.
 *
 * Derived: geometry strokes at 1.5–2 px, so two outlines closer than about twice
 * that overlap and read as one thick line. Below this a change cannot be seen
 * however it is coloured; above it, it can, and a cloud is decoration.
 */
export const DIFF_OBVIOUS_PX = 4;
/** Cloud radius bounds, px: big enough to spot, small enough to sit in an array. */
export const DIFF_CLOUD_MIN_PX = 14;
export const DIFF_CLOUD_MAX_PX = 60;
/**
 * Above this many clouds on screen, draw none.
 *
 * A cloud points at the change you would otherwise miss; when every shape in an
 * array has shifted by a hair there is nothing to point at, and forty clouds
 * turn the canvas into wallpaper with the geometry lost inside it. Measured on a
 * 40-instance array nudged 0.2 mm. The compare bar's count carries that case.
 */
export const DIFF_CLOUD_MAX_COUNT = 12;

/** Diagonal of a bounds in screen px. */
function diagPx(b: Bounds, scale: number): number {
  return Math.hypot(b.max.x - b.min.x, b.max.y - b.min.y) * scale;
}

/**
 * The largest screen-space movement of any edge of the bounding box.
 *
 * Whole-bounds rather than per-vertex, because it must work for every entity
 * type including text and images — and because an edit that leaves the bounding
 * box alone (a vertex sliding along its own edge) is exactly the kind that stays
 * invisible and earns a cloud.
 */
export function boundsDeltaPx(before: Bounds, after: Bounds, scale: number): number {
  return (
    Math.max(
      Math.abs(before.min.x - after.min.x),
      Math.abs(before.min.y - after.min.y),
      Math.abs(before.max.x - after.max.x),
      Math.abs(before.max.y - after.max.y),
    ) * scale
  );
}

/**
 * Does this change need a cloud at this zoom?
 *
 * `before` is absent for an addition or a removal, where there is no pair to
 * compare: the entity's own size stands in, because a new 0.5 mm hole is just as
 * easy to miss as a 0.2 mm move.
 */
export function needsCloud(before: Bounds | undefined, after: Bounds, scale: number): boolean {
  const delta = before ? boundsDeltaPx(before, after, scale) : diagPx(after, scale);
  return delta < DIFF_OBVIOUS_PX;
}

/** Cloud radius for an entity's bounds at this zoom, in screen px. */
export function cloudRadiusPx(b: Bounds, scale: number): number {
  return Math.min(DIFF_CLOUD_MAX_PX, Math.max(DIFF_CLOUD_MIN_PX, diagPx(b, scale) / 2 + 10));
}

/** Whether a set of that many clouds still points at anything. */
export function cloudsWorthDrawing(n: number): boolean {
  return n > 0 && n <= DIFF_CLOUD_MAX_COUNT;
}
