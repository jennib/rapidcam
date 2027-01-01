/**
 * Headless pattern application & regeneration — no DOM, so it's unit-testable
 * and shared by the pattern dialogs (create / re-apply) and the app's
 * stale-pattern regeneration.
 *
 * Regeneration is STABLE: instances are addressed by a structural key
 * (linear → "row,col", circular → "k") and reconciled against the existing
 * copies. A surviving key keeps its instance entities (same ids, geometry
 * refreshed in place); a new key spawns copies; a dropped key removes only its
 * copies. So references to surviving copies (constraints, dimensions, CAM ops)
 * survive a count/spacing change, and growing 5→10 keeps the first copies intact.
 */

import { builtinContext, type CADDocument } from "./document";
import type { Entity, EntityId } from "./entities";
import { applyFlipH, applyFlipV, applyRotate, selectionBounds } from "../core/transform";
import { rectInsidePolygon } from "../core/polygon";
import type { Vec2 } from "../core/vec2";
import { PolylineEntity, RectEntity } from "./entities";
import { varMap } from "./variables";
import { evalExpr } from "../core/expr";
import { type CAMOperation, regionRefBaseId } from "../cam/types";
import {
  type PatternDef,
  type LinearPatternDef,
  type CircularPatternDef,
  type HexPatternDef,
  type LinearPatternParams,
  type CircularPatternParams,
  type HexPatternParams,
  makeLinearPattern,
  makeCircularPattern,
  makeHexPattern,
  computeSourceSnapshot,
  assertNeverPattern,
  keepFollowingPattern,
  patternFamilies,
  patternKeys,
  rememberPatternKeys,
} from "./patterns";

/**
 * A pattern kind paired with params of that kind — everything the resolvers and
 * step builders need, without the identity fields. Written as a distributive
 * conditional so it picks up a new PatternDef variant automatically, and so a
 * PatternDef is itself assignable to it.
 */
type ShapeOf<T> = T extends PatternDef ? Pick<T, "kind" | "params"> : never;
export type PatternShape = ShapeOf<PatternDef>;

interface Step {
  key: string;
  copies: Entity[];
}

// ---------------------------------------------------------------------------
// Expression resolution — refresh the numeric caches from *Expr fields against
// the document's current variables. The engine is the source of truth at
// create / regen / load time, so a pattern always reflects the latest variable
// values (including its count).

function resolveExpr(
  expr: string | undefined,
  cached: number,
  vm: ReadonlyMap<string, number>,
): number {
  if (!expr) return cached;
  const v = evalExpr(expr, vm);
  return v !== null && Number.isFinite(v) ? v : cached; // keep last good value on a bad/unknown expr
}

function resolveLinearParams(doc: CADDocument, p: LinearPatternParams): LinearPatternParams {
  const vm = varMap(doc.variables, builtinContext(doc));
  return {
    ...p,
    countX: Math.max(1, Math.round(resolveExpr(p.countXExpr, p.countX, vm))),
    countY: Math.max(1, Math.round(resolveExpr(p.countYExpr, p.countY, vm))),
    spacingX: resolveExpr(p.spacingXExpr, p.spacingX, vm),
    spacingY: resolveExpr(p.spacingYExpr, p.spacingY, vm),
  };
}

function resolveCircularParams(doc: CADDocument, p: CircularPatternParams): CircularPatternParams {
  const vm = varMap(doc.variables, builtinContext(doc));
  return { ...p, count: Math.max(2, Math.round(resolveExpr(p.countExpr, p.count, vm))) };
}

function resolveHexParams(doc: CADDocument, p: HexPatternParams): HexPatternParams {
  const vm = varMap(doc.variables, builtinContext(doc));
  return {
    ...p,
    cols: Math.max(1, Math.round(resolveExpr(p.colsExpr, p.cols, vm))),
    rows: Math.max(1, Math.round(resolveExpr(p.rowsExpr, p.rows, vm))),
    spacing: resolveExpr(p.spacingExpr, p.spacing, vm),
  };
}

/**
 * `shape` with its expression-driven params re-resolved against the document's
 * current variables. One of only two places that dispatch on kind (the other is
 * {@link stepSpecs}); a new kind reddens both until it is handled.
 */
function resolveShape(doc: CADDocument, shape: PatternShape): PatternShape {
  switch (shape.kind) {
    case "linear":
      return { kind: "linear", params: resolveLinearParams(doc, shape.params) };
    case "circular":
      return { kind: "circular", params: resolveCircularParams(doc, shape.params) };
    case "hex":
      return { kind: "hex", params: resolveHexParams(doc, shape.params) };
    default:
      return assertNeverPattern(shape);
  }
}

// ---------------------------------------------------------------------------
// Boundary

