import { describe, expect, it } from "vitest";
import type { ToolpathSegment } from "../src/cam/gcodePath";
import type { Vec2 } from "../src/core/vec2";
import { type BackplotLayer, CADDocument } from "../src/model/document";
import { LineEntity } from "../src/model/entities";
import { COLORS } from "../src/view/colors";
import { emptyOverlay } from "../src/view/overlay";
import { Renderer } from "../src/view/renderer";
import { Viewport } from "../src/view/viewport";

/**
 * How the canvas draws the job's cutter paths: all of them, with the selected
 * one in front.
 *
 * The emphasis has to survive a busy drawing, so it is not carried by opacity
 * alone — the focused path is heavier, opaque, cased against the background,
 * and the only one whose rapids are drawn. Each of those is checkable here, and
 * each of them is a thing someone could quietly drop while "simplifying" the
 * draw call into one loop.
 */

const FOCUS = "#f59e42"; // TP_PALETTE[1]
const OTHER = "#4cdc9a"; // TP_PALETTE[2]
/** The drawing's own colour, so a stroke of it can be found among the rest. */
const GEOMETRY = "#ff00ff";

interface StrokeCall {
  style: string;
  width: number;
  alpha: number;
  dashed: boolean;
  pts: number[][];
}

/** An `arc()` painted with either `stroke()` (fill=false) or `fill()` (fill=true). */
interface ArcCall {
  style: string;
  alpha: number;
  width: number;
  cx: number;
  cy: number;
  r: number;
  fill: boolean;
}

/**
 * A canvas whose 2D context records each `stroke()` with the state it was
 * issued under, instead of painting.
 *
 * A Proxy rather than a hand-written stub, for the reason
 * test/polylineOutlineSeam.test.ts gives: the renderer touches a lot of the 2D
 * API, and a stub needs updating every time it touches one more.
 */
function recordingCanvas(): { canvas: HTMLCanvasElement; strokes: StrokeCall[]; arcs: ArcCall[] } {
  const strokes: StrokeCall[] = [];
  const arcs: ArcCall[] = [];
  let pts: number[][] = [];
  let dashed = false;
  let arcPending: { cx: number; cy: number; r: number } | null = null;
  const state: Record<string, unknown> = {
    strokeStyle: "",
    fillStyle: "",
    lineWidth: 0,
    globalAlpha: 1,
  };
  const ctx = new Proxy(
    {},
    {
      get(_t, prop) {
        if (prop === "measureText") return () => ({ width: 10 });
        if (prop === "canvas") return canvas;
        if (prop === "beginPath") return () => (pts = []);
        if (prop === "moveTo" || prop === "lineTo")
          return (x: number, y: number) => {
            pts.push([Math.round(x * 100) / 100, Math.round(y * 100) / 100]);
          };
        if (prop === "arc")
          return (x: number, y: number, r: number) => {
            arcPending = { cx: x, cy: y, r };
          };
        if (prop === "setLineDash") return (d: number[]) => (dashed = d.length > 0);
        if (prop === "stroke")
          return () => {
            if (arcPending) {
              arcs.push({
                cx: arcPending.cx,
                cy: arcPending.cy,
                r: arcPending.r,
                fill: false,
                style: String(state.strokeStyle),
                alpha: Number(state.globalAlpha),
                width: Number(state.lineWidth),
              });
              arcPending = null;
              return;
            }
            if (pts.length === 0) return;
            strokes.push({
              style: String(state.strokeStyle),
              width: Number(state.lineWidth),
              alpha: Number(state.globalAlpha),
              dashed,
              pts,
            });
            pts = [];
          };
        if (prop === "fill")
          return () => {
            if (arcPending) {
              arcs.push({
                cx: arcPending.cx,
                cy: arcPending.cy,
                r: arcPending.r,
                fill: true,
                style: String(state.fillStyle),
                alpha: Number(state.globalAlpha),
                width: 0,
              });
              arcPending = null;
            }
          };
        if (prop === "createLinearGradient" || prop === "createPattern")
          return () => ({ addColorStop() {} });
        return () => undefined;
      },
      set(_t, prop, value) {
        state[prop as string] = value;
        return true;
      },
    },
  ) as CanvasRenderingContext2D;
  const canvas = {
    getContext: () => ctx,
    width: 600,
    height: 400,
    style: {},
  } as unknown as HTMLCanvasElement;
  return { canvas, strokes, arcs };
}

