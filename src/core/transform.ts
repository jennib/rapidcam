import { blockSubtree, blockSubtreeEntityIds, dofRootOf } from "../model/blockTree";
import type { CADDocument, GroupDef } from "../model/document";
import type { Bounds } from "../model/entities";
import {
  ArcEntity,
  BezierEntity,
  CircleEntity,
  EllipseEntity,
  PolyBezierEntity,
  type Entity,
  LineEntity,
  PolylineEntity,
  PointEntity,
  RasterImageEntity,
  RECT_EDGE_KEYS,
  RectEntity,
  TextEntity,
  carryPartTags,
  SAME_SIZE_MM,
} from "../model/entities";
import { dist, type Vec2 } from "./vec2";
import { formatAngle } from "./units";

export function selectionBounds(entities: Entity[]): Bounds | null {
  if (entities.length === 0) return null;
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  for (const e of entities) {
    const b = e.bounds();
    if (b.min.x < minX) minX = b.min.x;
    if (b.min.y < minY) minY = b.min.y;
    if (b.max.x > maxX) maxX = b.max.x;
    if (b.max.y > maxY) maxY = b.max.y;
  }
  return { min: { x: minX, y: minY }, max: { x: maxX, y: maxY } };
}

/**
 * Smallest world extent Zoom to Selection will frame, in mm.
 *
 * A point has no size and a horizontal line has no height. `Viewport.fit`
 * guards a zero-extent box only by clamping the scale, so fitting those raw
 * lands at MAX_SCALE (400 px/mm) — a screen of empty space around something
 * invisible. 20mm is about a thumb's width of context at a working zoom, and
 * matches the answer AutoCAD's ZOOM Object gives for a point.
 */
export const MIN_ZOOM_EXTENT_MM = 20;

/**
 * The bounds Zoom to Selection should frame, or null when nothing is selected.
 *
 * Exported rather than left inline in `App.fitSelection` so the padding rule
 * has one home: the first version of this lived in app.ts behind a private
 * method needing a DOM, and its test reimplemented the arithmetic — a copy
 * checked against a copy, which is the drift this codebase keeps paying for.
 */
export function zoomToSelectionBounds(entities: Entity[]): Bounds | null {
  const b = selectionBounds(entities);
  if (!b) return null;
  const padX = Math.max(0, (MIN_ZOOM_EXTENT_MM - (b.max.x - b.min.x)) / 2);
  const padY = Math.max(0, (MIN_ZOOM_EXTENT_MM - (b.max.y - b.min.y)) / 2);
  return {
    min: { x: b.min.x - padX, y: b.min.y - padY },
    max: { x: b.max.x + padX, y: b.max.y + padY },
  };
}

/**
 * Scale `entities` about (cx, cy).
 *
 * Returns how many of them could only take a UNIFORM scale — circles, arcs and
 * text, none of which have an elliptical/stretched form in this model, so a
 * non-uniform request scales them by `sx` on both axes. Callers are expected to
 * tell the user; see SelectTool's scale drag and the properties bar's W/H fields.
 *
 * This used to `console.warn` per entity instead, from inside the loop. That is
 * a signal no user ever sees, and it made the interactive scale drag hundreds of
 * times more expensive than the arithmetic it was guarding: one drag over 500
 * circles emitted 500 warnings PER POINTER MOVE, and in a dev build Vite's
 * console hook made that a quarter of the frame. Report it once, as data.
 */
