/**
 * Join: chains selected lines, arcs, and open polylines that share endpoints
 * into one polyline per connected run.  Closes the result if the chain loops.
 * Arcs are tessellated (~2° per step) since PolylineEntity stores linear pts.
 *
 * Dimensions and constraints anchored to the pieces move onto the polyline that
 * replaces them — see {@link repointOntoChain}. Join is the inverse of Explode,
 * and the pair is offered as the escape hatch out of a rigid rectangle; a round
 * trip that silently destroys every dimension on the shape is not an escape
 * hatch, which is what it was.
 */

import { type Vec2, dist, clone } from "../core/vec2";
import {
  type Entity,
  type EntityId,
  type LineEntity,
  type ArcEntity,
  PolylineEntity,
} from "../model/entities";
import type { CADDocument } from "../model/document";
import type { PointRef } from "../model/constraints";
import { TAU } from "../core/geom";

const JOIN_TOL = 0.01; // mm — endpoint-matching tolerance

// ---------------------------------------------------------------------------
// Segment extraction
// ---------------------------------------------------------------------------

interface Seg {
  id: EntityId;
  pts: Vec2[];
}

function tessellateArc(arc: ArcEntity): Vec2[] {
  let span = (((arc.endAngle - arc.startAngle) % TAU) + TAU) % TAU;
  if (span < 1e-10) span = TAU;
  const steps = Math.max(4, Math.ceil(span / (Math.PI / 90))); // ~2° per step
  const pts: Vec2[] = [];
  for (let i = 0; i <= steps; i++) {
    const a = arc.startAngle + (span * i) / steps;
    pts.push({
      x: arc.center.x + arc.radius * Math.cos(a),
      y: arc.center.y + arc.radius * Math.sin(a),
    });
  }
  return pts;
}

function toSeg(e: Entity): Seg | null {
  if (e.type === "line") {
    const l = e as LineEntity;
    return { id: l.id, pts: [clone(l.a), clone(l.b)] };
  }
  if (e.type === "arc") {
    return { id: e.id, pts: tessellateArc(e as ArcEntity) };
  }
  if (e.type === "polyline") {
    const pl = e as PolylineEntity;
    if (pl.closed || pl.points.length < 2) return null;
    return { id: pl.id, pts: pl.points.map(clone) };
  }
  return null;
}

// ---------------------------------------------------------------------------
// Chain building
// ---------------------------------------------------------------------------

interface Chain {
  pts: Vec2[];
  ids: EntityId[];
}

function buildChains(segs: Seg[]): Chain[] {
  const pool = segs.slice();
  const used = new Set<EntityId>();
  const chains: Chain[] = [];

  for (const seed of pool) {
    if (used.has(seed.id)) continue;
    used.add(seed.id);

    const chain: Chain = { pts: seed.pts.slice(), ids: [seed.id] };

    // Grow from the chain's tail
    let grew = true;
    while (grew) {
      grew = false;
      const tail = chain.pts[chain.pts.length - 1];
      for (const seg of pool) {
        if (used.has(seg.id)) continue;
        const s0 = seg.pts[0],
          sN = seg.pts[seg.pts.length - 1];
        if (dist(tail, s0) < JOIN_TOL) {
          chain.pts.push(...seg.pts.slice(1));
          chain.ids.push(seg.id);
          used.add(seg.id);
          grew = true;
          break;
        } else if (dist(tail, sN) < JOIN_TOL) {
          chain.pts.push(...seg.pts.slice().reverse().slice(1));
          chain.ids.push(seg.id);
          used.add(seg.id);
          grew = true;
          break;
        }
      }
    }

    // Grow from the chain's head
    grew = true;
    while (grew) {
      grew = false;
      const head = chain.pts[0];
      for (const seg of pool) {
        if (used.has(seg.id)) continue;
        const s0 = seg.pts[0],
          sN = seg.pts[seg.pts.length - 1];
        if (dist(head, sN) < JOIN_TOL) {
          chain.pts.unshift(...seg.pts.slice(0, -1));
          chain.ids.push(seg.id);
          used.add(seg.id);
          grew = true;
          break;
        } else if (dist(head, s0) < JOIN_TOL) {
          chain.pts.unshift(...seg.pts.slice().reverse().slice(0, -1));
          chain.ids.push(seg.id);
          used.add(seg.id);
          grew = true;
          break;
        }
      }
    }

    chains.push(chain);
  }

  return chains;
}

