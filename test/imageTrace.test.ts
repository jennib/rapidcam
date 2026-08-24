import { describe, expect, it } from "vitest";
import { traceImageOutline, suggestThreshold, signedArea } from "../src/cam/imageTrace";

describe("imageTrace", () => {
  it("computes signed area correctly for CCW vs CW", () => {
    // 10x10 square CCW
    const ccw = [
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 10, y: 10 },
      { x: 0, y: 10 },
    ];
    expect(signedArea(ccw)).toBe(100);

    // CW
    const cw = [
      { x: 0, y: 0 },
      { x: 0, y: 10 },
      { x: 10, y: 10 },
      { x: 10, y: 0 },
    ];
    expect(signedArea(cw)).toBe(-100);
  });

  it("suggests threshold 1 for STL heightfield", () => {
    const dummy = new Uint8Array(100);
    expect(suggestThreshold(dummy, true)).toBe(1);
  });

  it("extracts clean outer boundary for a solid rectangular block on heightfield", () => {
    // 20x20 image, central 10x10 block (rows 5..14, cols 5..14) has depth > 0 (e.g. 200), background is 0
    const w = 20,
      h = 20;
    const gray = new Uint8Array(w * h);
    for (let r = 5; r < 15; r++) {
      for (let c = 5; c < 15; c++) {
        gray[r * w + c] = 200;
      }
    }

    const transform = {
      position: { x: 0, y: 0 },
      widthMM: 200,
      heightMM: 200,
    };

    const loops = traceImageOutline(gray, w, h, transform, {
      threshold: 1,
      mode: "outer",
      smoothTolMM: 0.1,
    });

    expect(loops.length).toBe(1);
    expect(loops[0].isOuter).toBe(true);
    // 10x10 cells in a 200x200mm space is exactly 100x100mm = 10000mm²
    expect(loops[0].areaMM2).toBeCloseTo(10000, 1);
    // Simplified rectangle has 4 corners (plus closing point if raw, 4-5 vertices)
    expect(loops[0].points.length).toBeGreaterThanOrEqual(4);
    expect(loops[0].points.length).toBeLessThanOrEqual(6);
  });

  it("extracts outer boundary when shape touches border of image", () => {
    // 10x10 image, left half is solid (255), right half is 0
    const w = 10,
      h = 10;
    const gray = new Uint8Array(w * h);
    for (let r = 0; r < 10; r++) {
      for (let c = 0; c < 5; c++) {
        gray[r * w + c] = 255;
      }
    }

    const transform = {
      position: { x: 50, y: 50 },
      widthMM: 100,
      heightMM: 100,
    };

    const loops = traceImageOutline(gray, w, h, transform, {
      threshold: 1,
      mode: "outer",
      smoothTolMM: 0.1,
    });

    expect(loops.length).toBe(1);
    expect(loops[0].isOuter).toBe(true);
    // 5x10 cells in a 100x100mm space = 50x100mm = 5000mm²
    expect(loops[0].areaMM2).toBeCloseTo(5000, 1);
  });

  it("handles rotation, flip and translation in world coordinates", () => {
    const w = 10,
      h = 10;
    const gray = new Uint8Array(w * h);
    // 4x4 central block (cols 3..6, rows 3..6)
    for (let r = 3; r < 7; r++) {
      for (let c = 3; c < 7; c++) {
        gray[r * w + c] = 255;
      }
    }

    const transform = {
      position: { x: 100, y: 100 },
      widthMM: 100,
      heightMM: 100,
      angle: Math.PI / 2, // 90° CCW
      flipX: true,
    };

    const loops = traceImageOutline(gray, w, h, transform, {
      threshold: 1,
      mode: "outer",
      smoothTolMM: 0.1,
    });

    expect(loops.length).toBe(1);
    expect(loops[0].isOuter).toBe(true);
    expect(loops[0].areaMM2).toBeCloseTo(1600, 1); // 40x40mm = 1600mm²

    // Bounding box in world coordinates
    for (const p of loops[0].points) {
      expect(p.x).toBeGreaterThanOrEqual(25);
      expect(p.x).toBeLessThanOrEqual(75);
      expect(p.y).toBeGreaterThanOrEqual(125);
      expect(p.y).toBeLessThanOrEqual(175);
    }
  });

  it("extracts both outer silhouette and internal hole in 'all' mode", () => {
    // 10x10 image: 8x8 outer square with 2x2 hole in middle
    const w = 10,
      h = 10;
    const gray = new Uint8Array(w * h);
    for (let r = 1; r < 9; r++) {
      for (let c = 1; c < 9; c++) {
        // hole at (4..5, 4..5)
        if (r >= 4 && r <= 5 && c >= 4 && c <= 5) continue;
        gray[r * w + c] = 255;
      }
    }

    const transform = {
      position: { x: 0, y: 0 },
      widthMM: 100,
      heightMM: 100,
    };

    // Mode: all
    const allLoops = traceImageOutline(gray, w, h, transform, {
      threshold: 1,
      mode: "all",
      smoothTolMM: 0.1,
      minAreaMM2: 10,
    });

    expect(allLoops.length).toBe(2);
    const outer = allLoops.find((l) => l.isOuter);
    const hole = allLoops.find((l) => !l.isOuter);

    expect(outer).toBeDefined();
    expect(hole).toBeDefined();
    expect(outer!.areaMM2).toBeCloseTo(6400, 1); // 80x80mm = 6400mm²
    expect(hole!.areaMM2).toBeCloseTo(400, 1); // 20x20mm = 400mm²

    // Mode: outer only
    const outerOnly = traceImageOutline(gray, w, h, transform, {
      threshold: 1,
      mode: "outer",
      smoothTolMM: 0.1,
      minAreaMM2: 10,
    });
    expect(outerOnly.length).toBe(1);
    expect(outerOnly[0].isOuter).toBe(true);
  });

  it("filters out small noise specks via minAreaMM2", () => {
    const w = 20,
      h = 20;
    const gray = new Uint8Array(w * h);
    // Large square (10x10 pixels = 100x100mm = 10,000 mm²)
    for (let r = 5; r < 15; r++) {
      for (let c = 5; c < 15; c++) {
        gray[r * w + c] = 200;
      }
    }
    // Single-pixel speck (1 pixel = 10x10mm = 100 mm²)
    gray[1 * w + 1] = 200;

    const transform = {
      position: { x: 0, y: 0 },
      widthMM: 200,
      heightMM: 200,
    };

    const loops = traceImageOutline(gray, w, h, transform, {
      threshold: 1,
      mode: "outer",
      minAreaMM2: 250, // Filters out speck
    });

    expect(loops.length).toBe(1);
    expect(loops[0].areaMM2).toBeCloseTo(10000, 1);
  });
});
