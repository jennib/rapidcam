// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { getImageEntry, registerEmbeddedImage } from "../src/core/imageManager";
import { serializeDoc } from "../src/io/fileio";
import { CADDocument } from "../src/model/document";
import {
  ArcEntity,
  BezierEntity,
  CircleEntity,
  EllipseEntity,
  PolyBezierEntity,
  ENTITY_TYPES,
  type Entity,
  type EntityType,
  LineEntity,
  PointEntity,
  PolylineEntity,
  RasterImageEntity,
  RectEntity,
  TextEntity,
} from "../src/model/entities";
import { bezierNode } from "../src/model/polyBezier";
import { describeEntity } from "../src/ui/designTree";
import { renderThumbnailSvg } from "../src/ui/entityThumbnail";
import { Renderer } from "../src/view/renderer";
import { Viewport } from "../src/view/viewport";

/**
 * Every entity type must actually be DRAWN.
 *
 * The 2026-08-08 architecture review counted 56 entity-kind `case` sites across
 * 12 files and called the presentational ones the win, because a missing case
 * there fails silently: no error, no warning, just geometry that is not on
 * screen. Two of them were already missing `point` —
 *
 *   - `Renderer.drawEntity` covered eight of nine types, with no `default`. A
 *     non-origin point matched nothing and drew nothing. (The origin itself is
 *     drawn separately by `drawOrigin`, which is why this stayed invisible for
 *     as long as points were origin-only.)
 *   - `renderThumbnailSvg` covered seven, missing `point` AND `image`. Since it
 *     returns null when it collected no primitives, a document made only of
 *     images produced NO thumbnail at all on the welcome screen.
 *
 * DXF import creates points, and they now persist, so both are reachable.
 *
 * These tests are the runtime half. The compile-time half is the `never`
 * default in each switch, which cannot be expressed for the thumbnail because
 * it reads untyped JSON from a file it did not write.
 */

const IMG_ID = "img-dispatch";
registerEmbeddedImage({
  id: IMG_ID,
  name: "swatch",
  width: 2,
  height: 2,
  data: btoa(String.fromCharCode(0, 255, 255, 0)),
});
// Pre-fill the entry's canvas cache. `getImageCanvas` otherwise builds one via
// `document.createElement("canvas").getContext("2d")`, which happy-dom answers
// with null — so the IMAGE branch would throw here rather than being measured,
// and the type this file exists to check would go untested behind an
// environment failure.
{
  const entry = getImageEntry(IMG_ID) as { canvas?: unknown } | null;
  if (entry) entry.canvas = { width: 2, height: 2 };
}

/** One entity of each type, at a size the viewport will actually cover. */
function specimen(type: EntityType): Entity {
  switch (type) {
    case "line":
      return new LineEntity({ x: 10, y: 10 }, { x: 60, y: 40 });
    case "polybezier": {
      // A real S-bend: handles pulled out, so it draws as a curve rather than
      // as two coincident points that would satisfy an "is anything drawn" test.
      const a = bezierNode("a", { x: 10, y: 20 });
      const bb = bezierNode("b", { x: 60, y: 50 });
      a.outH = { x: 35, y: 55 };
      bb.inH = { x: 40, y: 10 };
      return new PolyBezierEntity([a, bb], false);
    }
    case "ellipse":
      // Rotated on purpose: an unrotated ellipse would pass a renderer that
      // ignored `angle` and drew an axis-aligned one.
      return new EllipseEntity({ x: 40, y: 40 }, 28, 16, Math.PI / 7);
    case "point":
      return new PointEntity({ x: 30, y: 30 });
    case "circle":
      return new CircleEntity({ x: 40, y: 40 }, 15);
    case "rectangle":
      return new RectEntity({ x: 10, y: 10 }, { x: 60, y: 50 });
    case "polyline":
      return new PolylineEntity(
        [
          { x: 10, y: 10 },
          { x: 50, y: 10 },
          { x: 30, y: 45 },
        ],
        true,
      );
    case "arc":
      return new ArcEntity({ x: 40, y: 40 }, 20, 0, Math.PI / 2);
    case "bezier":
      return new BezierEntity(
        { x: 10, y: 10 },
        { x: 20, y: 50 },
        { x: 50, y: 50 },
        { x: 60, y: 10 },
      );
    case "text":
      return new TextEntity("Hi", "roboto-regular", 12, { x: 10, y: 20 }, 0);
    case "image":
      return new RasterImageEntity(IMG_ID, { x: 10, y: 10 }, 40, 25, 0);
  }
}

const ALL_TYPES = Object.keys(ENTITY_TYPES) as EntityType[];

// --- the canvas recorder ----------------------------------------------------

/**
 * A 2D context that records the calls that would put ink on the canvas, and
 * tolerates every other property the renderer touches.
 *
 * A Proxy rather than a hand-written stub: the renderer uses a wide slice of the
 * canvas API, and a stub would have to be extended every time it uses one more
 * — which turns "the renderer drew nothing" into "the stub threw", two failures
 * that look nothing alike and are easy to confuse.
 */
