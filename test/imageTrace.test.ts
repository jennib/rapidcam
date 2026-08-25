/**
 * Contour tracing from images and depth maps.
 *
 * Two things these tests exist to stop, both of which shipped past a green suite
 * once already:
 *
 * - **A symmetric fixture cannot see an orientation bug.** Every original fixture
 *   here was symmetric about both axes, so "row 0 = top", flipX and flipY were
 *   all unfalsifiable. The shapes below are asymmetric on purpose.
 * - **A loose assertion hides the defect it straddles.** `4..6 vertices` for a
 *   traced rectangle passed while RDP left a spurious mid-edge vertex on every
 *   loop. The count is exact now.
 */
import { describe, expect, it } from "vitest";
import {
  coverageSmoothingTolMM,
  defaultSmoothingTolMM,
  suggestThreshold,
  traceImageOutline,
} from "../src/cam/imageTrace";
import { stlHeightfield } from "../src/cam/stlHeightfield";
import { parseSTL } from "../src/io/stlImport";
import { binarySTL, hemisphere, steppedBlock, type Tri } from "./stlFixtures";

/** `#` = solid, anything else = background. Row 0 is the TOP of the image. */
function grid(rows: string[]): { gray: Uint8Array; w: number; h: number } {
  const h = rows.length;
  const w = rows[0].length;
  const gray = new Uint8Array(w * h);
  rows.forEach((r, y) => {
    [...r].forEach((c, x) => {
      gray[y * w + x] = c === "#" ? 255 : 0;
    });
  });
  return { gray, w, h };
}

const box10 = { position: { x: 0, y: 0 }, widthMM: 10, heightMM: 10 };
const centroid = (pts: { x: number; y: number }[]) => ({
  x: pts.reduce((s, p) => s + p.x, 0) / pts.length,
  y: pts.reduce((s, p) => s + p.y, 0) / pts.length,
});

