import { expect, test } from "vitest";
import { CADDocument } from "../src/model/document";
import { CircleEntity, LineEntity, RectEntity } from "../src/model/entities";
import { SnapEngine } from "../src/input/snapping";
import { SelectTool, computeTransformBox } from "../src/tools/selectTool";
import type { ToolContext, ToolPointerEvent } from "../src/tools/tool";
import { Viewport } from "../src/view/viewport";

/**
 * A DOF point beats a transform handle when they coincide.
 *
 * They coincide constantly: the transform box's scale handles sit on the
 * selection's bounding-box corners, and for a single selected line the bbox
 * corners ARE its endpoints — 0.0px apart. Handles used to win, so pressing a
 * line endpoint started a SCALE drag and dragging that endpoint was impossible
 * unless something else was selected to push the bbox off it.
 *
 * Points win because this is a parametric constraint sketcher: AutoCAD grips and
 * Fusion/SolidWorks/Onshape sketch mode all drag the point and make scaling an
 * explicit command, which RapidCAM already has as ScaleTool.
 */

function ctxFor(doc: CADDocument, hist = { n: 0 }) {
  return {
    doc,
    view: new Viewport(),
    requestRender() {},
    solve() {},
    pushHistory() {
      hist.n++;
    },
    openDimEditor() {},
    currentDof: () => 8,
    openTypeToDraw() {},
    activateTool() {},
    closeTypeToDraw() {},
    notify() {},
    setHint() {},
    snap: new SnapEngine(),
  } as unknown as ToolContext;
}

type P = { x: number; y: number };

function evt(ctx: ToolContext, world: P, shiftKey = false): ToolPointerEvent {
  return {
    world,
    worldRaw: world,
    screen: (ctx.view as Viewport).worldToScreen(world),
    snap: null,
    button: 0,
    shiftKey,
    ctrlKey: false,
    altKey: false,
  };
}

const modeOf = (tool: SelectTool) => (tool as unknown as { mode: string }).mode;

function press(tool: SelectTool, ctx: ToolContext, world: P, shiftKey = false) {
  tool.onPointerDown(evt(ctx, world, shiftKey), ctx);
  return modeOf(tool);
}

/** Press, then move well past DRAG_THRESHOLD_PX (4px; 5mm is ~19px here). */
function drag(tool: SelectTool, ctx: ToolContext, world: P, shiftKey = false) {
  press(tool, ctx, world, shiftKey);
  tool.onPointerMove(evt(ctx, { x: world.x + 5, y: world.y + 5 }, shiftKey), ctx);
  return modeOf(tool);
}

/** Press and release in the same spot — a click, with no drag. */
function click(tool: SelectTool, ctx: ToolContext, world: P, shiftKey = false) {
  const e = evt(ctx, world, shiftKey);
  tool.onPointerDown(e, ctx);
  tool.onPointerUp(e, ctx);
}

const selectedIds = (doc: CADDocument) => doc.entities.filter((x) => x.selected).map((x) => x.id);

test("the conflict is real: a selected line's endpoint IS a scale handle", () => {
  const doc = new CADDocument({ width: 200, height: 200 }, "mm");
  const l = doc.add(new LineEntity({ x: 10, y: 10 }, { x: 50, y: 40 })) as LineEntity;
  l.selected = true;
  const view = new Viewport();
  const box = computeTransformBox(doc, view)!;
  const ep = view.worldToScreen(l.getPoint("b"));
  const nearest = Math.min(
    ...box.handles.map((h) => {
      const hs = view.worldToScreen(h.pos);
      return Math.hypot(ep.x - hs.x, ep.y - hs.y);
    }),
  );
  // If this ever stops being ~0 the precedence question has gone away.
  expect(nearest).toBeLessThan(0.001);
});

test("pressing a line endpoint drags the point, not the scale handle", () => {
  const doc = new CADDocument({ width: 200, height: 200 }, "mm");
  const l = doc.add(new LineEntity({ x: 10, y: 10 }, { x: 50, y: 40 })) as LineEntity;
  l.selected = true;
  expect(press(new SelectTool(), ctxFor(doc), { x: 50, y: 40 })).toBe("maybeDragPoint");
});

test("a rect corner drags the point too — that IS how a parametric rect resizes", () => {
  const doc = new CADDocument({ width: 200, height: 200 }, "mm");
  const r = doc.add(new RectEntity({ x: 10, y: 10 }, { x: 60, y: 40 })) as RectEntity;
  r.selected = true;
  // RectEntity exposes bl/tr, so those two corners become point drags.
  expect(press(new SelectTool(), ctxFor(doc), { x: 60, y: 40 })).toBe("maybeDragPoint");
});

