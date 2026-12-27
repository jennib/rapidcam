/**
 * Keep every shape's jointed edges in step with the document's finger joints.
 *
 * The document's `fingerJoints` list is the truth. Each shape carries a
 * runtime-only `edgeJoints` map that its outline reads (see entities.ts), and
 * this is the one place that map is written. It runs after every solve — drags
 * included, so a joint follows its panel live — and at the end of `restore()`,
 * which is also how the G-code worker, which rebuilds the document from the
 * saved file, comes to cut the joints without anything extra being sent.
 *
 * A joint that cannot be built is not drawn at all: both edges stay plain and
 * the joint is reported with its reason. It never draws a joint that would not
 * go together, and it never quietly attaches to a different edge — an edge key
 * that no longer resolves is "missing-edge", full stop.
 */

import {
  type FingerJointDef,
  type FingerJointEdgeRef,
  type JointProblem,
  JOINT_LENGTH_TOL,
  jointProfile,
} from "./fingerJoint";
import { type Entity, PolylineEntity, RECT_EDGE_KEYS, RectEntity, baseAnchorKey } from "./entities";
import type { Vec2 } from "../core/vec2";
import { outlineCrosses } from "./outlineCrossing";

/** Why a joint is not drawn, beyond the profile's own reasons. */
export type JointSyncProblem = JointProblem | "same-shape" | "not-closed" | "edge-taken" | "cuts-through";

export interface JointSyncDoc {
  entities: Entity[];
  fingerJoints: FingerJointDef[];
  stockThickness: number;
  /** The project's joint clearance; absent where nothing can follow it. */
  fitAllowance?: number;
}

/** A resolved side: its shape, the edge's current key and its ends. */
interface ResolvedEdge {
  ent: RectEntity | PolylineEntity;
  /** The key the shape knows this edge by now (`mid_b`, `mid_<startVertexId>`). */
  key: string;
  /** Polyline only: the vertex the edge runs to. */
  to?: string;
  a: Vec2;
  b: Vec2;
}

/**
 * Resolve one side's edge, or say why not. Only a rectangle or a CLOSED
 * polyline can carry a joint, on a straight edge whose two corners are square.
 */
export function resolveJointEdge(
  entities: readonly Entity[],
  ref: FingerJointEdgeRef,
): ResolvedEdge | JointSyncProblem {
  const ent = entities.find((e) => e.id === ref.entityId);
  if (ent instanceof RectEntity) {
    const i = (RECT_EDGE_KEYS as readonly string[]).indexOf(baseAnchorKey(ref.edgeKey));
    if (i < 0) return "missing-edge";
    const c = ent.corners();
    const r = ent.effectiveCornerRadii();
    if (r[i] > 1e-9 || r[(i + 1) % 4] > 1e-9) return "shaped-corner";
    return { ent, key: RECT_EDGE_KEYS[i], a: c[i], b: c[(i + 1) % 4] };
  }
  if (ent instanceof PolylineEntity) {
    if (!ent.closed) return "not-closed";
    const key = baseAnchorKey(ref.edgeKey);
    if (!key.startsWith("mid_")) return "missing-edge";
    const at = ent.vertexIds.indexOf(key.slice(4));
    if (at < 0) return "missing-edge";
    const n = ent.points.length;
    let i = at;
    if (ref.toVertexId !== undefined && ent.vertexIds[(at + 1) % n] !== ref.toVertexId) {
      // Reversed since it was picked: the same two vertices, the other way round.
      const prev = (at + n - 1) % n;
      if (ent.vertexIds[prev] !== ref.toVertexId) return "missing-edge";
      i = prev;
    }
    const j = (i + 1) % n;
    const v = ent.effectiveCornerValues();
    if ((v[i] ?? 0) > 1e-9 || (v[j] ?? 0) > 1e-9) return "shaped-corner";
    return { ent, key: `mid_${ent.vertexIds[i]}`, to: ent.vertexIds[j], a: ent.points[i], b: ent.points[j] };
  }
  return "missing-edge";
}

/**
 * Carry joints across edge renames the shapes recorded since the last sync —
 * a mirrored or quarter-turned rectangle, or one rebuilt as a polyline.
 */
function applyEdgeRenames(doc: JointSyncDoc): void {
  const renamed = new Map<string, Map<string, string>>();
  for (const e of doc.entities) {
    if ((e instanceof RectEntity || e instanceof PolylineEntity) && e.edgeRenames) {
      renamed.set(e.id, e.edgeRenames);
      e.edgeRenames = null;
    }
  }
  if (renamed.size === 0) return;
  for (const j of doc.fingerJoints) {
    for (const ref of [j.a, j.b]) {
      const map = renamed.get(ref.entityId);
      const to = map?.get(baseAnchorKey(ref.edgeKey));
      if (to === undefined) continue;
      ref.edgeKey = to;
      delete ref.toVertexId; // resolved fresh below, from the new shape
    }
  }
}

const edgeLen = (e: ResolvedEdge) => Math.hypot(e.b.x - e.a.x, e.b.y - e.a.y);

/**
 * Write every shape's `edgeJoints` from the document's joints. Returns the
 * joints that could not be built, with the reason — an empty map when all of
 * them are drawn.
 *
 * Also refreshes the depth cache of every joint that follows the sheet, so a
 * changed stock thickness reaches the joints (and the saved file) at once.
 */
