/**
 * The edits the Finger Joint tool makes to a document's joints — kept apart
 * from the tool so each can be driven by a test without a canvas.
 *
 * Every function here changes `doc.fingerJoints` (and, for Bake, the shapes)
 * and resyncs; none pushes history or renders — the caller does both, once,
 * around the whole edit.
 */

import { dist, type Vec2 } from "../core/vec2";
import type { CADDocument } from "./document";
import { carryPartTags, type Entity, PolylineEntity, RECT_EDGE_KEYS, RectEntity } from "./entities";
import {
  type FingerJointDef,
  type FingerJointEdgeRef,
  type FingerJointSettings,
  JOINT_LENGTH_TOL,
  jointSettingsOf,
} from "./fingerJoint";
import { resolveJointEdge } from "./fingerJointSync";
import { uniqueId } from "./ids";

/** An edge a joint can go on: a straight edge of a rectangle or a closed polyline. */
export interface JointableEdge {
  ref: FingerJointEdgeRef;
  a: Vec2;
  b: Vec2;
  /** The joint already on this edge, if any. */
  jointId: string | null;
  /** Which side of that joint this edge is. */
  side: "a" | "b" | null;
}

const sameEdge = (r: FingerJointEdgeRef, s: FingerJointEdgeRef) =>
  r.entityId === s.entityId && r.edgeKey === s.edgeKey;

/** Every edge of every visible, unlocked rectangle and closed polyline, with any joint on it. */
export function jointableEdges(doc: CADDocument): JointableEdge[] {
  const taken = new Map<string, { id: string; side: "a" | "b" }>();
  for (const j of doc.fingerJoints) {
    taken.set(`${j.a.entityId}|${j.a.edgeKey}`, { id: j.id, side: "a" });
    taken.set(`${j.b.entityId}|${j.b.edgeKey}`, { id: j.id, side: "b" });
  }
  const out: JointableEdge[] = [];
  const push = (e: Entity, edgeKey: string, a: Vec2, b: Vec2, toVertexId?: string) => {
    const t = taken.get(`${e.id}|${edgeKey}`);
    out.push({
      ref: toVertexId === undefined ? { entityId: e.id, edgeKey } : { entityId: e.id, edgeKey, toVertexId },
      a,
      b,
      jointId: t?.id ?? null,
      side: t?.side ?? null,
    });
  };
  for (const e of doc.entities) {
    if (!e.visible || e.locked) continue;
    if (e instanceof RectEntity) {
      const c = e.corners();
      for (const [i, k] of RECT_EDGE_KEYS.entries()) push(e, k, c[i], c[(i + 1) % 4]);
    } else if (e instanceof PolylineEntity && e.closed) {
      const n = e.points.length;
      for (let i = 0; i < n; i++) {
        push(e, `mid_${e.vertexIds[i]}`, e.points[i], e.points[(i + 1) % n], e.vertexIds[(i + 1) % n]);
      }
    }
  }
  return out;
}

export type AddJointRefusal = "same-edge" | "same-shape" | "edge-taken" | "length-mismatch" | "shaped-corner" | "not-an-edge";

/**
 * Join edge `a` (fingers) to edge `b` (slots). Refuses rather than adding a
 * joint that would draw plain edges from the start — a mismatch made LATER, by
 * editing a panel, is the warning case; making one on purpose is not.
 */
export function addJoint(
  doc: CADDocument,
  settings: FingerJointSettings,
  a: FingerJointEdgeRef,
  b: FingerJointEdgeRef,
): { joint: FingerJointDef } | { refused: AddJointRefusal } {
  const refused = jointRefusal(doc, a, b);
  if (refused) return { refused };
  const s = jointSettingsOf(settings);
  if (s.depthFromSheet) {
    s.depthA = doc.stockThickness;
    s.depthB = doc.stockThickness;
  }
  if (s.allowanceFromProject) s.allowance = doc.fitAllowance;
  const joint: FingerJointDef = { ...s, id: uniqueId("fj"), a: { ...a }, b: { ...b } };
  doc.fingerJoints.push(joint);
  doc.syncJoints();
  return { joint };
}

/** Why joining `a` to `b` would be refused, or null — without changing anything. */
export function jointRefusal(doc: CADDocument, a: FingerJointEdgeRef, b: FingerJointEdgeRef): AddJointRefusal | null {
  if (sameEdge(a, b)) return "same-edge";
  if (a.entityId === b.entityId) return "same-shape";
  for (const j of doc.fingerJoints) {
    for (const s of [j.a, j.b]) if (sameEdge(s, a) || sameEdge(s, b)) return "edge-taken";
  }
  const ea = resolveJointEdge(doc.entities, a);
  const eb = resolveJointEdge(doc.entities, b);
  if (ea === "shaped-corner" || eb === "shaped-corner") return "shaped-corner";
  if (typeof ea === "string" || typeof eb === "string") return "not-an-edge";
  if (Math.abs(dist(ea.a, ea.b) - dist(eb.a, eb.b)) > JOINT_LENGTH_TOL) return "length-mismatch";
  return null;
}

const pick = (doc: CADDocument, ids: Iterable<string>) => {
  const set = new Set(ids);
  return doc.fingerJoints.filter((j) => set.has(j.id));
};

