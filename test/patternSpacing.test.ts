/**
 * What the spacing number MEANS.
 *
 * "step" is centre-to-centre, the distance each copy moves. "gap" is the clear
 * space between copies, resolved against the motif's own size at build time —
 * which is what lets a seamless tiling stay seamless when the motif changes.
 */

import { describe, expect, it } from "vitest";
import { CADDocument } from "../src/model/document";
import { RectEntity } from "../src/model/entities";
import { createLinearPattern, previewPatternCopies } from "../src/model/patternEngine";

function docWithBox(w = 10, h = 6) {
  const doc = new CADDocument({ width: 500, height: 500 });
  const src = doc.add(new RectEntity({ x: 0, y: 0 }, { x: w, y: h }));
  return { doc, src };
}

/** Left edge of each copy, in order. */
function lefts(copies: { bounds(): { min: { x: number } } }[]): number[] {
  return copies.map((c) => Math.round(c.bounds().min.x * 1e4) / 1e4);
}

describe("spacing modes", () => {
  it("treats spacing as centre-to-centre by default", () => {
    const { doc, src } = docWithBox();
    const copies = previewPatternCopies(doc, [src.id], {
      kind: "linear",
      params: { countX: 3, countY: 1, spacingX: 25, spacingY: 25 },
    });
    expect(lefts(copies)).toEqual([25, 50]);
  });

  it("adds the motif's own width when spacing is a gap", () => {
    const { doc, src } = docWithBox(10, 6);
    const copies = previewPatternCopies(doc, [src.id], {
      kind: "linear",
      params: { countX: 3, countY: 1, spacingX: 5, spacingY: 5, spacingMode: "gap" },
    });
    // 10 wide with a 5 gap steps by 15, not by 5.
    expect(lefts(copies)).toEqual([15, 30]);
  });

  it("tiles seamlessly at a gap of zero — copies touch, never overlap", () => {
    const { doc, src } = docWithBox(10, 6);
    const copies = previewPatternCopies(doc, [src.id], {
      kind: "linear",
      params: { countX: 3, countY: 1, spacingX: 0, spacingY: 0, spacingMode: "gap" },
    });
    expect(lefts(copies)).toEqual([10, 20]);
  });

  it("gaps the rows too", () => {
    const { doc, src } = docWithBox(10, 6);
    const copies = previewPatternCopies(doc, [src.id], {
      kind: "linear",
      params: { countX: 1, countY: 2, spacingX: 0, spacingY: 4, spacingMode: "gap" },
    });
    expect(copies).toHaveLength(1);
    expect(copies[0].bounds().min.y).toBeCloseTo(10); // 6 tall + 4 gap
  });

  // The reason gap is stored as a MODE rather than converted to a step when it
  // is typed. Converting would freeze the arithmetic at the size the motif
  // happened to be, and the tiling would quietly overlap after any edit.
  it("stays seamless when the motif is resized", () => {
    const { doc, src } = docWithBox(10, 6);
    const shape = {
      kind: "linear" as const,
      params: { countX: 2, countY: 1, spacingX: 0, spacingY: 0, spacingMode: "gap" as const },
    };
    expect(lefts(previewPatternCopies(doc, [src.id], shape))).toEqual([10]);

    (src as RectEntity).p1 = { x: 40, y: 6 }; // the motif grows
    expect(lefts(previewPatternCopies(doc, [src.id], shape))).toEqual([40]);
  });

  it("a committed gap pattern records the mode, not the resolved step", () => {
    const { doc, src } = docWithBox(10, 6);
    const pat = createLinearPattern(doc, [src.id], {
      countX: 2,
      countY: 1,
      spacingX: 5,
      spacingY: 0,
      spacingMode: "gap",
    });
    expect(pat.params.spacingX).toBe(5); // as typed
    expect(pat.params.spacingMode).toBe("gap");
    const copy = doc.entities.find((e) => e.id === pat.instanceIds[0][0]) as RectEntity;
    expect(copy.bounds().min.x).toBeCloseTo(15); // as built
  });
});