export function applyScale(
  entities: Entity[],
  cx: number,
  cy: number,
  sx: number,
  sy: number,
): { uniformOnly: number } {
  const scalePt = (p: Vec2) => {
    p.x = cx + (p.x - cx) * sx;
    p.y = cy + (p.y - cy) * sy;
  };
  const nonUniform = Math.abs(sx - sy) > 1e-6;
  let uniformOnly = 0;

  for (let i = 0; i < entities.length; i++) {
    const e = entities[i];
    if (e instanceof LineEntity) {
      scalePt(e.a);
      scalePt(e.b);
    } else if (e instanceof PolylineEntity) {
      // Corner sizes are lengths and scale with the shape, as a rectangle's do.
      // They need no reordering under flip or rotate — they are keyed by vertex
      // id, so they are already attached to the vertex that moved.
      if (nonUniform && e.hasShapedCorners()) uniformOnly++;
      for (const [id, v] of e.cornerRadii) e.cornerRadii.set(id, v * Math.abs(sx));
      for (const p of e.points) scalePt(p);
    } else if (e instanceof BezierEntity) {
      scalePt(e.p0);
      scalePt(e.p1);
      scalePt(e.p2);
      scalePt(e.p3);
    } else if (e instanceof PolyBezierEntity) {
      // Every point, knots and handles alike — which is exactly why handles are
      // stored absolute. A non-uniform scale is EXACT here: a cubic's control
      // points map affinely, so the scaled curve is still a cubic through the
      // scaled points. No `uniformOnly` to report.
      for (const n of e.nodes) {
        scalePt(n.pos);
        scalePt(n.inH);
        scalePt(n.outH);
      }
    } else if (e instanceof EllipseEntity) {
      scalePt(e.center);
      // An AXIS-ALIGNED ellipse takes a non-uniform scale EXACTLY — that is the
      // whole advantage it has over a circle, and stretching one with the W/H
      // fields is an ordinary thing to do. At any other angle the result is a
      // sheared ellipse whose axes are no longer rx/ry, which this model cannot
      // hold, so it falls back to uniform and reports itself like a circle.
      const q = Math.abs(((e.angle % Math.PI) + Math.PI) % Math.PI);
      const alongX = q < 1e-6 || Math.abs(q - Math.PI) < 1e-6;
      const alongY = Math.abs(q - Math.PI / 2) < 1e-6;
      if (!nonUniform || alongX) {
        e.rx *= Math.abs(sx);
        e.ry *= Math.abs(nonUniform ? sy : sx);
      } else if (alongY) {
        // rx runs along WORLD Y here, so the factors swap.
        e.rx *= Math.abs(sy);
        e.ry *= Math.abs(sx);
      } else {
        uniformOnly++;
        e.rx *= Math.abs(sx);
        e.ry *= Math.abs(sx);
      }
    } else if (e instanceof CircleEntity) {
      if (nonUniform) uniformOnly++;
      scalePt(e.center);
      e.radius *= Math.abs(sx);
    } else if (e instanceof ArcEntity) {
      if (nonUniform) uniformOnly++;
      scalePt(e.center);
      e.radius *= Math.abs(sx);
      // If scale is negative, it implies a flip.
      // We assume sx, sy are positive for normal scale ops.
      // Flips should be done via applyFlipH / applyFlipV explicitly.
    } else if (e instanceof RectEntity) {
      // A corner radius is a length and scales with the shape, exactly like the
      // circle radius and text size above. Leaving it behind would shrink a
      // rounded rectangle's corners relative to its sides every time the W/H
      // fields or a scale drag ran — and only the drawing would say so.
      // A corner is round, never elliptical, so a non-uniform scale can only
      // take one factor; report it alongside circles/arcs/text.
      if (nonUniform && e.hasShapedCorners()) uniformOnly++;
      e.cornerRadii = e.cornerRadii.map((r) => r * Math.abs(sx)) as [
        number,
        number,
        number,
        number,
      ];
      scalePt(e.p0);
      scalePt(e.p1);
      const minX = Math.min(e.p0.x, e.p1.x),
        maxX = Math.max(e.p0.x, e.p1.x);
      const minY = Math.min(e.p0.y, e.p1.y),
        maxY = Math.max(e.p0.y, e.p1.y);
      e.p0 = { x: minX, y: minY };
      e.p1 = { x: maxX, y: maxY };
    } else if (e instanceof PointEntity) {
      // A point has no size to scale, but it has a POSITION. See applyFlipH.
      scalePt(e.pos);
    } else if (e instanceof RasterImageEntity) {
      scalePt(e.position);
      e.widthMM *= Math.abs(sx);
      e.heightMM *= Math.abs(sy);
    } else if (e instanceof TextEntity) {
      if (nonUniform) uniformOnly++;
      scalePt(e.position);
      e.sizeMM *= Math.abs(sx);
    }
  }
  return { uniformOnly };
}

