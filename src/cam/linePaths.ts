/**
 * The lines a line-FOLLOWING toolpath runs along, read off the drawing in design
 * millimetres: every vector shape an operation names, as open or closed
 * polylines, with open pieces that meet end to end joined into one line.
 *
 * Two heads follow lines rather than clearing or offsetting: a tufting gun
 * (Tuft Line) and a drag knife. Both need the same answer to "which shapes are
 * lines, and how are they joined", so it is answered once, here. What each does
 * with a line — stitch runs, a trailing blade — is its own module's business.
 */

import { flattenBezier } from "../core/geom";
import type { Vec2 } from "../core/vec2";
import type { CADDocument } from "../model/document";
import {
  ArcEntity,
  BezierEntity,
  CircleEntity,
  EllipseEntity,
  type Entity,
  LineEntity,
  PointEntity,
  PolyBezierEntity,
  PolylineEntity,
  RasterImageEntity,
  RectEntity,
  TextEntity,
} from "../model/entities";
import { arcPolyline, circlePolyline } from "./laser/laserGeometry";
import { machinableEntityMap } from "./machinable";
import { textToContours } from "./textOutlines";
import type { CAMOperation } from "./types";

/** A drawn line: its points in order, and whether the last joins the first. */
export interface DrawnPath {
  pts: Vec2[];
  closed: boolean;
}

/** The live, cuttable entities an operation names. */
function targets(op: CAMOperation, doc: CADDocument): Entity[] {
  const map = machinableEntityMap(doc);
  const out: Entity[] = [];
  for (const id of op.entityIds) {
    const e = map.get(id);
    if (e && !e.isConstruction) out.push(e);
  }
  return out;
}

/** Endpoints closer than this are one point, mm. */
const JOIN_TOLERANCE = 1e-3;
const meets = (a: Vec2, b: Vec2): boolean => Math.hypot(a.x - b.x, a.y - b.y) <= JOIN_TOLERANCE;

/**
 * Join open lines that meet end to end into longer ones, so a shape drawn as
 * separate lines — or an outline imported as many paths — is followed as one
 * line rather than lifting at every join. A chain whose ends meet closes.
 */
export function joinOpenPaths(paths: DrawnPath[]): DrawnPath[] {
  const done: DrawnPath[] = paths.filter((p) => p.closed);
  const open = paths.filter((p) => !p.closed && p.pts.length >= 2).map((p) => p.pts.slice());
  const used = new Uint8Array(open.length);
  for (let i = 0; i < open.length; i++) {
    if (used[i]) continue;
    used[i] = 1;
    let chain = open[i];
    let grew = true;
    while (grew) {
      grew = false;
      for (let k = 0; k < open.length; k++) {
        if (used[k]) continue;
        const o = open[k];
        const head = chain[0];
        const tail = chain[chain.length - 1];
        if (meets(tail, o[0])) chain = [...chain, ...o.slice(1)];
        else if (meets(tail, o[o.length - 1])) chain = [...chain, ...o.slice(0, -1).reverse()];
        else if (meets(head, o[o.length - 1])) chain = [...o.slice(0, -1), ...chain];
        else if (meets(head, o[0])) chain = [...o.slice(1).reverse(), ...chain];
        else continue;
        used[k] = 1;
        grew = true;
      }
    }
    const closed = chain.length >= 4 && meets(chain[0], chain[chain.length - 1]);
    done.push({ pts: closed ? chain.slice(0, -1) : chain, closed });
  }
  return done;
}

export interface LinePathOptions {
  /** Who is following, for the skip notes: "a tufting gun", "a drag knife". */
  follower: string;
  /**
   * The largest turn, degrees, a circle or arc is flattened into between two
   * points. Unset = the laser's flattening (by length only), which can turn a
   * small arc through 20°+ per point. A follower that treats a sharp turn as a
   * CORNER (a drag knife swivels at one) needs its curves finer than that, or
   * every small fillet reads as a row of corners.
   */
  maxArcStepDeg?: number;
}

/** A circle flattened no coarser than `maxStepDeg` per point. */
function circlePath(c: CircleEntity, maxStepDeg: number | undefined): Vec2[] {
  if (maxStepDeg === undefined) return circlePolyline(c.center.x, c.center.y, c.radius);
  const segs = Math.max(Math.ceil(360 / maxStepDeg), Math.ceil((2 * Math.PI * c.radius) / 0.5));
  return Array.from({ length: segs }, (_, i) => {
    const a = (i / segs) * 2 * Math.PI;
    return { x: c.center.x + c.radius * Math.cos(a), y: c.center.y + c.radius * Math.sin(a) };
  });
}

/** An arc flattened no coarser than `maxStepDeg` per point. */
function arcPath(arc: ArcEntity, maxStepDeg: number | undefined): Vec2[] {
  if (maxStepDeg === undefined) return arcPolyline(arc);
  const span = (((arc.endAngle - arc.startAngle) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
  const segs = Math.max(
    2,
    Math.ceil((span * 180) / Math.PI / maxStepDeg),
    Math.ceil((arc.radius * span) / 0.5),
  );
  return Array.from({ length: segs + 1 }, (_, i) => {
    const a = arc.startAngle + span * (i / segs);
    return { x: arc.center.x + arc.radius * Math.cos(a), y: arc.center.y + arc.radius * Math.sin(a) };
  });
}

/** The lines an op follows, in design mm, plus what it had to skip and why. */
export function opLinePaths(
  op: CAMOperation,
  doc: CADDocument,
  opts: LinePathOptions,
): { paths: DrawnPath[]; notes: string[] } {
  const pieces: DrawnPath[] = [];
  const notes: string[] = [];
  const step = opts.maxArcStepDeg;
  for (const e of targets(op, doc)) {
    if (e instanceof TextEntity) {
      const cs = textToContours(e);
      if (cs.length === 0) notes.push(`text "${e.text}" has no outlines (font not loaded?) — skipped`);
      for (const c of cs) pieces.push({ pts: c.points, closed: c.closed });
    } else if (e instanceof CircleEntity) {
      pieces.push({ pts: circlePath(e, step), closed: true });
    } else if (e instanceof EllipseEntity || e instanceof RectEntity) {
      pieces.push({ pts: e.outlinePoints(), closed: true });
    } else if (e instanceof PolylineEntity) {
      pieces.push({ pts: e.outlinePoints(), closed: e.closed });
    } else if (e instanceof PolyBezierEntity) {
      pieces.push({ pts: e.outlinePoints(), closed: e.closed });
    } else if (e instanceof LineEntity) {
      pieces.push({ pts: [e.a, e.b], closed: false });
    } else if (e instanceof ArcEntity) {
      pieces.push({ pts: arcPath(e, step), closed: false });
    } else if (e instanceof BezierEntity) {
      pieces.push({ pts: flattenBezier(e.p0, e.p1, e.p2, e.p3, 0.05), closed: false });
    } else if (e instanceof RasterImageEntity) {
      notes.push(`image (${e.id}) skipped — ${opts.follower} follows lines; trace the image first`);
    } else if (!(e instanceof PointEntity)) {
      notes.push(`${e.id} skipped — not a line ${opts.follower} can follow`);
    }
  }
  return { paths: joinOpenPaths(pieces), notes };
}