describe("silhouette extraction", () => {
  it("traces a rectangle as exactly four vertices", () => {
    const w = 20;
    const h = 20;
    const gray = new Uint8Array(w * h);
    for (let r = 5; r < 15; r++) for (let c = 5; c < 15; c++) gray[r * w + c] = 200;

    const loops = traceImageOutline(
      gray,
      w,
      h,
      { position: { x: 0, y: 0 }, widthMM: 200, heightMM: 200 },
      { threshold: 1, mode: "outer", smoothTolMM: 0.1 },
    );

    expect(loops.length).toBe(1);
    expect(loops[0].isOuter).toBe(true);
    expect(loops[0].areaMM2).toBeCloseTo(10000, 1); // 10x10 cells at 10mm each
    // A rectangle has four corners. Not "four to six" — the two extra were RDP
    // pinning the arbitrary start and end of the ring.
    expect(loops[0].points.length).toBe(4);
  });

  it("puts pixel row 0 at the TOP of the image in world space", () => {
    // Subject fills the top-left quadrant only: no symmetry to hide behind.
    const { gray, w, h } = grid(["##..", "##..", "....", "...."]);
    const loops = traceImageOutline(gray, w, h, box10, {
      threshold: 1,
      mode: "outer",
      smoothTolMM: 0.01,
      minAreaMM2: 0,
    });

    expect(loops.length).toBe(1);
    expect(loops[0].points.length).toBe(4);
    // Top-left of the IMAGE is low x, high y in CAD world coordinates.
    const c = centroid(loops[0].points);
    expect(c.x).toBeCloseTo(2.5, 6);
    expect(c.y).toBeCloseTo(7.5, 6);
  });

  it("mirrors the outline with flipX and flipY", () => {
    const { gray, w, h } = grid(["##..", "##..", "....", "...."]);
    const trace = (flipX: boolean, flipY: boolean) =>
      centroid(
        traceImageOutline(
          gray,
          w,
          h,
          { ...box10, flipX, flipY },
          { threshold: 1, mode: "outer", smoothTolMM: 0.01, minAreaMM2: 0 },
        )[0].points,
      );

    expect(trace(true, false)).toEqual({ x: 7.5, y: 7.5 }); // mirrored left-right
    expect(trace(false, true)).toEqual({ x: 2.5, y: 2.5 }); // mirrored top-bottom
    expect(trace(true, true)).toEqual({ x: 7.5, y: 2.5 });
  });

  it("rotates about the image anchor", () => {
    const { gray, w, h } = grid(["##..", "##..", "....", "...."]);
    const loops = traceImageOutline(
      gray,
      w,
      h,
      { position: { x: 100, y: 100 }, widthMM: 10, heightMM: 10, angle: Math.PI / 2 },
      { threshold: 1, mode: "outer", smoothTolMM: 0.01, minAreaMM2: 0 },
    );
    // 90 degrees CCW about the anchor sends local (2.5, 7.5) to (100-7.5, 100+2.5).
    const c = centroid(loops[0].points);
    expect(c.x).toBeCloseTo(92.5, 6);
    expect(c.y).toBeCloseTo(102.5, 6);
  });

  it("keeps a concave silhouette concave", () => {
    const { gray, w, h } = grid(["#..#", "#..#", "#..#", "####"]);
    const loops = traceImageOutline(gray, w, h, box10, {
      threshold: 1,
      mode: "outer",
      smoothTolMM: 0.01,
      minAreaMM2: 0,
    });
    expect(loops.length).toBe(1);
    expect(loops[0].areaMM2).toBeCloseTo(62.5, 6); // 10 of 16 cells
    expect(loops[0].points.length).toBe(8); // a U has eight corners
  });

  it("separates outer boundaries from holes, and filters by area", () => {
    const w = 10;
    const h = 10;
    const gray = new Uint8Array(w * h);
    for (let r = 1; r < 9; r++)
      for (let c = 1; c < 9; c++) {
        if (r >= 4 && r <= 5 && c >= 4 && c <= 5) continue; // 2x2 hole
        gray[r * w + c] = 255;
      }
    const t = { position: { x: 0, y: 0 }, widthMM: 100, heightMM: 100 };

    const all = traceImageOutline(gray, w, h, t, {
      threshold: 1,
      mode: "all",
      smoothTolMM: 0.1,
      minAreaMM2: 10,
    });
    expect(all.length).toBe(2);
    expect(all.find((l) => l.isOuter)?.areaMM2).toBeCloseTo(6400, 1);
    expect(all.find((l) => !l.isOuter)?.areaMM2).toBeCloseTo(400, 1);

    const outer = traceImageOutline(gray, w, h, t, {
      threshold: 1,
      mode: "outer",
      smoothTolMM: 0.1,
      minAreaMM2: 10,
    });
    expect(outer.length).toBe(1);
  });

  it("drops specks below the minimum area", () => {
    const w = 20;
    const h = 20;
    const gray = new Uint8Array(w * h);
    for (let r = 5; r < 15; r++) for (let c = 5; c < 15; c++) gray[r * w + c] = 200;
    gray[1 * w + 1] = 200; // one stray pixel = 100mm2 at this scale

    const loops = traceImageOutline(
      gray,
      w,
      h,
      { position: { x: 0, y: 0 }, widthMM: 200, heightMM: 200 },
      { threshold: 1, mode: "outer", minAreaMM2: 250 },
    );
    expect(loops.length).toBe(1);
    expect(loops[0].areaMM2).toBeCloseTo(10000, 1);
  });

  it("inverts to a dark subject", () => {
    const { gray, w, h } = grid(["####", "#..#", "#..#", "####"]);
    // Normal: the ring is solid, the middle is a hole, so the outer loop is the
    // whole frame.
    const normal = traceImageOutline(gray, w, h, box10, {
      threshold: 1,
      mode: "outer",
      smoothTolMM: 0.01,
      minAreaMM2: 0,
    });
    expect(normal[0].areaMM2).toBeCloseTo(100, 6);

    // Inverted: the middle IS the subject.
    const inverted = traceImageOutline(gray, w, h, box10, {
      threshold: 1,
      invert: true,
      mode: "outer",
      smoothTolMM: 0.01,
      minAreaMM2: 0,
    });
    expect(inverted.length).toBe(1);
    expect(inverted[0].areaMM2).toBeCloseTo(25, 6); // the 2x2 middle
    expect(centroid(inverted[0].points)).toEqual({ x: 5, y: 5 });
  });

  it("keeps diagonally touching regions apart (every vertex a saddle)", () => {
    // A checkerboard is the worst case for chaining boundary segments: at every
    // lattice point two solid cells meet two empty ones, and the walk has to pair
    // the incoming edge with the right outgoing one. Pairing it the other way
    // merges two squares into a figure-eight, or dead-ends and drops the loop
    // silently. 18 separate squares, and the total area proves none was lost.
    //
    // Nothing declares this: it falls out of the order the four cell edges are
    // emitted in. Reorder those pushes and this is the test that notices.
    const n = 6;
    const gray = new Uint8Array(n * n);
    for (let y = 0; y < n; y++)
      for (let x = 0; x < n; x++) if ((x + y) % 2 === 0) gray[y * n + x] = 255;

    const loops = traceImageOutline(gray, n, n, box10, {
      threshold: 1,
      mode: "all",
      smoothTolMM: 0.01,
      minAreaMM2: 0,
    });
    expect(loops.length).toBe(18);
    expect(loops.reduce((s, l) => s + l.areaMM2, 0)).toBeCloseTo(50, 6);
    for (const l of loops) expect(l.points.length).toBe(4);
  });
});