// ---------------------------------------------------------------------------
// Public command
// ---------------------------------------------------------------------------

/** Join selected lines, arcs, and open polylines into one polyline per
 *  connected chain.  Returns true if anything was changed.
 *  Caller must call pushHistory() before invoking. */
export interface JoinOutcome {
  /** How many chains were formed. */
  joined: number;
  /** Why nothing happened, when nothing did. Null when something joined. */
  why: string | null;
}

/**
 * Move every anchor on the joined pieces onto the vertex of the polyline that
 * now sits where it sat.
 *
 * Matched by POSITION rather than by index, because there is no index to match:
 * a chain is built by walking segments end to end, an arc becomes ~90 points,
 * and a reversed segment contributes its points backwards. Position is also the
 * relation join itself is built on — two ends are the same end when they are
 * within {@link JOIN_TOL} — so this asks exactly the question the command has
 * already answered, rather than inventing a second notion of sameness.
 *
 * Endpoint anchors only. A line's `mid` is not a vertex of the chain and has no
 * key on the polyline, so those still drop; so do constraints that name a
 * segment as a whole (`entities`), since a polyline is one entity and its
 * segments are not separately nameable. Both prune as before.
 *
 * Call BETWEEN adding the polylines and removing the pieces: `doc.remove`
 * prunes anchors pointing at anything absent from `doc.entities`, so the
 * destination has to exist before the anchors move and the source can only go
 * once they have. Getting that order wrong leaves this silently inert.
 */
function repointOntoChain(doc: CADDocument, joinedIds: Set<EntityId>, added: PolylineEntity[]): void {
  const vertexAt = (p: Vec2): PointRef | null => {
    for (const pl of added) {
      const i = pl.points.findIndex((q) => dist(q, p) < JOIN_TOL);
      if (i >= 0) return { entityId: pl.id, key: `v${pl.vertexIds[i]}` };
    }
    return null;
  };
  const move = (refs: PointRef[] | undefined): void => {
    for (const ref of refs ?? []) {
      if (!joinedIds.has(ref.entityId)) continue;
      const src = doc.entities.find((e) => e.id === ref.entityId);
      if (!src) continue;
      let pos: Vec2;
      try {
        pos = src.getPoint(ref.key);
      } catch {
        continue; // a key this piece never had; it prunes as before
      }
      const to = vertexAt(pos);
      if (!to) continue;
      ref.entityId = to.entityId;
      ref.key = to.key;
    }
  };
  for (const d of doc.dimensions) move(d.points);
  for (const c of doc.constraints) move(c.points);
}

export function joinSelected(doc: CADDocument): JoinOutcome {
  const selected = doc.entities.filter((e) => e.selected);
  const segs = selected.map(toSeg).filter((s): s is Seg => s !== null);
  if (segs.length < 2) {
    // Two failure modes worth telling apart. This one is the selection: a
    // circle or a text has no ends to chain, so no gap-closing will ever help.
    return {
      joined: 0,
      why:
        selected.length < 2
          ? "Select two or more lines or arcs to join."
          : "Only lines, arcs and polylines can be joined.",
    };
  }

  const chains = buildChains(segs);
  const joinedIds = new Set<EntityId>();
  const toAdd: PolylineEntity[] = [];

  for (const chain of chains) {
    if (chain.ids.length < 2) continue;

    const head = chain.pts[0];
    const tail = chain.pts[chain.pts.length - 1];
    const closed = dist(head, tail) < JOIN_TOL;
    const pts = closed ? chain.pts.slice(0, -1) : chain.pts;

    const pl = new PolylineEntity(pts, closed);
    pl.selected = true;
    const firstSrc = selected.find((e) => e.id === chain.ids[0]);
    if (firstSrc) pl.layerId = firstSrc.layerId;

    for (const id of chain.ids) joinedIds.add(id);
    toAdd.push(pl);
  }

  if (joinedIds.size === 0) {
    // And this one is the geometry: the right kind of things, not touching.
    // Naming the gap is the whole value — it points at the fix (move an end,
    // or extend it) instead of leaving the user re-clicking the command.
    return { joined: 0, why: `Those ends don't meet — join needs them within ${JOIN_TOL}mm.` };
  }

  // Add, repoint, then remove — the order is load-bearing; see repointOntoChain.
  for (const pl of toAdd) doc.add(pl);
  repointOntoChain(doc, joinedIds, toAdd);
  for (const id of joinedIds) doc.remove(id);
  return { joined: toAdd.length, why: null };
}
