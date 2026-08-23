// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { getImageEntry, registerEmbeddedImage } from "../src/core/imageManager";
import { exportSvg } from "../src/io/svgExport";
import { CADDocument } from "../src/model/document";
import { LineEntity, PointEntity, RasterImageEntity } from "../src/model/entities";

/**
 * SVG export reports what it cannot carry.
 *
 * `exportSvg(doc): string` had no warnings channel, so dropping points and
 * images was not a decision — it was **unsayable**. `exportDxf` returned
 * `{ dxf, warnings }` and had had the concept all along, warning "N images
 * skipped — DXF has no raster mapping"; `projectManager` toasts it. The two
 * export paths sat in the same directory disagreeing about whether a user
 * deserves to know they lost geometry.
 *
 * The two losses are NOT treated the same, and that is the point:
 *
 *  - **Images are now exported.** SVG does have a raster representation —
 *    `<image href="data:…">` — and this exporter's own header promises the file
 *    "will render at the correct physical size" in a browser or Inkscape, which
 *    it cannot do while silently discarding half the document.
 *  - **Points are still not exported, but are now counted and reported.** A
 *    thumbnail can stand a point in as a circle because a thumbnail is looked
 *    at; an exported SVG is routinely fed to a cutter, where a stand-in circle
 *    would be CUT — geometry the design does not contain. Losing it loudly
 *    beats inventing it, and DXF keeps points properly, so the warning can name
 *    the lossless route.
 */

const IMG = "svg-export-img";
registerEmbeddedImage({
  id: IMG,
  name: "swatch",
  width: 2,
  height: 2,
  data: btoa(String.fromCharCode(0, 255, 255, 0)),
});

/** Stand in for the canvas happy-dom cannot provide, with a real PNG data URI. */
const FAKE_PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

function withCanvas<T>(fn: () => T): T {
  const entry = getImageEntry(IMG) as { canvas?: unknown } | null;
  if (entry) entry.canvas = { toDataURL: () => FAKE_PNG };
  try {
    return fn();
  } finally {
    if (entry) entry.canvas = undefined;
  }
}

function docWith(...entities: (LineEntity | PointEntity | RasterImageEntity)[]): CADDocument {
  const doc = new CADDocument({ width: 200, height: 150 });
  for (const e of entities) doc.add(e);
  return doc;
}

describe("points", () => {
  it("are reported as lost rather than dropped in silence", () => {
    const doc = docWith(
      new LineEntity({ x: 0, y: 0 }, { x: 50, y: 0 }),
      new PointEntity({ x: 30, y: 40 }),
      new PointEntity({ x: 60, y: 40 }),
    );
    const { svg, warnings } = exportSvg(doc);

    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("2 points not exported");
    expect(warnings[0]).toContain("DXF"); // names the lossless route
    // And nothing was invented in their place — a circle here would be CUT.
    expect(svg).not.toMatch(/<circle/);
    // Positive control: the line that CAN be carried still is.
    expect(svg).toMatch(/<line /);
  });

  it("a document with no points warns about nothing", () => {
    const { warnings } = exportSvg(docWith(new LineEntity({ x: 0, y: 0 }, { x: 50, y: 0 })));
    expect(warnings).toEqual([]);
  });
});

describe("images", () => {
  it("are embedded as an <image> with the pixels inline", () => {
    const doc = docWith(new RasterImageEntity(IMG, { x: 20, y: 30 }, 40, 25, 0));
    const { svg, warnings } = withCanvas(() => exportSvg(doc));

    expect(warnings).toEqual([]);
    expect(svg).toContain("<image ");
    expect(svg).toContain('href="data:image/png;base64,');
    // Y-flipped placement: canvas height 150, image top at 150-(30+25) = 95.
    expect(svg).toMatch(/<image x="20" y="95" width="40" height="25"/);
  });

  it("a rotated, flipped image mirrors in its own frame then rotates about its anchor", () => {
    const img = new RasterImageEntity(IMG, { x: 20, y: 30 }, 40, 25, Math.PI / 2);
    img.flipX = true;
    const { svg } = withCanvas(() => exportSvg(docWith(img)));

    const tf = /transform="([^"]+)"/.exec(svg)?.[1] ?? "";
    // Right-to-left in SVG: the scale applies first (in the box's own frame),
    // the rotate second (about the bottom-left anchor at y = 150-30 = 120).
    expect(tf).toMatch(/^rotate\(-90, 20, 120\)/);
    expect(tf).toContain("scale(-1, 1)");
    expect(tf.indexOf("rotate")).toBeLessThan(tf.indexOf("scale"));
  });

  it("says so when the pixels cannot be embedded", () => {
    // No canvas — a headless run, or a browser that refused toDataURL. The
    // export must still succeed and account for the loss rather than throw.
    const doc = docWith(new RasterImageEntity(IMG, { x: 20, y: 30 }, 40, 25, 0));
    const { svg, warnings } = exportSvg(doc);

    expect(svg).not.toContain("<image ");
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("1 image skipped");
  });
});