/**
 * Increment a constrained rotation snaps to, in degrees.
 *
 * 15 is what Illustrator, Inkscape and LightBurn all use for a Shift-rotate,
 * and it divides the angles anyone actually asks for by hand: 30, 45, 90.
 */
export const ROTATE_SNAP_DEG = 15;

/**
 * The angle a rotate drag has turned through, optionally constrained.
 *
 * One definition for all three places a drag can rotate something — the Rotate
 * tool's corner handles, the select tool's rotate stem, and Alt-dragging a
 * selection — which had three copies of `atan2(...) - startAngle` and would
 * have needed three copies of the snapping too. Two of them already disagreed
 * about where the drag starts: the corner handles measure from where the
 * pointer went down, and the stem measures from straight up, which is why that
 * is a parameter rather than a second point.
 *
 * Free rotation is the default and Shift constrains it, the way every drawing
 * program does it. Not the reverse: a CAM user placing a part on a sheet is
 * usually nudging it to fit, and a tool that could only stop at 15° steps would
 * be the one needing a modifier to do the ordinary thing.
 */
export function dragRotation(
  startAngle: number,
  centre: Vec2,
  cursor: Vec2,
  constrain: boolean,
): number {
  const raw = Math.atan2(cursor.y - centre.y, cursor.x - centre.x) - startAngle;
  if (!constrain) return raw;
  const step = (ROTATE_SNAP_DEG * Math.PI) / 180;
  return Math.round(raw / step) * step;
}

/**
 * A rotation as the status bar should read it: signed, and the short way round.
 *
 * Without the normalisation a small anticlockwise turn reads "350.00" — true,
 * and not what the user just did.
 */
export function rotationReadout(angle: number, constrained: boolean): string {
  return constrained
    ? `Rotating ${formatAngle(normalizeAngle(angle))} · ${ROTATE_SNAP_DEG}° steps`
    : `Rotating ${formatAngle(normalizeAngle(angle))} · hold Shift for ${ROTATE_SNAP_DEG}° steps`;
}

