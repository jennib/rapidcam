/**
 * The dimension placement ghost must match the dimension it is previewing.
 *
 * `dimensionLayout` takes `pxPerMm` because fitting is a screen-space question:
 * without it the label sits centred on the shaft rather than being pushed
 * outside when it will not fit, the arrows point inward rather than flipping
 * out, and the witness lines lose their gap and overshoot. The renderer passes
 * the viewport scale; the tool's preview did not, so on a short dimension in a
 * zoomed-out view the ghost showed a centred label and the committed dimension
 * put it 18mm away with the arrows reversed.
 *
 * The scale here is deliberately NOT 1. At 1 the fallbacks and the real layout
 * agree closely enough to hide the whole defect.
 */
import { describe, expect, it } from "vitest";
import { CADDocument } from "../src/model/document";
import { LineEntity } from "../src/model/entities";
import { DimensionTool } from "../src/tools/dimensionTool";
import { SnapEngine } from "../src/input/snapping";
import type { ToolContext, ToolPointerEvent } from "../src/tools/tool";
import type { Vec2 } from "../src/core/vec2";

const SCALE = 2; // px per mm — zoomed out, where a short dimension cannot fit its label

function makeCtx(doc: CADDocument): ToolContext {
  return {
    doc,
    view: { scale: SCALE, toWorldLen: (px: number) => px / SCALE } as ToolContext["view"],
    requestRender() {},
    solve() {},
    pushHistory() {},
    openDimEditor() {},
    currentDof: () => 5,
    openTypeToDraw() {},
    activateTool() {},
    closeTypeToDraw() {},
    notify() {},
    setHint() {},
    snap: new SnapEngine(),
  };
}
const event = (pos: Vec2): ToolPointerEvent => ({
  world: pos,
  worldRaw: pos,
  screen: pos,
  snap: null,
  button: 0,
  shiftKey: false,
  ctrlKey: false,
  altKey: false,
});
describe("the dimension placement ghost", () => {
  it("is laid out at the viewport scale, like the dimension it becomes", () => {
    const doc = new CADDocument({ width: 500, height: 500 });
    const line = doc.add(new LineEntity({ x: 0, y: 0 }, { x: 3, y: 0 })); // short
    const tool = new DimensionTool();
    const ctx = makeCtx(doc);

    tool.onPointerDown(event({ x: 0, y: 0 }), ctx);
    tool.onPointerDown(event({ x: 3, y: 0 }), ctx);
    tool.onPointerMove(event({ x: 1.5, y: 10 }), ctx);

    // The label is the tell. On a 3mm dimension at 2 px/mm the text does not fit
    // between the arrows, so a scale-aware layout pushes it OUTSIDE the shaft;
    // the no-scale fallback returns the shaft's centre and knows nothing about
    // fitting. Comparing against a rebuilt layout is no good here — the tool has
    // not committed the dimension yet, so there is nothing to rebuild from, and
    // a test written that way passes with the bug back in (it did).
    const text = tool.getOverlay().previews.find((p) => p.kind === "text") as
      | { pos: Vec2 }
      | undefined;
    expect(text, "the placement ghost draws no label").toBeDefined();

    const shaftMidX = 1.5; // the 0..3 dimension's centre
    expect(Math.abs(text!.pos.x - shaftMidX)).toBeGreaterThan(5);

    void line;
  });
});