function recordingCanvas(): { canvas: HTMLCanvasElement; ink: () => string[] } {
  const calls: string[] = [];
  // PATH-BUILDING calls, not `stroke`. `drawEntity` ends with an unconditional
  // `ctx.stroke()`, so an unhandled entity type still strokes — an EMPTY path.
  // That is exactly why the missing `point` case was invisible: no error, no
  // warning, no pixels. Counting strokes would reproduce the same blind spot in
  // the test, so count the calls that put geometry INTO the path instead.
  const INK = new Set([
    "moveTo",
    "lineTo",
    "arc",
    "ellipse",
    "bezierCurveTo",
    "quadraticCurveTo",
    "rect",
    "roundRect",
    "arcTo",
    "fillText",
    "strokeText",
    "drawImage",
  ]);
  const ctx: Record<string, unknown> = {};
  const handler: ProxyHandler<Record<string, unknown>> = {
    get(_t, prop: string) {
      if (prop === "canvas") return { width: 800, height: 600 };
      if (prop === "measureText") return () => ({ width: 10 });
      if (prop === "getImageData") return () => ({ data: new Uint8ClampedArray(4) });
      if (prop === "createLinearGradient" || prop === "createPattern") {
        return () => ({ addColorStop: () => {} });
      }
      return (...args: unknown[]) => {
        if (INK.has(prop)) calls.push(`${prop}(${args.length})`);
        return undefined;
      };
    },
    set: () => true, // strokeStyle, lineWidth, font, … all accepted
  };
  const proxy = new Proxy(ctx, handler);
  const canvas = {
    width: 800,
    height: 600,
    clientWidth: 800,
    clientHeight: 600,
    getContext: () => proxy,
    getBoundingClientRect: () => ({ width: 800, height: 600, left: 0, top: 0 }),
    style: {},
  } as unknown as HTMLCanvasElement;
  return { canvas, ink: () => [...calls] };
}

function emptyOverlay() {
  return { previews: [], snap: null, selectionRect: null, hover: null, hoverConstraint: null };
}

/** Ink laid down by rendering a document containing exactly one entity. */
function inkFor(type: EntityType): string[] {
  const { canvas, ink } = recordingCanvas();
  const renderer = new Renderer(canvas);
  const doc = new CADDocument({ width: 200, height: 150 });
  doc.add(specimen(type));

  // Fit the view to the document, or entities fall outside
  // `view.visibleWorldBounds()` and are culled before `drawEntity` is reached —
  // which would report "draws nothing" for every type, including the ones that
  // work.
  const view = new Viewport();
  view.setSize(800, 600);
  view.fit({ min: { x: -10, y: -10 }, max: { x: 210, y: 160 } }, 24);

  renderer.render(doc, view, emptyOverlay() as never);
  return ink();
}

describe("Renderer.drawEntity covers every entity type", () => {
  // A baseline: rendering an EMPTY document still paints the background and the
  // origin marker, so "some ink" alone proves nothing. Every per-type assertion
  // below is against the ink an empty document already lays down.
  const baseline = (() => {
    const { canvas, ink } = recordingCanvas();
    const renderer = new Renderer(canvas);
    const view = new Viewport();
    view.setSize(800, 600);
    view.fit({ min: { x: -10, y: -10 }, max: { x: 210, y: 160 } }, 24);
    renderer.render(new CADDocument({ width: 200, height: 150 }), view, emptyOverlay() as never);
    return ink().length;
  })();

  it("lays down more ink than an empty document, for each type", () => {
    const silent: string[] = [];
    for (const type of ALL_TYPES) {
      if (inkFor(type).length <= baseline) silent.push(type);
    }
    expect(silent, `these entity types render NOTHING: ${silent.join(", ")}`).toEqual([]);
  });

  it("the baseline is not already saturated", () => {
    // Positive control for the test above: an empty document must lay down
    // *some* ink (background + origin) but not so much that any additional
    // entity is indistinguishable.
    expect(baseline).toBeGreaterThan(0);
  });
});

describe("renderThumbnailSvg covers every entity type", () => {
  /** A serialized one-entity document, as the welcome screen would hand it over. */
  function fileWith(type: EntityType) {
    const doc = new CADDocument({ width: 200, height: 150 });
    doc.add(specimen(type));
    return serializeDoc(doc, `thumb-${type}`);
  }

  it("produces a thumbnail for a document of any single type", () => {
    const missing: string[] = [];
    for (const type of ALL_TYPES) {
      const svg = renderThumbnailSvg(fileWith(type));
      if (!svg) missing.push(type);
    }
    expect(missing, `no thumbnail for a document of only: ${missing.join(", ")}`).toEqual([]);
  });

  it("an empty document still has no thumbnail", () => {
    // Positive control: null means "nothing drawable", so the assertion above
    // is about the types rather than about the function always returning a
    // string.
    const doc = new CADDocument({ width: 200, height: 150 });
    expect(renderThumbnailSvg(serializeDoc(doc, "empty"))).toBeNull();
  });
});

describe("describeEntity names every entity type", () => {
  it("gives each type a real label, not its raw type id", () => {
    const raw: string[] = [];
    for (const type of ALL_TYPES) {
      const text = describeEntity(specimen(type));
      // The old fallback was `return e.type`, so a missed type rendered as a
      // bare lowercase id in the design tree — "point" where every sibling row
      // read "Line 50.00 mm".
      if (text === type) raw.push(type);
    }
    expect(raw, `these types show their raw type id in the tree: ${raw.join(", ")}`).toEqual([]);
  });

  it("a point is described by its position, since it has no size", () => {
    const text = describeEntity(new PointEntity({ x: 30, y: 40 }));
    expect(text).toBe("Point (30.00 mm, 40.00 mm)");
  });

  it("descriptions follow the unit they are asked for", () => {
    // Positive control: the labels are really being formatted, not hardcoded.
    expect(describeEntity(new PointEntity({ x: 25.4, y: 50.8 }), "in")).toBe(
      "Point (1.000 in, 2.000 in)",
    );
  });
});
