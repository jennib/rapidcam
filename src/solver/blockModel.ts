import { add, len, rotate, sub, type Vec2 } from "../core/vec2";
import { blockSubtree, dofRootOf } from "../model/blockTree";
import { lineRefEntityId } from "../model/constraints";
import type { CADDocument, GroupDef } from "../model/document";
import type { Entity, EntityId } from "../model/entities";

/** A rigid block that actually carries transform variables. */
export type DofBlock = GroupDef & { rigid: true; origin: Vec2; angle: number };

/**
 * The solver's view of rigid blocks, built once per pass.
 *
 * Extracted because `solve()` and the rank guard each grew their own copy of
 * this setup — the same eight structures spelled out twice, with nothing making
 * them agree. Nesting changes what every one of them means, and a rank guard
 * that models blocks differently from the solve it guards reports freedoms the
 * solve does not have.
 *
 * **Who carries the DOFs (plan §14.2).** A block is rigid, so everything inside
 * it — including child blocks — is frozen relative to it: the whole subtree is
 * ONE rigid body, and its 3 transform variables belong to the outermost *frozen*
 * ancestor. Descendant blocks contribute no variables at all, which is why a
 * nested block cannot produce the phantom DOFs that plan §13.1 measured.
 *
 * "Outermost **frozen**" is also what makes Edit Block work with no special
 * case: an edited parent is not rigid, so a still-rigid child becomes its own
 * DOF root and moves as a unit inside the edit.
 */
export interface BlockModel {
  /** The blocks carrying transform variables — DOF roots only. */
  blocks: DofBlock[];
  /** Every entity in a block subtree → the DOF root that moves it. */
  blockByEntity: Map<EntityId, DofBlock>;
  /** Every GROUP id in a block subtree → the DOF root that moves it, so a
   *  block-level dimension on a nested child resolves to the root's variables. */
  blockById: Map<string, DofBlock>;
  /** `${entityId}:${pointKey}` → offset in the DOF root's local frame. */
  blockLocal: Map<string, Vec2>;
  /** DOF root id → the farthest member distance, for anchor scaling of θ. */
  blockRadius: Map<string, number>;
  /** DOF roots whose transform is locked by a `fixed` constraint. */
  fixedBlocks: Set<string>;
  /** Re-derive every member point — and every descendant block's stored
   *  origin/angle — from the DOF roots' current transforms. */
  reprojectBlocks: () => void;
  /** True when every referenced id resolves to the SAME DOF root, so the
   *  constraint or dimension is internal to one rigid body and cannot be
   *  satisfied by moving anything. */
  isInternalToBlock: (refs: string[]) => boolean;
  /** Entity/point refs of a constraint or dimension. */
  entityRefsOf: (c: { entities?: string[]; points?: { entityId: string }[] }) => string[];
}

/** A descendant block's placement in its DOF root's local frame. */
interface ChildLocal {
  block: GroupDef;
  origin: Vec2;
  angle: number;
}

/**
 * Build the block model for a solve pass.
 *
 * `include` narrows it to a subset of entity ids (the rank guard's `affected`
 * set); omit it to model the whole document. A block is modelled when any entity
 * in its subtree is included, and only the included entities are re-projected —
 * matching what the rank guard did before, but now from the same code as the
 * solve.
 */
