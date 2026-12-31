/**
 * Constraint-solve orchestration: the sequence that turns a document edit into
 * settled geometry, a status verdict, and a repaint.
 *
 * Lifted out of `App` so it can be exercised without a DOM or a canvas. That is
 * the whole point of it being a separate object: this wiring — "a variable
 * changed, so re-evaluate, solve, regenerate what went stale, solve again" — is
 * where a real bug hid behind a fully green suite. Changing stock thickness did
 * not re-drive anything bound to `stock`, and no unit test could see it because
 * the only path through the sequence ran inside a class that needed a browser to
 * construct.
 *
 * The UI is reached through {@link SolveSinks} rather than concrete widgets, so
 * a test can pass plain recording functions. Note the shape of the interface:
 * it is grouped by *fact published*, not by widget. `publishSolveStatus` feeds
 * the status bar and the design tree from one call deliberately — see its doc.
 */

import { track } from "../analytics";
import { strandedShapes } from "../generators/addedShapes";
import { regenerateStaleFeatures, regenerateStockPlacedFeatures } from "../generators/index";
import { builtinContext, type CADDocument, docGeo } from "../model/document";
import { detachedDimensions } from "../model/dimensions";
import {
  patternNeedsSync,
  patternsWithMissingBoundary,
  regenerateAllStalePatterns,
  regenerateStalePatterns,
} from "../model/patternEngine";
import { evaluateAll } from "../model/variables";
import {
  computeEntityDofStatus,
  type EntityStatusMap,
  type PinMap,
  type SolveResult,
  solve,
  solveConverged,
  solveFailureEvent,
} from "../solver/solver";

/**
 * Everything the coordinator pushes outward. Implemented by the App shell over
 * the renderer / status bar / design tree; implemented by a test over arrays.
 */
export interface SolveSinks {
  /**
   * Per-entity DOF status — drives both the geometry colour and the design
   * tree's badges. One call, so the two cannot disagree about an entity.
   */
  publishEntityStatus(status: EntityStatusMap): void;

  /**
   * The solve verdict, with whether anything ACTUALLY drawn is under-defined.
   *
   * One call feeds the status bar and the design tree's Constraints folder from
   * the same inputs. They must never render their own reading of the result, or
   * the two can contradict each other on screen.
   *
   * `anyUnderDefined` exists because a feature-only sketch (controlled geometry,
   * free solver DOF but nothing loose) should read "Fully constrained" instead
   * of contradicting its own layer-coloured parts. Definedness is reported even
   * for a drag solve: a fresh, unconstrained sketch reads "under-constrained"
   * and draws blue, per the SolidWorks model, and the status bar has to agree
   * with the geometry colour.
   *
   * Publishing unconditionally is safe because `solveStatusLabel` blanks an
   * empty canvas — it returns null when there are no solver variables. Note the
   * corollary, which is sharper than it looks: geometry pinned by a `fixed`
   * constraint contributes NO variables, so a sketch of nothing but fixed
   * geometry also reads blank, not "Fully constrained". Any test asserting the
   * bar does not say something will pass vacuously on such a document.
   */
  publishSolveStatus(res: SolveResult | null, anyUnderDefined: boolean): void;

  /**
   * Which pattern instances are stale (their source moved) and how many patterns
   * that is. The ids grey the instances; the count drives the status-bar prompt.
   */
  publishPatternStaleness(
    staleEntityIds: Set<string>,
    staleCount: number,
    blockedCount: number,
  ): void;

  /**
   * How many dimensions name a point their entity no longer has.
   *
   * Its own fact rather than a field on the solve verdict, because the two
   * disagree by design: a detached dimension contributes no residual, so the
   * solve genuinely IS converged and may genuinely read "Fully constrained".
   * That reading is correct and useless on its own — this is the line that
   * says the geometry is locked down by one fewer dimension than the drawing
   * shows.
   */
  publishDetachedDimensions(count: number): void;

  /**
   * Parts a generator rebuild kept in place that came out bigger than the space
   * they were put in (see CADDocument.outgrownParts), each as its entity ids.
   * Called once, after the solve that follows the rebuild; the app decides
   * whether they crowd anything and offers to nest again.
   */
  partsOutgrown(parts: string[][]): void;

  /**
   * Shapes added to a generated part that a rebuild left on nothing (see
   * CADDocument.addedToCheck). Called once, after the solve that follows it.
   */
  shapesStranded(ids: string[]): void;

