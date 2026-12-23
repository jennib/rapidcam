/**
 * Tracing a photo of real objects: which side of the threshold is the subject,
 * and room round it so the object drops into its pocket.
 */
import { describe, expect, it } from "vitest";
import { isDarkSubject, subjectThreshold, traceImageOutline } from "../src/cam/imageTrace";
import type { Vec2 } from "../src/core/vec2";

const W = 100;
const H = 80;
const AT = { position: { x: 0, y: 0 }, widthMM: 100, heightMM: 80 };

/** A picture of rectangles (pixels, y down) on a flat ground. */
function picture(ground: number, subject: number, rects: [number, number, number, number][]) {
  const g = new Uint8Array(W * H).fill(ground);
  for (const [x0, y0, x1, y1] of rects)
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) g[y * W + x] = subject;
  return g;
}
const size = (pts: Vec2[]) => {
  const xs = pts.map((p) => p.x);
  const ys = pts.map((p) => p.y);
  return [Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)];
};

describe("which side of the threshold is the subject", () => {
  const box: [number, number, number, number][] = [[30, 20, 70, 50]];

  it("is the dark side for a tool on a light board, and the light side on a dark one", () => {
    expect(isDarkSubject(picture(220, 40, box), W, H)).toBe(true);
    expect(isDarkSubject(picture(20, 200, box), W, H)).toBe(false);
  });

  it("goes by the picture's edge, not by which side has more pixels", () => {
    // The object covers most of the frame: counting pixels would call it the ground.
    const big: [number, number, number, number][] = [[5, 5, 95, 75]];
    expect(isDarkSubject(picture(220, 40, big), W, H)).toBe(true);
    expect(isDarkSubject(picture(20, 200, big), W, H)).toBe(false);
  });

  it("still finds the ground when the object runs off one side", () => {
    expect(isDarkSubject(picture(220, 40, [[30, 0, 70, 50]]), W, H)).toBe(true);
  });

  it("gives a threshold that keeps the object and drops the ground, however close they are", () => {
    for (const [ground, subject] of [
      [220, 40],
      [20, 200],
      [101, 100],
      [100, 101],
    ]) {
      const gray = picture(ground, subject, box);
      const invert = isDarkSubject(gray, W, H);
      const loops = traceImageOutline(gray, W, H, AT, {
        threshold: subjectThreshold(gray, invert),
        invert,
      });
      expect(loops, `${subject} on ${ground}`).toHaveLength(1);
      expect(size(loops[0].points)).toEqual([40, 30]);
    }
  });
});

describe("clearance round a traced outline", () => {
  const trace = (gray: Uint8Array, clearanceMM: number, mode: "outer" | "all" = "outer") =>
    traceImageOutline(gray, W, H, AT, { threshold: 128, mode, clearanceMM });

  it("adds the same room on every side", () => {
    const gray = picture(0, 255, [[30, 20, 70, 50]]);
    const [w0, h0] = size(trace(gray, 0)[0].points);
    const [w, h] = size(trace(gray, 1.5)[0].points);
    expect(w - w0).toBeCloseTo(3, 1);
    expect(h - h0).toBeCloseTo(3, 1);
  });

  it("makes a hole smaller, not bigger: the solid grows both ways", () => {
    const gray = picture(0, 255, [[20, 10, 80, 70]]);
    for (let y = 30; y < 50; y++) for (let x = 40; x < 60; x++) gray[y * W + x] = 0;
    const loops = trace(gray, 2, "all");
    expect(loops.map((l) => l.isOuter)).toEqual([true, false]);
    expect(size(loops[0].points)[0]).toBeCloseTo(64, 1);
    expect(size(loops[1].points)[0]).toBeCloseTo(16, 1);
    // Wound like any other traced loop, so a pocket of both still has its island.
    const area = (p: Vec2[]) =>
      p.reduce((a, q, i) => a + q.x * p[(i + 1) % p.length].y - p[(i + 1) % p.length].x * q.y, 0);
    expect(area(loops[0].points)).toBeGreaterThan(0);
    expect(area(loops[1].points)).toBeLessThan(0);
  });

  it("joins two objects whose clearances meet, so no pocket cuts across another", () => {
    const gray = picture(0, 255, [
      [20, 20, 40, 60],
      [43, 20, 63, 60],
    ]);
    expect(trace(gray, 1)).toHaveLength(2);
    expect(trace(gray, 2)).toHaveLength(1);
  });

  it("reports the area it returns", () => {
    const [l] = trace(picture(0, 255, [[30, 20, 70, 50]]), 1);
    expect(l.areaMM2).toBeGreaterThan(40 * 30 + 2 * 70 - 1);
    expect(l.areaMM2).toBeLessThan(42 * 32);
  });
});
