/**
 * A piece or a copy of a shape stays what the shape was: on its layer, real or
 * construction, with its corners. Tools added pieces the way a NEW shape is added, so
 * with another layer active half of a trimmed line changed layer, and in construction
 * mode it stopped being cut.
 */
import { describe, expect, it } from "vitest";
import type { Vec2 } from "../src/core/vec2";
import { SnapEngine } from "../src/input/snapping";
import { CADDocument, DEFAULT_LAYER_ID, defaultLayer } from "../src/model/document";
import {
  ArcEntity,
  BezierEntity,
  CircleEntity,
  type Entity,
  LineEntity,
  PolylineEntity,
  RectEntity,
} from "../src/model/entities";
import { createLinearPattern } from "../src/model/patternEngine";
import { ChamferTool } from "../src/tools/chamferTool";
import { explodeSelected } from "../src/tools/explodeCommand";
import { FilletTool } from "../src/tools/filletTool";
import { joinSelected } from "../src/tools/joinCommand";
import { MirrorTool, mirrorEntity } from "../src/tools/mirrorTool";
import type { Tool, ToolContext, ToolPointerEvent } from "../src/tools/tool";
import { TrimTool } from "../src/tools/trimTool";

const P = (x: number, y: number): Vec2 => ({ x, y });

/** A drawing with another layer active and construction mode on: neither is theirs. */
function drawing(...shapes: Entity[]): CADDocument {
  const doc = new CADDocument({ width: 200, height: 200 }, "mm");
  for (const e of shapes) doc.add(e);
  doc.layers.push({ ...defaultLayer(), id: "other", name: "Other" });
  doc.activeLayerId = "other";
  doc.isConstructionMode = true;
  return doc;
}

/** Click with a tool, and answer the size it asks for with `size`. */
function click(tool: Tool, doc: CADDocument, at: Vec2, size?: string): void {
  let answer: ((raw: string[]) => unknown) | undefined;
  const ctx = {
    ...{ doc, snap: new SnapEngine(), view: { scale: 1, toWorldLen: (px: number) => px } },
    ...{ currentDof: () => 5, requestRender() {}, solve() {}, pushHistory() {}, notify() {} },
    ...{ setHint() {}, activateTool() {}, closeTypeToDraw() {}, openDimEditor() {} },
    openTypeToDraw(_p: unknown, _f: unknown, h: { onCommit: (raw: string[]) => unknown }) {
      answer = h.onCommit;
    },
  } as unknown as ToolContext;
  const ev = {
    ...{ world: at, worldRaw: at, screen: at, snap: null, button: 0 },
    ...{ shiftKey: false, ctrlKey: false, altKey: false },
  } as ToolPointerEvent;
  tool.onPointerMove?.(ev, ctx);
  tool.onPointerDown?.(ev, ctx);
  tool.onPointerUp?.(ev, ctx);
  if (size) answer?.([size]);
}

const drawn = (doc: CADDocument) => doc.entities.filter((e) => e.type !== "point");

function expectAllInPlace(doc: CADDocument, count: number): void {
  expect(drawn(doc)).toHaveLength(count);
  for (const e of drawn(doc)) {
    expect(e.layerId, e.type).toBe(DEFAULT_LAYER_ID);
    expect(e.isConstruction, e.type).toBe(false);
  }
}

describe("a piece of a shape stays on its layer, and is still cut", () => {
  const cutters = () => [
    new LineEntity(P(80, 20), P(80, 180)),
    new LineEntity(P(120, 20), P(120, 180)),
  ];

  it.each<[string, () => Entity, Vec2]>([
    ["a line", () => new LineEntity(P(20, 100), P(180, 100)), P(100, 100)],
    ["an arc", () => new ArcEntity(P(100, 60), 80, 0.2, Math.PI - 0.2), P(100, 140)],
    [
      "a bezier",
      () => new BezierEntity(P(20, 100), P(70, 100), P(130, 100), P(180, 100)),
      P(100, 100),
    ],
    [
      "a polyline",
      () => new PolylineEntity([P(20, 90), P(100, 100), P(180, 90)], false),
      P(100, 100),
    ],
  ])("%s trimmed in two", (_, shape, at) => {
    const doc = drawing(shape(), ...cutters());
    click(new TrimTool(), doc, at);
    expectAllInPlace(doc, 4);
  });

  it("a rectangle taken apart, and put together again", () => {
    const doc = drawing(new RectEntity(P(20, 20), P(80, 60)));
    drawn(doc)[0].selected = true;
    explodeSelected(doc);
    expectAllInPlace(doc, 4);
    joinSelected(doc);
    expectAllInPlace(doc, 1);
  });

  it("a rounded and a cut corner between two lines", () => {
    for (const tool of [new FilletTool(), new ChamferTool()]) {
      const doc = drawing(
        new LineEntity(P(20, 20), P(80, 20)),
        new LineEntity(P(20, 20), P(20, 80)),
      );
      click(tool, doc, P(20, 20), "5");
      expectAllInPlace(doc, 3);
    }
  });

  it("the copies in a pattern", () => {
    const doc = drawing(new CircleEntity(P(50, 50), 5));
    const across = { countX: 3, countY: 1, spacingX: 20, spacingY: 20 };
    createLinearPattern(doc, [drawn(doc)[0].id], across);
    expectAllInPlace(doc, 3);
  });

  it("a mirrored copy", () => {
    const doc = drawing(new CircleEntity(P(50, 50), 5));
    drawn(doc)[0].selected = true;
    const tool = new MirrorTool();
    click(tool, doc, P(100, 10));
    click(tool, doc, P(100, 150));
    expectAllInPlace(doc, 2);
  });
});

it("joining construction lines leaves a construction line", () => {
  const doc = new CADDocument({ width: 200, height: 200 }, "mm");
  for (const l of [new LineEntity(P(0, 0), P(50, 0)), new LineEntity(P(50, 0), P(50, 50))]) {
    l.isConstruction = l.selected = true;
    doc.add(l);
  }
  joinSelected(doc);
  expect(drawn(doc).map((e) => e.isConstruction)).toEqual([true]);
});

it("a mirrored outline keeps its rounded and cut corners, each at its own vertex", () => {
  const shape = new PolylineEntity([P(10, 10), P(60, 10), P(60, 50), P(10, 50)], true);
  shape.setCornerValue(1, 8);
  shape.setCornerValue(2, 4, "chamfer");
  shape.fixtureHeight = 12;
  const copy = mirrorEntity(shape, P(100, 0), P(100, 10)) as PolylineEntity;
  const corners = (e: PolylineEntity) =>
    e.points.map((p, i) => {
      const id = e.vertexIds[i];
      return [Math.round(p.x), Math.round(p.y), e.cornerRadii.get(id), e.cornerTypes.get(id)].join(
        " ",
      );
    });
  const there = shape.duplicate();
  there.points = there.points.map((p) => P(200 - p.x, p.y));
  expect(corners(there)).toContain("140 50 4 chamfer");
  expect(corners(copy).sort()).toEqual(corners(there).sort());
  expect(copy.fixtureHeight).toBe(12);
});