/**
 * A pattern's confining shape as a polygon.
 *
 *   null      — the pattern has no boundary; every step is generated.
 *   "missing" — it names one that is gone, or that is no longer a closed shape.
 *
 * "missing" is deliberately NOT the same as null. Treating a vanished boundary
 * as "no boundary" would quietly generate every copy the panel used to hold
 * back, and the drawing would look plausible while cutting motifs off the part.
 * A stale reference here silently re-pointing is exactly how this repo cut the
 * wrong letter once already.
 */
export function boundaryPolygonFor(doc: CADDocument, pat: PatternDef): Vec2[] | "missing" | null {
  if (pat.boundaryId === undefined) return null;
  const ent = doc.entities.find((e) => e.id === pat.boundaryId);
  if (!ent) return "missing";
  const poly = closedOutline(ent);
  return poly ?? "missing";
}

/** The closed outline of an entity usable as a boundary, or null if it has none. */
export function closedOutline(ent: Entity): Vec2[] | null {
  if (ent instanceof RectEntity) return ent.outlinePoints();
  if (ent instanceof PolylineEntity && ent.closed) return ent.outlinePoints();
  return null;
}

/** The polygon for a boundary id being applied right now, or null for none. */
function boundaryFor(doc: CADDocument, boundaryId: EntityId | undefined): Vec2[] | null {
  if (boundaryId === undefined) return null;
  const ent = doc.entities.find((e) => e.id === boundaryId);
  return ent ? closedOutline(ent) : null;
}

/** Patterns whose boundary reference no longer resolves. The UI warns on these. */
export function patternsWithMissingBoundary(doc: CADDocument): PatternDef[] {
  return doc.patterns.filter((p) => boundaryPolygonFor(doc, p) === "missing");
}

// ---------------------------------------------------------------------------
// Public API

export function createLinearPattern(
  doc: CADDocument,
  sourceIds: EntityId[],
  params: LinearPatternParams,
  boundaryId?: EntityId,
): LinearPatternDef {
  const boundary = boundaryFor(doc, boundaryId);
  const p = resolveLinearParams(doc, params);
  const steps = buildSteps(resolveSources(doc, sourceIds), { kind: "linear", params: p }, boundary);
  const instanceIds = steps.map((s) => addCopies(doc, s.copies));
  return doc.addPattern({
    ...makeLinearPattern(sourceIds, instanceIds, p),
    boundaryId,
    instanceKeys: steps.map((s) => s.key),
  });
}

export function regenerateLinearPattern(
  doc: CADDocument,
  pat: PatternDef,
  params: LinearPatternParams,
): void {
  regenerate(doc, pat, { kind: "linear", params });
}

export function createCircularPattern(
  doc: CADDocument,
  sourceIds: EntityId[],
  params: CircularPatternParams,
  boundaryId?: EntityId,
): CircularPatternDef {
  const boundary = boundaryFor(doc, boundaryId);
  const p = resolveCircularParams(doc, params);
  const steps = buildSteps(
    resolveSources(doc, sourceIds),
    { kind: "circular", params: p },
    boundary,
  );
  const instanceIds = steps.map((s) => addCopies(doc, s.copies));
  return doc.addPattern({
    ...makeCircularPattern(sourceIds, instanceIds, p),
    boundaryId,
    instanceKeys: steps.map((s) => s.key),
  });
}

export function regenerateCircularPattern(
  doc: CADDocument,
  pat: PatternDef,
  params: CircularPatternParams,
): void {
  regenerate(doc, pat, { kind: "circular", params });
}

/**
 * Re-apply new params to an existing pattern: resolve the expressions, rebuild
 * every step from live source geometry, and reconcile against the copies already
 * in the document so surviving keys keep their ids.
 */
function regenerate(doc: CADDocument, pat: PatternDef, shape: PatternShape): boolean {
  const sources = resolveSources(doc, pat.sourceIds);
  if (sources.length === 0) return false;
  const boundary = boundaryPolygonFor(doc, pat);
  // A boundary that no longer resolves stops the regenerate dead. Carrying on
  // with `null` would re-generate every copy the panel was holding back, and the
  // only visible sign would be a drawing that suddenly has more in it.
  // patternsWithMissingBoundary() is how the UI says so out loud.
  if (boundary === "missing") return false;
  const resolved = resolveShape(doc, shape);
  const steps = buildSteps(sources, resolved, boundary, pat);
  const instanceIds = reconcile(doc, pat, keyMap(doc, pat), steps);
  if (pat.kind !== "hex")
    pat.copySnapshot = computeSourceSnapshot(doc.entities, instanceIds.flat());
  const sourceSnapshot = computeSourceSnapshot(doc.entities, pat.sourceIds, pat.boundaryId);
  doc.updatePattern(pat.id, {
    instanceIds,
    instanceKeys: steps.map((s) => s.key),
    params: resolved.params,
    sourceSnapshot,
  });
  return true;
}

