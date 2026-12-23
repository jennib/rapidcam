/**
 * Trimming away the corner a tangent was held at.
 *
 * A slot's caps are held tangent at the corners they share with the sides
 * (model/constraints.ts). Trim one of those corners off and the side no longer
 * reaches the cap, so the constraint has to go back to ordinary tangency: read
 * at a corner that is gone, it would hold a direction and nothing else.
 */
import { expect, it } from "vitest";
import { constraintResiduals, makeConstraint } from "../src/model/constraints";
import { CADDocument, docGeo } from "../src/model/document";
import { ArcEntity, LineEntity } from "../src/model/entities";
import type { ToolContext, ToolPointerEvent } from "../src/tools/tool";
import { TrimTool } from "../src/tools/trimTool";
import { Viewport } from "../src/view/viewport";

function trimAt(doc: CADDocument, at: { x: number; y: number }): void {
  const ctx = {
    doc,
    view: new Viewport(),
    requestRender() {},
    pushHistory() {},
    solve() {},
    notify() {},
    setHint() {},
  } as unknown as ToolContext;
  const e = { button: 0, world: at, worldRaw: at, snap: null } as unknown as ToolPointerEvent;
  const tool = new TrimTool();
  tool.onPointerMove(e, ctx);
  tool.onPointerDown(e, ctx);
}

it("the side stays tangent to the cap's circle, with no corner named", () => {
  const doc = new CADDocument({ width: 200, height: 200 }, "mm");
  const side = doc.add(new LineEntity({ x: 50, y: 53 }, { x: 100, y: 53 })) as LineEntity;
  const cap = doc.add(new ArcEntity({ x: 50, y: 50 }, 3, Math.PI / 2, -Math.PI / 2)) as ArcEntity;
  doc.add(new LineEntity({ x: 60, y: 40 }, { x: 60, y: 70 }));
  const points = [
    { entityId: side.id, key: "a" },
    { entityId: cap.id, key: "start" },
  ];
  doc.addConstraint(makeConstraint("coincident", { points }));
  doc.addConstraint(makeConstraint("tangent", { entities: [side.id, cap.id], points }));
  trimAt(doc, { x: 55, y: 53 });
  expect(side.a.x).toBeCloseTo(60, 6); // control: the corner really was trimmed off
  expect(doc.constraints.map((c) => [c.type, c.points.length])).toEqual([["tangent", 0]]);
  // Ordinary tangency: lifting the side off the circle breaks it by that much.
  side.translate({ x: 0, y: 1 });
  expect(constraintResiduals(doc.constraints[0], docGeo(doc))[0]).toBeCloseTo(1, 6);
});
