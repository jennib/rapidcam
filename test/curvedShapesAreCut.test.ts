/**
 * An ellipse and a Pen curve are shapes like any other: whatever the dialog lets a toolpath
 * take, the toolpath has to cut, and the 3D view has to show.
 *
 * Every generator asks "is it a circle, a rectangle, a polyline...?" one after another, and
 * these two were in few of those lists. Chamfer, and Engrave and Score on a laser, took one
 * and posted nothing, without a word; Profile, Pocket and V-Carve refused it. So a plain
 * ellipse could be drawn and not cut out.
 */
import { describe, expect, it } from "vitest";
import { generateGCode } from "../src/cam/gcode";
import { parseProgram } from "../src/cam/gcodeMotion";
import { rasterizeStock } from "../src/cam/stockRasterizer";
import { type CAMOperation, DEFAULTS } from "../src/cam/types";
import { CADDocument } from "../src/model/document";
import {
  CircleEntity,
  EllipseEntity,
  type Entity,
  PolyBezierEntity,
  PolylineEntity,
} from "../src/model/entities";
import { bezierNode } from "../src/model/polyBezier";
import { checkOpSelection, OP_SHAPE_OF_COMBO, type OpCombo } from "../src/ui/camBarHelpers";

function pen(closed: boolean): PolyBezierEntity {
  const [a, b, c] = [
    bezierNode("a", { x: 70, y: 70 }),
    bezierNode("b", { x: 130, y: 70 }),
    bezierNode("c", { x: 100, y: 115 }),
  ];
  a.outH = { x: 90, y: 55 };
  b.inH = { x: 110, y: 55 };
  b.outH = { x: 140, y: 95 };
  c.inH = { x: 120, y: 120 };
  c.outH = { x: 80, y: 110 };
  a.inH = { x: 60, y: 85 };
  return new PolyBezierEntity([a, b, c], closed);
}

const SHAPES: [string, () => EllipseEntity | PolyBezierEntity, boolean][] = [
  ["an ellipse", () => new EllipseEntity({ x: 100, y: 100 }, 35, 22, 0.5), true],
  ["a closed Pen curve", () => pen(true), true],
  ["an open Pen curve", () => pen(false), false],
];

function program(shape: Entity, combo: OpCombo, laser: boolean) {
  const doc = new CADDocument({ width: 200, height: 200 }, "mm");
  doc.stockThickness = 12;
  doc.machineKind = laser ? "laser" : "mill";
  const id = doc.add(shape).id;
  const picked = checkOpSelection(doc.entities, [id], combo);
  const { type, side } = OP_SHAPE_OF_COMBO[combo];
  const v = combo === "vcarve" || combo === "chamfer";
  doc.operations.push({
    ...DEFAULTS,
    ...{ id: "o", name: "Job", type, side, entityIds: picked.validIds, depth: -3, stepdown: 3 },
    ...{ diameter: v ? 12 : 3, toolType: v ? "v-bit" : "end-mill", vAngle: 90, chamferWidth: 1 },
  } as CAMOperation);
  const code = generateGCode(doc.operations, doc);
  const cuts = parseProgram(code).events.filter((e) => e.kind === "move" && e.motion > 0);
  return { doc, code, cuts: cuts.length, taken: picked.validIds.length > 0 };
}

const CLOSED: OpCombo[] = ["profile-outside", "profile-inside", "profile-on", "pocket", "vcarve"];
const JOBS: [OpCombo, boolean][] = [
  ...[...CLOSED, "engrave", "chamfer"].map((c): [OpCombo, boolean] => [c as OpCombo, false]),
  ...["profile-outside", "profile-inside", "engrave", "score"].map((c): [OpCombo, boolean] => [
    c as OpCombo,
    true,
  ]),
];

describe.each(SHAPES)("%s", (_, make, closed) => {
  it.each(JOBS)("%s (laser: %s) cuts it, along the same outline as a polyline", (combo, laser) => {
    const shape = make();
    // The same points as a polyline: the shape the generators have always known.
    const twin = program(new PolylineEntity(shape.outlinePoints(), closed), combo, laser);
    const own = program(shape, combo, laser);
    expect(own.taken).toBe(true);
    if (closed) expect(own.cuts).toBeGreaterThan(5);
    expect(own.cuts).toBe(twin.cuts);
  });

  it("the 3D view shows the cut", () => {
    const { doc } = program(make(), closed ? "profile-outside" : "profile-on", false);
    const hm = rasterizeStock(doc.operations, doc);
    expect(hm.data.filter((h) => h < hm.stockT - 1).length).toBeGreaterThan(500);
  });
});

it("keeps its layer: on a hidden one it is not cut", () => {
  const { doc } = program(new EllipseEntity({ x: 100, y: 100 }, 35, 22), "profile-outside", false);
  const layer = doc.layerFor(doc.entities[doc.entities.length - 1]);
  if (layer) layer.visible = false;
  expect(generateGCode(doc.operations, doc)).not.toMatch(/^G1 X/m);
});

it("control: a circle is taken and cut", () => {
  expect(
    program(new CircleEntity({ x: 100, y: 100 }, 20), "profile-outside", false).cuts,
  ).toBeGreaterThan(1);
});
