import { crowds, type PartGapRule, partGapRule, snapToGap } from "../cam/partGap";
import {
  type AlignmentGuide,
  extractAlignmentTargets,
  findAlignmentGuidesForMove,
  findAlignmentGuidesForPoint,
  guidesThrough,
  findAlignmentGuidesForScale,
} from "../core/alignmentGuides";
import { distToSegment } from "../core/geom";
import {
  applyRotate,
  applyScale,
  blockIdsForDragExclude,
  dragRotation,
  editingBlockOf,
  rotateBlock,
  rotationReadout,
  selectionBounds,
  singleBlockOf,
  translateBlock,
} from "../core/transform";
import { formatLengthWithUnit } from "../core/units";
import { clone, dist, sub, type Vec2 } from "../core/vec2";
import { pickAdded, picks } from "../generators/addedShapes";
import { noteFeatureTranslation } from "../generators/index";
import { t } from "../i18n";
import { editBlockStatus, enterBlockEdit, exitBlockEdit } from "../model/blockLibrary";
import type { Geo } from "../model/constraints";
import {
  type Constraint,
  type ConstraintType,
  constraintAnchors,
  type PointRef,
  pointRefKey,
  type SegmentRef,
  seedConstraintPoints,
} from "../model/constraints";
import {
  type Dimension,
  dimensionHitDistance,
  dimensionLayout,
  dragDimensionTo,
} from "../model/dimensions";
import {
  type CADDocument,
  type DocSnapshot,
  annotationVisible,
  docGeo,
  ORIGIN_ENTITY_ID,
  STOCK_ENTITY_ID,
  stockRefEntity,
  stockSnapPoints,
} from "../model/document";
import {
  type Bounds,
  type Entity,
  type LineEntity,
  PolylineEntity,
  RectEntity,
  type SnapPoint,
  TextEntity,
} from "../model/entities";
import { carriedAlong } from "../solver/placeFirst";
import { constraintJacobianRankChange, type PinMap } from "../solver/solver";
import { buildConstraintsFor } from "../ui/constraintBar";
import { openTextDialog } from "../ui/textEditDialog";
import type { TransformBox, TransformHandle } from "../view/overlay";
import type { Viewport } from "../view/viewport";
import { ICONS } from "./icons";
import { constraintsForSnap } from "./lineTool";
import { TOOL_SHORTCUTS } from "./shortcuts";
import type { Tool, ToolContext, ToolOverlay, ToolPointerEvent } from "./tool";

const CONSTRAINT_KEYS: Record<string, ConstraintType> = {
  h: "horizontal",
  v: "vertical",
  e: "equal",
  p: "parallel",
  k: "perpendicular",
  c: "coincident",
};

type Mode =
  | "idle"
  | "maybeDragPoint"
  | "dragPoint"
  | "maybeDragEntity"
  | "dragEntity"
  | "marquee"
  | "maybeDragTransform"
  | "dragScale"
  | "dragRotate"
  | "maybeDragDimLabel"
  | "dragDimLabel"
  | "maybeDragDimLine"
  | "dragDimLine";

const DRAG_THRESHOLD_PX = 4;

/**
 * The modes that replace the tool's default status hint, and so have to put it
 * back when they end. One set, read by both exits (pointer-up and cancel) —
 * they were two hand-maintained mode lists, which is one list too many for
 * something that has to agree.
 */
const HINTED_MODES: ReadonlySet<Mode> = new Set<Mode>([
  "dragPoint",
  "dragEntity",
  "dragScale",
  "maybeDragDimLabel",
  "dragDimLabel",
  "maybeDragDimLine",
  "dragDimLine",
  // The rotate stem writes a live angle; a mode that sets a hint and is not
  // listed here leaves it on the status bar after the gesture ends.
  "dragRotate",
]);

export class SelectTool implements Tool {
  readonly id = "select";
  readonly label = "Select";
  readonly icon = ICONS.select;

  private mode: Mode = "idle";
  private downScreen: Vec2 = { x: 0, y: 0 };
  private dragStartWorld: Vec2 = { x: 0, y: 0 };
  private dragPoint: PointRef | null = null;
  /** What the dragged point was hovering over at the last move — see `tryJoinDroppedPoint`. */
  private dropSnap: SnapPoint | null = null;
  private marqueeStart: Vec2 = { x: 0, y: 0 };
  private marqueeEnd: Vec2 = { x: 0, y: 0 };

  private dragSnapshot: DocSnapshot | null = null;
  private originalBounds: Bounds | null = null;
  private activeHandleId: string | null = null;
  /**
   * The handle a press landed on, held until the gesture proves itself a drag.
   * Paired with the transform box's bounds as they were at the press — nothing
   * has moved by the time it is promoted, so this is the same value the old
   * pointer-down capture took.
   */
  private pendingHandle: TransformHandle | null = null;
  private pendingBounds: Bounds | null = null;
  /**
   * The dimension being dragged by either of its grips. ONE field, not one per
   * grip: only one drag is ever live, and two fields would have to be kept in
   * step by hand at every reset. Which grip it is, is the mode.
   */
  private dragDimId: string | null = null;
  private pickedEntId: string | null = null;
  /** One "scales uniformly" notice per scale drag, not one per pointer move. */
  private scaleWarned = false;

  // Drag snapping: the selection's snap points captured at drag start (the
  // snapshot frame the drag re-applies deltas to), the ids to exclude from
  // targets, and the currently matched target for the on-screen marker.
  private dragSnapPoints: Vec2[] = [];
  /** The room the dragged parts need for the cutter, or null when none is cut out. */
  private dragGapRule: PartGapRule | null = null;
  private dragExclude = new Set<string>();
  private dragSnapTarget: SnapPoint | null = null;
  private alignmentGuides: AlignmentGuide[] = [];
  /** True when the last drag move landed far from where the cursor asked —
   *  constraints anchored elsewhere fought the move. Reported on pointer-up. */
  private dragResisted = false;

  // Repeated-click cycling through overlapping entity bodies. When several
  // entities sit under the cursor, clicking the same spot again advances to the
  // next one so an entity hidden beneath another can still be reached.
  private cycleScreen: Vec2 | null = null;
  private cycleIds: string[] = [];
  private cycleIndex = 0;