/**
 * Re-apply a pattern using its own stored params, reporting whether it actually
 * changed. Every stale-pattern path funnels through here. A PatternDef is
 * already a PatternShape, so this needs no dispatch on kind.
 */
function regenerateStored(doc: CADDocument, pat: PatternDef): boolean {
  return regenerate(doc, pat, pat);
}

export function createHexPattern(
  doc: CADDocument,
  sourceIds: EntityId[],
  params: HexPatternParams,
  boundaryId?: EntityId,
): HexPatternDef {
  const boundary = boundaryFor(doc, boundaryId);
  const p = resolveHexParams(doc, params);
  const steps = buildSteps(resolveSources(doc, sourceIds), { kind: "hex", params: p }, boundary);
  const instanceIds = steps.map((s) => addCopies(doc, s.copies));
  const snap = computeSourceSnapshot(doc.entities, sourceIds, boundaryId);
  return doc.addPattern({
    ...makeHexPattern(sourceIds, instanceIds, p, snap),
    boundaryId,
    instanceKeys: steps.map((s) => s.key),
  });
}

export function regenerateHexPattern(
  doc: CADDocument,
  pat: PatternDef,
  params: HexPatternParams,
): void {
  regenerate(doc, pat, { kind: "hex", params });
}

/**
 * The copies a pattern WOULD produce for `shape`, built from live source
 * geometry but never added to the document — the dialogs' live ghost.
 *
 * Deliberately routed through the same resolveShape() and buildSteps() the
 * commit path uses, so what the preview draws and what Apply writes cannot
 * drift apart. A preview that lies about where the tool goes is worse than no
 * preview at all.
 */
export function previewPatternCopies(
  doc: CADDocument,
  sourceIds: EntityId[],
  shape: PatternShape,
  boundaryId?: EntityId,
  existing?: PatternDef,
): Entity[] {
  const sources = resolveSources(doc, sourceIds);
  if (sources.length === 0) return [];
  const boundary = boundaryFor(doc, boundaryId);
  return buildSteps(sources, resolveShape(doc, shape), boundary, existing).flatMap(
    (step) => step.copies,
  );
}

/**
 * Re-apply all patterns whose instances are stale relative to current source
 * geometry / params. Safe with an empty set (no-op). Caller does pushHistory()
 * before and solve()/emitChange() after.
 */
export function regenerateAllStalePatterns(doc: CADDocument, staleIds: Set<string>): boolean {
  let changed = false;
  for (const pat of [...doc.patterns]) {
    if (staleIds.has(pat.id) && regenerateStored(doc, pat)) changed = true;
  }
  return changed;
}

/**
 * Up to 3.4.0 a toolpath on ANY shape of a pattern cut EVERY shape of it, and a picked
 * area followed no pattern. Now each follows the copies of just what it names. So that a
 * finished design still cuts the same, the toolpaths of such a file are made to name what
 * they cut then:
 * - a shape the toolpath did not name is named, unless it has a toolpath of its own. That
 *   exception is the fault the rule was changed for: a groove's pocket also cleared the
 *   part's whole outline, and the outline's profile ran round the groove.
 * - a toolpath with picked areas in a pattern does not follow it.
 */
function keepOlderTargets(doc: CADDocument): void {
  const ops = doc.operations;
  const named = ops.map((op) => new Set([...op.entityIds, ...(op.islandIds ?? [])]));
  const follows = (op: CAMOperation) => op.followPattern !== false && !op.regions?.length;
  const additions = ops.map((op, at) => {
    const add = new Set<EntityId>();
    if (!follows(op)) return add;
    const reached = new Set(op.entityIds);
    for (const pat of doc.patterns) {
      const members = [...pat.sourceIds, ...pat.instanceIds.flat()];
      if (!members.some((id) => reached.has(id))) continue;
      for (const id of members) reached.add(id);
      for (const family of patternFamilies(pat)) {
        const spokenFor = ops.some(
          (other, i) => (i === at || follows(other)) && family.some((id) => named[i].has(id)),
        );
        if (!spokenFor) add.add(family[0]);
      }
    }
    return add;
  });
  const members = new Set(doc.patterns.flatMap((p) => [...p.sourceIds, ...p.instanceIds.flat()]));
  ops.forEach((op, i) => {
    op.entityIds.push(...additions[i]);
    const loops = op.regions?.flatMap((r) => r.containingLoops.flat()) ?? [];
    if (loops.some((id) => members.has(id) || members.has(regionRefBaseId(id))))
      op.followPattern = false;
  });
}

