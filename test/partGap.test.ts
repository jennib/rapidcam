/**
 * Parts dragged next to each other leave room for the cutter.
 *
 * From real use: parts moved by hand on a nested sheet snapped edge to edge, and
 * the profile round each one cut into the next. Driven through the real select
 * tool, snap engine and solver, and judged by the export check itself, so "one cut
 * apart" here means what pre-flight means by it.
 */
import { describe, expect, it } from "vitest";
import { buildLintContext, lintGCode } from "../src/cam/lint";
import { type CAMOperation, DEFAULTS } from "../src/cam/types";
import type { Vec2 } from "../src/core/vec2";
import { SnapEngine } from "../src/input/snapping";
import { CADDocument } from "../src/model/document";
import { type Entity, RectEntity } from "../src/model/entities";
import { solve } from "../src/solver/solver";
import { SelectTool } from "../src/tools/selectTool";
import type { ToolContext, ToolPointerEvent } from "../src/tools/tool";
import { Viewport } from "../src/view/viewport";
import { cutMarks, cutMarksKey, marksStillTrue } from "../src/view/cutMarks";

const BIT = 6.35;

function profile(ids: string[], over: Partial<CAMOperation> = {}): CAMOperation {
  return {
    ...DEFAULTS,
    id: `op-${ids.join("-")}`,
    name: "Cut out",
    type: "profile",
    side: "outside",
    entityIds: ids,
    diameter: BIT,
    depth: -5,
    finishPass: false,
    finishAllowance: 0,
    ...over,
  } as CAMOperation;
}

/** `a` stays at x 100–160, y 100–140; `b`, the same size, starts well to the right of it. */
function twoParts(cut: "both" | "still" | "moving" | "none" = "both", over: Partial<CAMOperation> = {}) {
  const doc = new CADDocument({ width: 600, height: 400 });
  doc.stockThickness = 12;
  const a = doc.add(new RectEntity({ x: 100, y: 100 }, { x: 160, y: 140 })) as RectEntity;
  const b = doc.add(new RectEntity({ x: 300, y: 217 }, { x: 360, y: 257 })) as RectEntity;
  const ids = { both: [a.id, b.id], still: [a.id], moving: [b.id], none: [] }[cut];
  if (ids.length > 0) doc.operations.push(profile(ids, over));
  return { doc, a, b };
}

/** Drag `e` by its bottom edge so that its corner is asked to land on `to`. */
function drag(
  doc: CADDocument,
  e: Entity,
  to: Vec2,
  opts: { ctrl?: boolean; scale?: number; snaps?: boolean; via?: Vec2[] } = {},
): string | null {
  const view = new Viewport();
  view.scale = opts.scale ?? 4;
  const snap = new SnapEngine();
  snap.gridEnabled = false;
  snap.objectSnapEnabled = opts.snaps ?? true;
  let hint: string | null = null;
  const ctx = {
    doc,
    view,
    snap,
    requestRender() {},
    solve(pins?: Parameters<typeof solve>[1]) {
      solve(doc, pins);
    },
    pushHistory() {},
    openDimEditor() {},
    currentDof: () => 4,
    openTypeToDraw() {},
    activateTool() {},
    closeTypeToDraw() {},
    notify() {},
    setHint(h: string | null) {
      hint = h;
    },
  } as unknown as ToolContext;
  const at = (p: Vec2, ctrlKey = opts.ctrl ?? false): ToolPointerEvent => ({
    world: p,
    worldRaw: p,
    screen: view.worldToScreen(p),
    snap: null,
    button: 0,
    shiftKey: false,
    ctrlKey,
    altKey: false,
  });
  const from = e.bounds();
  // A quarter of the way along, clear of the corners and the midpoint.
  const grab = { x: from.min.x + (from.max.x - from.min.x) / 4, y: from.min.y };
  const shift = (p: Vec2): Vec2 => ({ x: grab.x + p.x - from.min.x, y: grab.y + p.y - from.min.y });
  const tool = new SelectTool();
  // Ctrl goes down during the drag: on the press it means something else.
  tool.onPointerDown(at(grab, false), ctx);
  for (const p of opts.via ?? []) tool.onPointerMove(at(shift(p)), ctx);
  tool.onPointerMove(at(shift(to)), ctx);
  const said = hint;
  tool.onPointerUp(at(shift(to)), ctx);
  return said;
}

