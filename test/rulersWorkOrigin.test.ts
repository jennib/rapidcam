import { describe, expect, it } from "vitest";
import { SnapEngine } from "../src/input/snapping";
import { CADDocument, resolveOrigin } from "../src/model/document";
import { cursorReadout } from "../src/ui/statusBar";
import { COLORS } from "../src/view/colors";
import { gridTicks } from "../src/view/grid";
import { emptyOverlay } from "../src/view/overlay";
import { Renderer } from "../src/view/renderer";
import { Viewport } from "../src/view/viewport";

/**
 * The rulers count from the work origin, the same zero as the status bar.
 *
 * A New Project job is a 300 × 250 sheet with its 200 × 150 blank at (50, 50).
 * The rulers used to count from the SHEET's corner and the status bar from the
 * blank's, so hovering where the rulers read 0, 0 showed "X -50.00 Y -50.00".
 * The examples hid it: their blank starts at the sheet's corner.
 *
 * Driven through the real Renderer against a canvas that records what it
 * paints, so the test reads the numbers a user reads.
 */

interface TextCall {
  text: string;
  x: number;
  y: number;
}
interface StrokeCall {
  style: string;
  pts: number[][];
}

function recordingCanvas(w: number, h: number) {
  const texts: TextCall[] = [];
  const strokes: StrokeCall[] = [];
  let pts: number[][] = [];
  const state: Record<string, unknown> = { strokeStyle: "", fillStyle: "" };
  const ctx = new Proxy(
    {},
    {
      get(_t, prop) {
        if (prop === "measureText") return (s: string) => ({ width: s.length * 6 });
        if (prop === "canvas") return canvas;
        if (prop === "fillText")
          return (text: string, x: number, y: number) => texts.push({ text, x, y });
        if (prop === "beginPath") return () => (pts = []);
        if (prop === "moveTo" || prop === "lineTo")
          return (x: number, y: number) => pts.push([x, y]);
        if (prop === "stroke")
          return () => {
            if (pts.length) strokes.push({ style: String(state.strokeStyle), pts });
            pts = [];
          };
        if (prop === "createLinearGradient" || prop === "createPattern")
          return () => ({ addColorStop() {} });
        return state[prop as string] ?? (() => undefined);
      },
      set(_t, prop, value) {
        state[prop as string] = value;
        return true;
      },
    },
  ) as CanvasRenderingContext2D;
  const canvas = {
    getContext: () => ctx,
    width: w,
    height: h,
    style: {},
  } as unknown as HTMLCanvasElement;
  return { canvas, texts, strokes };
}

/** What New Project → Create Project makes with the defaults. */
function newProjectDoc(origin: { x: "left" | "center" | "right"; y: "front" | "center" | "back" }) {
  const doc = new CADDocument({ width: 300, height: 250 });
  doc.stockRect = { x: 50, y: 50, width: 200, height: 150 };
  doc.origin = { ...doc.origin, ...origin };
  return doc;
}

const W = 900;
const H = 700;

function paint(doc: CADDocument) {
  const view = new Viewport();
  view.setSize(W, H);
  view.fit({ min: { x: 0, y: 0 }, max: { x: doc.canvas.width, y: doc.canvas.height } });
  const rec = recordingCanvas(W, H);
  new Renderer(rec.canvas).render(doc, view, emptyOverlay());
  return { view, ...rec };
}

/** The bottom-rail (X) labels: they share one baseline near the canvas bottom. */
function xLabels(texts: TextCall[]): TextCall[] {
  return texts.filter((t) => Math.abs(t.y - (H - 3)) < 0.01 && /^-?\d/.test(t.text));
}
/** The left-rail (Y) labels. */
function yLabels(texts: TextCall[]): TextCall[] {
  return texts.filter((t) => t.x < 10 && Math.abs(t.y - (H - 3)) > 0.01 && /^-?\d/.test(t.text));
}