describe("smoothing tolerance", () => {
  /** A disc rasterised at `w` samples across `widthMM` — a pure staircase edge. */
  const disc = (w: number, widthMM: number) => {
    const h = w;
    const gray = new Uint8Array(w * h);
    const c = w / 2;
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) if (Math.hypot(x - c, y - c) < w * 0.4) gray[y * w + x] = 255;
    return { gray, w, h, t: { position: { x: 0, y: 0 }, widthMM, heightMM: widthMM } };
  };

  it("is one sampling pitch by default", () => {
    expect(defaultSmoothingTolMM(305, 1000)).toBeCloseTo(0.305, 6);
    expect(defaultSmoothingTolMM(200, 400)).toBeCloseTo(0.5, 6);
    expect(defaultSmoothingTolMM(0, 400)).toBe(0.1); // degenerate, not NaN
  });

  it("removes the staircase at the default, and cannot below half a pitch", () => {
    const { gray, w, h, t } = disc(400, 200);
    const pitch = defaultSmoothingTolMM(200, 400);
    const verts = (tol: number) =>
      traceImageOutline(gray, w, h, t, { threshold: 1, mode: "outer", smoothTolMM: tol })[0].points
        .length;

    // Below half a pitch no step deviates far enough from its chord to be
    // removable: the raw staircase comes back unchanged however fine the setting.
    // That dead zone is where the old fixed 0.1mm default sat.
    const raw = verts(pitch * 0.4);
    expect(verts(pitch * 0.1)).toBe(raw);
    expect(verts(pitch * 0.25)).toBe(raw);

    // At one pitch it does its job.
    expect(verts(pitch)).toBeLessThan(raw / 3);
  });
});

describe("automatic threshold", () => {
  it("is 1 for a heightfield — the base plane is the background", () => {
    expect(suggestThreshold(new Uint8Array(100), true)).toBe(1);
  });

  it("splits a bimodal photo between its two modes (Otsu)", () => {
    const gray = new Uint8Array(1000);
    gray.fill(40, 0, 600); // dark background
    gray.fill(210, 600); // bright subject
    const t = suggestThreshold(gray, false);
    expect(t).toBeGreaterThan(40);
    expect(t).toBeLessThanOrEqual(210);
  });

  it("returns a threshold the tracer's own >= test classifies correctly", () => {
    // Otsu's raw answer is the last BACKGROUND level, and `>=` puts that level on
    // the solid side — so a threshold one too low makes every pixel solid and the
    // outline degenerates to the image rectangle. Asserting the number alone
    // cannot see that; this drives it through the tracer instead.
    const { gray, w, h } = grid(["....", ".##.", ".##.", "...."]);
    const auto = suggestThreshold(gray, false);
    const loops = traceImageOutline(gray, w, h, box10, {
      threshold: auto,
      mode: "outer",
      smoothTolMM: 0.01,
      minAreaMM2: 0,
    });
    expect(loops.length).toBe(1);
    expect(loops[0].areaMM2).toBeCloseTo(25, 6); // the 2x2 subject, not the frame
  });
});

