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
import { rotate } from "../core/vec2";
import {
  blockChain,
  blockSubtree,
  blockSubtreeEntityIds,
  childGroupsOf,
  wouldCycle,
} from "./blockTree";
import {
  type BlockChildRef,
  type BlockDefinition,
  type CADDocument,
  type EntitySnapshot,
  entityFromSnapshot,
  entityToSnapshot,
  type GroupDef,
} from "./document";
import type { Entity } from "./entities";
import { uniqueId } from "./ids";

const STORAGE_KEY = StorageKeys.blockLibrary;

/** A saved block: a name plus the member snapshots in local frame. */
export interface BlockDef {
  id: string;
  name: string;
  entities: EntitySnapshot[];
  /** Nested block references, when the saved block contains blocks (Phase 3). */
  children?: BlockChildRef[];
  /**
   * Every definition `children` reaches, transitively — the saved block's
   * closure. A library entry has to be self-contained: inserting it into a
   * document that has never seen the child definitions must still bring the
   * whole tree, the way WBLOCK writes the full definition closure.
   */
  definitions?: BlockDefinition[];
  updatedAt: number;
}

function newBlockId(): string {
  return uniqueId("blklib");
}

/**
 * An id for a definition that will live in the LIBRARY, i.e. outside any one
 * document.
 *
 * This was once the only `bdef` id that had to be globally unique, because a
 * counter (`bdef1`, `bdef2`, ...) collides the moment two documents meet: both
 * mint `bdef1`, and inserting both into a third makes `findOrAddDefinition`
 * match on the id and silently hand the second insert the FIRST one's geometry.
 * The document-scoped mint below now uses {@link uniqueId} too — a `.rcam` is
 * itself something that travels — so the two agree; kept as its own function
 * because "the id for a LIBRARY definition" is still a distinct thing to name.
 */