/**
 * True if a pattern's expression-driven params resolve to something other than
 * its cached values — i.e. a referenced variable changed. Patterns with no
 * `*Expr` are never param-stale (resolved === cached).
 */
export function isParamStale(doc: CADDocument, pat: PatternDef): boolean {
  // Every resolver spreads the stored params and overwrites only the fields it
  // resolves from an expression, so both objects carry the same keys and the
  // untouched ones compare equal by value. Comparing generically means a new
  // pattern kind gets staleness detection without adding a branch here.
  const resolved = new Map<string, unknown>(Object.entries(resolveShape(doc, pat).params));
  const cached = new Map<string, unknown>(Object.entries(pat.params));
  return [...resolved].some(([k, v]) => v !== cached.get(k));
}

/**
 * True if a pattern's source geometry has moved since the instances were last
 * applied (its snapshot no longer matches). Patterns without a snapshot (legacy)
 * are never source-stale.
 */
export function isSourceStale(doc: CADDocument, pat: PatternDef): boolean {
  return (
    pat.sourceSnapshot !== undefined &&
    // The boundary must be hashed here exactly as it was when the snapshot was
    // taken, or a bounded pattern reads as permanently stale and regenerates on
    // every commit.
    computeSourceSnapshot(doc.entities, pat.sourceIds, pat.boundaryId) !== pat.sourceSnapshot
  );
}

/** Only a whole group has implicit membership. Never infer it by overlap. */
export function masterAdditions(doc: CADDocument, pat: PatternDef): string[] {
  const group = pat.masterGroupId && doc.groups.find((g) => g.id === pat.masterGroupId);
  if (!group) return [];
  const sources = new Set(pat.sourceIds);
  const extra = group.entityIds.filter((id) => !sources.has(id) && id !== pat.boundaryId);
  if (!extra.length) return [];
  const eligible = new Set(
    doc.entities.filter((e) => !e.isConstruction && !doc.layerFor(e).fixture).map((e) => e.id),
  );
  return extra.filter((id) => eligible.has(id) && !doc.isLinkedCopy(id));
}

export function patternNeedsSync(doc: CADDocument, pat: PatternDef): boolean {
  return (
    pat.instanceIds.some((row) => row.length !== pat.sourceIds.length) ||
    isParamStale(doc, pat) ||
    isSourceStale(doc, pat) ||
    masterAdditions(doc, pat).length > 0 ||
    (pat.copySnapshot !== undefined &&
      computeSourceSnapshot(doc.entities, pat.instanceIds.flat()) !== pat.copySnapshot)
  );
}

/**
 * A pattern from before copies followed their master by themselves, whose master was
 * moved and whose copies were left where they stood. They stay there, as that version
 * left them, until the pattern is regenerated: moving them on open, or at the next edit
 * of anything, would change what a finished design cuts. Such a pattern is the only one
 * with no `copySnapshot`, and regenerating gives it one. A shape added to the master
 * ends it, for the copies have to get that shape too.
 */
export function keepsOlderPlaces(pat: PatternDef): boolean {
  return (
    pat.kind !== "hex" &&
    pat.copySnapshot === undefined &&
    pat.instanceIds.every((row) => row.length === pat.sourceIds.length)
  );
}

/** Whether a linked pattern has to be regenerated before it is cut as it is set. */
export function linkedPatternNeedsSync(doc: CADDocument, pat: PatternDef): boolean {
  return pat.kind !== "hex" && !keepsOlderPlaces(pat) && patternNeedsSync(doc, pat);
}

export function regenerateStalePatterns(doc: CADDocument, linkedOnly = false): boolean {
  let changed = false;
  // A downstream pattern may appear before its parent in imported files.
  const pending = new Set(doc.patterns);
  function visit(pat: PatternDef) {
    if (!pending.delete(pat)) return;
    if (linkedOnly && (pat.kind === "hex" || keepsOlderPlaces(pat))) return;
    for (const parent of pending) {
      if (
        parent.instanceIds.some((row) =>
          row.some((id) => pat.sourceIds.includes(id) || pat.boundaryId === id),
        )
      )
        visit(parent);
    }
    if (
      !doc.patterns.includes(pat) ||
      !patternNeedsSync(doc, pat) ||
      boundaryPolygonFor(doc, pat) === "missing"
    )
      return;
    pat.sourceIds.push(...masterAdditions(doc, pat));
    // Only count work that HAPPENED. Reporting a refusal as a change told the
    // caller its command had done something, and the status bar went on saying
    // the pattern was stale — a button that reports success and changes nothing.
    if (regenerateStored(doc, pat)) changed = true;
  }
  for (const pat of pending) visit(pat);
  return changed;
}

