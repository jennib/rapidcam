import { test, expect } from "vitest";
import {
  resolveTabCount,
  computeTabRegions,
  splitPathForTabs,
  pathLengths,
  standingTabWidth,
  tabWidthFor,
  DEFAULT_STANDING_TAB,
} from "../src/cam/tabs";
import { generateGCode } from "../src/cam/gcode";
import { CADDocument } from "../src/model/document";
import { RectEntity, CircleEntity } from "../src/model/entities";
import { rasterizeStock } from "../src/cam/stockRasterizer";
import type { CAMOperation } from "../src/cam/types";

test("resolveTabCount: fixed count vs one-per-spacing", () => {
  expect(resolveTabCount(200, 3, undefined)).toBe(3); // count mode
  expect(resolveTabCount(200, 3, 0)).toBe(3); // spacing 0 → count
  expect(resolveTabCount(200, 3, 40)).toBe(5); // 200/40
  expect(resolveTabCount(80, 99, 40)).toBe(2); // spacing wins over count
  expect(resolveTabCount(30, 99, 40)).toBe(1); // always at least one
  expect(resolveTabCount(200, 3.6, undefined)).toBe(4); // count rounds
});

test("by-spacing puts proportionally more tabs on a longer perimeter", () => {
  const small = resolveTabCount(200, 0, 50); // 4
  const big = resolveTabCount(400, 0, 50); // 8
  expect(computeTabRegions(200, small, 4)).toHaveLength(4);
  expect(computeTabRegions(400, big, 4)).toHaveLength(8);
});

test("tabs on a through-cut are held in real stock, not the spoilboard", () => {
  const doc = new CADDocument({ width: 200, height: 200 });
  doc.stockThickness = 10;
  doc.add(new RectEntity({ x: 0, y: 0 }, { x: 100, y: 100 }));
  const op: CAMOperation = {
    id: "p",
    name: "cut",
    type: "profile",
    entityIds: [doc.entities.find((e) => e.type === "rectangle")!.id],
    side: "outside",
    toolType: "end-mill",
    toolNumber: 1,
    diameter: 3,
    feedrate: 1000,
    plungeRate: 300,
    spindleSpeed: 18000,
    safeZ: 5,
    depth: -12,
    stepdown: 3,
    stepover: 0.4, // 2mm past the 10mm stock (through-cut)
    tabs: { enabled: true, count: 4, width: 6, height: 2 },
  };
  const g = generateGCode([op], doc);
  // Tab bridges ride at stock-bottom + height = -10 + 2 = -8, leaving 2mm of REAL
  // material. Measured from the cut floor they would sit at -12 + 2 = -10 (the stock
  // bottom) and hold nothing — that level must NOT be a tab bridge.
  expect(g).toMatch(/G1 Z-8 F/);
  expect(g).not.toMatch(/G1 Z-10 F/);
});

test("a profile with spacing tabs emits tab segments through the G-code", () => {
  const doc = new CADDocument({ width: 200, height: 200 });
  doc.add(new RectEntity({ x: 0, y: 0 }, { x: 100, y: 100 })); // perimeter 400
  const op: CAMOperation = {
    id: "p",
    name: "cut",
    type: "profile",
    entityIds: [doc.entities.find((e) => e.type === "rectangle")!.id],
    side: "outside",
    toolType: "end-mill",
    toolNumber: 1,
    diameter: 3,
    feedrate: 1000,
    plungeRate: 300,
    spindleSpeed: 18000,
    safeZ: 5,
    depth: -2,
    stepdown: 2,
    stepover: 0.4,
    tabs: { enabled: true, strategy: "spacing", count: 4, spacing: 50, width: 5, height: 1 },
  };
  const g = generateGCode([op], doc);
  // Tab segments cut at depth + height = -1 (not the full -2); they appear because
  // 400mm / 50mm ≈ 8 tabs were placed.
  expect(g).toMatch(/G1 Z-1\b/);
  expect((g.match(/G1 Z-1\b/g) || []).length).toBeGreaterThanOrEqual(8);
});

test("splitPathForTabs: overlapping regions read as one tab, not alternating false cuts", () => {
  // 16 tabs of 20.32mm on a 50.8mm-radius circle — a real user file. Spacing
  // between tab centres (~19.95mm) is narrower than the tab width, so every
  // neighbouring pair overlaps by ~0.37mm. A region boundary there is just a
  // knee the path needs, not a reliable in/out toggle: trusting it used to carve
  // 16 microscopic ~0.3mm full-depth notches into what should read as one
  // continuous tab, which looked like "no tabs" on the part.
  const n = 720;
  const r = 50.8;
  const verts = Array.from({ length: n }, (_, i) => {
    const a = (i / n) * Math.PI * 2;
    return { x: r * Math.cos(a), y: r * Math.sin(a) };
  });
  const cum = pathLengths(verts);
  const total = cum[cum.length - 1];
  const regions = computeTabRegions(total, 16, 20.32);
  const segs = splitPathForTabs(verts, cum, regions);
  expect(segs.some((s) => !s.isTab)).toBe(false);
});

