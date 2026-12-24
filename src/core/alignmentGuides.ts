/**
 * Smart alignment hints (alignment guides and snapping).
 *
 * Computes alignment relationships between moving or sizing geometry and
 * other objects in the document (visible unselected entities, stock bounds, origin),
 * snapping coordinates within a pixel tolerance and producing visual guide lines.
 */

import type { Vec2 } from "./vec2";
import type { Bounds, EntityId } from "../model/entities";
import { type CADDocument, ORIGIN_ENTITY_ID } from "../model/document";
import type { Viewport } from "../view/viewport";

export interface AlignmentGuide {
  /** "x" is a vertical guide line (constant X coordinate), "y" is a horizontal guide line (constant Y coordinate) */
  axis: "x" | "y";
  /** World coordinate value of the guide line (X value for vertical, Y value for horizontal) */
  coord: number;
  /** World coordinate start along the other axis */
  from: number;
  /** World coordinate end along the other axis */
  to: number;
  /** Key reference points along the guide for visual markers (e.g. source and target centers/edges) */
  refPos?: Vec2[];
  /** Origin or target category */
  targetKind?: "entity" | "stock" | "origin";
}

export interface AlignmentTarget {
  id?: string;
  kind: "entity" | "stock" | "origin";
  bounds: Bounds;
  xLines: number[]; // [min.x, (min.x+max.x)/2, max.x]
  yLines: number[]; // [min.y, (min.y+max.y)/2, max.y]
}

/**
 * Extract alignment target references (bounds, edges, centers) from all visible,
 * unselected geometry in the document, stock rectangle, and origin, plus any extra reference points.
 */
export function extractAlignmentTargets(
  doc: CADDocument,
  exclude?: Set<EntityId>,
  extraPoints?: Vec2[],
): AlignmentTarget[] {
  const targets: AlignmentTarget[] = [];

  // 1) Visible, unselected entities
  for (const ent of doc.entities) {
    if (ent.id === ORIGIN_ENTITY_ID) continue;
    if (exclude?.has(ent.id) || ent.locked) continue;
    const layer = doc.layerFor(ent);
    if (layer && !layer.visible) continue;

    const b = ent.bounds();
    const cx = (b.min.x + b.max.x) / 2;
    const cy = (b.min.y + b.max.y) / 2;

    targets.push({
      id: ent.id,
      kind: "entity",
      bounds: b,
      xLines: [b.min.x, cx, b.max.x],
      yLines: [b.min.y, cy, b.max.y],
    });
  }

  // 2) Extra reference points (e.g. other stationary vertices of the edited shape)
  if (extraPoints) {
    for (const pt of extraPoints) {
      targets.push({
        kind: "entity",
        bounds: { min: { x: pt.x, y: pt.y }, max: { x: pt.x, y: pt.y } },
        xLines: [pt.x],
        yLines: [pt.y],
      });
    }
  }

  // 3) Document stock rectangle
  if (doc.stockRect && !doc.isRotary) {
    const sr = doc.stockRect;
    const b: Bounds = {
      min: { x: sr.x, y: sr.y },
      max: { x: sr.x + sr.width, y: sr.y + sr.height },
    };
    const cx = (b.min.x + b.max.x) / 2;
    const cy = (b.min.y + b.max.y) / 2;
    targets.push({
      kind: "stock",
      bounds: b,
      xLines: [b.min.x, cx, b.max.x],
      yLines: [b.min.y, cy, b.max.y],
    });
  }

  // 4) Canvas origin (0, 0)
  targets.push({
    kind: "origin",
    bounds: { min: { x: 0, y: 0 }, max: { x: 0, y: 0 } },
    xLines: [0],
    yLines: [0],
  });

  return targets;
}

export interface MoveAlignmentResult {
  delta: Vec2;
  guides: AlignmentGuide[];
}

/**
 * Test a moving selection's bounding box against target alignment lines and snap the delta.
 */