function seg(rapid: boolean, ...pts: Vec2[]): ToolpathSegment {
  return { rapid, pts };
}

/** A two-operation job: a square cut with a rapid in, and a triangle. */
function twoLayers(): BackplotLayer[] {
  return [
    {
      opId: "focus",
      color: FOCUS,
      segments: [
        seg(true, { x: 0, y: 0 }, { x: 10, y: 10 }),
        seg(false, { x: 10, y: 10 }, { x: 40, y: 10 }, { x: 40, y: 40 }, { x: 10, y: 10 }),
      ],
    },
    {
      opId: "other",
      color: OTHER,
      segments: [
        seg(true, { x: 0, y: 0 }, { x: 60, y: 60 }),
        seg(false, { x: 60, y: 60 }, { x: 90, y: 60 }, { x: 90, y: 90 }),
      ],
    },
  ];
}

/** A drill operation: a rapid in and two pure plunges (its cutting moves). */
function drillLayer(): BackplotLayer {
  const plunge = (x: number, y: number): ToolpathSegment => ({
    rapid: false,
    plunge: true,
    pts: [
      { x, y },
      { x, y },
    ],
  });
  return {
    opId: "drill",
    color: OTHER,
    drill: true,
    diameter: 8,
    segments: [seg(true, { x: 0, y: 0 }, { x: 10, y: 10 }), plunge(10, 10), plunge(40, 40)],
  };
}

function renderWithExtras(
  layers: BackplotLayer[],
  focusId: string | null,
  scale = 3,
  showToolpathBackplot = true,
  showToolpathSwath = false,
): { strokes: StrokeCall[]; arcs: ArcCall[] } {
  const doc = new CADDocument({ width: 200, height: 200 }, "mm");
  doc.layers[0].color = GEOMETRY;
  doc.add(new LineEntity({ x: 0, y: 0 }, { x: 10, y: 0 }, "L1"));
  doc.toolpathBackplots = layers;
  doc.toolpathBackplotFocusId = focusId;
  const { canvas, strokes, arcs } = recordingCanvas();
  const view = new Viewport();
  view.setSize(600, 400);
  view.scale = scale;
  view.tx = 0;
  view.ty = 400;
  const renderer = new Renderer(canvas);
  renderer.showToolpathBackplot = showToolpathBackplot;
  renderer.showToolpathSwath = showToolpathSwath;
  renderer.render(doc, view, emptyOverlay());
  return { strokes, arcs };
}

function renderWith(
  layers: BackplotLayer[],
  focusId: string | null,
  scale = 3,
  showToolpathBackplot = true,
): StrokeCall[] {
  return renderWithExtras(layers, focusId, scale, showToolpathBackplot).strokes;
}

const inColor = (strokes: StrokeCall[], color: string) => strokes.filter((s) => s.style === color);

