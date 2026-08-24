// @vitest-environment happy-dom
/**
 * How big is an SVG that doesn't say how big it is?
 *
 * Found by driving the import surface. DXF already stops and asks when a file
 * declares no units — its own comment explains why, "a silent 25.4x size
 * error" — but SVG guessed and told only the console. Measured across the
 * attribute combinations that reach it:
 *
 *   width="50mm" + viewBox   ->  50.00 mm   read from the file
 *   width="100px" + viewBox  ->  26.46 mm   read from the file
 *   width="100" + viewBox    ->  26.46 mm   read (unitless = px)
 *   viewBox only             -> 100.00 mm   GUESSED
 *   nothing at all           -> 100.00 mm   GUESSED
 *
 * The same geometry lands at 100 mm or 26.46 mm — 3.78x — depending on an
 * attribute nobody reads, and a viewBox with no width/height is the responsive
 * idiom every modern exporter writes, so it is the common case.
 */
import { describe, expect, it } from "vitest";
import { importSvg } from "../src/io/svgImport";
import { recommendSvgScale } from "../src/ui/importScaleDialog";
import type { Bounds } from "../src/model/entities";

const svg = (attrs: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" ${attrs}>` +
  `<rect x="0" y="0" width="100" height="80"/></svg>`;

function widthMm(text: string, opts?: { mmPerUnit?: number }): number {
  const { entities } = importSvg(text, opts);
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  for (const e of entities) {
    const b = e.bounds();
    min = Math.min(min, b.min.x);
    max = Math.max(max, b.max.x);
  }
  return max - min;
}
const bounds = (w: number, h: number): Bounds => ({ min: { x: 0, y: 0 }, max: { x: w, y: h } });

describe("a scale the file actually states", () => {
  it("uses physical width over the viewBox", () => {
    expect(widthMm(svg('width="50mm" height="40mm" viewBox="0 0 100 80"'))).toBeCloseTo(50, 6);
  });

  it("reads px at 96 dpi", () => {
    expect(widthMm(svg('width="100px" height="80px" viewBox="0 0 100 80"'))).toBeCloseTo(26.458, 2);
  });

  it("treats a unitless width as px, as CSS does", () => {
    expect(widthMm(svg('width="100" height="80" viewBox="0 0 100 80"'))).toBeCloseTo(26.458, 2);
  });

  it("does not ask about a file that stated its size", () => {
    // The positive control: if this reported `assumed` too, the prompt would
    // fire on every import and the flag would mean nothing.
    expect(importSvg(svg('width="50mm" height="40mm" viewBox="0 0 100 80"')).unitsAssumed).toBe(
      false,
    );
    expect(importSvg(svg('width="100px" height="80px" viewBox="0 0 100 80"')).unitsAssumed).toBe(
      false,
    );
  });
});

describe("a scale the file leaves out", () => {
  it("reports a viewBox-only file as assumed", () => {
    expect(importSvg(svg('viewBox="0 0 100 80"')).unitsAssumed).toBe(true);
  });

  it("reports a file with no size information at all as assumed", () => {
    expect(importSvg(svg("")).unitsAssumed).toBe(true);
  });

  it("still imports at 1 unit = 1 mm when nothing overrides it", () => {
    // Unchanged default, so a caller that ignores the flag behaves as before.
    expect(widthMm(svg('viewBox="0 0 100 80"'))).toBeCloseTo(100, 6);
  });

  it("honours the scale the user picks", () => {
    expect(widthMm(svg('viewBox="0 0 100 80"'), { mmPerUnit: 25.4 / 96 })).toBeCloseTo(26.458, 2);
  });
});

describe("which reading to recommend", () => {
  const area = { width: 400, height: 300 };

  it("prefers millimetres when the drawing would fit the machine", () => {
    expect(recommendSvgScale(bounds(100, 80), area)[0].id).toBe("mm");
  });

  it("prefers pixels when millimetres would not fit", () => {
    // A 1024x768 viewBox is over a metre wide read as mm — not what anyone
    // meant on a 400mm machine. Read as px it is 271mm, which fits.
    expect(recommendSvgScale(bounds(1024, 768), area)[0].id).toBe("px");
  });

  it("offers both readings either way, so a wrong guess costs one click", () => {
    expect(
      recommendSvgScale(bounds(100, 80), area)
        .map((o) => o.id)
        .sort(),
    ).toEqual(["mm", "px"]);
    expect(
      recommendSvgScale(bounds(1024, 768), area)
        .map((o) => o.id)
        .sort(),
    ).toEqual(["mm", "px"]);
  });

  it("measures the readings it offers", () => {
    const [mm, px] = recommendSvgScale(bounds(100, 80), area);
    expect(mm.mmPerUnit).toBe(1);
    expect(px.mmPerUnit).toBeCloseTo(25.4 / 96, 9);
  });
});
