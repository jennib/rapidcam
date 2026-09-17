import { describe, it, expect } from "vitest";
import { CADDocument } from "../src/model/document";
import { RectEntity, RasterImageEntity } from "../src/model/entities";
import { DEFAULTS, type CAMOperation } from "../src/cam/types";
import { estimateNeedsImagePixels } from "../src/cam/gcode";

/**
 * Whether estimating an operation's run time needs the raster PIXELS.
 *
 * It decides what `gcodeWorkerClient` puts in the estimate payload, and the
 * saving is the point: a mill relief's estimate reads its image entity's
 * millimetre size and never looks inside it, so megabytes of base64 can be left
 * out — main-thread work measured at 159ms for a 2000x2000 image and 324ms at
 * 3000x3000, all of which goes away rather than moving somewhere else.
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

function doc() {
  const d = new CADDocument({ width: 400, height: 300 });
  const rect = d.add(new RectEntity({ x: 0, y: 0 }, { x: 40, y: 20 }));
  const image = d.add(new RasterImageEntity("img-1", { x: 0, y: 0 }, 50, 50));
  return { d, rect, image };
}

describe("estimateNeedsImagePixels", () => {
  it("says no when the op names no image at all", () => {
    const { d, rect } = doc();
    expect(estimateNeedsImagePixels(op({ type: "profile", entityIds: [rect.id] }), d)).toBe(false);
  });

  it("says no for a relief, whose estimate is analytic", () => {
    // The saving this exists for: the estimate reads the image's millimetre
    // size, so the pixels never cross to the worker. The control for the case
    // below — an image in the op is NOT on its own a reason to send pixels.
    const { d, image } = doc();
    expect(estimateNeedsImagePixels(op({ type: "engrave", entityIds: [image.id] }), d)).toBe(false);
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
