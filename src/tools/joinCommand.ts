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

import { TAU } from "../core/geom";
import { clone, dist, sub, type Vec2 } from "../core/vec2";
import { t } from "../i18n";
import type { PointRef } from "../model/constraints";
import type { CADDocument } from "../model/document";
import {
  type ArcEntity,
  BezierEntity,
  carryPartTags,
  commonPartTags,
  type Entity,
  type EntityId,
  type LineEntity,
  PolyBezierEntity,
  PolylineEntity,
} from "../model/entities";
import {
  type BezierNode,
  bezierNode,
  freshNodeId,
  nodeKey,
  reverseNodes,
} from "../model/polyBezier";

const JOIN_TOL = 0.01; // mm — endpoint-matching tolerance

/**
 * Whether a chain is back where it began. It is finished then: a loose line that touches
 * its corner is not part of it, and taking that in left the outline open.
 */
function comesRound(pts: Vec2[]): boolean {
  return pts.length > 2 && dist(pts[0], pts[pts.length - 1]) < JOIN_TOL;
}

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
// Curve pieces — a join that must not flatten a cubic into a polyline
// ---------------------------------------------------------------------------

interface CubicSeg {
  id: EntityId;
  /** The piece's knots and handles, deep-copied so stitching cannot mutate the source. */
  nodes: BezierNode[];
}

/**
 * A piece as a cubic chain, when it can be one. Lines and open polylines are
 * exact (a degenerate cubic is a straight line); curves are exact; arcs and
 * circles are NOT a cubic and return null — the caller refuses them aloud.
 */
function toCubicSeg(e: Entity): CubicSeg | null {
  if (e instanceof PolyBezierEntity) {
    if (e.closed || e.nodes.length < 2) return null;
    return {
      id: e.id,
      nodes: e.liveNodes().map((n) => ({
        id: n.id,
        pos: clone(n.pos),
        inH: clone(n.inH),
        outH: clone(n.outH),
        smooth: n.smooth,
        symmetric: n.symmetric,
      })),
    };
  }
  if (e instanceof BezierEntity) {
    // With its handles: a node starts with both on its own point, which is a straight line.
    const from = bezierNode("p0", e.p0, false);
    const to = bezierNode("p3", e.p3, false);
    from.outH = clone(e.p1);
    to.inH = clone(e.p2);
    return { id: e.id, nodes: [from, to] };
  }
  if (e.type === "line") {
    const l = e as LineEntity;
    return { id: l.id, nodes: [bezierNode("a", l.a, false), bezierNode("b", l.b, false)] };
  }
  if (e.type === "polyline") {
    const pl = e as PolylineEntity;
    if (pl.closed || pl.points.length < 2) return null;
    return { id: pl.id, nodes: pl.points.map((p, i) => bezierNode(String(i), p, false)) };
  }
  return null;
}

/** Deep-copy one node. */
function cloneNode(n: BezierNode): BezierNode {
  return {
    id: n.id,
    pos: clone(n.pos),
    inH: clone(n.inH),
    outH: clone(n.outH),
    smooth: n.smooth,
    symmetric: n.symmetric,
  };
}

/**
 * Copy `nodes` into a chain with collision-free ids, using {@link freshNodeId} —
 * the polybezier's own minting rule — over an array that grows as each id is
 * taken, so two pieces that both call their first node "1" do not merge on one.
 */
function retagInto(nodes: BezierNode[], reserved: BezierNode[]): BezierNode[] {
  const acc = [...reserved]; // ids already in use, for freshNodeId's `taken` set
  const out: BezierNode[] = [];
  for (const n of nodes) {
    const id = freshNodeId(acc);
    acc.push({ ...n, id }); // reserve it so the next mint cannot reuse it
    out.push({
      id,
      pos: clone(n.pos),
      inH: clone(n.inH),
      outH: clone(n.outH),
      smooth: n.smooth,
      symmetric: n.symmetric,
    });
  }
  return out;
}

/** Are `inH` and `outH` collinear through `pos` and pointing opposite ways? */
function seamSmooth(pos: Vec2, inH: Vec2, outH: Vec2): boolean {
  const di = sub(inH, pos);
  const du = sub(outH, pos);
  const li = Math.hypot(di.x, di.y);
  const lo = Math.hypot(du.x, du.y);
  if (li < 1e-9 || lo < 1e-9) return false;
  // sin(angle) = |cross| / (li * lo); collinear when it vanishes.
  if (Math.abs(di.x * du.y - di.y * du.x) > 1e-6 * li * lo) return false;
  return di.x * du.x + di.y * du.y < 0;
}

interface CubicChain {
  nodes: BezierNode[];
  ids: EntityId[];
}