  onPointerDown(e: ToolPointerEvent, ctx: ToolContext): void {
    if (e.button !== 0) return; // Left click only

    this.downScreen = e.screen;
    this.dragStartWorld = e.worldRaw;

    // A new geometry selection must not leave Delete targeting an old annotation.
    if ((e.ctrlKey || e.shiftKey) && (ctx.doc.selectedDimensionId || ctx.doc.selectedConstraintId)) {
      ctx.doc.clearSelection();
    }

    // 0) Ctrl+click: point selection for constraint application.
    //    Works on any entity (selected or not) — adds the entity to selection
    //    and toggles the point in doc.selectedPoints.
    //    Always returns early so a miss never falls through to entity-body
    //    selection, which would wipe selectedPoints via clearSelection().
    if (e.ctrlKey) {
      let bestRef: PointRef | null = null;
      let bestD = Infinity;
      for (const ent of ctx.doc.entities) {
        if (!ctx.doc.isPickable(ent) || ctx.doc.selectionGroupOf(ent.id)) continue;
        for (const p of ent.pickablePoints()) {
          const d = dist(e.screen, ctx.view.worldToScreen(p.pos));
          if (d < 14 && d < bestD) {
            bestRef = { entityId: ent.id, key: p.key };
            bestD = d;
          }
        }
      }
      for (const sp of stockSnapPoints(ctx.doc)) {
        const d = dist(e.screen, ctx.view.worldToScreen(sp.pos));
        if (d < 14 && d < bestD) {
          bestRef = { entityId: sp.entityId, key: sp.key! };
          bestD = d;
        }
      }
      if (bestRef) {
        const ent = ctx.doc.entities.find((x) => x.id === bestRef!.entityId);
        if (ent && !ent.selected) ent.selected = true;
        ctx.doc.togglePoint(bestRef);
        return;
      }
      // No vertex hit: try a straight side so it can be used like a line in
      // line-type constraints (parallel/perpendicular/equal/…).
      const seg = this.pickSegment(e, ctx);
      if (seg) {
        const ent = ctx.doc.entities.find((x) => x.id === seg.entityId)!;
        if (!ent.selected) ent.selected = true;
        ctx.doc.toggleSegment(seg);
        return;
      }
      const stockEdge = this.pickStockEdge(e, ctx);
      if (stockEdge) {
        ctx.doc.togglePoint(stockEdge);
        return;
      }
      return;
    }

    // 1) DOF points BEFORE transform handles.
    //
    //    These frequently sit in the same place: the transform box's scale
    //    handles are on the selection's bounding-box corners, and for a single
    //    selected line the bbox corners ARE its two endpoints — measured at
    //    0.0px apart. Handles used to be tested first, so pressing a line's
    //    endpoint started a SCALE drag and the point drag was unreachable. You
    //    could not drag a line endpoint at all unless something else was also
    //    selected to push the bbox off it.
    //
    //    Points win because this is a parametric constraint sketcher, not an
    //    Illustrator-style bounding-box editor. Every CAD in that tradition —
    //    AutoCAD grips, Fusion / SolidWorks / Onshape sketch mode — drags the
    //    point directly and makes scaling an explicit command; RapidCAM already
    //    has ScaleTool and RotateTool for that. (Illustrator and LightBurn keep
    //    both, but separate them with a node-edit MODE rather than by silently
    //    ranking one over the other, which is the thing that was wrong here.)
    //
    //    Only entity types that expose a dofPoint at a bbox corner change
    //    behaviour: lines, polylines and rects. RectEntity exposes `bl`/`tr`, so
    //    a corner drag still resizes it — through the solver rather than
    //    applyScale, which is what keeps its constraints honoured. Text and
    //    images expose no corner DOF points, so their handles are untouched. The
    //    rotate handle sits off the box entirely and is never shadowed.
    let hitPoint: PointRef | null = null;
    let hitDist = Infinity;
    for (const ent of ctx.doc.entities) {
      if (!ent.selected || !ctx.doc.isPickable(ent) || ent.locked || ctx.doc.isLinkedCopy(ent.id))
        continue;
      if (ctx.doc.selectionGroupOf(ent.id)) continue;
      // `dragOnlyPoints` are grabbable but not solver DOFs — a bezier chain's
      // handles. Drop the second list and a polybezier's curve can only be
      // moved knot by knot, never re-shaped.
      for (const p of [...ent.dofPoints(), ...ent.dragOnlyPoints()]) {
        const d = dist(e.screen, ctx.view.worldToScreen(p.pos));
        if (d < 10 && d < hitDist) {
          hitPoint = { entityId: ent.id, key: p.key };
          hitDist = d;
        }
      }
    }

    if (hitPoint) {
      const ent = ctx.doc.entities.find((x) => x.id === hitPoint!.entityId);
      if (!ent?.selected && !e.shiftKey) {
        ctx.doc.clearSelection();
        ent!.selected = true;
        ctx.doc.emitChange();
      }
      this.mode = "maybeDragPoint";
      this.dragPoint = hitPoint;
      return;
    }

    // 2) Transform handles — reached only where no DOF point claimed the press.
    if (ctx.doc.selected.length > 0) {
      const box = this.getTransformBox(ctx);
      if (box) {
        let hitHandle: TransformHandle | null = null;
        for (const h of box.handles) {
          if (dist(e.screen, ctx.view.worldToScreen(h.pos)) <= 10) {
            hitHandle = h;
            break;
          }
        }
        if (hitHandle) {
          // ARMED, not claimed. A handle is a place to start a DRAG; a click on
          // one is not a transform at all, and claiming the press outright made
          // it swallow both — the geometry under the handle became unpickable,
          // and the press still cost an undo step for a gesture that changed
          // nothing. That bites on the most ordinary CAM selection there is: the
          // corner holes of a rectangular pattern land on the bounding box's own
          // corner handles, so shift-clicking four holes selects three and the
          // fourth click silently does nothing. (Which one dies depends on the
          // order — it is whichever click lands nearest a handle of the set
          // already selected.)
          //
          // So defer, the way `maybeDragPoint`, `maybeDragEntity` and the two
          // dimension grips already do: promote on the move threshold, and let
          // pointer-up resolve a click against whatever is under the handle.
          // History moves to the promotion with it, for the reason spelled out
          // on the dimension-label grip: `pushHistory` does not dedupe.
          this.pendingHandle = hitHandle;
          this.pendingBounds = box.bounds;
          this.mode = "maybeDragTransform";
          return;
        }
      }
    }

    this.pressBelowHandles(e, ctx);
  }

