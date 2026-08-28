import type { BlockDefinition, GroupDef } from "./document";
import type { EntityId } from "./entities";

/**
 * Block nesting (Phase 3, plan §14).
 *
 * A block may contain other blocks. Nesting is stored as a PARENT POINTER
 * (`GroupDef.parentGroupId`), not a child list: a child list can name the same
 * group under two parents and still compile, and "one thing claimed by two
 * owners" is exactly the defect class that made a nested block's transform
 * variables phantom DOFs before this existed (plan §13.1). One field, one owner.
 *
 * Members keep WORLD coordinates at every depth — §4.1's invariant survives
 * nesting untouched, which is why the renderer, CAM, snapping and the exporters
 * are not in this change.
 *
 * Everything here takes a structural `{ groups }` host rather than a
 * `CADDocument`, so `document.ts` can import these functions while this module
 * imports only its types (a type-only import is erased, so there is no runtime
 * cycle).
 */

/** The minimum a caller must supply to ask a block-tree question. */
export interface GroupHost {
  groups: GroupDef[];
}

/** Definitions half of the host, for the definition-graph checks. */
export interface DefinitionHost {
  blockDefinitions: BlockDefinition[];
}

/** The group with this id, or null. */
export function groupById(host: GroupHost, id: string | null | undefined): GroupDef | null {
  if (!id) return null;
  return host.groups.find((g) => g.id === id) ?? null;
}

/** Direct child blocks of `groupId`, in document order. */
export function childGroupsOf(host: GroupHost, groupId: string): GroupDef[] {
  return host.groups.filter((g) => g.parentGroupId === groupId);
}

/**
 * The ancestor chain of `group`, OUTERMOST FIRST, ending with `group` itself.
 *
 * Guards against a cycle rather than trusting the invariant: this runs on files
 * that arrived from the AI/MCP write surface, and a `parentGroupId` loop here
 * would hang the app instead of failing a check. A cycle stops the walk and
 * returns what was reached; `validateBlockTree` is what reports it.
 */
export function blockChain(host: GroupHost, group: GroupDef): GroupDef[] {
  const chain: GroupDef[] = [group];
  const seen = new Set<string>([group.id]);
  let cur = group;
  while (cur.parentGroupId) {
    const parent = groupById(host, cur.parentGroupId);
    if (!parent || seen.has(parent.id)) break;
    seen.add(parent.id);
    chain.unshift(parent);
    cur = parent;
  }
  return chain;
}

/** The outermost ancestor of `group` (itself when it has no parent). */
export function rootGroupOf(host: GroupHost, group: GroupDef): GroupDef {
  return blockChain(host, group)[0];
}

/** Every group in the subtree rooted at `group`, `group` first (pre-order). */
export function blockSubtree(host: GroupHost, group: GroupDef): GroupDef[] {
  const out: GroupDef[] = [];
  const seen = new Set<string>();
  const walk = (g: GroupDef): void => {
    if (seen.has(g.id)) return;
    seen.add(g.id);
    out.push(g);
    for (const c of childGroupsOf(host, g.id)) walk(c);
  };
  walk(group);
  return out;
}

/**
 * Every entity id in the subtree rooted at `group` — the block "as a whole".
 *
 * Call sites asking "is the whole block selected?" or "move the whole block"
 * want this; `group.entityIds` alone is the block's DIRECT members and answers
 * a different question (plan §14.3).
 */
export function blockSubtreeEntityIds(host: GroupHost, group: GroupDef): EntityId[] {
  const out: EntityId[] = [];
  for (const g of blockSubtree(host, group)) out.push(...g.entityIds);
  return out;
}

/** True when `group` is `ancestor` or sits anywhere beneath it. */
export function isDescendantOf(host: GroupHost, group: GroupDef, ancestorId: string): boolean {
  return blockChain(host, group).some((g) => g.id === ancestorId);
}

/**
 * The block whose 3 transform DOFs move `group` — the outermost **frozen**
 * ancestor (plan §14.2). Null when neither `group` nor any ancestor is rigid.
 *
 * "Outermost frozen", not simply outermost, is what makes Edit Block work
 * without a special case: while a parent is being edited it is not rigid, so it
 * carries nothing and a still-rigid child becomes its own DOF root, moving as a
 * unit inside the edit. Finishing the edit re-freezes the parent and re-absorbs
 * the child's freedoms.
 */
export function dofRootOf(host: GroupHost, group: GroupDef): GroupDef | null {
  for (const g of blockChain(host, group)) {
    if (g.rigid === true) return g;
  }
  return null;
}

