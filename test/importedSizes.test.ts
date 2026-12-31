// @vitest-environment happy-dom
/**
 * Shapes that came in the wrong size or place with nothing said: a DXF ellipse ignored the
 * file's unit and the block it was in, and an SVG shape sized in inches or millimetres was
 * read as plain numbers.
 */
import { describe, expect, it, test } from "vitest";
import { importDxf } from "../src/io/dxfImport";
import { importSvg } from "../src/io/svgImport";
import { CircleEntity, EllipseEntity } from "../src/model/entities";

type Tags = (string | number)[];
const dxf = (units: number, entities: Tags, blocks: Tags = []): string =>
  [
    ...[0, "SECTION", 2, "HEADER", 9, "$INSUNITS", 70, units, 0, "ENDSEC"],
    ...(blocks.length ? [0, "SECTION", 2, "BLOCKS", ...blocks, 0, "ENDSEC"] : []),
    ...[0, "SECTION", 2, "ENTITIES", ...entities, 0, "ENDSEC", 0, "EOF"],
  ].join("\n");

/** Centre (1, 2), 3 long along x, half as wide. */
const ELLIPSE: Tags = [0, "ELLIPSE", 10, 1, 20, 2, 11, 3, 21, 0, 40, 0.5];
const CIRCLE: Tags = [0, "CIRCLE", 10, 1, 20, 2, 40, 3];

describe("a DXF ellipse", () => {
  test("in an inch file is as big as the circle beside it", () => {
    const { entities } = importDxf(dxf(1, [...ELLIPSE, ...CIRCLE]));
    const e = entities.find((x) => x instanceof EllipseEntity) as EllipseEntity;
    const c = entities.find((x) => x instanceof CircleEntity) as CircleEntity;
    expect(c.radius, "control").toBeCloseTo(3 * 25.4, 6);
    expect(e.rx).toBeCloseTo(3 * 25.4, 6);
    expect(e.ry).toBeCloseTo(1.5 * 25.4, 6);
    expect(e.center.x).toBeCloseTo(25.4, 6);
    expect(e.center.y).toBeCloseTo(50.8, 6);
  });

  test("in a block is moved, scaled and turned with it", () => {
    const block: Tags = [0, "BLOCK", 2, "B", 10, 0, 20, 0, ...ELLIPSE, 0, "ENDBLK"];
    const insert: Tags = [0, "INSERT", 2, "B", 10, 100, 20, 50, 41, 2, 42, 2, 50, 90];
    const { entities } = importDxf(dxf(4, insert, block));
    const e = entities[0] as EllipseEntity;
    expect(e).toBeInstanceOf(EllipseEntity);
    // (1, 2) twice as far out and turned a quarter: (-4, 2) from where the block is put.
    expect(e.center.x).toBeCloseTo(96, 6);
    expect(e.center.y).toBeCloseTo(52, 6);
    const b = e.bounds();
    expect(b.max.x - b.min.x).toBeCloseTo(2 * 1.5 * 2, 4);
    expect(b.max.y - b.min.y).toBeCloseTo(2 * 3 * 2, 4);
  });
});

describe("an SVG length that names its unit", () => {
  const size = (attrs: string, rect: string) => {
    const { entities, warnings } = importSvg(
      `<svg xmlns="http://www.w3.org/2000/svg" ${attrs}><rect ${rect}/></svg>`,
    );
    const b = entities[0].bounds();
    return { w: b.max.x - b.min.x, h: b.max.y - b.min.y, warnings };
  };

  it("is that size when the file has a real size and no viewBox", () => {
    const { w, h } = size('width="100mm" height="100mm"', 'width="1in" height="10mm"');
    expect(w).toBeCloseTo(25.4, 4);
    expect(h).toBeCloseTo(10, 4);
  });

  it("a plain number is a CSS pixel when the file has a size and no viewBox, as a browser draws it", () => {
    for (const attrs of ['width="960" height="960"', 'width="100mm" height="100mm"', 'width="10in"']) {
      const { w, h } = size(attrs, 'width="96" height="48"');
      expect(w, attrs).toBeCloseTo(25.4, 4);
      expect(h, attrs).toBeCloseTo(12.7, 4);
    }
    // The same drawing, saying the same thing with a viewBox.
    const same = size('width="960" height="960" viewBox="0 0 960 960"', 'width="96" height="48"');
    expect(same.w).toBeCloseTo(25.4, 4);
  });

  it("is that size when the viewBox is in CSS pixels", () => {
    const px = 'width="960px" height="960px" viewBox="0 0 960 960"';
    const { w, h } = size(px, 'width="1in" height="2.54cm"');
    expect(w).toBeCloseTo(25.4, 4);
    expect(h).toBeCloseTo(25.4, 4);
  });

  it("follows the viewBox's own scale, as a browser draws it", () => {
    // 10 user units are 100 mm here, and an inch is 96 user units: 960 mm.
    const { w } = size('width="100mm" height="100mm" viewBox="0 0 10 10"', 'width="1in" height="1"');
    expect(w).toBeCloseTo(960, 3);
  });

  it("takes points, picas and a percentage of the drawing", () => {
    const px = 'width="960px" height="480px" viewBox="0 0 960 480"';
    expect(size(px, 'width="72pt" height="6pc"').w).toBeCloseTo(25.4, 4);
    expect(size(px, 'width="72pt" height="6pc"').h).toBeCloseTo(25.4, 4);
    expect(size(px, 'width="50%" height="50%"').w).toBeCloseTo(127, 4);
    expect(size(px, 'width="50%" height="50%"').h).toBeCloseTo(63.5, 4);
  });

  it("says so when it does not know the unit", () => {
    const { warnings } = size('width="100mm" height="100mm"', 'width="3em" height="1"');
    expect(warnings.some((x) => x.includes('"em"'))).toBe(true);
  });

  it("control: plain numbers and px are what they were", () => {
    const px = 'width="960px" height="960px" viewBox="0 0 960 960"';
    const { w, h, warnings } = size(px, 'width="96" height="96px"');
    expect(w).toBeCloseTo(25.4, 4);
    expect(h).toBeCloseTo(25.4, 4);
    expect(warnings).toEqual([]);
  });
});