  /**
   * What a press resolves to once the transform handles have passed on it.
   *
   * Split out of `onPointerDown` so pointer-up can run it for a handle press
   * that never became a drag — the click has to land on what is UNDERNEATH,
   * and that is this whole ladder (constraints, dimension grips, entity bodies,
   * inside-the-selection, marquee), not a re-implementation of part of it.
   *
   * Deliberately NOT called eagerly from the handle branch: the entity ladder
   * changes the selection at press time, which would tear down the very
   * selection the handle belongs to before a drag could scale it.
   */
  private pressBelowHandles(e: ToolPointerEvent, ctx: ToolContext): void {
    // Constraints & Dimensions
    const hitConstraint = pickConstraintAt(ctx.doc, ctx.view, e.screen);
    if (hitConstraint) {
      ctx.doc.selectConstraint(hitConstraint.id);
      return;
    }

    const geo: Geo = docGeo(ctx.doc);
    let hitLabelDim: Dimension | null = null;
    let hitDim: Dimension | null = null;
    let dimDist = Infinity;

    // Dimensions are not drawn once the view is turned (Renderer.notes), so nor are they in the way.
    const showDims = ctx.view.facing !== 0 && ctx.dimensionsVisible?.() !== false;
    for (const dim of showDims ? ctx.doc.dimensions : []) {
      if (!annotationVisible(ctx.doc, geo, dim)) continue;
      const layout = dimensionLayout(dim, geo, ctx.doc.displayUnit, ctx.view.scale);
      if (!layout) continue;
      const labelScreenDist = dist(e.screen, ctx.view.worldToScreen(layout.textPos));
      if (labelScreenDist < 12 && !hitLabelDim) hitLabelDim = dim;
      const d =
        dimensionHitDistance(dim, geo, e.worldRaw, ctx.doc.displayUnit, ctx.view.scale) *
        ctx.view.scale;
      if (d < 10 && d < dimDist) {
        hitDim = dim;
        dimDist = d;
      }
    }

    if (hitLabelDim) {
      ctx.doc.selectDimension(hitLabelDim.id);
      this.dragDimId = hitLabelDim.id;
      this.dragStartWorld = e.worldRaw;
      this.mode = "maybeDragDimLabel";
      ctx.setHint(t("toolMsgs.dimLabelDrag"));
      return;
    }

    // 2) Entity bodies. Gather every entity under the cursor (nearest first) so
    //    that repeated clicks on the same spot can cycle through a stack.
    const candidateHits = ctx.doc.entities
      .filter((ent) => ctx.doc.isPickable(ent))
      .map((ent) => ({ id: ent.id, px: ent.distanceTo(e.worldRaw) * ctx.view.scale }))
      .filter((c) => c.px < 10)
      .sort((a, b) => a.px - b.px);
    const candidates = candidateHits.map((c) => c.id);

    // A dimension line only wins when it is genuinely the nearest thing —
    // entity bodies are no longer shadowed by a looser dimension tolerance.
    const bestEntityPx = candidateHits.length > 0 ? candidateHits[0].px : Infinity;
    if (hitDim && dimDist < bestEntityPx) {
      ctx.doc.selectDimension(hitDim.id);
      // The second grip. A dimension is two things that move independently —
      // the annotation's position (this) and the text's position within it (the
      // label grip above) — so each is grabbed where you see it, the way
      // AutoCAD gives the dimension line and the text separate grips. The label
      // is tested FIRST because it sits on the shaft until it is dragged off.
      this.dragDimId = hitDim.id;
      this.dragStartWorld = e.worldRaw;
      this.mode = "maybeDragDimLine";
      ctx.setHint(t("toolMsgs.dimLineDrag"));
      return;
    }

    let hitEntId: string | null = null;
    if (candidates.length > 0) {
      const sameSpot =
        this.cycleScreen !== null && dist(e.screen, this.cycleScreen) < DRAG_THRESHOLD_PX;
      const sameStack = arraysEqual(candidates, this.cycleIds);
      // Advance only on a genuine repeat click on an unchanged stack of 2+.
      this.cycleIndex =
        sameSpot && sameStack && candidates.length > 1
          ? (this.cycleIndex + 1) % candidates.length
          : 0;
      this.cycleScreen = e.screen;
      this.cycleIds = candidates;
      hitEntId = candidates[this.cycleIndex];
    } else {
      this.cycleScreen = null;
      this.cycleIds = [];
    }

    if (hitEntId) {
      const ent = ctx.doc.entities.find((x) => x.id === hitEntId)!;
      const group = ctx.doc.selectionGroupOf(ent.id);
      const memberIds = picks(ctx.doc, ent.id);

      if (e.shiftKey) {
        if (group) {
          const groupSelected = memberIds.every(
            (id) => ctx.doc.entities.find((e) => e.id === id)?.selected,
          );
          for (const id of memberIds) {
            const ge = ctx.doc.entities.find((x) => x.id === id);
            if (ge) ge.selected = !groupSelected;
          }
        } else {
          ent.selected = !ent.selected;
        }
      } else {
        if (!ent.selected) {
          ctx.doc.clearSelection();
          if (group) {
            for (const id of memberIds) {
              const ge = ctx.doc.entities.find((x) => x.id === id);
              if (ge) ge.selected = true;
            }
          } else {
            ent.selected = true;
          }
        }
      }
      ctx.doc.emitChange();
      this.mode = "maybeDragEntity";
      this.pickedEntId = hitEntId;
      return;
    }

    // 3) Inside the selection's bounds but not on any outline: a drag moves the
    //    selection (Illustrator convention — closed shapes stay grabbable off
    //    their stroke), a plain click still clears it like empty space would.
    if (ctx.doc.selected.length > 0 && !e.shiftKey) {
      const b = selectionBounds(ctx.doc.selected);
      if (
        b &&
        e.worldRaw.x >= b.min.x &&
        e.worldRaw.x <= b.max.x &&
        e.worldRaw.y >= b.min.y &&
        e.worldRaw.y <= b.max.y
      ) {
        this.mode = "maybeDragEntity";
        this.pickedEntId = null; // click (no drag) → deselect on pointer-up
        return;
      }
    }

    // 4) Marquee.
    if (!e.shiftKey) ctx.doc.clearSelection();
    this.mode = "marquee";
    this.marqueeStart = e.worldRaw;
    this.marqueeEnd = e.worldRaw;
    ctx.requestRender();
  }