export function suppressInstance(doc: CADDocument, pat: PatternDef, index: number): void {
  const key = patternStepKeys(doc, pat)[index];
  if (key === undefined || boundaryPolygonFor(doc, pat) === "missing") return;
  pat.suppressedKeys = [...(pat.suppressedKeys ?? []), key];
  regenerateStored(doc, pat);
}

export function addMasterShapes(doc: CADDocument, pat: PatternDef, ids: string[]): void {
  if (boundaryPolygonFor(doc, pat) === "missing") return;
  const additions = [...new Set(ids)].filter(
    (id) =>
      !pat.sourceIds.includes(id) &&
      id !== pat.boundaryId &&
      !doc.isLinkedCopy(id) &&
      doc.entities.some((e) => e.id === id),
  );
  if (!additions.length) return;
  pat.sourceIds.push(...additions);
  regenerateStored(doc, pat);
}

/**
 * Reconcile patterns right after a file loads: if a pattern's stored
 * `instanceIds` don't match the count its (expression-driven) params resolve to —
 * the classic hand- or AI-authored mismatch — regenerate it so the document is
 * self-consistent. Well-formed files (RapidCAM's own output) are untouched: the
 * count already matches, so nothing regenerates. Source staleness is NOT checked
 * here (geometry loads as-saved), preserving any deliberately positioned copies.
 */
export function reconcileLoadedPatterns(doc: CADDocument): void {
  // Patterns saved since 3.4.0 carry at least one of these two. A file is saved whole,
  // so one pattern that does speaks for all of them.
  const older = !doc.patterns.some((p) => p.instanceKeys || p.copySnapshot !== undefined);
  if (older) keepOlderTargets(doc);
  for (const pat of [...doc.patterns]) {
    // Upgrade the old DOF-only checksum only if it matches. If it does not, the
    // master was moved and the copies were not: see keepsOlderPlaces.
    if (
      pat.copySnapshot === undefined &&
      (pat.sourceSnapshot === undefined ||
        pat.sourceSnapshot ===
          computeSourceSnapshot(doc.entities, pat.sourceIds, pat.boundaryId, true))
    ) {
      pat.sourceSnapshot = computeSourceSnapshot(doc.entities, pat.sourceIds, pat.boundaryId);
      doc.initializePatternLinks(pat);
    }
    const boundary = boundaryPolygonFor(doc, pat);
    if (boundary === "missing") continue;
    const steps = buildSteps(
      resolveSources(doc, pat.sourceIds),
      resolveShape(doc, pat),
      boundary,
      pat,
    );
    const stale = isParamStale(doc, pat);
    if (!stale && pat.instanceIds.length === steps.length) {
      const keys = steps.map((step) => step.key);
      if (!patternKeys(pat)) {
        // Saved where nothing else would say that the targets have been read (see
        // `older` above), or the next open would add to them again.
        if (pat.copySnapshot === undefined) pat.instanceKeys = keys;
        else rememberPatternKeys(pat, keys);
      }
      continue;
    }
    // Earlier versions saved manual deletions as a subset of the structural
    // keys with the original counts. Preserve the drawing instead of adding
    // cuts. Unkeyed count mismatches still get the usual load-time repair.
    const keys = pat.instanceKeys;
    if (!stale && keys && keys.length === pat.instanceIds.length && keys.length < steps.length) {
      const expected = new Set(steps.map((step) => step.key));
      if (keys.every((key) => expected.delete(key))) {
        doc.removePattern(pat.id);
        continue;
      }
    }
    regenerateStored(doc, pat);
  }
}

// ---------------------------------------------------------------------------
// Step specs — the single source of truth for instance ordering and keys.
//
// One builder per kind returns the ordered list of steps: each step's structural
// key, and the transform that places a copy at it. Spawning copies and rebuilding
// the key → ids map both read this one list, so the map cannot drift out of step
// with the geometry it addresses — they used to be two hand-mirrored loops kept
// in sync by a comment.

interface StepSpec {
  key: string;
  place: (copies: Entity[]) => void;
}

function stepSpecs(shape: PatternShape): StepSpec[] {
  switch (shape.kind) {
    case "linear":
      return linearStepSpecs(shape.params);
    case "circular":
      return circularStepSpecs(shape.params);
    case "hex":
      return hexStepSpecs(shape.params);
    default:
      return assertNeverPattern(shape);
  }
}

