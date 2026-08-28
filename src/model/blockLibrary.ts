/**
 * The saved-block library: named, reusable blocks persisted in localStorage.
 *
 * Phase 2 of the rigid-blocks plan ("SolidWorks saved blocks"). A block is saved
 * as its members' plain entity snapshots in a CANONICAL local frame — origin at
 * (0,0), rotation 0 — so re-inserting it at a chosen origin/angle/scale is a
 * single scale-rotate-translate pass, and the library never holds live `Entity`
 * instances (localStorage cannot round-trip a class).
 *
 * The same shape of store as `cam/toolLibrary.ts`: a tiny array behind one
 * {@link StorageKeys} key, degraded rather than thrown on a corrupt read.
 */

import { StorageKeys } from "../core/storageKeys";
import { applyRotate, applyScale, selectionBounds } from "../core/transform";
import type { Vec2 } from "../core/vec2";
import {
  entityFromSnapshot,
  entityToSnapshot,
  type BlockDefinition,
  type CADDocument,
  type EntitySnapshot,
  type GroupDef,
} from "./document";
import type { Entity } from "./entities";
import { nextId } from "./ids";

const STORAGE_KEY = StorageKeys.blockLibrary;

/** A saved block: a name plus the member snapshots in local frame. */
export interface BlockDef {
  id: string;
  name: string;
  entities: EntitySnapshot[];
  updatedAt: number;
}