  onPointerMove(e: ToolPointerEvent, ctx: ToolContext): void {
    if (
      this.mode === "maybeDragTransform" &&
      this.pendingHandle &&
      dist(e.screen, this.downScreen) > DRAG_THRESHOLD_PX
    ) {
      // The press has proved itself a drag: now it is a transform, and only now
      // does it cost an undo step. Nothing has moved since the press, so the
      // armed bounds are still the bounds this scale must be measured against.
      ctx.pushHistory();
      this.dragSnapshot = ctx.doc.snapshot();
      this.originalBounds = this.pendingBounds;
      this.activeHandleId = this.pendingHandle.id;
      this.mode = this.pendingHandle.type === "scale" ? "dragScale" : "dragRotate";
      this.dragExclude = new Set(ctx.doc.selected.map((s) => s.id));
      for (const id of blockIdsForDragExclude(ctx.doc, ctx.doc.selected)) this.dragExclude.add(id);
      this.pendingHandle = null;
      this.pendingBounds = null;
    } else if (
      this.mode === "maybeDragPoint" &&
      dist(e.screen, this.downScreen) > DRAG_THRESHOLD_PX
    ) {
      if (ctx.currentDof() <= 0) {
        ctx.notify(t("appMsgs.cantMoveFullyConstrained"));
        this.mode = "idle";
        return;
      }
      ctx.pushHistory();
      this.dragSnapshot = ctx.doc.snapshot();
      this.mode = "dragPoint";
    } else if (
      this.mode === "maybeDragEntity" &&
      dist(e.screen, this.downScreen) > DRAG_THRESHOLD_PX
    ) {
      if (ctx.currentDof() <= 0) {
        ctx.notify(t("appMsgs.cantMoveFullyConstrained"));
        this.mode = "idle";
        return;
      }
      ctx.pushHistory();
      this.mode = "dragEntity";
      this.dragSnapshot = ctx.doc.snapshot();
      this.originalBounds = selectionBounds(ctx.doc.selected);
      // Capture the selection's snap points (in the snapshot frame the drag
      // re-applies deltas to) so the move can click onto other geometry.
      this.dragExclude = new Set(ctx.doc.selected.map((s) => s.id));
      // A dragged rigid block must not snap to its OWN reference points (keyed by
      // the group id, not the member ids) — member-only exclusion left them live
      // and made every block drag stick to itself for the first ~10px.
      for (const id of blockIdsForDragExclude(ctx.doc, ctx.doc.selected)) this.dragExclude.add(id);
      this.dragSnapPoints = selectionSnapPositions(ctx.doc);
      this.dragGapRule = partGapRule(ctx.doc, this.dragExclude);
    } else if (
      this.mode === "maybeDragDimLabel" &&
      dist(e.screen, this.downScreen) > DRAG_THRESHOLD_PX
    ) {
      // History on the threshold crossing, not on pointer-down, matching the
      // point and entity drags above: `pushHistory` does not dedupe, so pushing
      // at the press cost a wasted undo step on every click that merely
      // SELECTED a dimension.
      ctx.pushHistory();
      this.mode = "dragDimLabel";
    } else if (
      this.mode === "maybeDragDimLine" &&
      dist(e.screen, this.downScreen) > DRAG_THRESHOLD_PX
    ) {
      ctx.pushHistory();
      this.mode = "dragDimLine";
    }

    // A dimension's two grips, each moving exactly one thing.
    //
    // They used to be one gesture doing both at once: grabbing the label ran
    // `dragDimensionTo` (which sets the shaft's standoff) AND accumulated
    // `textOffset`, so a 10mm drag moved the dimension line 10mm and the label
    // 20mm — the label outran the cursor and trailed a leader back to the shaft
    // it had just left. Splitting them by WHAT YOU GRABBED, rather than by a
    // modifier, is how AutoCAD does it: the dimension line and the text carry
    // separate grips, and each drags only itself.
    if (this.mode === "dragDimLabel" && this.dragDimId) {
      const dim = ctx.doc.dimensions.find((d) => d.id === this.dragDimId);
      if (dim) {
        // The label alone. The dimension line does not move; the renderer draws
        // a leader from it out to wherever the text lands.
        const d = sub(e.worldRaw, this.dragStartWorld);
        dim.textOffset = {
          x: (dim.textOffset?.x ?? 0) + d.x,
          y: (dim.textOffset?.y ?? 0) + d.y,
        };
        this.dragStartWorld = e.worldRaw;
        ctx.requestRender();
      }
      return;
    }

    if (this.mode === "dragDimLine" && this.dragDimId) {
      const dim = ctx.doc.dimensions.find((d) => d.id === this.dragDimId);
      if (dim) {
        // The dimension itself. Slide whatever can slide along the geometry
        // first, so the offset (perpendicular standoff) is measured from where
        // the dimension is being dragged to, not where it started. Shared with
        // the dimension tool's own drag so the two cannot drift apart.
        //
        // `textOffset` is deliberately untouched: it is the text's position
        // WITHIN the dimension, so a label the user has dragged aside keeps its
        // place relative to the shaft it belongs to instead of snapping back.
        const geo: Geo = docGeo(ctx.doc);
        dragDimensionTo(dim, geo, e.worldRaw);
        this.dragStartWorld = e.worldRaw;
        ctx.requestRender();
      }
      return;
    }

    if (this.mode === "dragPoint" && this.dragPoint && this.dragSnapshot) {
      if (e.shiftKey) {
        ctx.doc.restore(this.dragSnapshot);
        const ent = ctx.doc.entities.find((x) => x.id === this.dragPoint!.entityId);
        if (ent) {
          const origPos = ent.getPoint(this.dragPoint!.key);
          const d = sub(e.world, origPos);
          for (const se of ctx.doc.selected) {
            if (ctx.doc.isMovable(se)) se.translate(d);
          }

          if (e.snap && e.snap.entityId !== ent.id) {
            const targetEnt = ctx.doc.entities.find((x) => x.id === e.snap!.entityId);
            if (ent.type === "line" && targetEnt?.type === "line") {
              const lineOrig = ent as LineEntity;
              const lineTarget = targetEnt as LineEntity;
              if (
                (this.dragPoint!.key === "a" || this.dragPoint!.key === "b") &&
                (e.snap.key === "a" || e.snap.key === "b" || e.snap.kind === "endpoint")
              ) {
                const dragDir =
                  this.dragPoint!.key === "a"
                    ? sub(lineOrig.b, lineOrig.a)
                    : sub(lineOrig.a, lineOrig.b);
                const targetKey =
                  e.snap.key ||
                  (dist(e.snap.pos, lineTarget.a) < dist(e.snap.pos, lineTarget.b) ? "a" : "b");
                const targetDir =
                  targetKey === "a"
                    ? sub(lineTarget.b, lineTarget.a)
                    : sub(lineTarget.a, lineTarget.b);

                const startAngle = Math.atan2(dragDir.y, dragDir.x);
                const targetAngle = Math.atan2(targetDir.y, targetDir.x) + Math.PI; // point away

                const unfixedSelected = ctx.doc.selected.filter((x) => ctx.doc.isMovable(x));
                applyRotate(
                  unfixedSelected,
                  e.world.x,
                  e.world.y,
                  targetAngle - startAngle,
                  (oldE, newE) => {
                    const idx = ctx.doc.entities.findIndex((x) => x.id === oldE.id);
                    if (idx >= 0) ctx.doc.entities[idx] = newE;
                  },
                );
              }
            }
          }
          ctx.solve(pinsForSelected(ctx.doc));
        }
      } else {
        this.alignmentGuides = [];
        let targetPos = e.world;
        if (!e.ctrlKey) {
          const exclude = new Set([this.dragPoint.entityId]);
          const ent = ctx.doc.entities.find((x) => x.id === this.dragPoint!.entityId);
          const otherPoints: Vec2[] = [];
          if (ent) {
            for (const p of [...ent.pickablePoints(), ...ent.dragOnlyPoints()]) {
              if (p.key !== this.dragPoint!.key) otherPoints.push(p.pos);
            }
          }
          const targets = extractAlignmentTargets(ctx.doc, exclude, otherPoints);
          const alignRes = findAlignmentGuidesForPoint(e.worldRaw, targets, ctx.view);
          const hasXAlign = alignRes.guides.some((g) => g.axis === "x");
          const hasYAlign = alignRes.guides.some((g) => g.axis === "y");
          if (!e.snap) {
            targetPos = {
              x: hasXAlign ? alignRes.snappedWorld.x : e.world.x,
              y: hasYAlign ? alignRes.snappedWorld.y : e.world.y,
            };
          }
          this.alignmentGuides = guidesThrough(alignRes.guides, targetPos);
        }
        // Remember what the point is hovering over, so the RELEASE can turn a
        // visual coincidence into a real constraint. Without this the point
        // merely lands on the same coordinates and drifts apart again the
        // moment anything else moves.
        this.dropSnap = e.snap;
        ctx.setHint(
          this.dropSnap
            ? t("toolMsgs.snappedTo", { kind: t(`snapKinds.${this.dropSnap.kind}`) })
            : this.alignmentGuides.length > 0
              ? t("toolMsgs.aligned")
              : e.ctrlKey
                ? t("toolMsgs.snappingOff")
                : null,
        );
        const pins: PinMap = new Map([[pointRefKey(this.dragPoint), targetPos]]);
        ctx.solve(pins);
        ctx.requestRender();
      }
    } else if (this.mode === "dragEntity" && this.dragSnapshot && this.originalBounds) {
      ctx.doc.restore(this.dragSnapshot);
      if (e.altKey) {
        this.alignmentGuides = [];
        const ob = this.originalBounds;
        const cx = (ob.min.x + ob.max.x) / 2;
        const cy = (ob.min.y + ob.max.y) / 2;

        const startAngle = Math.atan2(this.dragStartWorld.y - cy, this.dragStartWorld.x - cx);
        const angle = dragRotation(startAngle, { x: cx, y: cy }, e.worldRaw, e.shiftKey);
        ctx.setHint(rotationReadout(angle, e.shiftKey));

        const block =
          singleBlockOf(ctx.doc.selected, ctx.doc) ?? editingBlockOf(ctx.doc.selected, ctx.doc);
        if (block) rotateBlock(block, ctx.doc, cx, cy, angle);
        else {
          const unfixedSelected = ctx.doc.selected.filter((x) => ctx.doc.isMovable(x));
          applyRotate(unfixedSelected, cx, cy, angle, (oldE, newE) => {
            const idx = ctx.doc.entities.findIndex((x) => x.id === oldE.id);
            if (idx >= 0) ctx.doc.entities[idx] = newE;
          });
        }
        ctx.solve();
      } else {
        let d = sub(e.worldRaw, this.dragStartWorld);
        // Snap the move against other geometry / the grid (Ctrl suppresses;
        // Alt is taken by the rotate gesture above).
        this.dragSnapTarget = null;
        this.alignmentGuides = [];
        let cutGap: number | null = null;
        if (!e.ctrlKey) {
          const rule = this.dragGapRule;
          const tooClose = (at: Vec2): boolean => rule !== null && crowds(rule, at);
          const r = ctx.snap.resolveDrag(
            d,
            this.dragSnapPoints,
            ctx.view,
            ctx.doc,
            this.dragExclude,
          );
          const targets = extractAlignmentTargets(ctx.doc, this.dragExclude);
          const held =
            rule && ctx.snap.objectSnapEnabled
              ? snapToGap(rule, d, ctx.view.toWorldLen(ctx.snap.pixelTolerance))
              : null;
          if (held && (held.gap.x !== null || held.gap.y !== null)) {
            // Parts that are cut out stop one cut apart (cam/partGap.ts). Sliding
            // along each other they can still line up, so a free axis keeps its guides.
            d = held.delta;
            cutGap = Math.max(held.gap.x ?? 0, held.gap.y ?? 0);
            const along = findAlignmentGuidesForMove(this.originalBounds, d, targets, ctx.view);
            const free = along.guides.filter((g) => held.gap[g.axis] === null);
            const lined = {
              x: held.gap.x === null ? along.delta.x : d.x,
              y: held.gap.y === null ? along.delta.y : d.y,
            };
            this.alignmentGuides = held.guides;
            if (free.length > 0 && (!tooClose(lined) || tooClose(d))) {
              d = lined;
              this.alignmentGuides = [...held.guides, ...free];
            }
          } else {
            // A snap that would put a part in its neighbour's cut is not offered.
            if (!tooClose(r.delta)) {
              d = r.delta;
              this.dragSnapTarget = r.snap;
            }
            const aligned = findAlignmentGuidesForMove(this.originalBounds, d, targets, ctx.view);
            if (!tooClose(aligned.delta)) {
              d = aligned.delta;
              this.alignmentGuides = aligned.guides;
            }
          }
        }
        // Teach the modifier at the moment it matters: while a snap has hold
        // of the drag, the hint line says how to break free.
        ctx.setHint(
          cutGap !== null
            ? t("toolMsgs.oneCutApart", { gap: formatLengthWithUnit(cutGap, ctx.doc.displayUnit) })
            : this.dragSnapTarget
              ? t("toolMsgs.snappedTo", { kind: t(`snapKinds.${this.dragSnapTarget.kind}`) })
              : this.alignmentGuides.length > 0
                ? t("toolMsgs.aligned")
                : e.ctrlKey
                  ? t("toolMsgs.snappingOff")
                  : null,
        );
        if (d.x !== 0 || d.y !== 0) {
          const block = singleBlockOf(ctx.doc.selected, ctx.doc);
          if (block) {
            translateBlock(block, ctx.doc, d);
            // Pin the members so a cross-boundary constraint RESISTS the drag
            // (snaps the block back) instead of re-solving its free θ and
            // rotating it — the same soft-pin rule as a loose-entity drag.
            ctx.solve(pinsForSelected(ctx.doc));
          } else {
            const moving = ctx.doc.selected.filter((ent) => ctx.doc.isMovable(ent));
            for (const ent of moving) ent.translate(d);
            // Keep a generated feature's own offset in step, so a parameter edit
            // afterwards rebuilds it where it was dragged to.
            noteFeatureTranslation(ctx.doc, moving, d);
            // Carry whatever is positionally constrained to the selection. A rigid
            // translation keeps those constraints satisfied, so the solver starts
            // with nothing to undo — without this it "satisfies" them by springing
            // the dragged geometry back, and the drag does nothing at all.
            for (const ent of carriedAlong(ctx.doc, moving)) ent.translate(d);
            ctx.solve(pinsForSelected(ctx.doc));
          }
          // Detect the solver fighting the move: when constraints anchored to
          // unselected geometry pull the selection back, the points land far
          // from where the cursor asked. The final move's verdict is reported
          // on pointer-up so the user learns why the geometry "stuck".
          const req = Math.hypot(d.x, d.y);
          if (req * ctx.view.scale > 15 && this.dragSnapPoints.length > 0) {
            this.dragResisted =
              meanDeviation(this.dragSnapPoints, d, selectionSnapPositions(ctx.doc)) > 0.4 * req;
          }
        } else {
          ctx.requestRender();
        }
      }
    } else if (this.mode === "marquee") {
      this.marqueeEnd = e.worldRaw;
      ctx.requestRender();
    } else if (this.mode === "dragScale" && this.dragSnapshot && this.originalBounds) {
      ctx.doc.restore(this.dragSnapshot); // resets entities

      const ob = this.originalBounds;
      const id = this.activeHandleId!;

      let cx = (ob.min.x + ob.max.x) / 2;
      let cy = (ob.min.y + ob.max.y) / 2;

      if (!e.altKey) {
        if (id.includes("n")) cy = ob.min.y;
        else if (id.includes("s")) cy = ob.max.y;

        if (id.includes("e")) cx = ob.min.x;
        else if (id.includes("w")) cx = ob.max.x;
      }

      this.alignmentGuides = [];
      let candidateWorld = e.worldRaw;
      if (!e.ctrlKey) {
        const targets = extractAlignmentTargets(ctx.doc, this.dragExclude);
        const alignRes = findAlignmentGuidesForScale(id, e.worldRaw, ob, cx, cy, targets, ctx.view);
        candidateWorld = alignRes.snappedWorld;
        this.alignmentGuides = alignRes.guides;
      }
      ctx.setHint(
        this.alignmentGuides.length > 0
          ? t("toolMsgs.aligned")
          : e.ctrlKey
            ? t("toolMsgs.snappingOff")
            : null,
      );

      let sx = 1,
        sy = 1;
      let origDx = 0,
        origDy = 0;

      if (id.includes("e")) origDx = ob.max.x - cx;
      else if (id.includes("w")) origDx = ob.min.x - cx;

      if (id.includes("n")) origDy = ob.max.y - cy;
      else if (id.includes("s")) origDy = ob.min.y - cy;

      const curDx = candidateWorld.x - cx;
      const curDy = candidateWorld.y - cy;

      if (origDx !== 0) sx = curDx / origDx;
      if (origDy !== 0) sy = curDy / origDy;

      if (id === "n" || id === "s") sx = 1;
      if (id === "e" || id === "w") sy = 1;

      if (e.shiftKey) {
        // Uniform scale: edge handles copy the dragged axis's magnitude to the
        // other axis (grow AND shrink); corners equalise to the larger one.
        if (id === "n" || id === "s") {
          sx = Math.abs(sy);
        } else if (id === "e" || id === "w") {
          sy = Math.abs(sx);
        } else {
          const maxAbs = Math.max(Math.abs(sx), Math.abs(sy));
          sx = maxAbs * Math.sign(sx);
          sy = maxAbs * Math.sign(sy);
        }
      }

      if (Math.abs(sx) > 0.001 || Math.abs(sy) > 0.001) {
        const unfixedSelected = ctx.doc.selected.filter((x) => ctx.doc.isMovable(x));
        // The transform reports which entities could only take a uniform scale,
        // so this no longer re-scans the selection to work it out. Still capped
        // at one notice per drag: it is the same fact every pointer move.
        const { uniformOnly } = applyScale(unfixedSelected, cx, cy, sx, sy);
        if (uniformOnly > 0 && !this.scaleWarned) {
          ctx.notify(t("toolMsgs.scaleUniform"));
          this.scaleWarned = true;
        }
      }

      ctx.solve();
      ctx.requestRender();
    } else if (this.mode === "dragRotate" && this.dragSnapshot && this.originalBounds) {
      ctx.doc.restore(this.dragSnapshot);
      const ob = this.originalBounds;
      const cx = (ob.min.x + ob.max.x) / 2;
      const cy = (ob.min.y + ob.max.y) / 2;

      // The stem points straight up, so the turn is measured from there rather
      // than from where the pointer went down.
      const angle = dragRotation(Math.PI / 2, { x: cx, y: cy }, e.worldRaw, e.shiftKey);
      ctx.setHint(rotationReadout(angle, e.shiftKey));

      const unfixedSelected = ctx.doc.selected.filter((x) => ctx.doc.isMovable(x));
      applyRotate(unfixedSelected, cx, cy, angle, (oldE, newE) => {
        const idx = ctx.doc.entities.findIndex((x) => x.id === oldE.id);
        if (idx >= 0) ctx.doc.entities[idx] = newE;
      });
      ctx.solve();
    }
  }

