import type { CADDocument } from "../model/document";
import { uniqueId } from "../model/ids";
import {
  boundaryPolygonFor,
  keepsOlderPlaces,
  linkedPatternNeedsSync,
  patternStepKeys,
} from "../model/patternEngine";
import {
  computeSourceSnapshot,
  followsPattern,
  keepFollowingPattern,
  type PatternDef,
} from "../model/patterns";
import { expandOpPatternTargets } from "./patternExpand";
import {
  type CAMOperation,
  cloneOperation,
  cutterKey,
  opTargetEntityIds,
  regionRefBaseId,
} from "./types";

function targets(op: CAMOperation): string[] {
  return op.regions?.length
    ? op.regions.flatMap((r) => r.containingLoops.flat().map(regionRefBaseId))
    : [...op.entityIds, ...(op.islandIds ?? [])];
}

/** Limit an already expanded operation to one row. Never split a picked face. */
function rowOperation(op: CAMOperation, ids: Set<string>): CAMOperation {
  return {
    ...op,
    followPattern: false,
    entityIds: op.entityIds.filter((id) => ids.has(id)),
    islandIds: op.islandIds?.filter((id) => ids.has(id)),
    regions: op.regions?.filter((r) =>
      r.containingLoops.flat().some((id) => ids.has(regionRefBaseId(id))),
    ),
  };
}

/** Keep the detached geometry and a separately editable copy of its machining. */
export function detachInstance(
  doc: CADDocument,
  pat: PatternDef,
  index: number,
  independentName = (name: string) => `${name} (independent)`,
): void {
  const keys = patternStepKeys(doc, pat);
  const key = keys[index];
  if (key === undefined) return;
  const ids = new Set(pat.instanceIds[index]);
  const members = new Set([...pat.sourceIds, ...pat.instanceIds.flat()]);
  const known = new Set(doc.entities.map((e) => e.id));
  doc.operations = doc.operations.flatMap((op) => {
    if (!followsPattern(op, pat)) return [op];
    const expanded = expandOpPatternTargets(op, doc);
    const local = rowOperation(expanded, ids);
    if (!local.entityIds.length && !local.regions?.length) {
      // A patterned island can belong to a fixed surrounding pocket. Preserve
      // that exclusion explicitly when the island leaves the pattern.
      if (local.islandIds?.length) {
        op.islandIds = [...new Set([...(op.islandIds ?? []), ...local.islandIds])];
      }
      return [op];
    }
    if (expanded.islandIds) {
      local.islandIds = expanded.islandIds.filter((id) => ids.has(id) || !members.has(id));
    }
    keepFollowingPattern([op], pat, ids, known, doc.patterns);
    op.entityIds = op.entityIds.filter((id) => !ids.has(id));
    if (op.islandIds) op.islandIds = op.islandIds.filter((id) => !ids.has(id));
    if (op.regions)
      op.regions = op.regions.filter(
        (r) => !r.containingLoops.flat().some((id) => ids.has(regionRefBaseId(id))),
      );
    const copy = cloneOperation(local);
    copy.id = uniqueId("op");
    copy.name = independentName(copy.name);
    return [op, copy];
  });
  pat.detachedKeys = [...(pat.detachedKeys ?? []), key];
  pat.instanceKeys = keys.filter((k) => k !== key);
  pat.instanceIds.splice(index, 1);
  if (pat.copySnapshot !== undefined)
    pat.copySnapshot = computeSourceSnapshot(doc.entities, pat.instanceIds.flat());
  doc.emitChange();
}

/** Whether any of `ops` cuts a pattern whose copies are not where its settings put them. */
export function patternsOutOfDate(ops: readonly CAMOperation[], doc: CADDocument): boolean {
  if (!doc.patterns.length) return false;
  const used = new Set(ops.flatMap((op) => opTargetEntityIds(expandOpPatternTargets(op, doc))));
  return doc.patterns.some(
    (pat) =>
      pat.kind !== "hex" &&
      !keepsOlderPlaces(pat) &&
      [...pat.sourceIds, ...pat.instanceIds.flat()].some((id) => used.has(id)) &&
      (boundaryPolygonFor(doc, pat) === "missing" || linkedPatternNeedsSync(doc, pat)),
  );
}

/** The app says this in its own words before it gets here: see requireExportGates. */
export function checkPatternExport(ops: CAMOperation[], doc: CADDocument): void {
  if (patternsOutOfDate(ops, doc))
    throw new Error(
      "Pattern geometry is out of date. Repair the boundary or regenerate the pattern before exporting.",
    );
}

