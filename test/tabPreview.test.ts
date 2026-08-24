/**
 * What a tab actually LEAVES STANDING, measured off the 3-D preview's height
 * field. Run with: npx vitest run test/tabPreview.test.ts
 *
 * `TabDef.width` is the arc-length of the span the toolpath rides over at tab
 * height, and the cutter sweeps its own radius into each end of that span — so
 * the tab that survives is `width - diameter`, not `width`. The app shipped a
 * fixed 4mm default width, which leaves NOTHING for any cutter from 4mm up,
 * including its own ⌀6mm default end mill.
 *
 * Nothing caught that, because every surface agreed the tabs were there: the op
 * summary listed them, the emitted G-code carried real bridge moves at tab
 * height (test/tabs.test.ts asserts exactly that, and still passes with a tab of
 * zero width), and the preview faithfully stamped each tab — then cut it off
 * with the same pass. The only witness is the standing material itself, so these
 * measure it rather than asking whether tabs were "applied".
 */

import { test, expect } from "vitest";
import { CADDocument } from "../src/model/document";
import { LineEntity } from "../src/model/entities";
import { rasterizeStock } from "../src/cam/stockRasterizer";
import { standingTabWidth, tabWidthFor } from "../src/cam/tabs";
import type { CAMOperation } from "../src/cam/types";

/** A 160 × 110mm rectangle drawn as 4 lines, well inside a 200 × 150mm stock. */
const PART = { x0: 20, y0: 20, x1: 180, y1: 130 };

function tabbedProfile(doc: CADDocument, diameter: number, width: number): CAMOperation {
  const p = [
    { x: PART.x0, y: PART.y0 },
    { x: PART.x1, y: PART.y0 },
    { x: PART.x1, y: PART.y1 },
    { x: PART.x0, y: PART.y1 },
  ];
  const ids = p.map((a, i) => doc.add(new LineEntity(a, p[(i + 1) % 4])).id);
  return {
    id: "op",
    name: "Profile",
    type: "profile",
    side: "outside",
    entityIds: ids,
    toolType: "end-mill",
    toolNumber: 1,
    diameter,
    feedrate: 1000,
    plungeRate: 300,
    spindleSpeed: 18000,
    safeZ: 5,
    depth: -10, // through the 10mm stock
    stepdown: 1.5,
    stepover: 0.4,
    tabs: { enabled: true, strategy: "count", count: 4, spacing: 0, width, height: 2 },
  };
}

/**
 * The longest unbroken run of standing material (mm) along the kerf centreline
 * of the part's bottom edge — i.e. the tab you could actually put a chisel to.
 *
 * "Standing" is strictly between the spoilboard and the untouched surface: 0 is
 * cut through and `stockT` is stock the profile never reached. Four evenly
 * spaced tabs on a rectangle put exactly one on each edge, so this row always
 * crosses a tab.
 */
function measureTab(diameter: number, width: number): number {
  const doc = new CADDocument({ width: 200, height: 150 });
  doc.stockThickness = 10;
  const hm = rasterizeStock([tabbedProfile(doc, diameter, width)], doc);
  const cell = hm.cellMM ?? 1;
  const row = Math.round((PART.y0 - diameter / 2) / cell); // outside kerf centreline
  let run = 0;
  let best = 0;
  for (let x = 0; x < hm.gridW; x++) {
    const h = hm.data[row * hm.gridW + x];
    if (h > 1e-6 && h < hm.stockT - 1e-6) best = Math.max(best, ++run);
    else run = 0;
  }
  return best * cell;
}

test("the tab left standing in the preview is width MINUS the tool diameter", () => {
  // One cell (0.25mm at the preview's 4 cells/mm) of quantisation either way.
  for (const [dia, width] of [
    [6, 10],
    [6, 12],
    [3, 6],
    [3, 8],
  ] as const) {
    expect(measureTab(dia, width)).toBeCloseTo(standingTabWidth(width, dia), 0);
  }
});

test("a tab no wider than the cutter leaves nothing at all — the shipped 4mm default", () => {
  // The exact case a user hit: the app's own ⌀6mm default end mill against the
  // app's own 4mm default tab width.
  expect(measureTab(6, 4)).toBe(0);
  // And the boundary: equal to the tool is still nothing, not "a sliver".
  expect(measureTab(6, 6)).toBe(0);
});

test("tabWidthFor sizes a default that survives the tool it was sized for", () => {
  // The positive control the fix turns on: the derived default leaves a real tab
  // for every tool, which no fixed width can do.
  for (const dia of [3, 6, 12]) {
    expect(measureTab(dia, tabWidthFor(dia))).toBeCloseTo(4, 0);
  }
});