export function syncFingerJoints(doc: JointSyncDoc): Map<string, JointSyncProblem> {
  const problems = new Map<string, JointSyncProblem>();
  for (const e of doc.entities) {
    if ((e instanceof RectEntity || e instanceof PolylineEntity) && e.edgeJoints.size > 0) e.edgeJoints.clear();
  }
  if (doc.fingerJoints.length === 0) {
    for (const e of doc.entities) {
      if (e instanceof RectEntity || e instanceof PolylineEntity) e.edgeRenames = null;
    }
    return problems;
  }
  applyEdgeRenames(doc);

  const taken = new Set<string>();
  for (const j of doc.fingerJoints) {
    if (j.depthFromSheet && doc.stockThickness > 0) {
      j.depthA = doc.stockThickness;
      j.depthB = doc.stockThickness;
    }
    if (j.allowanceFromProject && doc.fitAllowance !== undefined && doc.fitAllowance >= 0)
      j.allowance = doc.fitAllowance;
    if (j.a.entityId === j.b.entityId) {
      problems.set(j.id, "same-shape");
      continue;
    }
    const A = resolveJointEdge(doc.entities, j.a);
    const B = resolveJointEdge(doc.entities, j.b);
    if (typeof A === "string" || typeof B === "string") {
      problems.set(j.id, (typeof A === "string" ? A : B) as JointSyncProblem);
      continue;
    }
    // Keep the stored refs canonical: the edge's key as the shape knows it now,
    // and (on a polyline) the vertex it runs to.
    for (const [ref, r] of [
      [j.a, A],
      [j.b, B],
    ] as const) {
      ref.edgeKey = r.key;
      if (r.to !== undefined) ref.toVertexId = r.to;
      else delete ref.toVertexId;
    }
    const kA = `${j.a.entityId}#${A.key}`;
    const kB = `${j.b.entityId}#${B.key}`;
    // First come, first served: the earlier joint in the list keeps the edge.
    if (taken.has(kA) || taken.has(kB)) {
      problems.set(j.id, "edge-taken");
      continue;
    }
    const lenA = edgeLen(A);
    const lenB = edgeLen(B);
    const length = Math.max(lenA, lenB);
    if (Math.abs(lenA - lenB) > JOINT_LENGTH_TOL) {
      problems.set(j.id, "length-mismatch");
      continue;
    }
    const keepA = j.a.keep ?? "outside";
    const keepB = j.b.keep ?? "outside";
    const pa = jointProfile(lenA, j, "fingers", keepA, !!j.a.reversed, length);
    const pb = jointProfile(lenB, j, "slots", keepB, !!j.b.reversed, length);
    if (!pa.ok || !pb.ok) {
      problems.set(j.id, (!pa.ok ? pa.problem : (pb as { problem: JointProblem }).problem) as JointSyncProblem);
      continue;
    }
    taken.add(kA);
    taken.add(kB);
    A.ent.edgeJoints.set(baseAnchorKey(j.a.edgeKey), {
      settings: j,
      role: "fingers",
      keep: keepA,
      reversed: !!j.a.reversed,
      length,
    });
    B.ent.edgeJoints.set(baseAnchorKey(j.b.edgeKey), {
      settings: j,
      role: "slots",
      keep: keepB,
      reversed: !!j.b.reversed,
      length,
    });
  }
  dropCrossing(doc, problems);
  return problems;
}

/**
 * Take away the joints that do not fit the shape they are on: cut out through its far
 * side, or into another joint. Each may be fine by itself, so it is the finished outline
 * that is looked at, and as with an edge, the earlier joint in the list stays.
 */
function dropCrossing(doc: JointSyncDoc, problems: Map<string, JointSyncProblem>): void {
  const crosses = (e: RectEntity | PolylineEntity): boolean => outlineCrosses(e.outlineParts() ?? []);
  for (const ent of doc.entities) {
    if (!(ent instanceof RectEntity || ent instanceof PolylineEntity) || ent.edgeJoints.size === 0) continue;
    if (!crosses(ent)) continue;
    // Drawn across itself in the first place: that is not the joints' doing.
    const drawn = ent instanceof RectEntity ? ent.corners() : ent.points;
    if (outlineCrosses(drawn.map((a, i) => ({ kind: "line", a, b: drawn[(i + 1) % drawn.length] })))) continue;
    const specs = [...ent.edgeJoints];
    ent.edgeJoints.clear();
    for (const [key, spec] of specs) {
      ent.edgeJoints.set(key, spec);
      if (!crosses(ent)) continue;
      ent.edgeJoints.delete(key);
      const j = doc.fingerJoints.find((x) => x === spec.settings);
      if (!j) continue;
      problems.set(j.id, "cuts-through");
      // The other side goes with it: half a joint fits nothing.
      const other = spec.role === "fingers" ? j.b : j.a;
      const mate = doc.entities.find((e) => e.id === other.entityId);
      if (mate instanceof RectEntity || mate instanceof PolylineEntity)
        mate.edgeJoints.delete(baseAnchorKey(other.edgeKey));
    }
  }
}

/** The joints that touch a given shape. */
export function jointsOnEntity(joints: readonly FingerJointDef[], entityId: string): FingerJointDef[] {
  return joints.filter((j) => j.a.entityId === entityId || j.b.entityId === entityId);
}
