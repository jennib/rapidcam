import { describe, it, expect } from "vitest";
import {
  extractAlignmentTargets,
  findAlignmentGuidesForMove,
  findAlignmentGuidesForScale,
  findAlignmentGuidesForPoint,
} from "../src/core/alignmentGuides";
import { CADDocument } from "../src/model/document";
import { makeConstraint } from "../src/model/constraints";
import { RectEntity, LineEntity } from "../src/model/entities";
import { Viewport } from "../src/view/viewport";
import { SelectTool } from "../src/tools/selectTool";
import { ScaleTool } from "../src/tools/scaleTool";
import { RotateTool } from "../src/tools/rotateTool";
import { LineTool } from "../src/tools/lineTool";
import { RectTool } from "../src/tools/rectTool";
import { CircleTool } from "../src/tools/circleTool";
import { PolylineTool } from "../src/tools/polylineTool";
import { ArcTool } from "../src/tools/arcTool";
import { PolygonTool } from "../src/tools/polygonTool";
import { SlotTool } from "../src/tools/slotTool";
import { EllipseTool } from "../src/tools/ellipseTool";
import { PointTool } from "../src/tools/pointTool";
import { BezierTool } from "../src/tools/bezierTool";
import { PenTool } from "../src/tools/penTool";
import { SplineTool } from "../src/tools/splineTool";
import { MirrorTool } from "../src/tools/mirrorTool";
import { TextTool } from "../src/tools/textTool";
import { MeasureTool } from "../src/tools/measureTool";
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

    it("scale and rotate handles exclude fixed shapes even with free geometry elsewhere", () => {
      const { view, doc, moving } = setup();
      moving.selected = true;
      doc.addConstraint(makeConstraint("fixed", { entities: [moving.id] }));
      const ctx = createMockContext(doc, view);
      for (const tool of [new ScaleTool(), new RotateTool()]) {
        tool.onPointerMove(pointerEvt(view, { x: 30, y: 30 }), ctx);
        expect(tool.getOverlay().transformBox).toBeNull();
      }
      expect(new SelectTool().getOverlay(ctx).transformBox).toBeNull();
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

  describe("Creation Tools Integration", () => {
    it("LineTool provides alignment guides for start and end points (including start point leveling)", () => {
      const { view, doc } = setup();
      const ctx = createMockContext(doc, view);
      const tool = new LineTool();

      // Move cursor near target left edge (100)
      tool.onPointerMove(pointerEvt(view, { x: 100.05, y: 50 }), ctx);
      let overlay = tool.getOverlay();
      expect(overlay.alignmentGuides).toBeDefined();
      expect(overlay.alignmentGuides!.some((g) => g.axis === "x" && Math.abs(g.coord - 100) < 1e-6)).toBe(true);

      // Click to start line at (100, 50)
      tool.onPointerDown(pointerEvt(view, { x: 100.05, y: 50 }), ctx);

      // Move end point horizontally level with start point (y ~ 50) and vertically aligned with target right edge (150)
      tool.onPointerMove(pointerEvt(view, { x: 149.95, y: 50.05 }), ctx);
      overlay = tool.getOverlay();
      expect(overlay.alignmentGuides).toBeDefined();
      // Should align horizontally to start point Y (50)
      expect(overlay.alignmentGuides!.some((g) => g.axis === "y" && Math.abs(g.coord - 50) < 1e-6)).toBe(true);
      // Should align vertically to target right edge X (150)
      expect(overlay.alignmentGuides!.some((g) => g.axis === "x" && Math.abs(g.coord - 150) < 1e-6)).toBe(true);
    });

    it("RectTool provides alignment guides during creation", () => {
      const { view, doc } = setup();
      const ctx = createMockContext(doc, view);
      const tool = new RectTool();

      // Start rect at (0, 0)
      tool.onPointerDown(pointerEvt(view, { x: 0, y: 0 }), ctx);

      // Drag opposite corner near target bottom-left (100, 100)
      tool.onPointerMove(pointerEvt(view, { x: 100.05, y: 99.95 }), ctx);
      const overlay = tool.getOverlay();
      expect(overlay.alignmentGuides).toBeDefined();
      expect(overlay.alignmentGuides!.some((g) => g.axis === "x" && Math.abs(g.coord - 100) < 1e-6)).toBe(true);
      expect(overlay.alignmentGuides!.some((g) => g.axis === "y" && Math.abs(g.coord - 100) < 1e-6)).toBe(true);
    });

    it("CircleTool provides alignment guides for center and radius point", () => {
      const { view, doc } = setup();
      const ctx = createMockContext(doc, view);
      const tool = new CircleTool();

      // Move cursor near target center (125, 125)
      tool.onPointerMove(pointerEvt(view, { x: 125.05, y: 124.95 }), ctx);
      let overlay = tool.getOverlay();
      expect(overlay.alignmentGuides).toBeDefined();
      expect(overlay.alignmentGuides!.some((g) => g.axis === "x" && Math.abs(g.coord - 125) < 1e-6)).toBe(true);
      expect(overlay.alignmentGuides!.some((g) => g.axis === "y" && Math.abs(g.coord - 125) < 1e-6)).toBe(true);

      // Click center
      tool.onPointerDown(pointerEvt(view, { x: 125.05, y: 124.95 }), ctx);

      // Drag radius point near target edge (150, 125)
      tool.onPointerMove(pointerEvt(view, { x: 150.05, y: 125 }), ctx);
      overlay = tool.getOverlay();
      expect(overlay.alignmentGuides).toBeDefined();
      expect(overlay.alignmentGuides!.some((g) => g.axis === "x" && Math.abs(g.coord - 150) < 1e-6)).toBe(true);
    });

    it("PolylineTool aligns new vertex with previous vertex coordinates and other geometry", () => {
      const { view, doc } = setup();
      const ctx = createMockContext(doc, view);
      const tool = new PolylineTool();

      // First vertex at (20, 40)
      tool.onPointerDown(pointerEvt(view, { x: 20, y: 40 }), ctx);

      // Move near x = 100 (target left) and y = 40 (previous vertex)
      tool.onPointerMove(pointerEvt(view, { x: 100.05, y: 39.95 }), ctx);
      const overlay = tool.getOverlay();
      expect(overlay.alignmentGuides).toBeDefined();
      expect(overlay.alignmentGuides!.some((g) => g.axis === "x" && Math.abs(g.coord - 100) < 1e-6)).toBe(true);
      expect(overlay.alignmentGuides!.some((g) => g.axis === "y" && Math.abs(g.coord - 40) < 1e-6)).toBe(true);
    });

    it("ArcTool provides alignment guides for center, start, and end points", () => {
      const { view, doc } = setup();
      const ctx = createMockContext(doc, view);
      const tool = new ArcTool();

      // Step 1: Center
      tool.onPointerMove(pointerEvt(view, { x: 100.05, y: 100.05 }), ctx);
      let overlay = tool.getOverlay();
      expect(overlay.alignmentGuides).toBeDefined();
      expect(overlay.alignmentGuides!.some((g) => g.axis === "x" && Math.abs(g.coord - 100) < 1e-6)).toBe(true);

      tool.onPointerDown(pointerEvt(view, { x: 100, y: 100 }), ctx);

      // Step 2: Start point
      tool.onPointerMove(pointerEvt(view, { x: 150.05, y: 100 }), ctx);
      overlay = tool.getOverlay();
      expect(overlay.alignmentGuides).toBeDefined();
      expect(overlay.alignmentGuides!.some((g) => g.axis === "x" && Math.abs(g.coord - 150) < 1e-6)).toBe(true);
    });

    it("PolygonTool provides alignment guides for center and radius point", () => {
      const { view, doc } = setup();
      const ctx = createMockContext(doc, view);
      const tool = new PolygonTool();

      tool.onPointerMove(pointerEvt(view, { x: 100.05, y: 100.05 }), ctx);
      let overlay = tool.getOverlay();
      expect(overlay.alignmentGuides).toBeDefined();
      expect(overlay.alignmentGuides!.some((g) => g.axis === "x" && Math.abs(g.coord - 100) < 1e-6)).toBe(true);

      tool.onPointerDown(pointerEvt(view, { x: 100, y: 100 }), ctx);
      tool.onPointerMove(pointerEvt(view, { x: 150.05, y: 100 }), ctx);
      overlay = tool.getOverlay();
      expect(overlay.alignmentGuides).toBeDefined();
      expect(overlay.alignmentGuides!.some((g) => g.axis === "x" && Math.abs(g.coord - 150) < 1e-6)).toBe(true);
    });

    it("SlotTool provides alignment guides across its creation phases", () => {
      const { view, doc } = setup();
      const ctx = createMockContext(doc, view);
      const tool = new SlotTool();

      tool.onPointerMove(pointerEvt(view, { x: 100.05, y: 100.05 }), ctx);
      let overlay = tool.getOverlay();
      expect(overlay.alignmentGuides).toBeDefined();
      expect(overlay.alignmentGuides!.some((g) => g.axis === "x" && Math.abs(g.coord - 100) < 1e-6)).toBe(true);

      tool.onPointerDown(pointerEvt(view, { x: 100, y: 100 }), ctx);
      tool.onPointerMove(pointerEvt(view, { x: 150.05, y: 100 }), ctx);
      overlay = tool.getOverlay();
      expect(overlay.alignmentGuides).toBeDefined();
      expect(overlay.alignmentGuides!.some((g) => g.axis === "x" && Math.abs(g.coord - 150) < 1e-6)).toBe(true);
    });

    it("EllipseTool provides alignment guides for center and axes", () => {
      const { view, doc } = setup();
      const ctx = createMockContext(doc, view);
      const tool = new EllipseTool();

      tool.onPointerMove(pointerEvt(view, { x: 100.05, y: 100.05 }), ctx);
      let overlay = tool.getOverlay();
      expect(overlay.alignmentGuides).toBeDefined();
      expect(overlay.alignmentGuides!.some((g) => g.axis === "x" && Math.abs(g.coord - 100) < 1e-6)).toBe(true);

      tool.onPointerDown(pointerEvt(view, { x: 100, y: 100 }), ctx);
      tool.onPointerMove(pointerEvt(view, { x: 150.05, y: 100 }), ctx);
      overlay = tool.getOverlay();
      expect(overlay.alignmentGuides).toBeDefined();
      expect(overlay.alignmentGuides!.some((g) => g.axis === "x" && Math.abs(g.coord - 150) < 1e-6)).toBe(true);
    });

    it("PointTool provides alignment guides when placing points", () => {
      const { view, doc } = setup();
      const ctx = createMockContext(doc, view);
      const tool = new PointTool();

      tool.onPointerMove(pointerEvt(view, { x: 125.05, y: 125.05 }), ctx);
      const overlay = tool.getOverlay();
      expect(overlay.alignmentGuides).toBeDefined();
      expect(overlay.alignmentGuides!.some((g) => g.axis === "x" && Math.abs(g.coord - 125) < 1e-6)).toBe(true);
      expect(overlay.alignmentGuides!.some((g) => g.axis === "y" && Math.abs(g.coord - 125) < 1e-6)).toBe(true);
    });

    it("BezierTool provides alignment guides during chord and control points creation", () => {
      const { view, doc } = setup();
      const ctx = createMockContext(doc, view);
      const tool = new BezierTool();

      tool.onPointerMove(pointerEvt(view, { x: 100.05, y: 100.05 }), ctx);
      let overlay = tool.getOverlay();
      expect(overlay.alignmentGuides).toBeDefined();
      expect(overlay.alignmentGuides!.some((g) => g.axis === "x" && Math.abs(g.coord - 100) < 1e-6)).toBe(true);

      tool.onPointerDown(pointerEvt(view, { x: 100, y: 100 }), ctx);
      tool.onPointerMove(pointerEvt(view, { x: 150.05, y: 100 }), ctx);
      overlay = tool.getOverlay();
      expect(overlay.alignmentGuides).toBeDefined();
      expect(overlay.alignmentGuides!.some((g) => g.axis === "x" && Math.abs(g.coord - 150) < 1e-6)).toBe(true);
    });

    it("PenTool provides alignment guides for node placement", () => {
      const { view, doc } = setup();
      const ctx = createMockContext(doc, view);
      const tool = new PenTool();

      tool.onPointerMove(pointerEvt(view, { x: 100.05, y: 100.05 }), ctx);
      let overlay = tool.getOverlay();
      expect(overlay.alignmentGuides).toBeDefined();
      expect(overlay.alignmentGuides!.some((g) => g.axis === "x" && Math.abs(g.coord - 100) < 1e-6)).toBe(true);

      tool.onPointerDown(pointerEvt(view, { x: 100, y: 100 }), ctx);
      tool.onPointerUp(pointerEvt(view, { x: 100, y: 100 }), ctx);

      tool.onPointerMove(pointerEvt(view, { x: 150.05, y: 100 }), ctx);
      overlay = tool.getOverlay();
      expect(overlay.alignmentGuides).toBeDefined();
      expect(overlay.alignmentGuides!.some((g) => g.axis === "x" && Math.abs(g.coord - 150) < 1e-6)).toBe(true);
    });

    it("SplineTool provides alignment guides for fit points", () => {
      const { view, doc } = setup();
      const ctx = createMockContext(doc, view);
      const tool = new SplineTool();

      tool.onPointerMove(pointerEvt(view, { x: 100.05, y: 100.05 }), ctx);
      let overlay = tool.getOverlay();
      expect(overlay.alignmentGuides).toBeDefined();
      expect(overlay.alignmentGuides!.some((g) => g.axis === "x" && Math.abs(g.coord - 100) < 1e-6)).toBe(true);

      tool.onPointerDown(pointerEvt(view, { x: 100, y: 100 }), ctx);
      tool.onPointerMove(pointerEvt(view, { x: 150.05, y: 100 }), ctx);
      overlay = tool.getOverlay();
      expect(overlay.alignmentGuides).toBeDefined();
      expect(overlay.alignmentGuides!.some((g) => g.axis === "x" && Math.abs(g.coord - 150) < 1e-6)).toBe(true);
    });

    it("MirrorTool provides alignment guides for mirror line points", () => {
      const { view, doc } = setup();
      const ctx = createMockContext(doc, view);
      const tool = new MirrorTool();

      // First point on mirror axis
      tool.onPointerMove(pointerEvt(view, { x: 100.05, y: 50 }), ctx);
      let overlay = tool.getOverlay();
      expect(overlay.alignmentGuides).toBeDefined();
      expect(overlay.alignmentGuides!.some((g) => g.axis === "x" && Math.abs(g.coord - 100) < 1e-6)).toBe(true);

      tool.onPointerDown(pointerEvt(view, { x: 100, y: 50 }), ctx);

      // Second point on mirror axis (vertical alignment with point 1)
      tool.onPointerMove(pointerEvt(view, { x: 100.05, y: 200 }), ctx);
      overlay = tool.getOverlay();
      expect(overlay.alignmentGuides).toBeDefined();
      expect(overlay.alignmentGuides!.some((g) => g.axis === "x" && Math.abs(g.coord - 100) < 1e-6)).toBe(true);
    });

    it("TextTool provides alignment guides when placing the text anchor", () => {
      const { view, doc } = setup();
      const ctx = createMockContext(doc, view);
      const tool = new TextTool();

      tool.onPointerMove(pointerEvt(view, { x: 100.05, y: 100.05 }), ctx);
      const overlay = tool.getOverlay();
      expect(overlay.alignmentGuides).toBeDefined();
      expect(overlay.alignmentGuides!.some((g) => g.axis === "x" && Math.abs(g.coord - 100) < 1e-6)).toBe(true);
      expect(overlay.alignmentGuides!.some((g) => g.axis === "y" && Math.abs(g.coord - 100) < 1e-6)).toBe(true);
    });

    it("MeasureTool provides alignment guides when measuring distances", () => {
      const { view, doc } = setup();
      const ctx = createMockContext(doc, view);
      const tool = new MeasureTool();

      // First point on target left edge
      tool.onPointerMove(pointerEvt(view, { x: 100.05, y: 50 }), ctx);
      let overlay = tool.getOverlay();
      expect(overlay.alignmentGuides).toBeDefined();
      expect(overlay.alignmentGuides!.some((g) => g.axis === "x" && Math.abs(g.coord - 100) < 1e-6)).toBe(true);

      tool.onPointerDown(pointerEvt(view, { x: 100, y: 50 }), ctx);

      // Second point horizontally aligned with first point (y ~ 50) and target right edge (150)
      tool.onPointerMove(pointerEvt(view, { x: 149.95, y: 50.05 }), ctx);
      overlay = tool.getOverlay();
      expect(overlay.alignmentGuides).toBeDefined();
      expect(overlay.alignmentGuides!.some((g) => g.axis === "y" && Math.abs(g.coord - 50) < 1e-6)).toBe(true);
      expect(overlay.alignmentGuides!.some((g) => g.axis === "x" && Math.abs(g.coord - 150) < 1e-6)).toBe(true);
    });
  });
});
