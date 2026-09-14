import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { planTabs } from "../src/cam/tabs";

/**
 * The preview and the program must agree about how high a tab is.
 *
 * `tabsBySpacing`, `hasTabs` and `tabZOff` were written out twice — in
 * `cam/gcode.ts`, which posts the program, and in `cam/stockRasterizer.ts`,
 * which carves the 3-D preview. Nine near-identical lines, differing only in a
 * variable name, and the rasterizer's copy carried the comment "Match the
 * G-code … See cam/gcode.ts". That comment IS the defect: the only thing keeping
 * the two in step was a note asking the next person to remember.
 *
 * Drift there has a particular shape. The preview would show tabs at one height
 * while the machine cut them at another — and the preview is precisely where a
 * user checks whether their part is still held. Nothing downstream would say a
 * word: the program still emits bridge moves, the preview still stamps them.
 *
 * So the numbers live in one function now, and this holds the arithmetic that
 * makes a tab hold anything.
 */

describe("planTabs", () => {
  const TABS = { enabled: true, count: 4, width: 10, height: 2 };

  it("measures the tab from the STOCK BOTTOM on a through-cut", () => {
    // The whole reason for the `max`. Cutting 2mm past 10mm stock, a tab
    // measured from the CUT FLOOR would sit at -10 — exactly the stock bottom,
    // holding nothing at all. From the stock bottom it sits at -8 and holds 2mm.
    expect(planTabs(TABS, -12, 10).floorZ).toBe(-8);
  });

  it("measures a shallow cut from its own floor", () => {
    // The other half of the `max`: this cut never reaches the stock bottom, so
    // clamping to it would put the tab ABOVE the material the pass removed.
    expect(planTabs(TABS, -4, 10).floorZ).toBe(-2);
  });

  it("is inactive, and floorZ 0, when a tab would leave nothing", () => {
    for (const [why, t] of [
      ["disabled", { ...TABS, enabled: false }],
      ["no count and no spacing", { ...TABS, count: 0 }],
      ["zero width", { ...TABS, width: 0 }],
      ["zero height", { ...TABS, height: 0 }],
      ["absent", undefined],
    ] as const) {
      const p = planTabs(t, -12, 10);
      expect(p.active, why).toBe(false);
      expect(p.floorZ, why).toBe(0);
    }
  });

  it("counts by spacing only when a real spacing is given", () => {
    expect(planTabs({ ...TABS, strategy: "spacing", spacing: 80 }, -12, 10)).toMatchObject({
      active: true,
      bySpacing: true,
      spacing: 80,
    });
    // Strategy set but no spacing falls back to the count, and must not report
    // a spacing of 0 to the region splitter.
    expect(planTabs({ ...TABS, strategy: "spacing", spacing: 0 }, -12, 10)).toMatchObject({
      active: true,
      bySpacing: false,
      spacing: undefined,
    });
  });

  it("a spacing strategy can carry a zero count", () => {
    // `count: 0` with a spacing is legitimate — the count is derived from the
    // perimeter — and the old inline guard allowed it. Pinned so a tidy-up of
    // the `||` cannot quietly disable spacing-based tabs.
    expect(planTabs({ ...TABS, count: 0, strategy: "spacing", spacing: 60 }, -12, 10).active).toBe(
      true,
    );
  });
});

describe("neither the program nor the preview keeps its own copy", () => {
  // Source scan rather than comparing two functions, because after the extraction
  // there is no second function to compare: the failure being guarded is somebody
  // inlining the arithmetic again, which is how it got written twice before.
  for (const rel of ["src/cam/gcode.ts", "src/cam/stockRasterizer.ts"]) {
    it(`${rel} uses planTabs`, () => {
      const src = readFileSync(join(process.cwd(), rel), "utf8");
      expect(src.length, `${rel} read as empty`).toBeGreaterThan(1000);
      expect(src.includes("planTabs"), `${rel} does not call planTabs`).toBe(true);
      expect(
        /const tabZOff\s*=\s*hasTabs\s*\?/.test(src),
        `${rel} computes tabZOff inline again`,
      ).toBe(false);
    });
  }
});
