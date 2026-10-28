/**
 * What a tufting toolpath stitches, read off the drawing: the lines a Tuft
 * Line follows and the shapes a Tuft Fill floods, in design millimetres — and
 * the frame that carries them onto the machine.
 */

import type { Vec2 } from "../../core/vec2";
import { flattenBezier } from "../../core/geom";
import { type CADDocument, resolveOrigin, stockBox } from "../../model/document";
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
} from "../../model/entities";
import { arcPolyline, circlePolyline } from "../laser/laserGeometry";
import { collectClosedLoops } from "../loops";
import { machinableEntityMap } from "../machinable";
import { textToContours } from "../textOutlines";
import type { CAMOperation } from "../types";
import { type CarveRegion, groupContoursIntoRegions } from "../vcarve";
import type { TuftMachine } from "./tuftMachine";
import type { TuftPath } from "./tuftPlan";

/**
 * Design ↔ machine coordinates. The machine works from the BACK of the cloth,
 * so with `mirror` on, X is reflected about the centre of the frame (the stock
 * rectangle) before the work origin is applied: the frame lands where it was,
 * the design inside it runs the other way.
 */
export interface TuftFrame {
  mirrored: boolean;
  toMachine(p: Vec2): Vec2;
  toDesign(p: Vec2): Vec2;
}

export function tuftFrame(doc: CADDocument, m: Pick<TuftMachine, "mirror">): TuftFrame {
  const { ox, oy } = resolveOrigin(doc);
  const box = stockBox(doc);
  const twiceCx = 2 * box.x + box.width;
  const mx = (x: number): number => (m.mirror ? twiceCx - x : x);
  return {
    mirrored: m.mirror,
    toMachine: (p) => ({ x: mx(p.x) - ox, y: p.y - oy }),
    toDesign: (p) => ({ x: mx(p.x + ox), y: p.y + oy }),
  };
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
 * separate lines — or an outline imported as many paths — is stitched as one
 * line rather than lifting at every join. A chain whose ends meet closes.
 */
export function joinOpenPaths(paths: TuftPath[]): TuftPath[] {
  const done: TuftPath[] = paths.filter((p) => p.closed);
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

/** The lines a Tuft Line follows, in design mm, plus what it had to skip. */
export function tuftLinePaths(
  op: CAMOperation,
  doc: CADDocument,
): { paths: TuftPath[]; notes: string[] } {
  const pieces: TuftPath[] = [];
  const notes: string[] = [];
  for (const e of targets(op, doc)) {
    if (e instanceof TextEntity) {
      const cs = textToContours(e);
      if (cs.length === 0) notes.push(`text "${e.text}" has no outlines (font not loaded?) — skipped`);
      for (const c of cs) pieces.push({ pts: c.points, closed: c.closed });
    } else if (e instanceof CircleEntity) {
      pieces.push({ pts: circlePolyline(e.center.x, e.center.y, e.radius), closed: true });
    } else if (e instanceof EllipseEntity || e instanceof RectEntity) {
      pieces.push({ pts: e.outlinePoints(), closed: true });
    } else if (e instanceof PolylineEntity) {
      pieces.push({ pts: e.outlinePoints(), closed: e.closed });
    } else if (e instanceof PolyBezierEntity) {
      pieces.push({ pts: e.outlinePoints(), closed: e.closed });
    } else if (e instanceof LineEntity) {
      pieces.push({ pts: [e.a, e.b], closed: false });
    } else if (e instanceof ArcEntity) {
      pieces.push({ pts: arcPolyline(e), closed: false });
    } else if (e instanceof BezierEntity) {
      pieces.push({ pts: flattenBezier(e.p0, e.p1, e.p2, e.p3, 0.05), closed: false });
    } else if (e instanceof RasterImageEntity) {
      notes.push(`image (${e.id}) skipped — a tufting gun follows lines; trace the image first`);
    } else if (!(e instanceof PointEntity)) {
      notes.push(`${e.id} skipped — not a line the gun can follow`);
    }
  }
  return { paths: joinOpenPaths(pieces), notes };
}

/**
 * The shapes a Tuft Fill floods, in design mm: every closed outline among the
 * op's geometry, grouped even–odd so the middle of an "O" stays empty.
 */
export function tuftFillRegions(
  op: CAMOperation,
  doc: CADDocument,
): { regions: CarveRegion[]; notes: string[] } {
  const ents = targets(op, doc);
  const loops = collectClosedLoops(ents);
  const used = new Set(loops.flatMap((l) => l.ids));
  const notes: string[] = [];
  const open = ents.filter((e) => !used.has(e.id) && !(e instanceof PointEntity));
  if (open.length > 0)
    notes.push(
      `${open.length} shape${open.length === 1 ? "" : "s"} skipped — a fill needs a closed outline ` +
        `(use Tuft Line to follow an open line)`,
    );
  return { regions: groupContoursIntoRegions(loops.map((l) => l.verts)), notes };
}