function linearStepSpecs(p: LinearPatternParams): StepSpec[] {
  const specs: StepSpec[] = [];
  for (let row = 0; row < p.countY; row++) {
    for (let col = 0; col < p.countX; col++) {
      if (row === 0 && col === 0) continue;
      const d = { x: col * p.spacingX, y: row * p.spacingY };
      // Odd index = the reflected one, so the source's own cell is never
      // mirrored and a mirrored pattern still starts from what you drew.
      const flipX = p.mirrorCols === true && col % 2 === 1;
      const flipY = p.mirrorRows === true && row % 2 === 1;
      specs.push({
        key: `${row},${col}`,
        place: (copies) => {
          for (const c of copies) c.translate(d);
          if (!flipX && !flipY) return;
          // About the copy's OWN bounds, measured after the move: reflecting
          // about the lattice line instead would throw a motif narrower than
          // its cell across into the neighbouring one.
          const b = selectionBounds(copies);
          if (!b) return;
          if (flipX) applyFlipH(copies, (b.min.x + b.max.x) / 2);
          if (flipY) applyFlipV(copies, (b.min.y + b.max.y) / 2);
        },
      });
    }
  }
  return specs;
}

function circularStepSpecs(p: CircularPatternParams): StepSpec[] {
  const step = p.totalAngle / p.count;
  const specs: StepSpec[] = [];
  for (let k = 1; k < p.count; k++) {
    specs.push({ key: `${k}`, place: (copies) => applyRotate(copies, p.cx, p.cy, k * step) });
  }
  return specs;
}

/**
 * A 60-degree staggered lattice. Alternate rows (or columns) shift by half a
 * pitch, and the pitch ACROSS the stagger is spacing*sqrt(3)/2 — the height of
 * an equilateral triangle of side `spacing`. That is what makes every placement
 * equidistant from all six of its neighbours rather than merely offset.
 */
function hexStepSpecs(p: HexPatternParams): StepSpec[] {
  const across = (p.spacing * Math.sqrt(3)) / 2;
  const specs: StepSpec[] = [];
  for (let row = 0; row < p.rows; row++) {
    for (let col = 0; col < p.cols; col++) {
      if (row === 0 && col === 0) continue;
      const d =
        p.orientation === "row"
          ? { x: col * p.spacing + (row % 2 === 1 ? p.spacing / 2 : 0), y: row * across }
          : { x: col * across, y: row * p.spacing + (col % 2 === 1 ? p.spacing / 2 : 0) };
      specs.push({
        key: `${row},${col}`,
        place: (copies) => {
          for (const c of copies) c.translate(d);
        },
      });
    }
  }
  return specs;
}

/**
 * `shape` with a gap-mode spacing turned into the step it implies.
 *
 * Done HERE, where the sources are in hand, rather than in stepSpecs which sees
 * only params — and because buildSteps is what keyMap() reads too, the keys and
 * the copies cannot disagree about how far apart they are.
 */
function withGapResolved(sources: Entity[], shape: PatternShape): PatternShape {
  if (shape.kind !== "linear" || shape.params.spacingMode !== "gap") return shape;
  const b = selectionBounds(sources);
  if (!b) return shape;
  return {
    kind: "linear",
    params: {
      ...shape.params,
      spacingX: b.max.x - b.min.x + shape.params.spacingX,
      spacingY: b.max.y - b.min.y + shape.params.spacingY,
    },
  };
}

/**
 * Duplicate the sources once per step, place each copy set, and drop the ones
 * that do not fit inside `boundary`.
 *
 * Culling happens HERE rather than after the fact, and keyMap() runs the same
 * function, so the surviving keys and the surviving copies come from one list.
 * Filtering the copies separately from the keys is exactly the drift that the
 * paired key maps used to have.
 */
function buildSteps(
  sources: Entity[],
  shape: PatternShape,
  boundary: Vec2[] | null,
  pat?: PatternDef,
): Step[] {
  const steps: Step[] = [];
  const skip = new Set([...(pat?.suppressedKeys ?? []), ...(pat?.detachedKeys ?? [])]);
  for (const spec of stepSpecs(withGapResolved(sources, shape))) {
    if (skip.has(spec.key)) continue;
    const copies = sources.map((src) => src.duplicate());
    spec.place(copies);
    if (boundary) {
      const b = selectionBounds(copies);
      if (!b || !rectInsidePolygon(b, boundary)) continue;
    }
    steps.push({ key: spec.key, copies });
  }
  return steps;
}

/**
 * Rebuild the structural-key → instance-ids map for an existing pattern from its
 * CURRENT (pre-update) params, so the keys line up with how the instances were
 * last spawned.
 */
function keyMap(doc: CADDocument, pat: PatternDef): Map<string, EntityId[]> {
  const map = new Map<string, EntityId[]>();
  const keys =
    patternKeys(pat) ??
    (() => {
      const boundary = boundaryPolygonFor(doc, pat);
      const sources = resolveSources(doc, pat.sourceIds);
      return buildSteps(sources, pat, boundary === "missing" ? null : boundary, pat).map(
        (s) => s.key,
      );
    })();
  keys.forEach((key, i) => {
    if (i < pat.instanceIds.length) map.set(key, pat.instanceIds[i]);
  });
  return map;
}