  onDoubleClick(e: ToolPointerEvent, ctx: ToolContext): void {
    let hitEntId: string | null = null;
    let entDist = Infinity;
    for (const ent of ctx.doc.entities) {
      const d = ent.distanceTo(e.worldRaw);
      const px = d * ctx.view.scale;
      if (px < 10 && px < entDist) {
        hitEntId = ent.id;
        entDist = px;
      }
    }

    if (!hitEntId) {
      // Double-clicking empty space is the universal "leave this context"
      // gesture alongside Escape (Illustrator, Figma, Inkscape).
      if (ctx.doc.editingBlock !== null) {
        ctx.pushHistory();
        exitBlockEdit(ctx.doc);
        ctx.notify(editBlockStatus(ctx.doc) ?? t("appMsgs.finishedBlock"));
        ctx.solve();
      }
      return;
    }

    // ENTER THE BLOCK under the cursor, one level per double-click. This is the
    // most universal gesture in the category (AutoCAD, Fusion, Illustrator,
    // Figma and Inkscape all do it), and it is checked before chain-select
    // because inside a block chain-select is not what a double-click means.
    const target = ctx.doc.selectionGroupOf(hitEntId);
    if (target?.rigid === true) {
      ctx.pushHistory();
      enterBlockEdit(ctx.doc, target.id);
      ctx.notify(editBlockStatus(ctx.doc) ?? "");
      ctx.solve();
      return;
    }

    // Double-click on TextEntity → open inline editor
    const hitEnt = ctx.doc.entities.find((x) => x.id === hitEntId);
    if (hitEnt instanceof TextEntity) {
      openTextDialog({
        initial: {
          text: hitEnt.text,
          fontId: hitEnt.fontId,
          sizeMM: hitEnt.sizeMM,
          angle: hitEnt.angle,
          align: hitEnt.align,
          lineSpacing: hitEnt.lineSpacing,
        },
        applyLabel: t("textEdit.apply"),
        title: t("textEdit.editTitle"),
        displayUnit: ctx.doc.displayUnit,
        // Editing keeps the conventional dismiss: clicking away from an edit
        // abandons it, and nothing here tells the user to click the canvas.
        onApply: (p) => {
          ctx.pushHistory();
          hitEnt.text = p.text;
          hitEnt.fontId = p.fontId;
          hitEnt.sizeMM = p.sizeMM;
          hitEnt.angle = p.angle;
          hitEnt.align = p.align;
          hitEnt.lineSpacing = p.lineSpacing;
          // Re-solve so any centring/alignment constraint on the text re-flows it
          // to fit the new string/size (the ink extents changed).
          ctx.solve();
          ctx.doc.emitChange();
        },
      });
      return;
    }

    // Chain select: find all connected entities
    const toSelect = new Set<string>();
    const queue = [hitEntId];
    toSelect.add(hitEntId);

    const EPS = 1e-6;

    while (queue.length > 0) {
      const currentId = queue.shift()!;
      const currentEnt = ctx.doc.entities.find((e) => e.id === currentId);
      if (!currentEnt) continue;

      const currentPts = currentEnt
        .snapPoints()
        .filter((p) => p.kind === "endpoint")
        .map((p) => p.pos);

      for (const other of ctx.doc.entities) {
        if (toSelect.has(other.id)) continue;
        const otherPts = other
          .snapPoints()
          .filter((p) => p.kind === "endpoint")
          .map((p) => p.pos);

        let connected = false;
        for (const p1 of currentPts) {
          for (const p2 of otherPts) {
            if (dist(p1, p2) < EPS) {
              connected = true;
              break;
            }
          }
          if (connected) break;
        }

        if (connected) {
          toSelect.add(other.id);
          queue.push(other.id);
        }
      }
    }

    // Select them all
    if (!e.shiftKey) ctx.doc.clearSelection();
    for (const ent of ctx.doc.entities) {
      if (toSelect.has(ent.id)) {
        ent.selected = true;
        // Also select the whole group if part of a group
        for (const id of ctx.doc.selectionMemberIds(ent.id)) {
          const ge = ctx.doc.entities.find((x) => x.id === id);
          if (ge) ge.selected = true;
        }
      }
    }
    pickAdded(ctx.doc);
    ctx.doc.emitChange();
  }

