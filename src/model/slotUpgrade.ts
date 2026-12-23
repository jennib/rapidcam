/**
 * Slots drawn before their caps were held tangent, brought up to date as a file
 * opens (`applyFile` in io/fileio.ts).
 *
 * The Slot tool tied four corners, made the caps equal and the sides parallel,
 * and stopped there. Nothing said a cap is half a circle meeting the sides
 * squarely, so a slot had three freedoms more than a slot has, and any size put
 * on it spent them: a 50 mm side dimensioned to 40 left the other side 48 long
 * and the caps sweeping 224° (v3 benchmark, B4).
 *
 * It now holds each cap tangent to each side at the corner they share, which
 * makes the sides parallel without saying so. The `parallel` is what tells an
 * old slot from a new one: the upgrade replaces it, so it runs once.
 *
 * Only a slot that is still a slot is touched, so nothing moves on opening. One
 * already bent stays as it was saved.
 */
import type { Vec2 } from "../core/vec2";
import type { Constraint, PointRef } from "./constraints";
import type { EntitySnapshot } from "./document";

type LineSnap = Extract<EntitySnapshot, { type: "line" }>;
type ArcSnap = Extract<EntitySnapshot, { type: "arc" }>;

/** How far a cap may be off square and still be a slot's, as a share of its radius. */
const SQUARE_TOL = 1e-4;

/** From the arc's centre to one of its ends. */
function toEnd(a: ArcSnap, key: string): Vec2 {
  const th = key === "start" ? a.startAngle : a.endAngle;
  return { x: a.radius * Math.cos(th), y: a.radius * Math.sin(th) };
}

/** `constraints` with every old slot's `parallel` replaced; the same array when there is none. */
export function upgradeSlotConstraints(
  constraints: Constraint[],
  entities: readonly EntitySnapshot[],
): Constraint[] {
  const parallels = constraints.filter((c) => c?.type === "parallel" && c.entities?.length === 2);
  if (parallels.length === 0 || !constraints.some((c) => c?.type === "equal")) return constraints;
  const byId = new Map(entities.map((e) => [e.id, e] as const));
  const line = (id: string): LineSnap | null => {
    const e = byId.get(id);
    return e?.type === "line" ? (e as LineSnap) : null;
  };
  const arc = (id: string): ArcSnap | null => {
    const e = byId.get(id);
    return e?.type === "arc" ? (e as ArcSnap) : null;
  };

  const replaced = new Map<Constraint, Constraint[]>();
  for (const par of parallels) {
    if (!par.entities.every(line)) continue;
    // The corners: a side's end on an arc's end, four of them, on two arcs.
    const corners: { id: string; line: PointRef; arc: PointRef }[] = [];
    for (const c of constraints) {
      if (c?.type !== "coincident" || c.points?.length !== 2) continue;
      const l = c.points.find((p) => par.entities.includes(p.entityId));
      const a = c.points.find((p) => p !== l);
      if (!l || !a || !arc(a.entityId)) continue;
      if (!["a", "b"].includes(l.key) || !["start", "end"].includes(a.key)) continue;
      corners.push({ id: c.id, line: l, arc: a });
    }
    const ends = new Set(
      corners.flatMap((k) => [k.line, k.arc].map((p) => `${p.entityId}:${p.key}`)),
    );
    const caps = [...new Set(corners.map((k) => k.arc.entityId))];
    if (corners.length !== 4 || ends.size !== 8 || caps.length !== 2) continue;
    const naming = (type: string, test: (ids: string[]) => boolean) =>
      constraints.some((c) => c?.type === type && test(c.entities ?? []));
    if (!naming("equal", (ids) => caps.every((id) => ids.includes(id)))) continue;
    if (naming("tangent", (ids) => caps.some((id) => ids.includes(id)))) continue;
    const square = corners.every((k) => {
      const l = line(k.line.entityId) as LineSnap;
      const a = arc(k.arc.entityId) as ArcSnap;
      const d = { x: l.b.x - l.a.x, y: l.b.y - l.a.y };
      const L = Math.hypot(d.x, d.y);
      const r = toEnd(a, k.arc.key);
      return L > 0 && a.radius > 0 && Math.abs(r.x * d.x + r.y * d.y) / L <= SQUARE_TOL * a.radius;
    });
    if (!square) continue;
    // Ids from the corner's own, so opening one file twice gives one document.
    replaced.set(
      par,
      corners.map((k) => ({
        id: `${k.id}-tan`,
        type: "tangent" as const,
        points: [{ ...k.line }, { ...k.arc }],
        entities: [k.line.entityId, k.arc.entityId],
      })),
    );
  }
  return replaced.size === 0 ? constraints : constraints.flatMap((c) => replaced.get(c) ?? [c]);
}