  /**
   * Generated parts that a stock or variable change rebuilt without something they
   * need, by feature id (see CADDocument.problemsToTell). Called once, after the
   * solve that follows it.
   */
  partProblems(featureIds: string[]): void;

  requestRender(): void;

  /** Open a history entry, so a regeneration is undoable as one step. */
  pushHistory(): void;
}

export class SolveCoordinator {
  private lastResult: SolveResult | null = null;
  private stalePatternIds: Set<string> = new Set();
  /** Patterns whose confining panel no longer resolves; regenerating cannot fix these. */
  private blockedPatternIds: Set<string> = new Set();

  /**
   * Entity DOF status from the last COMMITTED solve. Cached rather than derived
   * on demand because a drag deliberately reuses it: recomputing per frame would
   * both cost time on the hot path and answer against half-dragged geometry.
   */
  private lastStatus: EntityStatusMap = new Map();

  /** Whether the last committed solve converged, so only the TRANSITION is reported. */
  private lastConverged = true;

  private autoRegenerating = false;

  /**
   * The document is captured once and never reassigned — `App` builds one
   * `CADDocument` and every load mutates it in place via `restore()`/`clear()`,
   * so holding the reference here cannot go stale.
   */
  constructor(
    private readonly doc: CADDocument,
    private readonly sinks: SolveSinks,
  ) {}

  /** Latest committed solve result, or null before the first solve. */
  get result(): SolveResult | null {
    return this.lastResult;
  }

  /** Remaining degrees of freedom; `Infinity` until the first solve lands. */
  get dof(): number {
    if (!this.lastResult) return Infinity;
    return this.lastResult.dof;
  }

  /** How many patterns are currently stale. */
  get staleCount(): number {
    return this.stalePatternIds.size;
  }

  /**
   * Patterns that cannot regenerate because the panel confining them is gone.
   * Counted apart from `staleCount` because regenerating will never clear them —
   * the reference has to be restored or dropped.
   */
  get blockedCount(): number {
    return this.blockedPatternIds.size;
  }

  /**
   * Evaluate variables and settle the geometry.
   *
   * A drag passes `pins`, and a pinned solve is explicitly NOT committed: it
   * does not become `result`, does not re-derive entity status, does not touch
   * pattern staleness, and is never reported as a health event. Mid-drag
   * non-convergence is normal and transient.
   */
  run(pins?: PinMap): void {
    evaluateAll(
      this.doc.variables,
      this.doc.dimensions,
      this.doc.displayUnit,
      builtinContext(this.doc),
      this.doc.operations,
    );
    let res = solve(this.doc, pins);
    // Joints follow their panels, mid-drag too: it is arithmetic per joint.
    this.doc.syncJoints();

    if (!pins) {
      if (!this.autoRegenerating && this.doc.patterns.length) {
        this.autoRegenerating = true;
        try {
          if (regenerateStalePatterns(this.doc, true)) {
            res = solve(this.doc);
            this.doc.syncJoints();
          }
        } finally {
          this.autoRegenerating = false;
        }
      }
      this.lastResult = res;
      this.lastStatus = computeEntityDofStatus(this.doc, res);
      this.updatePatternStaleness();
      // Only on a settled solve, never mid-drag: this walks every dimension's
      // anchors, and a drag re-solves on every pointer move. Nothing can detach
      // a dimension DURING a drag anyway — the entity swap that does it
      // (applyRotate rebuilding a rectangle as a polyline) lands as one edit.
      this.sinks.publishDetachedDimensions(
        detachedDimensions(this.doc.dimensions, docGeo(this.doc)).length,
      );
      this.reportHealth(res);
    }

    // Published on every solve, drags included. Mid-drag this re-publishes the
    // SAME map object, which the design tree diffs away and the renderer
    // assigns over itself — so a drag costs nothing here.
    this.sinks.publishEntityStatus(this.lastStatus);
    const anyUnderDefined = [...this.lastStatus.values()].some((s) => s === "under-defined");
    // A drag solve counts equations, not rank, to stay cheap — so the figure on
    // screen mid-drag would jump whenever a sketch has a redundant constraint.
    // Show the last committed count; nothing about the freedoms changes mid-drag.
    const shown = pins && this.lastResult ? { ...res, dof: this.lastResult.dof } : res;
    this.sinks.publishSolveStatus(shown, anyUnderDefined);
    this.sinks.requestRender();

    // After the geometry has settled, never mid-drag: a drag rebuilds nothing,
    // and a prompt is no use while the pointer is down.
    if (!pins && this.doc.outgrownParts.length > 0) {
      const parts = this.doc.outgrownParts;
      this.doc.outgrownParts = [];
      this.sinks.partsOutgrown(parts);
    }
    if (!pins && this.doc.addedToCheck.length > 0) {
      const ids = strandedShapes(this.doc, this.doc.addedToCheck);
      this.doc.addedToCheck = [];
      if (ids.length > 0) this.sinks.shapesStranded(ids);
    }
    if (!pins && this.doc.problemsToTell.length > 0) {
      const ids = [...new Set(this.doc.problemsToTell)];
      this.doc.problemsToTell = [];
      this.sinks.partProblems(ids);
    }
  }

