/**
 * Parametric pattern definitions.
 *
 * A PatternDef records:
 *   - which entities are the "source" (the original selection)
 *   - which entity ID groups were generated as copies (one group per step)
 *   - the parameters used to create them
 *
 * Patterns are REGENERATABLE: re-opening the dialog deletes the existing copies
 * and recreates them from the live source geometry with the updated parameters.
 * Spacing fields accept numeric expressions that can reference document variables.
 */

import type { EntityId, Entity } from "./entities";
import { uniqueId } from "./ids";

export interface LinearPatternParams {
  countX: number; // resolved cache of countXExpr (whole number, ≥1)
  countY: number;
  /**
   * How far apart the copies go, in mm. What the number MEANS depends on
   * {@link spacingMode}: a centre-to-centre step by default, or the clear gap
   * between one copy and the next.
   */
  spacingX: number;
  spacingY: number;
  countXExpr?: string; // optional variable expression, e.g. "tabs" or "n + 1"
  countYExpr?: string;
  spacingXExpr?: string; // optional variable expression, e.g. "pitch"
  spacingYExpr?: string;
  /**
   * Mirror every other column / row, so alternate copies meet their neighbour
   * as a reflection rather than a repeat — the chevron a decorative panel wants
   * out of one drawn motif. Each copy is reflected about ITS OWN cell centre,
   * so it stays inside the cell the grid gave it whatever the motif's size.
   *
   * Optional: absent means false, so every pattern written before this existed
   * still loads as the plain repeat it was.
   */
  mirrorCols?: boolean;
  mirrorRows?: boolean;
  /**
   * What `spacingX`/`spacingY` measure.
   *
   *   "step" (or absent) — centre to centre, the distance each copy moves.
   *   "gap"             — the clear space BETWEEN copies. The step is then the
   *                       motif's own width/height plus the gap, so a gap of 0
   *                       tiles seamlessly.
   *
   * Gap is resolved against the source geometry at build time rather than being
   * converted to a step when you type it. That is the difference that matters:
   * resize the motif and a gapped pattern stays gapped, where a converted one
   * would silently start overlapping or leaving a hole.
   *
   * Absent means "step", so every pattern written before this loads unchanged.
   */
  spacingMode?: "step" | "gap";
}

export interface CircularPatternParams {
  count: number; // resolved cache of countExpr (whole number, ≥2)
  cx: number; // rotation centre X (mm)
  cy: number; // rotation centre Y (mm)
  totalAngle: number; // radians — 2π means full circle
  countExpr?: string; // optional variable expression
}

/**
 * A 60-degree staggered lattice — what CAD and perforated-sheet catalogues call
 * a staggered array, and what everyone else calls hexagonal. Every placement
 * sits at one vertex of a triangular grid, so each has six equidistant
 * neighbours at `spacing`.
 *
 * `spacing` is the CENTRE-TO-CENTRE pitch between nearest neighbours, matching
 * how a perforated sheet is specified. The row pitch is not a second free
 * parameter: it is `spacing * sqrt(3)/2`, and letting it be typed separately
 * would let you enter a lattice that is not hexagonal at all.
 */
export interface HexPatternParams {
  cols: number; // resolved cache of colsExpr (whole number, >= 1)
  rows: number;
  spacing: number; // mm, centre-to-centre between nearest neighbours
  /**
   * Which axis staggers. "row" offsets alternate ROWS by half a pitch (the
   * perforated-sheet default); "column" offsets alternate COLUMNS instead,
   * turning the lattice through 90 degrees.
   */
  orientation: "row" | "column";
  colsExpr?: string;
  rowsExpr?: string;
  spacingExpr?: string;
}

/** The fields every pattern kind carries, whatever its params. */
interface PatternDefBase {
  id: string;
  /** The original entity IDs (not touched when re-applying). */
  sourceIds: EntityId[];
  /** One sub-array per generated instance (step), each listing that step's entity IDs. */
  instanceIds: EntityId[][];
  /**
   * A closed shape the pattern is confined to: copies whose motif does not fit
   * wholly inside it are not generated at all.
   *
   * Whole copies are dropped, never trimmed. Every instance therefore stays a
   * true duplicate of the source, which is what stable ids, regeneration and
   * CAM-follows all rest on — and a decorative panel wants whole motifs rather
   * than half ones at its edge. Clipping is what Trim is for.
   *
   * The boundary entity is NOT part of the pattern and is never copied.
   */
  boundaryId?: EntityId;
  /**
   * Hash of the source geometry at the time the pattern was last applied.
   * Undefined for patterns created before snapshotting was introduced.
   * Used to detect when source entities have moved and instances are stale.
   */
  sourceSnapshot?: number;
}

export interface LinearPatternDef extends PatternDefBase {
  kind: "linear";
  params: LinearPatternParams;
}

export interface CircularPatternDef extends PatternDefBase {
  kind: "circular";
  params: CircularPatternParams;
}

export interface HexPatternDef extends PatternDefBase {
  kind: "hex";
  params: HexPatternParams;
}

/**
 * A pattern, discriminated by `kind`.
 *
 * This is a UNION, not one wide interface: `switch (pat.kind)` narrows
 * `pat.params` to that kind's type, so no call site needs a cast and no kind can
 * silently be handed another kind's params. Adding a variant here is what makes
 * the engine's switches stop compiling until they handle it — see
 * {@link assertNeverPattern}.
 */