/** Where it is now. A drag puts back copies, so the shape handed in is not the one that moved. */
const box = (doc: CADDocument, e: Entity) => doc.entities.find((x) => x.id === e.id)!.bounds();

const collides = (doc: CADDocument): boolean =>
  lintGCode("", buildLintContext(doc)).some((f) => f.code === "profile-collision");

describe("a part dragged next to another", () => {
  it("stops one cut away, where it used to land edge to edge", () => {
    const { doc, b } = twoParts();
    // Asked for the corner of `a`: the snap that cut two cabinet panels into each other.
    const hint = drag(doc, b, { x: 160.5, y: 100.4 });
    expect(box(doc, b).min.x).toBeCloseTo(160 + BIT, 6);
    // Still lined up with it along the other axis.
    expect(box(doc, b).min.y).toBeCloseTo(100, 6);
    expect(hint).toContain("6.35");
    expect(collides(doc)).toBe(false);
  });

  it("is a real change: without the rule's say, the same drop is a collision", () => {
    const { doc, b } = twoParts();
    drag(doc, b, { x: 160.5, y: 100.4 }, { ctrl: true });
    expect(box(doc, b).min.x).toBeCloseTo(160.5, 6);
    expect(collides(doc)).toBe(true);
  });

  it.each([
    ["right", { x: 163, y: 110 }, "x", 160 + BIT],
    ["left", { x: 37, y: 110 }, "x", 100 - BIT - 60],
    ["above", { x: 110, y: 143 }, "y", 140 + BIT],
    ["below", { x: 110, y: 57 }, "y", 100 - BIT - 40],
  ] as const)("does it on every side: %s", (_side, to, axis, want) => {
    const { doc, b } = twoParts();
    drag(doc, b, to);
    expect(box(doc, b).min[axis]).toBeCloseTo(want, 6);
    expect(collides(doc)).toBe(false);
  });

  it("holds at one cut however far in the zoom is, not only within a few pixels", () => {
    const { doc, b } = twoParts();
    // 40 px a millimetre: edge to edge is 254 px from where the part has to stop.
    drag(doc, b, { x: 160.1, y: 110 }, { scale: 40 });
    expect(box(doc, b).min.x).toBeCloseTo(160 + BIT, 6);
  });

  it("lets a part be taken past, and put down where there is room", () => {
    const { doc, b } = twoParts();
    drag(doc, b, { x: 20, y: 111 }, { via: [{ x: 163, y: 111 }, { x: 120, y: 111 }] });
    expect(box(doc, b).min.x).toBeCloseTo(20, 6);
  });

  it("counts the finishing allowance, as the cut does", () => {
    const { doc, b } = twoParts("both", { finishPass: true, finishAllowance: 0.5 });
    drag(doc, b, { x: 161, y: 110 });
    expect(box(doc, b).min.x).toBeCloseTo(160 + BIT + 0.5, 6);
    expect(collides(doc)).toBe(false);
  });

  it.each(["still", "moving"] as const)("applies when only the %s part is cut out", (cut) => {
    const { doc, b } = twoParts(cut);
    drag(doc, b, { x: 161, y: 110 });
    expect(box(doc, b).min.x).toBeCloseTo(160 + BIT, 6);
  });

  it("leaves two cuts' room in a corner between two parts", () => {
    const { doc, b } = twoParts();
    const c = doc.add(new RectEntity({ x: 166.35, y: 40 }, { x: 260, y: 93.65 }));
    doc.operations[0].entityIds.push(c.id);
    drag(doc, b, { x: 161, y: 95 });
    expect(box(doc, b).min.x).toBeCloseTo(160 + BIT, 6);
    expect(box(doc, b).min.y).toBeCloseTo(93.65 + BIT, 6);
    expect(collides(doc)).toBe(false);
  });
});

