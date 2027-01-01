/**
 * A dimension's two grips, and the rule that each drags only itself.
 *
 * The reported bug: "when I move a dimension label, the dimension line is also
 * moving." Both placement mechanisms ran on the one drag — `dragDimensionTo`
 * (which sets the shaft's perpendicular standoff) AND an accumulated
 * `textOffset` — because the free-label-drag feature was appended to the
 * existing reposition rather than replacing it. A 10mm drag therefore moved the
 * dimension line 10mm and the label 20mm: the label outran the cursor at twice
 * its speed and trailed a leader back to the shaft it had just left.
 *
 * The split is by WHAT YOU GRABBED, the way AutoCAD gives the dimension line
 * and the text separate grips: drag the label and only the text moves, leaving
 * the line put and a leader between them; drag the dimension line and the whole
 * annotation moves, the label keeping whatever offset it already had within it.
 */
import { describe, it, expect } from "vitest";
import { CADDocument, docGeo } from "../src/model/document";
import { LineEntity } from "../src/model/entities";
import { dimensionLayout, makeDimension } from "../src/model/dimensions";
import { pickConstraintAt, SelectTool } from "../src/tools/selectTool";
import { makeConstraint } from "../src/model/constraints";
import type { ToolContext, ToolPointerEvent } from "../src/tools/tool";
import { SnapEngine } from "../src/input/snapping";
import { solve } from "../src/solver/solver";
import type { Vec2 } from "../src/core/vec2";

const SCALE = 10;
const toScreen = (p: Vec2) => ({ x: p.x * SCALE, y: -p.y * SCALE });

function makeCtx(doc: CADDocument, history: { pushes: number } = { pushes: 0 }): ToolContext {
  const snap = new SnapEngine();
  snap.gridEnabled = false;
  snap.objectSnapEnabled = false; // keep deltas exactly what the drag asked
  return {
    doc,
    view: {
      scale: SCALE,
      worldToScreen: toScreen,
      toWorldLen: (px: number) => px / SCALE,
    } as unknown as ToolContext["view"],
    requestRender() {},
    solve(pins: Parameters<typeof solve>[1]) {
      solve(doc, pins);
    },
    pushHistory() {
      history.pushes++;
    },
    openDimEditor() {},
    currentDof: () => 4,
    openTypeToDraw() {},
    activateTool() {},
    closeTypeToDraw() {},
    notify() {},
    setHint() {},
    snap,
  } as unknown as ToolContext;
}

function ev(world: Vec2): ToolPointerEvent {
  return {
    world,
    worldRaw: world,
    screen: toScreen(world),
    snap: null,
    button: 0,
    shiftKey: false,
    ctrlKey: false,
    altKey: false,
  } as ToolPointerEvent;
}

/** A 100mm line with a horizontal dimension standing 20mm off it. */
function setup() {
  const doc = new CADDocument({ width: 200, height: 200 });
  const line = new LineEntity({ x: 0, y: 0 }, { x: 100, y: 0 });
  doc.entities.push(line);
  const dim = makeDimension("horizontal", {
    points: [
      { entityId: line.id, key: "a" },
      { entityId: line.id, key: "b" },
    ],
    value: 100,
    offset: 20,
  });
  doc.dimensions.push(dim);
  const history = { pushes: 0 };
  return { doc, dim, line, ctx: makeCtx(doc, history), history };
}

const labelPos = (doc: CADDocument, dim: ReturnType<typeof makeDimension>) =>
  dimensionLayout(dim, docGeo(doc), "mm", SCALE)!.textPos;

const layout = (doc: CADDocument, dim: ReturnType<typeof makeDimension>) =>
  dimensionLayout(dim, docGeo(doc), "mm", SCALE)!;

/** Press at `from` and drag `dy` mm upward, in `steps` moves. */
function dragFrom(tool: SelectTool, ctx: ToolContext, from: Vec2, dy: number, steps = 5) {
  tool.onPointerDown(ev(from), ctx);
  for (let i = 1; i <= steps; i++) {
    tool.onPointerMove(ev({ x: from.x, y: from.y + (dy * i) / steps }), ctx);
  }
  tool.onPointerUp(ev({ x: from.x, y: from.y + dy }), ctx);
  return from;
}

