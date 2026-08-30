/**
 * Map document entities to overlay {@link PreviewShape}s — the ghost geometry a
 * dialog draws on the canvas before anything is committed.
 *
 * Shared by the generator dialogs (through `generators/preview.ts`) and the
 * pattern dialogs, so both ghost the same way and a new entity type is covered
 * in one place rather than in each dialog that happens to need it.
 *
 * Everything is previewed as its OUTLINE. Text and raster images have no cheap
 * one: glyph contours mean async font work, and a live preview re-runs on every
 * keystroke for every copy. They preview as their oriented footprint box, which
 * still shows placement, spacing and orientation truthfully — a ghost box in the
 * right place beats drawing nothing, which is what a patterned text motif used
 * to get. Anything unrecognised is skipped rather than guessed at.
 */

import {
  type Entity,
  ArcEntity,
  BezierEntity,
  CircleEntity,
  LineEntity,
  PointEntity,
  PolylineEntity,
  RasterImageEntity,
  RectEntity,
  TextEntity,
} from "../model/entities";
import type { Vec2 } from "../core/vec2";
import type { PreviewShape } from "./overlay";

const NO_OFFSET: Vec2 = { x: 0, y: 0 };

/** The text's oriented ink box, from its derived corner points. */
function textBoxCorners(e: TextEntity): Vec2[] {
  return ["bl", "br", "tr", "tl"].map((k) => e.getPoint(k));
}

/**
 * Ghost shapes for `entities`, each translated by `offset` (generators probe
 * their sketch at the origin and place it arithmetically, so they pass one;
 * callers whose entities are already positioned can leave it out).
 */
export function entityPreviews(entities: Entity[], offset: Vec2 = NO_OFFSET): PreviewShape[] {
  const add = (p: Vec2): Vec2 => ({ x: p.x + offset.x, y: p.y + offset.y });
  const shapes: PreviewShape[] = [];
  for (const e of entities) {
    if (e instanceof LineEntity) {
      shapes.push({ kind: "line", a: add(e.a), b: add(e.b) });
    } else if (e instanceof CircleEntity) {
      shapes.push({ kind: "circle", center: add(e.center), radius: e.radius });
    } else if (e instanceof ArcEntity) {
      shapes.push({
        kind: "arc",
        center: add(e.center),
        radius: e.radius,
        startAngle: e.startAngle,
        endAngle: e.endAngle,
      });
    } else if (e instanceof BezierEntity) {
      shapes.push({ kind: "bezier", p0: add(e.p0), p1: add(e.p1), p2: add(e.p2), p3: add(e.p3) });
    } else if (e instanceof RectEntity) {
      // A filleted or chamfered rectangle is still a RectEntity. Previewing it
      // from bounds would square off the very corners the user asked for, so
      // only a plain rectangle takes the cheap path.
      if (e.cornerRadii.some((r) => r > 0)) {
        shapes.push({ kind: "polyline", points: e.outlinePoints().map(add), closed: true });
      } else {
        const b = e.bounds();
        shapes.push({ kind: "rect", p0: add(b.min), p1: add(b.max) });
      }
    } else if (e instanceof PolylineEntity) {
      shapes.push({ kind: "polyline", points: e.outlinePoints().map(add), closed: e.closed });
    } else if (e instanceof PointEntity) {
      shapes.push({ kind: "point", pos: add(e.getPoint("p")) });
    } else if (e instanceof TextEntity) {
      shapes.push({ kind: "polyline", points: textBoxCorners(e).map(add), closed: true });
    } else if (e instanceof RasterImageEntity) {
      shapes.push({ kind: "polyline", points: e.corners().map(add), closed: true });
    }
  }
  return shapes;
}
