import { describe, it, expect } from "vitest";
import {
  extractAlignmentTargets,
  findAlignmentGuidesForMove,
  findAlignmentGuidesForScale,
  findAlignmentGuidesForPoint,
} from "../src/core/alignmentGuides";
import { CADDocument } from "../src/model/document";
import { RectEntity, LineEntity } from "../src/model/entities";
import { Viewport } from "../src/view/viewport";
import { SelectTool } from "../src/tools/selectTool";
import { ScaleTool } from "../src/tools/scaleTool";
import { SnapEngine } from "../src/input/snapping";
import type { ToolContext, ToolPointerEvent } from "../src/tools/tool";

function createMockContext(doc: CADDocument, view = new Viewport()): ToolContext {
  return {
    doc,
    view,
    requestRender() {},
    solve() {},
    pushHistory() {},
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

function pointerEvt(
  view: Viewport,
  pos: { x: number; y: number },
  modifiers: { shiftKey?: boolean; ctrlKey?: boolean; altKey?: boolean } = {},
): ToolPointerEvent {
  return {
    world: pos,
    worldRaw: pos,
    screen: view.worldToScreen(pos),
    snap: null,
    button: 0,
    shiftKey: modifiers.shiftKey ?? false,
    ctrlKey: modifiers.ctrlKey ?? false,
    altKey: modifiers.altKey ?? false,
  };
}

describe("Alignment Guides and Snapping", () => {
  function setup() {
    const view = new Viewport();
    view.scale = 10; // 10 px/mm -> 8 px tolerance = 0.8 mm
    const doc = new CADDocument({ width: 200, height: 200 });
    // Target rectangle at [100, 100] to [150, 150]
    // X lines: 100 (left), 125 (center), 150 (right)
    // Y lines: 100 (bottom), 125 (center), 150 (top)
    const target = doc.add(new RectEntity({ x: 100, y: 100 }, { x: 150, y: 150 }));
    // Moving rectangle initially at [10, 10] to [30, 30] (width 20, height 20)
    const moving = doc.add(new RectEntity({ x: 10, y: 10 }, { x: 30, y: 30 }));
    return { view, doc, target, moving };
  }

  describe("extractAlignmentTargets", () => {
    it("extracts targets from unselected entities, stock bounds, and origin", () => {
      const { doc, moving } = setup();
      doc.stockRect = { x: -10, y: -10, width: 220, height: 220 };
      const exclude = new Set([moving.id]);
      const targets = extractAlignmentTargets(doc, exclude);

      expect(targets.some((t) => t.kind === "entity")).toBe(true);
      expect(targets.some((t) => t.kind === "stock")).toBe(true);
      expect(targets.some((t) => t.kind === "origin")).toBe(true);

      const entTarget = targets.find((t) => t.kind === "entity")!;
      expect(entTarget.xLines).toEqual([100, 125, 150]);
      expect(entTarget.yLines).toEqual([100, 125, 150]);
    });

    it("excludes entities in the exclude set", () => {
      const { doc, target, moving } = setup();
      const exclude = new Set([target.id, moving.id]);
      const targets = extractAlignmentTargets(doc, exclude);
      expect(targets.some((t) => t.kind === "entity")).toBe(false);
    });
  });

  describe("findAlignmentGuidesForMove", () => {
    it("snaps moving object left edge to target left edge within tolerance", () => {
      const { view, doc, moving } = setup();
      const targets = extractAlignmentTargets(doc, new Set([moving.id]));
      const origBounds = moving.bounds();

      const rawDelta = { x: 89.95, y: 0 };
      const res = findAlignmentGuidesForMove(origBounds, rawDelta, targets, view, 8);

      expect(res.delta.x).toBeCloseTo(90); // 10 + 90 = 100
      expect(res.delta.y).toBeCloseTo(0);
      expect(res.guides.length).toBeGreaterThan(0);

      const xGuide = res.guides.find((g) => g.axis === "x");
      expect(xGuide).toBeDefined();
      expect(xGuide!.coord).toBeCloseTo(100);
      expect(xGuide!.from).toBeLessThanOrEqual(10);
      expect(xGuide!.to).toBeGreaterThanOrEqual(150);
    });

    it("snaps moving object center to target center on both axes", () => {
      const { view, doc, moving } = setup();
      const targets = extractAlignmentTargets(doc, new Set([moving.id]));
      const origBounds = moving.bounds();

      const rawDelta = { x: 104.9, y: 105.1 };
      const res = findAlignmentGuidesForMove(origBounds, rawDelta, targets, view, 8);

      expect(res.delta.x).toBeCloseTo(105);
      expect(res.delta.y).toBeCloseTo(105);

      const xGuide = res.guides.find((g) => g.axis === "x");
      const yGuide = res.guides.find((g) => g.axis === "y");
      expect(xGuide).toBeDefined();
      expect(xGuide!.coord).toBeCloseTo(125);
      expect(yGuide).toBeDefined();
      expect(yGuide!.coord).toBeCloseTo(125);
    });

    it("does not snap when distance exceeds pixel tolerance", () => {
      const { view, doc, moving } = setup();
      const targets = extractAlignmentTargets(doc, new Set([moving.id]));
      const origBounds = moving.bounds();

      const rawDelta = { x: 85, y: 40 };
      const res = findAlignmentGuidesForMove(origBounds, rawDelta, targets, view, 8);

      expect(res.delta).toEqual({ x: 85, y: 40 });
      expect(res.guides.length).toBe(0);
    });

    it("snaps to canvas origin (0, 0)", () => {
      const { view, doc, moving } = setup();
      const targets = extractAlignmentTargets(doc, new Set([moving.id]));
      const origBounds = moving.bounds();

      const rawDelta = { x: -9.95, y: -9.98 };
      const res = findAlignmentGuidesForMove(origBounds, rawDelta, targets, view, 8);

      expect(res.delta.x).toBeCloseTo(-10);
      expect(res.delta.y).toBeCloseTo(-10);
      expect(res.guides.some((g) => g.axis === "x" && Math.abs(g.coord) < 1e-6)).toBe(true);
      expect(res.guides.some((g) => g.axis === "y" && Math.abs(g.coord) < 1e-6)).toBe(true);
    });
  });

  describe("findAlignmentGuidesForScale", () => {
    it("snaps east handle to target left/center/right edge", () => {
      const { view, doc, moving } = setup();
      const targets = extractAlignmentTargets(doc, new Set([moving.id]));
      const origBounds = moving.bounds();
      const cx = 10;
      const cy = 10;

      const rawWorld = { x: 99.95, y: 20 };
      const res = findAlignmentGuidesForScale(
        "e",
        rawWorld,
        origBounds,
        cx,
        cy,
        targets,
        view,
        8,
      );

      expect(res.snappedWorld.x).toBeCloseTo(100);
      expect(res.guides.length).toBeGreaterThan(0);
      expect(res.guides[0].axis).toBe("x");
      expect(res.guides[0].coord).toBeCloseTo(100);
    });

    it("snaps north-east corner handle on both axes", () => {
      const { view, doc, moving } = setup();
      const targets = extractAlignmentTargets(doc, new Set([moving.id]));
      const origBounds = moving.bounds();
      const cx = 10;
      const cy = 10;

      const rawWorld = { x: 150.05, y: 149.95 };
      const res = findAlignmentGuidesForScale(
        "ne",
        rawWorld,
        origBounds,
        cx,
        cy,
        targets,
        view,
        8,
      );

      expect(res.snappedWorld.x).toBeCloseTo(150);
      expect(res.snappedWorld.y).toBeCloseTo(150);
      expect(res.guides.some((g) => g.axis === "x" && Math.abs(g.coord - 150) < 1e-6)).toBe(true);
      expect(res.guides.some((g) => g.axis === "y" && Math.abs(g.coord - 150) < 1e-6)).toBe(true);
    });

    it("leaves handle un-snapped when outside tolerance", () => {
      const { view, doc, moving } = setup();
      const targets = extractAlignmentTargets(doc, new Set([moving.id]));
      const origBounds = moving.bounds();
      const cx = 10;
      const cy = 10;

      const rawWorld = { x: 80, y: 80 };
      const res = findAlignmentGuidesForScale(
        "ne",
        rawWorld,
        origBounds,
        cx,
        cy,
        targets,
        view,
        8,
      );

      expect(res.snappedWorld).toEqual({ x: 80, y: 80 });
      expect(res.guides.length).toBe(0);
    });
  });

  describe("findAlignmentGuidesForPoint", () => {
    it("snaps point to target X and Y alignment lines", () => {
      const { view, doc, moving } = setup();
      const targets = extractAlignmentTargets(doc, new Set([moving.id]));

      const rawWorld = { x: 100.05, y: 124.95 };
      const res = findAlignmentGuidesForPoint(rawWorld, targets, view, 8);

      expect(res.snappedWorld.x).toBeCloseTo(100);
      expect(res.snappedWorld.y).toBeCloseTo(125);
      expect(res.guides.some((g) => g.axis === "x" && Math.abs(g.coord - 100) < 1e-6)).toBe(true);
      expect(res.guides.some((g) => g.axis === "y" && Math.abs(g.coord - 125) < 1e-6)).toBe(true);
    });

    it("snaps point to extra stationary reference points (e.g. own other endpoint)", () => {
      const { view, doc, moving } = setup();
      const extraPoints = [{ x: 10, y: 50 }];
      const targets = extractAlignmentTargets(doc, new Set([moving.id]), extraPoints);

      const rawWorld = { x: 10.02, y: 80 };
      const res = findAlignmentGuidesForPoint(rawWorld, targets, view, 8);

      expect(res.snappedWorld.x).toBeCloseTo(10);
      expect(res.guides.some((g) => g.axis === "x" && Math.abs(g.coord - 10) < 1e-6)).toBe(true);
    });
  });

  describe("SelectTool & ScaleTool Integration", () => {
    it("SelectTool produces alignment guides during dragEntity and clears on pointerUp", () => {
      const { view, doc, moving } = setup();
      moving.selected = true;
      const ctx = createMockContext(doc, view);
      const tool = new SelectTool();

      // Press inside moving entity (at 20, 20)
      tool.onPointerDown(pointerEvt(view, { x: 20, y: 20 }), ctx);

      // Drag near target left edge (100) -> delta x = 80 -> moving.min.x = 90
      // Let's drag with delta (89.95, 0) -> pointer at (109.95, 20)
      tool.onPointerMove(pointerEvt(view, { x: 109.95, y: 20 }), ctx);

      const overlay = tool.getOverlay(ctx);
      expect(overlay.alignmentGuides).toBeDefined();
      expect(overlay.alignmentGuides!.length).toBeGreaterThan(0);
      expect(overlay.alignmentGuides!.some((g) => g.axis === "x" && Math.abs(g.coord - 100) < 1e-6)).toBe(true);

      // Release
      tool.onPointerUp(pointerEvt(view, { x: 109.95, y: 20 }), ctx);
      const overlayAfter = tool.getOverlay(ctx);
      expect(overlayAfter.alignmentGuides).toBeNull();
    });

    it("SelectTool produces alignment guides when dragging a line endpoint (dragPoint)", () => {
      const { view, doc } = setup();
      const line = doc.add(new LineEntity({ x: 10, y: 10 }, { x: 40, y: 10 }));
      line.selected = true;
      const ctx = createMockContext(doc, view);
      const tool = new SelectTool();

      // Press on endpoint b (at 40, 10)
      tool.onPointerDown(pointerEvt(view, { x: 40, y: 10 }), ctx);

      // Drag endpoint b near target bottom-left at (100, 100)
      tool.onPointerMove(pointerEvt(view, { x: 100.05, y: 99.95 }), ctx);

      const overlay = tool.getOverlay(ctx);
      expect(overlay.alignmentGuides).toBeDefined();
      expect(overlay.alignmentGuides!.length).toBeGreaterThan(0);
      expect(overlay.alignmentGuides!.some((g) => g.axis === "x" && Math.abs(g.coord - 100) < 1e-6)).toBe(true);
      expect(overlay.alignmentGuides!.some((g) => g.axis === "y" && Math.abs(g.coord - 100) < 1e-6)).toBe(true);

      // Release
      tool.onPointerUp(pointerEvt(view, { x: 100.05, y: 99.95 }), ctx);
      expect(tool.getOverlay(ctx).alignmentGuides).toBeNull();
    });

    it("holding Ctrl suppresses alignment guides during drag", () => {
      const { view, doc, moving } = setup();
      moving.selected = true;
      const ctx = createMockContext(doc, view);
      const tool = new SelectTool();

      tool.onPointerDown(pointerEvt(view, { x: 20, y: 20 }), ctx);
      tool.onPointerMove(pointerEvt(view, { x: 109.95, y: 20 }, { ctrlKey: true }), ctx);

      const overlay = tool.getOverlay(ctx);
      expect(overlay.alignmentGuides).toBeNull();
    });

    it("ScaleTool produces alignment guides when dragging a transform handle", () => {
      const { view, doc, moving } = setup();
      moving.selected = true;
      const ctx = createMockContext(doc, view);
      const tool = new ScaleTool();
      tool.onActivate(ctx);

      // Get initial transform box to find a handle pos
      const initialOverlay = tool.getOverlay();
      const neHandle = initialOverlay.transformBox?.handles.find((h) => h.id === "scale-ne");
      expect(neHandle).toBeDefined();

      // Press on handle
      tool.onPointerDown(pointerEvt(view, neHandle!.pos), ctx);

      // Drag handle near target top-right (150, 150)
      tool.onPointerMove(pointerEvt(view, { x: 150.05, y: 149.95 }), ctx);

      const overlay = tool.getOverlay();
      expect(overlay.alignmentGuides).toBeDefined();
      expect(overlay.alignmentGuides!.length).toBeGreaterThan(0);

      tool.onPointerUp(pointerEvt(view, { x: 150.05, y: 149.95 }), ctx);
      expect(tool.getOverlay().alignmentGuides).toBeNull();
    });
  });
});