export function findAlignmentGuidesForMove(
  origBounds: Bounds,
  rawDelta: Vec2,
  targets: AlignmentTarget[],
  view: Viewport,
  pixelTolerance = 6,
): MoveAlignmentResult {
  const candidateBounds: Bounds = {
    min: { x: origBounds.min.x + rawDelta.x, y: origBounds.min.y + rawDelta.y },
    max: { x: origBounds.max.x + rawDelta.x, y: origBounds.max.y + rawDelta.y },
  };
  const candCx = (candidateBounds.min.x + candidateBounds.max.x) / 2;
  const candCy = (candidateBounds.min.y + candidateBounds.max.y) / 2;

  const movingXLines = [
    { x: candidateBounds.min.x, refY: candCy },
    { x: candCx, refY: candCy },
    { x: candidateBounds.max.x, refY: candCy },
  ];

  const movingYLines = [
    { y: candidateBounds.min.y, refX: candCx },
    { y: candCy, refX: candCx },
    { y: candidateBounds.max.y, refX: candCx },
  ];

  let bestXPx = pixelTolerance;
  let corrX = 0;
  let bestTargetX: number | null = null;
  let bestXTarget: AlignmentTarget | null = null;

  for (const { x: mx } of movingXLines) {
    for (const target of targets) {
      for (const tx of target.xLines) {
        const px = Math.abs(mx - tx) * view.scale;
        if (px <= bestXPx) {
          bestXPx = px;
          corrX = tx - mx;
          bestTargetX = tx;
          bestXTarget = target;
        }
      }
    }
  }

  let bestYPx = pixelTolerance;
  let corrY = 0;
  let bestTargetY: number | null = null;
  let bestYTarget: AlignmentTarget | null = null;

  for (const { y: my } of movingYLines) {
    for (const target of targets) {
      for (const ty of target.yLines) {
        const px = Math.abs(my - ty) * view.scale;
        if (px <= bestYPx) {
          bestYPx = px;
          corrY = ty - my;
          bestTargetY = ty;
          bestYTarget = target;
        }
      }
    }
  }

  const snappedDelta: Vec2 = {
    x: rawDelta.x + corrX,
    y: rawDelta.y + corrY,
  };

  const finalBounds: Bounds = {
    min: { x: origBounds.min.x + snappedDelta.x, y: origBounds.min.y + snappedDelta.y },
    max: { x: origBounds.max.x + snappedDelta.x, y: origBounds.max.y + snappedDelta.y },
  };
  const finalCx = (finalBounds.min.x + finalBounds.max.x) / 2;
  const finalCy = (finalBounds.min.y + finalBounds.max.y) / 2;

  const guides: AlignmentGuide[] = [];

  if (bestTargetX !== null && bestXTarget !== null) {
    // Find all targets sharing this X line to span across all of them
    let minY = Math.min(finalBounds.min.y, bestXTarget.bounds.min.y);
    let maxY = Math.max(finalBounds.max.y, bestXTarget.bounds.max.y);
    const refPos: Vec2[] = [
      { x: bestTargetX, y: (bestXTarget.bounds.min.y + bestXTarget.bounds.max.y) / 2 },
      { x: bestTargetX, y: finalCy },
    ];

    for (const t of targets) {
      if (t !== bestXTarget && t.xLines.some((tx) => Math.abs(tx - bestTargetX!) < 1e-6)) {
        minY = Math.min(minY, t.bounds.min.y);
        maxY = Math.max(maxY, t.bounds.max.y);
        refPos.push({ x: bestTargetX, y: (t.bounds.min.y + t.bounds.max.y) / 2 });
      }
    }

    guides.push({
      axis: "x",
      coord: bestTargetX,
      from: minY,
      to: maxY,
      refPos,
      targetKind: bestXTarget.kind,
    });
  }

  if (bestTargetY !== null && bestYTarget !== null) {
    // Find all targets sharing this Y line to span across all of them
    let minX = Math.min(finalBounds.min.x, bestYTarget.bounds.min.x);
    let maxX = Math.max(finalBounds.max.x, bestYTarget.bounds.max.x);
    const refPos: Vec2[] = [
      { x: (bestYTarget.bounds.min.x + bestYTarget.bounds.max.x) / 2, y: bestTargetY },
      { x: finalCx, y: bestTargetY },
    ];

    for (const t of targets) {
      if (t !== bestYTarget && t.yLines.some((ty) => Math.abs(ty - bestTargetY!) < 1e-6)) {
        minX = Math.min(minX, t.bounds.min.x);
        maxX = Math.max(maxX, t.bounds.max.x);
        refPos.push({ x: (t.bounds.min.x + t.bounds.max.x) / 2, y: bestTargetY });
      }
    }

    guides.push({
      axis: "y",
      coord: bestTargetY,
      from: minX,
      to: maxX,
      refPos,
      targetKind: bestYTarget.kind,
    });
  }

  return { delta: snappedDelta, guides };
}