export type PatternDef = LinearPatternDef | CircularPatternDef | HexPatternDef;

/** Any kind's params, for the few places that are generic over the union. */
export type PatternParams = PatternDef["params"];

/**
 * Compile-time exhaustiveness guard for a `switch (pat.kind)`. Reaching the
 * `default` branch with a real pattern is impossible unless a kind was added
 * without handling it here, which is a type error at that call site.
 */
export function assertNeverPattern(pat: never): never {
  throw new Error(`unhandled pattern kind: ${(pat as PatternDef).kind}`);
}

export function makeLinearPattern(
  sourceIds: EntityId[],
  instanceIds: EntityId[][],
  params: LinearPatternParams,
  sourceSnapshot?: number,
): LinearPatternDef {
  return { id: uniqueId("pat"), kind: "linear", sourceIds, instanceIds, params, sourceSnapshot };
}

export function makeCircularPattern(
  sourceIds: EntityId[],
  instanceIds: EntityId[][],
  params: CircularPatternParams,
  sourceSnapshot?: number,
): CircularPatternDef {
  return { id: uniqueId("pat"), kind: "circular", sourceIds, instanceIds, params, sourceSnapshot };
}

export function makeHexPattern(
  sourceIds: EntityId[],
  instanceIds: EntityId[][],
  params: HexPatternParams,
  sourceSnapshot?: number,
): HexPatternDef {
  return { id: uniqueId("pat"), kind: "hex", sourceIds, instanceIds, params, sourceSnapshot };
}

export function clonePatternDef<T extends PatternDef>(p: T): T {
  return {
    ...p,
    sourceIds: [...p.sourceIds],
    instanceIds: p.instanceIds.map((inst) => [...inst]),
    params: { ...p.params },
    // The spread copies `kind` verbatim, so the result is the same variant as
    // the input. TypeScript can't see that through a spread of a generic, hence
    // the cast; it is the only thing keeping the variant here.
  } as T;
}

/**
 * Compute a 32-bit fingerprint of the source entities' current DOF geometry.
 * Used to detect when instances are stale after source entities have moved.
 */
export function computeSourceSnapshot(
  entities: Entity[],
  sourceIds: EntityId[],
  boundaryId?: EntityId,
): number {
  let h = 0x811c9dc5; // FNV-32 offset basis
  // The boundary is hashed alongside the sources, so MOVING or RESIZING the
  // panel makes the pattern source-stale and re-culls on the next regenerate.
  // Without it, dragging the boundary would leave copies hanging outside it.
  for (const id of boundaryId === undefined ? sourceIds : [...sourceIds, boundaryId]) {
    const ent = entities.find((e) => e.id === id);
    if (!ent) continue;
    // `dragOnlyPoints` too: dragging a polybezier's HANDLE re-shapes the curve
    // without moving a single knot, so a hash over DOFs alone calls the source
    // unchanged and every copy keeps the old shape.
    for (const p of [...ent.dofPoints(), ...ent.dragOnlyPoints()]) {
      const pt = ent.getPoint(p.key);
      h = (Math.imul(h, 0x01000193) ^ (Math.round(pt.x * 1e6) | 0)) | 0;
      h = (Math.imul(h, 0x01000193) ^ (Math.round(pt.y * 1e6) | 0)) | 0;
    }
    for (const s of ent.dofScalars()) {
      h = (Math.imul(h, 0x01000193) ^ (Math.round(s.value * 1e6) | 0)) | 0;
    }
  }
  return h;
}

/**
 * Before some of a pattern's copies go: a toolpath that was following it by one of
 * those alone is given the shape they are copies of, or it would cut none of the ones
 * that stay. Not one that cuts by picked areas: that follows no pattern.
 */
export function keepFollowingPattern(
  operations: readonly { entityIds: string[]; followPattern?: boolean; regions?: readonly unknown[] }[],
  pat: PatternDef,
  going: ReadonlySet<string>,
): void {
  const members = new Set([...pat.sourceIds, ...pat.instanceIds.flat()]);
  for (const op of operations) {
    if (op.followPattern === false || op.regions?.length) continue;
    const held = new Set(op.entityIds.filter((id) => members.has(id)));
    if (held.size === 0 || ![...held].every((id) => going.has(id))) continue;
    const sources = new Set<string>();
    for (const copy of pat.instanceIds) {
      copy.forEach((id, i) => {
        if (held.has(id)) sources.add(pat.sourceIds[i] ?? pat.sourceIds[0]);
      });
    }
    op.entityIds = [...op.entityIds, ...sources];
  }
}

/**
 * Before a pattern goes away with its copies left standing: name those copies in
 * every operation that was following it. An operation is given one of them and
 * finds the rest through the pattern (cam/patternExpand.ts), so without this the
 * rest stop being cut, and nothing says so.
 */
export function keepPatternTargets(
  operations: readonly { entityIds: string[]; followPattern?: boolean }[],
  pat: PatternDef,
): void {
  const members = [...pat.sourceIds, ...pat.instanceIds.flat()];
  for (const op of operations) {
    if (op.followPattern === false || !members.some((m) => op.entityIds.includes(m))) continue;
    op.entityIds = [...new Set([...op.entityIds, ...members])];
  }
}
