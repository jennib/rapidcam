import { describe, it, expect } from "vitest";
import { previewHasCuts, previewStatusMessage } from "../src/cam/webglPreview";

describe("previewStatusMessage (3D preview overlay wording)", () => {
  it("says nothing when the block shows cuts", () => {
    expect(previewStatusMessage(true, false)).toBeNull();
    expect(previewStatusMessage(true, true)).toBeNull();
    // A thread on its own: the board note says the view cannot draw it.
    expect(previewStatusMessage(false, "not-drawn")).toBeNull();
  });

  it("gives a friendly next step (not an error) when there are no toolpaths", () => {
    const msg = previewStatusMessage(false, false);
    expect(msg).toMatch(/add a toolpath/i);
    expect(msg).toMatch(/carved/i);
    // The old wording wrongly blamed the user's geometry selection.
    expect(msg).not.toMatch(/geometry selection/i);
  });

  it("mentions lasered rather than carved when in laser mode", () => {
    const msg = previewStatusMessage(false, false, true);
    expect(msg).toMatch(/add a toolpath/i);
    expect(msg).toMatch(/lasered/i);
    expect(msg).not.toMatch(/carved/i);
  });

  it("counts a shallow cut as a cut: a 0.2mm drag-knife slit is not 'no material'", () => {
    const field = (cut: number) => {
      const data = new Float32Array(100).fill(10);
      data[42] = 10 - cut;
      return { data, stockT: 10 };
    };
    expect(previewHasCuts(field(0.2))).toBe(true);
    expect(previewHasCuts(field(0.05))).toBe(true);
    // Control: an untouched block (Float32 holds 10 exactly) has no cuts.
    expect(previewHasCuts(field(0))).toBe(false);
  });

  it("points at cut depth/geometry when toolpaths exist but remove nothing", () => {
    const msg = previewStatusMessage(false, true);
    expect(msg).toMatch(/remove no material/i);
    expect(msg).toMatch(/depth/i);
  });
});
