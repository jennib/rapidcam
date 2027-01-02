/**
 * The one-click fixes pre-flight findings offer ({@link LintFinding.fix}).
 *
 * Headless, like the linter: these only change the document. Undo, the toast
 * and posting the program again are the caller's (camExportService), because
 * every surface that offers a fix has its own way to do them.
 */

import { CircleEntity } from "../model/entities";
import type { CADDocument } from "../model/document";
import { uniqueId } from "../model/ids";
import type { LintFix } from "./lint";
import { type CAMOperation, resolveOpTool } from "./types";

/** What {@link applyDrillToProfileInside} will do, checked against the live document. */
export interface DrillToProfilePlan {
  /** The Drill toolpath the circles leave. */
  drill: CAMOperation;
  /** The circles that move, in the drill's own order. */
  ids: string[];
  /** Every circle the drill had moves, so the drill itself goes. */
  allMoved: boolean;
}

/**
 * Check a `drill-to-profile-inside` fix against the document as it is now.
 * Null when it no longer applies (the drill or its circles are gone, or the
 * fix names nothing that is still on it): the finding is stale, so nothing
 * is changed and no undo step is spent on it.
 */
export function planDrillToProfileInside(doc: CADDocument, fix: LintFix): DrillToProfilePlan | null {
  if (fix.kind !== "drill-to-profile-inside") return null;
  const drill = doc.operations.find((o) => o.id === fix.opId);
  if (drill?.type !== "drill") return null;
  const wanted = new Set(fix.entityIds);
  const ids = drill.entityIds.filter(
    (id) => wanted.has(id) && doc.entities.some((e) => e.id === id && e instanceof CircleEntity),
  );
  if (ids.length === 0) return null;
  const moving = new Set(ids);
  return { drill, ids, allMoved: drill.entityIds.every((id) => moving.has(id)) };
}

/**
 * A Drill toolpath's circles as a Profile (inside): a copy of the drill with the same
 * tool, feeds, depth (and the formula behind it, so a through hole stays through), face,
 * pattern-following and coolant. Only what makes it a profile changes, and the drill-only
 * fields, the peck and the point, are dropped.
 */
export function drillAsProfileInside(
  drill: CAMOperation,
  ids: readonly string[],
  name: string,
): CAMOperation {
  const profile: CAMOperation = structuredClone(drill);
  profile.name = name;
  profile.type = "profile";
  profile.side = "inside";
  profile.entityIds = [...ids];
  delete profile.peckDepth;
  delete profile.drillTipThrough;
  delete profile.islandIds;
  delete profile.regions;
  if (profile.paramExprs) {
    delete profile.paramExprs.peckDepth;
    if (Object.keys(profile.paramExprs).length === 0) delete profile.paramExprs;
  }
  return profile;
}

/**
 * Move the planned circles out of the drill and into a new Profile (inside)
 * toolpath ({@link drillAsProfileInside}), placed straight after it so the job still cuts
 * in the same order. Returns the new toolpath. When every circle moves, the drill is
 * replaced by it, in the same place in the list.
 */
export function applyDrillToProfileInside(
  doc: CADDocument,
  plan: DrillToProfilePlan,
  name: string,
): CAMOperation {
  const { drill, ids, allMoved } = plan;
  const profile = drillAsProfileInside(drill, ids, name);
  profile.id = uniqueId("cam");
  const at = doc.operations.indexOf(drill);
  if (allMoved) {
    doc.operations.splice(at, 1, profile);
  } else {
    const moving = new Set(ids);
    drill.entityIds = drill.entityIds.filter((id) => !moving.has(id));
    doc.operations.splice(at + 1, 0, profile);
  }
  return profile;
}

/**
 * The Drill toolpath a `drill-tip-through` fix is for, or null when it no longer
 * applies: it is gone, has another bit, or already does it.
 */
export function planDrillTipThrough(doc: CADDocument, fix: LintFix): CAMOperation | null {
  if (fix.kind !== "drill-tip-through") return null;
  const op = doc.operations.find((o) => o.id === fix.opId);
  if (op?.type !== "drill" || op.drillTipThrough === true) return null;
  return resolveOpTool(op, doc.tools).toolType === "drill" ? op : null;
}
