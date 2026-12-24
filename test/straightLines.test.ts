/**
 * Lines go straight by themselves, driven through the real snap engine and solver:
 * what is asserted is the drawing that is left, not what a helper returned.
 */

import { describe, expect, it } from "vitest";
import type { Vec2 } from "../src/core/vec2";
import { SnapEngine } from "../src/input/snapping";
import { CADDocument, STOCK_ENTITY_ID } from "../src/model/document";
import { CircleEntity, LineEntity, PolylineEntity, RectEntity } from "../src/model/entities";
import { solve } from "../src/solver/solver";
import { LineTool } from "../src/tools/lineTool";
import { PolylineTool } from "../src/tools/polylineTool";
import { SelectTool } from "../src/tools/selectTool";
import type { Tool, ToolContext, ToolPointerEvent } from "../src/tools/tool";
import { Viewport } from "../src/view/viewport";

type At = [number, number, ("shift" | "ctrl")?];

function board() {
  const doc = new CADDocument({ width: 900, height: 700 }, "mm");
  const view = new Viewport();
  view.scale = 1;
  const snap = new SnapEngine();
  snap.gridEnabled = false;
  let typed: { onCommit(raws: string[]): unknown; onChange?(raws: string[]): void } | null = null;
  const ctx = {
    doc,
    view,
    snap,
    requestRender() {},
    solve: (pins?: Map<string, Vec2>) => solve(doc, pins),
    pushHistory() {},
    openDimEditor() {},
    currentDof: () => 9,
    openTypeToDraw(_pos: Vec2, _fields: unknown, handlers: typeof typed) {
      typed = handlers;
    },
    closeTypeToDraw() {
      typed = null;
    },
    activateTool() {},
    notify() {},
    setHint() {},
  } as unknown as ToolContext;
  const event = ([x, y, held]: At): ToolPointerEvent => {
    const screen = view.worldToScreen({ x, y });
    const hit = snap.resolve(screen, view, doc);
    return {
      world: hit.world,
      worldRaw: { x, y },
      screen,
      snap: hit.snap,
      button: 0,
      shiftKey: held === "shift",
      ctrlKey: held === "ctrl",
      altKey: false,
    } as ToolPointerEvent;
  };
  const move = (tool: Tool, at: At) => tool.onPointerMove?.(event(at), ctx);
  const click = (tool: Tool, at: At) => {
    move(tool, at);
    tool.onPointerDown?.(event(at), ctx);
    tool.onPointerUp?.(event(at), ctx);
  };
  return { doc, ctx, event, move, click, type: (...raws: string[]) => typed?.onCommit(raws) };
}

type Board = ReturnType<typeof board>;
const round = (v: number) => Math.round(v * 1000) / 1000;
const kinds = (doc: CADDocument) => doc.constraints.map((c) => c.type).sort();

function line(b: Board, ...pts: At[]) {
  const tool = new LineTool();
  for (const p of pts) b.click(tool, p);
  const l = b.doc.entities.filter((e): e is LineEntity => e instanceof LineEntity).at(-1)!;
  return [l.a.x, l.a.y, l.b.x, l.b.y].map(round);
}
/** What the preview shows: the marks, and the guides as `x100`. */
function shown(b: Board, tool: Tool, at: At) {
  b.move(tool, at);
  const o = tool.getOverlay!(b.ctx);
  return {
    marks: o.previews.flatMap((p) => (p.kind === "constraint" ? [p.constraint] : [])),
    guides: (o.alignmentGuides ?? []).map((g) => `${g.axis}${round(g.coord)}`).sort(),
  };
}

