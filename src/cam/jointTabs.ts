/**
 * The finger-jointed edges of a part, for tab placement (`placeTabRegions` in
 * cam/tabs.ts). Read from the shape's `edgeJoints`, which the document's joint
 * sync writes from `doc.fingerJoints`; empty for every unjointed shape, which
 * keeps its tabs exactly where they always were.
 *
 * The program (cam/gcode.ts) and the 3-D preview (cam/stockRasterizer.ts) both
 * call this, for the same reason they both call `placeTabRegions`.
 */
import { type Entity, PolylineEntity, RECT_EDGE_KEYS, RectEntity } from "../model/entities";
import type { EdgeJointSpec } from "../model/fingerJoint";
import type { TabKeepOut } from "./tabs";

/** How far the comb reaches either side of the drawn edge: the deeper of its two sides. */
const reachOf = (spec: EdgeJointSpec): number => Math.max(spec.settings.depthA, spec.settings.depthB);

export function jointKeepOut(ent: Entity | undefined): TabKeepOut[] {
  if (ent instanceof RectEntity) {
    if (ent.edgeJoints.size === 0) return [];
    const c = ent.corners();
    const out: TabKeepOut[] = [];
    for (let i = 0; i < 4; i++) {
      const spec = ent.edgeJoints.get(RECT_EDGE_KEYS[i]);
      if (spec) out.push({ a: c[i], b: c[(i + 1) % 4], reach: reachOf(spec) });
    }
    return out;
  }
  if (ent instanceof PolylineEntity) {
    if (!ent.closed || ent.edgeJoints.size === 0) return [];
    const n = ent.points.length;
    const out: TabKeepOut[] = [];
    for (let i = 0; i < n; i++) {
      const spec = ent.edgeJoints.get(`mid_${ent.vertexIds[i]}`);
      if (spec) out.push({ a: ent.points[i], b: ent.points[(i + 1) % n], reach: reachOf(spec) });
    }
    return out;
  }
  return [];
}