export interface ScaleAlignmentResult {
  snappedWorld: Vec2;
  guides: AlignmentGuide[];
}

/**
 * Test a transform scale handle drag against target alignment lines and snap the handle position.
 */
export function findAlignmentGuidesForScale(
  handleId: string,
  rawWorld: Vec2,
  _origBounds: Bounds,
  cx: number,
  cy: number,
  targets: AlignmentTarget[],
  view: Viewport,
  pixelTolerance = 6,
): ScaleAlignmentResult {
  let snappedX = rawWorld.x;
  let snappedY = rawWorld.y;
  const guides: AlignmentGuide[] = [];

  const movesEast = handleId.includes("e") || handleId === "scale-ne" || handleId === "scale-se";
  const movesWest = handleId.includes("w") || handleId === "scale-nw" || handleId === "scale-sw";
  const movesNorth = handleId.includes("n") || handleId === "scale-nw" || handleId === "scale-ne";
  const movesSouth = handleId.includes("s") || handleId === "scale-sw" || handleId === "scale-se";

  if (movesEast || movesWest) {
    let bestPx = pixelTolerance;
    let bestTargetX: number | null = null;
    let bestTarget: AlignmentTarget | null = null;

    for (const target of targets) {
      for (const tx of target.xLines) {
        const px = Math.abs(rawWorld.x - tx) * view.scale;
        if (px <= bestPx) {
          bestPx = px;
          bestTargetX = tx;
          bestTarget = target;
        }
      }
    }

    if (bestTargetX !== null && bestTarget !== null) {
      snappedX = bestTargetX;
      let minY = Math.min(rawWorld.y, bestTarget.bounds.min.y, cy);
      let maxY = Math.max(rawWorld.y, bestTarget.bounds.max.y, cy);
      const refPos: Vec2[] = [
        { x: bestTargetX, y: (bestTarget.bounds.min.y + bestTarget.bounds.max.y) / 2 },
        { x: bestTargetX, y: rawWorld.y },
      ];

      for (const t of targets) {
        if (t !== bestTarget && t.xLines.some((tx) => Math.abs(tx - bestTargetX!) < 1e-6)) {
          minY = Math.min(minY, t.bounds.min.y);
          maxY = Math.max(maxY, t.bounds.max.y);
          refPos.push({ x: bestTargetX, y: (t.bounds.min.y + t.bounds.max.y) / 2 });
        }
      }

      guides.push({
        axis: "x",
        coord: bestTargetX,
        from: minY,
        to: maxY,
        refPos,
        targetKind: bestTarget.kind,
      });
    }
  }

  if (movesNorth || movesSouth) {
    let bestPx = pixelTolerance;
    let bestTargetY: number | null = null;
    let bestTarget: AlignmentTarget | null = null;

    for (const target of targets) {
      for (const ty of target.yLines) {
        const px = Math.abs(rawWorld.y - ty) * view.scale;
        if (px <= bestPx) {
          bestPx = px;
          bestTargetY = ty;
          bestTarget = target;
        }
      }
    }

    if (bestTargetY !== null && bestTarget !== null) {
      snappedY = bestTargetY;
      let minX = Math.min(rawWorld.x, bestTarget.bounds.min.x, cx);
      let maxX = Math.max(rawWorld.x, bestTarget.bounds.max.x, cx);
      const refPos: Vec2[] = [
        { x: (bestTarget.bounds.min.x + bestTarget.bounds.max.x) / 2, y: bestTargetY },
        { x: rawWorld.x, y: bestTargetY },
      ];

      for (const t of targets) {
        if (t !== bestTarget && t.yLines.some((ty) => Math.abs(ty - bestTargetY!) < 1e-6)) {
          minX = Math.min(minX, t.bounds.min.x);
          maxX = Math.max(maxX, t.bounds.max.x);
          refPos.push({ x: (t.bounds.min.x + t.bounds.max.x) / 2, y: bestTargetY });
        }
      }

      guides.push({
        axis: "y",
        coord: bestTargetY,
        from: minX,
        to: maxX,
        refPos,
        targetKind: bestTarget.kind,
      });
    }
  }

  return {
    snappedWorld: { x: snappedX, y: snappedY },
    guides,
  };
}