describe("a line that is nearly straight", () => {
  it("goes straight, says so while it is drawn, and stays so", () => {
    const b = board();
    const tool = new LineTool();
    b.click(tool, [100, 233]);
    expect(shown(b, tool, [300, 237])).toEqual({ marks: ["horizontal"], guides: ["y233"] });
    expect(shown(b, tool, [104, 400])).toEqual({ marks: ["vertical"], guides: ["x100"] });
    b.click(tool, [300, 237]);
    expect(line(b, [500, 233], [496, 400])).toEqual([500, 233, 500, 400]);
    expect(kinds(b.doc)).toEqual(["horizontal", "vertical"]);
  });

  it("is left alone when it slopes more than a few pixels, or with Ctrl", () => {
    const b = board();
    const tool = new LineTool();
    b.click(tool, [100, 233]);
    expect(shown(b, tool, [450, 241]).marks).toEqual([]);
    expect(shown(b, tool, [300, 237, "ctrl"])).toEqual({ marks: [], guides: [] });
    b.click(tool, [300, 237, "ctrl"]);
    expect(b.doc.constraints).toEqual([]);
  });

  it("comes before lining up with another shape that is nearer", () => {
    const b = board();
    b.doc.add(new RectEntity({ x: 600, y: 239 }, { x: 700, y: 500 }));
    expect(line(b, [100, 232], [300, 237])).toEqual([100, 232, 300, 232]);
  });

  it("still lines up with other shapes the other way", () => {
    const b = board();
    b.doc.add(new RectEntity({ x: 300, y: 500 }, { x: 400, y: 600 }));
    expect(line(b, [100, 233], [303, 236])).toEqual([100, 233, 300, 233]);
  });

  it("is marked for a typed length and angle too, and only when it is straight", () => {
    const b = board();
    const tool = new LineTool();
    b.click(tool, [100, 233]);
    b.move(tool, [300, 237]);
    b.type("150", "");
    expect(kinds(b.doc)).toEqual(["horizontal"]);
    b.click(tool, [100, 400]);
    b.type("150", "2");
    expect(kinds(b.doc)).toEqual(["horizontal"]);
  });
});

describe("a line that ends on something", () => {
  const withPart = () => {
    const b = board();
    b.doc.add(new RectEntity({ x: 500, y: 100 }, { x: 700, y: 500 }));
    return b;
  };

  it.each([
    ["by itself", [497, 237]],
    ["with Shift", [497, 237, "shift"]],
    ["with Shift, from further off", [497, 263, "shift"]],
  ] as [string, At][])("is straight and attached to the edge, %s", (_how, end) => {
    const b = withPart();
    const tool = new LineTool();
    b.click(tool, [100, 233]);
    expect(shown(b, tool, end)).toEqual({ marks: ["horizontal"], guides: ["y233"] });
    b.click(tool, end);
    expect(line(b)).toEqual([100, 233, 500, 233]);
    expect(kinds(b.doc)).toEqual(["horizontal", "pointOnLine"]);
  });

  it("ends where a sloping edge and a round rim are, not beside them", () => {
    const b = board();
    b.doc.add(new LineEntity({ x: 450, y: 100 }, { x: 550, y: 400 }));
    b.doc.add(new CircleEntity({ x: 400, y: 550 }, 60));
    const [, y, x2, y2] = line(b, [100, 233], [492, 236]);
    expect([y, y2]).toEqual([233, 233]);
    expect(x2).toBeCloseTo(450 + 133 / 3, 3);
    expect(line(b, [100, 510], [353, 514])[3]).toBe(510);
    expect(kinds(b.doc)).toEqual(["horizontal", "horizontal", "pointOnCircle", "pointOnLine"]);
    const at = b.doc.entities.filter((e) => e instanceof LineEntity).at(-1) as LineEntity;
    expect(Math.hypot(at.b.x - 400, at.b.y - 550)).toBeCloseTo(60, 3);
  });

  it("ends on the edge of the stock", () => {
    const b = board();
    b.doc.stockRect = { x: 0, y: 0, width: 600, height: 500 };
    expect(line(b, [100, 233], [598, 237])).toEqual([100, 233, 600, 233]);
    expect(b.doc.constraints.find((c) => c.type === "pointOnLine")?.entities[0]).toContain(
      STOCK_ENTITY_ID,
    );
  });

  it("goes to a corner exactly, and shows no guide that it isn't on", () => {
    const b = withPart();
    const tool = new LineTool();
    b.click(tool, [100, 104, "ctrl"]);
    // Nearer to the pointer than the corner is, but not where the line ends.
    b.doc.add(new RectEntity({ x: 250, y: 102 }, { x: 260, y: 50 }));
    expect(shown(b, tool, [499, 102])).toEqual({ marks: [], guides: ["x500"] });
    b.click(tool, [499, 102]);
    expect(line(b)).toEqual([100, 104, 500, 100]);
    expect(kinds(b.doc)).toEqual(["coincident"]);
  });

  it("with Ctrl, is on the edge at the height it was drawn", () => {
    expect(line(withPart(), [100, 233], [497, 237, "ctrl"])).toEqual([100, 233, 500, 237]);
  });

  it("with Shift, is not attached to an edge it doesn't reach", () => {
    const b = withPart();
    expect(line(b, [100, 80], [497, 130, "shift"])).toEqual([100, 80, 500, 80]);
    expect(kinds(b.doc)).toEqual(["horizontal"]);
  });
});

