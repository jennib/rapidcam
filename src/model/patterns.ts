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

import { regionRefBaseId, type RegionRef } from "../cam/types";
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
  /** Structural step keys, in instanceIds order (optional for older files). */
  instanceKeys?: string[];
  suppressedKeys?: string[];
  detachedKeys?: string[];
  masterGroupId?: string;
  copySnapshot?: number;
  excludedOpIds?: string[];
  machiningOrder?: "operation" | "instance" | "tool";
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
  return {
    id: uniqueId("pat"),
    kind: "linear",
    sourceIds: [...sourceIds],
    instanceIds,
    params,
    sourceSnapshot,
  };
}

export function makeCircularPattern(
  sourceIds: EntityId[],
  instanceIds: EntityId[][],
  params: CircularPatternParams,
  sourceSnapshot?: number,
): CircularPatternDef {
  return {
    id: uniqueId("pat"),
    kind: "circular",
    sourceIds: [...sourceIds],
    instanceIds,
    params,
    sourceSnapshot,
  };
}

export function makeHexPattern(
  sourceIds: EntityId[],
  instanceIds: EntityId[][],
  params: HexPatternParams,
  sourceSnapshot?: number,
): HexPatternDef {
  return { id: uniqueId("pat"), kind: "hex", sourceIds, instanceIds, params, sourceSnapshot };
}

// Older files may lack persisted step keys. Cache their resolved keys without
// rewriting a well-formed file merely because it was opened. History clones
// carry the cache as well; a real pattern edit persists the new keys.
const legacyKeys = new WeakMap<PatternDef, string[]>();
export const patternKeys = (p: PatternDef): string[] | undefined =>
  p.instanceKeys ?? legacyKeys.get(p);
export function rememberPatternKeys(p: PatternDef, keys: string[]): void {
  if (p.instanceKeys) p.instanceKeys = [...keys];
  else legacyKeys.set(p, [...keys]);
}

export function clonePatternDef<T extends PatternDef>(p: T): T {
  const copy = {
    ...p,
    sourceIds: [...p.sourceIds],
    ...(p.suppressedKeys && { suppressedKeys: [...p.suppressedKeys] }),
    ...(p.detachedKeys && { detachedKeys: [...p.detachedKeys] }),
    ...(p.excludedOpIds && { excludedOpIds: [...p.excludedOpIds] }),
    instanceIds: p.instanceIds.map((inst) => [...inst]),
    ...(p.instanceKeys ? { instanceKeys: [...p.instanceKeys] } : {}),
    params: { ...p.params },
    // The spread copies `kind` verbatim, so the result is the same variant as
    // the input. TypeScript can't see that through a spread of a generic, hence
    // the cast; it is the only thing keeping the variant here.
  } as T;
  const cached = legacyKeys.get(p);
  if (cached) legacyKeys.set(copy, [...cached]);
  return copy;
}

/**
 * Compute a 32-bit fingerprint of the source entities' current DOF geometry.
 * Used to detect when instances are stale after source entities have moved.
 */