  onPointerUp(e: ToolPointerEvent, ctx: ToolContext): void {
    // A handle press that never became a drag is an ordinary click, and has to
    // resolve against what sits under the handle. Run the rest of the press
    // ladder now, then let the chain below finish it exactly as it would have.
    if (this.mode === "maybeDragTransform") {
      this.pendingHandle = null;
      this.pendingBounds = null;
      this.pressBelowHandles(e, ctx);
    }
    if (this.mode === "dragPoint" && this.dragPoint) {
      this.tryJoinDroppedPoint(ctx);
    }
    if (this.mode === "marquee") {
      this.applyMarquee(ctx);
    } else if (this.mode === "maybeDragPoint" && this.dragPoint) {
      // Tap on a DOF point (no drag) — toggle it in selectedPoints for constraint wiring.
      ctx.doc.togglePoint(this.dragPoint);
    } else if (this.mode === "maybeDragEntity" && this.pickedEntId) {
      if (!e.shiftKey) {
        ctx.doc.clearSelection();
        const ent = ctx.doc.entities.find((x) => x.id === this.pickedEntId);
        if (ent) {
          ent.selected = true;
          for (const id of picks(ctx.doc, ent.id)) {
            const ge = ctx.doc.entities.find((x) => x.id === id);
            if (ge) ge.selected = true;
          }
        }
        ctx.doc.emitChange();
      }
    } else if (this.mode === "maybeDragEntity" && !this.pickedEntId) {
      // Press inside the selection bounds that never became a drag: treat it
      // like an empty-space click and clear the selection.
      ctx.doc.clearSelection();
      ctx.doc.emitChange();
    } else if (
      this.mode === "dragScale" ||
      this.mode === "dragRotate" ||
      this.mode === "dragPoint"
    ) {
      // Ensure the properties panel and design tree update at the end of a drag.
      // dragPoint belongs here for the same reason the other two do, and used to
      // be missing: it moves geometry through `solve(pins)`, and
      // SolveCoordinator.run does not emitChange. That went unnoticed while a
      // shape's corners were unreachable as points — the transform handle
      // shadowed them, so every corner drag was a dragScale.
      ctx.doc.emitChange();
    }

    // Restore the tool's default hint after any gesture that replaced it.
    if (HINTED_MODES.has(this.mode)) ctx.setHint(null);

    if (this.mode === "dragEntity" && this.dragResisted) {
      ctx.notify(t("appMsgs.constraintsResisted"));
    }

    this.mode = "idle";
    this.dragPoint = null;
    this.dropSnap = null;
    this.dragSnapshot = null;
    this.originalBounds = null;
    this.activeHandleId = null;
    this.pendingHandle = null;
    this.pendingBounds = null;
    this.dragDimId = null;
    this.pickedEntId = null;
    this.scaleWarned = false;
    this.dragSnapPoints = [];
    this.dragGapRule = null;
    this.dragExclude.clear();
    this.dragSnapTarget = null;
    this.dragResisted = false;
    this.alignmentGuides = [];
    ctx.requestRender();
  }

  getOverlay(ctx: ToolContext): ToolOverlay {
    if (this.mode === "marquee") {
      const crossing = this.marqueeEnd.x < this.marqueeStart.x;
      return {
        previews: [],
        selectionRect: { a: this.marqueeStart, b: this.marqueeEnd, crossing },
      };
    }
    if (
      ctx.doc.selected.length > 0 &&
      this.mode !== "dragPoint" &&
      this.mode !== "maybeDragPoint"
    ) {
      return {
        previews: [],
        selectionRect: null,
        transformBox: this.getTransformBox(ctx),
        snap: this.mode === "dragEntity" ? this.dragSnapTarget : null,
        alignmentGuides: this.alignmentGuides.length > 0 ? this.alignmentGuides : null,
      };
    }
    return {
      previews: [],
      selectionRect: null,
      alignmentGuides: this.alignmentGuides.length > 0 ? this.alignmentGuides : null,
    };
  }