export function applyRotate(
  entities: Entity[],
  cx: number,
  cy: number,
  angle: number,
  onReplace?: (oldE: Entity, newE: Entity) => void,
): void {
  const cos = Math.cos(angle),
    sin = Math.sin(angle);
  const rotPt = (p: Vec2) => {
    const dx = p.x - cx,
      dy = p.y - cy;
    p.x = cx + dx * cos - dy * sin;
    p.y = cy + dx * sin + dy * cos;
  };

  for (let i = 0; i < entities.length; i++) {
    const e = entities[i];
    if (e instanceof LineEntity) {
      rotPt(e.a);
      rotPt(e.b);
    } else if (e instanceof PolylineEntity) {
      for (const p of e.points) rotPt(p);
    } else if (e instanceof BezierEntity) {
      rotPt(e.p0);
      rotPt(e.p1);
      rotPt(e.p2);
      rotPt(e.p3);
    } else if (e instanceof CircleEntity) {
      rotPt(e.center);
    } else if (e instanceof PolyBezierEntity) {
      for (const n of e.nodes) {
        rotPt(n.pos);
        rotPt(n.inH);
        rotPt(n.outH);
      }
    } else if (e instanceof EllipseEntity) {
      // Rigid: spin the centre about the pivot, add to its own orientation —
      // the same treatment text and images get, and the reason `angle` is on
      // the entity at all.
      rotPt(e.center);
      e.angle = normalizeAngle(e.angle + angle);
    } else if (e instanceof PointEntity) {
      // A point has no orientation to add the angle to, but it has a POSITION
      // that must swing round the pivot with everything else. See applyFlipH.
      rotPt(e.pos);
    } else if (e instanceof RasterImageEntity) {
      // Rigid-rotate the image: spin its anchor about the pivot and add the angle
      // to its own orientation. The raster/relief generators sweep in the image's
      // local frame and lift each point through this angle, so the engrave follows.
      rotPt(e.position);
      e.angle = normalizeAngle(e.angle + angle);
    } else if (e instanceof TextEntity) {
      // Rigid-rotate like an image: spin the baseline anchor, add to orientation.
      rotPt(e.position);
      e.angle = normalizeAngle(e.angle + angle);
    } else if (e instanceof ArcEntity) {
      rotPt(e.center);
      // Normalised, as the flip paths below already do. A bare `+=` accumulated
      // forever: twenty 60-degree rotations left an arc storing 20.9 radians —
      // 3.3 turns — and the properties panel then reported a start angle of
      // 1200 degrees for an arc sitting at 120.
      //
      // Safe for the span, which is what every consumer actually reads: the span
      // is `(end - start) mod 2pi`, and shifting either angle by a whole number
      // of turns leaves that untouched, so start and end can be normalised
      // independently without changing the arc.
      e.startAngle = normalizeAngle(e.startAngle + angle);
      e.endAngle = normalizeAngle(e.endAngle + angle);
    } else if (e instanceof RectEntity) {
      const rem = Math.abs(angle % (Math.PI / 2));
      if (rem < 1e-6 || Math.abs(rem - Math.PI / 2) < 1e-6) {
        // The rectangle stays axis-aligned, so its corners swap places rather
        // than move — the treatments have to follow them round.
        e.rotateCorners(angle / (Math.PI / 2));
        rotPt(e.p0);
        rotPt(e.p1);
        const minX = Math.min(e.p0.x, e.p1.x),
          maxX = Math.max(e.p0.x, e.p1.x);
        const minY = Math.min(e.p0.y, e.p1.y),
          maxY = Math.max(e.p0.y, e.p1.y);
        e.p0 = { x: minX, y: minY };
        e.p1 = { x: maxX, y: maxY };
        // A square has no longer side to go by, and this one is still drawn from
        // its lower-left corner: its length is always left to right (cam/parts.ts).
        const odd = Math.abs(Math.round(angle / (Math.PI / 2))) % 2 === 1;
        if (e.grain && odd && Math.abs(maxX - minX - (maxY - minY)) < SAME_SIZE_MM)
          e.grain = e.grain === "length" ? "width" : "length";
      } else {
        // Convert rotated rectangle into a PolylineEntity.
        // outlinePoints so a rounded rectangle rotates into a rounded polyline
        // rather than losing its corners on the way through.
        //
        // WITHOUT the finger joints: they live on the document and re-apply to
        // the polyline's edges, so baking the comb into its points as well
        // would cut every joint twice.
        const joints = e.edgeJoints;
        e.edgeJoints = new Map();
        const corners = e.outlinePoints();
        e.edgeJoints = joints;
        const named = e.corners();
        // Each square corner is a vertex of the new polyline; an edge whose two
        // corners are both square becomes the segment starting at the first.
        const at = named.map((c) => corners.findIndex((p) => p.x === c.x && p.y === c.y));
        corners.forEach(rotPt);
        const poly = new PolylineEntity(corners, true, e.id);
        const renames = new Map<string, string>();
        for (let k = 0; k < 4; k++) {
          const s = at[k];
          const t = at[(k + 1) % 4];
          if (s >= 0 && t === (s + 1) % corners.length) renames.set(RECT_EDGE_KEYS[k], `mid_${poly.vertexIds[s]}`);
        }
        if (renames.size > 0) poly.edgeRenames = renames;
        poly.selected = e.selected;
        poly.isConstruction = e.isConstruction;
        // It is the same shape, still: on its layer, hidden or locked, and called
        // what it was called, with its grain where it was.
        poly.layerId = e.layerId;
        carryPartTags(e, poly);
        poly.visible = e.visible;
        poly.locked = e.locked;
        if (e.fixtureHeight !== undefined) poly.fixtureHeight = e.fixtureHeight;
        entities[i] = poly;
        if (onReplace) onReplace(e, poly);
      }
    }
  }
}

function normalizeAngle(a: number): number {
  while (a <= -Math.PI) a += Math.PI * 2;
  while (a > Math.PI) a -= Math.PI * 2;
  return a;
}