/** Splice `piece` after the chain's tail: adopt its leaving handle at the seam. */
function spliceTail(chain: CubicChain, piece: BezierNode[]): void {
  const retagged = retagInto(piece, chain.nodes);
  const seam = chain.nodes[chain.nodes.length - 1];
  const head = retagged[0];
  seam.outH = clone(head.outH);
  seam.smooth = seamSmooth(seam.pos, seam.inH, seam.outH);
  for (let i = 1; i < retagged.length; i++) chain.nodes.push(retagged[i]);
}

/** Splice `piece` before the chain's head: adopt its arriving handle at the seam. */
function spliceHead(chain: CubicChain, piece: BezierNode[]): void {
  const retagged = retagInto(piece, chain.nodes);
  const seam = chain.nodes[0];
  const foot = retagged[retagged.length - 1];
  seam.inH = clone(foot.inH);
  seam.smooth = seamSmooth(seam.pos, seam.inH, seam.outH);
  for (let i = retagged.length - 2; i >= 0; i--) chain.nodes.unshift(retagged[i]);
}

/** Walk the pieces end to end (reversing where needed) into one node chain each. */
function buildCubicChains(segs: CubicSeg[]): CubicChain[] {
  const pool = segs.slice();
  const used = new Set<EntityId>();
  const chains: CubicChain[] = [];

  for (const seed of pool) {
    if (used.has(seed.id)) continue;
    used.add(seed.id);
    const chain: CubicChain = { nodes: seed.nodes.map(cloneNode), ids: [seed.id] };

    // Grow from the tail.
    let grew = true;
    while (grew && !comesRound(chain.nodes.map((n) => n.pos))) {
      grew = false;
      const tail = chain.nodes[chain.nodes.length - 1].pos;
      for (const seg of pool) {
        if (used.has(seg.id)) continue;
        const head = seg.nodes[0].pos;
        const foot = seg.nodes[seg.nodes.length - 1].pos;
        if (dist(tail, head) < JOIN_TOL) {
          spliceTail(chain, seg.nodes);
        } else if (dist(tail, foot) < JOIN_TOL) {
          const rev = seg.nodes.map(cloneNode);
          reverseNodes(rev);
          spliceTail(chain, rev);
        } else {
          continue;
        }
        chain.ids.push(seg.id);
        used.add(seg.id);
        grew = true;
        break;
      }
    }

    // Grow from the head.
    grew = true;
    while (grew && !comesRound(chain.nodes.map((n) => n.pos))) {
      grew = false;
      const head = chain.nodes[0].pos;
      for (const seg of pool) {
        if (used.has(seg.id)) continue;
        const sHead = seg.nodes[0].pos;
        const foot = seg.nodes[seg.nodes.length - 1].pos;
        if (dist(head, foot) < JOIN_TOL) {
          spliceHead(chain, seg.nodes);
        } else if (dist(head, sHead) < JOIN_TOL) {
          const rev = seg.nodes.map(cloneNode);
          reverseNodes(rev);
          spliceHead(chain, rev);
        } else {
          continue;
        }
        chain.ids.push(seg.id);
        used.add(seg.id);
        grew = true;
        break;
      }
    }

    chains.push(chain);
  }
  return chains;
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
    while (grew && !comesRound(chain.pts)) {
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
    while (grew && !comesRound(chain.pts)) {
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
/**
 * Move every anchor on the joined pieces onto the point that now sits where it
 * sat, matched by POSITION — see {@link repointOntoChain} for why position.
 * `at` names the destination lookup; the polyline and cubic paths differ only
 * in how a position spells a point key (`v<id>` vs `n<id>`).
 */
function moveAnchors(
  doc: CADDocument,
  joinedIds: Set<EntityId>,
  at: (p: Vec2) => PointRef | null,
): void {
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
      const to = at(pos);
      if (!to) continue;
      ref.entityId = to.entityId;
      ref.key = to.key;
    }
  };
  for (const d of doc.dimensions) move(d.points);
  for (const c of doc.constraints) move(c.points);
}

function repointOntoChain(
  doc: CADDocument,
  joinedIds: Set<EntityId>,
  added: PolylineEntity[],
): void {
  const vertexAt = (p: Vec2): PointRef | null => {
    for (const pl of added) {
      const i = pl.points.findIndex((q) => dist(q, p) < JOIN_TOL);
      if (i >= 0) return { entityId: pl.id, key: `v${pl.vertexIds[i]}` };
    }
    return null;
  };
  moveAnchors(doc, joinedIds, vertexAt);
}

function repointOntoCubicChain(
  doc: CADDocument,
  joinedIds: Set<EntityId>,
  added: PolyBezierEntity[],
): void {
  const nodeAt = (p: Vec2): PointRef | null => {
    for (const pb of added) {
      const i = pb.nodes.findIndex((n) => dist(n.pos, p) < JOIN_TOL);
      if (i >= 0) return { entityId: pb.id, key: nodeKey(pb.nodes[i].id) };
    }
    return null;
  };
  moveAnchors(doc, joinedIds, nodeAt);
}

/**
 * Join when a curve is involved. The result is a {@link PolyBezierEntity}, so a
 * cubic stays a cubic; a line or open polyline in the selection is carried over
 * exactly (a degenerate cubic is a straight line). Arcs and circles cannot be a
 * cubic and are refused aloud rather than approximated — flattening them would
 * be a silent shape change, the one thing this file's history is about.
 */
function joinSelectedCubic(doc: CADDocument, selected: Entity[]): JoinOutcome {
  const hasArc = selected.some((e) => e.type === "arc" || e.type === "circle");
  const segs = selected.map(toCubicSeg).filter((s): s is CubicSeg => s !== null);
  if (segs.length < 2) {
    return {
      joined: 0,
      why: hasArc
        ? t("toolMsgs.joinArc")
        : selected.length < 2
          ? t("toolMsgs.joinSelectCurves")
          : t("toolMsgs.joinOnlyCurves"),
    };
  }

  const chains = buildCubicChains(segs);
  const joinedIds = new Set<EntityId>();
  const toAdd: PolyBezierEntity[] = [];

  for (const chain of chains) {
    if (chain.ids.length < 2) continue;
    const head = chain.nodes[0].pos;
    const tail = chain.nodes[chain.nodes.length - 1].pos;
    const closed = dist(head, tail) < JOIN_TOL;
    const nodes = closed ? chain.nodes.slice(0, -1) : chain.nodes;
    if (closed) {
      // The last node is the first one again, and it is the one that knows how the
      // last curve arrives.
      nodes[0].inH = clone(chain.nodes[chain.nodes.length - 1].inH);
      nodes[0].smooth = seamSmooth(nodes[0].pos, nodes[0].inH, nodes[0].outH);
    }
    const pb = new PolyBezierEntity(nodes, closed);
    pb.selected = true;
    const firstSrc = selected.find((e) => e.id === chain.ids[0]);
    if (firstSrc) pb.layerId = firstSrc.layerId;
    const sources = selected.filter((e) => chain.ids.includes(e.id));
    pb.isConstruction = sources.every((e) => e.isConstruction);
    carryPartTags(commonPartTags(sources), pb);
    for (const id of chain.ids) joinedIds.add(id);
    toAdd.push(pb);
  }

  if (joinedIds.size === 0) {
    return { joined: 0, why: t("toolMsgs.joinTooFar", { tol: JOIN_TOL }) };
  }

  // Add, repoint, then remove — the order is load-bearing; see moveAnchors.
  for (const pb of toAdd) doc.addPiece(pb);
  repointOntoCubicChain(doc, joinedIds, toAdd);
  for (const id of joinedIds) doc.remove(id);
  return { joined: toAdd.length, why: null };
}

export function joinSelected(doc: CADDocument): JoinOutcome {
  const selected = doc.entities.filter((e) => e.selected);
  const hasCurve = selected.some((e) => e instanceof PolyBezierEntity || e instanceof BezierEntity);
  if (hasCurve) return joinSelectedCubic(doc, selected);

  const segs = selected.map(toSeg).filter((s): s is Seg => s !== null);
  if (segs.length < 2) {
    // Two failure modes worth telling apart. This one is the selection: a
    // circle or a text has no ends to chain, so no gap-closing will ever help.
    return {
      joined: 0,
      why: selected.length < 2 ? t("toolMsgs.joinSelectLines") : t("toolMsgs.joinOnlyLines"),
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
    const sources = selected.filter((e) => chain.ids.includes(e.id));
    pl.isConstruction = sources.every((e) => e.isConstruction);
    carryPartTags(commonPartTags(sources), pl);

    for (const id of chain.ids) joinedIds.add(id);
    toAdd.push(pl);
  }

  if (joinedIds.size === 0) {
    // And this one is the geometry: the right kind of things, not touching.
    // Naming the gap is the whole value — it points at the fix (move an end,
    // or extend it) instead of leaving the user re-clicking the command.
    return { joined: 0, why: t("toolMsgs.joinTooFar", { tol: JOIN_TOL }) };
  }

  // Add, repoint, then remove — the order is load-bearing; see repointOntoChain.
  for (const pl of toAdd) doc.addPiece(pl);
  repointOntoChain(doc, joinedIds, toAdd);
  for (const id of joinedIds) doc.remove(id);
  return { joined: toAdd.length, why: null };
}
