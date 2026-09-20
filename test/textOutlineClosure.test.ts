/**
 * The outline the canvas draws for a text entity must CLOSE.
 *
 * The V-Carve Sign example rendered "SHOP" with the counter of the P open along
 * its top — a whole edge of the letter missing on screen, while the G-code cut
 * it correctly, because the cut path (`textToContours`) walks the glyph's
 * commands and the renderer went through `toPathData`.
 *
 * Two opentype.js behaviours collide there. A TrueType glyph carries no `Z`;
 * each contour ends with an explicit line home to its start point. The
 * `toPathData` optimizer deletes a trailing `L` that lands on the sub-path
 * start, on the assumption a `Z` will close the shape — and there is no `Z`.
 * It only inspects the LAST command of the whole run, which is why exactly one
 * contour per text entity lost an edge, and why it was the P: its counter is
 * the last contour of the last glyph of "SHOP".
 *
 * These tests are on the string the renderer hands `Path2D`, not on the helper
 * alone, because the defect was in what got DRAWN.
 */

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import { getFont, loadFromFile, textPath, textPathData } from "../src/core/fontManager";
import { CADDocument } from "../src/model/document";
import { TextEntity } from "../src/model/entities";
import { emptyOverlay } from "../src/view/overlay";
import { Renderer } from "../src/view/renderer";
import { Viewport } from "../src/view/viewport";

/**
 * Roboto BOLD, from disk — the sign example's own font, and a TrueType one, so
 * its glyphs really do arrive without a `Z`. `initBundledFonts()` fetches over
 * HTTP and would leave the registry empty here, and every assertion below would
 * then pass against no glyphs at all.
 */
let FONT: string;

beforeAll(async () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const bytes = readFileSync(join(here, "..", "public", "fonts", "roboto-bold.woff"));
  const fakeFile = {
    name: "roboto-bold.woff",
    arrayBuffer: async () =>
      bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
  } as unknown as File;
  ({ id: FONT } = await loadFromFile(fakeFile));
});

interface SubPath {
  /** Where the `M` put the pen. */
  start: [number, number];
  /** Where the last drawing command left it, before any `Z`. */
  end: [number, number];
  /** Whether a `Z` terminated it. */
  closed: boolean;
  /** How far the pen finished from the start — the gap a stroke would show. */
  gap: number;
}

/** Split SVG path data into sub-paths, tracking where each one opens and ends. */
function subPaths(d: string): SubPath[] {
  const out: SubPath[] = [];
  let cur: SubPath | null = null;
  for (const [, letter, args] of d.matchAll(/([MLQCZ])([^MLQCZ]*)/g)) {
    const n = (args.match(/-?\d*\.?\d+/g) ?? []).map(Number);
    if (letter === "M") {
      if (cur) out.push(cur);
      cur = { start: [n[0], n[1]], end: [n[0], n[1]], closed: false, gap: 0 };
    } else if (letter === "Z") {
      if (cur) cur.closed = true;
    } else if (cur) {
      cur.end = [n[n.length - 2], n[n.length - 1]];
    }
    if (cur) cur.gap = Math.hypot(cur.end[0] - cur.start[0], cur.end[1] - cur.start[1]);
  }
  if (cur) out.push(cur);
  return out;
}

/**
 * The path data the RENDERER hands `Path2D` for a text entity, in draw order.
 *
 * A fake canvas of the shape test/camBackplotRender.test.ts uses, plus a
 * `Path2D` stand-in — node has neither, and the string it is constructed from
 * is exactly what is under test.
 */
function renderedTextPaths(ent: TextEntity): string[] {
  const drawn: string[] = [];
  class FakePath2D {
    constructor(readonly d: string) {}
  }
  (globalThis as { Path2D?: unknown }).Path2D = FakePath2D;
  const ctx = new Proxy(
    {},
    {
      get(_t, prop) {
        if (prop === "measureText") return () => ({ width: 10 });
        if (prop === "canvas") return canvas;
        if (prop === "createLinearGradient" || prop === "createPattern")
          return () => ({ addColorStop() {} });
        if (prop === "stroke")
          return (p?: unknown) => {
            if (p instanceof FakePath2D) drawn.push(p.d);
          };
        return () => undefined;
      },
      set: () => true,
    },
  ) as CanvasRenderingContext2D;
  const canvas = {
    getContext: () => ctx,
    width: 600,
    height: 400,
    style: {},
  } as unknown as HTMLCanvasElement;

  const doc = new CADDocument({ width: 220, height: 120 }, "mm");
  doc.add(ent);
  const view = new Viewport();
  view.setSize(600, 400);
  view.scale = 3;
  view.tx = 0;
  view.ty = 400;
  new Renderer(canvas).render(doc, view, emptyOverlay());
  return drawn;
}

const sign = (): TextEntity => new TextEntity("SHOP", FONT, 28, { x: 20, y: 40 });

describe("the outline a text entity draws", () => {
  it("draws something at all", () => {
    // The control: everything below is a property OF the drawn path data, and
    // would hold vacuously over none.
    const drawn = renderedTextPaths(sign());
    expect(drawn).toHaveLength(1);
    expect(subPaths(drawn[0]).length).toBe(6); // S H O(2) P(2)
  });

  it("closes every contour, including the last one in the run", () => {
    const subs = subPaths(renderedTextPaths(sign())[0]);
    // Geometry first, in its own pass: an open contour is a missing EDGE, and
    // checking both properties per sub-path would report the missing `Z` on the
    // S long before reaching the P that has the hole in it.
    for (const sub of subs) expect(sub.gap).toBeLessThan(0.05);
    for (const sub of subs) expect(sub.closed).toBe(true);
  });

  it("keeps the counter of a final P — the reported defect", () => {
    // Last sub-path of the run, drawn at a size where a dropped edge is
    // unmistakable: the P's counter is ~13% of the glyph's own width.
    const last = subPaths(textPathData(getFont(FONT)!, "SHOP", 100) ?? "").at(-1);
    expect(last).toBeDefined();
    expect(last!.gap).toBeLessThan(0.05);
  });

  it("drops no drawing command on the way to path data", () => {
    const font = getFont(FONT)!;
    const commands = textPath(font, "SHOP", 100)!.commands;
    const drawing = (textPathData(font, "SHOP", 100) ?? "").match(/[MLQC]/g) ?? [];
    expect(drawing).toHaveLength(commands.length);
  });
});

/**
 * The control for the workaround itself.
 *
 * `toPathData(2)` is the call the renderer used to make. If this ever starts
 * failing, opentype.js has fixed the optimizer upstream and `textPathData` can
 * go back to being one line.
 */
it("opentype's own path data still drops the closing edge", () => {
  const raw = textPath(getFont(FONT)!, "SHOP", 100)!.toPathData(2);
  const last = subPaths(raw).at(-1);
  expect(last!.closed).toBe(false);
  expect(last!.gap).toBeGreaterThan(1);
});