// ---------------------------------------------------------------------------
// Reconciliation

function reconcile(
  doc: CADDocument,
  pat: PatternDef,
  oldMap: Map<string, EntityId[]>,
  steps: Step[],
): EntityId[][] {
  const used = new Set<EntityId>();
  // Replacements are in-place and additions only append until pruning.
  const positions = new Map(doc.entities.map((e, i) => [e.id, i]));
  const instanceIds = steps.map((step) => {
    const existing = oldMap.get(step.key);
    if (existing && existing.length <= step.copies.length) {
      // Surviving key: refresh geometry in place, keep ids.
      return step.copies.map((copy, i) => {
        const id = existing[i];
        if (id === undefined) return addCopies(doc, [copy])[0];
        doc.replaceInstanceEntity(id, copy, positions.get(id) ?? -1);
        used.add(id);
        return id;
      });
    }
    // New key (or source-count change): spawn fresh copies.
    return addCopies(doc, step.copies);
  });

  // Remove any old instance entities whose key no longer exists.
  const removed: EntityId[] = [];
  for (const ids of pat.instanceIds) {
    for (const id of ids) if (!used.has(id)) removed.push(id);
  }
  if (removed.length) {
    keepFollowingPattern(
      doc.operations,
      pat,
      new Set(removed),
      new Set(doc.entities.map((e) => e.id)),
      doc.patterns,
    );
    doc.batchRemove(removed, pat);
  }

  return instanceIds;
}

// ---------------------------------------------------------------------------
// Helpers

function resolveSources(doc: CADDocument, ids: EntityId[]): Entity[] {
  const index = ids.length > 8 ? new Map(doc.entities.map((e) => [e.id, e])) : null;
  return ids
    .map((id) => (index ? index.get(id) : doc.entities.find((e) => e.id === id)))
    .filter(Boolean) as Entity[];
}

function addCopies(doc: CADDocument, copies: Entity[]): EntityId[] {
  return copies.map((c) => {
    // Generated siblings are outside the master block even when editing it.
    // addPattern/updatePattern publishes the completed table in one change.
    doc.entities.push(c);
    return c.id;
  });
}

// ---------------------------------------------------------------------------
// Rigid turns — keeping a definition in step when its geometry is moved whole

/**
 * The quarter-turns (degrees) a pattern's definition can follow EXACTLY.
 *
 * A linear step pattern can take any: a turn swaps its axes and flips the sign
 * of one spacing. A circular pattern's centre is just a point to carry. The
 * other two cannot point "the other way":
 *
 *   - a gap-spaced linear pattern steps by the motif's own size PLUS the gap,
 *     which is positive whatever the gap, so no turn but 0 can be written;
 *   - a hex lattice has one spacing for both axes, and its stagger always runs
 *     +X / +Y, so only a half-turn (every offset negated) fits.
 *
 * The nester only offers a part the turns all its patterns can follow. A turn
 * outside this list would leave a definition that regenerates into a different
 * layout from the one on the part — a miscut no outline check can see.
 */
export function patternTurns(pat: PatternDef): number[] {
  switch (pat.kind) {
    case "linear":
      return pat.params.spacingMode === "gap" ? [0] : [0, 90, 180, 270];
    case "circular":
      return [0, 90, 180, 270];
    case "hex":
      return [0, 180];
    default:
      return assertNeverPattern(pat);
  }
}

/**
 * The structural key of every instance, in `instanceIds` order. Take it BEFORE
 * moving the geometry and hand it to {@link turnPattern}: the keys depend on
 * the definition as it was, and a bounded pattern's culling on where its
 * boundary sat.
 */
export function patternStepKeys(doc: CADDocument, pat: PatternDef): string[] {
  return [...keyMap(doc, pat).keys()];
}

/** `-(e)`, or `e` back again when it already was one: repeated turns don't nest. */
function negateExpr(e: string | undefined): string | undefined {
  if (e === undefined) return undefined;
  const t = e.trim();
  if (t.startsWith("-(") && t.endsWith(")")) {
    // Only when the outer parens are ONE pair: "-(a) + (b)" is not a negation.
    let depth = 0;
    let wraps = true;
    for (let i = 1; i < t.length; i++) {
      if (t[i] === "(") depth++;
      else if (t[i] === ")") depth--;
      if (depth === 0 && i < t.length - 1) {
        wraps = false;
        break;
      }
    }
    if (wraps) return t.slice(2, -1);
  }
  return `-(${t})`;
}

/** Drop the keys whose value is undefined, so a turned definition saves as cleanly as a drawn one. */
function compact<T extends object>(o: T): T {
  for (const k of Object.keys(o) as (keyof T)[]) if (o[k] === undefined) delete o[k];
  return o;
}