/**
 * The block a click on `entityId` selects, given the blocks currently being
 * edited: the outermost block that is NOT on the edit path.
 *
 * The Illustrator / Fusion / AutoCAD rule — from outside, clicking any nested
 * part picks the whole outer block; once you are inside a block, clicking picks
 * at that level. Returns null when the entity is a direct member of the
 * innermost edited block (nothing to select as a unit).
 */
export function selectionBlockOf(
  host: GroupHost,
  directGroup: GroupDef | null,
  editingPath: readonly string[],
): GroupDef | null {
  if (!directGroup) return null;
  const chain = blockChain(host, directGroup);
  const onPath = new Set(editingPath);
  for (const g of chain) {
    if (!onPath.has(g.id)) return g;
  }
  return null;
}

// --- invariants --------------------------------------------------------------

/**
 * The three block-tree invariants, in one place so `aiCheck`, file import and
 * the MCP write surface cannot drift apart (plan §14.1):
 *
 * 1. **Disjoint** — an entity id appears in at most one group's `entityIds`.
 * 2. **Forest** — `parentGroupId` names an existing group, and following it
 *    terminates.
 * 3. **Acyclic definitions** — a `BlockDefinition` may not contain itself at any
 *    depth, and every child reference names a definition that exists.
 *
 * Returns human-readable problems, empty when the document is well-formed.
 * Nothing here is expressible in JSON Schema, which is why a file carrying a
 * block inside a block validated cleanly and then solved with phantom DOFs.
 */
export function validateBlockTree(host: GroupHost & Partial<DefinitionHost>): string[] {
  const problems: string[] = [];
  const groups = host.groups ?? [];
  const byId = new Map(groups.map((g) => [g.id, g]));

  // 1. Disjoint entity membership.
  const owner = new Map<EntityId, string>();
  for (const g of groups) {
    for (const id of g.entityIds) {
      const prev = owner.get(id);
      if (prev !== undefined) {
        problems.push(
          `Entity "${id}" is a member of two groups ("${prev}" and "${g.id}"). ` +
            `An entity belongs to at most one group; nest the groups with parentGroupId instead.`,
        );
      } else {
        owner.set(id, g.id);
      }
    }
  }

  // 2. Forest: parents exist, and no parent cycle.
  for (const g of groups) {
    if (g.parentGroupId === undefined) continue;
    if (g.parentGroupId === g.id) {
      problems.push(`Group "${g.id}" is its own parent.`);
      continue;
    }
    if (!byId.has(g.parentGroupId)) {
      problems.push(
        `Group "${g.id}" has parentGroupId "${g.parentGroupId}", which does not exist.`,
      );
      continue;
    }
    const seen = new Set<string>([g.id]);
    let cur: GroupDef | undefined = byId.get(g.parentGroupId);
    while (cur) {
      if (seen.has(cur.id)) {
        problems.push(`Group "${g.id}" is nested inside itself (parentGroupId forms a cycle).`);
        break;
      }
      seen.add(cur.id);
      cur = cur.parentGroupId ? byId.get(cur.parentGroupId) : undefined;
    }
  }

  // 3. Definition graph: references resolve, and no definition contains itself.
  const defs = host.blockDefinitions ?? [];
  const defById = new Map(defs.map((d) => [d.id, d]));
  for (const d of defs) {
    for (const c of d.children ?? []) {
      if (!defById.has(c.definitionId)) {
        problems.push(
          `Block definition "${d.id}" references child definition "${c.definitionId}", which does not exist.`,
        );
      }
    }
  }
  // Depth-first cycle detection over definition -> children.
  const state = new Map<string, 0 | 1 | 2>(); // 0 unseen, 1 on stack, 2 done
  const reported = new Set<string>();
  const visit = (id: string): void => {
    const s = state.get(id) ?? 0;
    if (s === 2) return;
    if (s === 1) {
      if (!reported.has(id)) {
        reported.add(id);
        problems.push(`Block definition "${id}" contains itself (nested block cycle).`);
      }
      return;
    }
    state.set(id, 1);
    for (const c of defById.get(id)?.children ?? []) {
      if (defById.has(c.definitionId)) visit(c.definitionId);
    }
    state.set(id, 2);
  };
  for (const d of defs) visit(d.id);

  return problems;
}

/**
 * Make a loaded document's block tree well-formed, returning what had to be
 * changed (empty when it already was).
 *
 * The app REPAIRS rather than refuses, because the alternative on open is losing
 * the user's drawing to a file it could have read. `aiCheck` is where the same
 * violations are reported as errors: a file arriving from the AI/MCP write
 * surface gets told, a file arriving from disk gets fixed. Both read
 * {@link validateBlockTree}, so neither can decide differently from the other
 * about what "well formed" means.
 *
 * Repairs, in order:
 *  - an entity claimed by two groups stays with the FIRST group that lists it;
 *  - a `parentGroupId` naming a missing group, or forming a cycle, is cleared
 *    (the block becomes top level, which is always representable);
 *  - a definition child reference that is missing, or that would make a
 *    definition contain itself, is dropped.
 */
