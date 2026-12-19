import { describe, it, expect } from "vitest";
import { CADDocument } from "../src/model/document";
import { RectEntity, RasterImageEntity } from "../src/model/entities";
import { DEFAULTS, type CAMOperation } from "../src/cam/types";
import { estimateNeedsImagePixels } from "../src/cam/gcode";
import { RELIEF_CARD_PROGRAM_BUDGET_MM, reliefRasterLengthMM } from "../src/cam/reliefEstimate";

/**
 * Whether estimating an operation's run time needs the raster PIXELS.
 *
 * It decides what `gcodeWorkerClient` puts in the estimate payload, and the
 * saving is the point: a mill relief past the card's budget is quoted from its
 * image entity's millimetre size and never looks inside it, so megabytes of
 * base64 can be left out. (A smaller relief is posted since #400 and needs them.)
 *
 * It had no test. Found while checking whether the comments in this repo that
 * assert an invariant are actually true: this one claimed the predicate answers
 * true "exactly when `estimateOpSeconds` falls through to `generateGCode` with
 * an image in play", and an `inlay` never reaches `generateGCode` at all — it is
 * answered by `generateInlayPrograms` first.
 *
 * The CODE was right and the claim was too narrow, which is the less obvious of
 * the two ways prose and behaviour come apart. `reliefImageIds` asks what
 * entities the op NAMES rather than which branch the estimator took, so the
 * inlay branch is covered without knowing about it. That is the property worth
 * pinning, because it is what survives a new op type growing its own path.
 *
 * A wrong answer is safe in one direction only, and the tests below are ordered
 * by it: saying false when pixels were needed makes the generator throw, the
 * worker report `seconds: null`, and the card keep its placeholder — a missing
 * time, never a wrong one. Saying true unnecessarily only ships bytes.
 */

function op(over: Partial<CAMOperation>): CAMOperation {
  return {
    ...DEFAULTS,
    id: "o1",
    name: "o",
    type: "profile",
    entityIds: [],
    ...over,
  } as CAMOperation;
}

/** At 50 mm the card posts a relief on this image; at 800 mm it is past the budget. */
function doc(imageMM = 50) {
  const d = new CADDocument({ width: 900, height: 900 });
  const rect = d.add(new RectEntity({ x: 0, y: 0 }, { x: 40, y: 20 }));
  const image = d.add(new RasterImageEntity("img-1", { x: 0, y: 0 }, imageMM, imageMM));
  return { d, rect, image };
}

describe("estimateNeedsImagePixels", () => {
  it("says no when the op names no image at all", () => {
    const { d, rect } = doc();
    expect(estimateNeedsImagePixels(op({ type: "profile", entityIds: [rect.id] }), d)).toBe(false);
  });

  it("says no for a relief past the card's budget, whose estimate is the formula", () => {
    // The saving this exists for: the estimate reads the image's millimetre
    // size, so the pixels never cross to the worker. The control for the cases
    // below — an image in the op is NOT on its own a reason to send pixels.
    const { d, image } = doc(800);
    const relief = op({ type: "engrave", entityIds: [image.id] });
    expect(reliefRasterLengthMM(relief, d)).toBeGreaterThan(RELIEF_CARD_PROGRAM_BUDGET_MM);
    expect(estimateNeedsImagePixels(relief, d)).toBe(false);
  });

  it("says yes for a relief within the budget: the card posts its program (#400)", () => {
    const { d, image } = doc();
    const relief = op({ type: "engrave", entityIds: [image.id] });
    expect(reliefRasterLengthMM(relief, d)).toBeLessThanOrEqual(RELIEF_CARD_PROGRAM_BUDGET_MM);
    expect(estimateNeedsImagePixels(relief, d)).toBe(true);
  });

  it("says yes when the analytic estimator declines and an image is named", () => {
    // A pocket over an image has no analytic path, so the estimate really does
    // generate the program and really does need the pixels.
    const { d, image } = doc();
    expect(estimateNeedsImagePixels(op({ type: "pocket", entityIds: [image.id] }), d)).toBe(true);
  });

  it("covers an inlay, which never reaches generateGCode", () => {
    // The case the old docblock's wording excluded. `estimateOpSeconds` answers
    // an inlay with `generateInlayPrograms` before the relief check, so nothing
    // about "falls through to generateGCode" describes it — and the predicate
    // is still right, because it asks about the op's ENTITIES.
    const { d, rect, image } = doc();
    expect(estimateNeedsImagePixels(op({ type: "inlay", entityIds: [rect.id] }), d)).toBe(false);
    expect(
      estimateNeedsImagePixels(op({ type: "inlay", entityIds: [rect.id, image.id] }), d),
      "an image named by the op is reported whatever branch estimates it",
    ).toBe(true);
  });

  it("ignores an image the op does not name", () => {
    // Entity-scoped, not document-scoped. A document with an imported photo in
    // it must not make every profile op ship the pixels.
    const { d, rect } = doc(); // the document HAS an image; this op does not use it
    expect(estimateNeedsImagePixels(op({ type: "pocket", entityIds: [rect.id] }), d)).toBe(false);
  });
});