/** Returns the 4 corners (CCW-sorted) if `sel` is exactly 4 connected lines forming a closed quad; otherwise null. */
export function getRectanglePolygon(sel: Entity[]): Vec2[] | null {
  if (sel.length !== 4) return null;
  const lines = sel.filter((e) => e.type === "line") as LineEntity[];
  if (lines.length !== 4) return null;

  const pts: Vec2[] = [];
  for (const l of lines) {
    pts.push(l.a);
    pts.push(l.b);
  }

  const unique: Vec2[] = [];
  for (const p of pts) {
    if (!unique.find((u) => dist(u, p) < 1e-4)) unique.push(p);
  }
  if (unique.length !== 4) return null;

  const cx = unique.reduce((s, p) => s + p.x, 0) / 4;
  const cy = unique.reduce((s, p) => s + p.y, 0) / 4;
  unique.sort((a, b) => Math.atan2(a.y - cy, a.x - cx) - Math.atan2(b.y - cy, b.x - cx));
  return unique;
}

export function applyFlipH(entities: Entity[], cx: number): void {
  const flipPt = (p: Vec2) => {
    p.x = cx - (p.x - cx);
  };
  for (let i = 0; i < entities.length; i++) {
    const e = entities[i];
    if (e instanceof LineEntity) {
      flipPt(e.a);
      flipPt(e.b);
    } else if (e instanceof PolylineEntity) {
      for (const p of e.points) flipPt(p);
      e.reverse(); // Maintain winding order — ids in step, see PolylineEntity.reverse
    } else if (e instanceof BezierEntity) {
      flipPt(e.p0);
      flipPt(e.p1);
      flipPt(e.p2);
      flipPt(e.p3);
    } else if (e instanceof CircleEntity) {
      flipPt(e.center);
    } else if (e instanceof ArcEntity) {
      flipPt(e.center);
      const start = Math.PI - e.endAngle;
      const end = Math.PI - e.startAngle;
      e.startAngle = normalizeAngle(start);
      e.endAngle = normalizeAngle(end);
    } else if (e instanceof RectEntity) {
      e.mirrorCornersX();
      flipPt(e.p0);
      flipPt(e.p1);
      const minX = Math.min(e.p0.x, e.p1.x),
        maxX = Math.max(e.p0.x, e.p1.x);
      e.p0.x = minX;
      e.p1.x = maxX;
    } else if (e instanceof PolyBezierEntity) {
      // Mirroring keeps each handle attached to its own knot, so `inH`/`outH`
      // are NOT swapped: the chain still runs in the same order, it is just
      // reflected. (Swapping them is `reverseNodes`, which is a different
      // operation — reversing the direction of travel.)
      for (const n of e.nodes) {
        flipPt(n.pos);
        flipPt(n.inH);
        flipPt(n.outH);
      }
    } else if (e instanceof EllipseEntity) {
      // Mirroring about a VERTICAL line takes a direction θ to π − θ. The
      // semi-axes are unchanged — an ellipse is symmetric about both of its own
      // axes, so reflecting it gives an ellipse of the same size, just aimed
      // the other way.
      flipPt(e.center);
      e.angle = normalizeAngle(Math.PI - e.angle);
    } else if (e instanceof PointEntity) {
      // A point has no orientation, but it still has a POSITION. Leaving it out
      // left it sitting still while the rest of the selection mirrored around
      // it — and a point is a drill centre here, so the hole moved off the part.
      flipPt(e.pos);
    } else if (e instanceof RasterImageEntity) {
      // Mirror the image content (flipX) and reflect its centre about cx. The
      // 2·offX term reflects the footprint's centre, so a lone image flips in
      // place while a multi-selection also lands in the mirrored slot.
      const offX = (e.widthMM / 2) * Math.cos(e.angle) - (e.heightMM / 2) * Math.sin(e.angle);
      e.position.x = 2 * cx - e.position.x - 2 * offX;
      e.flipX = !e.flipX;
    } else if (e instanceof TextEntity) {
      // AutoCAD MIRRTEXT=0 convention: text stays readable (glyphs are never
      // mirrored — mirrored engraving is a CAM-side concern, see cam/flip.ts);
      // its footprint moves to the mirrored slot so it tracks the selection.
      const b = e.bounds();
      e.position.x += 2 * cx - (b.min.x + b.max.x);
    }
  }
}

/**
 * The rigid block a selection FULLY covers, or null. A partial block (some
 * member left out) is never transformed as a block — per-member transforms
 * would pull it apart.
 */
