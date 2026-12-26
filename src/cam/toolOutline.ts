import type { RasterToolSpec } from "./stockRasterizer";

/** The dot of light drawn for a laser, mm. Its toolpaths carry no diameter to draw. */
const BEAM = { radius: 0.6, length: 3 };

/**
 * The cutter's shape as drawn while a job plays: height over its point and radius, from
 * the bottom up, both ends closed. At most MAX_OUTLINE points (cutsShaders.ts).
 */
export function toolOutline(tool: RasterToolSpec, laser: boolean): [number, number][] {
  if (laser)
    return [
      [0, 0],
      [0, BEAM.radius],
      [BEAM.length, BEAM.radius],
      [BEAM.length, 0],
    ];
  const R = tool.diameter / 2;
  const cutting = cuttingEnd(tool, R);
  // A short cutting head and a longer, slightly narrower shank over it: that step is
  // what makes it read as a tool.
  const top = cutting[cutting.length - 1][0] + R * 0.4;
  const shank = Math.max(R * 6, 16);
  const all: [number, number][] = [
    ...cutting,
    [top, R * 0.85],
    [top + shank, R * 0.85],
    [top + shank, 0],
  ];
  return cutting[0][1] > 0 ? [[cutting[0][0], 0], ...all] : all;
}

function cuttingEnd(tool: RasterToolSpec, R: number): [number, number][] {
  const tipR = Math.min(R, Math.max(0, tool.tipDiameter ?? 0) / 2);
  /** How far up a cone of this full angle is `r` wide. */
  const rise = (r: number, angle: number): number =>
    r / Math.max(Math.tan((angle * Math.PI) / 360), 0.05);
  const ball = (r: number): [number, number][] =>
    Array.from({ length: 9 }, (_, i) => {
      const a = (i / 8) * (Math.PI / 2);
      return [r * (1 - Math.cos(a)), r * Math.sin(a)];
    });
  switch (tool.toolType) {
    case "ball-nose":
      return [...ball(R), [R * 3, R]];
    case "tapered-ball-nose":
      return [...ball(tipR), [tipR + rise(R - tipR, tool.vAngle ?? 30), R]];
    case "v-bit":
      return [
        [0, tipR],
        [rise(R - tipR, tool.vAngle ?? 60), R],
      ];
    case "drill": {
      const point = rise(R, tool.tipAngle ?? 118);
      return [
        [0, 0],
        [point, R],
        [point + R * 2, R],
      ];
    }
    default:
      return [
        [0, R],
        [R * 2, R],
      ];
  }
}
