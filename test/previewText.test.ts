import { describe, expect, it } from "vitest";
import { CADDocument } from "../src/model/document";
import { COLORS } from "../src/view/colors";
import { type PreviewShape, emptyOverlay } from "../src/view/overlay";
import { Renderer } from "../src/view/renderer";
import { Viewport } from "../src/view/viewport";

/**
 * The live value beside the cursor (Measure, Offset, Fillet...) was 11px grey on
 * a see-through plate, and could not be read over a wood preview.
 */

const W = 800;
const H = 600;

interface Drawn {
  text: string;
  px: number;
  style: string;
  x: number;
  y: number;
}
interface Plate {
  style: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Draw one label with its anchor at screen (sx, sy). A character is 0.6 of the text size wide. */
function draw(label: { text: string; detail?: string }, sx: number, sy: number, turned = false) {
  const texts: Drawn[] = [];
  const plates: Plate[] = [];
  const state: Record<string, unknown> = { font: "10px sans-serif" };
  const px = () => Number(/(\d+)px/.exec(String(state.font))?.[1]);
  const ctx = new Proxy(state, {
    get(target, prop: string) {
      if (prop === "measureText") return (s: string) => ({ width: s.length * px() * 0.6 });
      if (prop === "fillText")
        return (text: string, x: number, y: number) =>
          texts.push({ text, px: px(), style: String(target.fillStyle), x, y });
      if (prop === "fillRect")
        return (x: number, y: number, w: number, h: number) =>
          plates.push({ style: String(target.fillStyle), x, y, w, h });
      if (prop in target) return target[prop];
      return () => ({ addColorStop() {} });
    },
    set(target, prop: string, value) {
      target[prop] = value;
      return true;
    },
  });
  const canvas = { getContext: () => ctx, width: W, height: H, style: {} } as unknown as HTMLCanvasElement;
  const view = new Viewport();
  view.setSize(W, H);
  const pos = view.screenToWorld({ x: sx, y: sy });
  if (turned) view.turnTo(-0.52, 0.73, view.screenToWorld({ x: W / 2, y: H / 2 }));
  // Where the drawing's own plane has it: the whole plane is turned afterwards.
  const anchor = view.worldToScreen(pos);
  const shape: PreviewShape = { kind: "text", pos, ...label, dx: 12, dy: -18 };
  new Renderer(canvas).render(new CADDocument({ width: 200, height: 150 }), view, { ...emptyOverlay(), previews: [shape] });
  const mine = texts.filter((t) => t.text === label.text || t.text === label.detail);
  const plate = plates.filter((p) => p.style === COLORS.previewTextBg);
  expect(mine).toHaveLength(label.detail ? 2 : 1);
  expect(plate).toHaveLength(1);
  return { texts: mine, plate: plate[0], anchor };
}

function luminance(hex: string): number {
  const c = (i: number) => {
    const v = Number.parseInt(hex.slice(i, i + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * c(1) + 0.7152 * c(3) + 0.0722 * c(5);
}

const MEASURE = { text: "13.755 in", detail: "Δx -0.066  Δy -13.755  ∠ -90.3°" };

describe("a tool's live value label", () => {
  it("is large, on a solid plate, at AAA contrast", () => {
    const { texts, plate } = draw({ text: "0.25 in" }, 400, 300);
    expect(texts[0].px).toBeGreaterThanOrEqual(15);
    // A six-digit hex has no alpha: nothing behind the plate shows through.
    expect(plate.style).toMatch(/^#[0-9a-f]{6}$/i);
    const ratio = (luminance(texts[0].style) + 0.05) / (luminance(plate.style) + 0.05);
    expect(ratio).toBeGreaterThanOrEqual(7);
  });

  it("shows a measured distance larger than its detail line, above the line measured", () => {
    const { texts, plate } = draw(MEASURE, 400, 300);
    const [head, detail] = texts;
    expect(head.text).toBe(MEASURE.text);
    expect(head.px).toBeGreaterThan(detail.px);
    expect(detail.px).toBeGreaterThanOrEqual(15);
    expect(detail.y - head.y).toBeGreaterThanOrEqual((head.px + detail.px) / 2);
    expect(plate.y + plate.h).toBeLessThan(300);
  });

  it("stays with its line in a turned view, where the canvas shows more than the flat one", () => {
    for (const [sx, sy] of [
      [W - 5, -250],
      [-150, H + 200],
    ]) {
      const { plate, anchor } = draw(MEASURE, sx, sy, true);
      expect(plate.x - anchor.x).toBeCloseTo(4, 6);
      expect(anchor.y - (plate.y + plate.h)).toBeCloseTo(5, 6);
    }
  });

  it("changes sides at the right edge instead of covering what it measures", () => {
    const { plate } = draw(MEASURE, W - 20, 300);
    expect(plate.x + plate.w).toBeLessThan(W - 20);
  });

  it.each([
    ["right", W - 5, 300],
    ["top", 400, 5],
    ["left", -200, 300],
    ["bottom", 400, H + 200],
  ])("stays inside the canvas at the %s edge", (_edge, sx, sy) => {
    const { plate } = draw(MEASURE, sx, sy);
    expect(plate.x).toBeGreaterThanOrEqual(0);
    expect(plate.y).toBeGreaterThanOrEqual(0);
    expect(plate.x + plate.w).toBeLessThanOrEqual(W);
    expect(plate.y + plate.h).toBeLessThanOrEqual(H);
  });
});