describe("rulers read work coordinates", () => {
  it("read 0, 0 at the blank's corner on a default New Project, as the status bar does", () => {
    const doc = newProjectDoc({ x: "left", y: "front" });
    const { view, texts } = paint(doc);
    const corner = view.worldToScreen({ x: 50, y: 50 });

    const x0 = xLabels(texts).find((t) => t.text === "0");
    const y0 = yLabels(texts).find((t) => t.text === "0");
    expect(x0, "an X ruler label reads 0").toBeDefined();
    expect(y0, "a Y ruler label reads 0").toBeDefined();
    expect(x0!.x).toBeCloseTo(corner.x, 6);
    expect(y0!.y).toBeCloseTo(corner.y, 6);
    // And the status bar, hovering there, reads the same zero.
    expect(cursorReadout({ x: 50, y: 50 }, resolveOrigin(doc), doc.displayUnit)).toEqual({
      x: "0.00",
      y: "0.00",
    });
  });

  for (const origin of [
    { x: "left", y: "front" },
    { x: "center", y: "center" },
    { x: "right", y: "back" },
  ] as const) {
    it(`every label matches the status bar under it (origin ${origin.x}/${origin.y})`, () => {
      const doc = newProjectDoc(origin);
      const { view, texts } = paint(doc);
      const xs = xLabels(texts);
      const ys = yLabels(texts);
      expect(xs.length).toBeGreaterThan(2);
      expect(ys.length).toBeGreaterThan(2);
      for (const t of xs) {
        const world = view.screenToWorld({ x: t.x, y: 0 });
        const read = cursorReadout(world, resolveOrigin(doc), doc.displayUnit).x;
        expect(Number(read)).toBeCloseTo(Number(t.text), 2);
      }
      for (const t of ys) {
        const world = view.screenToWorld({ x: 0, y: t.y });
        const read = cursorReadout(world, resolveOrigin(doc), doc.displayUnit).y;
        expect(Number(read)).toBeCloseTo(Number(t.text), 2);
      }
    });
  }

  it("inches too", () => {
    const doc = newProjectDoc({ x: "center", y: "center" });
    doc.displayUnit = "in";
    const { view, texts } = paint(doc);
    const xs = xLabels(texts);
    expect(xs.some((t) => Number(t.text) === 0)).toBe(true);
    for (const t of xs) {
      const world = view.screenToWorld({ x: t.x, y: 0 });
      const read = cursorReadout(world, resolveOrigin(doc), "in").x;
      expect(Number(read)).toBeCloseTo(Number(t.text), 3);
    }
  });

  it("puts the red/green axis lines through the work origin", () => {
    const doc = newProjectDoc({ x: "center", y: "center" });
    const { view, strokes } = paint(doc);
    const { ox, oy } = resolveOrigin(doc);
    const o = view.worldToScreen({ x: ox, y: oy });
    const green = strokes.find((s) => s.style === COLORS.axisY);
    const red = strokes.find((s) => s.style === COLORS.axisX);
    expect(green!.pts[0][0]).toBeCloseTo(Math.round(o.x) + 0.5, 6);
    expect(red!.pts[0][1]).toBeCloseTo(Math.round(o.y) + 0.5, 6);
  });

  it("renders a blank at the sheet's corner exactly as before", () => {
    // The examples: stock at 0, 0 with a left/front origin. World = work.
    const doc = new CADDocument({ width: 300, height: 250 });
    doc.stockRect = { x: 0, y: 0, width: 300, height: 250 };
    doc.origin = { ...doc.origin, x: "left", y: "front" };
    const { view, texts } = paint(doc);
    for (const t of xLabels(texts)) {
      expect(view.screenToWorld({ x: t.x, y: 0 }).x).toBeCloseTo(Number(t.text), 6);
    }
  });
});

describe("gridTicks / grid snap follow the same zero", () => {
  it("anchors lines on the origin when it is mid-step", () => {
    // A centred origin on a 150-tall blank at y 50 is y 125: off a 10 mm grid.
    const ticks = gridTicks(100, 150, 10, 125);
    expect(ticks.map((t) => t.world)).toEqual([105, 115, 125, 135, 145]);
    expect(ticks.map((t) => t.value)).toEqual([-20, -10, 0, 10, 20]);
  });

  it("snaps a click onto a drawn line, not a sheet multiple", () => {
    const doc = newProjectDoc({ x: "center", y: "center" }); // origin (150, 125)
    const view = new Viewport();
    view.scale = 1; // minor step 20 mm
    const engine = new SnapEngine();
    engine.objectSnapEnabled = false;
    engine.gridEnabled = true;
    // At 1 px/mm the minor step is 20 mm. Sheet multiples would give (160, 120);
    // the lines are drawn through (150, 125), the work zero.
    const r = engine.resolve({ x: 152, y: -128 }, view, doc);
    expect(r.world.x).toBeCloseTo(150, 9);
    expect(r.world.y).toBeCloseTo(125, 9);
    const d = engine.resolveDrag({ x: 3, y: 2 }, [{ x: 150, y: 125 }], view, doc, new Set());
    expect(d.delta.x).toBeCloseTo(0, 9);
    expect(d.delta.y).toBeCloseTo(0, 9);
  });
});
