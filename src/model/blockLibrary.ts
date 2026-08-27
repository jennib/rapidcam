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
import { applyRotate, applyScale } from "../core/transform";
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
export function captureBlock(doc: CADDocument, block: GroupDef): EntitySnapshot[] {
  const members = blockMembers(doc, block);
  if (members.length === 0) return [];
  const clones = members.map((e) => e.duplicate());
  const o = block.origin ?? { x: 0, y: 0 };
  const a = block.angle ?? 0;
  if (a !== 0) applyRotate(clones, o.x, o.y, -a);
  if (o.x !== 0 || o.y !== 0) for (const c of clones) c.translate({ x: -o.x, y: -o.y });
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
export function instantiateBlock(
  doc: CADDocument,
  def: { entities: EntitySnapshot[] },
  opts: InsertBlockOptions,
): Entity[] {
  const scale = opts.scale && opts.scale > 0 ? opts.scale : 1;
  const angle = opts.angle ?? 0;
  const entities: Entity[] = [];
  for (const es of def.entities) {
    // A library block is not the document it came from: every revived member gets
    // a fresh id so inserting twice cannot collide, and the stored ids (from some
    // other document) never enter this one's id counters.
    const e = entityFromSnapshot(es, nextId("ent"));
    if (!e) continue;
    entities.push(e);
  }
  if (scale !== 1) applyScale(entities, 0, 0, scale, scale);
  if (angle !== 0) applyRotate(entities, 0, 0, angle);
  if (opts.origin.x !== 0 || opts.origin.y !== 0) {
    for (const e of entities) e.translate({ x: opts.origin.x, y: opts.origin.y });
  }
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
    doc.groups.push({
      id: nextId("blk"),
      name: def.name,
      entityIds: entities.map((e) => e.id),
      rigid: true,
      origin: { ...opts.origin },
      angle: opts.angle ?? 0,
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
    doc.groups.push({
      id: nextId("blk"),
      name: def.name,
      entityIds: entities.map((e) => e.id),
      rigid: true,
      origin: { ...opts.origin },
      angle: opts.angle ?? 0,
      definitionId: def.id,
    });
    doc.emitChange();
  }
  return entities;
}