describe("what the rule leaves alone", () => {
  it("shapes no profile cuts out still snap edge to edge", () => {
    const { doc, b } = twoParts("none");
    drag(doc, b, { x: 160.5, y: 100.4 });
    expect(box(doc, b).min).toEqual({ x: 160, y: 100 });
  });

  it("a laser, whose beam has no width to speak of", () => {
    const { doc, b } = twoParts();
    doc.machineKind = "laser";
    drag(doc, b, { x: 160.5, y: 100.4 });
    expect(box(doc, b).min.x).toBeCloseTo(160, 6);
  });

  it("a hole dragged about inside its part", () => {
    const { doc, a } = twoParts();
    const hole = doc.add(new RectEntity({ x: 115, y: 115 }, { x: 125, y: 125 }));
    drag(doc, hole, { x: 100.5, y: 112 });
    // Snapped to its part's edge as ever, 0.5 mm away, and not thrown out of it.
    expect(box(doc, hole).min.x).toBeCloseTo(100, 6);
    expect(box(doc, a).min.x).toBe(100);
  });

  it("everything, with object snap switched off", () => {
    const { doc, b } = twoParts();
    drag(doc, b, { x: 167, y: 111 }, { snaps: false });
    expect(box(doc, b).min.x).toBeCloseTo(167, 6);
  });
});

describe("the mark on the drawing", () => {
  const say = (c: { gap: number; needs: number }) => `${c.gap.toFixed(1)}/${c.needs.toFixed(2)}`;

  it("shows the strip the cut would take, labelled once for the pair", () => {
    const { doc, a, b } = twoParts();
    b.translate({ x: -137, y: -117 }); // 3 mm right of `a`
    expect(b.bounds().min.x - a.bounds().max.x).toBeCloseTo(3, 6);
    const marks = cutMarks(doc, say);
    // Each part's cut goes into the other.
    expect(marks).toHaveLength(2);
    expect(marks.map((m) => m.label).filter(Boolean)).toEqual(["3.0/6.35"]);
    const xs = marks.flatMap((m) => m.area.flat().map((p) => p.x));
    expect(Math.min(...xs)).toBeCloseTo(163 - BIT, 2);
    expect(Math.max(...xs)).toBeCloseTo(160 + BIT, 2);
  });

  it("is there exactly when the export check would refuse", () => {
    for (const gap of [0, 2, 6.3, 6.35, 7, 20]) {
      const { doc, b } = twoParts();
      b.translate({ x: 160 + gap - 300, y: -117 });
      expect(cutMarks(doc, say).length > 0, `${gap} mm apart`).toBe(collides(doc));
    }
  });

  it("goes as soon as a part is moved", () => {
    const { doc, b } = twoParts();
    b.translate({ x: -137, y: -117 });
    const marks = cutMarks(doc, say);
    expect(marksStillTrue(marks, doc)).toHaveLength(2);
    b.translate({ x: 1, y: 0 });
    expect(marksStillTrue(marks, doc)).toHaveLength(0);
  });

  it("is worked out again for a change that matters, and not for a click", () => {
    const { doc, b } = twoParts();
    const before = cutMarksKey(doc);
    b.selected = true;
    expect(cutMarksKey(doc)).toBe(before);
    const changes: (() => void)[] = [
      () => b.translate({ x: 0.1, y: 0 }),
      () => (doc.operations[0].diameter = 3),
      () => (doc.operations[0].entityIds = [b.id]),
      () => (doc.layerFor(b).visible = false),
      () => (doc.displayUnit = "in"),
    ];
    const seen = new Set([before]);
    for (const change of changes) {
      change();
      seen.add(cutMarksKey(doc));
    }
    expect(seen.size).toBe(changes.length + 1);
  });

  it("is not made for a laser", () => {
    const { doc, b } = twoParts();
    b.translate({ x: -140, y: -117 });
    expect(cutMarks(doc, say).length).toBeGreaterThan(0);
    doc.machineKind = "laser";
    expect(cutMarks(doc, say)).toHaveLength(0);
  });
});