describe("an STL silhouette comes from coverage, not from the height bytes", () => {
  const field = (tris: Tri[], opts = {}) => stlHeightfield(parseSTL(binarySTL(tris)), opts);

  it("traces the model's footprint, not its bounding box", () => {
    // A hemisphere's footprint is a circle inscribed in a square grid, so the
    // corners are covered by no triangle at all.
    const hf = field(hemisphere(10));
    expect(hf.emptyCells).toBeGreaterThan(0);
    expect(hf.coverage.length).toBe(hf.width * hf.height);

    const loops = traceImageOutline(
      hf.coverage,
      hf.width,
      hf.height,
      { position: { x: 0, y: 0 }, widthMM: hf.widthMM, heightMM: hf.heightMM },
      {
        threshold: 1,
        mode: "outer",
        smoothTolMM: coverageSmoothingTolMM(hf.widthMM, hf.width),
      },
    );
    expect(loops.length).toBe(1);
    // pi*R^2 for R=10, within what the sampling pitch allows.
    expect(loops[0].areaMM2).toBeGreaterThan(Math.PI * 100 * 0.95);
    expect(loops[0].areaMM2).toBeLessThan(Math.PI * 100 * 1.05);
    // ...and nowhere near the 20x20 bounding box.
    expect(loops[0].areaMM2).toBeLessThan(hf.widthMM * hf.heightMM * 0.85);
  });

  it("marks no cell the model does not reach", () => {
    // The assertion the others were missing. A hemisphere's footprint is a disc
    // inscribed in a square grid, so every cell outside that disc is one no
    // triangle can touch — a closed-form answer to "is the mask right" that an
    // AREA check cannot give. `markEdgeCells` was walking until it reached the
    // end CELL rather than the end of the SEGMENT, so a nearly-horizontal edge
    // stepped off its row and ran to the guard, painting a streak of false
    // coverage across the grid. Every existing check passed: a polygon that
    // winds out to a corner and back encloses almost the same signed area as one
    // that does not, so area, loop count and vertex count all looked healthy.
    const hf = field(hemisphere(60, 120, 240));
    const R = hf.width / 2;
    let outside = 0;
    for (let y = 0; y < hf.height; y++)
      for (let x = 0; x < hf.width; x++) {
        if (!hf.coverage[y * hf.width + x]) continue;
        // One cell of slack: the mask is deliberately conservative outward.
        if (Math.hypot(x + 0.5 - R, y + 0.5 - hf.height / 2) > R + 1.5) outside++;
      }
    expect(outside).toBe(0);

    // Positive control: the disc IS there, so the zero above is not an empty mask.
    let covered = 0;
    for (const v of hf.coverage) if (v) covered++;
    expect(covered).toBeGreaterThan(Math.PI * R * R * 0.95);
  });

  it("traces a round model round — not just to the right area", () => {
    // Shape, stated as a shape: every vertex within a cell of the true radius.
    // The runaway put vertices 84.9mm out on a disc of radius 60 (the bounding
    // box corner) while the traced AREA stayed within 2% of the truth.
    const hf = field(hemisphere(60, 120, 240));
    const loops = traceImageOutline(
      hf.coverage,
      hf.width,
      hf.height,
      { position: { x: 0, y: 0 }, widthMM: hf.widthMM, heightMM: hf.heightMM },
      {
        threshold: 1,
        mode: "outer",
        smoothTolMM: coverageSmoothingTolMM(hf.widthMM, hf.width),
      },
    );
    expect(loops.length).toBe(1);
    const cx = hf.widthMM / 2;
    const cy = hf.heightMM / 2;
    const pitch = hf.widthMM / hf.width;
    let maxR = 0;
    let minR = Number.POSITIVE_INFINITY;
    for (const p of loops[0].points) {
      const r = Math.hypot(p.x - cx, p.y - cy);
      if (r > maxR) maxR = r;
      if (r < minR) minR = r;
    }
    expect(maxR).toBeLessThan(60 + 3 * pitch);
    expect(minR).toBeGreaterThan(60 - 3 * pitch);
  });

  it("keeps a blade all the way to its point", () => {
    // The reported defect: the cutout outline sliced the end off a sword that
    // sticks out past the plaque. Not the trace — the SILHOUETTE stopped there.
    // A height is a point sample and takes the cell centre, and a feature thinner
    // than one cell stops hitting centres, so the tapering last few mm of a blade
    // were simply not in the mask. Measured at 0.14mm/cell, coverage gave up
    // 2.38mm short of the tip, exactly where the blade passed one cell wide.
    const len = 60;
    const wide = 6;
    const tris: Tri[] = [];
    const zt = 5;
    const n = 300;
    for (let i = 0; i < n; i++) {
      const xa = (i / n) * len;
      const xb = ((i + 1) / n) * len;
      const ha = (xa / len) * (wide / 2);
      const hb = (xb / len) * (wide / 2);
      for (const z of [0, zt])
        tris.push([xa, -ha, z, xb, -hb, z, xb, hb, z], [xa, -ha, z, xb, hb, z, xa, ha, z]);
      tris.push(
        [xa, ha, 0, xb, hb, 0, xb, hb, zt],
        [xa, ha, 0, xb, hb, zt, xa, ha, zt],
        [xa, -ha, 0, xb, -hb, zt, xb, -hb, 0],
        [xa, -ha, 0, xa, -ha, zt, xb, -hb, zt],
      );
    }
    // A body at the wide end, so the blade is a protrusion and not the whole model.
    const v = [
      [len, -14, 0],
      [len + 24, -14, 0],
      [len + 24, 14, 0],
      [len, 14, 0],
      [len, -14, zt],
      [len + 24, -14, zt],
      [len + 24, 14, zt],
      [len, 14, zt],
    ];
    const q = (a: number, b2: number, c: number, d: number) =>
      tris.push([...v[a], ...v[b2], ...v[c]], [...v[a], ...v[c], ...v[d]]);
    q(0, 3, 2, 1);
    q(4, 5, 6, 7);
    q(0, 1, 5, 4);
    q(1, 2, 6, 5);
    q(2, 3, 7, 6);
    q(3, 0, 4, 7);

    const hf = field(tris);
    const pitch = hf.widthMM / hf.width;

    // The mask reaches the point: the very first column carries material.
    let firstCol = hf.width;
    for (let x = 0; x < hf.width && firstCol === hf.width; x++)
      for (let y = 0; y < hf.height; y++)
        if (hf.coverage[y * hf.width + x]) {
          firstCol = x;
          break;
        }
    expect(firstCol).toBe(0);

    // Positive control: the CENTRE test — which is what `gray` uses, and what the
    // silhouette used to use — still loses the tip, so the assertion above is
    // about the conservative mask and not about the fixture being blunt.
    let firstGrayCol = hf.width;
    for (let x = 0; x < hf.width && firstGrayCol === hf.width; x++)
      for (let y = 0; y < hf.height; y++)
        if (hf.gray[y * hf.width + x] > 0) {
          firstGrayCol = x;
          break;
        }
    expect(firstGrayCol * pitch).toBeGreaterThan(pitch * 2);

    // ...and the traced outline carries it through, as ONE loop.
    const loops = traceImageOutline(
      hf.coverage,
      hf.width,
      hf.height,
      { position: { x: 0, y: 0 }, widthMM: hf.widthMM, heightMM: hf.heightMM },
      { threshold: 1, mode: "outer", smoothTolMM: coverageSmoothingTolMM(hf.widthMM, hf.width) },
    );
    expect(loops.length).toBe(1);
    let minX = Number.POSITIVE_INFINITY;
    for (const p of loops[0].points) if (p.x < minX) minX = p.x;
    expect(minX).toBeLessThanOrEqual(pitch);
  });

  it("reports NO silhouette for a model that fills its own footprint", () => {
    // The shape behind the bug report: every cell carries geometry, so `gray > 0`
    // is true almost everywhere and thresholding the bytes hands back the image's
    // bounding rectangle — a plausible-looking loop that is not the part.
    const hf = field(steppedBlock(30, 30, 3, 2));
    expect(hf.emptyCells).toBe(0);

    const t = { position: { x: 0, y: 0 }, widthMM: hf.widthMM, heightMM: hf.heightMM };
    const tol = coverageSmoothingTolMM(hf.widthMM, hf.width);

    // Positive control: thresholding really does return the whole frame, so the
    // assertion below is about coverage and not about an empty result.
    const fromBytes = traceImageOutline(hf.gray, hf.width, hf.height, t, {
      threshold: 1,
      mode: "outer",
      smoothTolMM: tol,
    });
    expect(fromBytes.length).toBe(1);
    expect(fromBytes[0].areaMM2).toBeCloseTo(hf.widthMM * hf.heightMM, 0);

    // Coverage says the same thing, because it is the honest answer here: every
    // cell IS covered. There is no covered/uncovered boundary anywhere inside the
    // grid, so no trace of any kind can find this model's perimeter — which is
    // why `emptyCells === 0`, not a traced area, is what the import dialog gates
    // the checkbox on.
    const fromCoverage = traceImageOutline(hf.coverage, hf.width, hf.height, t, {
      threshold: 1,
      mode: "outer",
      smoothTolMM: tol,
    });
    expect(fromCoverage.length).toBe(1);
    expect(fromCoverage[0].areaMM2).toBeCloseTo(hf.widthMM * hf.heightMM, 0);
  });
});
