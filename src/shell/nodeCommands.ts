/**
 * Editing the nodes of a curve: insert one, delete one, make one a corner or
 * make it smooth (#258).
 *
 * The Pen tool places nodes and `SelectTool` drags them. What was missing was
 * changing a curve's node COUNT, or one joint's smoothness without setting them
 * all — which is the first thing anyone reaches for after drawing a curve that
 * is nearly right.
 *
 * ## Which node
 *
 * The three that act on an existing node read `doc.selectedPoints`, which is
 * what Ctrl+click fills — the mechanism the select tool already advertises as
 * "Ctrl+click = pick points" and the same one constraints are built from. No
 * new selection concept, and the chosen node is already drawn highlighted.
 *
 * Insert is different because it needs a position ALONG the curve rather than a
 * node, so it reads `pointerWorld` — the field the context menu sets, which
 * Paste already uses to land under the cursor. Right-clicking the curve where
 * you want a node and asking for one is the whole gesture.
 *
 * ## Fitted curves
 *
 * A curve built by the Spline tool computes its own handles, so smooth/corner
 * is not a question anyone can answer about it — every joint is smooth because
 * that is what fitting means. Those two commands hide themselves for a fitted
 * curve rather than appearing and doing nothing. Insert and delete are still
 * meaningful: they change the points the curve is fitted THROUGH.
 */

import type { CADDocument } from "../model/document";
import { PolyBezierEntity } from "../model/entities";
import {
  closestOnChain,
  cornerNode,
  deleteNodeAt,
  insertNodeAt,
  freshNodeId,
  nodeIndexById,
  nodeKey,
  parseNodeKey,
  smoothNode,
  symmetricNode,
} from "../model/polyBezier";
import type { Vec2 } from "../core/vec2";

/** One selected knot: the curve it belongs to and where in it. */
export interface SelectedNode {
  entity: PolyBezierEntity;
  index: number;
}

/**
 * Every selected point that names a curve KNOT.
 *
 * Handles are excluded by construction rather than by filtering: a fitted curve
 * offers none, and a drawn one keeps them out of `pickablePoints`, so Ctrl+click
 * can only ever have selected a knot. The `part === "pos"` check is belt and
 * braces against a stale reference from before that was true.
 */
export function selectedNodes(doc: CADDocument): SelectedNode[] {
  const out: SelectedNode[] = [];
  for (const ref of doc.selectedPoints) {
    const ent = doc.entities.find((e) => e.id === ref.entityId);
    if (!(ent instanceof PolyBezierEntity)) continue;
    const k = parseNodeKey(ref.key);
    if (k?.part !== "pos") continue;
    const index = nodeIndexById(ent.nodes, k.id);
    if (index >= 0) out.push({ entity: ent, index });
  }
  return out;
}

/** The one curve under the pointer, when exactly one is selected and hit. */
export function curveUnderPointer(
  doc: CADDocument,
  world: Vec2 | undefined,
  tolMM: number,
): { entity: PolyBezierEntity; segment: number; t: number } | null {
  if (!world) return null;
  const curves = doc.selected.filter((e): e is PolyBezierEntity => e instanceof PolyBezierEntity);
  if (curves.length !== 1) return null;
  const e = curves[0];
  // `liveNodes`, not `nodes`: a FITTED curve computes its handles lazily, and
  // one that has not been drawn yet still has them tucked on their knots. Read
  // raw and the nearest-point search runs against a polygon — the click misses
  // the curve it is plainly on, and the menu row simply is not there.
  const hit = closestOnChain(e.liveNodes(), e.closed, world);
  if (!hit || hit.dist > tolMM) return null;
  return { entity: e, segment: hit.segment, t: hit.t };
}

/**
 * Set every selected node's smoothness.
 *
 * Returns why nothing happened, or null. `smoothNode` does the real work —
 * including pulling handles OUT when a corner has none, which is the case that
 * made the whole-shape version of this a tick that changed nothing.
 */
export function setSelectedNodesSmooth(doc: CADDocument, smooth: boolean): string | null {
  const nodes = selectedNodes(doc).filter((n) => !n.entity.fit);
  if (nodes.length === 0) return "Ctrl+click a point on a curve first.";
  for (const { entity, index } of nodes) {
    if (smooth) smoothNode(entity.nodes, entity.closed, index);
    else cornerNode(entity.nodes, index);
  }
  return null;
}

/**
 * Make every selected node symmetric: smooth, with both handles at equal length.
 * Hidden for a fitted curve, whose handles are computed and always smooth.
 */
export function setSelectedNodesSymmetric(doc: CADDocument): string | null {
  const nodes = selectedNodes(doc).filter((n) => !n.entity.fit);
  if (nodes.length === 0) return "Ctrl+click a point on a curve first.";
  for (const { entity, index } of nodes) {
    symmetricNode(entity.nodes, entity.closed, index);
  }
  return null;
}

/**
 * Delete every selected node.
 *
 * Highest index first, so removing one cannot shift the index of another that
 * is still to go — the ordinary hazard of deleting from an array by position,
 * and the reason the selection is resolved to indices once at the start rather
 * than re-looked-up as it goes.
 */
export function deleteSelectedNodes(doc: CADDocument): string | null {
  const nodes = selectedNodes(doc);
  if (nodes.length === 0) return "Ctrl+click a point on a curve first.";

  let removed = 0;
  const byEntity = new Map<PolyBezierEntity, number[]>();
  for (const { entity, index } of nodes) {
    const list = byEntity.get(entity) ?? [];
    list.push(index);
    byEntity.set(entity, list);
  }
  for (const [entity, indices] of byEntity) {
    for (const i of [...indices].sort((a, b) => b - a)) {
      if (deleteNodeAt(entity.nodes, i)) removed++;
    }
  }
  if (removed === 0) return "A curve needs at least two points.";
  doc.selectedPoints = [];
  return null;
}

/**
 * Insert a node where the pointer is, on the one selected curve.
 *
 * The new node is SELECTED on the way out, so the thing just created is the
 * thing the next command acts on — and so it is visible, which on a DRAWN
 * curve is the only evidence the command did anything, because the shape is
 * unchanged by construction.
 *
 * On a FITTED curve the shape does shift, by around a millimetre on a curve a
 * few hundred long. That is not a defect in the split, which is exact: the fit
 * is parameterised by chord length, so a knot added mid-span changes the
 * spacing the calculation runs on. It is the same reason moving a point
 * re-fairs the whole curve, and it is the contract a fitted curve has.
 */
export function insertNodeUnderPointer(
  doc: CADDocument,
  world: Vec2 | undefined,
  tolMM: number,
): string | null {
  const hit = curveUnderPointer(doc, world, tolMM);
  if (!hit) return "Right-click on a selected curve to add a point to it.";
  const { entity, segment, t } = hit;
  const id = freshNodeId(entity.nodes);
  const at = insertNodeAt(entity.nodes, entity.closed, segment, t, id);
  if (at < 0) return "That is not on the curve.";
  doc.selectedPoints = [{ entityId: entity.id, key: nodeKey(id) }];
  return null;
}