export function buildBlockModel(
  doc: CADDocument,
  byId: Map<EntityId, Entity>,
  include?: (id: EntityId) => boolean,
): BlockModel {
  const inSet = include ?? (() => true);
  const subtreeOf = new Map<string, GroupDef[]>();
  const blocks: DofBlock[] = [];
  for (const g of doc.groups) {
    if (g.rigid !== true || g.origin === undefined || typeof g.angle !== "number") continue;
    // Only the outermost FROZEN block carries variables; a nested one is part of
    // its root's rigid body.
    if (dofRootOf(doc, g) !== g) continue;
    const subtree = blockSubtree(doc, g);
    if (!subtree.some((s) => s.entityIds.some((id) => inSet(id)))) continue;
    subtreeOf.set(g.id, subtree);
    blocks.push(g as DofBlock);
  }

  const blockByEntity = new Map<EntityId, DofBlock>();
  const blockById = new Map<string, DofBlock>();
  const blockLocal = new Map<string, Vec2>();
  const blockRadius = new Map<string, number>();
  const fixedBlocks = new Set<string>();
  const childLocals = new Map<string, ChildLocal[]>();

  for (const blk of blocks) {
    let radius = 0;
    const children: ChildLocal[] = [];
    for (const g of subtreeOf.get(blk.id) ?? [blk]) {
      blockById.set(g.id, blk);
      if (g !== blk && g.origin !== undefined && typeof g.angle === "number") {
        // A nested block's own origin/angle are referable anchors (Phase 2c), so
        // they have to travel with the root rather than stay behind where the
        // root's members moved out from under them.
        children.push({
          block: g,
          origin: rotate(sub(g.origin, blk.origin), -blk.angle),
          angle: g.angle - blk.angle,
        });
      }
      for (const id of g.entityIds) {
        if (!inSet(id)) continue;
        const ent = byId.get(id);
        if (!ent) continue;
        blockByEntity.set(id, blk);
        // `dragOnlyPoints` too — a polybezier's handles are not solver DOFs,
        // but they are geometry, and a rigid body carries ALL of its geometry.
        // Capturing only the knots and reprojecting those moves each knot to
        // the right rotated place while `setPoint` merely TRANSLATES its
        // handles with it: the curve ends up in position with its bulges still
        // pointing the way they did before the block turned.
        for (const p of [...ent.dofPoints(), ...ent.dragOnlyPoints()]) {
          const local = rotate(sub(p.pos, blk.origin), -blk.angle);
          blockLocal.set(`${id}:${p.key}`, local);
          const d = len(local);
          if (d > radius) radius = d;
        }
      }
    }
    childLocals.set(blk.id, children);
    blockRadius.set(blk.id, radius || 1);
  }

  for (const c of doc.constraints) {
    if (c.type !== "fixed") continue;
    for (const id of c.entities) {
      const blk = blockByEntity.get(id);
      if (blk) fixedBlocks.add(blk.id);
    }
  }

  const reprojectBlocks = (): void => {
    for (const blk of blocks) {
      const o = blk.origin;
      const a = blk.angle;
      for (const g of subtreeOf.get(blk.id) ?? [blk]) {
        for (const id of g.entityIds) {
          if (!inSet(id)) continue;
          const ent = byId.get(id);
          if (!ent) continue;
          // Knots FIRST, then handles — the order the spread gives. Setting a
          // knot translates its handles along with it, so the handles must be
          // written afterwards to land on their own rotated positions.
          for (const p of [...ent.dofPoints(), ...ent.dragOnlyPoints()]) {
            const r = blockLocal.get(`${id}:${p.key}`);
            if (r) ent.setPoint(p.key, add(rotate(r, a), o));
          }
        }
      }
      for (const ch of childLocals.get(blk.id) ?? []) {
        ch.block.origin = add(rotate(ch.origin, a), o);
        ch.block.angle = ch.angle + a;
      }
    }
  };

  const entityRefsOf = (c: { entities?: string[]; points?: { entityId: string }[] }): string[] => [
    ...(c.entities ?? []).map(lineRefEntityId),
    ...(c.points ?? []).map((pt) => pt.entityId),
  ];

  const isInternalToBlock = (refs: string[]): boolean => {
    if (refs.length === 0) return false;
    let blockId: string | null = null;
    for (const id of refs) {
      const blk = blockByEntity.get(id) ?? blockById.get(id);
      if (!blk) return false;
      if (blockId === null) blockId = blk.id;
      else if (blockId !== blk.id) return false;
    }
    return true;
  };

  return {
    blocks,
    blockByEntity,
    blockById,
    blockLocal,
    blockRadius,
    fixedBlocks,
    reprojectBlocks,
    isInternalToBlock,
    entityRefsOf,
  };
}
