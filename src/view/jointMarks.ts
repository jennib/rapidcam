/**
 * A finger joint that could not be built, marked on the drawing.
 *
 * Its panels are drawn with plain edges, which looks exactly like a joint that was
 * never made, so the edges are marked and the reason is written beside them. Worked
 * out on every frame, and cheaply: only joints that failed cost anything, and a drag
 * in the Finger Joint tool draws without saying that the document changed.
 */

import type { Vec2 } from "../core/vec2";
import type { CADDocument } from "../model/document";
import type { FingerJointDef } from "../model/fingerJoint";
import { resolveJointEdge } from "../model/fingerJointSync";

export interface JointMark {
  /** The edges that should have carried the joint. Empty when they are gone. */
  edges: [Vec2, Vec2][];
  /** Where to write the reason: the foot of the first edge, so that the words go below it. */
  at: Vec2;
  label: string;
}

export function jointMarks(doc: CADDocument, say: (j: FingerJointDef) => string): JointMark[] {
  if (doc.fingerJointProblems.size === 0) return [];
  const marks: JointMark[] = [];
  for (const j of doc.fingerJoints) {
    if (!doc.fingerJointProblems.has(j.id)) continue;
    const shown = [j.a, j.b].flatMap((ref) => {
      const e = doc.entities.find((x) => x.id === ref.entityId);
      return e && e.visible !== false && doc.layerFor(e).visible ? [{ e, ref }] : [];
    });
    if (shown.length === 0) continue;
    const edges = shown.flatMap(({ ref }): [Vec2, Vec2][] => {
      const r = resolveJointEdge(doc.entities, ref);
      return typeof r === "string" ? [] : [[r.a, r.b]];
    });
    let at: Vec2;
    if (edges.length > 0) {
      const [p, q] = edges[0];
      at = { x: (p.x + q.x) / 2, y: Math.min(p.y, q.y) };
    } else {
      const { min, max } = shown[0].e.bounds();
      at = { x: (min.x + max.x) / 2, y: min.y };
    }
    marks.push({ edges, at, label: say(j) });
  }
  return marks;
}
