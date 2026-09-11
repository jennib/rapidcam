/**
 * The help may only claim angles `orthoSnap` can actually produce.
 *
 * The help said Shift snaps along "0°, 45°, 90°, 135°, and 180° axes". It never
 * did: `orthoSnap` picks whichever cardinal axis the cursor is nearer, so a
 * cursor at 45° collapses to horizontal (#242). Nothing reddened, because prose
 * has no compiler.
 *
 * So this drives the function for the truth and holds the sentence against it.
 */

import { describe, expect, it } from "vitest";
import { orthoSnap } from "../src/input/snapping";
import { HELP_TOPICS } from "../src/docs/helpContent";

/** Degrees `orthoSnap` actually lands on, measured by sweeping it. */
function achievableAngles(): Set<number> {
  const start = { x: 0, y: 0 };
  const found = new Set<number>();
  for (let deg = 0; deg < 360; deg += 1) {
    const t = (deg * Math.PI) / 180;
    const r = orthoSnap(start, { x: 100 * Math.cos(t), y: 100 * Math.sin(t) });
    let out = Math.round((Math.atan2(r.y, r.x) * 180) / Math.PI);
    if (out < 0) out += 360;
    found.add(out);
  }
  return found;
}

/**
 * Degree figures a sentence claims that the snap cannot deliver.
 *
 * A function rather than an inline assertion so the guard itself can be tested
 * against a sentence known to be wrong — otherwise "the help mentions no bad
 * angle" passes just as happily when the help mentions no angle at all.
 */
function unsupportedAngleClaims(text: string, achievable: Set<number>): number[] {
  const claimed = [...text.matchAll(/(\d+)\s*°/g)].map((m) => Number(m[1]));
  // 180 and 0 are the same axis to a snap that returns a point, not a heading;
  // normalise both the claim and the measurement onto [0, 180).
  const axes = new Set([...achievable].map((a) => a % 180));
  return claimed.filter((d) => !axes.has(d % 180));
}

describe("orthoSnap claims", () => {
  it("lands only on the two cardinal axes", () => {
    expect([...achievableAngles()].sort((a, b) => a - b)).toEqual([0, 90, 180, 270]);
  });

  it("catches a sentence claiming 45°", () => {
    // The positive control. Without it, the check below would pass on a help
    // page that said nothing about angles at all.
    const bad = "Hold Shift to snap along 0°, 45°, 90°, 135°, and 180° axes.";
    expect(unsupportedAngleClaims(bad, achievableAngles())).toEqual([45, 135]);
  });

  it("finds no unachievable angle in the help's orthogonal-snap line", () => {
    // Scoped to the one sentence that describes this snap, NOT to the whole
    // help: the help legitimately names 118° and 135° drill points and 30/60/
    // 90/120° V-bits, and a guard that fails on those is a guard someone
    // deletes the first time they document a tool.
    const line = helpLinesMatching(/orthogonal snap/i);
    expect(line, "the help should still describe the orthogonal snap").toHaveLength(1);
    expect(unsupportedAngleClaims(line[0], achievableAngles())).toEqual([]);
  });
});

/** Every help string matching `re`, flattened out of the nested topic data. */
function helpLinesMatching(re: RegExp): string[] {
  const out: string[] = [];
  const walk = (v: unknown): void => {
    if (typeof v === "string") {
      if (re.test(v)) out.push(v);
    } else if (Array.isArray(v)) {
      for (const x of v) walk(x);
    } else if (v && typeof v === "object") {
      for (const x of Object.values(v)) walk(x);
    }
  };
  walk(HELP_TOPICS);
  return out;
}