export function repairBlockTree(host: GroupHost & Partial<DefinitionHost>): string[] {
  const fixed: string[] = [];
  const groups = host.groups ?? [];

  const owner = new Map<EntityId, string>();
  // DEEPEST FIRST. The malformed file this exists for lists a nested block's
  // members in its ancestor as well, and the members belong to the child — the
  // shallowest claimant is the mistake. First-in-document-order would have
  // stripped the inner block instead, deleting the nesting it was repairing.
  const byDepth = [...groups].sort(
    (a, b) => blockChain(host, b).length - blockChain(host, a).length,
  );
  for (const g of byDepth) {
    const keep: EntityId[] = [];
    for (const id of g.entityIds) {
      const prev = owner.get(id);
      if (prev !== undefined) {
        fixed.push(`entity "${id}" removed from group "${g.id}" (already in "${prev}")`);
        continue;
      }
      owner.set(id, g.id);
      keep.push(id);
    }
    if (keep.length !== g.entityIds.length) g.entityIds = keep;
  }

  const byId = new Map(groups.map((g) => [g.id, g]));
  for (const g of groups) {
    if (g.parentGroupId === undefined) continue;
    let bad = g.parentGroupId === g.id || !byId.has(g.parentGroupId);
    if (!bad) {
      const seen = new Set<string>([g.id]);
      let cur = byId.get(g.parentGroupId);
      while (cur) {
        if (seen.has(cur.id)) {
          bad = true;
          break;
        }
        seen.add(cur.id);
        cur = cur.parentGroupId ? byId.get(cur.parentGroupId) : undefined;
      }
    }
    if (bad) {
      fixed.push(`group "${g.id}" detached from parent "${g.parentGroupId}"`);
      g.parentGroupId = undefined;
    }
  }

  const defs = host.blockDefinitions ?? [];
  if (defs.length > 0) {
    const defHost: DefinitionHost = { blockDefinitions: defs };
    const defById = new Map(defs.map((d) => [d.id, d]));
    for (const d of defs) {
      if (!d.children) continue;
      const keep = d.children.filter((c) => {
        if (!defById.has(c.definitionId)) {
          fixed.push(`definition "${d.id}" dropped child "${c.definitionId}" (missing)`);
          return false;
        }
        // Break the cycle at the edge that closes it: `wouldCycle` asks whether
        // the child can reach the parent, which is what "contains itself" means.
        if (wouldCycle(defHost, d.id, c.definitionId)) {
          fixed.push(`definition "${d.id}" dropped child "${c.definitionId}" (cycle)`);
          return false;
        }
        return true;
      });
      if (keep.length !== d.children.length) {
        // `delete`, not `= undefined`: the key would otherwise survive into the
        // serialized definition, where every $defs is additionalProperties:false.
        if (keep.length > 0) d.children = keep;
        else delete d.children;
      }
    }
  }

  return fixed;
}

/**
 * True when inserting an instance of `childDefId` into `parentDefId` would make
 * a definition contain itself. AutoCAD refuses such an insert outright; so does
 * RapidCAM, at insert as well as at load (plan §14.1).
 */
export function wouldCycle(host: DefinitionHost, parentDefId: string, childDefId: string): boolean {
  if (parentDefId === childDefId) return true;
  const defById = new Map(host.blockDefinitions.map((d) => [d.id, d]));
  const seen = new Set<string>();
  const stack = [childDefId];
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (id === parentDefId) return true;
    if (seen.has(id)) continue;
    seen.add(id);
    for (const c of defById.get(id)?.children ?? []) stack.push(c.definitionId);
  }
  return false;
}

/**
 * Every definition id reachable from `roots`, following child references.
 *
 * `pruneBlockDefinitions` needs this: a nested definition is referenced by
 * another DEFINITION, not by any group, so a reachability walk is the only thing
 * that keeps it from being pruned away the first time anything is deleted.
 */
export function reachableDefinitionIds(host: DefinitionHost, roots: Iterable<string>): Set<string> {
  const defById = new Map(host.blockDefinitions.map((d) => [d.id, d]));
  const out = new Set<string>();
  const stack = [...roots];
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (out.has(id)) continue;
    out.add(id);
    for (const c of defById.get(id)?.children ?? []) stack.push(c.definitionId);
  }
  return out;
}