  cancel(ctx: ToolContext): void {
    if (HINTED_MODES.has(this.mode)) ctx.setHint(null);
    // A drag that is abandoned mid-gesture KEEPS whatever it last applied (the
    // app's convention for an interrupted drag), so the panels have to be told
    // the document moved. Nothing else tells them: a point drag mutates geometry
    // through `solve(pins)`, and SolveCoordinator.run does not emitChange —
    // only the variable/regen paths do. Without this the design tree, which
    // suspends its rebuilds for the gesture, resumes with nothing marked dirty
    // and goes on showing the pre-drag sizes.
    const wasDragging = this.mode !== "idle";
    this.mode = "idle";
    this.dragPoint = null;
    this.dropSnap = null;
    this.dragSnapshot = null;
    this.originalBounds = null;
    this.activeHandleId = null;
    this.pendingHandle = null;
    this.pendingBounds = null;
    this.dragDimId = null;
    this.scaleWarned = false;
    this.dragSnapPoints = [];
    this.dragGapRule = null;
    this.dragExclude.clear();
    this.dragSnapTarget = null;
    this.dragResisted = false;
    this.alignmentGuides = [];
    if (wasDragging) ctx.doc.emitChange();
    ctx.requestRender();
  }

  onKeyDown(e: KeyboardEvent, ctx: ToolContext): void {
    const hasSelection = ctx.doc.selected.length > 0 || ctx.doc.selectedPoints.length > 0;
    if (!hasSelection) return;
    const type = CONSTRAINT_KEYS[e.key.toLowerCase()];
    if (!type) return;
    const result = buildConstraintsFor(type, ctx.doc);
    if (!result.ok) {
      // The selection can't take this constraint, so the key means what it means
      // with nothing selected: C is Circle, P is Polyline. Shapes stay selected
      // after a pattern or a trace, which is exactly when the next shape is
      // wanted, and the key used to do nothing at all. A letter with no tool
      // behind it (or with Select's own, already active) says why instead.
      const tool = TOOL_SHORTCUTS[e.key.toLowerCase()];
      if (tool && tool !== this.id) return;
      e.preventDefault();
      ctx.notify(result.error);
      return;
    }
    // Consume the key so app.ts doesn't switch tools (e.g. v→select, p→polyline, c→circle).
    e.preventDefault();
    ctx.pushHistory();
    for (const c of result.constraints) ctx.doc.addConstraint(c);
    ctx.doc.clearSelection();
    ctx.solve();
  }

  /**
   * Turn "I dropped this endpoint on that one" into a real constraint.
   *
   * Dragging a point already LANDS it on the snapped coordinates — `dragPoint`
   * pins to `e.world`, which is the snapped position — so the two look joined.
   * Nothing held them there, though: the next solve, drag or dimension edit
   * pulled them apart again, which is what "points close together don't merge"
   * meant.
   *
   * The constraint comes from `constraintsForSnap`, the same builder the drawing
   * tools use through `autoJoin`, so a snap means the same thing whether you drew
   * onto it or dragged onto it.
   *
   * Unlike drawing, this can over-constrain: the point being dragged already
   * exists and may be fully tied down. So it goes through the SAME rank check
   * the constraint bar uses rather than a second, disagreeing copy —
   * `rankIncrease === 0` means the join is already implied (adding it would just
   * clutter the constraint list), and more rank than free DOF means it would
   * over-constrain. Both are refused, and the over-constrained case says so:
   * a silent refusal here reads as "the app ignored me".
   */
  private tryJoinDroppedPoint(ctx: ToolContext): void {
    const ref = this.dragPoint;
    const snap = this.dropSnap;
    if (!ref || !snap) return;
    // Ctrl suppressed the snap for the whole drag (App.toolEvent), so there is
    // nothing to join to — that is the deliberate escape hatch.
    // A point cannot be constrained to its own entity: coincident against
    // itself is degenerate, and it is usually the drag's own start point.
    if (snap.entityId === ref.entityId) return;

    const constraints = constraintsForSnap(ctx, ref.entityId, ref.key, snap);
    if (constraints.length === 0) return;

    const { variables, rankWithout, rankWith } = constraintJacobianRankChange(ctx.doc, constraints);
    const rankIncrease = rankWith - rankWithout;
    if (rankIncrease === 0) return; // already held there; nothing to add
    if (rankIncrease > variables - rankWithout) {
      ctx.notify(t("toolMsgs.pointsTouch"));
      return;
    }

    seedConstraintPoints(ctx.doc, constraints);
    for (const c of constraints) ctx.doc.addConstraint(c);
    ctx.notify(
      constraints.length === 1
        ? t("toolMsgs.joined")
        : t("toolMsgs.joinedN", { n: constraints.length }),
    );
    ctx.solve();
  }

  private applyMarquee(ctx: ToolContext): void {
    const a = this.marqueeStart;
    const b = this.marqueeEnd;
    const crossing = b.x < a.x; // right-to-left = crossing
    const rect: Bounds = {
      min: { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y) },
      max: { x: Math.max(a.x, b.x), y: Math.max(a.y, b.y) },
    };

    const toSelect = new Set<string>();
    for (const ent of ctx.doc.entities) {
      // Was missing entirely: a marquee used to sweep up geometry on hidden and
      // locked layers, and the WCS origin marker with it.
      if (ent.id === ORIGIN_ENTITY_ID || !ctx.doc.isPickable(ent)) continue;
      const eb = ent.bounds();
      // Window (left-to-right) stays a bounds test and is exact: if the box is
      // contained, the geometry inside it is too.
      //
      // Crossing (right-to-left) must test the GEOMETRY. Comparing bounding
      // boxes meant a marquee that never came near a shape still caught it by
      // clipping the empty corner of its box — worst for a circle, whose bbox
      // corner sits 0.41r off the curve, and worst of all for exactly the round
      // things people box-select around. The bounds check stays as the cheap
      // reject in front of it.
      const inside = crossing
        ? boundsIntersect(eb, rect) && crossesGeometry(ent, rect)
        : boundsContainsBounds(rect, eb);
      if (inside) {
        const group = ctx.doc.selectionGroupOf(ent.id);
        if (group) {
          for (const id of ctx.doc.selectionMemberIds(ent.id)) toSelect.add(id);
        } else {
          toSelect.add(ent.id);
        }
      }
    }

