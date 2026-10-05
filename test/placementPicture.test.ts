/**
 * Where a PICTURE lands, as opposed to a drawing.
 *
 * Found by dropping a photo onto a new 120 x 120 mm laser project: it arrived 132 x 132 mm,
 * bigger than the blank, because pictures were sized at 60% of the SHEET (the whole work
 * area before the stock became a smaller blank inside a bigger sheet, to leave room for
 * clamps). The first export then ended in "85,546 moves travel outside the stock".
 *
 * A picture now fits the material, whatever its shape and wherever the stock sits.
 */
import { describe, expect, it } from "vitest";
import { fitPicture, placementTarget, type Rect } from "../src/io/placement";

const STOCK: Rect = { x: 50, y: 50, width: 120, height: 120 };

describe("placementTarget", () => {
  it("is the stock when there is one", () => {
    expect(placementTarget({ stockRect: STOCK, canvas: { width: 220, height: 220 } })).toEqual(
      STOCK,
    );
  });

  it("is the whole canvas when there is no separate blank (a rotary job's surface)", () => {
    expect(placementTarget({ stockRect: null, canvas: { width: 300, height: 90 } })).toEqual({
      x: 0,
      y: 0,
      width: 300,
      height: 90,
    });
  });
});

describe("fitPicture", () => {
  it("the case that was shipped: a square picture on a 120 mm blank is 96 mm, not 132", () => {
    const fit = fitPicture(480, 480, STOCK);
    expect(fit.width).toBeCloseTo(96, 9);
    expect(fit.height).toBeCloseTo(96, 9);
    // And it sits in the middle of the BLANK, which is not the middle of the sheet's corner.
    expect(fit.x).toBeCloseTo(62, 9);
    expect(fit.y).toBeCloseTo(62, 9);
  });

  it("keeps a wide picture's aspect, longer side first", () => {
    const fit = fitPicture(480, 240, STOCK);
    expect(fit.width).toBeCloseTo(96, 9);
    expect(fit.height).toBeCloseTo(48, 9);
    expect(fit.x + fit.width / 2).toBeCloseTo(110, 9);
    expect(fit.y + fit.height / 2).toBeCloseTo(110, 9);
  });

  it("keeps a tall picture's aspect, longer side first", () => {
    const fit = fitPicture(240, 480, STOCK);
    expect(fit.width).toBeCloseTo(48, 9);
    expect(fit.height).toBeCloseTo(96, 9);
  });

  it("is sized from the SMALLER side of a blank that is not square, so it fits both", () => {
    const strip: Rect = { x: 10, y: 20, width: 300, height: 100 };
    const fit = fitPicture(400, 400, strip);
    expect(fit.width).toBeCloseTo(80, 9); // 0.8 of 100, not of 300
    expect(fit.y).toBeGreaterThanOrEqual(strip.y);
    expect(fit.y + fit.height).toBeLessThanOrEqual(strip.y + strip.height);
  });

  it("always fits inside the target, and is centred, for every shape and every blank", () => {
    const targets: Rect[] = [
      STOCK,
      { x: 0, y: 0, width: 300, height: 90 },
      { x: 12.5, y: 7.25, width: 41, height: 240 },
      { x: 0, y: 0, width: 20, height: 20 },
    ];
    for (const target of targets) {
      for (const [w, h] of [
        [1, 1],
        [4, 3],
        [3, 4],
        [16, 9],
        [9, 16],
        [1000, 10],
        [10, 1000],
      ]) {
        const f = fitPicture(w, h, target);
        const label = `${w}x${h} on ${target.width}x${target.height}`;
        expect(f.x, label).toBeGreaterThanOrEqual(target.x - 1e-9);
        expect(f.y, label).toBeGreaterThanOrEqual(target.y - 1e-9);
        expect(f.x + f.width, label).toBeLessThanOrEqual(target.x + target.width + 1e-9);
        expect(f.y + f.height, label).toBeLessThanOrEqual(target.y + target.height + 1e-9);
        expect(f.x + f.width / 2, label).toBeCloseTo(target.x + target.width / 2, 9);
        expect(f.y + f.height / 2, label).toBeCloseTo(target.y + target.height / 2, 9);
        expect(f.width / f.height, `${label} keeps its aspect`).toBeCloseTo(w / h, 6);
      }
    }
  });

  it("follows the fraction when it is asked for another", () => {
    expect(fitPicture(100, 100, STOCK, 0.5).width).toBeCloseTo(60, 9);
    expect(fitPicture(100, 100, STOCK, 1).width).toBeCloseTo(120, 9);
  });

  it("moves with the blank: the same picture on a blank elsewhere lands elsewhere", () => {
    const a = fitPicture(100, 100, STOCK);
    const b = fitPicture(100, 100, { ...STOCK, x: 200, y: 300 });
    expect(b.x - a.x).toBeCloseTo(150, 9);
    expect(b.y - a.y).toBeCloseTo(250, 9);
    expect(b.width).toBeCloseTo(a.width, 9);
  });
});