export function computeSourceSnapshot(
  entities: Entity[],
  sourceIds: EntityId[],
  boundaryId?: EntityId,
  legacy = false,
): number {
  let h = 0x811c9dc5; // FNV-32 offset basis
  // The boundary is hashed alongside the sources, so MOVING or RESIZING the
  // panel makes the pattern source-stale and re-culls on the next regenerate.
  // Without it, dragging the boundary would leave copies hanging outside it.
  const index = sourceIds.length > 8 ? new Map(entities.map((e) => [e.id, e])) : null;
  for (const id of boundaryId === undefined ? sourceIds : [...sourceIds, boundaryId]) {
    const ent = index ? index.get(id) : entities.find((e) => e.id === id);
    if (!ent) continue;
    // The solver exposes only the largest fillet. A smaller corner or a
    // change of corner style still changes the shape sent to CAM.
    const extra = legacy
      ? ""
      : JSON.stringify(
          [
            ent.type,
            ent.layerId,
            ent.isConstruction,
            "cornerRadii" in ent ? ent.cornerRadii : null,
            "cornerTypes" in ent ? ent.cornerTypes : null,
            "fontId" in ent ? ent.fontId : null,
            "align" in ent ? ent.align : null,
            "text" in ent ? ent.text : null,
            "closed" in ent ? ent.closed : null,
          ],
          (_, v) => (v instanceof Map ? [...v] : v),
        );
    for (let i = 0; i < extra.length; i++) h = Math.imul(h, 0x01000193) ^ extra.charCodeAt(i);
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

/** One family per source: index i in every instance is a copy of source i. */
export function patternFamilies(pat: PatternDef): EntityId[][] {
  return pat.sourceIds.map((source, i) => [
    source,
    ...pat.instanceIds.flatMap((row) => (row.length === pat.sourceIds.length ? [row[i]] : [])),
  ]);
}

/** Expand only the corresponding copies, never unrelated shapes in the motif. */
export function expandPatternIds(
  ids: readonly EntityId[],
  patterns: readonly PatternDef[],
): EntityId[] {
  const result = new Set(ids);
  const families = patterns.flatMap(patternFamilies);
  // A pattern may itself be made from another pattern's member. Follow those
  // links independently of the order in which the definitions were stored.
  let size: number;
  do {
    size = result.size;
    for (const family of families) {
      if (family.some((id) => result.has(id))) for (const id of family) result.add(id);
    }
  } while (result.size !== size);
  return [...result];
}

/** Canonical identity of a picked face, independent of loop ordering. */
function regionKey(ref: RegionRef): string {
  return JSON.stringify(ref.containingLoops.map((loop) => JSON.stringify([...loop].sort())).sort());
}

function regionBase(id: string, known: ReadonlySet<string>): string {
  return known.has(id) ? id : regionRefBaseId(id);
}

/** Map all pieces of each loop together, from a single instance to another.
 * A closed loop that combines patterned and fixed edges cannot safely be
 * replicated; a separate fixed enclosing loop (e.g. the panel) can stay put.
 */
function regionMapper(
  ref: RegionRef,
  pat: PatternDef,
  known: ReadonlySet<string>,
  context: readonly PatternDef[],
) {
  const rows = [pat.sourceIds, ...pat.instanceIds.filter((r) => r.length === pat.sourceIds.length)];
  const members = new Set([...pat.sourceIds, ...pat.instanceIds.flat()]);
  const loops = ref.containingLoops.map((loop) => loop.map((id) => regionBase(id, known)));
  const touched = loops.flat().filter((id) => members.has(id));
  if (
    !touched.length ||
    loops.some((loop) => loop.some((id) => members.has(id)) && !loop.every((id) => members.has(id)))
  )
    return null;
  // Independent patterns have no shared structural step. Do not invent a
  // Cartesian product of their intersections, including on dissolve/shrink.
  const external = loops.flat().filter((id) => !members.has(id));
  if (
    context.some(
      (p) =>
        p !== pat &&
        external.some(
          (id) => p.sourceIds.includes(id) || p.instanceIds.some((row) => row.includes(id)),
        ),
    )
  )
    return null;
  const origin = rows.find((row) => touched.every((id) => row.includes(id)));
  if (!origin) return null; // picked across distinct instances, not a repeatable face
  const mapTo = (row: readonly string[]): RegionRef => ({
    containingLoops: ref.containingLoops.map((loop) =>
      loop.map((id) => {
        const base = regionBase(id, known);
        const i = origin.indexOf(base);
        return i < 0 ? id : row[i] + id.slice(base.length);
      }),
    ),
  });
  return { rows, mapTo };
}

/** Follow homologous picked faces, never independently expand their edges. */
export function expandPatternRegions(
  refs: RegionRef[],
  patterns: readonly PatternDef[],
  knownIds?: ReadonlySet<string>,
  context: readonly PatternDef[] = patterns,
): RegionRef[] {
  const known = new Set([
    ...(knownIds ?? []),
    ...context.flatMap((p) => [...p.sourceIds, ...p.instanceIds.flat()]),
  ]);
  const result = new Map(refs.map((ref) => [regionKey(ref), ref]));
  // One mapping already visits every sibling. A generated face may still
  // seed a different pattern, so track completion per pattern, not globally.
  const visited = new Map(patterns.map(p => [p, new Set<string>()]));
  let added = false;
  for (const [sourceKey, ref] of result) {
    for (const pat of patterns) {
      const seen = visited.get(pat)!;
      if (seen.has(sourceKey)) continue;
      const mapped = regionMapper(ref, pat, known, context);
      if (!mapped) continue;
      for (const row of mapped.rows) {
        const copy = mapped.mapTo(row);
        const key = regionKey(copy);
        seen.add(key);
        if (!result.has(key)) {
          result.set(key, copy);
          added = true;
        }
      }
    }
  }
  return added ? [...result.values()] : refs;
}

export function followsPattern(op: PatternOperation, pat: PatternDef): boolean {
  return op.followPattern !== false && !(op.id && pat.excludedOpIds?.includes(op.id));
}

type PatternOperation = {
  id?: string;
  entityIds: string[];
  islandIds?: string[];
  followPattern?: boolean;
  regions?: RegionRef[];
};

/** Preserve each individual target family when its last explicit copy goes. */
export function keepFollowingPattern(
  operations: readonly PatternOperation[],
  pat: PatternDef,
  going: ReadonlySet<string>,
  knownIds?: ReadonlySet<string>,
  context: readonly PatternDef[] = [pat],
): void {
  for (const op of operations) {
    if (!followsPattern(op, pat)) continue;
    const active = context.filter((p) => followsPattern(op, p));
    if (op.regions?.length) {
      const known = new Set([...(knownIds ?? []), ...pat.sourceIds, ...pat.instanceIds.flat()]);
      const refs = op.regions.map((ref) => {
        if (!ref.containingLoops.flat().some((id) => going.has(regionBase(id, known)))) return ref;
        return regionMapper(ref, pat, known, active)?.mapTo(pat.sourceIds) ?? ref;
      });
      op.regions = [...new Map(refs.map((ref) => [regionKey(ref), ref])).values()];
      continue;
    }
    const retain = (ids: string[]) => {
      const result = new Set(ids);
      for (const family of patternFamilies(pat)) {
        const held = family.filter((id) => result.has(id));
        if (held.length && held.every((id) => going.has(id))) result.add(family[0]);
      }
      return [...result];
    };
    op.entityIds = retain(op.entityIds);
    if (op.islandIds) op.islandIds = retain(op.islandIds);
  }
}

/** Resolve through all links before removing one pattern. Only make its
 * members explicit so unrelated patterns keep their original selections. */
export function keepPatternTargets(
  operations: readonly PatternOperation[],
  pat: PatternDef,
  knownIds?: ReadonlySet<string>,
  context: readonly PatternDef[] = [pat],
  only?: ReadonlySet<string>,
): void {
  const members = only ?? new Set([...pat.sourceIds, ...pat.instanceIds.flat()]);
  const retain = (ids: string[], active: PatternDef[]) => {
    const result = new Set(ids);
    for (const id of expandPatternIds(ids, active)) {
      if (members.has(id)) result.add(id);
    }
    return [...result];
  };
  for (const op of operations) {
    if (!followsPattern(op, pat)) continue;
    const active = context.filter((p) => followsPattern(op, p));
    if (op.regions?.length) {
      const original = new Set(op.regions);
      const known = new Set([...(knownIds ?? []), ...members]);
      op.regions = expandPatternRegions(op.regions, active, knownIds).filter(
        (ref) =>
          original.has(ref) ||
          ref.containingLoops.some((loop) => loop.some((id) => members.has(regionBase(id, known)))),
      );
      continue;
    }
    op.entityIds = retain(op.entityIds, active);
    if (op.islandIds) op.islandIds = retain(op.islandIds, active);
  }
}