  /**
   * A variable was committed (name/value/delete). Re-evaluate variables and
   * solve so any variable-driven dimensions move their geometry into place, then
   * regenerate any pattern OR generator feature that became stale — whether its
   * count/spacing/param expression changed or (for patterns) its source moved —
   * and solve again to refresh. All inside the history transaction the
   * VariablesBar already opened, so one undo reverts the edit and the regen
   * together. The guard keeps a regen's emitChange from recursing back in.
   */
  onVariablesChanged(): void {
    this.run(); // re-evaluates variables/dimensions and settles geometry
    if (this.autoRegenerating) return;
    this.autoRegenerating = true;
    try {
      const p = regenerateStalePatterns(this.doc);
      const f = regenerateStaleFeatures(this.doc);
      if (p || f) this.run();
    } finally {
      this.autoRegenerating = false;
    }
    this.doc.emitChange();
  }

  /**
   * The stock changed — its thickness, or the blank's size/position.
   *
   * Everything `onVariablesChanged` does (the stock is a value dimensions, CAM
   * depths and generator expressions all reference), PLUS a rebuild of every
   * feature that placed itself against the blank. That second half cannot be
   * folded into the staleness check: where the blank sits is not one of a
   * feature's params, so `isFeatureStale` is blind to it by construction.
   *
   * Without this a clamp keeps the position the blank had when it was inserted —
   * still drawn, still flagged as workholding, still fed to the collision check,
   * and describing a setup that no longer exists.
   */
  onStockChanged(): void {
    if (this.autoRegenerating) {
      this.onVariablesChanged();
      return;
    }
    this.autoRegenerating = true;
    try {
      if (regenerateStockPlacedFeatures(this.doc)) this.run();
    } finally {
      this.autoRegenerating = false;
    }
    this.onVariablesChanged();
  }

  /** Rebuild every stale pattern from its current source, as one undo step. */
  regenerateStale(): void {
    if (this.stalePatternIds.size === 0) return;
    this.sinks.pushHistory();
    regenerateAllStalePatterns(this.doc, this.stalePatternIds);
    this.run();
    this.doc.emitChange();
  }

  private updatePatternStaleness(): void {
    // Report the same unresolved changes that would prevent posting.
    const stale = new Set<string>();
    for (const pat of this.doc.patterns) {
      if (patternNeedsSync(this.doc, pat)) stale.add(pat.id);
    }
    this.stalePatternIds = stale;
    this.blockedPatternIds = new Set(patternsWithMissingBoundary(this.doc).map((p) => p.id));

    const staleInstanceIds = new Set<string>();
    for (const pat of this.doc.patterns) {
      if (stale.has(pat.id)) {
        for (const inst of pat.instanceIds) for (const id of inst) staleInstanceIds.add(id);
      }
    }
    this.sinks.publishPatternStaleness(staleInstanceIds, stale.size, this.blockedPatternIds.size);
  }

  /**
   * Report a sketch that stopped solving.
   *
   * A failed solve is the strongest quality signal this app has and it is
   * otherwise invisible after the fact — the user sees red geometry, fixes or
   * undoes it, and nothing records that it happened.
   *
   * The edge-triggering decision lives in `solveFailureEvent` (pure, tested);
   * this keeps only the previous-state bookkeeping. Drag solves (`pins`) never
   * reach here — mid-drag non-convergence is normal and transient.
   */
  private reportHealth(res: SolveResult): void {
    const payload = solveFailureEvent(res, this.lastConverged, {
      entities: this.doc.entities.length,
      constraints: this.doc.constraints.length,
      dimensions: this.doc.dimensions.length,
    });
    if (payload) track("solve_unconverged", payload);
    this.lastConverged = solveConverged(res);
  }
}