function newDefinitionId(): string {
  return uniqueId("bdef");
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

export function saveBlock(
  name: string,
  entities: EntitySnapshot[],
  nested?: { children?: BlockChildRef[]; definitions?: BlockDefinition[] },
): BlockDef {
  const def: BlockDef = {
    id: newBlockId(),
    name: name.trim() || "Block",
    entities,
    ...(nested?.children && nested.children.length > 0 ? { children: nested.children } : {}),
    ...(nested?.definitions && nested.definitions.length > 0
      ? { definitions: nested.definitions }
      : {}),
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
  persist(listBlocks().map((b) => (b.id === id ? { ...b, name: next, updatedAt: Date.now() } : b)));
}

/** The block's members as live entities, or an empty array if any are missing. */
/**
 * A block's DIRECT entity members — deliberately not its subtree.
 *
 * `captureBlock` is the only caller and direct is what it wants: a nested child
 * becomes a {@link BlockChildRef}, never a second copy of its geometry inside
 * the parent's `entities`.
 *
 * Named `directMembers`, not `blockMembers`, because `core/transform.ts` has a
 * `blockSubtreeMembers` that means the OPPOSITE — one name for two meanings is
 * how `frozenBlockFields` came to measure the wrong extent.
 */
function directMembers(doc: CADDocument, block: GroupDef): Entity[] {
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
  const members = directMembers(doc, block);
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

/**
 * Capture a block AND its nested children for the saved-block library, without
 * touching the document.
 *
 * The in-document capture ({@link captureIntoDefinition}) promotes a plain child
 * to a definition in place, which is right there because the parent is already
 * definition-backed. Saving to the library is not: converting a user's plain
 * child blocks into linked instances as a side effect of "Save Block" would be a
 * surprise. So child definitions are minted DETACHED here and travel with the
 * library entry as its closure.
 */
export function captureBlockTree(
  doc: CADDocument,
  block: GroupDef,
  scale = 1,
): { entities: EntitySnapshot[]; children: BlockChildRef[]; definitions: BlockDefinition[] } {
  const entities = captureBlock(doc, block, scale);
  const children: BlockChildRef[] = [];
  const definitions: BlockDefinition[] = [];
  const origin = block.origin ?? { x: 0, y: 0 };
  const angle = block.angle ?? 0;
  for (const child of childGroupsOf(doc, block.id)) {
    const childScale = child.scale ?? 1;
    const inner = captureBlockTree(doc, child, childScale);
    const existing = child.definitionId
      ? doc.blockDefinitions.find((d) => d.id === child.definitionId)
      : undefined;
    const id = existing?.id ?? newDefinitionId();
    definitions.push({
      id,
      name: child.name || existing?.name || "Block",
      entities: inner.entities,
      ...(inner.children.length > 0 ? { children: inner.children } : {}),
    });
    for (const d of inner.definitions) {
      if (!definitions.some((x) => x.id === d.id)) definitions.push(d);
    }
    const co = child.origin ?? { x: 0, y: 0 };
    const rel = rotate({ x: co.x - origin.x, y: co.y - origin.y }, -angle);
    const relScale = childScale / scale;
    children.push({
      definitionId: id,
      origin: { x: rel.x / scale, y: rel.y / scale },
      angle: (child.angle ?? 0) - angle,
      ...(relScale !== 1 ? { scale: relScale } : {}),
    });
  }
  return { entities, children, definitions };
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
    const e = entityFromSnapshot(es, reuseIds?.[i] ?? uniqueId("ent"));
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
 * Insert a saved block and re-freeze it as a rigid block, origin at the insert
 * point, angle as requested. The single history step is the caller's job.
 *
 * A block with NESTED children always brings its child definitions into the
 * document, even for a plain (unlinked) insert: a nested block is a reference to
 * a definition, so there is no other form for it to take. Only the top level is
 * a copy.
 */
export function insertBlockAsGroup(
  doc: CADDocument,
  def: BlockDef,
  opts: InsertBlockOptions,
): Entity[] {
  if (def.children && def.children.length > 0) {
    const before = new Set(doc.groups.map((g) => g.id));
    const entities = insertLinkedBlock(doc, def, opts);
    // The top level is a COPY, not a link: drop its definitionId so editing it
    // does not propagate. The child references stay linked.
    //
    // Found by "which of the NEW groups has no parent", not by "the first group
    // holding one of these entities" — the latter reads as a position in
    // `doc.groups` and would silently pick a child if the push order ever
    // changed.
    const top = doc.groups.find((g) => !before.has(g.id) && g.parentGroupId === undefined);
    if (top) top.definitionId = undefined;
    doc.pruneBlockDefinitions();
    return entities;
  }
  const parent = doc.editingBlock;
  const entities = instantiateBlock(doc, def, opts);
  if (entities.length >= 2) {
    const scale = opts.scale && opts.scale > 0 ? opts.scale : 1;
    const ids = new Set(entities.map((e) => e.id));
    // `instantiateBlock` pushes onto `doc.entities` directly, but the block
    // being edited may have adopted nothing — the members belong to the new
    // block, and only the new BLOCK is nested inside the edited one.
    if (parent) {
      const p = doc.groups.find((g) => g.id === parent);
      if (p) p.entityIds = p.entityIds.filter((id) => !ids.has(id));
    }
    doc.groups.push({
      id: uniqueId("grp"),
      name: def.name,
      entityIds: entities.map((e) => e.id),
      ...(parent ? { parentGroupId: parent } : {}),
      rigid: true,
      origin: { ...opts.origin },
      angle: opts.angle ?? 0,
      ...(scale !== 1 ? { scale } : {}),
    });
    doc.emitChange();
  }
  return entities;
}

/**
 * Find the linked definition in the document, or add it (id from the library),
 * together with every child definition the library entry carries — a saved
 * block is self-contained, so inserting it into a document that has never seen
 * its children must bring the whole closure.
 */
function findOrAddDefinition(doc: CADDocument, libDef: BlockDef): BlockDefinition {
  for (const child of libDef.definitions ?? []) {
    if (!doc.blockDefinitions.some((d) => d.id === child.id)) {
      doc.blockDefinitions.push({
        id: child.id,
        name: child.name,
        entities: child.entities,
        ...(child.children ? { children: child.children } : {}),
      });
    }
  }
  const existing = doc.blockDefinitions.find((d) => d.id === libDef.id);
  if (existing) return existing;
  const def: BlockDefinition = {
    id: libDef.id,
    name: libDef.name,
    entities: libDef.entities,
    ...(libDef.children ? { children: libDef.children } : {}),
  };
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
  // Inserting while inside Edit Block NESTS the insert in the block being
  // edited — AutoCAD BEDIT does the same, and it is the most direct way to
  // build a nested block. Refused when it would make a definition contain
  // itself, which AutoCAD refuses outright (plan §14.1).
  const parent = doc.editingBlock !== null
    ? doc.groups.find((g) => g.id === doc.editingBlock)
    : undefined;
  if (parent?.definitionId && wouldCycle(doc, parent.definitionId, libDef.id)) return [];
  const def = findOrAddDefinition(doc, libDef);
  const { entities, groups } = materializeDefinitionTree(doc, def, opts, {
    groupId: uniqueId("grp"),
    name: def.name,
    ...(parent ? { parentGroupId: parent.id } : {}),
  });
  if (entities.length === 0) return [];
  doc.clearSelection();
  for (const e of entities) {
    doc.entities.push(e);
    e.selected = true;
  }
  // A single-member block is degenerate (nothing to hold rigid), but a nested
  // one is not: the top level may own no geometry of its own at all.
  if (entities.length >= 2 || groups.length > 1) doc.groups.push(...groups);
  doc.emitChange();
  return entities;
}

/**
 * The existing id tree of a live instance, so a re-materialization can rebuild it
 * IN PLACE. Fresh ids here would cut every toolpath, constraint and dimension
 * bound to the old ones — the #152 defect — at every depth.
 */
export interface ReuseTree {
  groupId: string;
  entityIds: string[];
  children: ReuseTree[];
}

/** Snapshot the id tree of a live block instance, for id-stable rebuilding. */
export function reuseTreeOf(doc: CADDocument, group: GroupDef): ReuseTree {
  return {
    groupId: group.id,
    entityIds: [...group.entityIds],
    children: childGroupsOf(doc, group.id).map((c) => reuseTreeOf(doc, c)),
  };
}

/** What a definition tree materialises to: entities plus the block records. */
export interface MaterializedBlock {
  entities: Entity[];
  groups: GroupDef[];
}

/**
 * Materialize a definition AND its nested child references into world space.
 *
 * A child reference is placed in the parent definition's LOCAL frame, so its
 * world transform composes down the tree: scale multiplies, angle adds, and the
 * child's local origin is scaled and rotated into the parent's frame before
 * being offset. Uniform scale throughout, so the composition is a scalar product
 * — which is why bake-on-scale survives nesting (plan §14.5).
 *
 * Writes nothing: the caller pushes the returned entities and groups, so both
 * insert and re-materialize share one code path.
 */
export function materializeDefinitionTree(
  doc: CADDocument,
  def: BlockDefinition,
  opts: InsertBlockOptions,
  spec: { groupId: string; name: string; parentGroupId?: string },
  reuse?: ReuseTree,
): MaterializedBlock {
  const scale = opts.scale && opts.scale > 0 ? opts.scale : 1;
  const angle = opts.angle ?? 0;
  const entities = materializeMembers(def.entities, opts, reuse?.entityIds);
  const groups: GroupDef[] = [
    {
      id: spec.groupId,
      name: spec.name,
      entityIds: entities.map((e) => e.id),
      ...(spec.parentGroupId ? { parentGroupId: spec.parentGroupId } : {}),
      rigid: true,
      origin: { ...opts.origin },
      angle,
      definitionId: def.id,
      ...(scale !== 1 ? { scale } : {}),
    },
  ];
  const defById = new Map(doc.blockDefinitions.map((d) => [d.id, d]));
  for (const [i, ref] of (def.children ?? []).entries()) {
    const childDef = defById.get(ref.definitionId);
    if (!childDef) continue;
    const local = { x: ref.origin.x * scale, y: ref.origin.y * scale };
    const world = rotate(local, angle);
    const childReuse = reuse?.children[i];
    const child = materializeDefinitionTree(
      doc,
      childDef,
      {
        origin: { x: world.x + opts.origin.x, y: world.y + opts.origin.y },
        angle: angle + ref.angle,
        scale: scale * (ref.scale ?? 1),
      },
      {
        groupId: childReuse?.groupId ?? uniqueId("grp"),
        name: ref.name ?? childDef.name,
        parentGroupId: spec.groupId,
      },
      childReuse,
    );
    entities.push(...child.entities);
    groups.push(...child.groups);
  }
  return { entities, groups };
}

/**
 * Capture a live block back into its definition, INCLUDING its nested children.
 *
 * Direct members become `def.entities` in the block's canonical local frame;
 * each nested child block becomes a {@link BlockChildRef} placed in that same
 * frame. A child that is not yet a linked instance is promoted to a definition
 * of its own — AutoCAD mints an anonymous `*U` block for exactly this, and it is
 * the only representable form: a definition holds references, never a second
 * copy of the child's geometry.
 *
 * `BlockChildRef.scale` is RELATIVE to the parent while `GroupDef.scale` is
 * absolute, so the child's factor is divided by the parent's here and multiplied
 * back in `materializeDefinitionTree`. Getting that backwards rescales nested
 * geometry by the parent's factor with nothing to show for it.
 */
export function captureIntoDefinition(
  doc: CADDocument,
  block: GroupDef,
  def: BlockDefinition,
): void {
  const parentScale = block.scale ?? 1;
  def.entities = captureBlock(doc, block, parentScale);
  const origin = block.origin ?? { x: 0, y: 0 };
  const angle = block.angle ?? 0;
  const children: BlockChildRef[] = [];
  for (const child of childGroupsOf(doc, block.id)) {
    const childDef = definitionForChild(doc, child, def.id);
    if (!childDef) continue;
    const co = child.origin ?? { x: 0, y: 0 };
    const rel = rotate({ x: co.x - origin.x, y: co.y - origin.y }, -angle);
    const relScale = (child.scale ?? 1) / parentScale;
    children.push({
      definitionId: childDef.id,
      ...(child.name && child.name !== childDef.name ? { name: child.name } : {}),
      origin: { x: rel.x / parentScale, y: rel.y / parentScale },
      angle: (child.angle ?? 0) - angle,
      ...(relScale !== 1 ? { scale: relScale } : {}),
    });
  }
  // DELETE rather than assign undefined: `{ children: undefined }` still has the
  // key, and `serializeDoc` spreads the definition straight through, so the
  // schema (every $defs is additionalProperties:false) would be validating a
  // present property with no value.
  if (children.length > 0) def.children = children;
  else delete def.children;
}

/**
 * The definition a nested child block contributes to its parent's definition,
 * minting one when the child is a plain block. Returns null when linking the
 * child would make `parentDefId` contain itself — AutoCAD refuses such an insert
 * outright, and so does this (plan §14.1).
 */
function definitionForChild(
  doc: CADDocument,
  child: GroupDef,
  parentDefId: string,
): BlockDefinition | null {
  if (child.definitionId) {
    const existing = doc.blockDefinitions.find((d) => d.id === child.definitionId);
    if (!existing) return null;
    return wouldCycle(doc, parentDefId, existing.id) ? null : existing;
  }
  const def: BlockDefinition = {
    id: uniqueId("bdef"),
    name: child.name || "Block",
    entities: [],
  };
  doc.blockDefinitions.push(def);
  child.definitionId = def.id;
  captureIntoDefinition(doc, child, def);
  return def;
}

/**
 * Re-materialize every linked instance of `definition` from its (updated) member
 * snapshots. Each instance keeps its own origin/angle/scale.
 *
 * Members are rebuilt in place and **keep their ids** at every depth. They used
 * to be dropped and replaced with fresh ones, which meant `pruneReferences` then
 * filtered every reference to them away: a Profile op on a linked instance came
 * back with `entityIds: []` — still in the CAM list, correctly named, bound to
 * nothing — and constraints and dimensions on those members went the same way.
 * That fired on the ordinary Phase 2b workflow (edit one instance, all instances
 * update), and on EVERY instance of the definition, not just the edited one.
 *
 * Ids are mapped by position through {@link ReuseTree}: `def.entities[i]` is
 * instance member `i`, and `def.children[i]` is child group `i`. That is exact
 * for the instance just edited, because `captureIntoDefinition` builds both
 * lists from that instance in order. For the other instances it holds whenever
 * membership is unchanged, which is the case for a pure geometry edit. If a
 * member was deleted during the edit the lists are shorter than those instances'
 * id lists; the surplus ids go unused and those references are pruned, which is
 * correct — that geometry is genuinely gone.
 *
 * What gets rebuilt is the OUTERMOST definition-backed ancestor of each
 * instance, not the instance itself: an instance nested inside another instance
 * is rebuilt by its parent's tree, and rebuilding both would have them fight
 * over the same members.
 */
export function rematerializeInstances(doc: CADDocument, def: BlockDefinition): void {
  const targets: GroupDef[] = [];
  for (const g of doc.groups) {
    if (g.definitionId !== def.id) continue;
    const chain = blockChain(doc, g);
    let idx = chain.length - 1;
    while (idx > 0 && chain[idx - 1].definitionId) idx--;
    const target = chain[idx];
    if (!targets.includes(target)) targets.push(target);
  }
  if (targets.length === 0) return;

  for (const target of targets) {
    const targetDef = doc.blockDefinitions.find((d) => d.id === target.definitionId);
    if (!targetDef) continue;
    const reuse = reuseTreeOf(doc, target);
    const subtreeGroupIds = new Set(blockSubtree(doc, target).map((g) => g.id));
    const removed = new Set(blockSubtreeEntityIds(doc, target));
    doc.entities = doc.entities.filter((e) => !removed.has(e.id));
    const { entities, groups } = materializeDefinitionTree(
      doc,
      targetDef,
      {
        origin: target.origin ?? { x: 0, y: 0 },
        angle: target.angle ?? 0,
        scale: target.scale ?? 1,
      },
      {
        groupId: target.id,
        name: target.name,
        ...(target.parentGroupId ? { parentGroupId: target.parentGroupId } : {}),
      },
      reuse,
    );
    for (const m of entities) doc.entities.push(m);
    // Assign ONTO the existing GroupDef objects rather than replacing them: a
    // caller holding a reference to an instance across a re-materialization —
    // the Edit Block command and the design tree both do — would otherwise be
    // left mutating a detached object, and see `rigid: false` for a block the
    // document has already re-frozen.
    const rebuilt = new Set(groups.map((g) => g.id));
    for (const g of groups) {
      const live = doc.groups.find((x) => x.id === g.id);
      if (live) {
        for (const key of Object.keys(live) as (keyof GroupDef)[]) {
          if (!(key in g)) delete live[key];
        }
        Object.assign(live, g);
      } else {
        doc.groups.push(g);
      }
    }
    doc.groups = doc.groups.filter((g) => !subtreeGroupIds.has(g.id) || rebuilt.has(g.id));
  }
  doc.pruneReferences();
  doc.emitChange();
}

/**
 * Rename a linked block definition and every instance group that references it,
 * so the design tree, future linked inserts and the .rcam agree on one name.
 * A no-op when the definition id is unknown.
 */
export function renameBlockDefinition(doc: CADDocument, definitionId: string, name: string): void {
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
  // THE EXEMPTION to the "one extent, one answer" invariant, and the reason it
  // is not a violation: a linked instance's origin is where the definition's
  // local (0,0) lands, so re-centring it would silently shift the instance on
  // the next re-materialisation. Pinned by "a linked instance reopens rigid and
  // KEEPS its origin" (test/blockEditSave.test.ts); the invariant's own guard
  // ("the two computations of a block's extent agree", test/nestedBlocks.test.ts)
  // is scoped to plain blocks so the pair states the whole rule. See plan §14.1.
  if (blk.definitionId) return { rigid: true };
  // The whole SUBTREE, matching `blockBBox` in document.ts. Measuring only the
  // direct members put the re-centred origin somewhere that ignored the block's
  // nested children — two functions computing "the block's extent" and
  // disagreeing, which is how the origin drifts away from the geometry it is
  // supposed to be the base point of.
  const members = blockSubtreeEntityIds(doc, blk)
    .map((id) => doc.entities.find((e) => e.id === id))
    .filter((e): e is Entity => e !== undefined);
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
  const idx = doc.editingBlockPath.indexOf(blockId);
  // Finishing an OUTER level finishes everything inside it first, innermost
  // first: a child's re-capture has to happen while its parent is still
  // unfrozen, or the parent would re-freeze around stale child geometry.
  const toFinish = idx >= 0 ? [...doc.editingBlockPath.slice(idx)].reverse() : [blockId];
  for (const id of toFinish) refreezeBlock(doc, id);
  doc.editingBlockPath = idx >= 0 ? doc.editingBlockPath.slice(0, idx) : doc.editingBlockPath;
  doc.emitChange();
}

/** Re-freeze one block, without touching the edit path. */
function refreezeBlock(doc: CADDocument, blockId: string): void {
  const blk = doc.groups.find((g) => g.id === blockId);
  if (!blk) return;
  if (blk.definitionId) {
    const def = doc.blockDefinitions.find((d) => d.id === blk.definitionId);
    if (def) {
      captureIntoDefinition(doc, blk, def);
      rematerializeInstances(doc, def);
    }
  } else if (blockSubtreeEntityIds(doc, blk).length > 0) {
    // Keep the block's angle: editing its SHAPE must not level it. (Rotating the
    // members *during* the edit is the deferred local-space variant — the angle
    // here only reflects the rotation the block had coming in.)
    Object.assign(blk, frozenBlockFields(doc, blk));
  }
}

/**
 * The breadcrumb for the block(s) the user is inside, or null when outside.
 *
 * Named blocks show their names; an unnamed one shows "Block". The trail is
 * outermost-first, the way Fusion and Illustrator show it, so the depth is
 * readable at a glance. Without it, deselecting inside Edit Block left NOTHING
 * on screen saying you were in a mode, which is what made the mid-edit save bug
 * so quiet.
 */
export function editBlockStatus(doc: CADDocument): string | null {
  if (doc.editingBlockPath.length === 0) return null;
  const names = doc.editingBlockPath.map(
    (id) => doc.groups.find((g) => g.id === id)?.name || "Block",
  );
  return `Editing ${names.join(" › ")} — Escape to finish`;
}

/**
 * Enter a block for editing, pushing it onto {@link CADDocument.editingBlockPath}.
 *
 * The block is unfrozen while it is on the path; its nested children stay rigid,
 * so they move as units inside the edit (plan §14.2). Entering a block that is
 * not a child of the innermost edited one first finishes back to their common
 * ancestor, so the path is always a real chain — the breadcrumb can never show a
 * route the document does not have.
 */
export function enterBlockEdit(doc: CADDocument, blockId: string): void {
  const blk = doc.groups.find((g) => g.id === blockId);
  if (!blk) return;
  if (doc.editingBlockPath.includes(blockId)) return;
  const chain = blockChain(doc, blk).map((g) => g.id);
  // Keep the shared prefix of the current path and the new block's ancestry;
  // finish anything deeper than that.
  let shared = 0;
  while (
    shared < doc.editingBlockPath.length &&
    shared < chain.length &&
    doc.editingBlockPath[shared] === chain[shared]
  ) {
    shared++;
  }
  if (shared < doc.editingBlockPath.length) {
    finishBlockEdit(doc, doc.editingBlockPath[shared]);
  }
  // Everything from the shared prefix down to the target is entered, so that
  // entering a deeply nested block directly still yields a complete path.
  for (const id of chain.slice(shared)) {
    const g = doc.groups.find((x) => x.id === id);
    if (!g) continue;
    g.rigid = false;
    doc.editingBlockPath.push(id);
  }
  doc.emitChange();
}

/**
 * Leave the innermost edited block, re-freezing it. Returns true when a level
 * was popped — Escape uses that to decide whether it still has the selection to
 * clear (plan §14.7).
 */
export function exitBlockEdit(doc: CADDocument): boolean {
  const inner = doc.editingBlock;
  if (inner === null) return false;
  finishBlockEdit(doc, inner);
  return true;
}