/** Fingers become slots and slots fingers. */
export function swapSides(doc: CADDocument, ids: Iterable<string>): void {
  for (const j of pick(doc, ids)) {
    [j.a, j.b] = [j.b, j.a];
    [j.depthA, j.depthB] = [j.depthB, j.depthA];
  }
  doc.syncJoints();
}

/** Mirror both combs across their drawn lines (Vectric's Reverse Direction). */
export function reverseDirection(doc: CADDocument, ids: Iterable<string>): void {
  for (const j of pick(doc, ids)) {
    for (const s of [j.a, j.b]) {
      if (s.reversed) delete s.reversed;
      else s.reversed = true;
    }
  }
  doc.syncJoints();
}

/** Flip which side of the drawn line one side of a joint keeps. */
export function toggleKeep(doc: CADDocument, id: string, side: "a" | "b"): void {
  const j = doc.fingerJoints.find((x) => x.id === id);
  if (!j) return;
  const s = j[side];
  if (s.keep === "inside") delete s.keep;
  else s.keep = "inside";
  doc.syncJoints();
}

/** Give these joints these settings (the form's, or one joint's — Copy Settings to All Selected). */
export function applySettings(doc: CADDocument, ids: Iterable<string>, settings: FingerJointSettings): void {
  const s = jointSettingsOf(settings);
  for (const j of pick(doc, ids)) Object.assign(j, s);
  doc.syncJoints();
}

export function removeJoints(doc: CADDocument, ids: Iterable<string>): void {
  const set = new Set(ids);
  doc.fingerJoints = doc.fingerJoints.filter((j) => !set.has(j.id));
  doc.syncJoints();
}

/**
 * Bake: turn the joints into plain geometry. Each shape becomes a closed
 * polyline of its drawn outline, under the SAME id, so toolpaths that cut it
 * keep cutting it; the joints are removed.
 *
 * A shape's outline carries every joint on it, so baking one joint bakes the
 * shapes it joins — and with them every other joint on those shapes, whose
 * partners must then be baked too or they would lose their half. Baking one
 * corner of a box therefore bakes the box; the return says how much was baked.
 *
 * Dimensions and constraints on a baked shape name corners and edges that no
 * longer exist (its outline has new vertices), so they are removed, and counted.
 */
export function bakeJoints(
  doc: CADDocument,
  ids: Iterable<string>,
): { joints: number; shapes: number; droppedAnchors: number } {
  const jointIds = new Set(ids);
  const shapes = new Set<string>();
  for (let grew = true; grew; ) {
    grew = false;
    for (const j of doc.fingerJoints) {
      const touches = jointIds.has(j.id) || shapes.has(j.a.entityId) || shapes.has(j.b.entityId);
      if (!touches) continue;
      for (const id of [j.a.entityId, j.b.entityId]) {
        if (!shapes.has(id)) {
          shapes.add(id);
          grew = true;
        }
      }
      if (!jointIds.has(j.id)) {
        jointIds.add(j.id);
        grew = true;
      }
    }
  }
  let baked = 0;
  for (let i = 0; i < doc.entities.length; i++) {
    const e = doc.entities[i];
    if (!shapes.has(e.id) || !(e instanceof RectEntity || e instanceof PolylineEntity)) continue;
    if (!e.hasJoints()) continue; // not built (warning case): leave the shape as drawn
    const pts = e.outlinePoints(0.01);
    const poly = new PolylineEntity(pts, true, e.id);
    poly.layerId = e.layerId;
    poly.isConstruction = e.isConstruction;
    carryPartTags(e, poly);
    poly.visible = e.visible;
    poly.locked = e.locked;
    poly.selected = e.selected;
    if (e.fixtureHeight !== undefined) poly.fixtureHeight = e.fixtureHeight;
    doc.entities[i] = poly;
    baked++;
  }
  const before = doc.dimensions.length + doc.constraints.length;
  const onBaked = (refs: { entityId: string }[]) => refs.some((r) => shapes.has(r.entityId));
  doc.dimensions = doc.dimensions.filter((d) => !onBaked(d.points));
  // A polyline SEGMENT is named `${id}#${startVertex}` in `entities`; those vertices are gone too.
  const onBakedSegment = (ents: string[]) => ents.some((x) => shapes.has(x.split("#")[0]) && x.includes("#"));
  doc.constraints = doc.constraints.filter((c) => !onBaked(c.points) && !onBakedSegment(c.entities));
  const droppedAnchors = before - doc.dimensions.length - doc.constraints.length;
  const count = doc.fingerJoints.filter((j) => jointIds.has(j.id)).length;
  doc.fingerJoints = doc.fingerJoints.filter((j) => !jointIds.has(j.id));
  doc.syncJoints();
  doc.emitChange();
  return { joints: count, shapes: baked, droppedAnchors };
}

/**
 * Copy/paste and duplicate: the joints whose BOTH sides were copied, re-pointed
 * at the copies. A joint with only one side in the copy is left behind — the
 * other half would have nothing to mate with.
 */
export function jointsForCopy(
  joints: readonly FingerJointDef[],
  idMap: ReadonlyMap<string, string>,
): FingerJointDef[] {
  const out: FingerJointDef[] = [];
  for (const j of joints) {
    const a = idMap.get(j.a.entityId);
    const b = idMap.get(j.b.entityId);
    if (!a || !b) continue;
    out.push({
      ...j,
      id: uniqueId("fj"),
      a: { ...j.a, entityId: a },
      b: { ...j.b, entityId: b },
    });
  }
  return out;
}