test("splitPathForTabs: a real gap between non-overlapping regions still cuts clean", () => {
  const n = 360;
  const r = 50;
  const verts = Array.from({ length: n }, (_, i) => {
    const a = (i / n) * Math.PI * 2;
    return { x: r * Math.cos(a), y: r * Math.sin(a) };
  });
  const cum = pathLengths(verts);
  const total = cum[cum.length - 1]; // ~314.16
  const regions = computeTabRegions(total, 4, 10); // narrow tabs, plenty of room between them
  const segs = splitPathForTabs(verts, cum, regions);
  const cutLen = segs
    .filter((s) => !s.isTab)
    .reduce((a, s) => a + Math.hypot(s.p1.x - s.p0.x, s.p1.y - s.p0.y), 0);
  expect(cutLen).toBeGreaterThan(total - 4 * 10 - 5); // ~total minus the 4 tabs, well clear of zero
});

test("a profile on a directly-selected circle bridges tabs too, not just polygons", () => {
  // A circle profiled on its own (not via chained lines/arcs) takes a native
  // helical-bore fast path — a single G2 turn per pass — that never consulted
  // op.tabs at all. Tabs stayed "on" in the op summary while the G-code cut a
  // full uninterrupted circle on every pass: a real user's coaster came apart
  // with no warning because the geometry, not the settings, was the problem.
  const doc = new CADDocument({ width: 200, height: 200 });
  doc.stockThickness = 19.05;
  const circle = doc.add(new CircleEntity({ x: 100, y: 100 }, 50.8));
  const op: CAMOperation = {
    id: "p",
    name: "coaster",
    type: "profile",
    side: "outside",
    entityIds: [circle.id],
    toolType: "end-mill",
    toolNumber: 1,
    diameter: 6.35,
    feedrate: 1016,
    plungeRate: 304.8,
    spindleSpeed: 18000,
    safeZ: 5.08,
    depth: -19.05,
    stepdown: 1.27,
    stepover: 0.4,
    tabs: { enabled: true, strategy: "spacing", count: 4, spacing: 25.4, width: 12.7, height: 2.54 },
  };
  const g = generateGCode([op], doc);
  expect(g).toMatch(/G1 Z-16\.51 F/); // tabZOff = -19.05 + 2.54

  const hm = rasterizeStock([op], doc);
  const cell = hm.cellMM ?? 1;
  const offX = hm.offX ?? 0;
  const offY = hm.offY ?? 0;
  const toolR = 6.35 / 2;
  const ringR = 50.8 + toolR;
  let standing = 0;
  const steps = 1000;
  for (let i = 0; i < steps; i++) {
    const a = (i / steps) * Math.PI * 2;
    const gx = Math.round((100 + ringR * Math.cos(a) - offX) / cell);
    const gy = Math.round((100 + ringR * Math.sin(a) - offY) / cell);
    if (gx < 0 || gy < 0 || gx >= hm.gridW || gy >= hm.gridH) continue;
    const h = hm.data[gy * hm.gridW + gx];
    if (h > 1e-6 && h < hm.stockT - 1e-6) standing++;
  }
  expect(standing).toBeGreaterThan(0); // the preview must show at least one tab bridge
});

test("standingTabWidth: the cutter takes its whole diameter out of the span", () => {
  expect(standingTabWidth(10, 6)).toBe(4); // half a diameter off each end
  expect(standingTabWidth(6, 3)).toBe(3);
  expect(standingTabWidth(6, 6)).toBe(0); // equal to the tool: nothing survives
  expect(standingTabWidth(4, 6)).toBeLessThan(0); // narrower: cut clean away
});

test("tabWidthFor inverts it, so a derived default always leaves a real tab", () => {
  for (const dia of [1, 3, 6, 6.35, 12, 25.4]) {
    expect(standingTabWidth(tabWidthFor(dia), dia)).toBeCloseTo(DEFAULT_STANDING_TAB, 9);
  }
  // The failure it replaces: NO fixed width can do this. The 4mm that shipped
  // leaves nothing for every tool from 4mm up, the app's own default included.
  expect(standingTabWidth(4, 6)).toBeLessThanOrEqual(0);
});