export interface PointAlignmentResult {
  snappedWorld: Vec2;
  guides: AlignmentGuide[];
}

/**
 * Test a point position against target alignment lines and snap its X and/or Y coordinates.
 */
export function findAlignmentGuidesForPoint(
  rawWorld: Vec2,
  targets: AlignmentTarget[],
  view: Viewport,
  pixelTolerance = 6,
): PointAlignmentResult {
  let snappedX = rawWorld.x;
  let snappedY = rawWorld.y;
  const guides: AlignmentGuide[] = [];

  // Check X alignment
  let bestXPx = pixelTolerance;
  let bestTargetX: number | null = null;
  let bestXTarget: AlignmentTarget | null = null;

  for (const target of targets) {
    for (const tx of target.xLines) {
      const px = Math.abs(rawWorld.x - tx) * view.scale;
      if (px <= bestXPx) {
        bestXPx = px;
        bestTargetX = tx;
        bestXTarget = target;
      }
    }
  }

  if (bestTargetX !== null && bestXTarget !== null) {
    snappedX = bestTargetX;
    let minY = Math.min(rawWorld.y, bestXTarget.bounds.min.y);
    let maxY = Math.max(rawWorld.y, bestXTarget.bounds.max.y);
    const refPos: Vec2[] = [
      { x: bestTargetX, y: (bestXTarget.bounds.min.y + bestXTarget.bounds.max.y) / 2 },
      { x: bestTargetX, y: rawWorld.y },
    ];

    for (const t of targets) {
      if (t !== bestXTarget && t.xLines.some((tx) => Math.abs(tx - bestTargetX!) < 1e-6)) {
        minY = Math.min(minY, t.bounds.min.y);
        maxY = Math.max(maxY, t.bounds.max.y);
        refPos.push({ x: bestTargetX, y: (t.bounds.min.y + t.bounds.max.y) / 2 });
      }
    }

    guides.push({
      axis: "x",
      coord: bestTargetX,
      from: minY,
      to: maxY,
      refPos,
      targetKind: bestXTarget.kind,
    });
  }

  // Check Y alignment
  let bestYPx = pixelTolerance;
  let bestTargetY: number | null = null;
  let bestYTarget: AlignmentTarget | null = null;

  for (const target of targets) {
    for (const ty of target.yLines) {
      const px = Math.abs(rawWorld.y - ty) * view.scale;
      if (px <= bestYPx) {
        bestYPx = px;
        bestTargetY = ty;
        bestYTarget = target;
      }
    }
  }

  if (bestTargetY !== null && bestYTarget !== null) {
    snappedY = bestTargetY;
    let minX = Math.min(rawWorld.x, bestYTarget.bounds.min.x);
    let maxX = Math.max(rawWorld.x, bestYTarget.bounds.max.x);
    const refPos: Vec2[] = [
      { x: (bestYTarget.bounds.min.x + bestYTarget.bounds.max.x) / 2, y: bestTargetY },
      { x: rawWorld.x, y: bestTargetY },
    ];

    for (const t of targets) {
      if (t !== bestYTarget && t.yLines.some((ty) => Math.abs(ty - bestTargetY!) < 1e-6)) {
        minX = Math.min(minX, t.bounds.min.x);
        maxX = Math.max(maxX, t.bounds.max.x);
        refPos.push({ x: (t.bounds.min.x + t.bounds.max.x) / 2, y: bestTargetY });
      }
    }

    guides.push({
      axis: "y",
      coord: bestTargetY,
      from: minX,
      to: maxX,
      refPos,
      targetKind: bestYTarget.kind,
    });
  }

  // If both X and Y snapped to the exact same 0-size reference point (e.g. origin or extra anchor point),
  // avoid collapsing diagonal motion (e.g. 45°) into a single 0D point.
  if (
    bestXTarget !== null &&
    bestYTarget !== null &&
    bestXTarget === bestYTarget &&
    bestXTarget.bounds.min.x === bestXTarget.bounds.max.x &&
    bestXTarget.bounds.min.y === bestXTarget.bounds.max.y
  ) {
    const diffX = Math.abs(rawWorld.x - bestTargetX!);
    const diffY = Math.abs(rawWorld.y - bestTargetY!);
    const diffDiff = Math.abs(diffX - diffY) * view.scale;
    if (diffDiff < 1.0) {
      // Roughly equal distance (diagonal): do not snap either axis to this point
      snappedX = rawWorld.x;
      snappedY = rawWorld.y;
      guides.length = 0;
    } else if (diffX < diffY) {
      // Dominantly vertical alignment (closer in X)
      snappedY = rawWorld.y;
      const yIdx = guides.findIndex((g) => g.axis === "y");
      if (yIdx >= 0) guides.splice(yIdx, 1);
    } else {
      // Dominantly horizontal alignment (closer in Y)
      snappedX = rawWorld.x;
      const xIdx = guides.findIndex((g) => g.axis === "x");
      if (xIdx >= 0) guides.splice(xIdx, 1);
    }
  }

  return {
    snappedWorld: { x: snappedX, y: snappedY },
    guides,
  };
}

