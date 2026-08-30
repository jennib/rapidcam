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
import { varMap } from "./variables";
import { evalExpr } from "../core/expr";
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
// Public API

export function createLinearPattern(
  doc: CADDocument,
  sourceIds: EntityId[],
  params: LinearPatternParams,
): LinearPatternDef {
  const p = resolveLinearParams(doc, params);
  const steps = buildSteps(resolveSources(doc, sourceIds), { kind: "linear", params: p });
  const instanceIds = steps.map((s) => addCopies(doc, s.copies));
  const snap = computeSourceSnapshot(doc.entities, sourceIds);
  return doc.addPattern(makeLinearPattern(sourceIds, instanceIds, p, snap));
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
): CircularPatternDef {
  const p = resolveCircularParams(doc, params);
  const steps = buildSteps(resolveSources(doc, sourceIds), { kind: "circular", params: p });
  const instanceIds = steps.map((s) => addCopies(doc, s.copies));
  const snap = computeSourceSnapshot(doc.entities, sourceIds);
  return doc.addPattern(makeCircularPattern(sourceIds, instanceIds, p, snap));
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
function regenerate(doc: CADDocument, pat: PatternDef, shape: PatternShape): void {
  const sources = resolveSources(doc, pat.sourceIds);
  if (sources.length === 0) return;
  const resolved = resolveShape(doc, shape);
  const instanceIds = reconcile(doc, keyMap(pat), buildSteps(sources, resolved));
  const sourceSnapshot = computeSourceSnapshot(doc.entities, pat.sourceIds);
  doc.updatePattern(pat.id, { instanceIds, params: resolved.params, sourceSnapshot });
}

/**
 * Re-apply a pattern using its own stored params. Every stale-pattern path
 * funnels through here. A PatternDef is already a PatternShape, so this needs no
 * dispatch on kind.
 */
function regenerateStored(doc: CADDocument, pat: PatternDef): void {
  regenerate(doc, pat, pat);
}

export function createHexPattern(
  doc: CADDocument,
  sourceIds: EntityId[],
  params: HexPatternParams,
): HexPatternDef {
  const p = resolveHexParams(doc, params);
  const steps = buildSteps(resolveSources(doc, sourceIds), { kind: "hex", params: p });
  const instanceIds = steps.map((s) => addCopies(doc, s.copies));
  const snap = computeSourceSnapshot(doc.entities, sourceIds);
  return doc.addPattern(makeHexPattern(sourceIds, instanceIds, p, snap));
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
): Entity[] {
  const sources = resolveSources(doc, sourceIds);
  if (sources.length === 0) return [];
  return buildSteps(sources, resolveShape(doc, shape)).flatMap((step) => step.copies);
}

/**
 * Re-apply all patterns whose instances are stale relative to current source
 * geometry / params. Safe with an empty set (no-op). Caller does pushHistory()
 * before and solve()/emitChange() after.
 */
export function regenerateAllStalePatterns(doc: CADDocument, staleIds: Set<string>): void {
  for (const pat of [...doc.patterns]) {
    if (staleIds.has(pat.id)) regenerateStored(doc, pat);
  }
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
    computeSourceSnapshot(doc.entities, pat.sourceIds) !== pat.sourceSnapshot
  );
}

/**
 * Regenerate every pattern that is stale for ANY reason — its count/spacing
 * expression resolves differently (a variable changed) OR its source geometry
 * moved. Used on a deliberate variable commit so the copies follow both the
 * count and a variable-driven source move. Returns whether anything changed;
 * the caller owns the history transaction and re-solves afterwards.
 */
export function regenerateStalePatterns(doc: CADDocument): boolean {
  let changed = false;
  for (const pat of [...doc.patterns]) {
    if (!isParamStale(doc, pat) && !isSourceStale(doc, pat)) continue;
    regenerateStored(doc, pat);
    changed = true;
  }
  return changed;
}

/** Number of instance steps a pattern should have for the given resolved params. */
function expectedStepCount(resolved: PatternShape): number {
  return stepSpecs(resolved).length;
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
  for (const pat of [...doc.patterns]) {
    const mismatch = pat.instanceIds.length !== expectedStepCount(resolveShape(doc, pat));
    if (!mismatch && !isParamStale(doc, pat)) continue;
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

/** Duplicate the sources once per step and place each copy set. */
function buildSteps(sources: Entity[], shape: PatternShape): Step[] {
  return stepSpecs(shape).map((spec) => {
    const copies = sources.map((src) => src.duplicate());
    spec.place(copies);
    return { key: spec.key, copies };
  });
}

/**
 * Rebuild the structural-key → instance-ids map for an existing pattern from its
 * CURRENT (pre-update) params, so the keys line up with how the instances were
 * last spawned.
 */
function keyMap(pat: PatternDef): Map<string, EntityId[]> {
  const map = new Map<string, EntityId[]>();
  stepSpecs(pat).forEach((spec, i) => {
    if (i < pat.instanceIds.length) map.set(spec.key, pat.instanceIds[i]);
  });
  return map;
}

// ---------------------------------------------------------------------------
// Reconciliation

function reconcile(doc: CADDocument, oldMap: Map<string, EntityId[]>, steps: Step[]): EntityId[][] {
  const used = new Set<EntityId>();
  const instanceIds = steps.map((step) => {
    const existing = oldMap.get(step.key);
    if (existing && existing.length === step.copies.length) {
      // Surviving key: refresh geometry in place, keep ids.
      return step.copies.map((copy, i) => {
        const id = existing[i];
        doc.replaceInstanceEntity(id, copy);
        used.add(id);
        return id;
      });
    }
    // New key (or source-count change): spawn fresh copies.
    return addCopies(doc, step.copies);
  });

  // Remove any old instance entities whose key no longer exists.
  const removed: EntityId[] = [];
  for (const ids of oldMap.values()) {
    for (const id of ids) if (!used.has(id)) removed.push(id);
  }
  if (removed.length) doc.batchRemove(removed);

  return instanceIds;
}

// ---------------------------------------------------------------------------
// Helpers

function resolveSources(doc: CADDocument, ids: EntityId[]): Entity[] {
  return ids.map((id) => doc.entities.find((e) => e.id === id)).filter(Boolean) as Entity[];
}

function addCopies(doc: CADDocument, copies: Entity[]): EntityId[] {
  return copies.map((c) => {
    doc.add(c);
    return c.id;
  });
}
