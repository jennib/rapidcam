// @vitest-environment happy-dom
/**
 * Where an import is put.
 *
 * Found by importing an SVG into a brand-new project the way a newcomer would: an
 * 80 x 50 mm plate arrived in the corner of the SHEET, entirely outside the stock
 * blank (inset and centred on the sheet to leave room for clamps). A toolpath on it
 * would have cut nothing, and nothing said why. Imports are now centred on the
 * material, which is the one placement that always works for something smaller than
 * the blank, including an outside profile (the cutter runs a tool diameter past the
 * line, so a part flush with the stock's edge sends it off the stock).
 */
import { describe, expect, it } from "vitest";
import { selectionBounds } from "../src/core/transform";
import { centerOn } from "../src/io/placement";
import { importSvg } from "../src/io/svgImport";

const SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="80mm" height="50mm" viewBox="0 0 80 50">
  <rect x="1" y="1" width="78" height="48"/>
  <circle cx="15" cy="25" r="5"/>
  <ellipse cx="40" cy="25" rx="8" ry="4"/>
  <line x1="10" y1="10" x2="30" y2="12"/>
  <polyline points="50,10 60,20 70,10" fill="none"/>
  <path d="M10,40 C20,30 30,30 40,40 C50,50 60,50 70,40" fill="none"/>
</svg>`;

const STOCK = { x: 50, y: 25, width: 200, height: 150 };

const centre = (es: ReturnType<typeof importSvg>["entities"]) => {
  const b = selectionBounds(es)!;
  return { x: (b.min.x + b.max.x) / 2, y: (b.min.y + b.max.y) / 2 };
};

describe("centerOn", () => {
  it("puts the middle of the drawing on the middle of the stock", () => {
    const { entities } = importSvg(SVG);
    centerOn(entities, STOCK);
    const c = centre(entities);
    expect(c.x).toBeCloseTo(STOCK.x + STOCK.width / 2, 6);
    expect(c.y).toBeCloseTo(STOCK.y + STOCK.height / 2, 6);
  });

  it("leaves a drawing smaller than the stock wholly inside it, with room all round", () => {
    const { entities } = importSvg(SVG);
    centerOn(entities, STOCK);
    const b = selectionBounds(entities)!;
    expect(b.min.x).toBeGreaterThan(STOCK.x);
    expect(b.min.y).toBeGreaterThan(STOCK.y);
    expect(b.max.x).toBeLessThan(STOCK.x + STOCK.width);
    expect(b.max.y).toBeLessThan(STOCK.y + STOCK.height);
    // Room all round is what an outside profile needs: at least a 6 mm cutter's
    // diameter past the line on every side.
    expect(b.min.x - STOCK.x).toBeGreaterThanOrEqual(6);
    expect(STOCK.x + STOCK.width - b.max.x).toBeGreaterThanOrEqual(6);
    expect(b.min.y - STOCK.y).toBeGreaterThanOrEqual(6);
    expect(STOCK.y + STOCK.height - b.max.y).toBeGreaterThanOrEqual(6);
  });

  it("moves every entity, of every kind, by the SAME shift, so the drawing keeps its shape", () => {
    const before = importSvg(SVG).entities.map((e) => e.bounds());
    const { entities } = importSvg(SVG);
    expect(entities.length).toBeGreaterThanOrEqual(6); // rect, circle, ellipse, line, polyline, path
    const shift = centerOn(entities, STOCK)!;
    entities.forEach((e, i) => {
      const a = before[i];
      const b = e.bounds();
      const kind = e.constructor.name;
      expect(b.min.x - a.min.x, `${kind} min.x`).toBeCloseTo(shift.dx, 6);
      expect(b.min.y - a.min.y, `${kind} min.y`).toBeCloseTo(shift.dy, 6);
      expect(b.max.x - a.max.x, `${kind} max.x`).toBeCloseTo(shift.dx, 6);
      expect(b.max.y - a.max.y, `${kind} max.y`).toBeCloseTo(shift.dy, 6);
    });
  });

  it("does not change the size of the drawing", () => {
    const { entities } = importSvg(SVG);
    const a = selectionBounds(entities)!;
    centerOn(entities, STOCK);
    const b = selectionBounds(entities)!;
    expect(b.max.x - b.min.x).toBeCloseTo(a.max.x - a.min.x, 6);
    expect(b.max.y - b.min.y).toBeCloseTo(a.max.y - a.min.y, 6);
  });

  it("is a no-op when it is already centred, and reports no shift", () => {
    const { entities } = importSvg(SVG);
    centerOn(entities, STOCK);
    const again = centerOn(entities, STOCK)!;
    expect(Math.abs(again.dx)).toBeLessThan(1e-9);
    expect(Math.abs(again.dy)).toBeLessThan(1e-9);
  });

  it("centres a drawing larger than the stock too, overflowing equally on both sides", () => {
    const { entities } = importSvg(SVG);
    centerOn(entities, { x: 0, y: 0, width: 40, height: 20 });
    const b = selectionBounds(entities)!;
    expect(b.min.x).toBeLessThan(0);
    expect(b.max.x - 40).toBeCloseTo(-b.min.x, 6);
    expect(b.max.y - 20).toBeCloseTo(-b.min.y, 6);
  });

  it("is a drawing's own affair: where the file put it makes no difference", () => {
    // Same artwork, drawn far from the viewBox origin, ends up in the same place.
    const far = `<svg xmlns="http://www.w3.org/2000/svg" width="80mm" height="50mm" viewBox="0 0 80 50">
      <g transform="translate(500 300)"><rect x="1" y="1" width="78" height="48"/></g></svg>`;
    const near = `<svg xmlns="http://www.w3.org/2000/svg" width="80mm" height="50mm" viewBox="0 0 80 50">
      <rect x="1" y="1" width="78" height="48"/></svg>`;
    const a = importSvg(far).entities;
    const b = importSvg(near).entities;
    centerOn(a, STOCK);
    centerOn(b, STOCK);
    expect(centre(a).x).toBeCloseTo(centre(b).x, 6);
    expect(centre(a).y).toBeCloseTo(centre(b).y, 6);
  });

  it("moves along one axis only when the drawing is already centred on the other", () => {
    // Whole numbers throughout, so the "already centred" axis is EXACTLY zero and a
    // guard that wants both axes non-zero would skip the real shift on the other.
    const box = `<svg xmlns="http://www.w3.org/2000/svg" width="80mm" height="50mm" viewBox="0 0 80 50"><rect x="0" y="0" width="80" height="50"/></svg>`;
    const a = importSvg(box).entities;
    const shiftY = centerOn(a, { x: 0, y: 0, width: 80, height: 100 })!;
    expect(shiftY.dx).toBe(0);
    expect(shiftY.dy).toBe(25);
    expect(selectionBounds(a)!.min.y).toBe(25);

    const b = importSvg(box).entities;
    const shiftX = centerOn(b, { x: 0, y: 0, width: 200, height: 50 })!;
    expect(shiftX.dy).toBe(0);
    expect(shiftX.dx).toBe(60);
    expect(selectionBounds(b)!.min.x).toBe(60);
  });

  it("returns null for nothing to place", () => {
    expect(centerOn([], STOCK)).toBeNull();
  });
});