/**
 * Only the guides that `pos` is on. A point that snaps to something goes there and
 * not to the guide, and a guide beside it says "in line" of a point that isn't.
 */
export function guidesThrough(guides: AlignmentGuide[], pos: Vec2): AlignmentGuide[] {
  return guides.filter((g) => Math.abs((g.axis === "x" ? pos.x : pos.y) - g.coord) < 1e-6);
}

/**
 * Convenience helper for tools to evaluate alignment guides for a point/cursor event.
 * If ctrlKey is true or e.snap is active, handles fallback/priority correctly.
 */
export function resolvePointAlignment(
  rawWorld: Vec2,
  world: Vec2,
  snap: unknown,
  targets: AlignmentTarget[],
  view: Viewport,
  ctrlKey = false,
  pixelTolerance = 6,
): { pos: Vec2; guides: AlignmentGuide[] } {
  if (ctrlKey) {
    return { pos: world, guides: [] };
  }
  const alignRes = findAlignmentGuidesForPoint(rawWorld, targets, view, pixelTolerance);
  if (snap) {
    return { pos: world, guides: guidesThrough(alignRes.guides, world) };
  }
  const hasX = alignRes.guides.some((g) => g.axis === "x");
  const hasY = alignRes.guides.some((g) => g.axis === "y");
  return {
    pos: {
      x: hasX ? alignRes.snappedWorld.x : world.x,
      y: hasY ? alignRes.snappedWorld.y : world.y,
    },
    guides: alignRes.guides,
  };
}
