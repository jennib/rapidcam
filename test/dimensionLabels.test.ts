// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DIM_LABELS, describeDimension } from "../src/ui/dimensionLabels";
import {
  DEGREE_DIMENSION_TYPES,
  type Dimension,
  type DimensionType,
} from "../src/model/dimensions";

/**
 * One name per dimension type, and an angle that reads as an angle.
 *
 * Two bugs, both from the same table being written twice. `designTree.ts` and
 * `propertiesBar.ts` each had their own `DIM_LABELS`, and they had already
 * drifted — the same dimension was "Arc length" in one panel and "Arc Length" in
 * the other, "Line to line" / "Line to Line", and `circle-gap` was "Gap" in the
 * tree and "Circle Gap" in the properties panel. The tree's copy was also typed
 * `Record<string, string>` rather than `Record<DimensionType, string>`, so it had
 * no compile-time obligation to cover a new type at all: it would have fallen
 * through to `?? dim.type` and shown the raw id.
 *
 * The second bug rode along in `describeDimension`, which branched on
 * `dim.type === "angle"` to choose `formatAngle`. `angle-x` and `arc-sweep` are
 * angles too — and are stored in DEGREES — so both fell to the length formatter
 * and the Design Tree announced a 45° line as **"Angle to X 45.00 mm"**. Reachable:
 * `dimensionTool.angleDim` places a VISIBLE `angle-x`, which the format guide
 * documents ("pick a line, click open space, then Tab"), and the tree lists every
 * dimension that is not `hidden`.
 */

const dim = (type: DimensionType, value: number): Dimension => ({
  id: "d",
  type,
  points: [],
  entities: [],
  value,
  driving: true,
  offset: 0,
});

describe("dimension labels", () => {
  it("covers every dimension type exactly once", () => {
    // `Record<DimensionType, string>` makes a MISSING type a compile error; this
    // catches the other direction (a stale key left behind after a rename) and
    // proves the table is not empty.
    const keys = Object.keys(DIM_LABELS) as DimensionType[];
    expect(keys.length).toBeGreaterThan(8);
    expect(new Set(Object.values(DIM_LABELS)).size, "two types share a label").toBe(keys.length);
  });

  it("is the only copy — no panel keeps its own", () => {
    // The drift this file exists for. Both panels must read the shared table;
    // a second literal table is how the first two got out of step.
    //
    // Paths off `process.cwd()` rather than `import.meta.url`: this file runs
    // under happy-dom, where `import.meta.url` is not a `file:` URL and
    // `readFileSync(new URL(...))` throws.
    const panels = ["src/ui/designTree.ts", "src/ui/propertiesBar.ts"];
    for (const rel of panels) {
      const src = readFileSync(join(process.cwd(), rel), "utf8");
      // Assert the instrument: a mistyped path would read an empty string and
      // report every panel clean.
      expect(src.length, `${rel} read as empty`).toBeGreaterThan(500);
      expect(/const DIM_LABELS\s*(:|=)/.test(src), `${rel} declares its own DIM_LABELS`).toBe(
        false,
      );
      expect(src.includes("dimensionLabels"), `${rel} does not use the shared table`).toBe(true);
    }
  });
});

describe("describeDimension", () => {
  it("renders a length with its unit", () => {
    expect(describeDimension(dim("diameter", 35), "mm")).toBe("Diameter 35.00 mm");
  });

  it("renders the radians-valued angle as degrees", () => {
    // `angle` stores radians; formatAngle converts. The control for the two below.
    expect(describeDimension(dim("angle", Math.PI / 4), "mm")).toBe("Angle 45.00°");
  });

  for (const type of DEGREE_DIMENSION_TYPES) {
    it(`renders ${type} as an angle, not a length`, () => {
      // Stored in DEGREES already, so it must NOT go through formatAngle's
      // radians conversion either — 45 must read as 45°, not 2578°.
      const out = describeDimension(dim(type, 45), "mm");
      expect(out, `${type} announced as a length`).not.toMatch(/mm|in$/);
      expect(out).toContain("45.00°");
    });
  }

  it("a degrees dimension reads the same in an inch project", () => {
    // Angles have no unit system. A document in inches must not restate them.
    for (const type of DEGREE_DIMENSION_TYPES) {
      expect(describeDimension(dim(type, 30), "in")).toBe(
        describeDimension(dim(type, 30), "mm"),
      );
    }
  });
});