function newBlockId(): string {
  return `blklib-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/** Every saved block, most recently saved last. Never throws. */
export function listBlocks(): BlockDef[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as BlockDef[]) : [];
  } catch {
    return [];
  }
}

function persist(blocks: BlockDef[]): void {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(blocks));
}

export function getBlock(id: string): BlockDef | undefined {
  return listBlocks().find((b) => b.id === id);
}

export function saveBlock(name: string, entities: EntitySnapshot[]): BlockDef {
  const def: BlockDef = {
    id: newBlockId(),
    name: name.trim() || "Block",
    entities,
    updatedAt: Date.now(),
  };
  persist([...listBlocks(), def]);
  return def;
}

export function deleteBlock(id: string): void {
  persist(listBlocks().filter((b) => b.id !== id));
}

/** Rename a saved block in place (a trim-to-empty name falls back to "Block"). */
export function renameBlock(id: string, name: string): void {
  const next = name.trim() || "Block";
  persist(
    listBlocks().map((b) => (b.id === id ? { ...b, name: next, updatedAt: Date.now() } : b)),
  );
}

/** The block's members as live entities, or an empty array if any are missing. */
function blockMembers(doc: CADDocument, block: GroupDef): Entity[] {
  return block.entityIds
    .map((id) => doc.entities.find((e) => e.id === id))
    .filter((e): e is Entity => e !== undefined);
}

/**
 * Serialize a block's members in their canonical local frame — origin (0,0),
 * angle 0 — ready to store. Members are duplicated (never mutated), so saving a
 * block leaves the document untouched.
 */
export function captureBlock(doc: CADDocument, block: GroupDef, scale = 1): EntitySnapshot[] {
  const members = blockMembers(doc, block);
  if (members.length === 0) return [];
  const clones = members.map((e) => e.duplicate());
  const o = block.origin ?? { x: 0, y: 0 };
  const a = block.angle ?? 0;
  if (a !== 0) applyRotate(clones, o.x, o.y, -a);
  if (o.x !== 0 || o.y !== 0) for (const c of clones) c.translate({ x: -o.x, y: -o.y });
  // Un-scale so the definition is canonical: a linked instance's members are baked
  // at `scale` in world, but the definition stores unscaled local geometry.
  if (scale !== 1) applyScale(clones, 0, 0, 1 / scale, 1 / scale);
  return clones.map((c) => {
    c.selected = false;
    return { ...entityToSnapshot(c), selected: false };
  });
}

export interface InsertBlockOptions {
  /** Where the block's origin lands, in world mm. */
  origin: Vec2;
  /** Rotation, radians CCW (default 0). */
  angle?: number;
  /** Uniform insert-time scale factor (default 1). Bake-on-scale, per the plan. */
  scale?: number;
}

/**
 * Materialize a saved block into the document as fresh, selected entities: scale
 * about the origin, rotate, then translate. The caller freezes them into a block
 * (or leaves them loose) — instantiation itself writes no group.
 */
/**
 * Revive a definition's member snapshots as fresh entities, transformed by the
 * requested scale → rotation → translation. Pure: writes no document state, so
 * both {@link instantiateBlock} and {@link rematerializeInstances} share it.
 */
export function materializeMembers(
  entities: EntitySnapshot[],
  opts: InsertBlockOptions,
  reuseIds?: readonly string[],
): Entity[] {
  const scale = opts.scale && opts.scale > 0 ? opts.scale : 1;
  const angle = opts.angle ?? 0;
  const out: Entity[] = [];
  for (const [i, es] of entities.entries()) {
    // A library/definition block is not the document it came from: every revived
    // member gets a fresh id so inserting twice cannot collide, and the stored
    // ids (from some other document) never enter this one's id counters.
    //
    // `reuseIds` is the exception, and only re-materialisation passes it: that
    // is not a new insert but the SAME members being rebuilt in place, so a
    // fresh id there silently cut every toolpath, constraint and dimension bound
    // to them (see rematerializeInstances). Indexed against `entities`, not
    // `out`, so a snapshot that fails to revive cannot shift the mapping.
    const e = entityFromSnapshot(es, reuseIds?.[i] ?? nextId("ent"));
    if (!e) continue;
    out.push(e);
  }
  if (scale !== 1) applyScale(out, 0, 0, scale, scale);
  if (angle !== 0) applyRotate(out, 0, 0, angle);
  if (opts.origin.x !== 0 || opts.origin.y !== 0) {
    for (const e of out) e.translate({ x: opts.origin.x, y: opts.origin.y });
  }
  return out;
}

/**
 * Materialize a saved block into the document as fresh, selected entities: scale
 * about the origin, rotate, then translate. The caller freezes them into a block
 * (or leaves them loose) — instantiation itself writes no group.
 */
export function instantiateBlock(
  doc: CADDocument,
  def: { entities: EntitySnapshot[] },
  opts: InsertBlockOptions,
): Entity[] {
  const entities = materializeMembers(def.entities, opts);
  doc.clearSelection();
  for (const e of entities) {
    doc.entities.push(e);
    e.selected = true;
  }
  doc.emitChange();
  return entities;
}

/**
 * Insert a saved block and re-freeze it as a rigid block (when it has two or more
 * members), origin at the insert point, angle as requested. The single history
 * step is the caller's job.
 */
export function insertBlockAsGroup(
  doc: CADDocument,
  def: BlockDef,
  opts: InsertBlockOptions,
): Entity[] {
  const entities = instantiateBlock(doc, def, opts);
  if (entities.length >= 2) {
    const scale = opts.scale && opts.scale > 0 ? opts.scale : 1;
    doc.groups.push({
      id: nextId("blk"),
      name: def.name,
      entityIds: entities.map((e) => e.id),
      rigid: true,
      origin: { ...opts.origin },
      angle: opts.angle ?? 0,
      ...(scale !== 1 ? { scale } : {}),
    });
    doc.emitChange();
  }
  return entities;
}

/** Find the linked definition in the document, or add it (id from the library). */
function findOrAddDefinition(doc: CADDocument, libDef: BlockDef): BlockDefinition {
  const existing = doc.blockDefinitions.find((d) => d.id === libDef.id);
  if (existing) return existing;
  const def: BlockDefinition = { id: libDef.id, name: libDef.name, entities: libDef.entities };
  doc.blockDefinitions.push(def);
  return def;
}

/**
 * Insert a saved block as a LINKED instance: its definition is stored in the
 * document (durable in the .rcam) and the new group carries `definitionId`, so
 * two inserts of the same library block share one definition. This is the data
 * model behind "edit the definition, update every instance".
 */
export function insertLinkedBlock(
  doc: CADDocument,
  libDef: BlockDef,
  opts: InsertBlockOptions,
): Entity[] {
  const def = findOrAddDefinition(doc, libDef);
  const entities = instantiateBlock(doc, def, opts);
  if (entities.length >= 2) {
    const scale = opts.scale && opts.scale > 0 ? opts.scale : 1;
    doc.groups.push({
      id: nextId("blk"),
      name: def.name,
      entityIds: entities.map((e) => e.id),
      rigid: true,
      origin: { ...opts.origin },
      angle: opts.angle ?? 0,
      definitionId: def.id,
      ...(scale !== 1 ? { scale } : {}),
    });
    doc.emitChange();
  }
  return entities;
}

/**
 * Re-materialize every linked instance of `definition` from its (updated) member
 * snapshots. Each instance keeps its own origin/angle/scale.
 *
 * Members are rebuilt in place and **keep their ids**. They used to be dropped
 * and replaced with fresh ones, which meant `pruneReferences` then filtered
 * every reference to them away: a Profile op on a linked instance came back with
 * `entityIds: []` — still in the CAM list, correctly named, bound to nothing —
 * and constraints and dimensions on those members went the same way. That fired
 * on the ordinary Phase 2b workflow (edit one instance, all instances update),
 * and it fired on EVERY instance of the definition, not just the edited one.
 *
 * Ids are mapped by position: `def.entities[i]` is instance member `i`. That is
 * exact for the instance just edited, because `captureBlock` builds
 * `def.entities` from that instance's `entityIds` in order. For the other
 * instances it holds whenever the definition's membership is unchanged, which is
 * the case for a pure geometry edit. If a member was deleted during the edit the
 * lists are shorter than those instances' id lists; the surplus ids simply go
 * unused and those references are pruned, which is correct — that geometry is
 * genuinely gone.
 */
export function rematerializeInstances(doc: CADDocument, def: BlockDefinition): void {
  const linked = doc.groups.filter((g) => g.definitionId === def.id);
  if (linked.length === 0) return;
  const removed = new Set(linked.flatMap((g) => g.entityIds));
  doc.entities = doc.entities.filter((e) => !removed.has(e.id));
  for (const g of linked) {
    const members = materializeMembers(
      def.entities,
      {
        origin: g.origin ?? { x: 0, y: 0 },
        angle: g.angle ?? 0,
        scale: g.scale ?? 1,
      },
      g.entityIds,
    );
    for (const m of members) doc.entities.push(m);
    g.entityIds = members.map((m) => m.id);
    g.rigid = true;
  }
  doc.pruneReferences();
  doc.emitChange();
}

/**
 * Rename a linked block definition and every instance group that references it,
 * so the design tree, future linked inserts and the .rcam agree on one name.
 * A no-op when the definition id is unknown.
 */
export function renameBlockDefinition(
  doc: CADDocument,
  definitionId: string,
  name: string,
): void {
  const def = doc.blockDefinitions.find((d) => d.id === definitionId);
  if (!def) return;
  const next = name.trim() || "Block";
  def.name = next;
  for (const g of doc.groups) if (g.definitionId === definitionId) g.name = next;
  doc.emitChange();
}

/**
 * The `rigid`/`origin`/`angle` a block carries once its edit is finished.
 *
 * Extracted so its two callers cannot drift: {@link finishBlockEdit} applies it
 * to the live document, and `serializeDoc` applies it to the FILE alone — a save
 * taken mid-edit must write a re-openable block without ending the user's edit.
 *
 * A LINKED instance keeps its origin: that origin is where the definition's local
 * (0,0) lands, so re-centring it on the edited members' bbox would silently shift
 * the instance the next time the definition re-materialises. A plain block has no
 * such anchor, so it re-centres.
 */
export function frozenBlockFields(
  doc: CADDocument,
  blk: GroupDef,
): { rigid: true; origin?: Vec2; angle?: number } {
  if (blk.definitionId) return { rigid: true };
  const members = blockMembers(doc, blk);
  const bounds = members.length > 0 ? selectionBounds(members) : null;
  if (!bounds) return { rigid: true };
  return {
    rigid: true,
    origin: {
      x: (bounds.min.x + bounds.max.x) / 2,
      y: (bounds.min.y + bounds.max.y) / 2,
    },
    angle: blk.angle ?? 0,
  };
}

/**
 * Finish editing a block (the shared finish for the Edit Block command and the
 * design tree). A linked instance re-captures its edited members back into the
 * shared definition and re-projects every instance; a plain block re-freezes with
 * a fresh origin (bbox centre), keeping the angle it had before the edit.
 */
export function finishBlockEdit(doc: CADDocument, blockId: string): void {
  const blk = doc.groups.find((g) => g.id === blockId);
  if (!blk) return;
  if (blk.definitionId) {
    const def = doc.blockDefinitions.find((d) => d.id === blk.definitionId);
    if (def) {
      def.entities = captureBlock(doc, blk, blk.scale ?? 1);
      rematerializeInstances(doc, def);
    }
  } else if (blk.entityIds.length > 0) {
    // Keep the block's angle: editing its SHAPE must not level it. (Rotating the
    // members *during* the edit is the deferred local-space variant — the angle
    // here only reflects the rotation the block had coming in.)
    Object.assign(blk, frozenBlockFields(doc, blk));
  }
  doc.editingBlockId = null;
  doc.emitChange();
}