/**
 * Bring a pattern's definition along with a rigid move of ALL its geometry —
 * sources, copies and boundary — by a quarter-turn about (0,0) followed by
 * `tf`'s translation. `tf` maps a pre-move point to where it went.
 *
 * Linear patterns swap axes on an odd quarter (countX ↔ countY, mirrorCols ↔
 * mirrorRows) with one spacing negated, and their instances are re-ordered to
 * match the new row-major keys, so every copy keeps its id. Expressions follow:
 * a negated spacing expression becomes `-(expr)` and still reads its variable.
 *
 * Returns false, changing nothing, when the turn is not one
 * {@link patternTurns} allows or the copies no longer line up with the keys;
 * the caller must then stop treating the geometry as a pattern.
 */
export function turnPattern(
  doc: CADDocument,
  pat: PatternDef,
  angleDeg: number,
  tf: (p: Vec2) => Vec2,
  oldKeys: readonly string[],
): boolean {
  const q = ((Math.round(angleDeg / 90) % 4) + 4) % 4;
  if (!patternTurns(pat).includes(q * 90)) return false;
  if (oldKeys.length !== pat.instanceIds.length) return false;
  const idsByNewKey = new Map<string, EntityId[]>();
  const swapKey = pat.kind === "linear" && q % 2 === 1;
  oldKeys.forEach((k, i) => {
    const nk = swapKey ? k.split(",").reverse().join(",") : k;
    idsByNewKey.set(nk, pat.instanceIds[i]);
  });

  let params: PatternDef["params"];
  switch (pat.kind) {
    case "linear": {
      const p = pat.params;
      if (q === 0) params = { ...p };
      else if (q === 2)
        params = {
          ...p,
          spacingX: -p.spacingX,
          spacingY: -p.spacingY,
          spacingXExpr: negateExpr(p.spacingXExpr),
          spacingYExpr: negateExpr(p.spacingYExpr),
        };
      else {
        // (x, y) → (−y, x) on a quarter, (y, −x) on three: the old X steps run
        // along the new Y, the old Y steps along the new X, one of them reversed.
        const ccw = q === 1;
        params = {
          ...p,
          countX: p.countY,
          countY: p.countX,
          countXExpr: p.countYExpr,
          countYExpr: p.countXExpr,
          spacingX: ccw ? -p.spacingY : p.spacingY,
          spacingXExpr: ccw ? negateExpr(p.spacingYExpr) : p.spacingYExpr,
          spacingY: ccw ? p.spacingX : -p.spacingX,
          spacingYExpr: ccw ? p.spacingXExpr : negateExpr(p.spacingXExpr),
          mirrorCols: p.mirrorRows,
          mirrorRows: p.mirrorCols,
        };
      }
      break;
    }
    case "circular": {
      const c = tf({ x: pat.params.cx, y: pat.params.cy });
      params = { ...pat.params, cx: c.x, cy: c.y };
      break;
    }
    case "hex":
      params =
        q === 0
          ? { ...pat.params }
          : {
              ...pat.params,
              spacing: -pat.params.spacing,
              spacingExpr: negateExpr(pat.params.spacingExpr),
            };
      break;
    default:
      return assertNeverPattern(pat);
  }
  compact(params);

  const turned = { ...pat, params } as PatternDef;
  const boundary = boundaryPolygonFor(doc, turned);
  if (boundary === "missing") return false;
  if (swapKey) {
    const swap = (k: string) => k.split(",").reverse().join(",");
    turned.detachedKeys = pat.detachedKeys?.map(swap);
    turned.suppressedKeys = pat.suppressedKeys?.map(swap);
  }
  const newKeys = buildSteps(resolveSources(doc, pat.sourceIds), turned, boundary, turned).map(
    (s) => s.key,
  );
  if (newKeys.length !== oldKeys.length) return false;
  const instanceIds: EntityId[][] = [];
  for (const k of newKeys) {
    const ids = idsByNewKey.get(k);
    if (!ids) return false;
    instanceIds.push(ids);
  }
  // Turning the sheet moves master and copies alike: neither is brought up to date.
  const older = keepsOlderPlaces(pat);
  const sourceSnapshot = older
    ? pat.sourceSnapshot
    : computeSourceSnapshot(doc.entities, pat.sourceIds, pat.boundaryId);
  if (pat.kind !== "hex" && !older)
    pat.copySnapshot = computeSourceSnapshot(doc.entities, instanceIds.flat());
  if (swapKey) {
    pat.detachedKeys = turned.detachedKeys;
    pat.suppressedKeys = turned.suppressedKeys;
  }
  doc.updatePattern(pat.id, { params, instanceIds, instanceKeys: newKeys, sourceSnapshot });
  return true;
}
