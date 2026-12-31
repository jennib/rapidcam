import type { CADDocument } from "../model/document";
import {
  expandPatternIds,
  expandPatternRegions,
  followsPattern,
  patternFamilies,
} from "../model/patterns";
import type { CAMOperation } from "./types";

/** Number of corresponding pattern targets (not every entity in the motif). */
export function opPatternTargetCount(op: CAMOperation, doc: CADDocument): number {
  if (op.followPattern === false) return 0;
  if (op.regions?.length) {
    const resolved = expandOpPatternTargets(op, doc);
    return resolved !== op ? (resolved.regions?.length ?? 0) : 0;
  }
  const patterns = doc.patterns.filter((p) => followsPattern(op, p));
  const ids = new Set(expandPatternIds(op.entityIds, patterns));
  const members = new Set<string>();
  for (const pat of patterns) {
    for (const family of patternFamilies(pat)) {
      if (family.some((id) => ids.has(id))) for (const id of family) members.add(id);
    }
  }
  return members.size;
}

/** At toolpath time, follow each authored target's copies, preserving its CAM role. */
export function expandOpPatternTargets(op: CAMOperation, doc: CADDocument): CAMOperation {
  if (op.followPattern === false || !doc.patterns.length) return op;
  const patterns = doc.patterns.filter((p) => followsPattern(op, p));
  if (op.regions?.length) {
    const regions = expandPatternRegions(
      op.regions,
      patterns,
      new Set(doc.entities.map((e) => e.id)),
    );
    return regions === op.regions ? op : { ...op, regions };
  }
  const entityIds = expandPatternIds(op.entityIds, patterns);
  const islandIds = op.islandIds ? expandPatternIds(op.islandIds, patterns) : undefined;
  const same = (a: readonly string[] = [], b: readonly string[] = []) =>
    a.length === b.length && a.every((id, i) => id === b[i]);
  if (same(entityIds, op.entityIds) && same(islandIds, op.islandIds)) return op;
  return { ...op, entityIds, ...(islandIds ? { islandIds } : {}) };
}
