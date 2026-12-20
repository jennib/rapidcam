// @vitest-environment happy-dom
/**
 * Why the nest left a part behind. With "Keep grain direction" ticked, a
 * 900 × 250 panel drawn upright was refused on a 1219 × 610 sheet as "bigger
 * than the sheet". It isn't: it fits lying down, and grain lock forbids that.
 * The message must name the real reason.
 */
import { describe, expect, it } from "vitest";
import { nestParts } from "../src/cam/nest/nestEngine";
import { leftOverNotes } from "../src/ui/nestDialog";

const panel = (id: string, w: number, h: number) => ({
  id,
  shape: {
    outer: [
      { x: 0, y: 0 },
      { x: w, y: 0 },
      { x: w, y: h },
      { x: 0, y: h },
    ],
    holes: [],
  },
});
const sheet = { sheetW: 1219, sheetH: 610, spacing: 6, margin: 10 };

describe("the nest's left-over message", () => {
  it("names grain lock when the parts would fit turned", () => {
    const items = [panel("a", 250, 900), panel("b", 250, 900), panel("small", 100, 100)];
    const res = nestParts(items, { ...sheet, rotations: [0, 180] });
    const notes = leftOverNotes(res, true);
    expect(notes).toHaveLength(1);
    expect(notes[0]).toContain("2 parts");
    expect(notes[0]).toContain("Keep grain direction");
    expect(notes[0]).not.toMatch(/bigger than the sheet/);
  });

  it("still says 'bigger than the sheet' for a part that is, and keeps the two apart", () => {
    const items = [panel("upright", 250, 900), panel("huge", 2440, 1220)];
    const res = nestParts(items, { ...sheet, rotations: [0, 180] });
    const notes = leftOverNotes(res, true);
    expect(notes).toHaveLength(2);
    expect(notes[0]).toContain("1 part fits");
    expect(notes[1]).toMatch(/1 part is bigger than the sheet/);
  });

  it("without grain lock, a part that may not turn is blamed on its pattern", () => {
    const res = nestParts([{ ...panel("p", 250, 900), rotations: [0] }], {
      ...sheet,
      rotations: [0, 90, 180, 270],
    });
    const notes = leftOverNotes(res, false);
    expect(notes).toHaveLength(1);
    expect(notes[0]).toContain("pattern");
    expect(notes[0]).not.toContain("Keep grain direction");
  });
});
