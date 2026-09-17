// @vitest-environment happy-dom

/**
 * SVG import reports what it approximated or dropped.
 *
 * `importSvg` had no warnings channel at all, so `<ellipse>` was skipped on a
 * bare `console.warn` and the user cut a part with a feature missing (#238).
 * The DXF importer has always collected warnings and the SVG *exporter* reports
 * its own losses; this was the one path with nowhere to report to.
 *
 * The silence half matters as much as the noise half: a clean file must import
 * with an empty list, or the toast becomes something people learn to ignore.
 */

import { describe, expect, it } from "vitest";
import { importSvg } from "../src/io/svgImport";
import { EllipseEntity, PolylineEntity } from "../src/model/entities";

const svg = (body: string): string =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="100mm" viewBox="0 0 100 100">${body}</svg>`;

describe("SVG import warnings", () => {
  it("says nothing about a file it read exactly", () => {
    const r = importSvg(
      svg(`<rect x="10" y="10" width="20" height="20"/><circle cx="50" cy="50" r="10"/>`),
    );
    expect(r.entities).toHaveLength(2);
    expect(r.warnings).toEqual([]);
  });

  it("imports an <ellipse> EXACTLY, with nothing to report", () => {
    // History, because this line moved twice. Originally the element was
    // DROPPED in silence (#238). Then it was tessellated to a polyline and the
    // approximation reported. Now there is a real ellipse entity to hold it
    // (#243), so it arrives exact — and an exact import has nothing to warn
    // about, which is why the warning assertion became its absence.
    const r = importSvg(
      svg(`<rect x="10" y="10" width="20" height="20"/><ellipse cx="50" cy="50" rx="30" ry="15"/>`),
    );
    expect(r.entities).toHaveLength(2);

    const el = r.entities.find((e): e is EllipseEntity => e instanceof EllipseEntity);
    expect(el, "the ellipse should arrive as a real EllipseEntity").toBeDefined();
    // The right SIZE, not merely the right type: rx/ry swapped, or a diameter
    // read as a radius, would satisfy the type check above.
    expect(el?.rx).toBeCloseTo(30, 3);
    expect(el?.ry).toBeCloseTo(15, 3);

    expect(r.warnings).toEqual([]);
  });

  it("still approximates an ellipse a non-uniform transform has sheared", () => {
    // The one case no ellipse entity can hold — and the control proving the
    // branch above is a real decision rather than the only path.
    const r = importSvg(
      svg(`<g transform="scale(2,1)"><ellipse cx="25" cy="50" rx="10" ry="6"/></g>`),
    );
    expect(r.entities.some((e) => e instanceof PolylineEntity)).toBe(true);
    expect(r.entities.some((e) => e instanceof EllipseEntity)).toBe(false);
    expect(r.warnings.join(" ")).toMatch(/non-uniform/i);
  });

  it("drops an ellipse with no radius without inventing a warning", () => {
    const r = importSvg(svg(`<ellipse cx="50" cy="50" rx="0" ry="15"/>`));
    expect(r.entities).toEqual([]);
    expect(r.warnings).toEqual([]);
  });

  it("reports a rounded rect's lost corner radii", () => {
    const r = importSvg(svg(`<rect x="10" y="10" width="20" height="20" rx="3"/>`));
    expect(r.entities).toHaveLength(1);
    expect(r.warnings.join(" ")).toMatch(/corner radii/i);
  });

  it("reports a circle squashed into an ellipse by a non-uniform transform", () => {
    const r = importSvg(svg(`<g transform="scale(2,1)"><circle cx="25" cy="50" r="10"/></g>`));
    expect(r.warnings.join(" ")).toMatch(/non-uniform/i);
  });

  it("collapses a warning repeated across many elements into one counted line", () => {
    // One real file carried an unsupported transform term on each of 104
    // <path> elements. 104 identical lines in a toast is the same as none.
    const many = Array.from(
      { length: 5 },
      (_, i) => `<rect x="${i * 10}" y="10" width="5" height="5" rx="1"/>`,
    ).join("");
    const r = importSvg(svg(many));
    expect(r.warnings).toHaveLength(1);
    expect(r.warnings[0]).toMatch(/×5/);
  });

  it("reports a document it could not parse at all", () => {
    const r = importSvg("this is not svg");
    expect(r.entities).toEqual([]);
    expect(r.warnings).not.toEqual([]);
  });
});