describe("annotation selection", () => {
  it("Ctrl-picking a line endpoint releases the previous dimension", () => {
    const { doc, dim, line, ctx } = setup();
    doc.selectDimension(dim.id);
    new SelectTool().onPointerDown({ ...ev(line.b), ctrlKey: true }, ctx);
    expect(doc.selectedPoints).toEqual([{ entityId: line.id, key: "b" }]);
    expect(doc.selectedDimensionId).toBeNull();
  });

  it("Ctrl-picking ignores hidden entities and locked layers", () => {
    const { doc, line, ctx } = setup();
    line.translate({ x: 0, y: 30 }); // Keep the endpoint clear of the stock's bottom midpoint.
    const tool = new SelectTool();
    const pick = () => tool.onPointerDown({ ...ev(line.b), ctrlKey: true }, ctx);
    line.visible = false;
    pick();
    expect(doc.selectedPoints).toEqual([]);
    line.visible = true;
    doc.layerFor(line).locked = true;
    pick();
    expect(doc.selectedPoints).toEqual([]);
    doc.layerFor(line).locked = false;
    line.locked = true; // A locked individual shape is still a valid reference.
    pick();
    expect(doc.selectedPoints).toEqual([{ entityId: line.id, key: "b" }]);
  });

  it("a label click replaces a previously selected constraint", () => {
    const { doc, dim, line, ctx } = setup();
    const c = doc.addConstraint(makeConstraint("horizontal", { entities: [line.id] }));
    doc.selectConstraint(c.id);
    new SelectTool().onPointerDown(ev(labelPos(doc, dim)), ctx);
    expect(doc.selectedDimensionId).toBe(dim.id);
    expect(doc.selectedConstraintId).toBeNull();
  });

  it("a badge click replaces a previously selected dimension", () => {
    const { doc, dim, line, ctx } = setup();
    const c = doc.addConstraint(makeConstraint("horizontal", { entities: [line.id] }));
    doc.selectDimension(dim.id);
    new SelectTool().onPointerDown(ev({ x: 51, y: 1 }), ctx);
    expect(doc.selectedConstraintId).toBe(c.id);
    expect(doc.selectedDimensionId).toBeNull();
  });

  it.each(["formula", "layer", "entity", "view"])(
    "cannot grab a dimension hidden by %s",
    (source) => {
      const { doc, dim, line, ctx } = setup();
      const pos = labelPos(doc, dim);
      if (source === "formula") dim.hidden = true;
      if (source === "entity") line.visible = false;
      if (source === "layer") doc.layers[0].visible = false;
      if (source === "view") Object.assign(ctx, { dimensionsVisible: () => false });
      new SelectTool().onPointerDown(ev(pos), ctx);
      expect(doc.selectedDimensionId).toBeNull();
      if (source !== "view") expect(doc.dimensionAt(pos, 1, SCALE)).toBeNull();
    },
  );

  it("a hidden shape cannot displace another shape's constraint badge", () => {
    const { doc, ctx, line: hidden } = setup();
    hidden.visible = false;
    const visible = doc.add(new LineEntity({ x: 0, y: 0 }, { x: 100, y: 0 }));
    doc.addConstraint(makeConstraint("horizontal", { entities: [hidden.id] }));
    const c = doc.addConstraint(makeConstraint("horizontal", { entities: [visible.id] }));
    expect(pickConstraintAt(doc, ctx.view, toScreen({ x: 51, y: 1 }))?.id).toBe(c.id);
  });
});

describe("a dimension's two grips", () => {
  it("dragging the LABEL moves the label and leaves the dimension line put", () => {
    const { doc, dim, ctx } = setup();
    const start = dragFrom(new SelectTool(), ctx, labelPos(doc, dim), 10);

    expect(dim.offset).toBeCloseTo(20, 6); // the shaft did not move
    expect(dim.textOffset?.y).toBeCloseTo(10, 6); // the label did
    // ...and it moved exactly as far as the cursor, not twice as far.
    expect(labelPos(doc, dim).y - start.y).toBeCloseTo(10, 6);
  });

  it("dragging the label draws a leader from the dimension line out to it", () => {
    const { doc, dim, ctx } = setup();
    const before = layout(doc, dim).segments.length;
    dragFrom(new SelectTool(), ctx, labelPos(doc, dim), 10);
    const after = layout(doc, dim).segments;

    expect(after.length).toBe(before + 1);
    // The leader stands at the label (mid-span, x = 50) and bridges shaft to
    // text — not to be confused with the witness lines, which stand at the
    // measured points (x = 0 and x = 100) and run up from the geometry.
    const leader = after.find(([a, b]) => Math.abs(a.x - 50) < 1e-6 && Math.abs(b.x - 50) < 1e-6)!;
    expect(leader).toBeDefined();
    expect(leader[0].y).toBeCloseTo(20, 6); // starts on the dimension line
    expect(leader[1].y).toBeCloseTo(30, 6); // ends at the dragged label
  });

  it("dragging the dimension LINE moves the whole dimension", () => {
    const { doc, dim, ctx } = setup();
    // Grab the shaft well clear of the label, which sits mid-span at x = 50.
    dragFrom(new SelectTool(), ctx, { x: 20, y: 20 }, 10);

    expect(dim.offset).toBeCloseTo(30, 6); // the shaft followed the cursor
    expect(dim.textOffset).toBeUndefined(); // and the text did not move alone
    expect(labelPos(doc, dim).y).toBeCloseTo(30, 6); // it rode along on the shaft
  });

  it("selecting a dimension does not cost an undo step; dragging one does", () => {
    const { doc, dim, ctx, history } = setup();
    const tool = new SelectTool();

    // A bare click on either grip selects and nothing more.
    tool.onPointerDown(ev(labelPos(doc, dim)), ctx);
    tool.onPointerUp(ev(labelPos(doc, dim)), ctx);
    tool.onPointerDown(ev({ x: 20, y: 20 }), ctx);
    tool.onPointerUp(ev({ x: 20, y: 20 }), ctx);
    expect(doc.selectedDimensionId).toBe(dim.id); // positive control: it DID select
    expect(history.pushes).toBe(0);

    // A real drag is undoable.
    dragFrom(new SelectTool(), ctx, labelPos(doc, dim), 10);
    expect(history.pushes).toBe(1);
  });

  it("dragging the dimension line keeps a label the user had already moved aside", () => {
    const { doc, dim, ctx } = setup();
    dragFrom(new SelectTool(), ctx, labelPos(doc, dim), 10); // park the label
    expect(dim.textOffset?.y).toBeCloseTo(10, 6);

    dragFrom(new SelectTool(), ctx, { x: 20, y: 20 }, 10); // now move the dimension

    expect(dim.offset).toBeCloseTo(30, 6);
    // The text offset is a position WITHIN the dimension, so it survives the
    // move rather than snapping back to centre.
    expect(dim.textOffset?.y).toBeCloseTo(10, 6);
    expect(labelPos(doc, dim).y).toBeCloseTo(40, 6);
  });
});