describe("drawing the job's cutter paths", () => {
  /**
   * The control. Everything below identifies a backplot by its colour, so the
   * suite would keep passing if some other part of the renderer happened to
   * stroke in the same colour and the backplot drew nothing at all.
   */
  it("draws nothing in a toolpath colour when there are no paths", () => {
    const strokes = renderWith([], null);
    expect(inColor(strokes, FOCUS)).toEqual([]);
    expect(inColor(strokes, OTHER)).toEqual([]);
  });

  it("draws every operation's path, selected or not", () => {
    const strokes = renderWith(twoLayers(), "focus");
    expect(inColor(strokes, FOCUS).length).toBeGreaterThan(0);
    expect(inColor(strokes, OTHER).length).toBeGreaterThan(0);
  });

  /** View ▸ Toolpaths: hiding the preview leaves the drawing, only the paths go. */
  it("draws no cutter paths when the toolpath preview is toggled off", () => {
    const strokes = renderWith(twoLayers(), "focus", 3, false);
    expect(inColor(strokes, FOCUS)).toEqual([]);
    expect(inColor(strokes, OTHER)).toEqual([]);
    // The drawing itself is still there — the toggle must not blank the canvas.
    expect(strokes.some((s) => s.style === GEOMETRY)).toBe(true);
  });

  it("draws the selected path heavier and opaque, and the rest faint", () => {
    const strokes = renderWith(twoLayers(), "focus");
    const cutFocus = inColor(strokes, FOCUS).filter((s) => !s.dashed && s.width > 2);
    const cutOther = inColor(strokes, OTHER).filter((s) => !s.dashed);
    expect(cutFocus.length).toBe(1);
    expect(cutOther.length).toBe(1);
    expect(cutFocus[0].width).toBeGreaterThan(cutOther[0].width);
    expect(cutFocus[0].alpha).toBe(1);
    expect(cutOther[0].alpha).toBeLessThan(1);
  });

  /**
   * Rapids are where the tool is NOT cutting. Worth seeing for the operation
   * you are studying; across five operations they are a scribble over the
   * drawing, so only the focused path has them.
   */
  it("draws rapids only for the selected path", () => {
    const strokes = renderWith(twoLayers(), "focus");
    expect(inColor(strokes, FOCUS).filter((s) => s.dashed).length).toBe(1);
    expect(inColor(strokes, OTHER).filter((s) => s.dashed).length).toBe(0);
  });

  /**
   * The casing — a wide stroke in the canvas background colour under the cut
   * moves — is what separates the path from the geometry it is drawn over,
   * which is in the same colour. Under every path at once it would be a dark
   * mat with the drawing beneath it, so it too goes only under the focused one.
   */
  it("cases the selected path against the background, and only that one", () => {
    const layers = twoLayers();
    const focused = renderWith(layers, "focus");
    const casings = (s: StrokeCall[]) =>
      s.filter((c) => c.style === COLORS.background && c.width >= 4);
    expect(casings(focused).length).toBe(1);
    expect(casings(renderWith(layers, null)).length).toBe(0);
  });

  it("puts the selected path on top of the others", () => {
    const strokes = renderWith(twoLayers(), "other");
    const lastOther = strokes.map((s) => s.style).lastIndexOf(OTHER);
    const lastFocus = strokes.map((s) => s.style).lastIndexOf(FOCUS);
    expect(lastOther).toBeGreaterThan(lastFocus);
  });

  /**
   * The unselected paths go UNDER the drawing and the selected one over it.
   *
   * Both on top read fine on outlines and hid the part on anything filled: a
   * relief's finishing pass is 90k points of raster scan across the whole
   * model, and examples/relief-medallion.rcam opened with its height map
   * completely buried under its own toolpath. The order carries the same
   * meaning the weight does — the selected path is the answer, the rest are
   * context — so it is not an implementation detail of one draw call.
   */
  it("keeps the unselected paths behind the drawing and the selected one in front", () => {
    const styles = renderWith(twoLayers(), "focus").map((s) => s.style);
    const geometry = styles.indexOf(GEOMETRY);
    expect(geometry, "the drawing itself was never stroked").toBeGreaterThan(-1);
    expect(styles.lastIndexOf(OTHER), "an unselected path drew over the drawing").toBeLessThan(
      geometry,
    );
    expect(styles.lastIndexOf(FOCUS), "the selected path drew under the drawing").toBeGreaterThan(
      geometry,
    );
  });

  /**
   * A backplot is tessellated for the MACHINE — 0.4mm arc chords — so zoomed
   * out to see a whole job most of its points are the same screen pixel. One
   * measured pocket is 180k of them, drawn on every frame of every pan. Points
   * that do not move the pen are dropped; the endpoint never is, so the drawn
   * path still ends exactly where the program does.
   */
  it("skips points that land on the pixel it is already at", () => {
    const pts: Vec2[] = [];
    for (let i = 0; i <= 100; i++) pts.push({ x: i * 0.4, y: 0 });
    const layer: BackplotLayer = { opId: "dense", color: OTHER, segments: [seg(false, ...pts)] };

    // 0.1 px/mm: consecutive points are 0.04px apart, far inside a pixel.
    const coarse = inColor(renderWith([layer], null, 0.1), OTHER)[0];
    expect(coarse.pts.length).toBeLessThan(10);
    expect(coarse.pts[coarse.pts.length - 1], "the path stopped short of its end").toEqual([
      Math.round(40 * 0.1 * 100) / 100,
      400,
    ]);

    // 20 px/mm: 8px apart, every one of them visible and kept.
    const fine = inColor(renderWith([layer], null, 20), OTHER)[0];
    expect(fine.pts.length).toBe(pts.length);
  });

  // --- drill-hole markers --------------------------------------------------

  /**
   * A drill's cutting moves are pure plunges — no XY extent — so the path has
   * nothing to stroke. The canvas substitutes a marker at each hole instead: a
   * bit-sized ring and a centre dot, always visible, not just when selected.
   */
  it("draws a bit-sized ring and centre dot at every drill hole, even unselected", () => {
    const { arcs } = renderWithExtras([drillLayer()], null, 3);
    const rings = arcs.filter((a) => a.style === OTHER && !a.fill);
    const dots = arcs.filter((a) => a.style === OTHER && a.fill);
    expect(rings.length).toBe(2);
    expect(dots.length).toBe(2);
    // Ring radius = bit diameter/2 × scale = 4 × 3 = 12px (above the 3px floor).
    expect(rings.map((r) => r.r)).toEqual([12, 12]);
    // Centre dot is a constant small screen radius.
    expect(dots.map((d) => d.r)).toEqual([1.6, 1.6]);
  });

  it("emphasises the marker for the selected drill and fades it otherwise", () => {
    const focused = renderWithExtras([drillLayer()], "drill", 3).arcs.filter(
      (a) => a.style === OTHER,
    );
    const unfocused = renderWithExtras([drillLayer()], null, 3).arcs.filter(
      (a) => a.style === OTHER,
    );
    expect(focused[0].alpha).toBe(1);
    expect(unfocused[0].alpha).toBeCloseTo(0.55);
  });

  it("draws no markers for non-drill operations", () => {
    const { arcs } = renderWithExtras(twoLayers(), "focus");
    const rings = arcs.filter((a) => (a.style === FOCUS || a.style === OTHER) && !a.fill);
    expect(rings).toEqual([]);
  });

  it("hides drill markers with the View ▸ Toolpaths toggle", () => {
    const { arcs } = renderWithExtras([drillLayer()], null, 3, false);
    expect(arcs.filter((a) => a.style === OTHER)).toEqual([]);
  });

  // --- inlay & two-sided layers ---------------------------------------------

  it("draws the inlay plug dashed, and only while the op is selected", () => {
    const female: BackplotLayer = {
      opId: "inl",
      color: OTHER,
      segments: [seg(false, { x: 0, y: 0 }, { x: 20, y: 20 })],
    };
    const male: BackplotLayer = {
      opId: "inl",
      color: OTHER,
      variant: "male",
      segments: [seg(false, { x: 0, y: 0 }, { x: 10, y: 10 })],
    };
    // Unselected: only the pocket is drawn, and it is solid.
    const unfocused = renderWithExtras([female, male], null, 3).strokes.filter(
      (s) => s.style === OTHER,
    );
    expect(unfocused.length).toBe(1);
    expect(unfocused[0].dashed).toBe(false);
    // Selected: both boards come forward; the plug is dashed, the pocket solid.
    // Filter to the 2.4px centreline strokes — chevrons (1.6px) ride on top.
    const focused = renderWithExtras([female, male], "inl", 3).strokes.filter(
      (s) => s.style === OTHER && s.width === 2.4,
    );
    expect(focused.length).toBe(2);
    expect(focused.map((s) => s.dashed)).toEqual([false, true]);
  });

  it("draws a bottom-face op dashed", () => {
    const layer: BackplotLayer = {
      opId: "bot",
      color: OTHER,
      face: "bottom",
      segments: [seg(false, { x: 0, y: 0 }, { x: 10, y: 10 })],
    };
    const strokes = renderWithExtras([layer], null, 3).strokes.filter((s) => s.style === OTHER);
    expect(strokes.length).toBe(1);
    expect(strokes[0].dashed).toBe(true);
  });

  it("draws an unselected relief faintly over the drawing, not hidden under it", () => {
    const relief: BackplotLayer = {
      opId: "rel",
      color: OTHER,
      relief: true,
      segments: [seg(false, { x: 0, y: 0 }, { x: 40, y: 40 })],
    };
    const { strokes } = renderWithExtras([relief], null, 3);
    const cut = strokes.filter((s) => s.style === OTHER);
    const geometry = strokes.findIndex((s) => s.style === GEOMETRY);
    expect(cut.length).toBe(1);
    // Over the drawing, unlike an ordinary unfocused path which sits under it.
    expect(strokes.indexOf(cut[0])).toBeGreaterThan(geometry);
    // Fainter than an ordinary unfocused path (0.28), so it reads as a wash.
    expect(cut[0].alpha).toBeLessThan(0.28);
  });

  it("keeps an ordinary unselected path under the drawing", () => {
    const layer: BackplotLayer = {
      opId: "plain",
      color: OTHER,
      segments: [seg(false, { x: 0, y: 0 }, { x: 40, y: 40 })],
    };
    const { strokes } = renderWithExtras([layer], null, 3);
    const cut = strokes.filter((s) => s.style === OTHER)[0];
    const geometry = strokes.findIndex((s) => s.style === GEOMETRY);
    expect(strokes.indexOf(cut)).toBeLessThan(geometry);
  });

  it("draws cut-direction chevrons only on the focused path", () => {
    const layer: BackplotLayer = {
      opId: "prof",
      color: OTHER,
      segments: [seg(false, { x: 0, y: 0 }, { x: 100, y: 0 })],
    };
    const focused = renderWithExtras([layer], "prof", 3).strokes.filter((s) => s.style === OTHER);
    const unfocused = renderWithExtras([layer], null, 3).strokes.filter((s) => s.style === OTHER);
    // Chevrons are stroked at a distinct 1.6px width, over the 2.4px centreline.
    expect(
      focused.some((s) => s.width === 1.6),
      "focused path draws chevrons",
    ).toBe(true);
    expect(
      unfocused.some((s) => s.width === 1.6),
      "unfocused path draws no chevrons",
    ).toBe(false);
  });

  it("draws the swept-width ribbon for the focused op only when enabled", () => {
    const layer: BackplotLayer = {
      opId: "prof",
      color: OTHER,
      diameter: 8,
      segments: [seg(false, { x: 0, y: 0 }, { x: 40, y: 0 })],
    };
    const withSwath = renderWithExtras([layer], "prof", 3, true, true).strokes.filter(
      (s) => s.style === OTHER,
    );
    const without = renderWithExtras([layer], "prof", 3, true, false).strokes.filter(
      (s) => s.style === OTHER,
    );
    // Ribbon lineWidth = diameter × scale = 24px.
    expect(
      withSwath.some((s) => s.width === 24),
      "enabled swath draws the tool envelope",
    ).toBe(true);
    expect(
      without.some((s) => s.width === 24),
      "disabled swath draws nothing",
    ).toBe(false);
  });

  it("draws chevrons across dense sub-pixel segments after a leading rapid move", () => {
    // A rapid plunge followed by 100 tiny 0.1mm chords that together total 10mm (30px at scale 3).
    const densePts: Vec2[] = [{ x: 0, y: 0 }];
    for (let i = 1; i <= 100; i++) {
      densePts.push({ x: i * 0.5, y: 0 }); // 50mm line divided into 100 short chords
    }
    const layer: BackplotLayer = {
      opId: "dense",
      color: OTHER,
      segments: [
        seg(true, { x: 0, y: 50 }, { x: 0, y: 0 }), // leading rapid
        { rapid: false, pts: densePts },
      ],
    };
    const focused = renderWithExtras([layer], "dense", 3).strokes.filter((s) => s.style === OTHER);
    expect(
      focused.some((s) => s.width === 1.6),
      "dense path with leading rapid draws chevrons",
    ).toBe(true);
  });
});
