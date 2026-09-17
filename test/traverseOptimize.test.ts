import { describe, expect, it } from "vitest";
import type { Vec2 } from "../src/core/vec2";
import { CADDocument } from "../src/model/document";
import { CircleEntity, LineEntity, RectEntity } from "../src/model/entities";
import { generateGCode } from "../src/cam/gcode";
import { generateLaserGCode } from "../src/cam/lasergcode";
import {
  calculateTraverseDistance,
  orderDrillPoints,
  orderEntitiesByProximity,
  orderOpenChains,
  solveTspTour,
} from "../src/cam/traverseOptimize";

describe("Traverse Optimization & TSP Solver", () => {
  it("handles edge cases: 0, 1, 2, 3 points correctly", () => {
    expect(solveTspTour([])).toEqual([]);
    expect(solveTspTour([{ x: 10, y: 10 }])).toEqual([0]);

    // 2 points without start: identity
    const p2: Vec2[] = [
      { x: 0, y: 0 },
      { x: 10, y: 0 },
    ];
    expect(solveTspTour(p2)).toEqual([0, 1]);

    // 2 points with start closer to second point:
    const start2: Vec2 = { x: 9, y: 0 };
    expect(solveTspTour(p2, start2)).toEqual([1, 0]);

    // 3 points: optimal permutation chosen
    const p3: Vec2[] = [
      { x: 100, y: 0 },
      { x: 10, y: 0 },
      { x: 50, y: 0 },
    ];
    const start3: Vec2 = { x: 0, y: 0 };
    const tour3 = solveTspTour(p3, start3);
    // Should visit x=10 (idx 1), then x=50 (idx 2), then x=100 (idx 0)
    expect(tour3).toEqual([1, 2, 0]);
  });

  it("sequences shuffled collinear points into a direct linear path", () => {
    const points: Vec2[] = [
      { x: 80, y: 0 },
      { x: 10, y: 0 },
      { x: 100, y: 0 },
      { x: 30, y: 0 },
      { x: 60, y: 0 },
    ];
    const start: Vec2 = { x: 0, y: 0 };
    const tour = solveTspTour(points, start);
    const orderedX = tour.map((idx) => points[idx].x);
    expect(orderedX).toEqual([10, 30, 60, 80, 100]);
  });

  it("substantially reduces rapid traverse distance on a 2D grid array", () => {
    // 5x5 grid of holes, 25 points, generated in a criss-cross / column-major or randomized order
    const points: Vec2[] = [];
    // Generate in a jumping order
    for (let col = 0; col < 5; col++) {
      for (let row = 0; row < 5; row++) {
        // Interleaved/shuffled order
        if (col % 2 === 0) {
          points.push({ x: col * 20, y: row * 20 });
        } else {
          points.push({ x: col * 20, y: (4 - row) * 20 });
        }
      }
    }
    // Now shuffle the array to simulate random entity order
    const shuffled: Vec2[] = [
      points[0], points[12], points[5], points[20], points[1],
      points[18], points[3], points[14], points[7], points[24],
      points[9], points[2], points[15], points[4], points[21],
      points[11], points[6], points[23], points[8], points[13],
      points[10], points[17], points[22], points[16], points[19],
    ];

    const start: Vec2 = { x: 0, y: 0 };
    const unoptimizedDist = calculateTraverseDistance(
      shuffled,
      shuffled.map((_, i) => i),
      start,
    );

    const tour = solveTspTour(shuffled, start);
    const optimizedDist = calculateTraverseDistance(shuffled, tour, start);

    // Tour visits all 25 points exactly once
    expect(tour.length).toBe(25);
    expect(new Set(tour).size).toBe(25);

    // Optimized distance should be at least 40% shorter than the random criss-crossing
    expect(optimizedDist).toBeLessThan(unoptimizedDist * 0.6);
  });

  it("is strictly deterministic for identical inputs", () => {
    const points: Vec2[] = [
      { x: 15, y: 40 },
      { x: 85, y: 10 },
      { x: 30, y: 90 },
      { x: 70, y: 65 },
      { x: 50, y: 20 },
      { x: 10, y: 80 },
    ];
    const start: Vec2 = { x: 0, y: 0 };
    const tour1 = solveTspTour(points, start);
    const tour2 = solveTspTour(points, start);
    expect(tour1).toEqual(tour2);
  });

  it("orderDrillPoints returns re-ordered items preserving data types", () => {
    interface DrillHole {
      id: string;
      center: Vec2;
      diameter: number;
    }
    const holes: DrillHole[] = [
      { id: "h1", center: { x: 100, y: 0 }, diameter: 3 },
      { id: "h2", center: { x: 10, y: 0 }, diameter: 3 },
      { id: "h3", center: { x: 40, y: 0 }, diameter: 3 },
    ];
    const start: Vec2 = { x: 0, y: 0 };
    const ordered = orderDrillPoints(holes, (h) => h.center, start);
    expect(ordered.map((h) => h.id)).toEqual(["h2", "h3", "h1"]);
  });

  it("orderEntitiesByProximity sorts generic items by anchor coordinate", () => {
    const items = [
      { name: "far", pt: { x: 200, y: 0 } },
      { name: "near", pt: { x: 10, y: 0 } },
      { name: "mid", pt: { x: 50, y: 0 } },
    ];
    const ordered = orderEntitiesByProximity(items, (i) => i.pt, { x: 0, y: 0 });
    expect(ordered.map((i) => i.name)).toEqual(["near", "mid", "far"]);
  });

  it("orderOpenChains snakes parallel lines (boustrophedon) when reversal is allowed", () => {
    // 3 horizontal parallel lines: y=0, y=10, y=20 (each drawn left-to-right x=0..100)
    const chains = [
      { pts: [{ x: 0, y: 0 }, { x: 100, y: 0 }], data: "line1" },
      { pts: [{ x: 0, y: 10 }, { x: 100, y: 10 }], data: "line2" },
      { pts: [{ x: 0, y: 20 }, { x: 100, y: 20 }], data: "line3" },
    ];
    const start: Vec2 = { x: 0, y: 0 };
    const ordered = orderOpenChains(chains, start, true);

    expect(ordered.map((c) => c.data)).toEqual(["line1", "line2", "line3"]);
    // line1 is cut x=0 -> x=100 (reversed = false)
    expect(ordered[0].reversed).toBe(false);
    // line2 is cut x=100 -> x=0 because cutter is at (100, 0), so (100, 10) is closer than (0, 10)
    expect(ordered[1].reversed).toBe(true);
    expect(ordered[1].pts[0]).toEqual({ x: 100, y: 10 });
    // line3 is cut x=0 -> x=100 because cutter is at (0, 10), so (0, 20) is closer than (100, 20)
    expect(ordered[2].reversed).toBe(false);
    expect(ordered[2].pts[0]).toEqual({ x: 0, y: 20 });
  });

  it("orderOpenChains respects allowReverse=false", () => {
    const chains = [
      { pts: [{ x: 0, y: 0 }, { x: 100, y: 0 }], data: "line1" },
      { pts: [{ x: 0, y: 10 }, { x: 100, y: 10 }], data: "line2" },
    ];
    const start: Vec2 = { x: 0, y: 0 };
    const ordered = orderOpenChains(chains, start, false);

    expect(ordered[0].reversed).toBe(false);
    expect(ordered[1].reversed).toBe(false);
    expect(ordered[1].pts[0]).toEqual({ x: 0, y: 10 });
  });

  it("generateGCode orders drill holes along the shortest rapid path", () => {
    const doc = new CADDocument({ width: 200, height: 200 });
    // Add 4 holes in scrambled order along X: 150, 20, 100, 50
    const h1 = doc.add(new CircleEntity({ x: 150, y: 50 }, 3));
    const h2 = doc.add(new CircleEntity({ x: 20, y: 50 }, 3));
    const h3 = doc.add(new CircleEntity({ x: 100, y: 50 }, 3));
    const h4 = doc.add(new CircleEntity({ x: 50, y: 50 }, 3));

    const gcode = generateGCode(
      [
        {
          id: "drill-test",
          name: "Drill Holes",
          type: "drill",
          side: "outside",
          toolType: "drill",
          entityIds: [h1.id, h2.id, h3.id, h4.id],
          toolNumber: 1,
          diameter: 6,
          feedrate: 300,
          plungeRate: 150,
          spindleSpeed: 5000,
          safeZ: 5,
          depth: -5,
          stepdown: 3,
          stepover: 0.4,
        },
      ],
      doc,
    );

    // Extract all rapid move XY positions in order
    const xyMoves: { x: number; y: number }[] = [];
    for (const line of gcode.split("\n")) {
      const match = line.match(/^G0 X([-\d.]+) Y([-\d.]+)/);
      if (match) {
        xyMoves.push({ x: parseFloat(match[1]), y: parseFloat(match[2]) });
      }
    }

    // Should visit x=20, then x=50, then x=100, then x=150
    expect(xyMoves.map((m) => m.x)).toEqual([20, 50, 100, 150]);
  });

  it("generateGCode orders drill holes starting from custom WCS origin", () => {
    const doc = new CADDocument({ width: 200, height: 200 });
    // Holes at X: 20, 50, 100, 150
    const h1 = doc.add(new CircleEntity({ x: 150, y: 50 }, 3));
    const h2 = doc.add(new CircleEntity({ x: 20, y: 50 }, 3));
    const h3 = doc.add(new CircleEntity({ x: 100, y: 50 }, 3));
    const h4 = doc.add(new CircleEntity({ x: 50, y: 50 }, 3));

    // Custom WCS origin at right edge (x="right" -> ox=200)
    doc.origin = { x: "right", y: "front", z: "top" };

    const gcode = generateGCode(
      [
        {
          id: "drill-test-wcs",
          name: "Drill Holes WCS",
          type: "drill",
          side: "outside",
          toolType: "drill",
          entityIds: [h1.id, h2.id, h3.id, h4.id],
          toolNumber: 1,
          diameter: 6,
          feedrate: 300,
          plungeRate: 150,
          spindleSpeed: 5000,
          safeZ: 5,
          depth: -5,
          stepdown: 3,
          stepover: 0.4,
        },
      ],
      doc,
    );

    const xyMoves: { x: number; y: number }[] = [];
    for (const line of gcode.split("\n")) {
      const match = line.match(/^G0 X([-\d.]+) Y([-\d.]+)/);
      if (match) {
        xyMoves.push({ x: parseFloat(match[1]), y: parseFloat(match[2]) });
      }
    }

    // Relative to WCS (200, 50), closest is x=150 (rel -50), then 100 (rel -100), 50 (rel -150), 20 (rel -180)
    expect(xyMoves.map((m) => m.x)).toEqual([-50, -100, -150, -180]);
  });

  it("handles duplicate/coincident points gracefully and deterministically", () => {
    const points: Vec2[] = [
      { x: 10, y: 10 },
      { x: 10, y: 10 },
      { x: 20, y: 20 },
      { x: 30, y: 30 },
    ];
    const tour = solveTspTour(points, { x: 0, y: 0 });
    expect(tour.length).toBe(4);
    expect(new Set(tour).size).toBe(4);
    expect(tour[0]).toBe(0);
    expect(tour[1]).toBe(1);
  });

  it("handles degenerate empty chains in orderOpenChains safely", () => {
    expect(orderOpenChains([])).toEqual([]);
    expect(orderOpenChains([{ pts: [], data: "empty" }])).toEqual([]);
    const mixed = [
      { pts: [], data: "empty" },
      { pts: [{ x: 0, y: 0 }, { x: 10, y: 0 }], data: "valid" },
    ];
    const res = orderOpenChains(mixed);
    expect(res.length).toBe(1);
    expect(res[0].data).toBe("valid");
  });

  it("scales efficiently on large hole arrays (400 points, 20x20 grid)", () => {
    const points: Vec2[] = [];
    for (let r = 0; r < 20; r++) {
      for (let c = 0; c < 20; c++) {
        // Pseudo-scrambled coordinate order
        const x = ((r * 7 + c * 13) % 20) * 10;
        const y = ((r * 11 + c * 17) % 20) * 10;
        points.push({ x, y });
      }
    }

    const t0 = performance.now();
    const tour = solveTspTour(points, { x: 0, y: 0 });
    const elapsed = performance.now() - t0;

    expect(tour.length).toBe(400);
    expect(new Set(tour).size).toBe(400);
    // Solves in reasonable time on standard hardware (under 500ms even under CPU contention)
    expect(elapsed).toBeLessThan(500);

    const unopt = calculateTraverseDistance(points, points.map((_, i) => i), { x: 0, y: 0 });
    const opt = calculateTraverseDistance(points, tour, { x: 0, y: 0 });
    // Total distance is dramatically shorter
    expect(opt).toBeLessThan(unopt * 0.5);
  });

  it("generateLaserGCode cuts parallel score lines in zigzag boustrophedon order", () => {
    const doc = new CADDocument({ width: 200, height: 100 });
    doc.machineKind = "laser";
    doc.origin = { x: "left", y: "front", z: "top" };

    // 3 parallel fold lines across X: 0..100 at Y: 10, 30, 50 (inserted scrambled: Y=50, Y=10, Y=30)
    const l1 = doc.add(new LineEntity({ x: 0, y: 50 }, { x: 100, y: 50 }));
    const l2 = doc.add(new LineEntity({ x: 0, y: 10 }, { x: 100, y: 10 }));
    const l3 = doc.add(new LineEntity({ x: 0, y: 30 }, { x: 100, y: 30 }));

    const gcode = generateLaserGCode(
      [
        {
          id: "score-op",
          name: "Score Folds",
          type: "score",
          side: "outside",
          toolType: "end-mill",
          entityIds: [l1.id, l2.id, l3.id],
          toolNumber: 1,
          diameter: 0,
          feedrate: 1000,
          plungeRate: 300,
          spindleSpeed: 0,
          safeZ: 5,
          depth: -1,
          stepdown: 1,
          stepover: 0.4,
          laserPower: 20,
          laserPasses: 1,
        },
      ],
      doc,
    );

    // Extract all G1 cutting start and end coordinates
    const g1Moves: { x: number; y: number }[] = [];
    for (const line of gcode.split("\n")) {
      const match = line.match(/^G1 X([-\d.]+) Y([-\d.]+)/);
      if (match) {
        g1Moves.push({ x: parseFloat(match[1]), y: parseFloat(match[2]) });
      }
    }

    // Nearest from (0,0) is Y=10 (line 2) cut from X=0 -> X=100.
    // Then nearest to (100, 10) is Y=30 (line 3) reversed: cut from X=100 -> X=0.
    // Then nearest to (0, 30) is Y=50 (line 1) cut from X=0 -> X=100.
    expect(g1Moves).toEqual([
      { x: 100, y: 10 }, // end of line 2
      { x: 0, y: 30 },   // end of line 3 (reversed)
      { x: 100, y: 50 }, // end of line 1
    ]);
  });

  it("generateGCode sequences multiple profile cutouts nearest-first from WCS origin", () => {
    const doc = new CADDocument({ width: 200, height: 100 });
    // 3 rectangular cutouts at X: 150, 20, 80
    const r1 = doc.add(new RectEntity({ x: 150, y: 20 }, { x: 180, y: 40 }));
    const r2 = doc.add(new RectEntity({ x: 20, y: 20 }, { x: 50, y: 40 }));
    const r3 = doc.add(new RectEntity({ x: 80, y: 20 }, { x: 110, y: 40 }));

    const gcode = generateGCode(
      [
        {
          id: "prof-multi",
          name: "Profile Rects",
          type: "profile",
          side: "outside",
          toolType: "end-mill",
          entityIds: [r1.id, r2.id, r3.id],
          toolNumber: 1,
          diameter: 3,
          feedrate: 600,
          plungeRate: 200,
          spindleSpeed: 10000,
          safeZ: 5,
          depth: -3,
          stepdown: 3,
          stepover: 0.4,
        },
      ],
      doc,
    );

    // Collect first entry XY per rectangle cut
    const entries: number[] = [];
    for (const line of gcode.split("\n")) {
      const match = line.match(/^G0 X([-\d.]+) Y([-\d.]+)/);
      if (match) {
        const x = parseFloat(match[1]);
        if (!entries.includes(x)) entries.push(x);
      }
    }

    // Should profile rect at X=20 first, then X=80, then X=150
    expect(entries[0]).toBeLessThan(55);
    expect(entries[1]).toBeGreaterThan(70);
    expect(entries[1]).toBeLessThan(120);
    expect(entries[2]).toBeGreaterThan(140);
  });
});