describe("the Polyline tool", () => {
  it("does the same for every segment, and marks the one being drawn", () => {
    const b = board();
    b.doc.add(new RectEntity({ x: 500, y: 100 }, { x: 700, y: 500 }));
    const tool = new PolylineTool();
    b.click(tool, [100, 300]);
    expect(shown(b, tool, [103, 420]).marks).toEqual(["vertical"]);
    b.click(tool, [103, 420]);
    expect(shown(b, tool, [498, 424]).marks).toEqual(["horizontal"]);
    b.click(tool, [498, 424]);
    tool.onKeyDown?.({ key: "Enter" } as KeyboardEvent, b.ctx);
    const p = b.doc.entities.find((e) => e instanceof PolylineEntity) as PolylineEntity;
    expect(p.points.map((q) => [q.x, q.y].map(round))).toEqual([
      [100, 300],
      [100, 420],
      [500, 420],
    ]);
    expect(kinds(b.doc)).toEqual(["horizontal", "pointOnLine", "vertical"]);
  });

  it("closes on the first corner even when the last side is a little off", () => {
    const b = board();
    const tool = new PolylineTool();
    for (const p of [[100, 100], [300, 100], [300, 220], [100, 105, "ctrl"]] as At[])
      b.click(tool, p);
    const p = b.doc.entities.find((e) => e instanceof PolylineEntity) as PolylineEntity;
    expect([p.closed, p.points.length]).toEqual([true, 3]);
    const again = new PolylineTool();
    for (const q of [[400, 100], [600, 105, "ctrl"], [406, 104]] as At[]) b.click(again, q);
    expect(b.doc.entities.filter((e) => e instanceof PolylineEntity && e.closed).length).toBe(2);
  });

  it("closes near the first corner, whatever the grid or a corner under it says", () => {
    const b = board();
    const closed = () => b.doc.entities.filter((e) => e instanceof PolylineEntity && e.closed).length;
    const tool = new PolylineTool();
    for (const q of [[109, 100], [300, 100], [300, 220]] as At[]) b.click(tool, q);
    b.ctx.snap.gridEnabled = true;
    b.click(tool, [112, 100]);
    b.ctx.snap.gridEnabled = false;
    expect(closed()).toBe(1);
    b.doc.add(new RectEntity({ x: 500, y: 300 }, { x: 600, y: 400 }));
    const other = new PolylineTool();
    for (const q of [[500, 300], [400, 300], [400, 200], [491, 298]] as At[]) b.click(other, q);
    expect(closed()).toBe(2);
  });
});

it("dragging a line's end onto a corner shows no guide beside it", () => {
  const b = board();
  b.doc.add(new RectEntity({ x: 500, y: 100 }, { x: 700, y: 500 }));
  b.doc.add(new RectEntity({ x: 250, y: 102 }, { x: 260, y: 50 }));
  const l = b.doc.add(new LineEntity({ x: 100, y: 150 }, { x: 300, y: 250 }));
  l.selected = true;
  const tool = new SelectTool();
  b.move(tool, [300, 250]);
  tool.onPointerDown(b.event([300, 250]), b.ctx);
  b.move(tool, [400, 180]);
  expect(shown(b, tool, [499, 102]).guides).toEqual(["x500"]);
});

it("an outline just drawn can be reshaped by its corner", () => {
  const b = board();
  const draw = new PolylineTool();
  for (const p of [[100, 100], [302, 103], [299, 222], [103, 218], [100, 100]] as At[])
    b.click(draw, p);
  const p = b.doc.entities.find((e) => e instanceof PolylineEntity) as PolylineEntity;
  const tool = new SelectTool();
  b.move(tool, [302, 222]);
  tool.onPointerDown(b.event([302, 222]), b.ctx);
  for (const to of [[320, 240], [340, 260], [350, 270]] as At[]) b.move(tool, to);
  tool.onPointerUp(b.event([350, 270]), b.ctx);
  expect(p.closed && b.doc.entities.length).toBeTruthy();
  const now = b.doc.entities.find((e) => e instanceof PolylineEntity) as PolylineEntity;
  expect(now.points.map((q) => [q.x, q.y].map(round))).toEqual([
    [100, 100],
    [350, 100],
    [350, 270],
    [100, 270],
  ]);
});