export function singleBlockOf(entities: Entity[], doc: CADDocument): GroupDef | null {
  if (entities.length === 0) return null;
  let block: GroupDef | null = null;
  for (const e of entities) {
    const g = doc.groupOf(e.id);
    // The DOF ROOT, not the entity's direct group: a nested block is part of its
    // root's rigid body, so transforming it alone would tear the parent apart.
    const root = g ? dofRootOf(doc, g) : null;
    if (!root?.origin || typeof root.angle !== "number") return null;
    if (block && block.id !== root.id) return null;
    block = root;
  }
  if (!block) return null;
  const ids = new Set(entities.map((e) => e.id));
  return blockSubtreeEntityIds(doc, block).every((id) => ids.has(id)) ? block : null;
}

/**
 * The block currently being edited whose members the selection FULLY covers, or
 * null. Mirrors {@link singleBlockOf} for the edit session: while editing, the
 * block is non-rigid, so rotating ALL its members must update the block's angle
 * (via `rotateBlock`) rather than re-orienting them as loose members.
 */
export function editingBlockOf(entities: Entity[], doc: CADDocument): GroupDef | null {
  const editingId = doc.editingBlock;
  if (entities.length === 0 || editingId === null) return null;
  const block = doc.groups.find((g) => g.id === editingId);
  if (!block || block.rigid) return null;
  const memberIds = blockSubtreeEntityIds(doc, block);
  if (memberIds.length === 0) return null;
  const ids = new Set(entities.map((e) => e.id));
  if (!memberIds.every((id) => ids.has(id))) return null;
  const members = new Set(memberIds);
  for (const e of entities) {
    if (!members.has(e.id)) return null;
  }
  return block;
}

/**
 * Group ids of every rigid block that contains at least one selected entity.
 * Added to a drag's snap-exclusion set so a block being moved never snaps to its
 * own reference points — those are keyed by the block's GROUP id (not its member
 * ids), so member-only exclusion leaves them live and the drag sticks to itself.
 */
export function blockIdsForDragExclude(doc: CADDocument, selected: Entity[]): Set<string> {
  const ids = new Set(selected.map((e) => e.id));
  const out = new Set<string>();
  for (const g of doc.groups) {
    // The whole subtree: dragging a parent moves its nested children's reference
    // points too, so those must be excluded from snapping as well.
    if (g.rigid === true && blockSubtreeEntityIds(doc, g).some((id) => ids.has(id))) out.add(g.id);
  }
  return out;
}

/**
 * Every entity in the block's SUBTREE — nested children move with their parent,
 * because the whole subtree is one rigid body.
 *
 * Named for the subtree, not `blockMembers`, because `model/blockLibrary.ts` has
 * a `directMembers` that means the opposite. The two differ by exactly the
 * nesting, which is the difference that is easy to not notice.
 */
function blockSubtreeMembers(block: GroupDef, doc: CADDocument): Entity[] {
  return blockSubtreeEntityIds(doc, block)
    .map((id) => doc.entities.find((e) => e.id === id))
    .filter((e): e is Entity => e !== undefined);
}

/** The nested blocks inside `block` (excluding it), whose stored origin/angle
 *  have to travel with the parent's transform — they are referable anchors. */
function nestedBlocks(block: GroupDef, doc: CADDocument): GroupDef[] {
  return blockSubtree(doc, block).filter((g) => g !== block);
}

/** Translate a rigid block: move its origin and re-project members by the same delta. */
export function translateBlock(block: GroupDef, doc: CADDocument, d: Vec2): void {
  const o = block.origin!;
  o.x += d.x;
  o.y += d.y;
  for (const g of nestedBlocks(block, doc)) {
    if (g.origin) {
      g.origin.x += d.x;
      g.origin.y += d.y;
    }
  }
  for (const ent of blockSubtreeMembers(block, doc)) ent.translate(d);
}

/** Rotate a rigid block about a pivot: rotate its origin, add to its angle, and
 *  rotate members rigidly. Reuses applyRotate's rect→polyline conversion. */