    for (const ent of ctx.doc.entities) {
      if (toSelect.has(ent.id)) ent.selected = true;
    }
    pickAdded(ctx.doc);
    ctx.doc.emitChange();
  }

  /** Nearest rectangle or polyline side within 8px on screen. */
  private pickSegment(e: ToolPointerEvent, ctx: ToolContext): SegmentRef | null {
    let best: SegmentRef | null = null;
    let bestPx = Infinity;
    for (const ent of ctx.doc.entities) {
      if (!(ent instanceof PolylineEntity || ent instanceof RectEntity)) continue;
      if (!ctx.doc.isPickable(ent) || ctx.doc.selectionGroupOf(ent.id)) continue;
      const points = ent instanceof RectEntity ? ent.corners() : ent.points;
      const n = points.length;
      const segCount = ent instanceof RectEntity || ent.closed ? n : n - 1;
      for (let i = 0; i < segCount; i++) {
        const a = points[i],
          b = points[(i + 1) % n];
        const px = distToSegment(e.worldRaw, a, b) * ctx.view.scale;
        if (px < 8 && px < bestPx) {
          bestPx = px;
          best = { entityId: ent.id, index: i };
        }
      }
    }
    return best;
  }

  /** Nearest stock edge under the cursor (within 10px on screen), or null. */
  private pickStockEdge(e: ToolPointerEvent, ctx: ToolContext): PointRef | null {
    const stock = stockRefEntity(ctx.doc);
    try {
      const bl = stock.getPoint("bl");
      const br = stock.getPoint("br");
      const tr = stock.getPoint("tr");
      const tl = stock.getPoint("tl");
      const edges: { key: string; a: Vec2; b: Vec2 }[] = [
        { key: "mid_l", a: bl, b: tl },
        { key: "mid_r", a: br, b: tr },
        { key: "mid_t", a: tl, b: tr },
        { key: "mid_b", a: bl, b: br },
      ];
      let bestKey: string | null = null;
      let bestPx = 10;
      for (const edge of edges) {
        const px = distToSegment(e.worldRaw, edge.a, edge.b) * ctx.view.scale;
        if (px <= bestPx) {
          bestPx = px;
          bestKey = edge.key;
        }
      }
      return bestKey ? { entityId: STOCK_ENTITY_ID, key: bestKey } : null;
    } catch {
      return null;
    }
  }

  private getTransformBox(ctx: ToolContext): TransformBox | null {
    return computeTransformBox(ctx.doc, ctx.view);
  }
}

/** The selection's transform box + handle layout. Shared by SelectTool (hit
 *  tests + overlay) and the app's cursor feedback, so they can't disagree. */
export function computeTransformBox(doc: CADDocument, view: Viewport): TransformBox | null {
  const selected = doc.selected;
  if (!selected.length) return null;
  if (doc.patterns.length) {
    const copies = new Set(doc.patterns.flatMap(p => p.kind === "hex" ? [] : p.instanceIds.flat()));
    if (selected.every(e => copies.has(e.id))) return null;
  }
  const bounds = selectionBounds(selected);
  if (!bounds) return null;

  const { min, max } = bounds;
  const cx = (min.x + max.x) / 2;
  const cy = (min.y + max.y) / 2;

  const handles: TransformHandle[] = [
    { id: "nw", type: "scale", pos: { x: min.x, y: max.y } },
    { id: "n", type: "scale", pos: { x: cx, y: max.y } },
    { id: "ne", type: "scale", pos: { x: max.x, y: max.y } },
    { id: "e", type: "scale", pos: { x: max.x, y: cy } },
    { id: "se", type: "scale", pos: { x: max.x, y: min.y } },
    { id: "s", type: "scale", pos: { x: cx, y: min.y } },
    { id: "sw", type: "scale", pos: { x: min.x, y: min.y } },
    { id: "w", type: "scale", pos: { x: min.x, y: cy } },
    { id: "rot", type: "rotate", stem: true, pos: { x: cx, y: max.y + view.toWorldLen(24) } },
  ];

  return { bounds, handles };
}

/**
 * Snap-point positions of the movable (non-fixed) selection, in stable
 * iteration order and capped — the same sample set is captured before a
 * drag/nudge and re-collected after the solve, so the two line up index-for-
 * index for deviation measurement (and feed drag snapping).
 */
export function selectionSnapPositions(doc: CADDocument, cap = 40): Vec2[] {
  const out: Vec2[] = [];
  for (const s of doc.selected) {
    if (!doc.isMovable(s)) continue; // won't move
    for (const sp of s.snapPoints()) {
      out.push(clone(sp.pos));
      if (out.length >= cap) return out;
    }
  }
  return out;
}

/**
 * Mean distance between where a move asked each sampled point to land
 * (`start + d`) and where the solver actually put it. Near zero for a free
 * move; approaches |d| when constraints anchored elsewhere resist it.
 */
export function meanDeviation(start: Vec2[], d: Vec2, actual: Vec2[]): number {
  const n = Math.min(start.length, actual.length);
  if (n === 0) return 0;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    sum += Math.hypot(actual[i].x - (start[i].x + d.x), actual[i].y - (start[i].y + d.y));
  }
  return sum / n;
}

export function pinsForSelected(doc: CADDocument): PinMap {
  const m: PinMap = new Map();
  for (const ent of doc.selected) {
    for (const p of ent.dofPoints()) m.set(`${ent.id}:${p.key}`, p.pos);
  }
  return m;
}

function arraysEqual(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

/**
 * Does `rect` actually touch this entity, rather than merely its bounding box?
 *
 * Only asked for a CROSSING marquee, and only after the cheap bounds test has
 * already passed, so this runs on a handful of candidates rather than the whole
 * document.
 *
 * Two ways to touch: the rectangle's own edges cross the entity, or the
 * rectangle swallows it whole (in which case no edge crosses anything). The
 * second case is why containment is checked as well — otherwise dragging a
 * crossing box right over a small circle would miss it.
 *
 * The per-entity work is delegated to `distanceTo`, which every entity already
 * implements for hit-testing, sampled along the rectangle's border. That reuses
 * one definition of "on this shape" rather than adding a second one per type —
 * the alternative was a shape × shape intersection table, which is the drift
 * this codebase keeps paying for.
 */
function crossesGeometry(ent: Entity, rect: Bounds): boolean {
  const eb = ent.bounds();
  // Swallowed whole — no edge crosses it, but it is plainly selected.
  if (boundsContainsBounds(rect, eb)) return true;

  // Walk the rectangle's border and ask the entity how far away it is. The step
  // is a fraction of the smaller side so a thin marquee is still sampled finely,
  // and the hit radius is that same step, so samples cannot fall between a
  // curve and the border and miss a genuine crossing.
  const w = rect.max.x - rect.min.x;
  const h = rect.max.y - rect.min.y;
  const step = Math.max(Math.min(w, h) / 24, 1e-6);
  const near = step;
  const corners: Vec2[] = [
    { x: rect.min.x, y: rect.min.y },
    { x: rect.max.x, y: rect.min.y },
    { x: rect.max.x, y: rect.max.y },
    { x: rect.min.x, y: rect.max.y },
  ];
  for (let i = 0; i < 4; i++) {
    const a = corners[i];
    const b = corners[(i + 1) % 4];
    const len = dist(a, b);
    const n = Math.max(1, Math.ceil(len / step));
    for (let k = 0; k <= n; k++) {
      const t = k / n;
      const p = { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
      if (ent.distanceTo(p) <= near) return true;
    }
  }
  return false;
}

function boundsIntersect(a: Bounds, b: Bounds): boolean {
  return !(a.max.x < b.min.x || a.min.x > b.max.x || a.max.y < b.min.y || a.min.y > b.max.y);
}
function boundsContainsBounds(outer: Bounds, inner: Bounds): boolean {
  return (
    inner.min.x >= outer.min.x &&
    inner.max.x <= outer.max.x &&
    inner.min.y >= outer.min.y &&
    inner.max.y <= outer.max.y
  );
}

export function pickConstraintAt(
  doc: CADDocument,
  view: Viewport,
  screen: Vec2,
): Constraint | null {
  if (view.facing === 0) return null; // the badges are not drawn: Renderer.notes
  const geo = docGeo(doc);
  const stack = new Map<string, number>();

  for (const c of doc.constraints) {
    if (!annotationVisible(doc, geo, c)) continue;
    const anchors = constraintAnchors(c, geo);
    for (const anchor of anchors) {
      const s = view.worldToScreen(anchor);
      const cellKey = `${Math.round(s.x / 16)},${Math.round(s.y / 16)}`;
      const n = stack.get(cellKey) ?? 0;
      stack.set(cellKey, n + 1);

      const bx = s.x + 10 + n * 16;
      const by = s.y - 10;
      const r = 7;

      const dx = screen.x - bx;
      const dy = screen.y - by;
      if (Math.hypot(dx, dy) <= r + 2) {
        return c;
      }
    }
  }
  return null;
}