// A shared tool number alone is not enough to identify a cutter. Never
// make a tool conflict harder to spot by grouping incompatible operations.
function byTool(ops: CAMOperation[], doc: CADDocument): CAMOperation[] {
  if (ops.length < 3 || doc.isLaser || doc.isTufting) return ops;
  const tools = new Map<number, string>();
  for (const op of ops) {
    const key = cutterKey(op);
    if (tools.has(op.toolNumber) && tools.get(op.toolNumber) !== key) return ops;
    tools.set(op.toolNumber, key);
  }
  if (tools.size === 1 || tools.size === ops.length) return ops;
  const entities = new Map(doc.entities.map((e) => [e.id, e]));
  // Order overlapping cuts as authored, including across different instances.
  // Include complete region boundaries and islands. Sort once for a sweep
  // instead of comparing every copy to every other copy in the pattern.
  const envelopes = ops.map((op) => {
    if (
      !["drill", "pocket", "engrave"].includes(op.type) ||
      op.startDepth ||
      op.restToolDiameter ||
      !(op.diameter > 0) ||
      (op.cornerStyle && op.cornerStyle !== "none")
    )
      return null;
    const boxes = [];
    for (const id of targets(op)) {
      const e = entities.get(id);
      if (!e) return null;
      const { min, max } = e.bounds();
      const r = op.diameter / 2;
      boxes.push({ left: min.x - r, right: max.x + r, top: max.y + r, bottom: min.y - r });
    }
    return boxes.sort((a, b) => a.left - b.left);
  });
  const dependencies = ops.map(() => new Set<number>());
  for (const [j, b] of envelopes.entries()) {
    for (let i = 0; i < j; i++) {
      const a = envelopes[i];
      // A release, rest pass or other unmodelled operation is a hard barrier.
      if (!a || !b || ops[i].toolNumber === ops[j].toolNumber) {
        dependencies[j].add(i);
        continue;
      }
      let from = 0;
      for (const x of a) {
        while (from < b.length && b[from].right < x.left) from++;
        for (let k = from; k < b.length && b[k].left <= x.right; k++) {
          const y = b[k];
          if (!(x.left > y.right || x.top < y.bottom || x.bottom > y.top)) {
            dependencies[j].add(i);
            break;
          }
        }
        if (dependencies[j].has(i)) break;
      }
    }
  }

  // Find the fewest changes for short runs. For long runs, prefer a ready
  // operation on the current tool, and never accept a worse sequence.
  const indices = ops.map((_, i) => i);
  const memo = new Map<string, number[]>();
  const changes = (order: number[], last?: number) =>
    order.reduce(
      (n, i, at) => n + Number(ops[i].toolNumber !== (at ? ops[order[at - 1]].toolNumber : last)),
      0,
    );
  function plan(left: number[], last?: number): number[] {
    if (!left.length) return [];
    const key = `${last}/${left.join(",")}`;
    const cached = memo.get(key);
    if (cached) return cached;
    const ready = left.filter((i) => !left.some((j) => dependencies[i].has(j)));
    let best = left;
    let cost = changes(left, last);
    for (const i of ready) {
      const tool = ops[i].toolNumber;
      const option = [
        i,
        ...plan(
          left.filter((j) => j !== i),
          tool,
        ),
      ];
      const next = changes(option, last);
      if (next < cost) {
        best = option;
        cost = next;
      }
    }
    memo.set(key, best);
    return best;
  }
  if (ops.length <= 10) return plan(indices).map((i) => ops[i]);
  const left = new Set(indices);
  const ordered: number[] = [];
  while (left.size) {
    const ready = [...left].filter((i) => ![...dependencies[i]].some((j) => left.has(j)));
    const last = ordered.at(-1);
    const next =
      ready.find((i) => last !== undefined && ops[i].toolNumber === ops[last].toolNumber) ??
      ready[0];
    ordered.push(next);
    left.delete(next);
  }
  return changes(ordered) < changes(indices) ? ordered.map((i) => ops[i]) : ops;
}

/** One pass over the expanded targets. Reject mixed operations and picked
 * faces spanning rows, rather than dropping targets or cutting a face twice. */
function partition(
  op: CAMOperation,
  owner: Map<string, number>,
  count: number,
  split: boolean,
): CAMOperation[] | null {
  const touched = new Set<number>();
  const rows = Array.from(
    { length: split ? count : 0 },
    (): CAMOperation => ({
      ...op,
      followPattern: false,
      entityIds: [],
      islandIds: op.islandIds ? [] : undefined,
      regions: op.regions ? [] : undefined,
    }),
  );
  if (op.regions?.length) {
    for (const ref of op.regions) {
      const ids = ref.containingLoops.flat().map(regionRefBaseId);
      const row = owner.get(ids[0]);
      if (row === undefined || !ids.every((id) => owner.get(id) === row)) return null;
      touched.add(row);
      if (split) rows[row].regions!.push(ref);
    }
  } else {
    for (const id of op.entityIds) {
      const row = owner.get(id);
      if (row === undefined) return null;
      touched.add(row);
      if (split) rows[row].entityIds.push(id);
    }
    for (const id of op.islandIds ?? []) {
      const row = owner.get(id);
      if (row === undefined) return null;
      if (split) rows[row].islandIds!.push(id);
    }
  }
  return touched.size === count ? rows : null;
}

/** Only consecutive operations wholly owned by one pattern may travel together. */
export function orderPatternOps(ops: CAMOperation[], doc: CADDocument): CAMOperation[] {
  let result = ops;
  for (const pat of doc.patterns) {
    if (!pat.machiningOrder || pat.machiningOrder === "operation" || !pat.instanceIds.length)
      continue;
    const rows = [pat.sourceIds, ...pat.instanceIds];
    const owner = new Map<string, number>();
    rows.forEach((row, i) => {
      for (const id of row) owner.set(id, i);
    });
    const planned: CAMOperation[] = [];
    const run: CAMOperation[] = [];
    const parts: CAMOperation[][] = [];
    const flush = () => {
      if (!run.length) return;
      if (pat.machiningOrder === "tool") planned.push(...byTool(run, doc));
      else for (let i = 0; i < rows.length; i++) for (const split of parts) planned.push(split[i]);
      run.length = parts.length = 0;
    };
    for (const op of result) {
      if (run.length && run[0].face !== op.face) flush();
      const split =
        followsPattern(op, pat) &&
        partition(op, owner, rows.length, pat.machiningOrder === "instance");
      if (split) {
        run.push(op);
        if (pat.machiningOrder === "instance") parts.push(split);
      } else {
        flush();
        planned.push(op);
      }
    }
    flush();
    result = planned;
  }
  return result;
}