test("a handle with no DOF point under it still scales", () => {
  const doc = new CADDocument({ width: 200, height: 200 }, "mm");
  const r = doc.add(new RectEntity({ x: 10, y: 10 }, { x: 60, y: 40 })) as RectEntity;
  r.selected = true;
  // `br` is a bbox corner but NOT one of RectEntity's dofPoints (bl/tr only),
  // so nothing shadows the handle there. This is the positive control: without
  // it, "point wins" could be hiding a transform box that never works at all.
  //
  // A press only ARMS the handle now — it is a transform once it is a drag —
  // so the control has to drag, which is the stronger claim anyway.
  expect(press(new SelectTool(), ctxFor(doc), { x: 60, y: 10 })).toBe("maybeDragTransform");
  expect(drag(new SelectTool(), ctxFor(doc), { x: 60, y: 10 })).toBe("dragScale");
});

test("the rotate handle sits off the box and is never shadowed", () => {
  const doc = new CADDocument({ width: 200, height: 200 }, "mm");
  const l = doc.add(new LineEntity({ x: 10, y: 10 }, { x: 50, y: 40 })) as LineEntity;
  l.selected = true;
  const view = new Viewport();
  const rot = computeTransformBox(doc, view)!.handles.find((h) => h.type === "rotate")!;
  expect(press(new SelectTool(), ctxFor(doc), rot.pos)).toBe("maybeDragTransform");
  expect(drag(new SelectTool(), ctxFor(doc), rot.pos)).toBe("dragRotate");
});

/**
 * The other half of the precedence question, and the one that was wrong: a
 * handle used to claim the press outright, so anything UNDER it was unpickable
 * and the dead press still cost an undo step.
 *
 * Found by driving the app: shift-clicking the four corner holes of a bolt
 * pattern selected three. With three selected, the bounding box's fourth corner
 * handle lands on the fourth hole and ate the click — and, because the failure
 * depends on where the already-selected set puts its handles, clicking the same
 * four holes in the reverse order worked. `nesw-resize` under the cursor over a
 * hole was the tell.
 */

/**
 * The bolt pattern itself: four holes on a square, three of them selected. The
 * bounding box of those three puts its `ne` scale handle at (22,22) — 0.83mm
 * off the fourth hole's edge, ~2.5px, well inside the 10px pick band.
 *
 * Deliberately NOT a rect with something on its corner: a rect's own outline
 * runs through its bbox corner at distance 0, so the rect would legitimately
 * win the pick and the test would prove nothing about the handle.
 */
function boltPattern() {
  const doc = new CADDocument({ width: 200, height: 200 }, "mm");
  const holes = (
    [
      [0, 0],
      [20, 0],
      [0, 20],
      [20, 20],
    ] as const
  ).map(([x, y]) => doc.add(new CircleEntity({ x, y }, 2)) as CircleEntity);
  for (const h of holes.slice(0, 3)) h.selected = true;
  return { doc, holes, handle: { x: 22, y: 22 } };
}

test("the conflict is real: the fourth hole sits under the ne scale handle", () => {
  const { doc, holes, handle } = boltPattern();
  const box = computeTransformBox(doc, new Viewport())!;
  const ne = box.handles.find((h) => h.id === "ne")!;
  expect(ne.pos).toEqual(handle);
  // ...and the hole is the nearest thing to it, so a pick there must find it.
  expect(holes[3].distanceTo(handle) * new Viewport().scale).toBeLessThan(10);
});

test("clicking a handle picks what is under it", () => {
  const { doc, holes, handle } = boltPattern();
  click(new SelectTool(), ctxFor(doc), handle);
  expect(selectedIds(doc)).toEqual([holes[3].id]);
});

test("shift-clicking a handle ADDS what is under it — the bolt-pattern case", () => {
  // Shift-clicking four corner holes used to select three: whichever click
  // landed nearest a handle of the already-selected set did nothing at all.
  const { doc, holes, handle } = boltPattern();
  click(new SelectTool(), ctxFor(doc), handle, true);
  expect(selectedIds(doc).sort()).toEqual(holes.map((h) => h.id).sort());
});

test("a click on a handle costs no undo step, and a drag still costs one", () => {
  // pushHistory does not dedupe, so a press that changed nothing used to leave
  // an entry behind: three dead clicks meant three Ctrl+Z that did nothing.
  const clickHist = { n: 0 };
  const first = boltPattern();
  const tool = new SelectTool();
  const ctx = ctxFor(first.doc, clickHist);
  click(tool, ctx, first.handle);
  click(tool, ctx, first.handle);
  click(tool, ctx, first.handle);
  expect(clickHist.n).toBe(0);

  const dragHist = { n: 0 };
  const second = boltPattern();
  expect(drag(new SelectTool(), ctxFor(second.doc, dragHist), second.handle)).toBe("dragScale");
  expect(dragHist.n).toBe(1);
});
