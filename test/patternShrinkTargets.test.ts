import { describe, expect, it } from "vitest";
import { generateGCode } from "../src/cam/gcode";
import { parseMoves } from "../src/cam/moveStream";
import { type CAMOperation, DEFAULTS } from "../src/cam/types";
import { CADDocument } from "../src/model/document";
import { CircleEntity } from "../src/model/entities";
import {
  createCircularPattern,
  createLinearPattern,
  regenerateCircularPattern,
  regenerateLinearPattern,
} from "../src/model/patternEngine";

/**
 * A toolpath given ONE hole of a pattern cuts them all (cam/patternExpand.ts). Given the
 * last one, it cut none once the pattern was made smaller: that hole went, and with it the
 * only thing tying the toolpath to the pattern.
 */

const drill = (ids: string[], over: Partial<CAMOperation> = {}) =>
  ({
    ...DEFAULTS,
    id: "d",
    name: "Holes",
    type: "drill",
    toolType: "drill",
    diameter: 4,
    depth: -2,
    entityIds: ids,
    ...over,
  }) as CAMOperation;
const row = (countX: number) => ({ countX, countY: 1, spacingX: 22, spacingY: 24 });
/** Holes drilled, told apart by where they are. */
const holes = (doc: CADDocument) =>
  new Set(
    parseMoves(generateGCode(doc.operations, doc), 0)
      .filter((m) => m.motion === 1 && m.z <= -2)
      .map((m) => `${m.x.toFixed(2)},${m.y.toFixed(2)}`),
  ).size;

function rowOfSix() {
  const doc = new CADDocument({ width: 300, height: 200 });
  const c = doc.add(new CircleEntity({ x: 45, y: 55 }, 2));
  const pat = createLinearPattern(doc, [c.id], row(6));
  return { doc, c, pat, copies: pat.instanceIds.flat() };
}

describe("a pattern made smaller", () => {
  it("is still cut when the toolpath was given only the hole that went", () => {
    const { doc, c, pat, copies } = rowOfSix();
    doc.operations = [drill([copies[4]])];
    expect(holes(doc)).toBe(6);
    regenerateLinearPattern(doc, pat, row(3));
    expect(holes(doc)).toBe(3);
    expect(doc.operations[0].entityIds).toEqual([c.id]);
  });

  it("holds for a circle of holes too", () => {
    const doc = new CADDocument({ width: 300, height: 200 });
    const c = doc.add(new CircleEntity({ x: 135, y: 100 }, 2));
    const ring = (count: number) => ({ cx: 100, cy: 100, count, totalAngle: 2 * Math.PI });
    const pat = createCircularPattern(doc, [c.id], ring(8));
    doc.operations = [drill([pat.instanceIds.flat()[6]])];
    expect(holes(doc)).toBe(8);
    regenerateCircularPattern(doc, pat, ring(4));
    expect(holes(doc)).toBe(4);
  });

  it("changes nothing for a toolpath that still holds a hole of it", () => {
    const { doc, pat, copies } = rowOfSix();
    doc.operations = [drill([copies[0], copies[4]])];
    regenerateLinearPattern(doc, pat, row(3));
    expect(doc.operations[0].entityIds).toEqual([copies[0]]);
    expect(holes(doc)).toBe(3);
  });

  it("gives nothing to a toolpath that was told not to follow the pattern", () => {
    const { doc, pat, copies } = rowOfSix();
    doc.operations = [drill([copies[4]], { followPattern: false })];
    expect(holes(doc)).toBe(1);
    regenerateLinearPattern(doc, pat, row(3));
    expect(doc.operations[0].entityIds).toEqual([]); // pre-flight says it is empty
  });
});