export function rotateBlock(
  block: GroupDef,
  doc: CADDocument,
  cx: number,
  cy: number,
  angle: number,
): void {
  const o = block.origin!;
  const dx = o.x - cx;
  const dy = o.y - cy;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  o.x = cx + dx * cos - dy * sin;
  o.y = cy + dx * sin + dy * cos;
  block.angle = normalizeAngle(block.angle! + angle);
  for (const g of nestedBlocks(block, doc)) {
    if (g.origin) {
      const gx = g.origin.x - cx;
      const gy = g.origin.y - cy;
      g.origin.x = cx + gx * cos - gy * sin;
      g.origin.y = cy + gx * sin + gy * cos;
    }
    if (typeof g.angle === "number") g.angle = normalizeAngle(g.angle + angle);
  }
  applyRotate(blockSubtreeMembers(block, doc), cx, cy, angle, (oldE, newE) => {
    const idx = doc.entities.findIndex((x) => x.id === oldE.id);
    if (idx >= 0) doc.entities[idx] = newE;
  });
}

/** Scale a rigid block (uniform): bake the scale into the members' local geometry
 *  and re-freeze the origin at the new bbox centre. Blocks stay 3-DOF. */
export function scaleBlock(
  block: GroupDef,
  doc: CADDocument,
  cx: number,
  cy: number,
  s: number,
): void {
  const members = blockSubtreeMembers(block, doc);
  applyScale(members, cx, cy, s, s);
  // A nested child's placement scales about the same pivot, and its own baked
  // scale composes multiplicatively — uniform scale, so this is a scalar
  // product with no anisotropy to accumulate (plan §14.5).
  for (const g of nestedBlocks(block, doc)) {
    if (g.origin) {
      g.origin.x = cx + (g.origin.x - cx) * s;
      g.origin.y = cy + (g.origin.y - cy) * s;
    }
    if (g.definitionId) g.scale = (g.scale ?? 1) * s;
  }
  if (block.definitionId) block.scale = (block.scale ?? 1) * s;
  const b = selectionBounds(members);
  if (b) block.origin = { x: (b.min.x + b.max.x) / 2, y: (b.min.y + b.max.y) / 2 };
}

export function applyFlipV(entities: Entity[], cy: number): void {
  const flipPt = (p: Vec2) => {
    p.y = cy - (p.y - cy);
  };
  for (let i = 0; i < entities.length; i++) {
    const e = entities[i];
    if (e instanceof LineEntity) {
      flipPt(e.a);
      flipPt(e.b);
    } else if (e instanceof PolylineEntity) {
      for (const p of e.points) flipPt(p);
      e.reverse(); // Maintain winding order — ids in step, see PolylineEntity.reverse
    } else if (e instanceof BezierEntity) {
      flipPt(e.p0);
      flipPt(e.p1);
      flipPt(e.p2);
      flipPt(e.p3);
    } else if (e instanceof CircleEntity) {
      flipPt(e.center);
    } else if (e instanceof ArcEntity) {
      flipPt(e.center);
      const start = -e.endAngle;
      const end = -e.startAngle;
      e.startAngle = normalizeAngle(start);
      e.endAngle = normalizeAngle(end);
    } else if (e instanceof RectEntity) {
      e.mirrorCornersY();
      flipPt(e.p0);
      flipPt(e.p1);
      const minY = Math.min(e.p0.y, e.p1.y),
        maxY = Math.max(e.p0.y, e.p1.y);
      e.p0.y = minY;
      e.p1.y = maxY;
    } else if (e instanceof PolyBezierEntity) {
      for (const n of e.nodes) {
        flipPt(n.pos);
        flipPt(n.inH);
        flipPt(n.outH);
      }
    } else if (e instanceof EllipseEntity) {
      // About a HORIZONTAL line, θ goes to −θ. See applyFlipH.
      flipPt(e.center);
      e.angle = normalizeAngle(-e.angle);
    } else if (e instanceof PointEntity) {
      flipPt(e.pos); // see applyFlipH
    } else if (e instanceof RasterImageEntity) {
      const offY = (e.widthMM / 2) * Math.sin(e.angle) + (e.heightMM / 2) * Math.cos(e.angle);
      e.position.y = 2 * cy - e.position.y - 2 * offY;
      e.flipY = !e.flipY;
    } else if (e instanceof TextEntity) {
      // MIRRTEXT=0: keep readable, reflect the footprint (see applyFlipH).
      const b = e.bounds();
      e.position.y += 2 * cy - (b.min.y + b.max.y);
    }
  }
}
